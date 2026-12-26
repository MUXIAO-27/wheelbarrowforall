import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import {
  analyzeObservedSignals,
  normalizeStepIndices,
  normalizeWorkspacePath,
  workspaceId,
} from '../../../packages/core/src/index.ts';
import type {
  AdapterSyncOptions,
  AdapterSyncResult,
  HarvesterTrajectoryV2,
  SourceAdapter,
} from '../../../packages/core/src/index.ts';

// OSI-permissive community bridges allowed by license policy (MIT / Apache-2.0)
export const ALLOWED_COMMUNITY_BRIDGES = [
  'agent-sessions',      // MIT (Rust multi-agent parser)
  'seshkit',             // MIT (Python multi-agent parser)
  'ai_session_export',   // MIT (Multi-agent exporter)
] as const;

// Explicitly blocked due to non-OSI restrictive rider
const BLOCKED_BRIDGES = new Set(['cass', 'coding_agent_session_search']);

export function validateBridgeName(name: string): { allowed: boolean; reason?: string } {
  const lower = name.trim().toLowerCase();
  if (BLOCKED_BRIDGES.has(lower)) {
    return {
      allowed: false,
      reason: `Bridge "${name}" is blocked by license policy (non-OSI OpenAI/Anthropic Rider).`,
    };
  }
  if (!(ALLOWED_COMMUNITY_BRIDGES as readonly string[]).includes(lower)) {
    return {
      allowed: false,
      reason: `Bridge "${name}" is not in the audited MIT/Apache-2.0 allowlist.`,
    };
  }
  return { allowed: true };
}

/**
 * Direct ATIF v2.0 file ingest (zero-adapter path for any compliant tool).
 */
export function ingestAtifFile(
  filePath: string,
  workspaceOverride?: string
): HarvesterTrajectoryV2[] {
  const raw = fs.readFileSync(filePath, 'utf8');
  const results: HarvesterTrajectoryV2[] = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const obj = JSON.parse(trimmed) as Partial<HarvesterTrajectoryV2>;
    if (!obj.trajectory_id || !Array.isArray(obj.steps)) {
      throw new Error(`Invalid ATIF trajectory record in ${filePath}: missing trajectory_id or steps`);
    }
    const wsReal = workspaceOverride
      ? normalizeWorkspacePath(workspaceOverride)
      : obj.environment?.workspace_root_real;
    const wsId = wsReal
      ? workspaceId(wsReal)
      : (obj.environment?.workspace_id ?? 'unknown');

    // Enforce strip_cot: true on any ingested record
    const strippedSteps = obj.steps.map((s) => {
      const copy = { ...s } as Record<string, unknown>;
      delete copy.thinking;
      delete copy.reasoning_content;
      return copy as unknown as HarvesterTrajectoryV2['steps'][number];
    });
    const norm = normalizeStepIndices(strippedSteps);
    const steps = norm.steps;

    const observed = analyzeObservedSignals(steps, true);
    results.push({
      schema_version: 'atif-v2.0+harvester-2.1',
      trajectory_id: obj.trajectory_id,
      session_id: obj.session_id ?? obj.trajectory_id,
      started_at: obj.started_at ?? steps[0]?.timestamp ?? new Date().toISOString(),
      updated_at: obj.updated_at ?? steps[steps.length - 1]?.timestamp ?? new Date().toISOString(),
      privacy: obj.privacy === 'private' ? 'private' : 'exportable',
      lineage: obj.lineage ?? { relation: 'root' },
      provenance: {
        source_harness: obj.provenance?.source_harness ?? 'direct-atif',
        source_harness_version: obj.provenance?.source_harness_version,
        source_model: obj.provenance?.source_model,
        adapter_used: 'community-bridge:direct-atif',
        capture_paths: obj.provenance?.capture_paths ?? ['DIRECT'],
        path_b_mode: obj.provenance?.path_b_mode ?? 'none',
        strip_cot: true,
      },
      environment: {
        workspace_id: wsId,
        workspace_root_virtual: obj.environment?.workspace_root_virtual ?? '/workspace/repo',
        workspace_root_real: wsReal,
        os: obj.environment?.os ?? process.platform,
        arch: obj.environment?.arch ?? process.arch,
        shell: obj.environment?.shell ?? (process.platform === 'win32' ? 'powershell' : 'bash'),
        git_branch: obj.environment?.git_branch,
        git_head_sha: obj.environment?.git_head_sha,
        git_dirty_at_start: obj.environment?.git_dirty_at_start ?? false,
        runtime_versions: obj.environment?.runtime_versions ?? {},
        lockfile_hashes: obj.environment?.lockfile_hashes ?? {},
      },
      workspace_rules: obj.workspace_rules ?? [],
      candidate_tools: obj.candidate_tools ?? [],
      git_snapshots: obj.git_snapshots ?? { acceptance_status: 'UNCOMMITTED' },
      observed_signals: norm.renumbered ? observed : (obj.observed_signals ?? observed),
      steps,
      artifacts: obj.artifacts,
      warnings: obj.warnings,
    });
  }

  return results;
}

function isBinaryOnPath(bin: string): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], {
      stdio: 'ignore',
      timeout: 1500,
    });
    return true;
  } catch {
    return false;
  }
}

export class CommunityBridgeAdapter implements SourceAdapter {
  public readonly name = 'community-bridge';
  public readonly tier = 'bridge' as const;
  private readonly enabledBridges: string[];

  constructor(enabledBridges: string[] = [...ALLOWED_COMMUNITY_BRIDGES]) {
    for (const b of enabledBridges) {
      const check = validateBridgeName(b);
      if (!check.allowed) {
        throw new Error(check.reason);
      }
    }
    this.enabledBridges = enabledBridges;
  }

  detect(): boolean {
    return this.enabledBridges.some((b) => isBinaryOnPath(b));
  }

  async sync(_options: AdapterSyncOptions): Promise<AdapterSyncResult> {
    const warnings: string[] = [];
    const found = this.enabledBridges.filter((b) => isBinaryOnPath(b));
    if (found.length === 0) {
      return {
        trajectories: [],
        warnings: ['No external MIT community parser binaries on PATH (optional; use `harvester ingest --atif <file>` for direct import).'],
        stats: { scannedFiles: 0, emittedTrajectories: 0, skippedFiles: 0 },
      };
    }

    for (const bin of found) {
      try {
        const ver = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 2000 }).trim();
        warnings.push(
          `Detected optional MIT parser "${bin}" (${ver || 'installed'}). Export sessions to ATIF JSONL and import via \`harvester ingest --atif <file>\` (experimental bridge).`
        );
      } catch {
        warnings.push(`Detected "${bin}" on PATH; auto-invocation skipped safely.`);
      }
    }

    return {
      trajectories: [],
      warnings,
      stats: { scannedFiles: found.length, emittedTrajectories: 0, skippedFiles: 0 },
    };
  }
}
