#!/usr/bin/env node
import path from 'node:path';
import readline from 'node:readline';
import { getPackageVersion } from '../../core/src/index.ts';
import type { SnapshotRecord } from '../../core/src/index.ts';
import { LocalProxyServer, OtlpHttpCollector } from '../../proxy-otel/src/index.ts';
import { HarvesterEngine } from './harvester-engine.ts';
import {
  getDaemonStatus,
  installDaemonAutostart,
  runDaemonForeground,
  startDaemonBackground,
  stopDaemon,
  uninstallDaemonAutostart,
} from './daemon.ts';
import { generateDailyReport } from './reporter.ts';
import { getScheduleStatus, installDailySchedule, uninstallDailySchedule } from './scheduler.ts';

const VERSION = getPackageVersion(import.meta.url);

// Explicit boolean flags so they NEVER swallow a following positional argument!
const BOOLEAN_FLAGS = new Set([
  'json',
  'dry-run',
  'verified',
  'include-unverified',
  'include-private',
  'no-prune-loops',
  'dpo-include-loops',
  'dpo-include-interrupts',
  'marker',
  'private',
  'exportable',
  'review',
  'force',
  'daily',
  'no-sync',
  'no-daemon',
  'no-schedule',
  'allow-flagged',
  'gzip',
  'trim-shell-logs',
  'help',
  'h',
]);

function parseFlags(argv: string[]): { positional: string[]; flags: Map<string, string | boolean> } {
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--') || token === '-h') {
      const stripped = token.startsWith('--') ? token.slice(2) : token.slice(1);
      const eq = stripped.indexOf('=');
      if (eq !== -1) {
        flags.set(stripped.slice(0, eq), stripped.slice(eq + 1));
      } else if (BOOLEAN_FLAGS.has(stripped)) {
        flags.set(stripped, true);
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags.set(stripped, next);
          i += 1;
        } else {
          flags.set(stripped, true);
        }
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function getStringFlag(flags: Map<string, string | boolean>, key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === 'string' ? v : undefined;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    throw new Error(`Invalid integer for --${name}: "${raw}"`);
  }
  return n;
}

function printHelp(): void {
  console.log(`wheelbarrow (小推车) v${VERSION}

Usage:
  wheelbarrow [--data-dir <path>] <command> [options]
  wheelbarrow setup [--host dsh|antigravity|claude-code|codex|opencode|cursor] [--workspace <path>]
                    [--dsh-profile desktop|web] [--time 22:00] [--no-daemon] [--no-schedule] [--dry-run] [--json]
  wheelbarrow init [--json]
  wheelbarrow connect [--host dsh|antigravity|claude-code|codex|opencode|cursor] [--dsh-profile desktop|web] [--dry-run] [--workspace <path>]
  wheelbarrow status [--json]
  wheelbarrow sync [--workspace <path>] [--since 24h] [--sources antigravity,codex,claude-code] [--force]
  wheelbarrow snapshot --workspace <path> --phase <T0|T_step|T_agent_end|T_human_final>
  wheelbarrow ingest --atif <file> [--workspace <path>]
  wheelbarrow list [--workspace <path>] [--verified] [--include-private] [--limit 20] [--json]
  wheelbarrow inspect <trajectory_id> [--json]
  wheelbarrow mark <trajectory_id> (--private | --exportable)
  wheelbarrow ignore [workspace] [--marker]
  wheelbarrow unignore [workspace]
  wheelbarrow ignored [--json]
  wheelbarrow redact (add <word> | remove <word> | list) [--json]
  wheelbarrow export [--workspace <path>] [--profile dsh] [--out <dir>] [--sft-format openai|sharegpt]
                     [--license-policy any|permissive-only] [--allow-flagged] [--gzip] [--trim-shell-logs]
                     [--include-unverified] [--no-prune-loops] [--dpo-include-loops] [--dpo-include-interrupts] [--review]
  wheelbarrow report [--daily] [--date YYYY-MM-DD] [--no-sync] [--workspace <path>] [--json]
  wheelbarrow compact [--json]
  wheelbarrow schedule (on [--time 22:00] | off | status) [--dry-run] [--json]
  wheelbarrow daemon (start | stop | status | install | uninstall | run) [--dry-run] [--json]
  wheelbarrow watch [--workspace <path>]
  wheelbarrow proxy start [--upstream <url>] [--port 18432] [--otel-port 4318]
  wheelbarrow proxy enable <codex|claude-code|aider> [--dry-run]
  wheelbarrow proxy env <codex|claude-code|aider>
  wheelbarrow profile init <name> [--shell bash|powershell] [--from-catalog <json>]
  wheelbarrow pause [--for 2h] | resume
  wheelbarrow purge (--workspace <path> | --older-than <days>)
`);
}

