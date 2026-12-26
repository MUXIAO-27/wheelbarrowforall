import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AntigravityAdapter } from '../adapters/antigravity/src/index.ts';
import { CodexAdapter } from '../adapters/codex/src/adapter.ts';
import { ClaudeCodeAdapter } from '../adapters/claude-code/src/adapter.ts';
import {
  CommunityBridgeAdapter,
  ingestAtifFile,
  validateBridgeName,
} from '../adapters/community-bridge/src/adapter.ts';
import { DEFAULT_INLINE_LIMIT_BYTES } from '../packages/core/src/index.ts';
import { HarvesterEngine } from '../packages/mcp-cli/src/harvester-engine.ts';
import type { SourceAdapter } from '../packages/core/src/index.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('AntigravityAdapter keeps subagent lineage when child appears later, skips interleaved SYSTEM_MESSAGE, and scrubs >16KiB blobs', async () => {
  const dataDir = makeTempDir('th-ag-data-');
  const brainRoot = makeTempDir('th-ag-brain-');
  try {
    // Parent sorts alphabetically BEFORE child, AND also test child sorted after parent
    const parentCid = '11111111-1111-1111-1111-111111111111';
    const childCid = '22222222-2222-2222-2222-222222222222';
    const parentLogs = path.join(brainRoot, parentCid, '.system_generated', 'logs');
    const childLogs = path.join(brainRoot, childCid, '.system_generated', 'logs');
    fs.mkdirSync(parentLogs, { recursive: true });
    fs.mkdirSync(childLogs, { recursive: true });

    const bigSecret = 'sk-proj-9999888877776666555544443333';
    const bigObservation = 'LOG_LINE\n'.repeat(Math.ceil(DEFAULT_INLINE_LIMIT_BYTES / 8)) + `\nTAIL_SECRET=${bigSecret}\n`;

    const parentLines = [
      {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-25T05:00:00Z',
        content: 'Fix auth.ts',
      },
      {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-25T05:00:01Z',
        model: 'test-model',
        thinking: 'SECRET_COT_MUST_BE_STRIPPED',
        tool_calls: [
          { name: 'read_file', args: { Path: 'C:/Repo/src/auth.ts' } },
          { name: 'invoke_subagent', args: { TypeName: 'research', Role: 'Helper', Prompt: 'Check tests' } },
        ],
      },
      // Interleaved SYSTEM_MESSAGE between PLANNER_RESPONSE and GENERIC tool results!
      {
        step_index: 2,
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        created_at: '2026-12-25T05:00:01.500Z',
        content: '<SYSTEM_MESSAGE>Plan mode notice</SYSTEM_MESSAGE>',
      },
      {
        step_index: 3,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-25T05:00:02Z',
        content: `Created At: 2026-12-25T05:00:01Z\nCompleted At: 2026-12-25T05:00:03Z\n${bigObservation}`,
      },
      {
        step_index: 4,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-25T05:00:04Z',
        content: `Created At: 2026-12-25T05:00:02Z\nCompleted At: 2026-12-25T05:00:05Z\nStarted subagent ${childCid}`,
      },
    ];
    fs.writeFileSync(
      path.join(parentLogs, 'transcript_full.jsonl'),
      parentLines.map((l) => JSON.stringify(l)).join('\n') + '\n',
      'utf8'
    );

    fs.writeFileSync(
      path.join(childLogs, 'transcript_full.jsonl'),
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-25T05:00:03Z',
        content: 'Check tests',
      }) + '\n',
      'utf8'
    );

    // Run through HarvesterEngine so full scrubbing happens before blob write!
    const engine = new HarvesterEngine({
      dataDir,
      adapters: [new AntigravityAdapter({ roots: [brainRoot] })],
    });
    try {
      await engine.syncWorkspace({});
      const childTraj = engine.inspectTrajectory(`tr_ag_${childCid}`);
      assert.ok(childTraj);
      assert.equal(childTraj!.lineage.relation, 'subagent', 'Subagent must NOT be overwritten as root');
      assert.equal(childTraj!.lineage.parent_trajectory_id, `tr_ag_${parentCid}`);

      const parentTraj = engine.inspectTrajectory(`tr_ag_${parentCid}`);
      assert.ok(parentTraj);
      const readStep = parentTraj!.steps.find((s) => s.role === 'assistant');
      const readAction = readStep?.actions?.[0];
      assert.equal(readAction?.primitive_op, 'fs.read');
      assert.equal(readAction?.duration_ms, 2000);
      assert.ok(readAction?.observation_blob_ref, 'Large observation should be stored in blob store');
      // Verify the blob itself is scrubbed (no plaintext secret!)
      const blobText = engine.blobs.get(readAction!.observation_blob_ref!);
      assert.ok(blobText && !blobText.includes(bigSecret), 'Secret MUST be scrubbed BEFORE blob write');
      assert.ok(blobText!.includes('<REDACTED_API_KEY_1>'));

      // Verify shrink/rewrite detection
      fs.writeFileSync(
        path.join(parentLogs, 'transcript_full.jsonl'),
        JSON.stringify(parentLines[0]) + '\n',
        'utf8'
      );
      const res2 = await engine.syncWorkspace({});
      assert.ok(res2.warnings.some((w) => w.includes('shrink/rewrite')));
    } finally {
      engine.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(brainRoot, { recursive: true, force: true });
  }
});

