import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { BlobStore } from '../packages/core/src/index.ts';
import type { HarvesterTrajectoryV2 } from '../packages/core/src/index.ts';
import {
  compileTrajectoryForProfile,
  computeAssistantLossMask,
  exportFourTracks,
  loadTargetProfile,
  parseSimpleYaml,
} from '../packages/retarget/src/index.ts';
import { HarvesterEngine } from '../packages/mcp-cli/src/harvester-engine.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSampleTrajectory(opts: {
  id: string;
  workspaceId?: string;
  privacy?: 'exportable' | 'private';
  targetText?: string;
  acceptanceStatus?: HarvesterTrajectoryV2['git_snapshots']['acceptance_status'];
  userInterrupted?: boolean;
  agentDiffBlob?: string;
  finalDiffBlob?: string;
  overlapRatio?: number;
}): HarvesterTrajectoryV2 {
  return {
    schema_version: 'atif-v2.0+harvester-2.1',
    trajectory_id: opts.id,
    session_id: `sess_${opts.id}`,
    started_at: '2026-12-25T06:00:00Z',
    updated_at: '2026-12-25T06:05:00Z',
    privacy: opts.privacy ?? 'exportable',
    lineage: { relation: 'root' },
    provenance: {
      source_harness: 'antigravity',
      adapter_used: 'adapter-antigravity@0.3.0',
      capture_paths: ['A', 'C'],
      path_b_mode: 'registry_enrichment',
      strip_cot: true,
    },
    environment: {
      workspace_id: opts.workspaceId ?? 'ws_demo1234',
      workspace_root_virtual: '/workspace/repo',
      workspace_root_real: 'c:/users/secret_user/secret_repo',
      os: 'win32',
      arch: 'x64',
      shell: 'powershell',
      git_dirty_at_start: false,
      runtime_versions: { node: 'v26.14.0' },
      lockfile_hashes: {},
    },
    workspace_rules: [{ path: 'AGENTS.md', sha256: 'abc', content_preview: 'Use npm test.' }],
    candidate_tools: [],
    git_snapshots: {
      acceptance_status: opts.acceptanceStatus ?? 'COMMITTED_AS_IS',
      agent_diff_blob: opts.agentDiffBlob,
      final_diff_blob: opts.finalDiffBlob,
      overlap_ratio: opts.overlapRatio,
    },
    observed_signals: {
      final_verifier_status: 'VERIFIED_PASS',
      had_tool_error: false,
      error_resolved_later: false,
      user_interrupted: opts.userInterrupted ?? false,
      dead_loop_spans: [],
      verification_events: [
        { step_index: 3, category: 'test', command: 'npm test', exit_code: 0 },
      ],
    },
    steps: [
      { step_index: 0, timestamp: '2026-12-25T06:00:00Z', role: 'user', content: 'Fix token expiry' },
      {
        step_index: 1,
        timestamp: '2026-12-25T06:00:01Z',
        role: 'system',
        content: '<SYSTEM_MESSAGE>Plan mode handoff noise</SYSTEM_MESSAGE>',
      },
      {
        step_index: 2,
        timestamp: '2026-12-25T06:00:02Z',
        role: 'assistant',
        content: 'Reading auth.ts',
        actions: [
          {
            action_id: 'a0',
            tool_name: 'update_focus',
            arguments: { focus: 'UI status only' },
            observation_preview: 'OK',
            is_error: false,
          },
          {
            action_id: 'a1',
            tool_name: 'read_file',
            primitive_op: 'fs.read',
            arguments: { Path: '/workspace/repo/src/auth.ts', StartLine: 1, EndLine: 10 },
            observation_preview: 'export const TOKEN_EXPIRY = 60;',
            is_error: false,
          },
        ],
      },
      {
        step_index: 3,
        timestamp: '2026-12-25T06:00:03Z',
        role: 'assistant',
        content: 'Updating expiry',
        actions: [
          {
            action_id: 'a2',
            tool_name: 'edit_file',
            primitive_op: 'fs.edit',
            arguments: {
              Path: '/workspace/repo/src/auth.ts',
              Target: opts.targetText ?? 'TOKEN_EXPIRY = 60',
              Replacement: 'TOKEN_EXPIRY = 3600',
            },
            observation_preview: 'Made 1 replacement.',
            is_error: false,
          },
          {
            action_id: 'a_mcp',
            tool_name: 'call_mcp_tool',
            primitive_op: 'mcp.call',
            arguments: { ServerName: 'my_srv', ToolName: 'ping', Arguments: { x: 1 } },
            observation_preview: 'pong',
            is_error: false,
          },
        ],
      },
      {
        step_index: 4,
        timestamp: '2026-12-25T06:00:04Z',
        role: 'assistant',
        content: '',
        actions: [
          {
            action_id: 'a3',
            tool_name: 'run_command',
            primitive_op: 'shell.exec',
            arguments: { CommandLine: 'npm test' },
            observation_preview: 'PASS',
            exit_code: 0,
            is_error: false,
          },
        ],
      },
    ],
  };
}

