import fs from 'node:fs';
import path from 'node:path';
import type { StorageStats } from '../../core/src/index.ts';
import { workspaceId } from '../../core/src/index.ts';
import type { HarvesterEngine } from './harvester-engine.ts';

export interface DailyReportResult {
  date: string;
  reportPath: string;
  summary: {
    totalSessions: number;
    todaySessions: number;
    verifiedToday: number;
    privateToday: number;
    byHarness: Record<string, number>;
    licenseBreakdown: Record<string, number>;
    dpoPairCount: number;
    proxyExchangeCount: number;
    telemetryEventCount: number;
    syncedOnRun: number;
    storage: StorageStats;
    warnings: string[];
  };
  markdown: string;
}

function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function validateIsoDate(raw: string): string {
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid report date: "${raw}" (expected YYYY-MM-DD)`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    throw new Error(`Invalid calendar date: "${raw}" (expected real YYYY-MM-DD date)`);
  }
  return trimmed;
}

function isSameLocalDate(isoStr: string, targetDate: string): boolean {
  const parsed = Date.parse(isoStr);
  if (Number.isNaN(parsed)) return isoStr.startsWith(targetDate);
  return formatLocalDate(new Date(parsed)) === targetDate;
}

/**
 * Option 3A: deterministic, 100% harness-agnostic daily status report generator.
 * Optionally runs an incremental sync first, writes `<dataDir>/reports/YYYY-MM-DD.md`,
 * and records `last_report_path` / `last_report_at` in SQLite config_kv.
 */
export async function generateDailyReport(
  engine: HarvesterEngine,
  opts: { date?: string; syncFirst?: boolean; workspacePath?: string } = {}
): Promise<DailyReportResult> {
  const targetDate = opts.date ? validateIsoDate(opts.date) : formatLocalDate(new Date());
  const wsId = opts.workspacePath ? workspaceId(opts.workspacePath) : undefined;
  let syncedOnRun = 0;
  const warnings: string[] = [];

  if (opts.syncFirst !== false && !engine.isPaused()) {
    try {
      const syncRes = await engine.syncWorkspace({
        workspacePath: opts.workspacePath,
        since: '24h',
      });
      syncedOnRun = syncRes.syncedTrajectories;
      warnings.push(...syncRes.warnings);
    } catch (err) {
      warnings.push(`sync_failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const status = engine.status();
  const allSessions = engine.store.listSessions({
    workspaceId: wsId,
    limit: 0,
    includePrivate: true,
  });
  const todaySessions = allSessions.filter((s) => isSameLocalDate(s.updated_at, targetDate));

  const byHarness: Record<string, number> = {};
  const licenseBreakdown: Record<string, number> = {};
  let verifiedToday = 0;
  let privateToday = 0;

  for (const s of todaySessions) {
    byHarness[s.source_harness] = (byHarness[s.source_harness] ?? 0) + 1;
    const lic = s.repo_license ?? 'PROPRIETARY_OR_UNKNOWN';
    licenseBreakdown[lic] = (licenseBreakdown[lic] ?? 0) + 1;
    if (s.privacy === 'private') {
      privateToday += 1;
    } else if (
      s.final_verifier_status === 'VERIFIED_PASS' ||
      s.acceptance_status === 'COMMITTED_AS_IS' ||
      s.acceptance_status === 'COMMITTED_WITH_EDITS'
    ) {
      verifiedToday += 1;
    }
  }

  const harnessLines =
    Object.keys(byHarness).length > 0
      ? Object.entries(byHarness)
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => `- \`${k}\`: ${v}`)
          .join('\n')
      : '- (none today)';

  const licenseLines =
    Object.keys(licenseBreakdown).length > 0
      ? Object.entries(licenseBreakdown)
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => `- \`${k}\`: ${v}`)
          .join('\n')
      : '- (none today)';

  const adapterLines = status.adapters
    .map((a) => `- \`${a.adapter}\` [${a.tier}]: **${a.status}** (synced=${a.synced_count})`)
    .join('\n');

  const warnSection =
    warnings.length > 0
      ? `\n## Warnings\n${warnings.slice(0, 10).map((w) => `- ${w}`).join('\n')}\n`
      : '';

  const scopeLine = opts.workspacePath ? `\n> Workspace scope: \`${opts.workspacePath}\`` : '';
  const totalSessionsInScope = allSessions.length;

  const fmtMB = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  const st = status.storage;
  const legacyNote =
    st.uncompressedTrajectories > 0 || st.uncompressedBlobs > 0 || st.legacyStreamFiles > 0
      ? `\n- Legacy uncompressed items detected (\`traj_raw=${st.uncompressedTrajectories}\`, \`blobs_raw=${st.uncompressedBlobs}\`, \`stream=${st.legacyStreamFiles}\`). They auto-compact on MCP startup or via \`wheelbarrow compact\`.`
      : '';

  const markdown = `# Wheelbarrow (小推车) Daily Report — ${targetDate}

> Local-only report (zero data uploaded). Generated by \`wheelbarrow v${status.version}\`.${scopeLine}

## Today's Summary (${targetDate})
- Newly synced on this run: **${syncedOnRun}**
- Sessions updated today: **${todaySessions.length}**
- Verified / committed (exportable): **${verifiedToday}**
- Marked private today: **${privateToday}**

## By Source Harness (Today)
${harnessLines}

## Repository Licenses (Today)
${licenseLines}

## Disk Storage
- Total local data: **${st.totalMB.toFixed(2)} MB** (**${st.totalFiles}** files)
- Trajectories: **${fmtMB(st.trajectoriesBytes)}** (\`br=${st.compressedTrajectories}\`, \`raw=${st.uncompressedTrajectories}\`, \`stream=${st.legacyStreamFiles}\`)
- Blobs (content-addressed): **${fmtMB(st.blobsBytes)}** (\`br=${st.compressedBlobs}\`, \`raw=${st.uncompressedBlobs}\`)
- SQLite DB + WAL: **${fmtMB(st.dbBytes)}** + **${fmtMB(st.walBytes)}** (deduped tool catalogs: **${st.toolCatalogCount}**)
- Shadows / Exports / Reports: **${fmtMB(st.shadowsBytes)}** / **${fmtMB(st.exportsBytes)}** / **${fmtMB(st.reportsBytes)}**${legacyNote}

## Cumulative Store Status
- Total sessions${opts.workspacePath ? ' (workspace)' : ''}: **${totalSessionsInScope}**
- DPO pairs: **${status.dpoPairCount}**
- Proxy exchanges: **${status.proxyExchangeCount}**
- OTel telemetry events: **${status.telemetryEventCount}**
- Ignored workspaces: **${status.ignoredWorkspaceCount}**
- Custom redact words: **${status.customRedactWordCount}**
- Snapshot backend: \`${status.snapshotBackend}\`
- Paused: **${status.paused}**${status.paused_until ? ` (until \`${status.paused_until}\`)` : ''}

## Adapter Health
${adapterLines || '- (no adapters recorded)'}
${warnSection}
## Controls & How to Turn Off
- Pause temporarily: \`wheelbarrow pause --for 2h\`
- Stop background watcher: \`wheelbarrow daemon stop\` (or \`wheelbarrow daemon uninstall\`)
- Disable 22:00 daily report: \`wheelbarrow schedule off\`
- Review before exporting: \`wheelbarrow export --workspace . --review\`
`;

  const reportsDir = path.join(engine.dataDir, 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const reportPath = path.join(reportsDir, `${targetDate}.md`);
  fs.writeFileSync(reportPath, markdown, 'utf8');

  engine.store.setConfig('last_report_path', reportPath);
  engine.store.setConfig('last_report_at', new Date().toISOString());

  return {
    date: targetDate,
    reportPath,
    summary: {
      totalSessions: totalSessionsInScope,
      todaySessions: todaySessions.length,
      verifiedToday,
      privateToday,
      byHarness,
      licenseBreakdown,
      dpoPairCount: status.dpoPairCount,
      proxyExchangeCount: status.proxyExchangeCount,
      telemetryEventCount: status.telemetryEventCount,
      syncedOnRun,
      storage: status.storage,
      warnings,
    },
    markdown,
  };
}
