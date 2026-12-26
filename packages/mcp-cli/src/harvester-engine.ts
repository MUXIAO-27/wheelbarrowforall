import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BlobStore,
  HarvesterStore,
  PathVirtualizer,
  SecretScrubber,
  addCustomRedactWord,
  analyzeObservedSignals,
  detectRepoLicense,
  getDefaultDataDir,
  getLegacyDataDir,
  getPackageVersion,
  loadCustomRedactWords,
  normalizeWorkspacePath,
  parseDurationMs,
  removeCustomRedactWord,
  resolvePackageRoot,
  workspaceId,
} from '../../core/src/index.ts';
import type {
  AdapterHealth,
  CompactResult,
  DpoPreferencePair,
  ExportOptions,
  ExportReport,
  HarvesterTrajectoryV2,
  RepoLicenseResult,
  SessionSummary,
  SnapshotRecord,
  SourceAdapter,
  StorageStats,
  TrajectoryPrivacy,
} from '../../core/src/index.ts';
import { ShadowSnapshotEngine, probeEnvironment } from '../../shadow-git/src/index.ts';
import type { ProxyCapturedExchange, OtlpCapturedEvent } from '../../proxy-otel/src/index.ts';
import {
  DEFAULT_PROFILES_DIR,
  exportFourTracks,
  loadTargetProfile,
  scaffoldProfileYaml,
} from '../../retarget/src/index.ts';
import { AntigravityAdapter } from '../../../adapters/antigravity/src/index.ts';
import { CodexAdapter } from '../../../adapters/codex/src/adapter.ts';
import { ClaudeCodeAdapter } from '../../../adapters/claude-code/src/adapter.ts';
import {
  CommunityBridgeAdapter,
  ingestAtifFile,
} from '../../../adapters/community-bridge/src/adapter.ts';
import {
  getDaemonStatus,
  installDaemonAutostart,
  startDaemonBackground,
} from './daemon.ts';
import { getScheduleStatus, installDailySchedule } from './scheduler.ts';
import { renderHarvesterSkillMd } from './skill-template.ts';

function resolveMcpEntryCommand(): { command: string; args: string[] } {
  const pkgRoot = resolvePackageRoot(import.meta.url);
  const distMcp = path.join(pkgRoot, 'dist', 'packages', 'mcp-cli', 'src', 'mcp-server.js');
  if (fs.existsSync(distMcp)) {
    return { command: 'node', args: [distMcp] };
  }
  const srcMcp = path.join(pkgRoot, 'packages', 'mcp-cli', 'src', 'mcp-server.ts');
  return { command: 'node', args: ['--no-warnings', srcMcp] };
}

