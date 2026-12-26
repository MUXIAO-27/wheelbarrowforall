import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_INLINE_LIMIT_BYTES,
  analyzeObservedSignals,
  computeErrorFingerprint,
  getPackageVersion,
  normalizeWorkspacePath,
  sha256Text,
  workspaceId,
} from '../../../packages/core/src/index.ts';
import type {
  AdapterSyncOptions,
  AdapterSyncResult,
  ControlEventKind,
  HarvesterActionV2,
  HarvesterStepV2,
  HarvesterTrajectoryV2,
  PrimitiveOp,
  SourceAdapter,
} from '../../../packages/core/src/index.ts';
import { buildAntigravityCandidateTools } from './schema-registry.ts';

interface RawAntigravityLine {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  model?: string;
  content?: string;
  thinking?: string;
  tool_calls?: Array<{
    id?: string;
    name: string;
    args?: Record<string, unknown>;
  }>;
  truncated_fields?: string[];
}

export interface AntigravityAdapterOptions {
  roots?: string[];
  geminiConfigDir?: string;
  catalogPath?: string;
}

const DEFAULT_ANTIGRAVITY_ROOTS = () => [
  path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
  path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain'),
];

function mapAntigravityToolToPrimitive(toolName: string): PrimitiveOp | undefined {
  switch (toolName) {
    case 'read_file':
      return 'fs.read';
    case 'write_file':
      return 'fs.write';
    case 'edit_file':
      return 'fs.edit';
    case 'run_command':
      return 'shell.exec';
    case 'search_web':
      return 'web.search';
    case 'invoke_subagent':
      return 'agent.delegate';
    case 'call_mcp_tool':
      return 'mcp.call';
    default:
      return undefined;
  }
}

function mapStopReasonToControlKind(reason: string): ControlEventKind {
  if (reason === 'USER_CANCELED') return 'USER_CANCELED';
  if (reason === 'MAX_INVOCATIONS' || reason === 'MAX_FORCED_INVOCATIONS') return 'MAX_INVOCATIONS';
  if (reason === 'TERMINAL_CUSTOM_HOOK') return 'HOOK_TERMINATE';
  if (reason === 'PERMISSION_DENIED') return 'PERMISSION_DENIED';
  return 'OTHER';
}

function parseGenericObservation(rawContent: string): {
  observation: string;
  durationMs?: number;
  exitCode?: number;
  isError: boolean;
} {
  let text = rawContent ?? '';
  let durationMs: number | undefined;

  const headerMatch =
    /^Created At:\s*([^\r\n]+)\r?\nCompleted At:\s*([^\r\n]+)\r?\n([\s\S]*)$/.exec(text);
  if (headerMatch) {
    const start = Date.parse(headerMatch[1].trim());
    const end = Date.parse(headerMatch[2].trim());
    if (!Number.isNaN(start) && !Number.isNaN(end) && end >= start) {
      durationMs = end - start;
    }
    text = headerMatch[3];
  }

  let exitCode: number | undefined;
  const exitMatch = /Command exited with code\s+(-?\d+)/i.exec(text);
  if (exitMatch) {
    exitCode = Number(exitMatch[1]);
  }

  const isError =
    (exitCode !== undefined && exitCode !== 0) ||
    /^(?:Error:|ENOENT|Failed to |Permission denied)/m.test(text.trim());

  return { observation: text, durationMs, exitCode, isError };
}

function inferWorkspaceFromSteps(steps: HarvesterStepV2[], fallback?: string): string {
  if (fallback) return normalizeWorkspacePath(fallback);
  const candidatePaths: string[] = [];
  for (const step of steps.slice(0, 20)) {
    for (const action of step.actions ?? []) {
      const p = action.arguments.Path ?? action.arguments.path;
      if (typeof p === 'string' && !p.includes('.system_generated')) {
        candidatePaths.push(normalizeWorkspacePath(path.dirname(p)));
      }
      const cwd = action.arguments.Cwd ?? action.arguments.cwd;
      if (typeof cwd === 'string') {
        candidatePaths.push(normalizeWorkspacePath(cwd));
      }
    }
  }
  if (candidatePaths.length === 0) return normalizeWorkspacePath(os.homedir());
  const partsList = candidatePaths.map((p) => p.split('/'));
  const first = partsList[0];
  let commonLen = first.length;
  for (let i = 1; i < partsList.length; i++) {
    let j = 0;
    while (j < commonLen && j < partsList[i].length && first[j] === partsList[i][j]) {
      j += 1;
    }
    commonLen = j;
  }
  if (commonLen <= 1) return candidatePaths[0];
  return first.slice(0, commonLen).join('/');
}

