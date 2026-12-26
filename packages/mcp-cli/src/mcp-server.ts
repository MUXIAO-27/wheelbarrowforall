#!/usr/bin/env node
import http from 'node:http';
import readline from 'node:readline';
import {
  getDaemonStatus,
  installDaemonAutostart,
  startDaemonBackground,
  stopDaemon,
  uninstallDaemonAutostart,
} from './daemon.ts';
import { HarvesterEngine } from './harvester-engine.ts';
import { generateDailyReport } from './reporter.ts';
import {
  getScheduleStatus,
  installDailySchedule,
  setInProcessSchedule,
  shouldRunInProcessDailyReport,
  uninstallDailySchedule,
} from './scheduler.ts';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const MAX_HTTP_BODY_BYTES = 5 * 1024 * 1024;

const MCP_TOOLS = [
  {
    name: 'wheelbarrow_status',
    description: 'Check Wheelbarrow (小推车) status, snapshot backend, pause/daemon/schedule state, counts, and adapter health.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'wheelbarrow_sync',
    description: 'Incrementally sync trajectories from local Harness B logs and correlate recorded workspace snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string', description: 'Optional workspace path filter.' },
        since: { type: 'string', description: 'Lookback window such as 2h, 24h, 7d.' },
        sources: { type: 'array', items: { type: 'string' }, description: 'Optional source filter list.' },
        force: { type: 'boolean', description: 'Ignore saved cursors and re-parse matching logs.' },
      },
    },
  },
  {
    name: 'wheelbarrow_list',
    description: 'List captured trajectories with objective status, repo license, and privacy tags.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string' },
        onlyVerified: { type: 'boolean' },
        includePrivate: { type: 'boolean' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'wheelbarrow_inspect',
    description: 'Inspect a compact summary of a scrubbed ATIF v2.0 trajectory (paginated steps optional).',
    inputSchema: {
      type: 'object',
      properties: {
        trajectoryId: { type: 'string' },
        includeSteps: { type: 'boolean', description: 'Set true to return paginated step details.' },
        stepStart: { type: 'number', description: '0-based start offset when includeSteps is true.' },
        stepLimit: { type: 'number', description: 'Max steps to return (default 20).' },
      },
      required: ['trajectoryId'],
    },
  },
  {
    name: 'wheelbarrow_mark',
    description: 'Set trajectory privacy tag (`exportable` or `private`). Private trajectories are excluded from all exports.',
    inputSchema: {
      type: 'object',
      properties: {
        trajectoryId: { type: 'string' },
        privacy: { type: 'string', enum: ['exportable', 'private'] },
      },
      required: ['trajectoryId', 'privacy'],
    },
  },
  {
    name: 'wheelbarrow_privacy',
    description: 'Manage workspace blacklist (ignore/unignore/list), timed pause/resume, and custom redact words.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'ignore',
            'unignore',
            'list_ignored',
            'pause',
            'resume',
            'add_redact_word',
            'remove_redact_word',
            'list_redact_words',
          ],
        },
        workspacePath: { type: 'string' },
        createMarker: { type: 'boolean' },
        duration: { type: 'string', description: 'Pause duration such as 30m, 2h, 1d.' },
        word: { type: 'string', description: 'Sensitive word/company name to add to redact-words.txt.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'wheelbarrow_export',
    description: 'Compile and export 4 tracks (cleaned.atif.jsonl, sft.jsonl, dpo.jsonl, skills/*/SKILL.md) with Gate ② license & Gate ④ PII compliance checks.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string' },
        profileId: { type: 'string', description: 'TargetProfile id such as dsh, opencode, antigravity.' },
        outputDir: { type: 'string' },
        sftFormat: { type: 'string', enum: ['openai', 'sharegpt'] },
        onlyVerified: { type: 'boolean' },
        pruneDeadLoops: { type: 'boolean' },
        dpoIncludeLoops: { type: 'boolean' },
        dpoIncludeInterrupts: { type: 'boolean' },
        licensePolicy: { type: 'string', enum: ['any', 'permissive-only'] },
        allowFlagged: { type: 'boolean' },
        gzip: { type: 'boolean', description: 'Compress exported JSONL tracks as .jsonl.gz.' },
        trimShellLogs: { type: 'boolean', description: 'Trim only oversized shell outputs (keeps read_file/edit_file code lossless).' },
      },
    },
  },
  {
    name: 'wheelbarrow_report',
    description: 'Generate a deterministic local daily status report saved under <dataDir>/reports/YYYY-MM-DD.md.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Optional local date YYYY-MM-DD.' },
        syncFirst: { type: 'boolean', description: 'Run a 24h incremental sync before generating the report (default true).' },
        workspacePath: { type: 'string' },
      },
    },
  },
  {
    name: 'wheelbarrow_schedule',
    description: 'Enable, disable, or inspect the local daily 22:00 status report schedule. Built-in MCP auto-report is ON by default without touching OS tasks; use scope="os" to manage OS Task Scheduler/launchd/crontab.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'on', 'off'] },
        scope: { type: 'string', enum: ['os', 'in_process'], description: 'Target OS task (default) or built-in MCP auto-report flag only.' },
        time: { type: 'string', description: 'Local time HH:MM (default 22:00).' },
        dryRun: { type: 'boolean', description: 'Preview OS schedule command without modifying the system.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'wheelbarrow_daemon',
    description: 'Inspect, start, stop, install, or uninstall the local-only background watcher daemon (zero upload).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'start', 'stop', 'install', 'uninstall'] },
        dryRun: { type: 'boolean', description: 'Preview OS autostart/start command without modifying the system.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'wheelbarrow_compact',
    description: 'Losslessly compact local storage (Brotli q6 trajectories & blobs, deduplicate tool catalogs, remove legacy stream files, checkpoint SQLite WAL).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'wheelbarrow_purge',
    description: 'Purge captured data by workspace or age. Returns a dry-run preview unless confirm=true.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string' },
        olderThanDays: { type: 'number' },
        confirm: { type: 'boolean', description: 'Must be true to actually delete data.' },
      },
    },
  },
  {
    name: 'wheelbarrow_profile_init',
    description: 'Scaffold a new declarative TargetProfile YAML draft in <dataDir>/profiles/.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string' },
        targetShell: { type: 'string', enum: ['bash', 'powershell', 'pwsh', 'zsh'] },
      },
      required: ['profileId'],
    },
  },
];

