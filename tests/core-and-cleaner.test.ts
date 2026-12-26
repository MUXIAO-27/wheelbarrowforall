import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BlobStore,
  DEFAULT_INLINE_LIMIT_BYTES,
  HarvesterStore,
  PathVirtualizer,
  SecretScrubber,
  addCustomRedactWord,
  analyzeObservedSignals,
  classifySpdxLicense,
  detectRepoLicense,
  isValidCnResidentId,
  isValidLuhnCard,
  loadCustomRedactWords,
  normalizeWorkspacePath,
  readTextAuto,
  removeCustomRedactWord,
  scanComplianceFlags,
  sha256Text,
  workspaceId,
} from '../packages/core/src/index.ts';
import type { HarvesterStepV2, HarvesterTrajectoryV2 } from '../packages/core/src/index.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('BlobStore keeps <=16KiB inline and externalizes larger content via sha256', () => {
  const dir = makeTempDir('th-blob-');
  try {
    const store = new BlobStore(dir);
    const small = 'hello world';
    const smallRes = store.inlineOrBlob(small);
    assert.equal(smallRes.preview, small);
    assert.equal(smallRes.blobRef, undefined);

    const big = 'A'.repeat(DEFAULT_INLINE_LIMIT_BYTES + 2048);
    const bigRes = store.inlineOrBlob(big);
    assert.ok(bigRes.blobRef?.startsWith('sha256:'));
    assert.equal(Buffer.byteLength(bigRes.preview, 'utf8'), DEFAULT_INLINE_LIMIT_BYTES);
    assert.equal(store.get(bigRes.blobRef!), big);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeWorkspacePath resolves relative "." and lowercases Windows paths consistently', () => {
  assert.equal(normalizeWorkspacePath('.'), normalizeWorkspacePath(process.cwd()));
  assert.equal(workspaceId('.'), workspaceId(process.cwd()));
  assert.equal(
    workspaceId('C:\\Users\\Alice\\MyRepo\\'),
    workspaceId('c:/users/alice/myrepo')
  );
  // Keep virtualized prefixes intact
  assert.equal(normalizeWorkspacePath('/workspace/repo'), '/workspace/repo');
});