function extractSubagentIds(text: string): string[] {
  const ids = new Set<string>();
  const re = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    ids.add(match[1].toLowerCase());
  }
  return [...ids];
}

/**
 * Resolves Antigravity transcript rewinds/retries where an earlier `step_index`
 * is appended again (e.g. steps 21..36 followed by rewound 21..478).
 * Keeps the latest branch cleanly without duplicating superseded steps.
 */
export function resolveTranscriptRewinds(rawLines: RawAntigravityLine[]): {
  lines: RawAntigravityLine[];
  rewindWarnings: string[];
} {
  const resolved: RawAntigravityLine[] = [];
  const rewindWarnings: string[] = [];

  for (const line of rawLines) {
    if (typeof line.step_index === 'number' && Number.isInteger(line.step_index)) {
      let lastIdx = -1;
      for (let k = resolved.length - 1; k >= 0; k--) {
        if (typeof resolved[k].step_index === 'number') {
          lastIdx = resolved[k].step_index as number;
          break;
        }
      }
      if (lastIdx !== -1 && line.step_index <= lastIdx) {
        let cutPos = resolved.length;
        for (let k = resolved.length - 1; k >= 0; k--) {
          const si = resolved[k].step_index;
          if (typeof si === 'number' && si >= line.step_index) {
            cutPos = k;
          } else if (typeof si === 'number') {
            break;
          }
        }
        const removed = resolved.length - cutPos;
        if (removed > 0) {
          resolved.length = cutPos;
          rewindWarnings.push(
            `Resolved Antigravity transcript rewind at step_index=${line.step_index} (replaced ${removed} superseded log lines).`
          );
        }
      }
    }
    resolved.push(line);
  }

  return { lines: resolved, rewindWarnings };
}

function readJsonlSafe(filePath: string): RawAntigravityLine[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const out: RawAntigravityLine[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as RawAntigravityLine);
    } catch {
      // Tolerate truncated trailing JSONL line while session is still flushing
    }
  }
  return out;
}

function headHashOfFile(filePath: string): string {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(512);
    const bytes = fs.readSync(fd, buf, 0, 512, 0);
    return crypto.createHash('sha256').update(buf.subarray(0, bytes)).digest('hex').slice(0, 16);
  } finally {
    fs.closeSync(fd);
  }
}

export class AntigravityAdapter implements SourceAdapter {
  public readonly name = 'adapter-antigravity';
  public readonly tier = 'tier1' as const;
  private readonly roots: string[];
  private readonly geminiConfigDir?: string;
  private readonly catalogPath?: string;

  constructor(options: AntigravityAdapterOptions = {}) {
    this.roots = options.roots ?? DEFAULT_ANTIGRAVITY_ROOTS();
    this.geminiConfigDir = options.geminiConfigDir;
    this.catalogPath = options.catalogPath;
  }

  detect(): boolean {
    return this.roots.some((r) => fs.existsSync(r));
  }

  private readSpoolEvents(dataDir: string): {
    info: Map<string, { workspace?: string; stopReasons: string[] }>;
    filesByConv: Map<string, string[]>;
  } {
    const spoolDir = path.join(dataDir, 'spool', 'antigravity');
    const info = new Map<string, { workspace?: string; stopReasons: string[] }>();
    const filesByConv = new Map<string, string[]>();
    if (!fs.existsSync(spoolDir)) return { info, filesByConv };
    for (const entry of fs.readdirSync(spoolDir)) {
      if (!entry.endsWith('.json')) continue;
      const full = path.join(spoolDir, entry);
      try {
        const ev = JSON.parse(fs.readFileSync(full, 'utf8')) as Record<string, unknown>;
        const cid = typeof ev.conversationId === 'string' ? ev.conversationId.toLowerCase() : undefined;
        if (!cid) continue;
        const cur = info.get(cid) ?? { stopReasons: [] };
        const wsPaths = ev.workspacePaths as string[] | undefined;
        if (Array.isArray(wsPaths) && wsPaths[0]) cur.workspace = wsPaths[0];
        else if (typeof ev.cwd === 'string') cur.workspace = ev.cwd;
        if (typeof ev.terminationReason === 'string' && ev.terminationReason !== 'NO_TOOL_CALL') {
          cur.stopReasons.push(ev.terminationReason);
        }
        info.set(cid, cur);
        const list = filesByConv.get(cid) ?? [];
        list.push(full);
        filesByConv.set(cid, list);
      } catch {
        // skip malformed spool file
      }
    }
    return { info, filesByConv };
  }

