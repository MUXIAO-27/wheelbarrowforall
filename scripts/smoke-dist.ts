import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { getPackageVersion, resolvePackageRoot } from '../packages/core/src/index.ts';

const ROOT = resolvePackageRoot(import.meta.url);
const EXPECTED_VERSION = getPackageVersion(import.meta.url);
const DIST_CLI = path.join(ROOT, 'dist', 'packages', 'mcp-cli', 'src', 'cli.js');
const DIST_MCP = path.join(ROOT, 'dist', 'packages', 'mcp-cli', 'src', 'mcp-server.js');

assert.ok(fs.existsSync(DIST_CLI), `Missing compiled CLI: ${DIST_CLI}`);
assert.ok(fs.existsSync(DIST_MCP), `Missing compiled MCP server: ${DIST_MCP}`);
assert.ok(fs.readFileSync(DIST_CLI, 'utf8').startsWith('#!/usr/bin/env node'), 'CLI missing shebang');
assert.ok(fs.readFileSync(DIST_MCP, 'utf8').startsWith('#!/usr/bin/env node'), 'MCP server missing shebang');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-dist-smoke-'));
const env = { ...process.env, WHEELBARROW_DATA_DIR: tmpDir, WHEELBARROW_DISABLE_AUTO_SYNC: '1' };

try {
  const initOut = JSON.parse(
    execFileSync(process.execPath, [DIST_CLI, 'init', '--json'], { env, encoding: 'utf8' })
  ) as { version: string; paused: boolean };
  assert.equal(initOut.version, EXPECTED_VERSION);
  assert.equal(initOut.paused, false);

  const statusOut = JSON.parse(
    execFileSync(process.execPath, [DIST_CLI, 'status', '--json'], { env, encoding: 'utf8' })
  ) as { sessionCount: number };
  assert.equal(statusOut.sessionCount, 0);

  // Verify compiled MCP server responds over stdio
  const child = spawn(process.execPath, [DIST_MCP], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: child.stdout });
  const reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP dist smoke timeout')), 5000);
    rl.once('line', (line) => {
      clearTimeout(timer);
      resolve(JSON.parse(line) as Record<string, unknown>);
    });
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }) + '\n'
    );
  });
  child.stdin.end();
  rl.close();
  await new Promise<void>((resolve) => child.once('exit', () => resolve()));

  const serverInfo = (reply.result as { serverInfo: { name: string; version: string } }).serverInfo;
  assert.equal(serverInfo.name, 'wheelbarrow');
  assert.equal(serverInfo.version, EXPECTED_VERSION);
  console.log(JSON.stringify({ ok: true, dist_cli: true, dist_mcp: true, version: serverInfo.version }));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