test('0-LLM Roundtrip validates mappedArgs, fixes MCP template name, and filters noisy SYSTEM_MESSAGE', () => {
  const dshProfile = loadTargetProfile('dsh');
  const t0Files = new Map([['src/auth.ts', 'export const TOKEN_EXPIRY = 60;\n']]);
  const endFiles = new Map([['src/auth.ts', 'export const TOKEN_EXPIRY = 3600;\n']]);

  const goodTraj = makeSampleTrajectory({ id: 'good' });
  const compiledGood = compileTrajectoryForProfile(goodTraj, dshProfile, {
    t0Files,
    expectedEndFiles: endFiles,
  });
  assert.equal(compiledGood.meta.roundtrip_status, 'PASSED');

  const toolNames = compiledGood.messages
    .flatMap((m) => m.tool_calls ?? [])
    .map((tc) => tc.function.name);
  assert.deepEqual(toolNames, ['read', 'edit', 'mcp__my_srv__ping', 'bash']);
  assert.ok(!JSON.stringify(compiledGood.messages).includes('Plan mode handoff noise'));

  const mask = computeAssistantLossMask(compiledGood.messages);
  compiledGood.messages.forEach((m, i) => assert.equal(mask[i], m.role === 'assistant'));

  // Corrupted patch fails Roundtrip
  const badTraj = makeSampleTrajectory({ id: 'bad', targetText: 'DOES_NOT_EXIST' });
  const compiledBad = compileTrajectoryForProfile(badTraj, dshProfile, {
    t0Files,
    expectedEndFiles: endFiles,
  });
  assert.equal(compiledBad.meta.roundtrip_status, 'FAILED');

  // Broken TargetProfile mapping (drops old_str!) MUST ALSO be caught by Roundtrip!
  const brokenProfile = {
    ...dshProfile,
    mappings: {
      ...dshProfile.mappings,
      'fs.edit': { tool: 'edit', args: { path: '$.path', new_str: '$.new_str' } },
    },
  };
  const compiledBrokenMap = compileTrajectoryForProfile(goodTraj, brokenProfile, {
    t0Files,
    expectedEndFiles: endFiles,
  });
  assert.equal(compiledBrokenMap.meta.roundtrip_status, 'FAILED');
});

test('exportFourTracks enforces privacy gate, strips workspace_root_real, uses finalDiff for DPO chosen, deduplicates DPO, and groups SKILL.md per workspace', () => {
  const outDir = makeTempDir('th-export-');
  const blobDir = makeTempDir('th-export-blobs-');
  try {
    const blobs = new BlobStore(blobDir);
    const agentDiffRef = blobs.put('-TOKEN_EXPIRY = 60\n+TOKEN_EXPIRY = 3600');
    const finalDiffRef = blobs.put('-TOKEN_EXPIRY = 60\n+TOKEN_EXPIRY = envOr(3600)');

    const dshProfile = loadTargetProfile('dsh');
    const tWs1 = makeSampleTrajectory({
      id: 'tr_hpe',
      workspaceId: 'ws_alpha',
      acceptanceStatus: 'COMMITTED_WITH_EDITS',
      agentDiffBlob: agentDiffRef,
      finalDiffBlob: finalDiffRef,
      overlapRatio: 0.75,
    });
    const tWs2 = makeSampleTrajectory({
      id: 'tr_beta',
      workspaceId: 'ws_beta',
      userInterrupted: true,
    });
    const tPrivate = makeSampleTrajectory({
      id: 'tr_secret',
      workspaceId: 'ws_alpha',
      privacy: 'private',
    });

    const report = exportFourTracks({
      trajectories: [tWs1, tWs2, tPrivate],
      profile: dshProfile,
      options: { profileId: 'dsh', outputDir: outDir, sftFormat: 'openai', onlyVerified: true },
      blobStore: blobs,
      // Pass duplicate existing pair with same pair_id to verify deduplication!
      existingDpoPairs: [
        {
          pair_id: 'dpo_hpe_tr_hpe',
          trajectory_id: 'tr_hpe',
          workspace_id: 'ws_alpha',
          pair_source: 'HUMAN_POST_EDIT',
          prompt: [],
          chosen: [],
          rejected: [],
          created_at: new Date().toISOString(),
        },
        {
          pair_id: 'dpo_hpe_tr_secret',
          trajectory_id: 'tr_secret',
          workspace_id: 'ws_alpha',
          pair_source: 'HUMAN_POST_EDIT',
          prompt: [],
          chosen: [],
          rejected: [],
          created_at: new Date().toISOString(),
        },
      ],
    });

    assert.equal(report.counts.skipped_private, 1);
    assert.equal(report.counts.track0_cleaned_atif, 2);
    assert.equal(report.counts.track1_sft, 2);
    assert.equal(report.counts.track2_dpo, 1, 'DPO must deduplicate by pair_id and drop private trajectories');
    assert.equal(report.counts.track3_skills, 2, 'SKILL.md must be generated per workspace');

    const track0Raw = fs.readFileSync(report.files.cleaned_atif!, 'utf8');
    assert.ok(!track0Raw.includes('secret_user'), 'workspace_root_real must be stripped from Track 0');
    assert.ok(!track0Raw.includes('tr_secret'));
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.rmSync(blobDir, { recursive: true, force: true });
  }
});