  private parseConversationFile(
    convId: string,
    convDir: string,
    spoolMeta: { workspace?: string; stopReasons: string[] } | undefined,
    parentLineage?: { parentId: string; parentStepIndex: number }
  ): {
    trajectory: HarvesterTrajectoryV2 | null;
    childRefs: Array<{ childId: string; parentStepIndex: number }>;
    warnings: string[];
  } {
    const warnings: string[] = [];
    const logsDir = path.join(convDir, '.system_generated', 'logs');
    const fullPath = path.join(logsDir, 'transcript_full.jsonl');
    const compactPath = path.join(logsDir, 'transcript.jsonl');

    // Always prefer transcript_full.jsonl; fall back to compact transcript.jsonl only if missing/empty
    let rawLines = readJsonlSafe(fullPath);
    if (rawLines.length === 0 && fs.existsSync(compactPath)) {
      rawLines = readJsonlSafe(compactPath);
    }
    if (rawLines.length === 0) {
      return { trajectory: null, childRefs: [], warnings };
    }

    const { lines, rewindWarnings } = resolveTranscriptRewinds(rawLines);
    warnings.push(...rewindWarnings);

    const version = getPackageVersion(import.meta.url);
    const steps: HarvesterStepV2[] = [];
    const childRefs: Array<{ childId: string; parentStepIndex: number }> = [];
    const consumedIndices = new Set<number>();
    let detectedModel: string | undefined;

    for (let i = 0; i < lines.length; i++) {
      if (consumedIndices.has(i)) continue;
      const line = lines[i];
      const currentStepIdx = steps.length;
      const ts = line.created_at ?? new Date().toISOString();
      const source = String(line.source ?? '');
      const type = String(line.type ?? '');

      if (type === 'USER_INPUT' || source === 'USER_EXPLICIT') {
        steps.push({
          step_index: currentStepIdx,
          timestamp: ts,
          role: 'user',
          content: String(line.content ?? ''),
        });
        continue;
      }

      if (type === 'SYSTEM_MESSAGE' || source === 'SYSTEM') {
        steps.push({
          step_index: currentStepIdx,
          timestamp: ts,
          role: 'system',
          content: String(line.content ?? ''),
        });
        continue;
      }

      if (type === 'PLANNER_RESPONSE') {
        if (typeof line.model === 'string' && !detectedModel) {
          detectedModel = line.model;
        }
        const actions: HarvesterActionV2[] = [];
        const toolCalls = Array.isArray(line.tool_calls) ? line.tool_calls : [];

        // Scan ahead for tool result GENERIC lines, safely skipping interleaved SYSTEM_MESSAGE rows
        const pairedGenerics: Array<{ idx: number; line: RawAntigravityLine }> = [];
        for (let j = i + 1; j < lines.length && pairedGenerics.length < toolCalls.length; j++) {
          const cand = lines[j];
          if (cand.type === 'GENERIC') {
            pairedGenerics.push({ idx: j, line: cand });
            consumedIndices.add(j);
          } else if (cand.type === 'SYSTEM_MESSAGE' || cand.source === 'SYSTEM') {
            continue;
          } else {
            break;
          }
        }

        for (let tIdx = 0; tIdx < toolCalls.length; tIdx++) {
          const tc = toolCalls[tIdx];
          const paired = pairedGenerics[tIdx];
          let observation = '';
          let durationMs: number | undefined;
          let exitCode: number | undefined;
          let isError = false;

          if (paired) {
            const parsed = parseGenericObservation(String(paired.line.content ?? ''));
            observation = parsed.observation;
            durationMs = parsed.durationMs;
            exitCode = parsed.exitCode;
            isError = parsed.isError || paired.line.status === 'ERROR';
          }

          if (tc.name === 'invoke_subagent') {
            for (const cid of extractSubagentIds(observation)) {
              if (cid !== convId.toLowerCase()) {
                childRefs.push({ childId: cid, parentStepIndex: currentStepIdx });
              }
            }
          }

          actions.push({
            action_id: tc.id ?? `ag_${convId.slice(0, 8)}_${currentStepIdx}_${tIdx}`,
            tool_name: tc.name,
            primitive_op: mapAntigravityToolToPrimitive(tc.name),
            arguments: (tc.args as Record<string, unknown>) ?? {},
            duration_ms: durationMs,
            // Defer blob write until HarvesterEngine scrubs secrets from full observation!
            observation_preview: observation.slice(0, DEFAULT_INLINE_LIMIT_BYTES),
            raw_observation: observation,
            exit_code: exitCode,
            is_error: isError,
            error_fingerprint: isError ? computeErrorFingerprint(observation) : undefined,
          });
        }

        // Strictly strip `thinking` (CoT) at ingestion boundary
        steps.push({
          step_index: currentStepIdx,
          timestamp: ts,
          role: 'assistant',
          content: String(line.content ?? ''),
          actions: actions.length > 0 ? actions : undefined,
        });
        continue;
      }

      if (type === 'GENERIC' && line.content) {
        steps.push({
          step_index: currentStepIdx,
          timestamp: ts,
          role: 'system',
          content: parseGenericObservation(String(line.content)).observation,
        });
      }
    }

    for (const reason of spoolMeta?.stopReasons ?? []) {
      steps.push({
        step_index: steps.length,
        timestamp: new Date().toISOString(),
        role: 'system',
        content: '',
        control_event: {
          kind: mapStopReasonToControlKind(reason),
          raw_reason: reason,
        },
      });
    }

    const inferredWs = inferWorkspaceFromSteps(steps, spoolMeta?.workspace);
    const artifacts: NonNullable<HarvesterTrajectoryV2['artifacts']> = [];
    for (const entry of fs.readdirSync(convDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        const mdText = fs.readFileSync(path.join(convDir, entry.name), 'utf8');
        artifacts.push({
          path: entry.name,
          sha256: sha256Text(mdText),
          preview: mdText.slice(0, 512),
        });
      }
    }

    const startedAt = steps[0]?.timestamp ?? new Date().toISOString();
    const updatedAt = steps[steps.length - 1]?.timestamp ?? startedAt;
    const observedSignals = analyzeObservedSignals(steps, true);

    const trajectory: HarvesterTrajectoryV2 = {
      schema_version: 'atif-v2.0+harvester-2.1',
      trajectory_id: `tr_ag_${convId}`,
      session_id: convId,
      started_at: startedAt,
      updated_at: updatedAt,
      privacy: 'exportable',
      lineage: parentLineage
        ? {
            parent_trajectory_id: parentLineage.parentId,
            parent_step_index: parentLineage.parentStepIndex,
            relation: 'subagent',
          }
        : { relation: 'root' },
      provenance: {
        source_harness: 'antigravity',
        source_model: detectedModel,
        adapter_used: `${this.name}@${version}`,
        capture_paths: ['A'],
        path_b_mode: 'registry_enrichment',
        strip_cot: true,
      },
      environment: {
        workspace_id: workspaceId(inferredWs),
        workspace_root_virtual: '/workspace/repo',
        workspace_root_real: inferredWs,
        os: `${os.platform()} ${os.release()}`,
        arch: os.arch(),
        shell: process.platform === 'win32' ? 'powershell' : 'bash',
        git_dirty_at_start: false,
        runtime_versions: { node: process.version },
        lockfile_hashes: {},
      },
      workspace_rules: [],
      candidate_tools: buildAntigravityCandidateTools({
        catalogPath: this.catalogPath,
        geminiConfigDir: this.geminiConfigDir,
      }),
      git_snapshots: {
        acceptance_status: 'UNCOMMITTED',
      },
      observed_signals: observedSignals,
      steps,
      artifacts: artifacts.length > 0 ? artifacts : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
    };

    return { trajectory, childRefs, warnings };
  }