async function handleToolCall(
  engine: HarvesterEngine,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  switch (name) {
    case 'wheelbarrow_status':
      return {
        ...engine.status(),
        mcpRuntime: {
          inProcessAutoSync: process.env.WHEELBARROW_DISABLE_AUTO_SYNC !== '1' && !engine.isPaused(),
          inProcessAutoReport:
            process.env.WHEELBARROW_DISABLE_AUTO_REPORT !== '1' &&
            engine.store.getConfig('auto_report_enabled') !== 'false' &&
            !engine.isPaused(),
        },
      };
    case 'wheelbarrow_sync':
      return await engine.syncWorkspace({
        workspacePath: typeof args.workspacePath === 'string' ? args.workspacePath : undefined,
        since: typeof args.since === 'string' ? args.since : undefined,
        sources: Array.isArray(args.sources) ? args.sources.map(String) : undefined,
        force: Boolean(args.force),
      });
    case 'wheelbarrow_list':
      return engine.listSessions({
        workspacePath: typeof args.workspacePath === 'string' ? args.workspacePath : undefined,
        onlyVerified: Boolean(args.onlyVerified),
        includePrivate: args.includePrivate !== false,
        limit: typeof args.limit === 'number' ? args.limit : 20,
      });
    case 'wheelbarrow_inspect': {
      const id = String(args.trajectoryId ?? '');
      const traj = engine.inspectTrajectory(id);
      if (!traj) throw new Error(`Trajectory not found: ${id}`);
      const firstUser = traj.steps.find((s) => s.role === 'user');
      const touchedFiles = new Set<string>();
      for (const s of traj.steps) {
        for (const a of s.actions ?? []) {
          const p = a.arguments.Path ?? a.arguments.path ?? a.arguments.filePath;
          if (typeof p === 'string') touchedFiles.add(p);
        }
      }
      const summary = {
        trajectory_id: traj.trajectory_id,
        privacy: traj.privacy,
        provenance: traj.provenance,
        lineage: traj.lineage,
        workspace_root_virtual: traj.environment.workspace_root_virtual,
        repo_license: traj.environment.repo_license,
        repo_license_category: traj.environment.repo_license_category,
        shell: traj.environment.shell,
        git_snapshots: traj.git_snapshots,
        observed_signals: traj.observed_signals,
        step_count: traj.steps.length,
        first_user_prompt: firstUser?.content.slice(0, 300) ?? '',
        touched_files: [...touchedFiles].slice(0, 30),
        warnings: traj.warnings,
      };
      if (args.includeSteps) {
        const start = typeof args.stepStart === 'number' ? Math.max(0, args.stepStart) : 0;
        const limit = typeof args.stepLimit === 'number' ? Math.max(1, Math.min(args.stepLimit, 100)) : 20;
        return {
          ...summary,
          steps_page: {
            start,
            limit,
            total: traj.steps.length,
            items: traj.steps.slice(start, start + limit),
          },
        };
      }
      return summary;
    }
    case 'wheelbarrow_mark': {
      const id = String(args.trajectoryId ?? '');
      const privacy = args.privacy === 'private' ? 'private' : 'exportable';
      return engine.markTrajectoryPrivacy(id, privacy);
    }
    case 'wheelbarrow_privacy': {
      const action = String(args.action ?? '');
      const ws = typeof args.workspacePath === 'string' ? args.workspacePath : process.cwd();
      if (action === 'ignore') return engine.ignoreWorkspace(ws, { createMarker: args.createMarker !== false });
      if (action === 'unignore') return engine.unignoreWorkspace(ws);
      if (action === 'list_ignored') return engine.listIgnoredWorkspaces();
      if (action === 'pause') return engine.setPaused(true, typeof args.duration === 'string' ? args.duration : undefined);
      if (action === 'resume') return engine.setPaused(false);
      if (action === 'add_redact_word') return engine.addRedactWord(String(args.word ?? ''));
      if (action === 'remove_redact_word') return engine.removeRedactWord(String(args.word ?? ''));
      if (action === 'list_redact_words') return { words: engine.listRedactWords() };
      throw new Error(`Unknown wheelbarrow_privacy action: ${action}`);
    }
    case 'wheelbarrow_export':
      return engine.exportDataset({
        workspacePath: typeof args.workspacePath === 'string' ? args.workspacePath : undefined,
        profileId: typeof args.profileId === 'string' ? args.profileId : 'dsh',
        outputDir: typeof args.outputDir === 'string' ? args.outputDir : undefined,
        sftFormat: args.sftFormat === 'sharegpt' ? 'sharegpt' : 'openai',
        onlyVerified: args.onlyVerified !== false,
        pruneDeadLoops: args.pruneDeadLoops !== false,
        dpoIncludeLoops: Boolean(args.dpoIncludeLoops),
        dpoIncludeInterrupts: Boolean(args.dpoIncludeInterrupts),
        licensePolicy: args.licensePolicy === 'permissive-only' ? 'permissive-only' : 'any',
        allowFlagged: Boolean(args.allowFlagged),
        gzip: Boolean(args.gzip),
        trimShellLogs: Boolean(args.trimShellLogs),
      });
    case 'wheelbarrow_report':
      return await generateDailyReport(engine, {
        date: typeof args.date === 'string' ? args.date : undefined,
        syncFirst: args.syncFirst !== false,
        workspacePath: typeof args.workspacePath === 'string' ? args.workspacePath : undefined,
      });
    case 'wheelbarrow_schedule': {
      const action = String(args.action ?? 'status');
      const scope = args.scope === 'in_process' ? 'in_process' : 'os';
      const dryRun = Boolean(args.dryRun);
      if (action === 'status') return getScheduleStatus(engine.store);
      if (action === 'on') {
        if (scope === 'in_process') {
          return setInProcessSchedule(engine.store, {
            enabled: true,
            time: typeof args.time === 'string' ? args.time : '22:00',
            dryRun,
          });
        }
        return installDailySchedule(engine.store, {
          dataDir: engine.dataDir,
          time: typeof args.time === 'string' ? args.time : '22:00',
          dryRun,
        });
      }
      if (action === 'off') {
        if (scope === 'in_process') {
          return setInProcessSchedule(engine.store, { enabled: false, dryRun });
        }
        return uninstallDailySchedule(engine.store, { dryRun, dataDir: engine.dataDir });
      }
      throw new Error(`Unknown wheelbarrow_schedule action: ${action}`);
    }
    case 'wheelbarrow_daemon': {
      const action = String(args.action ?? 'status');
      const dryRun = Boolean(args.dryRun);
      if (action === 'status') return getDaemonStatus(engine.dataDir);
      if (action === 'start') return startDaemonBackground(engine.dataDir, { dryRun });
      if (action === 'stop') return stopDaemon(engine.dataDir);
      if (action === 'install') return installDaemonAutostart(engine.dataDir, { dryRun });
      if (action === 'uninstall') return uninstallDaemonAutostart({ dryRun, dataDir: engine.dataDir });
      throw new Error(`Unknown wheelbarrow_daemon action: ${action}`);
    }
    case 'wheelbarrow_compact':
      return await engine.compactStorage();
    case 'wheelbarrow_purge': {
      const ws = typeof args.workspacePath === 'string' ? args.workspacePath : undefined;
      const olderDays = typeof args.olderThanDays === 'number' ? args.olderThanDays : undefined;
      if (!ws && olderDays === undefined) {
        throw new Error('Specify workspacePath or olderThanDays for safety.');
      }
      if (args.confirm !== true) {
        return {
          dryRun: true,
          message: 'Pass confirm: true to permanently delete matching captured data and orphan blobs.',
          target: ws ? { workspacePath: ws } : { olderThanDays: olderDays },
        };
      }
      return engine.purge({ workspacePath: ws, olderThanDays: olderDays });
    }
    case 'wheelbarrow_profile_init':
      return engine.initProfile(String(args.profileId ?? 'custom'), {
        targetShell: (typeof args.targetShell === 'string' ? args.targetShell : 'bash') as 'bash' | 'powershell' | 'pwsh' | 'zsh',
      });
    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

async function processRpc(
  engine: HarvesterEngine,
  req: JsonRpcRequest
): Promise<Record<string, unknown> | null> {
  const id = req.id ?? null;

  if (req.method === 'notifications/initialized' || req.method === 'initialized') {
    return null;
  }
  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (req.method === 'initialize') {
    const requested = typeof req.params?.protocolVersion === 'string'
      ? req.params.protocolVersion
      : '2024-11-05';
    const negotiated = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : '2024-11-05';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: negotiated,
        capabilities: { tools: {} },
        serverInfo: { name: 'wheelbarrow', version: engine.version },
      },
    };
  }
  if (req.method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }
  if (req.method === 'tools/call') {
    const toolName = String(req.params?.name ?? '');
    const toolArgs = (req.params?.arguments as Record<string, unknown>) ?? {};
    try {
      const res = await handleToolCall(engine, toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: { isError: true, content: [{ type: 'text', text: (err as Error).message }] },
      };
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } };
}