test('Full end-to-end snapshot->sync->evaluateAcceptance->Roundtrip->DPO pipeline works', async () => {
  const dataDir = makeTempDir('th-e2e-pipe-data-');
  const wsDir = makeTempDir('th-e2e-pipe-ws-');
  const expDir = makeTempDir('th-e2e-pipe-exp-');
  const engine = new HarvesterEngine({ dataDir, adapters: [] });
  try {
    fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'src', 'auth.ts'), 'export const EXPIRY = 60;\n', 'utf8');

    // T0 before agent runs
    const t0 = engine.recordSnapshot(wsDir, 'T0');
    assert.ok(t0);

    // Agent modifies file
    fs.writeFileSync(path.join(wsDir, 'src', 'auth.ts'), 'export const EXPIRY = 3600;\n', 'utf8');
    const tEnd = engine.recordSnapshot(wsDir, 'T_agent_end');
    assert.ok(tEnd);

    // Human edits slightly & commits
    fs.writeFileSync(path.join(wsDir, 'src', 'auth.ts'), 'export const EXPIRY = 3600;\nexport const STRICT = true;\n', 'utf8');
    const tFinal = engine.recordSnapshot(wsDir, 'T_human_final');
    assert.ok(tFinal);

    // Ingest matching trajectory (without snapshots yet) then correlate via sync
    const atifFile = path.join(dataDir, 'pipe.atif.jsonl');
    fs.writeFileSync(
      atifFile,
      JSON.stringify({
        trajectory_id: 'tr_pipe_1',
        started_at: new Date(Date.now() - 5000).toISOString(),
        updated_at: new Date().toISOString(),
        steps: [
          { step_index: 0, timestamp: new Date(Date.now() - 5000).toISOString(), role: 'user', content: 'Update expiry' },
          {
            step_index: 1,
            timestamp: new Date().toISOString(),
            role: 'assistant',
            content: 'Done',
            actions: [
              {
                action_id: 'e1',
                tool_name: 'edit_file',
                primitive_op: 'fs.edit',
                arguments: { Path: '/workspace/repo/src/auth.ts', Target: 'EXPIRY = 60', Replacement: 'EXPIRY = 3600' },
                observation_preview: 'ok',
                is_error: false,
              },
            ],
          },
        ],
      }) + '\n',
      'utf8'
    );
    engine.ingestAtif(atifFile, wsDir);

    // Re-sync with a tiny adapter returning the trajectory to run snapshot correlation
    const rawTraj = engine.inspectTrajectory('tr_pipe_1')!;
    const pipeEngine = new HarvesterEngine({
      dataDir,
      adapters: [
        {
          name: 'mock-pipe',
          tier: 'tier1',
          detect: () => true,
          sync: async () => ({
            trajectories: [rawTraj],
            warnings: [],
            stats: { scannedFiles: 1, emittedTrajectories: 1, skippedFiles: 0 },
          }),
        },
      ],
    });
    try {
      await pipeEngine.syncWorkspace({ workspacePath: wsDir });
      const correlated = pipeEngine.inspectTrajectory('tr_pipe_1')!;
      assert.equal(correlated.git_snapshots.acceptance_status, 'COMMITTED_WITH_EDITS');
      assert.ok(correlated.git_snapshots.final_diff_blob);

      const report = pipeEngine.exportDataset({
        workspacePath: wsDir,
        profileId: 'dsh',
        outputDir: expDir,
      });
      assert.equal(report.counts.track1_sft, 1);
      assert.equal(report.counts.track2_dpo, 1);

      const sftRec = JSON.parse(fs.readFileSync(report.files.sft!, 'utf8').trim());
      assert.equal(sftRec.meta.roundtrip_status, 'PASSED');

      const dpoRec = JSON.parse(fs.readFileSync(report.files.dpo!, 'utf8').trim());
      assert.equal(dpoRec.pair_source, 'HUMAN_POST_EDIT');
      assert.ok(dpoRec.chosen[0].content.includes('STRICT = true'));
      assert.ok(dpoRec.chosen[0].content.includes('3600'));
    } finally {
      pipeEngine.close();
    }
  } finally {
    engine.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(expDir, { recursive: true, force: true });
  }
});