test('Codex splits multi-turn tool calls, Claude merges message.id chunks, and sync preserves cursors across workspaces', async () => {
  const dataDir = makeTempDir('th-multi-data-');
  const codexDir = makeTempDir('th-codex-');
  const claudeDir = makeTempDir('th-claude-');
  try {
    // Two Codex rollouts in DIFFERENT workspaces
    fs.writeFileSync(
      path.join(codexDir, 'rollout-repoA.jsonl'),
      [
        { type: 'session_meta', timestamp: '2026-12-25T02:00:00Z', payload: { id: 'cxA', cwd: 'C:/RepoA', model: 'gpt-x' } },
        { type: 'response_item', timestamp: '2026-12-25T02:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'two steps' }] } },
        { type: 'response_item', timestamp: '2026-12-25T02:00:02Z', payload: { type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"command":"ls"}' } },
        { type: 'response_item', timestamp: '2026-12-25T02:00:03Z', payload: { type: 'function_call_output', call_id: 'c1', output: 'a.ts exit code: 0' } },
        // Second sequential tool call WITHOUT an intervening text message -> MUST flush into a NEW assistant step!
        { type: 'response_item', timestamp: '2026-12-25T02:00:04Z', payload: { type: 'function_call', call_id: 'c2', name: 'shell', arguments: '{"command":"npm test"}' } },
        { type: 'response_item', timestamp: '2026-12-25T02:00:05Z', payload: { type: 'function_call_output', call_id: 'c2', output: 'PASS exit code: 0' } },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(codexDir, 'rollout-repoB.jsonl'),
      [
        { type: 'session_meta', timestamp: '2026-12-25T02:10:00Z', payload: { id: 'cxB', cwd: 'C:/RepoB', model: 'gpt-x' } },
        { type: 'response_item', timestamp: '2026-12-25T02:10:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'repo B task' }] } },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n'),
      'utf8'
    );

    const cursors = new Map<string, Record<string, unknown>>();
    const cxAdapter = new CodexAdapter({ sessionsDirs: [codexDir] });

    // Sync RepoA FIRST
    const resA = await cxAdapter.sync({
      workspacePath: 'C:/RepoA',
      dataDir,
      getCursor: (k) => cursors.get(k) ?? null,
      setCursor: (k, v) => cursors.set(k, v),
    });
    assert.equal(resA.trajectories.length, 1);
    assert.equal(resA.trajectories[0].session_id, 'cxA');
    const assistantSteps = resA.trajectories[0].steps.filter((s) => s.role === 'assistant');
    assert.equal(assistantSteps.length, 2, 'Sequential Codex tool calls must NOT collapse into 1 step');

    // Sync RepoB SECOND -> must STILL find cxB (cursor NOT swallowed during RepoA sync!)
    const resB = await cxAdapter.sync({
      workspacePath: 'C:/RepoB',
      dataDir,
      getCursor: (k) => cursors.get(k) ?? null,
      setCursor: (k, v) => cursors.set(k, v),
    });
    assert.equal(resB.trajectories.length, 1);
    assert.equal(resB.trajectories[0].session_id, 'cxB');

    // Claude Code streaming assistant rows sharing the SAME message.id
    const proj = path.join(claudeDir, 'C--Repo');
    fs.mkdirSync(proj, { recursive: true });
    const ccFile = path.join(proj, 'sess-cc.jsonl');
    fs.writeFileSync(
      ccFile,
      [
        { type: 'user', cwd: 'C:/Repo', timestamp: '2026-11-28T00:00:00Z', message: { content: 'edit file' } },
        {
          type: 'assistant',
          cwd: 'C:/Repo',
          timestamp: '2026-11-28T00:00:01Z',
          message: { id: 'msg_1', model: 'claude-x', content: [{ type: 'text', text: 'Let me read first.' }] },
        },
        {
          type: 'assistant',
          cwd: 'C:/Repo',
          timestamp: '2026-11-28T00:00:01.200Z',
          message: {
            id: 'msg_1',
            model: 'claude-x',
            content: [
              { type: 'thinking', thinking: 'CLAUDE_COT' },
              { type: 'tool_use', id: 'tu1', name: 'Read', input: { path: 'a.ts' } },
            ],
          },
        },
        {
          type: 'user',
          cwd: 'C:/Repo',
          timestamp: '2026-11-28T00:00:02Z',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'hello' }] },
        },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n'),
      'utf8'
    );
    const oldTime = new Date(Date.now() - 27 * 24 * 60 * 60 * 1000);
    fs.utimesSync(ccFile, oldTime, oldTime);

    const ccAdapter = new ClaudeCodeAdapter({ projectsDir: claudeDir });
    const ccRes = await ccAdapter.sync({
      dataDir,
      getCursor: () => null,
      setCursor: () => {},
    });
    assert.equal(ccRes.trajectories.length, 1);
    const ccAssistant = ccRes.trajectories[0].steps.filter((s) => s.role === 'assistant');
    assert.equal(ccAssistant.length, 1, 'Same message.id rows must merge into 1 assistant step');
    assert.equal(ccAssistant[0].content, 'Let me read first.');
    assert.equal(ccAssistant[0].actions?.length, 1);
    assert.ok(!JSON.stringify(ccRes.trajectories[0]).includes('CLAUDE_COT'));
    assert.ok(ccRes.warnings.some((w) => w.includes('30 days')));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(codexDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test('CommunityBridge blocks non-OSI CASS rider and HarvesterEngine isolates broken adapters', async () => {
  assert.equal(validateBridgeName('agent-sessions').allowed, true);
  assert.equal(validateBridgeName('cass').allowed, false);
  assert.throws(() => new CommunityBridgeAdapter(['cass']));

  const dataDir = makeTempDir('th-iso-');
  const codexDir = makeTempDir('th-iso-cx-');
  fs.writeFileSync(
    path.join(codexDir, 'ok.jsonl'),
    [
      { type: 'session_meta', timestamp: '2026-12-25T03:00:00Z', payload: { id: 'ok1', cwd: 'C:/Repo' } },
      { type: 'response_item', timestamp: '2026-12-25T03:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] } },
    ]
      .map((x) => JSON.stringify(x))
      .join('\n'),
    'utf8'
  );

  const throwingAdapter: SourceAdapter = {
    name: 'broken-adapter',
    tier: 'tier2',
    detect: () => true,
    sync: async () => {
      throw new Error('upstream schema exploded');
    },
  };

  const engine = new HarvesterEngine({
    dataDir,
    adapters: [throwingAdapter, new CodexAdapter({ sessionsDirs: [codexDir] })],
  });
  try {
    const syncRes = await engine.syncWorkspace({});
    assert.equal(syncRes.syncedTrajectories, 1);
    assert.equal(syncRes.adapterResults.find((a) => a.adapter === 'broken-adapter')?.status, 'error');

    const atifFile = path.join(dataDir, 'direct.atif.jsonl');
    fs.writeFileSync(
      atifFile,
      JSON.stringify({
        trajectory_id: 'tr_direct_1',
        steps: [{ step_index: 0, timestamp: '2026-12-25T04:00:00Z', role: 'user', content: 'hello', thinking: 'STRIP_ME' }],
      }) + '\n',
      'utf8'
    );
    const ingested = ingestAtifFile(atifFile);
    assert.equal(ingested.length, 1);
    assert.ok(!JSON.stringify(ingested[0]).includes('STRIP_ME'));
  } finally {
    engine.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(codexDir, { recursive: true, force: true });
  }
});

test('Regression: Codex preserves post-tool assistant ordering and Antigravity keeps unrelated workspace spool files', async () => {
  const dataDir = makeTempDir('th-adp-reg-data-');
  const codexDir = makeTempDir('th-adp-reg-cx-');
  const brainRoot = makeTempDir('th-adp-reg-ag-');
  try {
    // Codex: tool call -> output -> assistant summary text MUST be 2 separate assistant steps in order
    fs.writeFileSync(
      path.join(codexDir, 'rollout-order.jsonl'),
      [
        { type: 'session_meta', timestamp: '2026-12-25T02:00:00Z', payload: { id: 'cxOrd', cwd: 'C:/RepoOrd', model: 'gpt-x' } },
        { type: 'response_item', timestamp: '2026-12-25T02:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'check' }] } },
        { type: 'response_item', timestamp: '2026-12-25T02:00:02Z', payload: { type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"command":"pwd"}' } },
        { type: 'response_item', timestamp: '2026-12-25T02:00:03Z', payload: { type: 'function_call_output', call_id: 'c1', output: '/repo exit code: 0' } },
        { type: 'response_item', timestamp: '2026-12-25T02:00:04Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'All good.' }] } },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n'),
      'utf8'
    );
    const cxRes = await new CodexAdapter({ sessionsDirs: [codexDir] }).sync({
      dataDir,
      getCursor: () => null,
      setCursor: () => {},
    });
    const cxAssistants = cxRes.trajectories[0].steps.filter((s) => s.role === 'assistant');
    assert.equal(cxAssistants.length, 2);
    assert.equal(cxAssistants[0].actions?.length, 1);
    assert.equal(cxAssistants[0].content, '');
    assert.equal(cxAssistants[1].content, 'All good.');

    // Antigravity: syncing RepoA must NOT delete spool file belonging to RepoB
    const cidA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const cidB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const logsA = path.join(brainRoot, cidA, '.system_generated', 'logs');
    const logsB = path.join(brainRoot, cidB, '.system_generated', 'logs');
    fs.mkdirSync(logsA, { recursive: true });
    fs.mkdirSync(logsB, { recursive: true });
    fs.writeFileSync(
      path.join(logsA, 'transcript_full.jsonl'),
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-25T05:00:00Z', content: 'A' }) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(logsB, 'transcript_full.jsonl'),
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-25T05:00:00Z', content: 'B' }) + '\n',
      'utf8'
    );
    const spoolDir = path.join(dataDir, 'spool', 'antigravity');
    fs.mkdirSync(spoolDir, { recursive: true });
    const spoolA = path.join(spoolDir, 'a.json');
    const spoolB = path.join(spoolDir, 'b.json');
    fs.writeFileSync(spoolA, JSON.stringify({ conversationId: cidA, workspacePaths: ['C:/RepoA'], terminationReason: 'USER_CANCELED' }), 'utf8');
    fs.writeFileSync(spoolB, JSON.stringify({ conversationId: cidB, workspacePaths: ['C:/RepoB'], terminationReason: 'USER_CANCELED' }), 'utf8');

    const agAdapter = new AntigravityAdapter({ roots: [brainRoot] });
    const agResA = await agAdapter.sync({
      workspacePath: 'C:/RepoA',
      dataDir,
      getCursor: () => null,
      setCursor: () => {},
    });
    assert.equal(agResA.trajectories.length, 1);
    assert.equal(fs.existsSync(spoolA), false, 'Emitted conversation spool should be cleaned');
    assert.equal(fs.existsSync(spoolB), true, 'Unselected workspace spool MUST be preserved');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(codexDir, { recursive: true, force: true });
    fs.rmSync(brainRoot, { recursive: true, force: true });
  }
});

test('Regression: Antigravity transcript rewind with duplicate step_index resolves to latest branch with dense unique indices', async () => {
  const dataDir = makeTempDir('th-ag-rewind-data-');
  const brainRoot = makeTempDir('th-ag-rewind-brain-');
  try {
    const cid = '33333333-3333-3333-3333-333333333333';
    const logs = path.join(brainRoot, cid, '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });

    const lines = [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-25T05:00:00Z', content: 'start' },
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-25T05:01:00Z', content: 'OLD_REWIND_BRANCH' },
      { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-25T05:01:01Z', content: 'OLD_REPLY' },
      // Rewind back to step_index=1 (exact pattern seen in real Antigravity transcripts)
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-25T05:02:00Z', content: 'NEW_BRANCH' },
      { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-25T05:02:01Z', content: 'NEW_REPLY', tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] },
      { step_index: 3, source: 'MODEL', type: 'GENERIC', created_at: '2026-12-25T05:02:02Z', content: 'Created At: 2026-12-25T05:02:01Z\nCompleted At: 2026-12-25T05:02:02Z\nPASS\nCommand exited with code 0' },
      { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-25T05:02:03Z', content: 'ALL_DONE' },
    ];
    fs.writeFileSync(
      path.join(logs, 'transcript_full.jsonl'),
      lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
      'utf8'
    );

    const engine = new HarvesterEngine({
      dataDir,
      adapters: [new AntigravityAdapter({ roots: [brainRoot] })],
    });
    try {
      const res = await engine.syncWorkspace({});
      assert.equal(res.syncedTrajectories, 1);
      assert.equal(res.adapterResults[0].status, 'ok');
      assert.ok(res.warnings.some((w) => w.includes('transcript rewind')));

      const traj = engine.inspectTrajectory(`tr_ag_${cid}`);
      assert.ok(traj);
      assert.deepEqual(traj!.steps.map((s) => s.step_index), [0, 1, 2, 3]);
      assert.ok(!JSON.stringify(traj).includes('OLD_REWIND_BRANCH'));
      assert.ok(JSON.stringify(traj).includes('NEW_BRANCH'));
      assert.equal(engine.store.hasInconsistentSessions(), false);
    } finally {
      engine.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(brainRoot, { recursive: true, force: true });
  }
});