test('SecretScrubber redacts extended secret patterns deterministically and PathVirtualizer is case-insensitive on Windows', () => {
  const scrubber = new SecretScrubber();
  const fakeKey = 'sk-proj-1234567890abcdefghijklmnop';
  const fakeHf = 'hf_abcdefghijklmnopqrstuvwxyz';
  const fakeSlack = 'xoxb-123456789012-abcdefghijklmno';
  const fakeUrl = 'https://alice:SuperSecretPass123@db.internal/app';
  const input = [
    `OPENAI_API_KEY=${fakeKey}`,
    `retry with ${fakeKey}`,
    `HF=${fakeHf}`,
    `SLACK=${fakeSlack}`,
    `URL=${fakeUrl}`,
    'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abcdefghijklmno',
  ].join('\n');
  const cleaned = scrubber.scrubText(input);
  assert.ok(!cleaned.includes(fakeKey));
  assert.ok(!cleaned.includes(fakeHf));
  assert.ok(!cleaned.includes(fakeSlack));
  assert.ok(!cleaned.includes('SuperSecretPass123'));
  assert.ok(!cleaned.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'));
  const matches = cleaned.match(/<REDACTED_API_KEY_1>/g) ?? [];
  assert.equal(matches.length, 2);

  const virt = new PathVirtualizer('C:\\Users\\Alice\\work\\myrepo', '/workspace/repo', 'C:\\Users\\Alice');
  assert.equal(
    virt.virtualizeText('Reading c:/users/alice/work/myrepo/src/auth.ts'),
    'Reading /workspace/repo/src/auth.ts'
  );
});

test('Minimal-prior cleaner detects dead loops and records USER_CANCELED factually with no prior weights', () => {
  const steps: HarvesterStepV2[] = [
    { step_index: 0, timestamp: '2026-12-25T00:00:00Z', role: 'user', content: 'fix test' },
    {
      step_index: 1,
      timestamp: '2026-12-25T00:00:01Z',
      role: 'assistant',
      content: '',
      actions: [
        {
          action_id: 'a1',
          tool_name: 'run_command',
          primitive_op: 'shell.exec',
          arguments: { command: 'npm test' },
          observation_preview: 'FAIL auth.test.ts\nCommand exited with code 1',
          exit_code: 1,
          is_error: true,
        },
      ],
    },
    {
      step_index: 2,
      timestamp: '2026-12-25T00:00:02Z',
      role: 'assistant',
      content: '',
      actions: [
        {
          action_id: 'a2',
          tool_name: 'run_command',
          primitive_op: 'shell.exec',
          arguments: { command: 'npm test' },
          observation_preview: 'FAIL auth.test.ts\nCommand exited with code 1',
          exit_code: 1,
          is_error: true,
        },
      ],
    },
    {
      step_index: 3,
      timestamp: '2026-12-25T00:00:03Z',
      role: 'assistant',
      content: '',
      actions: [
        {
          action_id: 'a3',
          tool_name: 'run_command',
          primitive_op: 'shell.exec',
          arguments: { command: 'npm test' },
          observation_preview: 'FAIL auth.test.ts\nCommand exited with code 1',
          exit_code: 1,
          is_error: true,
        },
      ],
    },
    {
      step_index: 4,
      timestamp: '2026-12-25T00:00:04Z',
      role: 'assistant',
      content: 'fixed it',
      actions: [
        {
          action_id: 'a4',
          tool_name: 'run_command',
          primitive_op: 'shell.exec',
          arguments: { command: 'npm test' },
          observation_preview: 'PASS auth.test.ts\nCommand exited with code 0',
          exit_code: 0,
          is_error: false,
        },
      ],
    },
    {
      step_index: 5,
      timestamp: '2026-12-25T00:00:05Z',
      role: 'system',
      content: '',
      control_event: { kind: 'USER_CANCELED', raw_reason: 'USER_CANCELED' },
    },
  ];

  const signals = analyzeObservedSignals(steps, true);
  assert.equal(signals.had_tool_error, true);
  assert.equal(signals.error_resolved_later, true);
  assert.equal(signals.final_verifier_status, 'VERIFIED_PASS');
  assert.equal(signals.user_interrupted, true);
  assert.equal(signals.dead_loop_spans.length, 1);
  assert.equal(steps[1].pruned_as_dead_loop, true);
  assert.equal(steps[4].pruned_as_dead_loop, false);
  assert.equal('weight' in (signals as unknown as Record<string, unknown>), false);
  assert.equal(steps[5].control_event?.kind, 'USER_CANCELED');
});

test('HarvesterStore persists dual-mode ATIF, privacy tags, and garbage-collects orphan blobs on purge', () => {
  const dir = makeTempDir('th-store-');
  const store = new HarvesterStore(dir);
  const blobs = new BlobStore(dir);
  try {
    const orphanRef = blobs.put('large orphan payload');
    const keptRef = blobs.put('large live payload');

    const traj: HarvesterTrajectoryV2 = {
      schema_version: 'atif-v2.0+harvester-2.1',
      trajectory_id: 'tr_test_1',
      session_id: 'sess_1',
      started_at: '2026-12-25T01:00:00Z',
      updated_at: '2026-12-25T01:05:00Z',
      privacy: 'exportable',
      lineage: { relation: 'root' },
      provenance: {
        source_harness: 'antigravity',
        adapter_used: 'test',
        capture_paths: ['A'],
        path_b_mode: 'registry_enrichment',
        strip_cot: true,
      },
      environment: {
        workspace_id: 'ws_1234',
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
      git_snapshots: { acceptance_status: 'UNCOMMITTED', agent_diff_blob: orphanRef },
      observed_signals: {
        final_verifier_status: 'VERIFIED_PASS',
        had_tool_error: false,
        error_resolved_later: false,
        user_interrupted: false,
        dead_loop_spans: [],
        verification_events: [],
      },
      steps: [{ step_index: 0, timestamp: '2026-12-25T01:00:00Z', role: 'user', content: 'hi' }],
    };

    const keptTraj: HarvesterTrajectoryV2 = {
      ...traj,
      trajectory_id: 'tr_test_2',
      environment: { ...traj.environment, workspace_id: 'ws_keep' },
      git_snapshots: { acceptance_status: 'UNCOMMITTED', agent_diff_blob: keptRef },
    };

    store.saveTrajectory(traj);
    store.saveTrajectory(keptTraj);
    assert.equal(store.countSessions(), 2);

    assert.equal(store.setTrajectoryPrivacy('tr_test_1', 'private'), true);
    assert.equal(store.getTrajectory('tr_test_1')?.privacy, 'private');
    assert.equal(store.listSessions({ includePrivate: false }).length, 1);

    const purged = store.purgeWorkspace('ws_1234');
    assert.equal(purged.deletedSessions, 1);
    assert.equal(purged.deletedBlobs, 1);
    assert.equal(blobs.has(orphanRef), false);
    assert.equal(blobs.has(keptRef), true);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Regression: UTF-8 Chinese blob cut never splits characters, PathVirtualizer handles JSON \\\\ and sibling dirs, saveTrajectory preserves disk privacy, and exact SQLite counts work', () => {
  const dir = makeTempDir('th-core-reg-');
  const store = new HarvesterStore(dir);
  const blobs = new BlobStore(dir);
  try {
    // 1. UTF-8 multi-byte boundary safety (3-byte Chinese chars; 16384 % 3 === 1)
    const cn = '中'.repeat(6000);
    const inlined = blobs.inlineOrBlob(cn);
    assert.ok(inlined.blobRef?.startsWith('sha256:'));
    assert.ok(!inlined.preview.includes('\uFFFD'), 'Preview must NOT split multi-byte UTF-8 character');
    assert.equal(store.getTrajectory('missing'), null);
    assert.equal(blobs.get(inlined.blobRef!), cn);

    // 2. PathVirtualizer handles JSON-escaped \\ and does not corrupt sibling directories
    const virt = new PathVirtualizer('C:\\Users\\Alice\\repo', '/workspace/repo', 'C:\\Users\\Alice');
    assert.equal(
      virt.virtualizeText('{"p":"C:\\\\Users\\\\Alice\\\\repo\\\\src\\\\a.ts","s":"C:\\\\Users\\\\Alice\\\\repo-other\\\\b.ts"}'),
      '{"p":"/workspace/repo/src/a.ts","s":"/home/user/repo-other/b.ts"}'
    );

    // 3. Re-saving a trajectory marked private preserves privacy ON DISK too
    const traj: HarvesterTrajectoryV2 = {
      schema_version: 'atif-v2.0+harvester-2.1',
      trajectory_id: 'tr_priv_resync',
      session_id: 'sess_priv',
      started_at: '2026-12-25T08:00:00Z',
      updated_at: '2026-12-25T08:01:00Z',
      privacy: 'exportable',
      lineage: { relation: 'root' },
      provenance: {
        source_harness: 'codex',
        adapter_used: 'test',
        capture_paths: ['A'],
        path_b_mode: 'none',
        strip_cot: true,
      },
      environment: {
        workspace_id: 'ws_priv',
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
      git_snapshots: { acceptance_status: 'UNCOMMITTED' },
      observed_signals: {
        final_verifier_status: 'UNVERIFIED',
        had_tool_error: false,
        error_resolved_later: false,
        user_interrupted: false,
        dead_loop_spans: [],
        verification_events: [],
      },
      steps: [{ step_index: 0, timestamp: '2026-12-25T08:00:00Z', role: 'user', content: 'secret' }],
    };
    const atifPath = store.saveTrajectory(traj);
    assert.ok(atifPath.endsWith('.br'), 'saveTrajectory must write Brotli .jsonl.br by default');
    store.setTrajectoryPrivacy('tr_priv_resync', 'private');
    // Simulate re-sync passing default privacy: 'exportable'
    store.saveTrajectory({ ...traj, updated_at: '2026-12-25T08:02:00Z', privacy: 'exportable' });
    const onDisk = JSON.parse(readTextAuto(atifPath).trim()) as HarvesterTrajectoryV2;
    assert.equal(onDisk.privacy, 'private', 'Disk ATIF must keep private tag on re-sync');

    // 4. Exact SQLite counts for proxy exchanges & telemetry events
    store.saveProxyExchange({
      id: 'px_1',
      timestamp: '2026-12-25T08:00:00Z',
      protocol: 'openai',
      endpoint: '/v1/chat/completions',
      payload_json: '{}',
    });
    store.saveTelemetryEvent({
      kind: 'trace',
      name: 'span',
      received_at: '2026-12-25T08:00:00Z',
      attributes_json: '{}',
    });
    assert.equal(store.countProxyExchanges(), 1);
    assert.equal(store.countTelemetryEvents(), 1);

    // 5. Duplicate step_index is normalized automatically by saveTrajectory without UNIQUE constraint failure
    const dupAtif = store.saveTrajectory({
      ...traj,
      trajectory_id: 'tr_dup_steps',
      steps: [
        { step_index: 5, timestamp: '2026-12-25T08:00:00Z', role: 'user', content: 'first' },
        { step_index: 5, timestamp: '2026-12-25T08:00:01Z', role: 'assistant', content: 'second' },
        { step_index: 2, timestamp: '2026-12-25T08:00:02Z', role: 'assistant', content: 'third' },
      ],
    });
    const savedDup = JSON.parse(readTextAuto(dupAtif).trim()) as HarvesterTrajectoryV2;
    assert.deepEqual(savedDup.steps.map((s) => s.step_index), [0, 1, 2]);
    assert.equal(store.hasInconsistentSessions(), false);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.4 Compliance Gate ② (detectRepoLicense) and Gate ④ (CN ID, Luhn card, phone, email, private IP, custom redact words)', () => {
  const dir = makeTempDir('wb-comp-');
  try {
    // Gate ②: license detection across manifest & prose files
    const mitDir = path.join(dir, 'mit');
    fs.mkdirSync(mitDir);
    fs.writeFileSync(path.join(mitDir, 'package.json'), JSON.stringify({ license: 'MIT' }), 'utf8');
    assert.deepEqual(detectRepoLicense(mitDir), { license: 'MIT', category: 'permissive', source: 'package.json' });

    const gplDir = path.join(dir, 'gpl');
    fs.mkdirSync(gplDir);
    fs.writeFileSync(path.join(gplDir, 'LICENSE'), 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n', 'utf8');
    assert.deepEqual(detectRepoLicense(gplDir), { license: 'GPL-3.0', category: 'copyleft', source: 'LICENSE' });

    const apacheDir = path.join(dir, 'apache');
    fs.mkdirSync(apacheDir);
    fs.writeFileSync(path.join(apacheDir, 'LICENSE'), 'Apache License\nVersion 2.0, January 2004\n', 'utf8');
    assert.deepEqual(detectRepoLicense(apacheDir), { license: 'Apache-2.0', category: 'permissive', source: 'LICENSE' });

    const unknownDir = path.join(dir, 'unknown');
    fs.mkdirSync(unknownDir);
    assert.equal(detectRepoLicense(unknownDir).category, 'proprietary_or_unknown');

    // Gate ④: custom words file
    const cwRes = addCustomRedactWord(dir, 'SecretAcmeCorp');
    assert.equal(cwRes.added, true);
    assert.deepEqual(loadCustomRedactWords(dir), ['SecretAcmeCorp']);

    // Checksum helpers
    assert.equal(isValidCnResidentId('11010519491231002X'), true);
    assert.equal(isValidCnResidentId('110105194912310029'), false);
    assert.equal(isValidLuhnCard('4111 1111 1111 1111'), true);
    assert.equal(isValidLuhnCard('4111 1111 1111 1112'), false);

    const scrubber = new SecretScrubber({ customWords: loadCustomRedactWords(dir), redactPii: true });
    const raw = [
      'Client: SecretAcmeCorp',
      'ID: 11010519491231002X vs random 110105194912310029',
      'Card: 4111 1111 1111 1111 vs invalid 4111 1111 1111 1112',
      'Phone: 13812345678',
      'Real email: alice@company.io Safe email: test@example.com',
      'Internal IP: 192.168.1.42 Loopback: 127.0.0.1',
    ].join('\n');
    const out = scrubber.scrubText(raw);
    assert.ok(!out.includes('SecretAcmeCorp'));
    assert.ok(!out.includes('11010519491231002X'));
    assert.ok(out.includes('110105194912310029'), 'Invalid CN ID checksum should NOT trigger false positive');
    assert.ok(!out.includes('4111 1111 1111 1111'));
    assert.ok(out.includes('4111 1111 1111 1112'), 'Invalid Luhn card should NOT trigger false positive');
    assert.ok(!out.includes('13812345678'));
    assert.ok(!out.includes('alice@company.io'));
    assert.ok(out.includes('test@example.com'), 'Safe example.com email should stay untouched');
    assert.ok(!out.includes('192.168.1.42'));
    assert.ok(out.includes('127.0.0.1'), 'Loopback IP must stay untouched');
    assert.ok(scrubber.customWordRedactionCount >= 1);
    assert.ok(scrubber.piiRedactionCount >= 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Regression v0.4 audit: PII boundaries protect hex SHAs, Luhn rejects zeros, CN ID rejects Feb 31, dual SPDX & SEE LICENSE IN work, full secret flags, and removeCustomRedactWord', () => {
  const dir = makeTempDir('wb-audit-core-');
  try {
    // 1. Hex/Git SHA must NOT be corrupted by CN_MOBILE_REGEX, while Chinese-adjacent mobile IS redacted
    const scrubber = new SecretScrubber({ redactPii: true });
    assert.equal(scrubber.scrubText('commit a13812345678f901234'), 'commit a13812345678f901234');
    const cnPhoneOut = scrubber.scrubText('手机号13812345678请保存');
    assert.ok(!cnPhoneOut.includes('13812345678'));
    assert.ok(cnPhoneOut.includes('手机号<REDACTED_PHONE_'));

    // 2. Hardened Luhn & CN ID calendar date validation
    assert.equal(isValidLuhnCard('0000 0000 0000 0000'), false);
    assert.equal(scanComplianceFlags('card 0000-0000-0000-0000').length, 0);
    assert.equal(isValidCnResidentId('110105199002310023'), false);

    // 3. Dual SPDX expressions & SEE LICENSE IN <file>
    assert.equal(classifySpdxLicense('MIT OR Apache-2.0').category, 'permissive');
    assert.equal(classifySpdxLicense('MIT AND GPL-3.0').category, 'copyleft');
    assert.equal(classifySpdxLicense('(Apache-2.0 WITH LLVM-exception)').category, 'permissive');

    const seeDir = path.join(dir, 'see-lic');
    fs.mkdirSync(seeDir);
    fs.writeFileSync(path.join(seeDir, 'package.json'), JSON.stringify({ license: 'SEE LICENSE IN LICENSE.md' }), 'utf8');
    fs.writeFileSync(path.join(seeDir, 'LICENSE.md'), 'Permission is hereby granted, free of charge, to any person obtaining a copy\n', 'utf8');
    const seeRes = detectRepoLicense(seeDir);
    assert.equal(seeRes.license, 'MIT');
    assert.equal(seeRes.category, 'permissive');

    // 4. Expanded scanComplianceFlags covers GitHub/AWS tokens & ignores redacted Bearer placeholder
    const fakeGh = 'ghp_1234567890abcdefghijklmnop';
    const fakeAws = 'AKIA1234567890ABCDEF';
    const flags = scanComplianceFlags(`GH=${fakeGh} AWS=${fakeAws} Authorization: Bearer <REDACTED_JWT_1>`);
    assert.ok(flags.some((f) => f.kind === 'GITHUB_TOKEN'));
    assert.ok(flags.some((f) => f.kind === 'AWS_KEY'));
    assert.ok(!flags.some((f) => f.kind === 'BEARER_TOKEN'));

    // 5. removeCustomRedactWord removes target word while preserving comments & siblings
    addCustomRedactWord(dir, 'AlphaSecret');
    addCustomRedactWord(dir, 'BetaSecret');
    const rmRes = removeCustomRedactWord(dir, 'AlphaSecret');
    assert.equal(rmRes.removed, true);
    assert.deepEqual(rmRes.words, ['BetaSecret']);
    const rawWords = fs.readFileSync(rmRes.path, 'utf8');
    assert.ok(rawWords.includes('#'), 'Comment header must be preserved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.5 Brotli q6 storage: transparent BlobStore compression, candidate_tools dedup, zero stream files, legacy migration via compactStorage, and GC safety', () => {
  const dir = makeTempDir('wb-v05-store-');
  const store = new HarvesterStore(dir);
  const blobs = new BlobStore(dir);
  try {
    // 1. BlobStore writes .br files, hashes uncompressed bytes, and reads both .br and legacy raw blobs
    const bigText = 'export const VAL = 42;\n'.repeat(1200);
    const brRef = blobs.put(bigText);
    const brHash = brRef.slice(7);
    const brPath = path.join(dir, 'blobs', 'sha256', brHash.slice(0, 2), `${brHash}.br`);
    assert.ok(fs.existsSync(brPath), 'BlobStore must store .br compressed blobs');
    assert.ok(fs.statSync(brPath).size < Buffer.byteLength(bigText, 'utf8') / 5, 'Brotli blob must compress repetitive code significantly');
    assert.equal(blobs.get(brRef), bigText);
    assert.equal(blobs.has(brRef), true);

    const legacyText = 'legacy uncompressed blob payload\n'.repeat(100);
    const legacyHash = sha256Text(legacyText);
    const legacyBlobPath = path.join(dir, 'blobs', 'sha256', legacyHash.slice(0, 2), legacyHash);
    fs.mkdirSync(path.dirname(legacyBlobPath), { recursive: true });
    fs.writeFileSync(legacyBlobPath, legacyText, 'utf8');
    assert.equal(blobs.get(`sha256:${legacyHash}`), legacyText);
    assert.equal(blobs.has(`sha256:${legacyHash}`), true);

    // 2. saveTrajectory deduplicates candidate_tools, writes .br, creates ZERO stream.atif-e.jsonl files
    const sharedTools = [
      {
        name: 'read_file',
        description: 'Read a file from disk',
        parameters_schema: { type: 'object', properties: { Path: { type: 'string' } } },
        origin: 'registry_static' as const,
      },
    ];
    const baseTraj: HarvesterTrajectoryV2 = {
      schema_version: 'atif-v2.0+harvester-2.1',
      trajectory_id: 'tr_br_1',
      session_id: 's_br_1',
      started_at: '2026-12-26T00:00:00Z',
      updated_at: '2026-12-26T00:01:00Z',
      privacy: 'exportable',
      lineage: { relation: 'root' },
      provenance: {
        source_harness: 'antigravity',
        adapter_used: 'test',
        capture_paths: ['A'],
        path_b_mode: 'none',
        strip_cot: true,
      },
      environment: {
        workspace_id: 'ws_v05',
        workspace_root_virtual: '/workspace/repo',
        os: 'win32',
        arch: 'x64',
        shell: 'powershell',
        git_dirty_at_start: false,
        runtime_versions: {},
        lockfile_hashes: {},
      },
      workspace_rules: [],
      candidate_tools: sharedTools,
      git_snapshots: { acceptance_status: 'UNCOMMITTED', agent_diff_blob: brRef },
      observed_signals: {
        final_verifier_status: 'UNVERIFIED',
        had_tool_error: false,
        error_resolved_later: false,
        user_interrupted: false,
        dead_loop_spans: [],
        verification_events: [],
      },
      steps: [{ step_index: 0, timestamp: '2026-12-26T00:00:00Z', role: 'user', content: 'hi' }],
    };

    const p1 = store.saveTrajectory(baseTraj);
    store.saveTrajectory({ ...baseTraj, trajectory_id: 'tr_br_2', session_id: 's_br_2' });
    store.appendEvent('tr_br_1', baseTraj.started_at, { event: 'sync', adapter: 'test', steps: 1 });
    assert.ok(p1.endsWith('trajectory.atif.jsonl.br'));
    assert.equal(fs.existsSync(path.join(path.dirname(p1), 'stream.atif-e.jsonl')), false);
    assert.equal(store.getStorageStats().toolCatalogCount, 1, 'Identical candidate_tools must deduplicate to 1 catalog');

    const hydrated = store.getTrajectory('tr_br_1');
    assert.deepEqual(hydrated?.candidate_tools, sharedTools, 'getTrajectory must hydrate candidate_tools seamlessly');

    // Privacy toggle works cleanly on .jsonl.br files
    assert.equal(store.setTrajectoryPrivacy('tr_br_1', 'private'), true);
    assert.equal(store.getTrajectory('tr_br_1')?.privacy, 'private');
    assert.deepEqual(store.getTrajectory('tr_br_1')?.candidate_tools, sharedTools);

    // 3. GC must keep live .br blobs referenced inside .jsonl.br trajectories and delete orphan .br blobs
    const orphanRef = blobs.put('orphan data payload that should be garbage collected');
    assert.equal(store.garbageCollectBlobs(), 2, 'GC must delete orphan .br blob and unreferenced legacy blob');
    assert.equal(blobs.has(brRef), true, 'GC must NEVER delete live .br blob referenced by .jsonl.br trajectory');
    assert.equal(blobs.has(orphanRef), false);

    // 4. Simulate legacy v0.4 uncompressed trajectory + stream.atif-e.jsonl + raw uncompressed blob, then compactStorage()
    const legacyTrajDir = path.join(dir, 'trajectories', '2026-11', 'tr_legacy_v04');
    fs.mkdirSync(legacyTrajDir, { recursive: true });
    const legacyAtifPath = path.join(legacyTrajDir, 'trajectory.atif.jsonl');
    const legacyStreamPath = path.join(legacyTrajDir, 'stream.atif-e.jsonl');
    const rawBlob2Text = 'another legacy blob referenced by legacy trajectory\n'.repeat(80);
    const rawBlob2Hash = sha256Text(rawBlob2Text);
    const rawBlob2Path = path.join(dir, 'blobs', 'sha256', rawBlob2Hash.slice(0, 2), rawBlob2Hash);
    fs.mkdirSync(path.dirname(rawBlob2Path), { recursive: true });
    fs.writeFileSync(rawBlob2Path, rawBlob2Text, 'utf8');

    const legacyTraj = {
      ...baseTraj,
      trajectory_id: 'tr_legacy_v04',
      session_id: 's_legacy_v04',
      started_at: '2026-11-20T00:00:00Z',
      updated_at: '2026-11-20T00:01:00Z',
      git_snapshots: { acceptance_status: 'UNCOMMITTED' as const, agent_diff_blob: `sha256:${rawBlob2Hash}` },
    };
    fs.writeFileSync(legacyAtifPath, `${JSON.stringify(legacyTraj)}\n`, 'utf8');
    fs.writeFileSync(legacyStreamPath, '{"event":"sync"}\n', 'utf8');
    // Insert session row pointing to legacy uncompressed path directly
    const dbRef = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
    dbRef.prepare(`
      INSERT INTO sessions (
        trajectory_id, session_id, workspace_id, workspace_root_virtual,
        source_harness, source_model, adapter_used, started_at, updated_at,
        privacy, step_count, had_tool_error, error_resolved_later, user_interrupted,
        dead_loop_count, acceptance_status, final_verifier_status, relation,
        repo_license, repo_license_category, atif_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'tr_legacy_v04', 's_legacy_v04', 'ws_legacy', '/workspace/repo',
      'antigravity', null, 'test', '2026-11-20T00:00:00Z', '2026-11-20T00:01:00Z',
      'exportable', 1, 0, 0, 0, 0, 'UNCOMMITTED', 'UNVERIFIED', 'root', null, null, legacyAtifPath
    );

    assert.equal(store.needsStorageCompaction(), true);
    const compactRes = store.compactStorage();
    assert.equal(compactRes.convertedTrajectories, 1);
    assert.equal(compactRes.removedStreamFiles, 1);
    assert.equal(compactRes.convertedBlobs, 1);
    assert.equal(compactRes.walCheckpointed, true);
    assert.equal(fs.existsSync(legacyAtifPath), false);
    assert.equal(fs.existsSync(legacyStreamPath), false);
    assert.equal(fs.existsSync(rawBlob2Path), false);
    assert.equal(store.getTrajectory('tr_legacy_v04')?.candidate_tools.length, 1);
    assert.equal(blobs.get(`sha256:${rawBlob2Hash}`), rawBlob2Text);
    assert.equal(store.needsStorageCompaction(), false);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
