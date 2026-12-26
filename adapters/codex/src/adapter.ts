import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_INLINE_LIMIT_BYTES,
  analyzeObservedSignals,
  computeErrorFingerprint,
  getPackageVersion,
  normalizeWorkspacePath,
  workspaceId,
} from '../../../packages/core/src/index.ts';
import type {
  AdapterSyncOptions,
  AdapterSyncResult,
  HarvesterActionV2,
  HarvesterStepV2,
  HarvesterTrajectoryV2,
  PrimitiveOp,
  SourceAdapter,
} from '../../../packages/core/src/index.ts';

export interface CodexAdapterOptions {
  sessionsDirs?: string[];
}

function mapCodexToolToPrimitive(name: string): PrimitiveOp | undefined {
  const lower = name.toLowerCase();
  if (lower === 'shell' || lower === 'exec' || lower === 'shell_command' || lower === 'local_shell') {
    return 'shell.exec';
  }
  if (lower === 'apply_patch' || lower === 'edit_file') {
    return 'fs.edit';
  }
  if (lower === 'read_file' || lower === 'view_file') {
    return 'fs.read';
  }
  if (lower === 'write_file') {
    return 'fs.write';
  }
  if (lower.startsWith('mcp__')) {
    return 'mcp.call';
  }
  return undefined;
}

function collectJsonlFiles(root: string): string[] {
  const files: string[] = [];
  if (!fs.existsSync(root)) return files;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(full);
    }
  };
  walk(root);
  return files;
}

function safeParseJson(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { raw };
    } catch {
      return { raw };
    }
  }
  return {};
}

export class CodexAdapter implements SourceAdapter {
  public readonly name = 'adapter-codex';
  public readonly tier = 'tier1' as const;
  private readonly sessionsDirs: string[];

  constructor(options: CodexAdapterOptions = {}) {
    this.sessionsDirs = options.sessionsDirs ?? [
      path.join(os.homedir(), '.codex', 'sessions'),
      path.join(os.homedir(), '.codex', 'archived_sessions'),
    ];
  }

  detect(): boolean {
    return this.sessionsDirs.some((d) => fs.existsSync(d));
  }