  async sync(options: AdapterSyncOptions): Promise<AdapterSyncResult> {
    const trajectories: HarvesterTrajectoryV2[] = [];
    const warnings: string[] = [];
    let scannedFiles = 0;
    let skippedFiles = 0;
    const targetWsNorm = options.workspacePath
      ? normalizeWorkspacePath(options.workspacePath)
      : null;

    const { info: spoolMap, filesByConv } = this.readSpoolEvents(options.dataDir);
    const convDirs = new Map<string, string>();
    for (const root of this.roots) {
      if (!fs.existsSync(root)) continue;
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        convDirs.set(entry.name.toLowerCase(), path.join(root, entry.name));
      }
    }

    const emittedIds = new Set<string>();
    const enqueueChild = (
      childId: string,
      parentId: string,
      parentStepIndex: number
    ) => {
      const key = childId.toLowerCase();
      if (emittedIds.has(key)) return;
      const childDir = convDirs.get(key);
      if (!childDir) return;
      const res = this.parseConversationFile(key, childDir, spoolMap.get(key), {
        parentId,
        parentStepIndex,
      });
      warnings.push(...res.warnings);
      if (res.trajectory) {
        emittedIds.add(key);
        trajectories.push(res.trajectory);
        for (const sub of res.childRefs) {
          enqueueChild(sub.childId, res.trajectory.trajectory_id, sub.parentStepIndex);
        }
      }
    };

