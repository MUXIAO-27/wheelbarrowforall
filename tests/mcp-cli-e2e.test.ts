import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { getPackageVersion } from '../packages/core/src/index.ts';
import { HarvesterEngine, resolveDshPatchPath, upsertTomlSection } from '../packages/mcp-cli/src/harvester-engine.ts';
import { generateDailyReport, validateIsoDate } from '../packages/mcp-cli/src/reporter.ts';
import {
  removeCronMarkerLines,
  setInProcessSchedule,
  shouldRunInProcessDailyReport,
} from '../packages/mcp-cli/src/scheduler.ts';
import { renderHarvesterSkillMd } from '../packages/mcp-cli/src/skill-template.ts';

const EXPECTED_VERSION = getPackageVersion(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'packages', 'mcp-cli', 'src', 'cli.ts');
const MCP_PATH = path.join(ROOT, 'packages', 'mcp-cli', 'src', 'mcp-server.ts');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('CLI handles boolean flags, privacy blacklist, timed pause, mark, connect formats, and profile init', () => {
  const dataDir = makeTempDir('th-cli-data-');
  const exportDir = makeTempDir('th-cli-exp-');
  const secretWs = makeTempDir('th-cli-secret-ws-');
  const env = { ...process.env, WHEELBARROW_DATA_DIR: dataDir };
  const runCli = (args: string[]) =>
    execFileSync(process.execPath, ['--no-warnings', CLI_PATH, ...args], {
      env,
      encoding: 'utf8',
    });

  try {
    const initOut = JSON.parse(runCli(['init', '--json']));
    assert.equal(initOut.version, EXPECTED_VERSION);
    assert.equal(initOut.paused, false);

    // Ingest sample
    const sampleAtif = path.join(dataDir, 'sample.atif.jsonl');
    fs.writeFileSync(
      sampleAtif,
      JSON.stringify({
        trajectory_id: 'tr_cli_1',
        observed_signals: {
          final_verifier_status: 'VERIFIED_PASS',
          had_tool_error: false,
          error_resolved_later: false,
          user_interrupted: false,
          dead_loop_spans: [],
          verification_events: [{ step_index: 1, category: 'test', command: 'npm test', exit_code: 0 }],
        },
        steps: [
          { step_index: 0, timestamp: '2026-12-25T07:00:00Z', role: 'user', content: 'Say hello' },
          { step_index: 1, timestamp: '2026-12-25T07:00:01Z', role: 'assistant', content: 'hi' },
        ],
      }) + '\n',
      'utf8'
    );
    assert.equal(JSON.parse(runCli(['ingest', '--atif', sampleAtif])).ingested, 1);

    // Boolean flag MUST NOT swallow positional trajectory id!
    const inspected = JSON.parse(runCli(['inspect', '--json', 'tr_cli_1']));
    assert.equal(inspected.trajectory_id, 'tr_cli_1');

    // Privacy mark excludes trajectory from export
    assert.equal(JSON.parse(runCli(['mark', 'tr_cli_1', '--private'])).privacy, 'private');
    const expPriv = JSON.parse(runCli(['export', '--profile', 'dsh', '--out', exportDir]));
    assert.equal(expPriv.counts.skipped_private, 1);
    assert.equal(expPriv.counts.track1_sft, 0);

    assert.equal(JSON.parse(runCli(['mark', 'tr_cli_1', '--exportable'])).privacy, 'exportable');
    const expPub = JSON.parse(runCli(['export', '--profile', 'dsh', '--out', exportDir]));
    assert.equal(expPub.counts.track1_sft, 1);

    // Blacklist workspace ignore + marker file
    const ig = JSON.parse(runCli(['ignore', secretWs, '--marker']));
    assert.ok(fs.existsSync(ig.markerPath));
    const syncExcluded = JSON.parse(runCli(['sync', '--workspace', secretWs]));
    assert.equal(syncExcluded.excluded, true);
    runCli(['unignore', secretWs]);
    assert.equal(fs.existsSync(ig.markerPath), false);

    // Timed pause
    const paused = JSON.parse(runCli(['pause', '--for', '2h']));
    assert.equal(paused.paused, true);
    assert.ok(paused.paused_until);
    assert.equal(JSON.parse(runCli(['resume'])).paused, false);

    // Connect dry-run outputs real DSH cordis.patch.yml, OpenCode mcp schema, Codex config.toml
    const dshConn = JSON.parse(runCli(['connect', '--host', 'dsh', '--dry-run', '--json']));
    assert.ok(dshConn.snippet.includes('- insert:'));
    assert.ok(dshConn.snippet.includes('@deepseek-ai/dsh-mcp-client'));
    assert.ok(dshConn.snippet.includes('mcp-wheelbarrow'));

    const ocConn = JSON.parse(runCli(['connect', '--host', 'opencode', '--dry-run', '--json']));
    assert.ok(ocConn.snippet.includes('"type": "local"'));

    const cxConn = JSON.parse(runCli(['connect', '--host', 'codex', '--dry-run', '--json']));
    assert.ok(cxConn.snippet.includes('[mcp_servers.wheelbarrow]'));

    // v0.4: one-step setup dry-run exposes explicit disableCommands
    const setupOut = JSON.parse(runCli(['setup', '--host', 'dsh', '--dry-run', '--json']));
    assert.equal(setupOut.localOnly, true);
    assert.ok(setupOut.step3_automation.disableCommands.includes('wheelbarrow daemon stop'));
    assert.ok(setupOut.step3_automation.disableCommands.includes('wheelbarrow schedule off'));

    // v0.4: daily report + schedule dry-run + daemon install dry-run + custom redact words
    const repOut = JSON.parse(runCli(['report', '--daily', '--no-sync', '--json']));
    assert.ok(fs.existsSync(repOut.reportPath));
    const schedOn = JSON.parse(runCli(['schedule', 'on', '--time', '22:00', '--dry-run', '--json']));
    assert.equal(schedOn.time, '22:00');
    assert.equal(schedOn.applied, false);
    const schedOff = JSON.parse(runCli(['schedule', 'off', '--dry-run', '--json']));
    assert.equal(schedOff.applied, false);
    const daemonInst = JSON.parse(runCli(['daemon', 'install', '--dry-run', '--json']));
    assert.equal(daemonInst.applied, false);
    const redactRes = JSON.parse(runCli(['redact', 'add', 'MySecretCorp']));
    assert.equal(redactRes.added, true);
    assert.ok(fs.existsSync(redactRes.path));

    // profile init writes to writable <dataDir>/profiles
    runCli(['profile', 'init', 'my-custom', '--shell', 'bash']);
    assert.ok(fs.existsSync(path.join(dataDir, 'profiles', 'my-custom.yaml')));

    // purge sanity
    assert.equal(JSON.parse(runCli(['purge', '--older-than', '365d'])).deletedSessions, 0);
    assert.equal(JSON.parse(runCli(['purge', '--older-than', '0d'])).deletedSessions, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(exportDir, { recursive: true, force: true });
    fs.rmSync(secretWs, { recursive: true, force: true });
  }
});

test('MCP server supports Stdio (13 wheelbarrow_* tools, compact inspect, protocol negotiation) and Streamable HTTP', async () => {
  const dataDir = makeTempDir('wb-mcp-data-');
  const child = spawn(process.execPath, ['--no-warnings', MCP_PATH], {
    env: {
      ...process.env,
      WHEELBARROW_DATA_DIR: dataDir,
      WHEELBARROW_DISABLE_AUTO_SYNC: '1',
      WHEELBARROW_DISABLE_AUTO_REPORT: '1',
      WHEELBARROW_DISABLE_AUTO_COMPACT: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  rl.on('line', (line) => {
    const msg = JSON.parse(line) as Record<string, unknown>;
    if (typeof msg.id === 'number' && pending.has(msg.id)) {
      const fn = pending.get(msg.id)!;
      pending.delete(msg.id);
      fn(msg);
    }
  });

  const callRpc = (id: number, method: string, params?: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  let httpChild: ReturnType<typeof spawn> | undefined;
  try {
    const init = await callRpc(1, 'initialize', { protocolVersion: '2025-03-26' });
    const initRes = init.result as { protocolVersion: string; serverInfo: { version: string } };
    assert.equal(initRes.protocolVersion, '2025-03-26');
    assert.equal(initRes.serverInfo.version, EXPECTED_VERSION);

    const toolsList = await callRpc(2, 'tools/list');
    const names = ((toolsList.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
    assert.deepEqual(names, [
      'wheelbarrow_status',
      'wheelbarrow_sync',
      'wheelbarrow_list',
      'wheelbarrow_inspect',
      'wheelbarrow_mark',
      'wheelbarrow_privacy',
      'wheelbarrow_export',
      'wheelbarrow_report',
      'wheelbarrow_schedule',
      'wheelbarrow_daemon',
      'wheelbarrow_compact',
      'wheelbarrow_purge',
      'wheelbarrow_profile_init',
    ]);

    // Verify wheelbarrow_compact MCP tool returns before/after StorageStats
    const compactCall = await callRpc(12, 'tools/call', { name: 'wheelbarrow_compact', arguments: {} });
    const compactJson = JSON.parse((compactCall.result as { content: Array<{ text: string }> }).content[0].text);
    assert.ok(compactJson.before && compactJson.after);
    assert.equal(typeof compactJson.after.totalMB, 'number');

    // Verify mcpRuntime & wheelbarrow_daemon (status + dry-run install) & in_process schedule toggle
    const statusCall = await callRpc(6, 'tools/call', { name: 'wheelbarrow_status', arguments: {} });
    const statusJson = JSON.parse((statusCall.result as { content: Array<{ text: string }> }).content[0].text);
    assert.ok(statusJson.mcpRuntime);
    assert.ok(statusJson.storage);
    assert.equal(statusJson.schedule.mode, 'in_process_mcp');

    const daemonStatus = await callRpc(7, 'tools/call', { name: 'wheelbarrow_daemon', arguments: { action: 'status' } });
    const daemonStatusJson = JSON.parse((daemonStatus.result as { content: Array<{ text: string }> }).content[0].text);
    assert.equal(daemonStatusJson.running, false);

    const daemonInstallPrev = await callRpc(8, 'tools/call', { name: 'wheelbarrow_daemon', arguments: { action: 'install', dryRun: true } });
    const daemonInstallJson = JSON.parse((daemonInstallPrev.result as { content: Array<{ text: string }> }).content[0].text);
    assert.equal(daemonInstallJson.applied, false);

    const schedOffInProc = await callRpc(9, 'tools/call', {
      name: 'wheelbarrow_schedule',
      arguments: { action: 'off', scope: 'in_process' },
    });
    const schedOffInProcJson = JSON.parse((schedOffInProc.result as { content: Array<{ text: string }> }).content[0].text);
    assert.equal(schedOffInProcJson.enabled, false);
    const statusAfterOff = await callRpc(10, 'tools/call', { name: 'wheelbarrow_status', arguments: {} });
    assert.equal(
      JSON.parse((statusAfterOff.result as { content: Array<{ text: string }> }).content[0].text).schedule.enabled,
      false
    );
    await callRpc(11, 'tools/call', {
      name: 'wheelbarrow_schedule',
      arguments: { action: 'on', scope: 'in_process', time: '22:00' },
    });

    // Verify safe purge preview when confirm is omitted
    const purgePrev = await callRpc(3, 'tools/call', { name: 'wheelbarrow_purge', arguments: { olderThanDays: 30 } });
    const purgeJson = JSON.parse((purgePrev.result as { content: Array<{ text: string }> }).content[0].text);
    assert.equal(purgeJson.dryRun, true);

    // Verify schedule dry-run via MCP
    const schedPrev = await callRpc(4, 'tools/call', { name: 'wheelbarrow_schedule', arguments: { action: 'on', dryRun: true } });
    const schedJson = JSON.parse((schedPrev.result as { content: Array<{ text: string }> }).content[0].text);
    assert.equal(schedJson.time, '22:00');
    assert.equal(schedJson.applied, false);

    // Verify daily report via MCP
    const repCall = await callRpc(5, 'tools/call', { name: 'wheelbarrow_report', arguments: { syncFirst: false } });
    const repJson = JSON.parse((repCall.result as { content: Array<{ text: string }> }).content[0].text);
    assert.ok(fs.existsSync(repJson.reportPath));

    // Test Streamable HTTP MCP transport on loopback ephemeral port
    const port = 18977;
    httpChild = spawn(process.execPath, ['--no-warnings', MCP_PATH, '--http', '--port', String(port)], {
      env: {
        ...process.env,
        WHEELBARROW_DATA_DIR: dataDir,
        WHEELBARROW_DISABLE_AUTO_SYNC: '1',
        WHEELBARROW_DISABLE_AUTO_REPORT: '1',
        WHEELBARROW_DISABLE_AUTO_COMPACT: '1',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('HTTP MCP start timeout')), 5000);
      httpChild!.stderr!.on('data', () => {
        clearTimeout(timer);
        resolve();
      });
    });

    const health = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(health.status, 200);
    const rpcRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wheelbarrow_status', arguments: {} } }),
    });
    assert.equal(rpcRes.status, 200);
    const rpcJson = (await rpcRes.json()) as { result: { content: Array<{ text: string }> } };
    assert.equal(JSON.parse(rpcJson.result.content[0].text).version, EXPECTED_VERSION);

    // Regression: bad Origin rejected with 403
    const badOrigin = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    assert.equal(badOrigin.status, 403);

    // Regression: oversized body (>5 MiB) returns 413 without crashing HTTP MCP server
    const bigRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(5 * 1024 * 1024 + 4096) }),
    });
    assert.equal(bigRes.status, 413);
    const healthAfter = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(healthAfter.status, 200, 'HTTP MCP server must stay alive after 413');
  } finally {
    httpChild?.kill();
    child.stdin.end();
    await new Promise<void>((resolve) => child.once('exit', () => resolve()));
    rl.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Regression: upsertTomlSection is idempotent, parent .harvester-private excludes nested dir, unknown CLI command does not create db, and SKILL.md lists harvester_mark', () => {
  // 1. TOML upsert idempotence (Codex [otel] and [mcp_servers.*] twice)
  const initial = '[model]\nname = "o3"\n\n[otel]\nenvironment = "old"\nlog_user_prompt = true\n\n[other]\nflag = 1\n';
  const once = upsertTomlSection(initial, 'otel', 'environment = "local"\nlog_user_prompt = false');
  const twice = upsertTomlSection(once, 'otel', 'environment = "local"\nlog_user_prompt = false');
  assert.equal(once, twice);
  assert.equal((twice.match(/\[otel\]/g) ?? []).length, 1);
  assert.ok(!twice.includes('environment = "old"'));
  assert.ok(twice.includes('[other]\nflag = 1'));

  // 2. Parent .harvester-private (legacy) AND .wheelbarrow-private exclude nested child workspace
  const dataDir = makeTempDir('th-reg-parent-data-');
  const parentWs = makeTempDir('th-reg-parent-ws-');
  const childWs = path.join(parentWs, 'packages', 'api');
  fs.mkdirSync(childWs, { recursive: true });
  fs.writeFileSync(path.join(parentWs, '.harvester-private'), '', 'utf8');
  const engine = new HarvesterEngine({ dataDir, adapters: [] });
  try {
    assert.equal(engine.isWorkspaceExcluded(childWs), true);
  } finally {
    engine.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(parentWs, { recursive: true, force: true });
  }

  // 3. Unknown CLI command must fail WITHOUT creating wheelbarrow.db
  const emptyDataDir = makeTempDir('th-reg-nodb-');
  try {
    assert.throws(() =>
      execFileSync(process.execPath, ['--no-warnings', CLI_PATH, 'not-a-command'], {
        env: { ...process.env, WHEELBARROW_DATA_DIR: emptyDataDir },
        stdio: 'pipe',
      })
    );
    assert.equal(fs.existsSync(path.join(emptyDataDir, 'wheelbarrow.db')), false);
  } finally {
    fs.rmSync(emptyDataDir, { recursive: true, force: true });
  }

  // 4. SKILL.md documents all 13 wheelbarrow_* MCP tools including wheelbarrow_mark, wheelbarrow_report, wheelbarrow_daemon & wheelbarrow_compact
  const skill = renderHarvesterSkillMd();
  assert.ok(skill.includes('wheelbarrow_mark'));
  assert.ok(skill.includes('wheelbarrow_report'));
  assert.ok(skill.includes('wheelbarrow_privacy'));
  assert.ok(skill.includes('wheelbarrow_schedule'));
  assert.ok(skill.includes('wheelbarrow_daemon'));
  assert.ok(skill.includes('wheelbarrow_compact'));
  assert.ok(skill.includes('wheelbarrow_purge'));
});

test('Regression: syncWorkspace defers cursor commits on error and auto-heals legacy inconsistent sessions', async () => {
  const dataDir = makeTempDir('th-heal-data-');
  try {
    // Part A: If adapter throws after calling setCursor, cursor MUST NOT be committed
    const failEngine = new HarvesterEngine({
      dataDir,
      adapters: [
        {
          name: 'flaky-adapter',
          tier: 'tier1',
          detect: () => true,
          sync: async (opts) => {
            opts.setCursor('log-1', { size: 123 });
            throw new Error('simulated crash mid-sync');
          },
        },
      ],
    });
    try {
      await failEngine.syncWorkspace({});
      assert.equal(failEngine.store.getCursor('flaky-adapter', 'log-1'), null, 'Cursor must NOT commit when adapter throws');
    } finally {
      failEngine.close();
    }

    // Part B: Simulate legacy inconsistent row (step_count=2 but only 1 row in steps) + saved cursor
    let sawCursorOnResync: Record<string, unknown> | null | undefined;
    const sampleTraj = {
      schema_version: 'atif-v2.0+harvester-2.1' as const,
      trajectory_id: 'tr_heal_1',
      session_id: 'heal_1',
      started_at: '2026-12-25T09:00:00Z',
      updated_at: '2026-12-25T09:01:00Z',
      privacy: 'exportable' as const,
      lineage: { relation: 'root' as const },
      provenance: {
        source_harness: 'antigravity',
        adapter_used: 'heal-adapter',
        capture_paths: ['A' as const],
        path_b_mode: 'none' as const,
        strip_cot: true,
      },
      environment: {
        workspace_id: 'ws_heal',
        workspace_root_virtual: '/workspace/repo',
        os: 'win32',
        arch: 'x64',
        shell: 'powershell',
        git_dirty_at_start: false,
        runtime_versions: {},
        lockfile_hashes: {},
      },
      workspace_rules: [],
      candidate_tools: [],
      git_snapshots: { acceptance_status: 'UNCOMMITTED' as const },
      observed_signals: {
        final_verifier_status: 'UNVERIFIED' as const,
        had_tool_error: false,
        error_resolved_later: false,
        user_interrupted: false,
        dead_loop_spans: [],
        verification_events: [],
      },
      steps: [
        { step_index: 0, timestamp: '2026-12-25T09:00:00Z', role: 'user' as const, content: 'hi' },
        { step_index: 1, timestamp: '2026-12-25T09:00:01Z', role: 'assistant' as const, content: 'hello' },
      ],
    };

    const healEngine = new HarvesterEngine({
      dataDir,
      adapters: [
        {
          name: 'heal-adapter',
          tier: 'tier1',
          detect: () => true,
          sync: async (opts) => {
            sawCursorOnResync = opts.getCursor('k1');
            opts.setCursor('k1', { size: 999 });
            return {
              trajectories: [sampleTraj],
              warnings: [],
              stats: { scannedFiles: 1, emittedTrajectories: 1, skippedFiles: 0 },
            };
          },
        },
      ],
    });
    try {
      await healEngine.syncWorkspace({});
      assert.equal(healEngine.store.hasInconsistentSessions(), false);
      assert.deepEqual(healEngine.store.getCursor('heal-adapter', 'k1'), { size: 999 });

      // Corrupt steps table directly to simulate pre-v0.3.1 partial write
      const dbPath = healEngine.store.dbPath;
      const { DatabaseSync } = await import('node:sqlite');
      const rawDb = new DatabaseSync(dbPath);
      rawDb.prepare("DELETE FROM steps WHERE trajectory_id = 'tr_heal_1' AND step_index = 1").run();
      rawDb.close();

      assert.equal(healEngine.store.hasInconsistentSessions(), true);
      const healRes = await healEngine.syncWorkspace({});
      assert.equal(sawCursorOnResync, null, 'Auto-heal must bypass saved cursor');
      assert.equal(healRes.repairedInconsistent, true);
      assert.equal(healEngine.store.hasInconsistentSessions(), false);
      assert.equal(healRes.syncedTrajectories, 1);
    } finally {
      healEngine.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Regression v0.4 audit: per-trajectory license detection, proxy/OTLP custom words, report workspace filter & validation, profileId validation, connect SKILL.md, CLI status/redact, and cron/Windows launcher', async () => {
  const dataDir = makeTempDir('wb-audit-data-');
  const mitWs = makeTempDir('wb-audit-mit-');
  const otherWs = makeTempDir('wb-audit-other-');
  const fakeHome = makeTempDir('wb-audit-home-');
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  const env = { ...process.env, WHEELBARROW_DATA_DIR: dataDir };
  const runCli = (args: string[]) =>
    execFileSync(process.execPath, ['--no-warnings', CLI_PATH, ...args], {
      env,
      encoding: 'utf8',
    });

  try {
    fs.writeFileSync(path.join(mitWs, 'package.json'), JSON.stringify({ license: 'MIT' }), 'utf8');
    fs.writeFileSync(path.join(otherWs, 'package.json'), JSON.stringify({ license: 'GPL-3.0' }), 'utf8');

    const nowIso = new Date().toISOString();
    const makeTraj = (id: string, wsRoot: string, wsKey: string) => ({
      schema_version: 'atif-v2.0+harvester-2.1' as const,
      trajectory_id: id,
      session_id: id,
      started_at: nowIso,
      updated_at: nowIso,
      privacy: 'exportable' as const,
      lineage: { relation: 'root' as const },
      provenance: {
        source_harness: 'codex',
        adapter_used: 'mock-lic',
        capture_paths: ['A' as const],
        path_b_mode: 'none' as const,
        strip_cot: true,
      },
      environment: {
        workspace_id: wsKey,
        workspace_root_virtual: '/workspace/repo',
        workspace_root_real: wsRoot,
        os: process.platform,
        arch: process.arch,
        shell: 'bash',
        git_dirty_at_start: false,
        runtime_versions: {},
        lockfile_hashes: {},
      },
      workspace_rules: [],
      candidate_tools: [],
      git_snapshots: { acceptance_status: 'UNCOMMITTED' as const },
      observed_signals: {
        final_verifier_status: 'UNVERIFIED' as const,
        had_tool_error: false,
        error_resolved_later: false,
        user_interrupted: false,
        dead_loop_spans: [],
        verification_events: [],
      },
      steps: [{ step_index: 0, timestamp: nowIso, role: 'user' as const, content: 'hello' }],
    });

    const engine = new HarvesterEngine({
      dataDir,
      adapters: [
        {
          name: 'mock-lic',
          tier: 'tier1',
          detect: () => true,
          sync: async () => ({
            trajectories: [
              makeTraj('tr_mit_auto', mitWs, (await import('../packages/core/src/index.ts')).workspaceId(mitWs)),
              makeTraj('tr_other_auto', otherWs, (await import('../packages/core/src/index.ts')).workspaceId(otherWs)),
            ],
            warnings: [],
            stats: { scannedFiles: 2, emittedTrajectories: 2, skippedFiles: 0 },
          }),
        },
      ],
    });
    try {
      // 1. syncWorkspace({}) WITHOUT workspacePath still detects repo_license per trajectory
      await engine.syncWorkspace({});
      assert.equal(engine.inspectTrajectory('tr_mit_auto')?.environment.repo_license, 'MIT');
      assert.equal(engine.inspectTrajectory('tr_mit_auto')?.environment.repo_license_category, 'permissive');
      assert.equal(engine.inspectTrajectory('tr_other_auto')?.environment.repo_license, 'GPL-3.0');

      // 2. Proxy & OTLP scrub custom words from redact-words.txt
      engine.addRedactWord('TopSecretCodename');
      engine.ingestProxyExchange({
        id: 'px_audit_1',
        timestamp: nowIso,
        protocol: 'openai',
        model: 'gpt-test',
        endpoint: '/v1/chat/completions',
        messages: [{ role: 'user', content: 'Deploy TopSecretCodename now' }],
        assistant_content: 'Deploying TopSecretCodename',
        tool_calls: [],
        tools: [],
        status_code: 200,
        latency_ms: 10,
      });
      const pxTraj = engine.inspectTrajectory('tr_px_px_audit_1');
      assert.ok(pxTraj);
      assert.ok(!JSON.stringify(pxTraj).includes('TopSecretCodename'));

      engine.ingestOtlpEvent({
        kind: 'trace',
        name: 'span',
        received_at: nowIso,
        attributes: { project: 'TopSecretCodename' },
      });
      const evs = engine.store.listTelemetryEvents(5);
      assert.ok(!JSON.stringify(evs).includes('TopSecretCodename'));

      // 3. Report filters strictly by workspacePath AND rejects invalid dates
      const wsReport = await generateDailyReport(engine, { syncFirst: false, workspacePath: mitWs });
      assert.equal(wsReport.summary.totalSessions, 1);
      assert.equal(wsReport.summary.todaySessions, 1);
      assert.throws(() => validateIsoDate('../../evil'));
      assert.throws(() => validateIsoDate('today'));
      assert.throws(() => validateIsoDate('2026-02-31'));

      // 4. initProfile rejects path traversal
      assert.throws(() => engine.initProfile('../evil'));
      assert.throws(() => engine.initProfile('a/b'));
    } finally {
      engine.close();
    }

    // 5. connectHost('dsh', { workspacePath }) writes .agents/skills/wheelbarrow/SKILL.md (using temp HOME)
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    const connEngine = new HarvesterEngine({ dataDir, adapters: [] });
    try {
      const conn = connEngine.connectHost('dsh', { workspacePath: mitWs });
      assert.ok(conn.skillPath && fs.existsSync(conn.skillPath));
    } finally {
      connEngine.close();
      process.env.HOME = prevHome;
      process.env.USERPROFILE = prevUserProfile;
    }

    // 6. CLI human status shows Daemon, Schedule, Redact, Storage; report includes Disk Storage; export --gzip works; redact remove works; invalid subcommand fails
    const statusText = runCli(['status']);
    assert.ok(statusText.includes('Daemon'));
    assert.ok(statusText.includes('Schedule'));
    assert.ok(statusText.includes('Redact'));
    assert.ok(statusText.includes('Storage'));

    const repMd = runCli(['report', '--no-sync']);
    assert.ok(repMd.includes('## Disk Storage'));

    const compactOut = JSON.parse(runCli(['compact', '--json']));
    assert.ok(compactOut.after && typeof compactOut.after.totalMB === 'number');

    const gzExpDir = makeTempDir('wb-cli-gz-');
    try {
      const gzExp = JSON.parse(runCli(['export', '--profile', 'dsh', '--out', gzExpDir, '--gzip', '--include-unverified']));
      assert.ok(gzExp.files.cleaned_atif.endsWith('.jsonl.gz'));
      assert.ok(fs.existsSync(gzExp.files.cleaned_atif));
    } finally {
      fs.rmSync(gzExpDir, { recursive: true, force: true });
    }

    const rmRes = JSON.parse(runCli(['redact', 'remove', 'TopSecretCodename']));
    assert.equal(rmRes.removed, true);
    assert.throws(() =>
      execFileSync(process.execPath, ['--no-warnings', CLI_PATH, 'redact', 'bogus'], { env, stdio: 'pipe' })
    );
    assert.throws(() =>
      execFileSync(process.execPath, ['--no-warnings', CLI_PATH, 'schedule', 'bogus'], { env, stdio: 'pipe' })
    );
    assert.throws(() =>
      execFileSync(process.execPath, ['--no-warnings', CLI_PATH, 'daemon', 'bogus'], { env, stdio: 'pipe' })
    );

    // 7. Linux crontab helper cleanly removes the only entry
    const cronOnly = '0 22 * * * node cli.js report --daily # wheelbarrow-daily-report\n';
    assert.deepEqual(removeCronMarkerLines(cronOnly), { hadMarker: true, remaining: [] });

    // 8. Windows dry-run preview uses hidden wscript.exe launcher referencing <dataDir>/bin/*.vbs
    if (process.platform === 'win32') {
      const schedPrev = JSON.parse(runCli(['schedule', 'on', '--time', '22:00', '--dry-run', '--json']));
      assert.ok(schedPrev.commandPreview.includes('wscript.exe //B'));
      assert.ok(schedPrev.artifactPath.endsWith('wheelbarrow-daily-report.vbs'));
      const daemonPrev = JSON.parse(runCli(['daemon', 'install', '--dry-run', '--json']));
      assert.ok(daemonPrev.commandPreview.includes('wscript.exe //B'));
      assert.ok(daemonPrev.artifactPath.endsWith('wheelbarrow-daemon.vbs'));
    }

    // 9. Built-in MCP daily report due checker & DSH desktop/web auto-detection
    const repEngine = new HarvesterEngine({ dataDir, adapters: [] });
    try {
      const beforeTime = new Date(2028, 0, 15, 21, 59);
      const afterTime = new Date(2028, 0, 15, 22, 5);
      assert.equal(shouldRunInProcessDailyReport(repEngine.store, dataDir, beforeTime).due, false);
      const dueCheck = shouldRunInProcessDailyReport(repEngine.store, dataDir, afterTime);
      assert.equal(dueCheck.due, true);
      fs.mkdirSync(path.dirname(dueCheck.reportPath), { recursive: true });
      fs.writeFileSync(dueCheck.reportPath, '# ok\n', 'utf8');
      assert.equal(shouldRunInProcessDailyReport(repEngine.store, dataDir, afterTime).due, false);
      fs.rmSync(dueCheck.reportPath, { force: true });
      setInProcessSchedule(repEngine.store, { enabled: false });
      assert.equal(shouldRunInProcessDailyReport(repEngine.store, dataDir, afterTime).due, false);
    } finally {
      repEngine.close();
    }

    const dshHomeDesktop = makeTempDir('wb-dsh-desktop-');
    const dshHomeWeb = makeTempDir('wb-dsh-web-');
    try {
      fs.mkdirSync(path.join(dshHomeDesktop, '.dsh', 'profiles', 'desktop'), { recursive: true });
      assert.equal(resolveDshPatchPath(dshHomeDesktop).profile, 'desktop');
      assert.equal(resolveDshPatchPath(dshHomeDesktop, 'web').profile, 'web');

      fs.mkdirSync(path.join(dshHomeWeb, '.dsh', 'profiles', 'web'), { recursive: true });
      assert.equal(resolveDshPatchPath(dshHomeWeb).profile, 'web');
    } finally {
      fs.rmSync(dshHomeDesktop, { recursive: true, force: true });
      fs.rmSync(dshHomeWeb, { recursive: true, force: true });
    }
  } finally {
    process.env.HOME = prevHome;
    process.env.USERPROFILE = prevUserProfile;
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mitWs, { recursive: true, force: true });
    fs.rmSync(otherWs, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});
