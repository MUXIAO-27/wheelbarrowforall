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

export interface ClaudeCodeAdapterOptions {
  projectsDir?: string;
}

const CLAUDE_CLEANUP_WARNING_DAYS = 25;

function mapClaudeToolToPrimitive(name: string): PrimitiveOp | undefined {
  switch (name) {
    case 'Read':
      return 'fs.read';
    case 'Write':
      return 'fs.write';
    case 'Edit':
    case 'MultiEdit':
      return 'fs.edit';
    case 'Bash':
      return 'shell.exec';
    case 'Grep':
      return 'fs.search_text';
    case 'Glob':
      return 'fs.glob';
    case 'WebSearch':
      return 'web.search';
    case 'Task':
      return 'agent.delegate';
    default:
      return name.startsWith('mcp__') ? 'mcp.call' : undefined;
  }
}

export class ClaudeCodeAdapter implements SourceAdapter {
  public readonly name = 'adapter-claude-code';
  public readonly tier = 'tier1' as const;
  private readonly projectsDir: string;

  constructor(options: ClaudeCodeAdapterOptions = {}) {
    this.projectsDir = options.projectsDir ?? path.join(os.homedir(), '.claude', 'projects');
  }

  detect(): boolean {
    return fs.existsSync(this.projectsDir);
  }

  private parseTranscript(
    filePath: string,
    parentLineage?: { parentId: string; parentStepIndex: number }
  ): { trajectory: HarvesterTrajectoryV2 | null; warning?: string } {
    const stat = fs.statSync(filePath);
    const ageDays = (Date.now() - stat.mtimeMs) / (24 * 60 * 60 * 1000);
    const warning =
      ageDays >= CLAUDE_CLEANUP_WARNING_DAYS
        ? `Claude Code log ${path.basename(filePath)} is ${Math.floor(ageDays)} days old (default auto-cleanup at 30 days).`
        : undefined;

    const version = getPackageVersion(import.meta.url);
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    const sessionId = path.basename(filePath, '.jsonl');
    let cwd = os.homedir();
    let model: string | undefined;

    const steps: HarvesterStepV2[] = [];
    const actionMap = new Map<string, HarvesterActionV2>();
    let stepIdx = 0;
    let lastAssistantMsgId: string | null = null;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (typeof rec.cwd === 'string') cwd = rec.cwd;
      const ts = typeof rec.timestamp === 'string' ? rec.timestamp : new Date().toISOString();
      const type = String(rec.type ?? '');
      const message = (rec.message as Record<string, unknown>) ?? {};
      const content = message.content;

      if (type === 'assistant') {
        if (typeof message.model === 'string') model = message.model;
        const msgId = typeof message.id === 'string' ? message.id : null;
        let text = '';
        const actions: HarvesterActionV2[] = [];
        if (typeof content === 'string') {
          text = content;
        } else if (Array.isArray(content)) {
          for (const block of content as Array<Record<string, unknown>>) {
            if (block.type === 'thinking') {
              continue; // Strictly strip CoT
            }
            if (block.type === 'text') {
              text += (text ? '\n' : '') + String(block.text ?? '');
            } else if (block.type === 'tool_use') {
              const id = String(block.id ?? `cc_${stepIdx}_${actions.length}`);
              const name = String(block.name ?? 'Bash');
              const action: HarvesterActionV2 = {
                action_id: id,
                tool_name: name,
                primitive_op: mapClaudeToolToPrimitive(name),
                arguments: (block.input as Record<string, unknown>) ?? {},
                observation_preview: '',
                is_error: false,
              };
              actions.push(action);
              actionMap.set(id, action);
            }
          }
        }

        // Merge consecutive assistant JSONL rows sharing the same message.id
        const prevStep = steps[steps.length - 1];
        if (msgId && msgId === lastAssistantMsgId && prevStep && prevStep.role === 'assistant') {
          if (text) {
            prevStep.content = prevStep.content ? `${prevStep.content}\n${text}` : text;
          }
          if (actions.length > 0) {
            prevStep.actions = [...(prevStep.actions ?? []), ...actions];
          }
        } else if (text || actions.length > 0) {
          steps.push({
            step_index: stepIdx++,
            timestamp: ts,
            role: 'assistant',
            content: text,
            actions: actions.length > 0 ? actions : undefined,
          });
          lastAssistantMsgId = msgId;
        }
      } else if (type === 'user') {
        lastAssistantMsgId = null;
        if (typeof content === 'string') {
          steps.push({
            step_index: stepIdx++,
            timestamp: ts,
            role: 'user',
            content,
          });
        } else if (Array.isArray(content)) {
          const textParts: string[] = [];
          for (const block of content as Array<Record<string, unknown>>) {
            if (block.type === 'tool_result') {
              const id = String(block.tool_use_id ?? '');
              const out =
                typeof block.content === 'string'
                  ? block.content
                  : JSON.stringify(block.content ?? '');
              const target = actionMap.get(id);
              if (target) {
                target.observation_preview = out.slice(0, DEFAULT_INLINE_LIMIT_BYTES);
                target.raw_observation = out;
                target.is_error = Boolean(block.is_error);
                if (target.is_error) {
                  target.error_fingerprint = computeErrorFingerprint(out);
                }
              }
            } else if (block.type === 'text') {
              textParts.push(String(block.text ?? ''));
            }
          }
          if (textParts.length > 0) {
            steps.push({
              step_index: stepIdx++,
              timestamp: ts,
              role: 'user',
              content: textParts.join('\n'),
            });
          }
        }
      }
    }

