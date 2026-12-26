import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BlobStore,
  detectRepoLicense,
  normalizeWorkspacePath,
  sha256Text,
  workspaceId,
} from '../../core/src/index.ts';
import type { HarvesterTrajectoryV2, WorkspaceRuleRef } from '../../core/src/index.ts';

const LOCKFILES = [
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'Cargo.lock',
  'uv.lock',
  'poetry.lock',
  'go.sum',
];

const RULE_FILES = ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md', '.cursorrules'];

function probeVersion(bin: string, args: string[]): string | undefined {
  try {
    const out = execFileSync(bin, args, {
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    });
    const first = out.trim().split(/\r?\n/)[0];
    return first ? first.slice(0, 80) : undefined;
  } catch {
    return undefined;
  }
}

export function readGitHeadInfo(workspacePath: string): {
  branch?: string;
  headSha?: string;
} {
  const gitHeadPath = path.join(workspacePath, '.git', 'HEAD');
  if (!fs.existsSync(gitHeadPath)) return {};
  try {
    const headRaw = fs.readFileSync(gitHeadPath, 'utf8').trim();
    if (headRaw.startsWith('ref:')) {
      const refRel = headRaw.slice(4).trim();
      const branch = refRel.replace(/^refs\/heads\//, '');
      const refPath = path.join(workspacePath, '.git', ...refRel.split('/'));
      let headSha: string | undefined;
      if (fs.existsSync(refPath)) {
        headSha = fs.readFileSync(refPath, 'utf8').trim();
      } else {
        const packedRefs = path.join(workspacePath, '.git', 'packed-refs');
        if (fs.existsSync(packedRefs)) {
          const lines = fs.readFileSync(packedRefs, 'utf8').split(/\r?\n/);
          for (const line of lines) {
            if (line.endsWith(` ${refRel}`)) {
              headSha = line.split(' ')[0];
              break;
            }
          }
        }
      }
      return { branch, headSha };
    }
    return { headSha: headRaw };
  } catch {
    return {};
  }
}

export function probeEnvironment(
  workspacePath: string,
  blobStore?: BlobStore,
  scrubText?: (text: string) => string
): {
  environment: HarvesterTrajectoryV2['environment'];
  workspace_rules: WorkspaceRuleRef[];
} {
  const resolved = path.resolve(workspacePath);
  const gitInfo = readGitHeadInfo(resolved);

  const runtimeVersions: Record<string, string> = {
    node: process.version,
  };
  for (const [name, bin, args] of [
    ['git', 'git', ['--version']],
    ['cargo', 'cargo', ['--version']],
    ['go', 'go', ['version']],
    ['uv', 'uv', ['--version']],
  ] as Array<[string, string, string[]]>) {
    const ver = probeVersion(bin, args);
    if (ver) runtimeVersions[name] = ver;
  }

  const lockfileHashes: Record<string, string> = {};
  for (const lf of LOCKFILES) {
    const full = path.join(resolved, lf);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const content = fs.readFileSync(full);
      lockfileHashes[lf] = sha256Text(content.toString('base64'));
    }
  }

  const rules: WorkspaceRuleRef[] = [];
  const collectRule = (relPath: string) => {
    const full = path.join(resolved, relPath);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return;
    const rawText = fs.readFileSync(full, 'utf8');
    const cleanText = scrubText ? scrubText(rawText) : rawText;
    const hash = sha256Text(rawText);
    const inlined = blobStore
      ? blobStore.inlineOrBlob(cleanText, 4096)
      : { preview: cleanText.slice(0, 4096) };
    rules.push({
      path: relPath.replace(/\\/g, '/'),
      sha256: hash,
      content_preview: inlined.preview,
      blob_ref: inlined.blobRef,
    });
  };

  for (const rf of RULE_FILES) {
    collectRule(rf);
  }
  const agentsRulesDir = path.join(resolved, '.agents', 'rules');
  if (fs.existsSync(agentsRulesDir) && fs.statSync(agentsRulesDir).isDirectory()) {
    for (const entry of fs.readdirSync(agentsRulesDir)) {
      if (entry.endsWith('.md')) {
        collectRule(path.join('.agents', 'rules', entry));
      }
    }
  }

  const shell =
    process.platform === 'win32'
      ? 'powershell'
      : path.basename(process.env.SHELL ?? '/bin/sh');
  const licenseInfo = detectRepoLicense(resolved);

  return {
    environment: {
      workspace_id: workspaceId(resolved),
      workspace_root_virtual: '/workspace/repo',
      workspace_root_real: normalizeWorkspacePath(resolved),
      os: `${os.platform()} ${os.release()}`,
      arch: os.arch(),
      shell,
      git_branch: gitInfo.branch,
      git_head_sha: gitInfo.headSha,
      git_dirty_at_start: false,
      runtime_versions: runtimeVersions,
      lockfile_hashes: lockfileHashes,
      repo_license: licenseInfo.license,
      repo_license_category: licenseInfo.category,
    },
    workspace_rules: rules,
  };
}
