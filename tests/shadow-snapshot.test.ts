import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ShadowSnapshotEngine, probeEnvironment } from '../packages/shadow-git/src/index.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('ShadowSnapshotEngine tracks T0->T_agent_end->T_human_final, computes finalDiff, ignores secrets, and never mutates .git/', () => {
  const dataDir = makeTempDir('th-shadow-data-');
  const wsDir = makeTempDir('th-shadow-ws-');
  try {
    fs.mkdirSync(path.join(wsDir, '.git', 'logs'), { recursive: true });
    fs.mkdirSync(path.join(wsDir, '.git', 'refs', 'heads'), { recursive: true });
    const headContent = 'ref: refs/heads/main\n';
    const refContent = '1111111111111111111111111111111111111111\n';
    const logContent =
      '0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 dev <d@e.f> 1700000000 +0000\tcommit (initial): init\n';
    fs.writeFileSync(path.join(wsDir, '.git', 'HEAD'), headContent, 'utf8');
    fs.writeFileSync(path.join(wsDir, '.git', 'refs', 'heads', 'main'), refContent, 'utf8');
    fs.writeFileSync(path.join(wsDir, '.git', 'logs', 'HEAD'), logContent, 'utf8');
    fs.writeFileSync(path.join(wsDir, 'AGENTS.md'), '# Repo Rules\nUse npm test.\n', 'utf8');
    // Seed secret & binary files that MUST be ignored
    fs.writeFileSync(path.join(wsDir, '.env'), 'SECRET=should_never_be_captured\n', 'utf8');
    fs.writeFileSync(path.join(wsDir, 'private.pem'), '-----BEGIN PRIVATE KEY-----\n', 'utf8');
    fs.writeFileSync(path.join(wsDir, 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, 'src', 'auth.ts'),
      'export const TOKEN_EXPIRY_SEC = 60;\nexport const ISSUER = "app";\n',
      'utf8'
    );

    const engine = new ShadowSnapshotEngine(dataDir, 'auto');
    const envRes = probeEnvironment(wsDir);
    assert.equal(envRes.environment.git_branch, 'main');
    assert.equal(envRes.environment.git_head_sha, '1111111111111111111111111111111111111111');
    assert.equal(envRes.workspace_rules.length, 1);

    const t0 = engine.captureSnapshot(wsDir, 'T0', 'tr_1');
    const t0Files = engine.loadTreeFiles(wsDir, t0.record.tree_sha);
    assert.equal(t0Files.has('.env'), false);
    assert.equal(t0Files.has('private.pem'), false);
    assert.equal(t0Files.has('image.png'), false);
    assert.equal(t0Files.has('src/auth.ts'), true);

    // Agent modifies auth.ts
    fs.writeFileSync(
      path.join(wsDir, 'src', 'auth.ts'),
      'export const TOKEN_EXPIRY_SEC = 3600;\nexport const REFRESH_ENABLED = true;\nexport const ISSUER = "app";\n',
      'utf8'
    );
    const tEnd = engine.captureSnapshot(wsDir, 'T_agent_end', 'tr_1');

    // Case 1: Committed as-is
    const asIs = engine.evaluateAcceptance(wsDir, t0.record.tree_sha, tEnd.record.tree_sha, tEnd.record.tree_sha);
    assert.equal(asIs.acceptanceStatus, 'COMMITTED_AS_IS');

    // Case 2: Reverted to T0
    const reverted = engine.evaluateAcceptance(wsDir, t0.record.tree_sha, tEnd.record.tree_sha, t0.record.tree_sha);
    assert.equal(reverted.acceptanceStatus, 'REVERTED');

    // Case 3: Human edits one line on top of agent's work
    fs.writeFileSync(
      path.join(wsDir, 'src', 'auth.ts'),
      'export const TOKEN_EXPIRY_SEC = 3600;\nexport const REFRESH_ENABLED = true;\nexport const ISSUER = "my-service";\n',
      'utf8'
    );
    const tFinal = engine.captureSnapshot(wsDir, 'T_human_final', 'tr_1');
    const withEdits = engine.evaluateAcceptance(wsDir, t0.record.tree_sha, tEnd.record.tree_sha, tFinal.record.tree_sha);
    assert.equal(withEdits.acceptanceStatus, 'COMMITTED_WITH_EDITS');
    assert.ok((withEdits.overlapRatio ?? 0) >= 0.5);
    assert.ok(withEdits.humanPostEditDiff?.unifiedDiff.includes('my-service'));
    // Full finalDiff (T0 -> T_human_final) includes BOTH agent's surviving 3600 AND human's my-service!
    assert.ok(withEdits.finalDiff?.unifiedDiff.includes('3600'));
    assert.ok(withEdits.finalDiff?.unifiedDiff.includes('my-service'));

    // Assert real `.git/` is 100% untouched byte-for-byte
    assert.equal(fs.readFileSync(path.join(wsDir, '.git', 'HEAD'), 'utf8'), headContent);
    assert.equal(fs.readFileSync(path.join(wsDir, '.git', 'refs', 'heads', 'main'), 'utf8'), refContent);
    assert.equal(fs.readFileSync(path.join(wsDir, '.git', 'logs', 'HEAD'), 'utf8'), logContent);
    assert.equal(engine.readRealGitHeadLog(wsDir)?.message, 'commit (initial): init');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('Regression: .gitignore ** globstar works, Chinese filenames survive snapshots, and zero-edit sessions stay UNCOMMITTED', () => {
  const dataDir = makeTempDir('th-shadow-reg-data-');
  const wsDir = makeTempDir('th-shadow-reg-ws-');
  try {
    fs.writeFileSync(path.join(wsDir, '.gitignore'), 'generated/**/cache.txt\n', 'utf8');
    fs.mkdirSync(path.join(wsDir, 'generated', 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'generated', 'a', 'b', 'cache.txt'), 'ignore me\n', 'utf8');
    fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'src', '中文测试.ts'), 'export const 值 = 1;\n', 'utf8');

    const engine = new ShadowSnapshotEngine(dataDir, 'auto');
    const t0 = engine.captureSnapshot(wsDir, 'T0', 'tr_cn');
    const files = engine.loadTreeFiles(wsDir, t0.record.tree_sha);
    assert.equal(files.has('generated/a/b/cache.txt'), false, '** globstar must ignore nested path');
    assert.equal(files.get('src/中文测试.ts'), 'export const 值 = 1;\n');

    // Zero edits between T0 and T_agent_end must NOT be labeled COMMITTED_AS_IS
    const tEnd = engine.captureSnapshot(wsDir, 'T_agent_end', 'tr_cn');
    const tFinal = engine.captureSnapshot(wsDir, 'T_human_final', 'tr_cn');
    const evalZero = engine.evaluateAcceptance(wsDir, t0.record.tree_sha, tEnd.record.tree_sha, tFinal.record.tree_sha);
    assert.equal(evalZero.acceptanceStatus, 'UNCOMMITTED');
    assert.equal(evalZero.overlapRatio, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});