async function promptLine(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

const KNOWN_COMMANDS = new Set([
  'setup',
  'init',
  'status',
  'connect',
  'sync',
  'snapshot',
  'ingest',
  'list',
  'inspect',
  'mark',
  'ignore',
  'unignore',
  'ignored',
  'redact',
  'export',
  'report',
  'compact',
  'schedule',
  'daemon',
  'watch',
  'proxy',
  'profile',
  'pause',
  'resume',
  'purge',
]);

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  const { positional, flags } = parseFlags(args);
  const cmd = positional[0];
  if (!cmd || !KNOWN_COMMANDS.has(cmd)) {
    console.error(`Unknown command: ${cmd ?? '(none)'}`);
    printHelp();
    process.exitCode = 1;
    return;
  }
  const asJson = flags.get('json') === true;
  const dataDirOverride = getStringFlag(flags, 'data-dir');

  const engine = new HarvesterEngine(dataDirOverride ? { dataDir: dataDirOverride } : {});
  try {
    if (cmd === 'proxy') {
      const sub = positional[1];
      if (sub === 'enable' || sub === 'env') {
        const target = (positional[2] ?? 'codex').toLowerCase();
        const dryRun = sub === 'env' || flags.get('dry-run') === true;
        const res = engine.proxyEnable(target, { dryRun });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          if (res.configPath) console.log(`Config: ${res.configPath} (written=${res.written})`);
          console.log(res.snippet);
        }
        return;
      }

      if (sub === 'start') {
        const upstream = getStringFlag(flags, 'upstream') ?? 'https://api.openai.com';
        const port = parsePositiveInt(getStringFlag(flags, 'port'), 18432, 'port');
        const otelPort = parsePositiveInt(getStringFlag(flags, 'otel-port'), 4318, 'otel-port');
        const proxy = new LocalProxyServer({
          port,
          upstreamUrl: upstream,
          onExchange: (ex) => {
            engine.ingestProxyExchange(ex);
            console.log(`[proxy] saved ${ex.protocol} ${ex.model ?? ''} (${ex.tool_calls.length} tools)`);
          },
        });
        const otlp = new OtlpHttpCollector({
          port: otelPort,
          onEvent: (ev) => {
            engine.ingestOtlpEvent(ev);
          },
        });
        const pInfo = await proxy.start();
        const oInfo = await otlp.start();
        console.log(`✓ HTTP proxy listening at ${pInfo.url} -> ${upstream}`);
        console.log(`✓ OTLP collector listening at ${oInfo.url}`);
        console.log('✓ Captured exchanges & telemetry are scrubbed and saved to SQLite.');
        await new Promise<void>((resolve) => {
          process.on('SIGINT', () => {
            void Promise.all([proxy.stop(), otlp.stop()]).then(() => resolve());
          });
        });
        return;
      }
      printHelp();
      return;
    }

    switch (cmd) {
      case 'setup': {
        const res = engine.setup({
          host: getStringFlag(flags, 'host') ?? 'dsh',
          workspacePath: getStringFlag(flags, 'workspace'),
          dshProfile: getStringFlag(flags, 'dsh-profile'),
          scheduleTime: getStringFlag(flags, 'time') ?? '22:00',
          enableDaemon: flags.get('no-daemon') !== true,
          enableSchedule: flags.get('no-schedule') !== true,
          dryRun: flags.get('dry-run') === true,
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`✓ 小推车 Wheelbarrow v${res.version} setup (${res.dryRun ? 'dry-run preview' : 'applied'}, 100% local, zero upload)`);
          console.log(`\n[Step 1/3] Data directory & workspace`);
          console.log(`  Data dir: ${res.step1_init.dataDir}`);
          console.log(`  Snapshot backend: ${res.step1_init.snapshotBackend}`);
          console.log(`\n[Step 2/3] Connected Harness A: ${res.step2_connect.host}`);
          if (res.step2_connect.configPath) {
            console.log(`  Config: ${res.step2_connect.configPath} (written=${res.step2_connect.written})`);
          }
          console.log(`\n[Step 3/3] Local watcher & 22:00 daily report`);
          if (res.step3_automation.daemonAutostart) {
            console.log(`  Watcher autostart: ${res.step3_automation.daemonAutostart.commandPreview}`);
          }
          if (res.step3_automation.daemonStart) {
            const ds = res.step3_automation.daemonStart;
            const state = ds.alreadyRunning
              ? `already running (pid=${ds.pid})`
              : ds.started
                ? `started (pid=${ds.pid})`
                : `preview`;
            console.log(`  Watcher process: ${state}`);
          }
          if (res.step3_automation.dailyReportSchedule) {
            console.log(`  Daily report: ${res.step3_automation.dailyReportSchedule.message}`);
          }
          if (res.step3_automation.warnings.length > 0) {
            console.log(`\n  Warnings:`);
            for (const w of res.step3_automation.warnings) {
              console.log(`    ! ${w}`);
            }
          }
          console.log(`\n  How to turn off anytime:`);
          for (const cmdLine of res.step3_automation.disableCommands) {
            console.log(`    - ${cmdLine}`);
          }
        }
        break;
      }

      case 'init': {
        const res = engine.init();
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`✓ wheelbarrow (小推车) v${res.version}`);
          console.log(`✓ Data directory: ${res.dataDir}`);
          console.log(`✓ Snapshot backend: ${res.snapshotBackend}`);
          console.log('✓ Detected adapters:');
          for (const a of res.adapters) {
            console.log(`   • ${a.adapter} [${a.tier}]: ${a.detected ? 'detected' : 'not found'}`);
          }
          console.log('✓ Privacy mode: blacklist (use `wheelbarrow ignore .` or `.wheelbarrow-private` to exclude a repo)');
          console.log('✓ Tip: run `wheelbarrow setup` for 1-step MCP connect + local watcher + 22:00 daily report (turn off anytime via `wheelbarrow daemon stop` / `wheelbarrow schedule off`).');
        }
        break;
      }

      case 'status': {
        const res = engine.status();
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`Version  : ${res.version}`);
          console.log(`Data dir : ${res.dataDir}`);
          console.log(`Backend  : ${res.snapshotBackend}`);
          console.log(`Paused   : ${res.paused}${res.paused_until ? ` (until ${res.paused_until})` : ''}`);
          console.log(`Sessions : ${res.sessionCount}`);
          console.log(`DPO pairs: ${res.dpoPairCount}`);
          console.log(`Proxy req: ${res.proxyExchangeCount}`);
          console.log(`OTel evs : ${res.telemetryEventCount}`);
          console.log(`Ignored  : ${res.ignoredWorkspaceCount} workspaces`);
          console.log(`Redact   : ${res.customRedactWordCount} custom words`);
          console.log(`Daemon   : ${res.daemon.running ? `running (pid=${res.daemon.pid})` : 'stopped'}`);
          console.log(`Schedule : ${res.schedule.enabled ? `enabled (${res.schedule.time} daily, mode=${res.schedule.mode})` : 'disabled'}`);
          const st = res.storage;
          const mb = (b: number) => (b / (1024 * 1024)).toFixed(2);
          console.log(
            `Storage  : ${st.totalMB.toFixed(2)} MB (${st.totalFiles} files; traj=${mb(st.trajectoriesBytes)} MB [br=${st.compressedTrajectories}/raw=${st.uncompressedTrajectories}], blobs=${mb(st.blobsBytes)} MB, db+wal=${mb(st.dbBytes + st.walBytes)} MB)`
          );
          if (res.lastReportPath) {
            console.log(`Report   : ${res.lastReportPath}`);
          }
          if (res.legacyDataDirDetected) {
            console.log(`Legacy   : detected old data dir at ${res.legacyDataDirDetected}`);
          }
          for (const a of res.adapters) {
            console.log(`  - ${a.adapter}: ${a.status} (synced=${a.synced_count})`);
          }
        }
        break;
      }

      case 'connect': {
        let host = getStringFlag(flags, 'host') ?? positional[1];
        if (!host) {
          if (process.stdin.isTTY) {
            const ans = await promptLine(
              'Select host to connect [1=dsh, 2=antigravity, 3=claude-code, 4=codex, 5=opencode, 6=cursor]: '
            );
            const map: Record<string, string> = {
              '1': 'dsh',
              '2': 'antigravity',
              '3': 'claude-code',
              '4': 'codex',
              '5': 'opencode',
              '6': 'cursor',
            };
            host = map[ans] ?? (ans || 'dsh');
          } else {
            host = 'dsh';
          }
        }
        const res = engine.connectHost(host, {
          dryRun: flags.get('dry-run') === true,
          workspacePath: getStringFlag(flags, 'workspace'),
          dshProfile: getStringFlag(flags, 'dsh-profile'),
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`Host: ${res.host}`);
          if (res.configPath) console.log(`Config target: ${res.configPath} (written=${res.written})`);
          if (res.skillPath) console.log(`SKILL.md: ${res.skillPath}`);
          console.log('\n' + res.snippet);
        }
        break;
      }

      case 'sync': {
        const sourcesStr = getStringFlag(flags, 'sources');
        const res = await engine.syncWorkspace({
          workspacePath: getStringFlag(flags, 'workspace'),
          since: getStringFlag(flags, 'since') ?? '24h',
          sources: sourcesStr ? sourcesStr.split(',').map((s) => s.trim()) : undefined,
          force: flags.get('force') === true,
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      case 'snapshot': {
        const ws = getStringFlag(flags, 'workspace') ?? process.cwd();
        const phaseRaw = getStringFlag(flags, 'phase') ?? 'T0';
        const validPhases = new Set<SnapshotRecord['phase']>(['T0', 'T_step', 'T_agent_end', 'T_human_final']);
        if (!validPhases.has(phaseRaw as SnapshotRecord['phase'])) {
          throw new Error(`Invalid --phase: "${phaseRaw}" (expected T0, T_step, T_agent_end, or T_human_final)`);
        }
        const rec = engine.recordSnapshot(ws, phaseRaw as SnapshotRecord['phase']);
        console.log(JSON.stringify(rec ?? { skipped: true, reason: 'paused_or_excluded' }, null, 2));
        break;
      }

      case 'ingest': {
        const atifFile = getStringFlag(flags, 'atif');
        if (!atifFile) throw new Error('Missing --atif <file>');
        const res = engine.ingestAtif(path.resolve(atifFile), getStringFlag(flags, 'workspace'));
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      case 'list': {
        const limit = parsePositiveInt(getStringFlag(flags, 'limit'), 20, 'limit');
        const res = engine.listSessions({
          workspacePath: getStringFlag(flags, 'workspace'),
          onlyVerified: flags.get('verified') === true,
          includePrivate: flags.get('include-private') === true,
          limit,
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else if (res.length === 0) {
          console.log('No captured trajectories found.');
        } else {
          for (const s of res) {
            const pTag = s.privacy === 'private' ? ' [PRIVATE]' : '';
            console.log(
              `${s.trajectory_id}${pTag} | ${s.source_harness} | steps=${s.step_count} | ${s.final_verifier_status} | ${s.acceptance_status}`
            );
          }
        }
        break;
      }

      case 'inspect': {
        const id = positional[1];
        if (!id) throw new Error('Missing <trajectory_id>');
        const traj = engine.inspectTrajectory(id);
        if (!traj) {
          console.error(`Trajectory not found: ${id}`);
          process.exitCode = 1;
          break;
        }
        console.log(JSON.stringify(traj, null, 2));
        break;
      }

      case 'mark': {
        const id = positional[1];
        if (!id) throw new Error('Missing <trajectory_id>');
        const isPrivate = flags.get('private') === true;
        const isExportable = flags.get('exportable') === true;
        if (!isPrivate && !isExportable) {
          throw new Error('Specify --private or --exportable');
        }
        const res = engine.markTrajectoryPrivacy(id, isPrivate ? 'private' : 'exportable');
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      case 'ignore': {
        const ws = positional[1] ?? getStringFlag(flags, 'workspace') ?? process.cwd();
        const res = engine.ignoreWorkspace(ws, { createMarker: flags.get('marker') === true });
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      case 'unignore': {
        const ws = positional[1] ?? getStringFlag(flags, 'workspace') ?? process.cwd();
        const res = engine.unignoreWorkspace(ws);
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      case 'ignored': {
        const list = engine.listIgnoredWorkspaces();
        if (asJson) {
          console.log(JSON.stringify(list, null, 2));
        } else if (list.length === 0) {
          console.log('No ignored workspaces.');
        } else {
          for (const item of list) {
            console.log(`${item.workspace_id} | ${item.workspace_path}`);
          }
        }
        break;
      }

      case 'redact': {
        const sub = positional[1] ?? 'list';
        if (sub === 'add') {
          const word = positional.slice(2).join(' ').trim();
          const res = engine.addRedactWord(word);
          console.log(JSON.stringify(res, null, 2));
        } else if (sub === 'remove' || sub === 'rm') {
          const word = positional.slice(2).join(' ').trim();
          const res = engine.removeRedactWord(word);
          console.log(JSON.stringify(res, null, 2));
        } else if (sub === 'list') {
          const words = engine.listRedactWords();
          if (asJson) {
            console.log(JSON.stringify({ words }, null, 2));
          } else if (words.length === 0) {
            console.log('No custom redact words configured.');
          } else {
            for (const w of words) console.log(w);
          }
        } else {
          throw new Error(`Unknown redact subcommand: "${sub}" (expected add, remove, or list)`);
        }
        break;
      }

      case 'compact': {
        const res = engine.compactStorageSync();
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `✓ Compacted local storage: ${res.before.totalMB.toFixed(2)} MB (${res.before.totalFiles} files) -> ${res.after.totalMB.toFixed(2)} MB (${res.after.totalFiles} files), saved ${res.savedMB.toFixed(2)} MB`
          );
          console.log(
            `  Converted trajectories: ${res.convertedTrajectories}, removed stream files: ${res.removedStreamFiles}, converted blobs: ${res.convertedBlobs}, deleted orphan blobs/catalogs: ${res.deletedOrphanBlobs}/${res.deletedOrphanCatalogs}, WAL checkpoint: ${res.walCheckpointed}`
          );
        }
        break;
      }

      case 'report': {
        const res = await generateDailyReport(engine, {
          date: getStringFlag(flags, 'date'),
          syncFirst: flags.get('no-sync') !== true,
          workspacePath: getStringFlag(flags, 'workspace'),
        });
        if (asJson) {
          console.log(JSON.stringify({ date: res.date, reportPath: res.reportPath, summary: res.summary }, null, 2));
        } else {
          console.log(res.markdown);
          console.log(`\nSaved to: ${res.reportPath}`);
        }
        break;
      }

      case 'schedule': {
        const sub = positional[1] ?? 'status';
        const dryRun = flags.get('dry-run') === true;
        if (sub === 'on') {
          const res = installDailySchedule(engine.store, {
            dataDir: engine.dataDir,
            time: getStringFlag(flags, 'time') ?? '22:00',
            dryRun,
          });
          console.log(JSON.stringify(res, null, 2));
        } else if (sub === 'off') {
          console.log(JSON.stringify(uninstallDailySchedule(engine.store, { dryRun, dataDir: engine.dataDir }), null, 2));
        } else if (sub === 'status') {
          console.log(JSON.stringify(getScheduleStatus(engine.store), null, 2));
        } else {
          throw new Error(`Unknown schedule subcommand: "${sub}" (expected on, off, or status)`);
        }
        break;
      }

      case 'daemon': {
        const sub = positional[1] ?? 'status';
        const dryRun = flags.get('dry-run') === true;
        if (sub === 'start') {
          console.log(JSON.stringify(startDaemonBackground(engine.dataDir, { dryRun }), null, 2));
        } else if (sub === 'stop') {
          console.log(JSON.stringify(stopDaemon(engine.dataDir), null, 2));
        } else if (sub === 'install') {
          console.log(JSON.stringify(installDaemonAutostart(engine.dataDir, { dryRun }), null, 2));
        } else if (sub === 'uninstall') {
          console.log(JSON.stringify(uninstallDaemonAutostart({ dryRun, dataDir: engine.dataDir }), null, 2));
        } else if (sub === 'run') {
          await runDaemonForeground(engine);
        } else if (sub === 'status') {
          console.log(JSON.stringify(getDaemonStatus(engine.dataDir), null, 2));
        } else {
          throw new Error(`Unknown daemon subcommand: "${sub}" (expected start, stop, status, install, uninstall, or run)`);
        }
        break;
      }

      case 'export': {
        let selectedIds: string[] | undefined;
        if (flags.get('review') === true && process.stdin.isTTY) {
          const candidates = engine.listSessions({
            workspacePath: getStringFlag(flags, 'workspace'),
            includePrivate: false,
            limit: 100,
          });
          selectedIds = [];
          for (const s of candidates) {
            const ans = await promptLine(
              `Export ${s.trajectory_id} (${s.source_harness}, ${s.final_verifier_status}, ${s.acceptance_status})? [Y/n] `
            );
            if (ans === '' || ans.toLowerCase().startsWith('y')) {
              selectedIds.push(s.trajectory_id);
            }
          }
        }

        const report = engine.exportDataset({
          workspacePath: getStringFlag(flags, 'workspace'),
          trajectoryIds: selectedIds,
          profileId: getStringFlag(flags, 'profile') ?? 'dsh',
          outputDir: getStringFlag(flags, 'out'),
          sftFormat: getStringFlag(flags, 'sft-format') === 'sharegpt' ? 'sharegpt' : 'openai',
          onlyVerified: flags.get('include-unverified') !== true,
          pruneDeadLoops: flags.get('no-prune-loops') !== true,
          dpoIncludeLoops: flags.get('dpo-include-loops') === true,
          dpoIncludeInterrupts: flags.get('dpo-include-interrupts') === true,
          licensePolicy: getStringFlag(flags, 'license-policy') === 'permissive-only' ? 'permissive-only' : 'any',
          allowFlagged: flags.get('allow-flagged') === true,
          gzip: flags.get('gzip') === true,
          trimShellLogs: flags.get('trim-shell-logs') === true,
        });
        console.log(JSON.stringify(report, null, 2));
        break;
      }

      case 'watch': {
        const ws = getStringFlag(flags, 'workspace') ?? process.cwd();
        if (engine.isWorkspaceExcluded(ws)) {
          throw new Error(`Workspace is excluded by privacy blacklist: ${ws}`);
        }
        const t0 = engine.recordSnapshot(ws, 'T0');
        console.log(`✓ Watching ${ws} (backend=${engine.shadow.activeBackend()}, T0=${t0?.tree_sha.slice(0, 12) ?? 'skipped'})`);

        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        let closing = false;
        let inFlightSync: Promise<void> = Promise.resolve();
        const queueSync = (reason: string) => {
          if (closing) return;
          inFlightSync = inFlightSync
            .then(async () => {
              if (closing) return;
              await engine.syncWorkspace({ workspacePath: ws, since: '24h' });
            })
            .catch((err: unknown) => {
              console.error(`[watch] sync failed after ${reason}: ${err instanceof Error ? err.message : String(err)}`);
            });
        };

        const watcher = engine.shadow.watchWorkspace(ws, (ev) => {
          if (closing) return;
          if (ev.isGitCommit) {
            const finalSnap = engine.recordSnapshot(ws, 'T_human_final');
            console.log(`[T_human_final] commit detected -> ${finalSnap?.tree_sha.slice(0, 12) ?? 'skipped'}`);
            queueSync('commit');
            return;
          }
          const stepSnap = engine.recordSnapshot(ws, 'T_step');
          console.log(`[T_step] ${ev.filename ?? ''} -> ${stepSnap?.tree_sha.slice(0, 12) ?? 'skipped'}`);
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            if (closing) return;
            const endSnap = engine.recordSnapshot(ws, 'T_agent_end');
            console.log(`[T_agent_end] idle snapshot -> ${endSnap?.tree_sha.slice(0, 12) ?? 'skipped'}`);
            queueSync('idle');
          }, 10_000);
        });

        await new Promise<void>((resolve) => {
          process.on('SIGINT', () => {
            closing = true;
            if (idleTimer) clearTimeout(idleTimer);
            watcher.close();
            void inFlightSync.finally(() => resolve());
          });
        });
        break;
      }

      case 'profile': {
        if (positional[1] === 'init') {
          const name = positional[2] ?? 'custom';
          const res = engine.initProfile(name, {
            fromCatalogPath: getStringFlag(flags, 'from-catalog'),
            targetShell: (getStringFlag(flags, 'shell') ?? 'bash') as 'bash' | 'powershell' | 'pwsh' | 'zsh',
          });
          console.log(`✓ Created profile draft: ${res.profilePath}`);
        } else {
          printHelp();
        }
        break;
      }

      case 'pause':
        console.log(JSON.stringify(engine.setPaused(true, getStringFlag(flags, 'for'))));
        break;

      case 'resume':
        console.log(JSON.stringify(engine.setPaused(false)));
        break;

      case 'purge': {
        const olderStr = getStringFlag(flags, 'older-than');
        let olderDays: number | undefined;
        if (olderStr !== undefined) {
          const cleaned = olderStr.replace(/d$/i, '');
          const n = Number(cleaned);
          if (!Number.isFinite(n) || n < 0) {
            throw new Error(`Invalid --older-than value: "${olderStr}" (expected non-negative days like 30d)`);
          }
          olderDays = n;
        }
        const res = engine.purge({
          workspacePath: getStringFlag(flags, 'workspace'),
          olderThanDays: olderDays,
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      default:
        console.error(`Unknown command: ${cmd}`);
        printHelp();
        process.exitCode = 1;
    }
  } finally {
    engine.close();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