test('Regression: error-then-fix passes Roundtrip, MultiEdit lowercase edits work, AGENTS.md $& survives, unselected DPO never leaks, and YAML handles quotes & 4-space indent', () => {
  const outDir = makeTempDir('th-ret-reg-');
  try {
    const dshProfile = loadTargetProfile('dsh');
    const t0Files = new Map([['src/a.ts', 'export const X = 1;\nexport const Y = 2;\n']]);
    const endFiles = new Map([['src/a.ts', 'export const X = 10;\nexport const Y = 20;\n']]);

    // 1. Failed edit followed by successful MultiEdit (lowercase `edits`!) + $& / $$ in AGENTS.md
    const traj = makeSampleTrajectory({ id: 'tr_err_fix' });
    traj.workspace_rules = [{ path: 'AGENTS.md', sha256: 'x', content_preview: 'Price is $$100 and $& token.' }];
    traj.steps = [
      { step_index: 0, timestamp: '2026-12-25T06:00:00Z', role: 'user', content: 'update X and Y' },
      {
        step_index: 1,
        timestamp: '2026-12-25T06:00:01Z',
        role: 'assistant',
        content: 'oops wrong target',
        actions: [
          {
            action_id: 'bad_e',
            tool_name: 'Edit',
            primitive_op: 'fs.edit',
            arguments: { file_path: '/workspace/repo/src/a.ts', old_string: 'NO_SUCH', new_string: 'X = 10' },
            observation_preview: 'Error: old_string not found',
            is_error: true,
          },
        ],
      },
      {
        step_index: 2,
        timestamp: '2026-12-25T06:00:02Z',
        role: 'assistant',
        content: 'fixed via MultiEdit',
        actions: [
          {
            action_id: 'ok_me',
            tool_name: 'MultiEdit',
            primitive_op: 'fs.edit',
            arguments: {
              file_path: '/workspace/repo/src/a.ts',
              edits: [
                { old_string: 'X = 1', new_string: 'X = 10' },
                { old_string: 'Y = 2', new_string: 'Y = 20' },
              ],
            },
            observation_preview: 'Updated',
            is_error: false,
          },
        ],
      },
    ];

    const compiled = compileTrajectoryForProfile(traj, dshProfile, { t0Files, expectedEndFiles: endFiles });
    assert.equal(compiled.meta.roundtrip_status, 'PASSED', 'Failed edit before fix must NOT fail Roundtrip');
    assert.ok(compiled.messages[0].content.includes('$$100 and $& token.'), 'System prompt must not expand $&/$$');

    // 2. Allowlist DPO filtering: unselected trajectory's existing DPO pair MUST NOT leak!
    const report = exportFourTracks({
      trajectories: [makeSampleTrajectory({ id: 'tr_selected' })],
      profile: dshProfile,
      options: { profileId: 'dsh', outputDir: outDir, onlyVerified: true },
      existingDpoPairs: [
        {
          pair_id: 'dpo_unselected',
          trajectory_id: 'tr_not_selected_or_private',
          workspace_id: 'ws_demo1234',
          pair_source: 'HUMAN_POST_EDIT',
          prompt: [],
          chosen: [],
          rejected: [],
          created_at: new Date().toISOString(),
        },
      ],
    });
    assert.equal(report.counts.track2_dpo, 0, 'Unselected/private DPO pair must NOT leak');

    // 3. Quote-aware YAML comments & 4-space indentation
    const parsed = parseSimpleYaml(`
profile_id: custom-4
system_prompt_template: "Rule #1: keep it clean" # trailing comment
mappings:
    fs.read:
        tool: view # inline comment
        args:
            path: "$.path"
`);
    assert.equal(parsed.system_prompt_template, 'Rule #1: keep it clean');
    assert.deepEqual((parsed.mappings as Record<string, unknown>)['fs.read'], {
      tool: 'view',
      args: { path: '$.path' },
    });
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('v0.4 Export Compliance Gate ② (permissive-only filter) and Gate ④ (custom word scrub + red-light block)', () => {
  const outDir = makeTempDir('wb-exp-comp-');
  try {
    const dshProfile = loadTargetProfile('dsh');
    const tMit = makeSampleTrajectory({ id: 'tr_mit' });
    tMit.environment.repo_license = 'MIT';
    tMit.environment.repo_license_category = 'permissive';

    const tGpl = makeSampleTrajectory({ id: 'tr_gpl' });
    tGpl.environment.repo_license = 'GPL-3.0';
    tGpl.environment.repo_license_category = 'copyleft';

    const tUnknown = makeSampleTrajectory({ id: 'tr_unk' });
    tUnknown.environment.repo_license = 'PROPRIETARY_OR_UNKNOWN';
    tUnknown.environment.repo_license_category = 'proprietary_or_unknown';

    const filtered = exportFourTracks({
      trajectories: [tMit, tGpl, tUnknown],
      profile: dshProfile,
      options: {
        profileId: 'dsh',
        outputDir: outDir,
        onlyVerified: true,
        licensePolicy: 'permissive-only',
      },
    });
    assert.equal(filtered.counts.track1_sft, 1);
    assert.equal(filtered.counts.skipped_license_policy, 2);
    assert.deepEqual(filtered.compliance.license_breakdown, {
      MIT: 1,
      'GPL-3.0': 1,
      PROPRIETARY_OR_UNKNOWN: 1,
    });

    // Gate ④: custom redact words added after sync are scrubbed automatically at export time
    const tWord = makeSampleTrajectory({ id: 'tr_word' });
    tWord.steps[0].content = 'Refactor ProjectOrion auth flow';
    const scrubbedReport = exportFourTracks({
      trajectories: [tWord],
      profile: dshProfile,
      options: {
        profileId: 'dsh',
        outputDir: outDir,
        onlyVerified: true,
        customRedactWords: ['ProjectOrion'],
      },
    });
    assert.ok(scrubbedReport.compliance.custom_word_redactions >= 1);
    assert.ok(!fs.readFileSync(scrubbedReport.files.cleaned_atif!, 'utf8').includes('ProjectOrion'));

    // Gate ④: unresolved validated CN ID passed inside a private-exempt raw field blocks unless allowFlagged=true
    const tFlagged = makeSampleTrajectory({ id: 'tr_flag' });
    tFlagged.steps[0].content = 'User ID is 11010519491231002X';
    // Without customWords, exportScrubber doesn't re-scrub track lines -> scanComplianceFlags catches it!
    assert.throws(
      () =>
        exportFourTracks({
          trajectories: [tFlagged],
          profile: dshProfile,
          options: { profileId: 'dsh', outputDir: outDir, onlyVerified: true },
        }),
      /COMPLIANCE_BLOCKED/
    );
    const overrideReport = exportFourTracks({
      trajectories: [tFlagged],
      profile: dshProfile,
      options: { profileId: 'dsh', outputDir: outDir, onlyVerified: true, allowFlagged: true },
    });
    assert.equal(overrideReport.compliance.blocked, false);
    assert.ok(overrideReport.compliance.flagged_findings.some((f) => f.kind === 'CN_ID'));
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('Regression v0.4 audit: exportFourTracks scrubs structured JSON before stringify and scrubs soft PII even without custom words', () => {
  const outDir = makeTempDir('wb-exp-struct-');
  try {
    const dshProfile = loadTargetProfile('dsh');

    // Part A: custom words matching JSON keys ("user", "content") + PASSWORD=..." MUST remain valid JSONL
    const tJson = makeSampleTrajectory({ id: 'tr_json_safe' });
    tJson.steps[0].content = 'Check ProjectOrion config PASSWORD=mysecretpass" next';
    const rCustom = exportFourTracks({
      trajectories: [tJson],
      profile: dshProfile,
      options: {
        profileId: 'dsh',
        outputDir: outDir,
        onlyVerified: true,
        customRedactWords: ['user', 'content', 'ProjectOrion'],
      },
    });
    const t0Line = fs.readFileSync(rCustom.files.cleaned_atif!, 'utf8').trim();
    const t1Line = fs.readFileSync(rCustom.files.sft!, 'utf8').trim();
    const t0Obj = JSON.parse(t0Line) as HarvesterTrajectoryV2;
    const t1Obj = JSON.parse(t1Line) as { messages: Array<{ role: string; content: string }> };
    assert.equal(t0Obj.steps[0].role, 'user');
    assert.ok(!t0Obj.steps[0].content.includes('ProjectOrion'));
    assert.ok(t1Obj.messages.some((m) => m.role === 'user'));

    // Part B: empty customWords MUST STILL scrub legacy soft PII while keeping high-risk CN_ID/token blocking
    const tLegacyPii = makeSampleTrajectory({ id: 'tr_legacy_pii' });
    tLegacyPii.steps[0].content = 'Reach alice@company.io at 13812345678 on 192.168.1.42';
    const rSoft = exportFourTracks({
      trajectories: [tLegacyPii],
      profile: dshProfile,
      options: {
        profileId: 'dsh',
        outputDir: outDir,
        onlyVerified: true,
        customRedactWords: [],
      },
    });
    const softRaw = fs.readFileSync(rSoft.files.cleaned_atif!, 'utf8');
    assert.ok(!softRaw.includes('alice@company.io'));
    assert.ok(!softRaw.includes('13812345678'));
    assert.ok(!softRaw.includes('192.168.1.42'));
    assert.ok(rSoft.compliance.pii_redactions >= 3);

    const tGhFlag = makeSampleTrajectory({ id: 'tr_gh_flag' });
    tGhFlag.steps[0].content = 'Leak ghp_1234567890abcdefghijklmnop';
    assert.throws(
      () =>
        exportFourTracks({
          trajectories: [tGhFlag],
          profile: dshProfile,
          options: { profileId: 'dsh', outputDir: outDir, onlyVerified: true },
        }),
      /COMPLIANCE_BLOCKED/
    );
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('v0.5 Export: --gzip outputs readable .jsonl.gz files and --trim-shell-logs trims only shell outputs while keeping read_file lossless', () => {
  const outDir = makeTempDir('wb-v05-exp-');
  try {
    const dshProfile = loadTargetProfile('dsh');
    const longReadCode = `// START_CODE\n${'const x = 1;\n'.repeat(600)}// END_CODE`;
    const longShellLog = `START_SHELL\n${'npm warn dep\n'.repeat(600)}END_SHELL`;
    const traj = makeSampleTrajectory({ id: 'tr_v05_exp' });
    traj.steps[2].actions![1].observation_preview = longReadCode;
    traj.steps[4].actions![0].observation_preview = longShellLog;

    const report = exportFourTracks({
      trajectories: [traj],
      profile: dshProfile,
      options: {
        profileId: 'dsh',
        outputDir: outDir,
        onlyVerified: true,
        gzip: true,
        trimShellLogs: true,
      },
    });

    assert.ok(report.files.cleaned_atif?.endsWith('.jsonl.gz'));
    assert.ok(report.files.sft?.endsWith('.jsonl.gz'));
    assert.ok(report.files.dpo?.endsWith('.jsonl.gz'));

    const t0Text = zlib.gunzipSync(fs.readFileSync(report.files.cleaned_atif!)).toString('utf8').trim();
    const t0Obj = JSON.parse(t0Text) as HarvesterTrajectoryV2;
    assert.equal(t0Obj.steps[2].actions![1].observation_preview, longReadCode, 'read_file output must stay 100% lossless');
    const shellObs = t0Obj.steps[4].actions![0].observation_preview;
    assert.ok(shellObs.includes('...[trimmed shell log]...'), 'oversized shell output must be trimmed');
    assert.ok(shellObs.startsWith('START_SHELL'));
    assert.ok(shellObs.endsWith('END_SHELL'));

    // Ensure SFT .jsonl.gz also parses cleanly
    const sftText = zlib.gunzipSync(fs.readFileSync(report.files.sft!)).toString('utf8').trim();
    assert.ok(JSON.parse(sftText).messages.length > 0);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