    for (const [convId, convDir] of convDirs.entries()) {
      // Never overwrite an already-linked subagent trajectory as root!
      if (emittedIds.has(convId)) continue;

      const fullPath = path.join(convDir, '.system_generated', 'logs', 'transcript_full.jsonl');
      const compactPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
      const logFile = fs.existsSync(fullPath) ? fullPath : compactPath;
      if (!fs.existsSync(logFile)) continue;

      const stat = fs.statSync(logFile);
      if (options.sinceMs && stat.mtimeMs < options.sinceMs) {
        skippedFiles += 1;
        continue;
      }

      const cursorKey = logFile;
      const headHash = headHashOfFile(logFile);
      const prevCursor = options.getCursor(cursorKey) as
        | { size?: number; headHash?: string; mtimeMs?: number }
        | null;

      const wasTruncatedOrRewritten =
        prevCursor !== null &&
        (stat.size < (prevCursor.size ?? 0) || headHash !== prevCursor.headHash);

      if (
        prevCursor &&
        !wasTruncatedOrRewritten &&
        prevCursor.size === stat.size &&
        prevCursor.mtimeMs === stat.mtimeMs
      ) {
        skippedFiles += 1;
        continue;
      }

      scannedFiles += 1;
      const res = this.parseConversationFile(convId, convDir, spoolMap.get(convId));
      warnings.push(...res.warnings);
      if (wasTruncatedOrRewritten) {
        warnings.push(`Detected transcript shrink/rewrite for ${convId}; performed full rescan.`);
      }

      if (res.trajectory) {
        const trajWs = res.trajectory.environment.workspace_root_real ?? '';
        // Respect workspace privacy blacklist (do NOT advance cursor so user can unignore later)
        if (options.isWorkspaceExcluded?.(trajWs)) {
          skippedFiles += 1;
          continue;
        }
        // Filter by requested workspace WITHOUT advancing cursor (prevents cross-workspace cursor swallowing!)
        if (targetWsNorm) {
          const matchesWs =
            trajWs === targetWsNorm ||
            trajWs.startsWith(`${targetWsNorm}/`) ||
            targetWsNorm.startsWith(`${trajWs}/`);
          if (!matchesWs) {
            continue;
          }
        }
        emittedIds.add(convId);
        trajectories.push(res.trajectory);
        for (const sub of res.childRefs) {
          enqueueChild(sub.childId, res.trajectory.trajectory_id, sub.parentStepIndex);
        }
      }

      options.setCursor(cursorKey, { size: stat.size, headHash, mtimeMs: stat.mtimeMs });
    }

    // Remove spool files ONLY for conversations actually emitted in this sync run
    // (never wipe spool metadata belonging to skipped/excluded workspaces!)
    for (const convId of emittedIds) {
      for (const sf of filesByConv.get(convId) ?? []) {
        try {
          fs.rmSync(sf, { force: true });
        } catch {
          // ignore cleanup error
        }
      }
    }

    return {
      trajectories,
      warnings,
      stats: {
        scannedFiles,
        emittedTrajectories: trajectories.length,
        skippedFiles,
      },
    };
  }
}