  private parseRolloutFile(filePath: string): HarvesterTrajectoryV2 | null {
    const rawLines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    const version = getPackageVersion(import.meta.url);

    let sessionId = path.basename(filePath, '.jsonl');
    let cwd = os.homedir();
    let model: string | undefined;
    const steps: HarvesterStepV2[] = [];
    const pendingCalls = new Map<string, HarvesterActionV2>();
    const answeredCallIds = new Set<string>();
    let stepIdx = 0;

    const flushPendingAsAssistant = (ts: string, content = '') => {
      if (pendingCalls.size === 0 && !content) return;
      steps.push({
        step_index: stepIdx++,
        timestamp: ts,
        role: 'assistant',
        content,
        actions: pendingCalls.size > 0 ? [...pendingCalls.values()] : undefined,
      });
      pendingCalls.clear();
      answeredCallIds.clear();
    };

    for (const line of rawLines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      const ts = typeof rec.timestamp === 'string' ? rec.timestamp : new Date().toISOString();
      const type = String(rec.type ?? '');
      const payload = (rec.payload as Record<string, unknown>) ?? rec;

      if (type === 'session_meta') {
        if (typeof payload.id === 'string') sessionId = payload.id;
        if (typeof payload.cwd === 'string') cwd = payload.cwd;
        if (typeof payload.model === 'string') model = payload.model;
        continue;
      }

      if (type === 'response_item' || !type) {
        const pType = String(payload.type ?? '');
        const role = String(payload.role ?? '');

        if (pType === 'reasoning') {
          continue;
        }

        if (pType === 'function_call' || pType === 'custom_tool_call') {
          // Multi-turn fix: if prior pending calls already got outputs, start a new assistant turn!
          if (pendingCalls.size > 0 && answeredCallIds.size > 0) {
            flushPendingAsAssistant(ts);
          }
          const callId = String(payload.call_id ?? payload.id ?? `cx_${stepIdx}_${pendingCalls.size}`);
          const name = String(payload.name ?? 'shell');
          const args = safeParseJson(payload.arguments ?? payload.input);
          pendingCalls.set(callId, {
            action_id: callId,
            tool_name: name,
            primitive_op: mapCodexToolToPrimitive(name),
            arguments: args,
            observation_preview: '',
            is_error: false,
          });
          continue;
        }

        if (pType === 'function_call_output' || pType === 'custom_tool_call_output') {
          const callId = String(payload.call_id ?? payload.id ?? '');
          const outText =
            typeof payload.output === 'string'
              ? payload.output
              : JSON.stringify(payload.output ?? '');
          const target = pendingCalls.get(callId);
          if (target) {
            const exitMatch = /exit code[:\s]+(-?\d+)/i.exec(outText);
            const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
            const isError =
              (exitCode !== undefined && exitCode !== 0) ||
              /^error:/im.test(outText.trim());
            target.observation_preview = outText.slice(0, DEFAULT_INLINE_LIMIT_BYTES);
            target.raw_observation = outText;
            target.exit_code = exitCode;
            target.is_error = isError;
            target.error_fingerprint = isError ? computeErrorFingerprint(outText) : undefined;
            answeredCallIds.add(callId);
          }
          continue;
        }

        if (role === 'user' || pType === 'message') {
          const textContent = Array.isArray(payload.content)
            ? (payload.content as Array<Record<string, unknown>>)
                .filter((c) => c.type === 'input_text' || c.type === 'output_text' || c.type === 'text')
                .map((c) => String(c.text ?? ''))
                .join('\n')
            : String(payload.content ?? payload.text ?? '');

          if (role === 'user') {
            flushPendingAsAssistant(ts);
            steps.push({
              step_index: stepIdx++,
              timestamp: ts,
              role: 'user',
              content: textContent,
            });
          } else if (role === 'assistant') {
            // Preserve ordering: if prior tool calls already received outputs, flush them FIRST
            // so the post-tool assistant summary appears as a NEW step after tool results!
            if (pendingCalls.size > 0 && answeredCallIds.size > 0) {
              flushPendingAsAssistant(ts);
            }
            flushPendingAsAssistant(ts, textContent);
          } else if (role === 'system') {
            steps.push({
              step_index: stepIdx++,
              timestamp: ts,
              role: 'system',
              content: textContent,
            });
          }
        }
      }
    }

    flushPendingAsAssistant(new Date().toISOString());
    if (steps.length === 0) return null;

    const normCwd = normalizeWorkspacePath(cwd);
    const observedSignals = analyzeObservedSignals(steps, true);

    return {
      schema_version: 'atif-v2.0+harvester-2.1',
      trajectory_id: `tr_cx_${sessionId}`,
      session_id: sessionId,
      started_at: steps[0].timestamp,
      updated_at: steps[steps.length - 1].timestamp,
      privacy: 'exportable',
      lineage: { relation: 'root' },
      provenance: {
        source_harness: 'codex',
        source_model: model,
        adapter_used: `${this.name}@${version}`,
        capture_paths: ['A'],
        path_b_mode: 'none',
        strip_cot: true,
      },
      environment: {
        workspace_id: workspaceId(normCwd),
        workspace_root_virtual: '/workspace/repo',
        workspace_root_real: normCwd,
        os: `${os.platform()} ${os.release()}`,
        arch: os.arch(),
        shell: process.platform === 'win32' ? 'powershell' : 'bash',
        git_dirty_at_start: false,
        runtime_versions: { node: process.version },
        lockfile_hashes: {},
      },
      workspace_rules: [],
      candidate_tools: [],
      git_snapshots: { acceptance_status: 'UNCOMMITTED' },
      observed_signals: observedSignals,
      steps,
    };
  }

  async sync(options: AdapterSyncOptions): Promise<AdapterSyncResult> {
    const trajectories: HarvesterTrajectoryV2[] = [];
    const warnings: string[] = [];
    let scannedFiles = 0;
    let skippedFiles = 0;
    const targetWsNorm = options.workspacePath
      ? normalizeWorkspacePath(options.workspacePath)
      : null;

    for (const root of this.sessionsDirs) {
      for (const file of collectJsonlFiles(root)) {
        const stat = fs.statSync(file);
        if (options.sinceMs && stat.mtimeMs < options.sinceMs) {
          skippedFiles += 1;
          continue;
        }
        const prev = options.getCursor(file) as { size?: number; mtimeMs?: number } | null;
        if (prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs) {
          skippedFiles += 1;
          continue;
        }
        scannedFiles += 1;
        const traj = this.parseRolloutFile(file);
        if (traj) {
          const trajWs = traj.environment.workspace_root_real ?? '';
          if (options.isWorkspaceExcluded?.(trajWs)) {
            skippedFiles += 1;
            continue;
          }
          // Do NOT set cursor when skipping for a different --workspace filter!
          if (
            targetWsNorm &&
            trajWs !== targetWsNorm &&
            !trajWs.startsWith(`${targetWsNorm}/`)
          ) {
            continue;
          }
          trajectories.push(traj);
        }
        options.setCursor(file, { size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }

    return {
      trajectories,
      warnings,
      stats: { scannedFiles, emittedTrajectories: trajectories.length, skippedFiles },
    };
  }
}