    if (steps.length === 0) return { trajectory: null, warning };
    const normCwd = normalizeWorkspacePath(cwd);
    const observedSignals = analyzeObservedSignals(steps, true);

    return {
      trajectory: {
        schema_version: 'atif-v2.0+harvester-2.1',
        trajectory_id: `tr_cc_${sessionId}`,
        session_id: sessionId,
        started_at: steps[0].timestamp,
        updated_at: steps[steps.length - 1].timestamp,
        privacy: 'exportable',
        lineage: parentLineage
          ? {
              parent_trajectory_id: parentLineage.parentId,
              parent_step_index: parentLineage.parentStepIndex,
              relation: 'subagent',
            }
          : { relation: 'root' },
        provenance: {
          source_harness: 'claude-code',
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
        warnings: warning ? [warning] : undefined,
      },
      warning,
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

    if (!fs.existsSync(this.projectsDir)) {
      return { trajectories, warnings, stats: { scannedFiles, emittedTrajectories: 0, skippedFiles } };
    }

    for (const projEntry of fs.readdirSync(this.projectsDir, { withFileTypes: true })) {
      if (!projEntry.isDirectory()) continue;
      const projDir = path.join(this.projectsDir, projEntry.name);
      for (const entry of fs.readdirSync(projDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
        const file = path.join(projDir, entry.name);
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
        const { trajectory, warning } = this.parseTranscript(file);
        if (warning) warnings.push(warning);
        if (trajectory) {
          const trajWs = trajectory.environment.workspace_root_real ?? '';
          if (options.isWorkspaceExcluded?.(trajWs)) {
            skippedFiles += 1;
            continue;
          }
          // Do NOT advance cursor when skipping for a different --workspace filter!
          if (
            targetWsNorm &&
            trajWs !== targetWsNorm &&
            !trajWs.startsWith(`${targetWsNorm}/`)
          ) {
            continue;
          }
          trajectories.push(trajectory);

          const subDir = path.join(projDir, path.basename(file, '.jsonl'), 'subagents');
          if (fs.existsSync(subDir)) {
            for (const subEntry of fs.readdirSync(subDir, { withFileTypes: true })) {
              if (!subEntry.isFile() || !subEntry.name.endsWith('.jsonl')) continue;
              const subRes = this.parseTranscript(path.join(subDir, subEntry.name), {
                parentId: trajectory.trajectory_id,
                parentStepIndex: 0,
              });
              if (subRes.trajectory) trajectories.push(subRes.trajectory);
            }
          }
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