export function resolveDshPatchPath(
  homeDir = os.homedir(),
  preferredProfile?: string
): { targetPath: string; profile: string } {
  if (preferredProfile) {
    if (!/^[a-zA-Z0-9._-]+$/.test(preferredProfile)) {
      throw new Error(`Invalid DSH profile name: "${preferredProfile}"`);
    }
    return {
      profile: preferredProfile,
      targetPath: path.join(homeDir, '.dsh', 'profiles', preferredProfile, 'cordis.patch.yml'),
    };
  }
  const profilesRoot = path.join(homeDir, '.dsh', 'profiles');
  for (const candidate of ['desktop', 'web']) {
    const dir = path.join(profilesRoot, candidate);
    if (fs.existsSync(path.join(dir, 'cordis.patch.yml')) || fs.existsSync(dir)) {
      return { profile: candidate, targetPath: path.join(dir, 'cordis.patch.yml') };
    }
  }
  if (fs.existsSync(profilesRoot)) {
    try {
      for (const entry of fs.readdirSync(profilesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const patchFile = path.join(profilesRoot, entry.name, 'cordis.patch.yml');
        if (fs.existsSync(patchFile)) {
          return { profile: entry.name, targetPath: patchFile };
        }
      }
    } catch {
      // ignore unreadable profiles root
    }
  }
  return {
    profile: 'desktop',
    targetPath: path.join(profilesRoot, 'desktop', 'cordis.patch.yml'),
  };
}

export function upsertTomlSection(
  existingText: string,
  sectionHeader: string,
  sectionBody: string
): string {
  const escaped = sectionHeader.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(`^\\s*\\[${escaped}\\]\\s*(?:#.*)?$`);
  const nextHeaderRe = /^\s*\[/;
  const lines = existingText ? existingText.split(/\r?\n/) : [];
  const blockLines = [`[${sectionHeader}]`, ...sectionBody.trim().split(/\r?\n/)];

  let startIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (headerRe.test(lines[i])) {
      startIdx = i;
      break;
    }
  }

  if (startIdx !== -1) {
    let endIdx = lines.length;
    for (let i = startIdx + 1; i < lines.length; i++) {
      if (nextHeaderRe.test(lines[i])) {
        endIdx = i;
        break;
      }
    }
    const replacement =
      endIdx < lines.length ? [...blockLines, ''] : [...blockLines];
    const updated = [...lines.slice(0, startIdx), ...replacement, ...lines.slice(endIdx)];
    return `${updated.join('\n').trimEnd()}\n`;
  }

  const trimmed = existingText.trimEnd();
  const sep = trimmed.length > 0 ? '\n\n' : '';
  return `${trimmed}${sep}${blockLines.join('\n')}\n`;
}

export interface HarvesterEngineOptions {
  dataDir?: string;
  profilesDir?: string;
  adapters?: SourceAdapter[];
  snapshotBackend?: 'auto' | 'git' | 'native-cas';
}

export class HarvesterEngine {
  public readonly version: string;
  public readonly dataDir: string;
  public readonly profilesDir: string;
  public readonly userProfilesDir: string;
  public readonly store: HarvesterStore;
  public readonly blobs: BlobStore;
  public readonly shadow: ShadowSnapshotEngine;
  public readonly adapters: SourceAdapter[];
  private syncQueue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: HarvesterEngineOptions = {}) {
    this.version = getPackageVersion(import.meta.url);
    this.dataDir = options.dataDir ? path.resolve(options.dataDir) : getDefaultDataDir();
    this.profilesDir = options.profilesDir ?? DEFAULT_PROFILES_DIR;
    this.userProfilesDir = path.join(this.dataDir, 'profiles');
    this.store = new HarvesterStore(this.dataDir);
    this.blobs = new BlobStore(this.dataDir);
    this.shadow = new ShadowSnapshotEngine(this.dataDir, options.snapshotBackend ?? 'auto');
    this.adapters = options.adapters ?? [
      new AntigravityAdapter(),
      new CodexAdapter(),
      new ClaudeCodeAdapter(),
      new CommunityBridgeAdapter(),
    ];
  }

  /**
   * 3-layer blacklist privacy check:
   * Walks from the workspace directory up to the filesystem root, checking:
   * 1. `.harvester-private` marker file.
   * 2. Workspace ID listed in SQLite `ignored_workspaces`.
   */
  isWorkspaceExcluded(workspacePath: string): boolean {
    if (!workspacePath) return false;
    let cur = path.resolve(workspacePath);
    while (true) {
      const norm = normalizeWorkspacePath(cur);
      if (this.store.isWorkspaceIgnored(workspaceId(norm))) {
        return true;
      }
      for (const markerName of ['.wheelbarrow-private', '.harvester-private']) {
        const markerPath = path.join(cur, markerName);
        try {
          if (fs.existsSync(markerPath)) return true;
        } catch {
          // ignore inaccessible paths
        }
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return false;
  }

  ignoreWorkspace(
    workspacePath: string,
    opts: { createMarker?: boolean } = {}
  ): { workspace_id: string; workspace_path: string; markerPath?: string } {
    const resolved = path.resolve(workspacePath);
    const norm = normalizeWorkspacePath(resolved);
    const wsId = workspaceId(norm);
    this.store.addIgnoredWorkspace(wsId, norm);
    let markerPath: string | undefined;
    if (opts.createMarker && fs.existsSync(resolved)) {
      markerPath = path.join(resolved, '.wheelbarrow-private');
      if (!fs.existsSync(markerPath)) {
        fs.writeFileSync(
          markerPath,
          '# Presence of this file excludes this workspace from Wheelbarrow (小推车).\n',
          'utf8'
        );
      }
    }
    return { workspace_id: wsId, workspace_path: norm, markerPath };
  }

  unignoreWorkspace(workspacePath: string): {
    workspace_id: string;
    removed: boolean;
    removedMarker: boolean;
  } {
    const resolved = path.resolve(workspacePath);
    const wsId = workspaceId(resolved);
    const removed = this.store.removeIgnoredWorkspace(wsId);
    let removedMarker = false;
    for (const markerName of ['.wheelbarrow-private', '.harvester-private']) {
      const markerPath = path.join(resolved, markerName);
      if (fs.existsSync(markerPath)) {
        fs.rmSync(markerPath, { force: true });
        removedMarker = true;
      }
    }
    return { workspace_id: wsId, removed, removedMarker };
  }

  listIgnoredWorkspaces(): Array<{ workspace_id: string; workspace_path: string; created_at: string }> {
    return this.store.listIgnoredWorkspaces();
  }

  /**
   * Scrubs secrets & virtualizes paths BEFORE writing any >16 KiB observation to BlobStore.
   * Ensures zero unredacted secrets are persisted into blobs/sha256/.
   */
  private scrubAndVirtualize(trajectory: HarvesterTrajectoryV2): {
    trajectory: HarvesterTrajectoryV2;
    redactions: number;
  } {
    const scrubber = new SecretScrubber({
      customWords: loadCustomRedactWords(this.dataDir),
      redactPii: true,
    });
    const virt = new PathVirtualizer(
      trajectory.environment.workspace_root_real,
      trajectory.environment.workspace_root_virtual
    );

    const scrubbedSteps = trajectory.steps.map((step) => {
      const copy = { ...step };
      copy.content = virt.virtualizeText(scrubber.scrubText(step.content));
      if (step.actions) {
        copy.actions = step.actions.map((a) => {
          const fullRaw = a.raw_observation ?? a.observation_preview;
          const cleanFull = virt.virtualizeText(scrubber.scrubText(fullRaw));
          const inlined = this.blobs.inlineOrBlob(cleanFull);
          const cleanAction = {
            ...a,
            arguments: virt.virtualizeValue(scrubber.scrubValue(a.arguments)),
            observation_preview: inlined.preview,
            observation_blob_ref: inlined.blobRef ?? a.observation_blob_ref,
          };
          // Drop transient full raw text before persisting JSONL
          delete cleanAction.raw_observation;
          return cleanAction;
        });
      }
      return copy;
    });

    const scrubbedRules = trajectory.workspace_rules.map((r) => ({
      ...r,
      content_preview: virt.virtualizeText(scrubber.scrubText(r.content_preview)),
    }));

    const scrubbedArtifacts = trajectory.artifacts?.map((art) => ({
      ...art,
      preview: virt.virtualizeText(scrubber.scrubText(art.preview)),
    }));

    const out: HarvesterTrajectoryV2 = {
      ...trajectory,
      workspace_rules: scrubbedRules,
      artifacts: scrubbedArtifacts,
      steps: scrubbedSteps,
      provenance: {
        ...trajectory.provenance,
        strip_cot: true,
      },
    };
    return { trajectory: out, redactions: scrubber.redactionCount };
  }

  init(): {
    version: string;
    dataDir: string;
    snapshotBackend: 'git' | 'native-cas';
    paused: boolean;
    ignoredWorkspaces: number;
    adapters: AdapterHealth[];
  } {
    fs.mkdirSync(path.join(this.dataDir, 'spool', 'antigravity'), { recursive: true });
    fs.mkdirSync(path.join(this.dataDir, 'exports'), { recursive: true });
    fs.mkdirSync(this.userProfilesDir, { recursive: true });

    const adapterStatuses: AdapterHealth[] = [];
    for (const adapter of this.adapters) {
      let detected = false;
      try {
        detected = adapter.detect();
      } catch {
        detected = false;
      }
      const health: AdapterHealth = {
        adapter: adapter.name,
        tier: adapter.tier,
        status: detected ? 'ok' : 'unavailable',
        detected,
        synced_count: 0,
        message: detected ? 'Detected local session store.' : 'Not detected on this machine.',
      };
      this.store.recordAdapterHealth(health);
      adapterStatuses.push(health);
    }

    return {
      version: this.version,
      dataDir: this.dataDir,
      snapshotBackend: this.shadow.activeBackend(),
      paused: this.isPaused(),
      ignoredWorkspaces: this.store.listIgnoredWorkspaces().length,
      adapters: adapterStatuses,
    };
  }

  isPaused(): boolean {
    if (this.store.getConfig('paused') !== 'true') return false;
    const until = this.store.getConfig('paused_until');
    if (until) {
      const untilMs = Date.parse(until);
      if (!Number.isNaN(untilMs) && Date.now() >= untilMs) {
        this.store.setConfig('paused', 'false');
        this.store.setConfig('paused_until', '');
        return false;
      }
    }
    return true;
  }

  setPaused(paused: boolean, forDuration?: string): { paused: boolean; paused_until?: string } {
    if (!paused) {
      this.store.setConfig('paused', 'false');
      this.store.setConfig('paused_until', '');
      return { paused: false };
    }
    this.store.setConfig('paused', 'true');
    if (forDuration) {
      const ms = parseDurationMs(forDuration);
      if (Number.isNaN(ms) || ms <= 0) {
        throw new Error(`Invalid duration for --for: "${forDuration}" (use e.g. 30m, 2h, 1d)`);
      }
      const untilIso = new Date(Date.now() + ms).toISOString();
      this.store.setConfig('paused_until', untilIso);
      return { paused: true, paused_until: untilIso };
    }
    this.store.setConfig('paused_until', '');
    return { paused: true };
  }

  markTrajectoryPrivacy(
    trajectoryId: string,
    privacy: TrajectoryPrivacy
  ): { trajectory_id: string; privacy: TrajectoryPrivacy; updated: boolean } {
    const updated = this.store.setTrajectoryPrivacy(trajectoryId, privacy);
    return { trajectory_id: trajectoryId, privacy, updated };
  }

  status(): {
    version: string;
    dataDir: string;
    snapshotBackend: 'git' | 'native-cas';
    paused: boolean;
    paused_until?: string;
    sessionCount: number;
    dpoPairCount: number;
    proxyExchangeCount: number;
    telemetryEventCount: number;
    ignoredWorkspaceCount: number;
    customRedactWordCount: number;
    legacyDataDirDetected?: string;
    lastReportPath?: string;
    daemon: ReturnType<typeof getDaemonStatus>;
    schedule: ReturnType<typeof getScheduleStatus>;
    storage: StorageStats;
    adapters: AdapterHealth[];
  } {
    const existingHealth = this.store.getAdapterHealth();
    const health =
      existingHealth.length > 0
        ? existingHealth
        : this.adapters.map((a) => {
            const det = (() => {
              try {
                return a.detect();
              } catch {
                return false;
              }
            })();
            return {
              adapter: a.name,
              tier: a.tier,
              status: (det ? 'ok' : 'unavailable') as AdapterHealth['status'],
              detected: det,
              synced_count: 0,
            };
          });
    const paused = this.isPaused();
    const pausedUntil = paused ? (this.store.getConfig('paused_until') || undefined) : undefined;
    const legacyDir = getLegacyDataDir();
    const legacyDetected =
      legacyDir !== this.dataDir && fs.existsSync(legacyDir) ? legacyDir : undefined;
    return {
      version: this.version,
      dataDir: this.dataDir,
      snapshotBackend: this.shadow.activeBackend(),
      paused,
      paused_until: pausedUntil,
      sessionCount: this.store.countSessions(),
      dpoPairCount: this.store.countDpoPairs(),
      proxyExchangeCount: this.store.countProxyExchanges(),
      telemetryEventCount: this.store.countTelemetryEvents(),
      ignoredWorkspaceCount: this.store.listIgnoredWorkspaces().length,
      customRedactWordCount: loadCustomRedactWords(this.dataDir).length,
      legacyDataDirDetected: legacyDetected,
      lastReportPath: this.store.getConfig('last_report_path') || undefined,
      daemon: getDaemonStatus(this.dataDir),
      schedule: getScheduleStatus(this.store),
      storage: this.store.getStorageStats(),
      adapters: health,
    };
  }

  addWatchedWorkspace(workspacePath: string): { workspace_id: string; workspace_path: string } {
    const resolved = path.resolve(workspacePath);
    const norm = normalizeWorkspacePath(resolved);
    const wsId = workspaceId(norm);
    this.store.addWatchedWorkspace(wsId, norm);
    return { workspace_id: wsId, workspace_path: norm };
  }

  listWatchedWorkspaces(): Array<{ workspace_id: string; workspace_path: string; added_at: string }> {
    return this.store.listWatchedWorkspaces();
  }

  addRedactWord(word: string): { path: string; words: string[]; added: boolean } {
    return addCustomRedactWord(this.dataDir, word);
  }

  removeRedactWord(word: string): { path: string; words: string[]; removed: boolean } {
    return removeCustomRedactWord(this.dataDir, word);
  }

  listRedactWords(): string[] {
    return loadCustomRedactWords(this.dataDir);
  }

  recordSnapshot(
    workspacePath: string,
    phase: SnapshotRecord['phase'],
    trajectoryId?: string
  ): SnapshotRecord | null {
    if (this.isPaused() || this.isWorkspaceExcluded(workspacePath)) {
      return null;
    }
    const snap = this.shadow.captureSnapshot(workspacePath, phase, trajectoryId);
    this.store.saveSnapshot(snap.record);
    return snap.record;
  }

  /**
   * Correlates recorded workspace snapshots (T0, T_agent_end, T_human_final) to a trajectory,
   * runs evaluateAcceptance(), persists scrubbed diff blobs, and saves deduplicated DPO pairs.
   */
  private correlateSnapshotsAndEvaluate(
    traj: HarvesterTrajectoryV2,
    scrubber: SecretScrubber
  ): HarvesterTrajectoryV2 {
    const wsReal = traj.environment.workspace_root_real;
    if (!wsReal) return traj;

    const snaps = this.store.getSnapshotsForWorkspace(traj.environment.workspace_id);
    if (snaps.length === 0) return traj;

    const startMs = Date.parse(traj.started_at);
    const endMs = Date.parse(traj.updated_at);

    // Choose baseline snapshot: prefer latest T0/T_agent_end/T_human_final at or before session start
    const priorBaselines = !Number.isNaN(startMs)
      ? snaps.filter(
          (s) =>
            (s.phase === 'T0' || s.phase === 'T_agent_end' || s.phase === 'T_human_final') &&
            Date.parse(s.created_at) <= startMs
        )
      : [];
    const t0FallbackCandidates = snaps.filter(
      (s) => s.phase === 'T0' && (Number.isNaN(startMs) || Date.parse(s.created_at) <= startMs + 60_000)
    );
    const t0Snap =
      priorBaselines[priorBaselines.length - 1] ??
      t0FallbackCandidates[t0FallbackCandidates.length - 1] ??
      snaps.find((s) => s.phase === 'T0');
    if (!t0Snap) return traj;

    const t0Ms = Date.parse(t0Snap.created_at);
    const endCandidates = snaps.filter((s) => {
      if (s.id === t0Snap.id) return false;
      if (s.phase !== 'T_agent_end' && s.phase !== 'T_step') return false;
      const sMs = Date.parse(s.created_at);
      const afterBaseline = t0Snap.phase === 'T0' ? sMs >= t0Ms : sMs > t0Ms;
      return afterBaseline && (Number.isNaN(endMs) || sMs <= endMs + 120_000);
    });
    const tEndSnap = endCandidates[endCandidates.length - 1];
    if (!tEndSnap) {
      return {
        ...traj,
        git_snapshots: { ...traj.git_snapshots, t0_tree: t0Snap.tree_sha },
      };
    }

    const tEndMs = Date.parse(tEndSnap.created_at);
    const nextAgentEnd = snaps.find(
      (s) => s.phase === 'T_agent_end' && s.id !== tEndSnap.id && Date.parse(s.created_at) > tEndMs
    );
    const nextAgentEndMs = nextAgentEnd ? Date.parse(nextAgentEnd.created_at) : Infinity;
    const tHumanSnap = snaps.find((s) => {
      if (s.phase !== 'T_human_final') return false;
      const sMs = Date.parse(s.created_at);
      return sMs >= tEndMs && sMs < nextAgentEndMs;
    });

    const evalRes = this.shadow.evaluateAcceptance(
      wsReal,
      t0Snap.tree_sha,
      tEndSnap.tree_sha,
      tHumanSnap?.tree_sha
    );

    const agentDiffClean = scrubber.scrubText(evalRes.agentDiff.unifiedDiff);
    const agentDiffBlob = agentDiffClean ? this.blobs.put(agentDiffClean) : undefined;
    const humanPostClean = evalRes.humanPostEditDiff?.unifiedDiff
      ? scrubber.scrubText(evalRes.humanPostEditDiff.unifiedDiff)
      : undefined;
    const humanPostBlob = humanPostClean ? this.blobs.put(humanPostClean) : undefined;
    const finalDiffClean = evalRes.finalDiff?.unifiedDiff
      ? scrubber.scrubText(evalRes.finalDiff.unifiedDiff)
      : undefined;
    const finalDiffBlob = finalDiffClean ? this.blobs.put(finalDiffClean) : undefined;

    if (
      evalRes.acceptanceStatus === 'COMMITTED_WITH_EDITS' &&
      agentDiffBlob &&
      finalDiffBlob &&
      traj.privacy !== 'private'
    ) {
      const firstUser = traj.steps.find((s) => s.role === 'user');
      const pair: DpoPreferencePair = {
        pair_id: `dpo_hpe_${traj.trajectory_id}`,
        trajectory_id: traj.trajectory_id,
        workspace_id: traj.environment.workspace_id,
        pair_source: 'HUMAN_POST_EDIT',
        prompt: firstUser ? [{ role: 'user', content: firstUser.content }] : [],
        rejected: [{ role: 'assistant', content: `\`\`\`diff\n${agentDiffClean}\n\`\`\`` }],
        chosen: [{ role: 'assistant', content: `\`\`\`diff\n${finalDiffClean}\n\`\`\`` }],
        overlap_ratio: evalRes.overlapRatio,
        evidence_diff_blob: humanPostBlob ?? finalDiffBlob,
        created_at: new Date().toISOString(),
      };
      this.store.saveDpoPair(pair);
    }

    return {
      ...traj,
      provenance: {
        ...traj.provenance,
        capture_paths: [...new Set([...traj.provenance.capture_paths, 'C'])] as HarvesterTrajectoryV2['provenance']['capture_paths'],
      },
      git_snapshots: {
        t0_tree: t0Snap.tree_sha,
        t_agent_end_tree: tEndSnap.tree_sha,
        t_human_final_tree: tHumanSnap?.tree_sha,
        agent_diff_blob: agentDiffBlob,
        human_post_edit_diff_blob: humanPostBlob,
        final_diff_blob: finalDiffBlob,
        overlap_ratio: evalRes.overlapRatio,
        acceptance_status: evalRes.acceptanceStatus,
      },
    };
  }

  async waitForIdle(): Promise<void> {
    await this.syncQueue.catch(() => {
      // ignore prior sync error on drain
    });
  }

  async syncWorkspace(params: {
    workspacePath?: string;
    since?: string;
    sources?: string[];
    force?: boolean;
  } = {}): Promise<{
    paused: boolean;
    excluded?: boolean;
    repairedInconsistent?: boolean;
    syncedTrajectories: number;
    redactions: number;
    warnings: string[];
    adapterResults: AdapterHealth[];
  }> {
    let resolveResult!: (v: Awaited<ReturnType<HarvesterEngine['syncWorkspaceInternal']>>) => void;
    let rejectResult!: (err: unknown) => void;
    const resultPromise = new Promise<Awaited<ReturnType<HarvesterEngine['syncWorkspaceInternal']>>>(
      (resolve, reject) => {
        resolveResult = resolve;
        rejectResult = reject;
      }
    );

    this.syncQueue = this.syncQueue
      .catch(() => {
        // keep queue healthy after a failed sync
      })
      .then(async () => {
        if (this.closed) {
          resolveResult({
            paused: false,
            syncedTrajectories: 0,
            redactions: 0,
            warnings: ['Wheelbarrow engine is closing; sync skipped.'],
            adapterResults: [],
          });
          return;
        }
        try {
          resolveResult(await this.syncWorkspaceInternal(params));
        } catch (err) {
          rejectResult(err);
        }
      });

    return resultPromise;
  }

  private async syncWorkspaceInternal(params: {
    workspacePath?: string;
    since?: string;
    sources?: string[];
    force?: boolean;
  } = {}): Promise<{
    paused: boolean;
    excluded?: boolean;
    repairedInconsistent?: boolean;
    syncedTrajectories: number;
    redactions: number;
    warnings: string[];
    adapterResults: AdapterHealth[];
  }> {
    if (this.isPaused()) {
      return {
        paused: true,
        syncedTrajectories: 0,
        redactions: 0,
        warnings: ['Wheelbarrow is currently paused. Run `wheelbarrow resume` to re-enable.'],
        adapterResults: this.store.getAdapterHealth(),
      };
    }

    if (params.workspacePath && this.isWorkspaceExcluded(params.workspacePath)) {
      return {
        paused: false,
        excluded: true,
        syncedTrajectories: 0,
        redactions: 0,
        warnings: [`Workspace is excluded by privacy blacklist (.wheelbarrow-private or wheelbarrow ignore): ${params.workspacePath}`],
        adapterResults: this.store.getAdapterHealth(),
      };
    }

    if (params.workspacePath && fs.existsSync(params.workspacePath)) {
      this.addWatchedWorkspace(params.workspacePath);
    }

    const sinceMs = params.since ? Date.now() - parseDurationMs(params.since) : undefined;
    if (sinceMs !== undefined && Number.isNaN(sinceMs)) {
      throw new Error(`Invalid duration for --since: "${params.since}" (use e.g. 2h, 24h, 7d)`);
    }

    const sourceFilter =
      params.sources && params.sources.length > 0
        ? new Set(params.sources.map((s) => s.toLowerCase()))
        : null;

    let envInfo: ReturnType<typeof probeEnvironment> | undefined;
    const customWords = loadCustomRedactWords(this.dataDir);
    const envScrubber = new SecretScrubber({ customWords, redactPii: true });
    if (params.workspacePath && fs.existsSync(params.workspacePath)) {
      envInfo = probeEnvironment(params.workspacePath, this.blobs, (t) => envScrubber.scrubText(t));
    }

    const licenseCache = new Map<string, RepoLicenseResult>();
    const resolveLicense = (wsReal: string): RepoLicenseResult => {
      const key = normalizeWorkspacePath(wsReal);
      const cached = licenseCache.get(key);
      if (cached) return cached;
      const detected = detectRepoLicense(wsReal);
      licenseCache.set(key, detected);
      return detected;
    };

    const warnings: string[] = [];
    const adapterResults: AdapterHealth[] = [];
    let totalSynced = 0;
    let totalRedactions = 0;

    // Auto-heal legacy partial sessions (step_count != COUNT(steps)) left by older versions
    const autoHeal = !params.force && this.store.hasInconsistentSessions();
    const effectiveForce = Boolean(params.force || autoHeal);
    if (autoHeal) {
      warnings.push(
        'Detected inconsistent legacy session rows (step_count mismatch); performing automatic self-healing resync.'
      );
    }

    for (const adapter of this.adapters) {
      if (
        sourceFilter &&
        !sourceFilter.has(adapter.name.toLowerCase()) &&
        !sourceFilter.has(adapter.name.replace('adapter-', '').toLowerCase())
      ) {
        continue;
      }
      const detected = (() => {
        try {
          return adapter.detect();
        } catch {
          return false;
        }
      })();

      try {
        // Buffer cursor updates and commit ONLY after all trajectories persist without error
        const pendingCursors: Array<{ key: string; val: Record<string, unknown> }> = [];
        const res = await adapter.sync({
          workspacePath: params.workspacePath,
          sinceMs,
          dataDir: this.dataDir,
          isWorkspaceExcluded: (ws) => this.isWorkspaceExcluded(ws),
          getCursor: (key) => (effectiveForce ? null : this.store.getCursor(adapter.name, key)),
          setCursor: (key, val) => pendingCursors.push({ key, val }),
        });
        warnings.push(...res.warnings);

        for (let traj of res.trajectories) {
          if (envInfo) {
            traj = {
              ...traj,
              environment: {
                ...traj.environment,
                ...envInfo.environment,
              },
              workspace_rules:
                envInfo.workspace_rules.length > 0 ? envInfo.workspace_rules : traj.workspace_rules,
            };
          } else if (!traj.environment.repo_license && traj.environment.workspace_root_real) {
            const lic = resolveLicense(traj.environment.workspace_root_real);
            traj = {
              ...traj,
              environment: {
                ...traj.environment,
                repo_license: lic.license,
                repo_license_category: lic.category,
              },
            };
          }

          const scrubbed = this.scrubAndVirtualize(traj);
          const diffScrubber = new SecretScrubber({ customWords, redactPii: true });
          const correlated = this.correlateSnapshotsAndEvaluate(scrubbed.trajectory, diffScrubber);
          correlated.observed_signals = analyzeObservedSignals(correlated.steps, true);
          totalRedactions += scrubbed.redactions + diffScrubber.redactionCount;

          this.store.appendEvent(correlated.trajectory_id, correlated.started_at, {
            event: 'sync',
            timestamp: new Date().toISOString(),
            adapter: adapter.name,
            steps: correlated.steps.length,
          });
          this.store.saveTrajectory(correlated);
          totalSynced += 1;
        }

        for (const c of pendingCursors) {
          this.store.setCursor(adapter.name, c.key, c.val);
        }

        const health: AdapterHealth = {
          adapter: adapter.name,
          tier: adapter.tier,
          status: detected ? 'ok' : 'unavailable',
          detected,
          last_sync_at: new Date().toISOString(),
          synced_count: res.trajectories.length,
          message: res.warnings[0] ?? `Synced ${res.trajectories.length} trajectories.`,
        };
        this.store.recordAdapterHealth(health);
        adapterResults.push(health);
      } catch (err) {
        const msg = (err as Error).message;
        warnings.push(`[${adapter.name}] isolated error: ${msg}`);
        const health: AdapterHealth = {
          adapter: adapter.name,
          tier: adapter.tier,
          status: 'error',
          detected,
          last_sync_at: new Date().toISOString(),
          synced_count: 0,
          message: msg,
        };
        this.store.recordAdapterHealth(health);
        adapterResults.push(health);
      }
    }

    // Keep SQLite WAL bounded after sync batches
    this.store.checkpointWal();

    return {
      paused: false,
      repairedInconsistent: autoHeal ? !this.store.hasInconsistentSessions() : undefined,
      syncedTrajectories: totalSynced,
      redactions: totalRedactions,
      warnings,
      adapterResults,
    };
  }

  ingestProxyExchange(exchange: ProxyCapturedExchange): void {
    if (this.isPaused()) return;
    const scrubber = new SecretScrubber({
      customWords: loadCustomRedactWords(this.dataDir),
      redactPii: true,
    });
    const cleaned = {
      ...exchange,
      system_prompt: exchange.system_prompt ? scrubber.scrubText(exchange.system_prompt) : undefined,
      messages: scrubber.scrubValue(exchange.messages),
      assistant_content: scrubber.scrubText(exchange.assistant_content),
      tool_calls: scrubber.scrubValue(exchange.tool_calls),
    };
    this.store.saveProxyExchange({
      id: cleaned.id,
      timestamp: cleaned.timestamp,
      protocol: cleaned.protocol,
      model: cleaned.model,
      endpoint: cleaned.endpoint,
      payload_json: JSON.stringify(cleaned),
    });

    // Also synthesize an ATIF v2.0 record so proxy captures are immediately inspectable/exportable
    const steps: HarvesterTrajectoryV2['steps'] = [];
    let idx = 0;
    if (cleaned.system_prompt) {
      steps.push({ step_index: idx++, timestamp: cleaned.timestamp, role: 'system', content: cleaned.system_prompt });
    }
    for (const m of cleaned.messages) {
      const r = String(m.role ?? 'user');
      if (r === 'user' || r === 'assistant' || r === 'system') {
        steps.push({
          step_index: idx++,
          timestamp: cleaned.timestamp,
          role: r,
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
        });
      }
    }
    steps.push({
      step_index: idx++,
      timestamp: cleaned.timestamp,
      role: 'assistant',
      content: cleaned.assistant_content,
      actions:
        cleaned.tool_calls.length > 0
          ? cleaned.tool_calls.map((tc, i) => ({
              action_id: tc.id ?? `${cleaned.id}_${i}`,
              tool_name: tc.name,
              arguments: tc.arguments,
              duration_ms: cleaned.latency_ms,
              observation_preview: '',
              is_error: cleaned.status_code >= 400,
            }))
          : undefined,
    });

    const traj: HarvesterTrajectoryV2 = {
      schema_version: 'atif-v2.0+harvester-2.1',
      trajectory_id: `tr_px_${cleaned.id}`,
      session_id: cleaned.id,
      started_at: cleaned.timestamp,
      updated_at: cleaned.timestamp,
      privacy: 'exportable',
      lineage: { relation: 'root' },
      provenance: {
        source_harness: `proxy-${cleaned.protocol}`,
        source_model: cleaned.model,
        adapter_used: `proxy-otel@${this.version}`,
        capture_paths: ['B'],
        path_b_mode: 'http_proxy',
        strip_cot: true,
      },
      environment: {
        workspace_id: 'proxy_global',
        workspace_root_virtual: '/workspace/repo',
        os: `${os.platform()} ${os.release()}`,
        arch: os.arch(),
        shell: process.platform === 'win32' ? 'powershell' : 'bash',
        git_dirty_at_start: false,
        runtime_versions: { node: process.version },
        lockfile_hashes: {},
      },
      workspace_rules: [],
      candidate_tools: cleaned.tools,
      git_snapshots: { acceptance_status: 'UNCOMMITTED' },
      observed_signals: analyzeObservedSignals(steps, false),
      steps,
    };
    this.store.saveTrajectory(traj);
  }

  ingestOtlpEvent(event: OtlpCapturedEvent): void {
    if (this.isPaused()) return;
    const scrubber = new SecretScrubber({
      customWords: loadCustomRedactWords(this.dataDir),
      redactPii: true,
    });
    this.store.saveTelemetryEvent({
      kind: event.kind,
      name: event.name,
      duration_ms: event.duration_ms,
      received_at: event.received_at,
      attributes_json: JSON.stringify(scrubber.scrubValue(event.attributes)),
    });
  }

  ingestAtif(filePath: string, workspacePath?: string): {
    ingested: number;
    trajectoryIds: string[];
    redactions: number;
  } {
    const rawList = ingestAtifFile(filePath, workspacePath);
    const ids: string[] = [];
    let redactions = 0;

    for (let raw of rawList) {
      if (!raw.environment.repo_license) {
        const licWs = workspacePath ?? raw.environment.workspace_root_real;
        if (licWs && fs.existsSync(licWs)) {
          const lic = detectRepoLicense(licWs);
          raw = {
            ...raw,
            environment: {
              ...raw.environment,
              repo_license: lic.license,
              repo_license_category: lic.category,
            },
          };
        }
      }
      const scrubbed = this.scrubAndVirtualize(raw);
      redactions += scrubbed.redactions;
      this.store.saveTrajectory(scrubbed.trajectory);
      ids.push(scrubbed.trajectory.trajectory_id);
    }

    return { ingested: ids.length, trajectoryIds: ids, redactions };
  }

  listSessions(filter: {
    workspacePath?: string;
    onlyVerified?: boolean;
    limit?: number;
    includePrivate?: boolean;
  } = {}): SessionSummary[] {
    return this.store.listSessions({
      workspaceId: filter.workspacePath ? workspaceId(filter.workspacePath) : undefined,
      onlyVerified: filter.onlyVerified,
      limit: filter.limit,
      includePrivate: filter.includePrivate,
    });
  }

  inspectTrajectory(trajectoryId: string): HarvesterTrajectoryV2 | null {
    return this.store.getTrajectory(trajectoryId);
  }

  exportDataset(options: Omit<ExportOptions, 'outputDir'> & {
    workspacePath?: string;
    outputDir?: string;
  }): ExportReport {
    const wsId =
      options.workspaceId ??
      (options.workspacePath ? workspaceId(options.workspacePath) : undefined);

    // No silent 1000-row cap on export!
    const summaries = this.store.listSessions({
      workspaceId: wsId,
      trajectoryIds: options.trajectoryIds,
      limit: 0,
      includePrivate: true,
    });

    const trajectories: HarvesterTrajectoryV2[] = [];
    for (const s of summaries) {
      const t = this.store.getTrajectory(s.trajectory_id);
      if (t) trajectories.push(t);
    }

    const profile = loadTargetProfile(options.profileId, this.profilesDir, this.userProfilesDir);
    const batchStamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const outputDir =
      options.outputDir ?? path.join(this.dataDir, 'exports', batchStamp);

    const loadSnapshots = (t: HarvesterTrajectoryV2) => {
      const wsReal = t.environment.workspace_root_real;
      if (!wsReal || !t.git_snapshots.t0_tree || !t.git_snapshots.t_agent_end_tree) {
        return {};
      }
      return {
        t0Files: this.shadow.loadTreeFiles(wsReal, t.git_snapshots.t0_tree),
        expectedEndFiles: this.shadow.loadTreeFiles(wsReal, t.git_snapshots.t_agent_end_tree),
      };
    };

    const selectedIds = new Set(trajectories.map((t) => t.trajectory_id));
    const existingDpoPairs = this.store
      .listDpoPairs(wsId)
      .filter((p) => selectedIds.has(p.trajectory_id));
    const customRedactWords = options.customRedactWords ?? loadCustomRedactWords(this.dataDir);

    return exportFourTracks({
      trajectories,
      profile,
      options: {
        ...options,
        workspaceId: wsId,
        outputDir,
        customRedactWords,
      },
      blobStore: this.blobs,
      loadSnapshots,
      existingDpoPairs,
    });
  }

  initProfile(profileId: string, opts: {
    fromCatalogPath?: string;
    targetShell?: 'bash' | 'powershell' | 'pwsh' | 'zsh';
    outputDir?: string;
  } = {}): { profilePath: string; yaml: string } {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(profileId)) {
      throw new Error(
        `Invalid profileId: "${profileId}" (use 1-64 characters: letters, digits, ".", "_", or "-")`
      );
    }
    let tools = [];
    if (opts.fromCatalogPath && fs.existsSync(opts.fromCatalogPath)) {
      tools = JSON.parse(fs.readFileSync(opts.fromCatalogPath, 'utf8'));
    }
    const yaml = scaffoldProfileYaml(profileId, tools, opts.targetShell ?? 'bash');
    // Always write custom profiles to writable <dataDir>/profiles (never read-only global node_modules!)
    const outDir = opts.outputDir ?? this.userProfilesDir;
    fs.mkdirSync(outDir, { recursive: true });
    const profilePath = path.join(outDir, `${profileId}.yaml`);
    fs.writeFileSync(profilePath, yaml, 'utf8');
    return { profilePath, yaml };
  }

  connectHost(
    host: string,
    opts: { dryRun?: boolean; workspacePath?: string; dshProfile?: string } = {}
  ): {
    host: string;
    configPath?: string;
    skillPath?: string;
    snippet: string;
    written: boolean;
  } {
    const normalized = host.trim().toLowerCase();
    const { command, args } = resolveMcpEntryCommand();
    const mcpEnv = { WHEELBARROW_DATA_DIR: this.dataDir };

    const writeWorkspaceSkill = (): string | undefined => {
      if (opts.dryRun || !opts.workspacePath) return undefined;
      const skillDir = path.join(opts.workspacePath, '.agents', 'skills', 'wheelbarrow');
      fs.mkdirSync(skillDir, { recursive: true });
      const sp = path.join(skillDir, 'SKILL.md');
      fs.writeFileSync(sp, renderHarvesterSkillMd(), 'utf8');
      return sp;
    };
    const escapeYamlSingleQuoted = (s: string) => s.replace(/\\/g, '/').replace(/'/g, "''");

    // 1. DeepSeek Harness (current cordis.patch.yml bundle format; auto-detects desktop/web)
    if (normalized === 'dsh') {
      const { targetPath } = resolveDshPatchPath(os.homedir(), opts.dshProfile);
      const argsYaml = args.map((a) => `          - '${escapeYamlSingleQuoted(a)}'`).join('\n');
      const patchSnippet = `- insert:
    - id: mcp-wheelbarrow
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: wheelbarrow
        transport: stdio
        command: '${escapeYamlSingleQuoted(command)}'
        args:
${argsYaml}
        env:
          WHEELBARROW_DATA_DIR: '${escapeYamlSingleQuoted(this.dataDir)}'
`;
      let written = false;
      if (!opts.dryRun) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        const hasExisting = fs.existsSync(targetPath);
        const existing = hasExisting ? fs.readFileSync(targetPath, 'utf8') : '';
        if (!existing.includes('id: mcp-wheelbarrow')) {
          if (hasExisting) {
            fs.copyFileSync(targetPath, `${targetPath}.bak`);
          }
          const prefix = existing.trimEnd().length > 0 ? `${existing.trimEnd()}\n` : '';
          fs.writeFileSync(targetPath, `${prefix}${patchSnippet}`, 'utf8');
          written = true;
        }
      }
      const skillPath = writeWorkspaceSkill();
      return { host: normalized, configPath: targetPath, skillPath, snippet: patchSnippet, written };
    }

    // 2. OpenCode (current opencode.json `mcp` schema with `type: "local"` & command array)
    if (normalized === 'opencode') {
      const targetPath = path.join(os.homedir(), '.config', 'opencode', 'opencode.json');
      let existing: Record<string, unknown> = {};
      if (fs.existsSync(targetPath)) {
        const raw = fs.readFileSync(targetPath, 'utf8');
        if (raw.trim().length > 0) {
          try {
            existing = JSON.parse(raw) as Record<string, unknown>;
          } catch (err) {
            throw new Error(
              `Failed to parse existing config ${targetPath} as JSON (comments/trailing commas are not supported; refusing to overwrite): ${(err as Error).message}`
            );
          }
        }
      }
      const mcp = ((existing.mcp as Record<string, unknown>) ?? {});
      mcp['wheelbarrow'] = {
        type: 'local',
        command: [command, ...args],
        environment: mcpEnv,
        enabled: true,
      };
      const merged = { $schema: 'https://opencode.ai/config.json', ...existing, mcp };
      const snippet = JSON.stringify(merged, null, 2);
      let written = false;
      if (!opts.dryRun) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        if (fs.existsSync(targetPath)) {
          fs.copyFileSync(targetPath, `${targetPath}.bak`);
        }
        fs.writeFileSync(targetPath, snippet, 'utf8');
        written = true;
      }
      const skillPath = writeWorkspaceSkill();
      return { host: normalized, configPath: targetPath, skillPath, snippet, written };
    }

    // 3. Codex CLI (~/.codex/config.toml `[mcp_servers.*]`)
    if (normalized === 'codex') {
      const targetPath = path.join(os.homedir(), '.codex', 'config.toml');
      const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
      const escapedCommand = command.replace(/\\/g, '\\\\');
      const escapedArgs = args.map((a) => `"${a.replace(/\\/g, '\\\\')}"`).join(', ');
      let merged = upsertTomlSection(
        existing,
        'mcp_servers.wheelbarrow',
        `command = "${escapedCommand}"\nargs = [${escapedArgs}]`
      );
      merged = upsertTomlSection(
        merged,
        'mcp_servers.wheelbarrow.env',
        `WHEELBARROW_DATA_DIR = "${this.dataDir.replace(/\\/g, '\\\\')}"`
      );
      let written = false;
      if (!opts.dryRun) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        if (fs.existsSync(targetPath)) {
          fs.copyFileSync(targetPath, `${targetPath}.bak`);
        }
        fs.writeFileSync(targetPath, merged, 'utf8');
        written = true;
      }
      const skillPath = writeWorkspaceSkill();
      return { host: normalized, configPath: targetPath, skillPath, snippet: merged, written };
    }

    // 4. Standard `mcpServers` JSON hosts (Antigravity, Claude Code, Cursor)
    const mcpEntry = { command, args, env: mcpEnv };
    const configTargets: Record<string, string> = {
      antigravity: path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'),
      'claude-code': path.join(os.homedir(), '.claude.json'),
      cursor: path.join(os.homedir(), '.cursor', 'mcp.json'),
    };

    const targetPath = configTargets[normalized];
    if (!targetPath) {
      return {
        host: normalized,
        snippet: JSON.stringify({ mcpServers: { wheelbarrow: mcpEntry } }, null, 2),
        written: false,
      };
    }

    let existing: Record<string, unknown> = {};
    if (fs.existsSync(targetPath)) {
      const raw = fs.readFileSync(targetPath, 'utf8');
      if (raw.trim().length > 0) {
        try {
          existing = JSON.parse(raw) as Record<string, unknown>;
        } catch (err) {
          throw new Error(
            `Failed to parse existing config ${targetPath} as JSON (comments/trailing commas are not supported; refusing to overwrite): ${(err as Error).message}`
          );
        }
      }
    }
    const servers = ((existing.mcpServers as Record<string, unknown>) ?? {});
    servers['wheelbarrow'] = mcpEntry;
    const merged = { ...existing, mcpServers: servers };
    const snippet = JSON.stringify(merged, null, 2);

    let written = false;
    let skillPath: string | undefined;
    if (!opts.dryRun) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      if (fs.existsSync(targetPath)) {
        fs.copyFileSync(targetPath, `${targetPath}.bak`);
      }
      fs.writeFileSync(targetPath, snippet, 'utf8');
      written = true;

      if (normalized === 'antigravity') {
        const skillDir = path.join(os.homedir(), '.gemini', 'config', 'skills', 'wheelbarrow');
        fs.mkdirSync(skillDir, { recursive: true });
        skillPath = path.join(skillDir, 'SKILL.md');
        fs.writeFileSync(skillPath, renderHarvesterSkillMd(), 'utf8');
      } else if (opts.workspacePath) {
        const skillDir = path.join(opts.workspacePath, '.agents', 'skills', 'wheelbarrow');
        fs.mkdirSync(skillDir, { recursive: true });
        skillPath = path.join(skillDir, 'SKILL.md');
        fs.writeFileSync(skillPath, renderHarvesterSkillMd(), 'utf8');
      }
    }

    return { host: normalized, configPath: targetPath, skillPath, snippet, written };
  }

  /**
   * One-step Wheelbarrow setup:
   * - Step 1/3: init local data directory + register active workspace (local-only, never uploads)
   * - Step 2/3: connect Harness A MCP config & SKILL.md (with .bak backup)
   * - Step 3/3: install/start local background watcher daemon (Option 2A) + 22:00 daily report (Option 3A),
   *             ALWAYS returning explicit one-line stop/disable commands.
   */
  setup(opts: {
    host?: string;
    workspacePath?: string;
    dshProfile?: string;
    enableDaemon?: boolean;
    enableSchedule?: boolean;
    scheduleTime?: string;
    dryRun?: boolean;
  } = {}) {
    const dryRun = Boolean(opts.dryRun);
    const enableDaemon = opts.enableDaemon !== false;
    const enableSchedule = opts.enableSchedule !== false;
    const scheduleTime = opts.scheduleTime ?? '22:00';
    const disableCommands = [
      'wheelbarrow daemon stop',
      'wheelbarrow daemon uninstall',
      'wheelbarrow schedule off',
      'wheelbarrow pause --for 2h',
    ];

    const initInfo = this.init();
    const watched = opts.workspacePath && !dryRun
      ? this.addWatchedWorkspace(opts.workspacePath)
      : opts.workspacePath
        ? { workspace_id: workspaceId(normalizeWorkspacePath(opts.workspacePath)), workspace_path: normalizeWorkspacePath(opts.workspacePath) }
        : undefined;

    const connectInfo = this.connectHost(opts.host ?? 'dsh', {
      dryRun,
      workspacePath: opts.workspacePath,
      dshProfile: opts.dshProfile,
    });

    const automationWarnings: string[] = [];
    let daemonAutostart: ReturnType<typeof installDaemonAutostart> | null = null;
    if (enableDaemon) {
      try {
        daemonAutostart = installDaemonAutostart(this.dataDir, { dryRun });
      } catch (err) {
        automationWarnings.push(
          `daemon_autostart_failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    // On macOS (launchd RunAtLoad=true) and Linux (systemd enable --now), autostart already launches
    // the daemon — only spawn separately on Windows, dry-run, or when autostart was unavailable.
    let daemonStart: ReturnType<typeof startDaemonBackground> | null = null;
    const shouldSpawnSeparately =
      enableDaemon && (dryRun || process.platform === 'win32' || !daemonAutostart?.applied);
    if (shouldSpawnSeparately) {
      try {
        daemonStart = startDaemonBackground(this.dataDir, { dryRun });
      } catch (err) {
        automationWarnings.push(
          `daemon_start_failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    let scheduleInfo: ReturnType<typeof installDailySchedule> | null = null;
    if (enableSchedule) {
      try {
        scheduleInfo = installDailySchedule(this.store, {
          dataDir: this.dataDir,
          time: scheduleTime,
          dryRun,
        });
      } catch (err) {
        automationWarnings.push(
          `schedule_install_failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    return {
      version: this.version,
      dryRun,
      localOnly: true,
      step1_init: {
        dataDir: initInfo.dataDir,
        snapshotBackend: initInfo.snapshotBackend,
        watchedWorkspace: watched,
        adapters: initInfo.adapters,
      },
      step2_connect: connectInfo,
      step3_automation: {
        daemonAutostart,
        daemonStart,
        dailyReportSchedule: scheduleInfo,
        warnings: automationWarnings,
        disableCommands,
        note: 'All capture and daily reporting run 100% locally with zero network upload. Run any command in disableCommands to stop or remove background automation at any time.',
      },
    };
  }

  proxyEnable(
    target: string,
    opts: { dryRun?: boolean; proxyPort?: number; otelPort?: number } = {}
  ): { target: string; configPath?: string; written: boolean; snippet: string } {
    const normalized = target.trim().toLowerCase();
    const proxyPort = opts.proxyPort ?? 18432;
    const otelPort = opts.otelPort ?? 4318;

    if (normalized === 'codex') {
      const targetPath = path.join(os.homedir(), '.codex', 'config.toml');
      const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
      let updated = upsertTomlSection(
        existing,
        'otel',
        `environment = "local-harvester"\nlog_user_prompt = false`
      );
      updated = upsertTomlSection(
        updated,
        'otel.exporter.otlp-http',
        `endpoint = "http://127.0.0.1:${otelPort}/v1/logs"\nprotocol = "json"`
      );
      updated = upsertTomlSection(
        updated,
        'otel.trace_exporter.otlp-http',
        `endpoint = "http://127.0.0.1:${otelPort}/v1/traces"\nprotocol = "json"`
      );
      let written = false;
      if (!opts.dryRun) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        if (fs.existsSync(targetPath)) fs.copyFileSync(targetPath, `${targetPath}.bak`);
        fs.writeFileSync(targetPath, updated, 'utf8');
        written = true;
      }
      const envHint = `# PowerShell:\n$env:OPENAI_BASE_URL = "http://127.0.0.1:${proxyPort}/v1"`;
      return { target: normalized, configPath: targetPath, written, snippet: `${updated}\n${envHint}` };
    }

    if (normalized === 'claude-code') {
      return {
        target: normalized,
        written: false,
        snippet: `# PowerShell (API Key mode):\n$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:${proxyPort}"`,
      };
    }

    return {
      target: normalized,
      written: false,
      snippet: `# PowerShell:\n$env:OPENAI_API_BASE = "http://127.0.0.1:${proxyPort}/v1"\n$env:OPENAI_BASE_URL = "http://127.0.0.1:${proxyPort}/v1"`,
    };
  }

  needsStorageCompaction(): boolean {
    return this.store.needsStorageCompaction();
  }

  compactStorageSync(): CompactResult {
    return this.store.compactStorage();
  }

  async compactStorage(): Promise<CompactResult> {
    let resolveResult!: (v: CompactResult) => void;
    let rejectResult!: (err: unknown) => void;
    const resultPromise = new Promise<CompactResult>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });

    this.syncQueue = this.syncQueue
      .catch(() => {
        // keep queue healthy
      })
      .then(() => {
        if (this.closed) {
          rejectResult(new Error('Wheelbarrow engine is closing; compact aborted.'));
          return;
        }
        try {
          resolveResult(this.store.compactStorage());
        } catch (err) {
          rejectResult(err);
        }
      });

    return resultPromise;
  }

  purge(opts: { workspacePath?: string; olderThanDays?: number }): {
    deletedSessions: number;
    deletedBlobs: number;
  } {
    if (opts.workspacePath) {
      return this.store.purgeWorkspace(workspaceId(normalizeWorkspacePath(opts.workspacePath)));
    }
    if (typeof opts.olderThanDays === 'number') {
      if (Number.isNaN(opts.olderThanDays) || opts.olderThanDays < 0) {
        throw new Error(`Invalid --older-than value: ${opts.olderThanDays}`);
      }
      return this.store.purgeOlderThan(opts.olderThanDays);
    }
    throw new Error('Specify --workspace <path> or --older-than <days> for safety.');
  }

  close(): void {
    this.closed = true;
    this.store.close();
  }
}