function startStdio(engine: HarvesterEngine, onShutdown?: () => void): void {
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') {
      onShutdown?.();
      engine.close();
      process.exit(0);
    }
  });

  const send = (msg: Record<string, unknown>) => {
    if (!process.stdout.destroyed) {
      process.stdout.write(`${JSON.stringify(msg)}\n`);
    }
  };

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let inFlightRpcs = 0;
  let closing = false;
  let shuttingDown = false;
  const activeRpcs = new Set<Promise<void>>();

  rl.on('line', (line) => {
    if (closing) return;
    const trimmed = line.trim();
    if (!trimmed) return;
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    inFlightRpcs += 1;
    const task = processRpc(engine, req)
      .then((resp) => {
        if (resp) send(resp);
      })
      .finally(() => {
        inFlightRpcs -= 1;
        activeRpcs.delete(task);
      });
    activeRpcs.add(task);
  });

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    closing = true;
    onShutdown?.();
    rl.close();
    const drain = Promise.allSettled([...activeRpcs, engine.waitForIdle()]);
    const cap = new Promise<void>((resolve) => setTimeout(resolve, 5000));
    void Promise.race([drain, cap]).finally(() => {
      engine.close();
      process.exit(0);
    });
  };
  rl.on('close', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function isAllowedLoopbackOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1' ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

function startStreamableHttp(
  engine: HarvesterEngine,
  host: string,
  port: number,
  onShutdown?: () => void
): void {
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error(`HTTP MCP server must bind to loopback only, got: ${host}`);
  }
  const server = http.createServer((req, res) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!isAllowedLoopbackOrigin(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden_origin' }));
      return;
    }

    const reqUrl = req.url ?? '/';
    if (req.method === 'GET' && reqUrl === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, name: 'wheelbarrow', version: engine.version }));
      return;
    }
    if (req.method !== 'POST' || !reqUrl.startsWith('/mcp')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      total += chunk.byteLength;
      if (total > MAX_HTTP_BODY_BYTES) {
        aborted = true;
        if (!res.headersSent) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'payload_too_large' }));
        }
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted || res.headersSent) return;
      let rpc: JsonRpcRequest;
      try {
        rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRpcRequest;
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        return;
      }
      void processRpc(engine, rpc)
        .then((resp) => {
          if (res.headersSent) return;
          if (!resp) {
            res.writeHead(202);
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(resp));
        })
        .catch((err: unknown) => {
          if (res.headersSent) return;
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id ?? null,
              error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
            })
          );
        });
    });
  });

  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    process.stderr.write(`wheelbarrow MCP HTTP listening on http://${host}:${actualPort}/mcp\n`);
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    onShutdown?.();
    server.close(() => {
      const cap = new Promise<void>((resolve) => setTimeout(resolve, 5000));
      void Promise.race([engine.waitForIdle(), cap]).finally(() => {
        engine.close();
        process.exit(0);
      });
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const engine = new HarvesterEngine();
  engine.init();

  const timers: Array<ReturnType<typeof setInterval>> = [];
  const stopTimers = () => {
    for (const t of timers) clearInterval(t);
    timers.length = 0;
  };

  let inFlightReport = false;
  const maybeRunAutoReport = () => {
    if (
      inFlightReport ||
      process.env.WHEELBARROW_DISABLE_AUTO_REPORT === '1' ||
      engine.isPaused()
    ) {
      return;
    }
    const check = shouldRunInProcessDailyReport(engine.store, engine.dataDir);
    if (!check.due) return;
    inFlightReport = true;
    void generateDailyReport(engine, { date: check.date, syncFirst: true })
      .catch(() => {
        // keep MCP server resilient if report generation hits a transient error
      })
      .finally(() => {
        inFlightReport = false;
      });
  };

  const maybeAutoCompact = () => {
    if (
      process.env.WHEELBARROW_DISABLE_AUTO_COMPACT === '1' ||
      engine.isPaused() ||
      !engine.needsStorageCompaction()
    ) {
      return;
    }
    void engine.compactStorage().catch(() => {
      // keep MCP startup resilient if a legacy file is temporarily locked
    });
  };

  // Option 2A insurance #2: catch-up sync quietly on MCP startup + periodic 5-min local sync (never uploads)
  if (process.env.WHEELBARROW_DISABLE_AUTO_SYNC !== '1') {
    if (!engine.isPaused()) {
      void engine
        .syncWorkspace({ since: '24h' })
        .catch(() => {
          // keep MCP startup resilient even if a local log is locked
        })
        .finally(() => {
          maybeAutoCompact();
          maybeRunAutoReport();
        });
    }
    const rawInterval = Number(process.env.WHEELBARROW_SYNC_INTERVAL_MS);
    const syncIntervalMs =
      Number.isFinite(rawInterval) && rawInterval > 0 ? rawInterval : 5 * 60 * 1000;
    const syncTimer = setInterval(() => {
      if (engine.isPaused()) return;
      void engine.syncWorkspace({ since: '24h' }).catch(() => {
        // stay alive across transient sync errors
      });
    }, syncIntervalMs);
    syncTimer.unref?.();
    timers.push(syncTimer);
  } else {
    maybeAutoCompact();
    maybeRunAutoReport();
  }

  // Built-in zero-intrusion 22:00 daily report checker (active out of the box, zero OS tasks required)
  if (process.env.WHEELBARROW_DISABLE_AUTO_REPORT !== '1') {
    const reportTimer = setInterval(maybeRunAutoReport, 60_000);
    reportTimer.unref?.();
    timers.push(reportTimer);
  }

  if (argv.includes('--http')) {
    const hostIdx = argv.indexOf('--host');
    const portIdx = argv.indexOf('--port');
    const host = hostIdx !== -1 && argv[hostIdx + 1] ? argv[hostIdx + 1] : '127.0.0.1';
    const port = portIdx !== -1 && argv[portIdx + 1] ? Number(argv[portIdx + 1]) : 18433;
    startStreamableHttp(engine, host, Number.isNaN(port) ? 18433 : port, stopTimers);
    return;
  }

  startStdio(engine, stopTimers);
}

main().catch((err) => {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
});
