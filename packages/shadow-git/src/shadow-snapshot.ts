import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { workspaceId } from '../../core/src/index.ts';
import type { AcceptanceStatus, SnapshotRecord } from '../../core/src/index.ts';
import { computeOverlapRatio, diffFileMaps } from './diff.ts';
import type { TreeDiffResult } from './diff.ts';

const FORCED_IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  'dist',
  'target',
  '.wheelbarrow-data',
  '.harvester-data',
  '__pycache__',
  '.next',
  '.turbo',
]);

// Sensitive credential files excluded from all shadow snapshots by default
const FORCED_IGNORE_FILE_PATTERNS: RegExp[] = [
  /^\.env$/i,
  /^\.env\..+$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\..+)?$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.netrc$/i,
  /^credentials\.json$/i,
  /secret.*\.json$/i,
  /^\.wheelbarrow-private$/i,
  /^\.harvester-private$/i,
];

const MAX_SNAPSHOT_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB

function isSensitiveFile(relPath: string): boolean {
  const base = path.posix.basename(relPath);
  return FORCED_IGNORE_FILE_PATTERNS.some((re) => re.test(base));
}

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function loadGitignorePatterns(workspacePath: string): RegExp[] {
  const ignoreFile = path.join(workspacePath, '.gitignore');
  if (!fs.existsSync(ignoreFile)) return [];
  const patterns: RegExp[] = [];
  for (const raw of fs.readFileSync(ignoreFile, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const cleaned = line.replace(/^\//, '').replace(/\/$/, '');
    const regexStr = cleaned
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '__GLOBSTAR__')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '.')
      .replace(/__GLOBSTAR__/g, '.*');
    patterns.push(new RegExp(`(^|/)${regexStr}(/|$)`));
  }
  return patterns;
}

function walkWorkspaceFiles(workspacePath: string): string[] {
  const ignorePatterns = loadGitignorePatterns(workspacePath);
  const results: string[] = [];

  const visit = (dir: string, relBase: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (FORCED_IGNORE_DIRS.has(entry.name)) continue;
        if (ignorePatterns.some((re) => re.test(`${rel}/`))) continue;
        visit(path.join(dir, entry.name), rel);
      } else if (entry.isFile()) {
        if (isSensitiveFile(rel)) continue;
        if (ignorePatterns.some((re) => re.test(rel))) continue;
        const full = path.join(dir, entry.name);
        try {
          const stat = fs.statSync(full);
          if (stat.size > MAX_SNAPSHOT_FILE_BYTES) continue;
          results.push(rel);
        } catch {
          // ignore disappearing temp files
        }
      }
    }
  };

  visit(workspacePath, '');
  return results.sort();
}

function detectGitBinary(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

export interface CaptureResult {
  record: SnapshotRecord;
  backend: 'git' | 'native-cas';
}

export interface AcceptanceEvaluation {
  acceptanceStatus: AcceptanceStatus;
  agentDiff: TreeDiffResult;
  humanPostEditDiff?: TreeDiffResult;
  finalDiff?: TreeDiffResult;
  overlapRatio?: number;
}

/**
 * Dual-backend non-invasive Shadow Snapshot Engine.
 * - Uses isolated GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE when `git` is installed.
 * - Falls back automatically to pure-Node `native-cas` content-addressed trees when `git` is absent.
 * - NEVER writes to or mutates the workspace's own `.git/` directory.
 * - Force-ignores sensitive files (`.env`, `*.pem`, `*.key`, credentials, etc.).
 */
export class ShadowSnapshotEngine {
  private readonly dataDir: string;
  private readonly backendMode: 'auto' | 'git' | 'native-cas';
  private readonly gitAvailable: boolean;

  constructor(dataDir: string, backend: 'auto' | 'git' | 'native-cas' = 'auto') {
    this.dataDir = dataDir;
    this.backendMode = backend;
    this.gitAvailable = backend === 'native-cas' ? false : detectGitBinary();
  }

  public activeBackend(): 'git' | 'native-cas' {
    if (this.backendMode === 'native-cas') return 'native-cas';
    if (this.backendMode === 'git' && this.gitAvailable) return 'git';
    return this.gitAvailable ? 'git' : 'native-cas';
  }

  private casRoot(wsId: string): string {
    return path.join(this.dataDir, 'shadows', wsId, 'cas');
  }

  private shadowGitDir(wsId: string): string {
    return path.join(this.dataDir, 'shadows', `${wsId}.git`);
  }

  private ensureShadowGit(wsId: string): { gitDir: string; indexFile: string } {
    const gitDir = this.shadowGitDir(wsId);
    const indexFile = path.join(gitDir, 'harvester.index');
    if (!fs.existsSync(path.join(gitDir, 'HEAD'))) {
      fs.mkdirSync(gitDir, { recursive: true });
      execFileSync('git', ['init', '--bare', gitDir], { stdio: 'ignore' });
      const infoDir = path.join(gitDir, 'info');
      fs.mkdirSync(infoDir, { recursive: true });
      fs.writeFileSync(
        path.join(infoDir, 'exclude'),
        [...FORCED_IGNORE_DIRS].map((d) => `${d}/`).join('\n') + '\n',
        'utf8'
      );
    }
    return { gitDir, indexFile };
  }

  captureSnapshot(
    workspacePath: string,
    phase: SnapshotRecord['phase'],
    trajectoryId?: string
  ): CaptureResult {
    const resolved = path.resolve(workspacePath);
    const wsId = workspaceId(resolved);
    const files = walkWorkspaceFiles(resolved);
    const now = new Date().toISOString();
    const backend = this.activeBackend();

    let treeSha: string;
    if (backend === 'git') {
      const { gitDir, indexFile } = this.ensureShadowGit(wsId);
      // Reset isolated index before staging so deleted files never leave phantom entries
      if (fs.existsSync(indexFile)) {
        fs.rmSync(indexFile, { force: true });
      }
      const env = {
        ...process.env,
        GIT_DIR: gitDir,
        GIT_WORK_TREE: resolved,
        GIT_INDEX_FILE: indexFile,
      };
      if (files.length > 0) {
        // Use NUL-delimited stdin pathspec to avoid Windows 32KB ENAMETOOLONG
        const pathspec = Buffer.from(files.join('\0') + '\0', 'utf8');
        execFileSync('git', ['add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], {
          env,
          cwd: resolved,
          input: pathspec,
          stdio: ['pipe', 'ignore', 'ignore'],
        });
      }
      treeSha = execFileSync('git', ['write-tree'], {
        env,
        cwd: resolved,
        encoding: 'utf8',
      }).trim();
    } else {
      const root = this.casRoot(wsId);
      const objDir = path.join(root, 'objects');
      const treeDir = path.join(root, 'trees');
      fs.mkdirSync(objDir, { recursive: true });
      fs.mkdirSync(treeDir, { recursive: true });

      const manifest: Record<string, string> = {};
      for (const rel of files) {
        const full = path.join(resolved, ...rel.split('/'));
        try {
          const buf = fs.readFileSync(full);
          if (isBinaryBuffer(buf)) continue;
          const hash = crypto.createHash('sha256').update(buf).digest('hex');
          const objPath = path.join(objDir, hash.slice(0, 2), hash);
          if (!fs.existsSync(objPath)) {
            fs.mkdirSync(path.dirname(objPath), { recursive: true });
            fs.writeFileSync(objPath, buf);
          }
          manifest[rel] = hash;
        } catch {
          // skip unreadable file
        }
      }
      const manifestJson = JSON.stringify(manifest);
      treeSha = crypto.createHash('sha256').update(manifestJson).digest('hex');
      const treePath = path.join(treeDir, `${treeSha}.json`);
      if (!fs.existsSync(treePath)) {
        fs.writeFileSync(treePath, manifestJson, 'utf8');
      }
    }

    const record: SnapshotRecord = {
      id: `snap_${wsId}_${phase}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      workspace_id: wsId,
      trajectory_id: trajectoryId,
      phase,
      tree_sha: treeSha,
      backend,
      file_count:
        backend === 'native-cas'
          ? (() => {
              try {
                const manifest = JSON.parse(
                  fs.readFileSync(path.join(this.casRoot(wsId), 'trees', `${treeSha}.json`), 'utf8')
                ) as Record<string, string>;
                return Object.keys(manifest).length;
              } catch {
                return files.length;
              }
            })()
          : files.length,
      created_at: now,
    };

    return { record, backend };
  }

  loadTreeFiles(workspacePath: string, treeSha: string): Map<string, string> {
    const resolved = path.resolve(workspacePath);
    const wsId = workspaceId(resolved);
    const result = new Map<string, string>();

    const casTreePath = path.join(this.casRoot(wsId), 'trees', `${treeSha}.json`);
    if (fs.existsSync(casTreePath)) {
      const manifest = JSON.parse(fs.readFileSync(casTreePath, 'utf8')) as Record<string, string>;
      const objDir = path.join(this.casRoot(wsId), 'objects');
      for (const [rel, hash] of Object.entries(manifest)) {
        const objPath = path.join(objDir, hash.slice(0, 2), hash);
        if (fs.existsSync(objPath)) {
          const buf = fs.readFileSync(objPath);
          if (!isBinaryBuffer(buf)) {
            result.set(rel, buf.toString('utf8'));
          }
        }
      }
      return result;
    }

    const gitDir = this.shadowGitDir(wsId);
    if (this.gitAvailable && fs.existsSync(gitDir)) {
      const env = { ...process.env, GIT_DIR: gitDir };
      // Use -z so non-ASCII/Unicode (e.g. Chinese) and space-containing paths are never octal-quoted
      const listingBuf = execFileSync('git', ['ls-tree', '-r', '-z', '--name-only', treeSha], {
        env,
        maxBuffer: 16 * 1024 * 1024,
      });
      const paths = listingBuf
        .toString('utf8')
        .split('\0')
        .filter((p) => p.length > 0);
      const CHUNK_SIZE = 50;
      for (let start = 0; start < paths.length; start += CHUNK_SIZE) {
        const chunk = paths.slice(start, start + CHUNK_SIZE);
        const specs = chunk.map((rel) => `${treeSha}:${rel}`).join('\n') + '\n';
        const batchOut = execFileSync('git', ['cat-file', '--batch'], {
          env,
          input: Buffer.from(specs, 'utf8'),
          maxBuffer: 64 * 1024 * 1024,
        });
        let offset = 0;
        for (const rel of chunk) {
          const nlIdx = batchOut.indexOf(0x0a, offset);
          if (nlIdx === -1) break;
          const header = batchOut.subarray(offset, nlIdx).toString('utf8');
          offset = nlIdx + 1;
          if (header.endsWith(' missing')) continue;
          const parts = header.split(' ');
          const objType = parts[1];
          const size = Number(parts[2]);
          if (!Number.isFinite(size) || size < 0) break;
          const body = batchOut.subarray(offset, offset + size);
          offset += size + 1; // trailing LF delimiter after object bytes
          if (objType === 'blob' && size <= MAX_SNAPSHOT_FILE_BYTES && !isBinaryBuffer(body)) {
            result.set(rel, body.toString('utf8'));
          }
        }
      }
    }

    return result;
  }

  diffTrees(workspacePath: string, treeA: string, treeB: string): TreeDiffResult {
    const filesA = this.loadTreeFiles(workspacePath, treeA);
    const filesB = this.loadTreeFiles(workspacePath, treeB);
    return diffFileMaps(filesA, filesB);
  }

  evaluateAcceptance(
    workspacePath: string,
    t0Tree: string,
    tAgentEndTree: string,
    tHumanFinalTree?: string
  ): AcceptanceEvaluation {
    const t0 = this.loadTreeFiles(workspacePath, t0Tree);
    const tEnd = this.loadTreeFiles(workspacePath, tAgentEndTree);
    const agentDiff = diffFileMaps(t0, tEnd);

    if (!tHumanFinalTree) {
      return {
        acceptanceStatus: 'UNCOMMITTED',
        agentDiff,
      };
    }

    // Zero-edit sessions (pure Q&A / reads) must never be mislabeled as COMMITTED_AS_IS
    if (agentDiff.changedFiles.length === 0) {
      return {
        acceptanceStatus: 'UNCOMMITTED',
        agentDiff,
        overlapRatio: 0,
      };
    }

    const tFinal = this.loadTreeFiles(workspacePath, tHumanFinalTree);
    const humanPostEditDiff = diffFileMaps(tEnd, tFinal);
    const finalDiff = diffFileMaps(t0, tFinal);

    if (tHumanFinalTree === tAgentEndTree || humanPostEditDiff.changedFiles.length === 0) {
      return {
        acceptanceStatus: 'COMMITTED_AS_IS',
        agentDiff,
        humanPostEditDiff,
        finalDiff,
        overlapRatio: agentDiff.changedFiles.length > 0 ? 1 : 0,
      };
    }

    if (tHumanFinalTree === t0Tree) {
      return {
        acceptanceStatus: 'REVERTED',
        agentDiff,
        humanPostEditDiff,
        finalDiff,
        overlapRatio: 0,
      };
    }

    const overlapRatio = computeOverlapRatio(t0, tEnd, tFinal);
    if (overlapRatio >= 0.2) {
      return {
        acceptanceStatus: 'COMMITTED_WITH_EDITS',
        agentDiff,
        humanPostEditDiff,
        finalDiff,
        overlapRatio,
      };
    }

    return {
      acceptanceStatus: 'REVERTED',
      agentDiff,
      humanPostEditDiff,
      finalDiff,
      overlapRatio,
    };
  }

  readRealGitHeadLog(workspacePath: string): {
    oldSha: string;
    newSha: string;
    message: string;
    lineCount: number;
  } | null {
    const logPath = path.join(workspacePath, '.git', 'logs', 'HEAD');
    if (!fs.existsSync(logPath)) return null;
    try {
      const lines = fs
        .readFileSync(logPath, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) return null;
      const last = lines[lines.length - 1];
      const [meta, ...msgParts] = last.split('\t');
      const cols = meta.split(' ');
      return {
        oldSha: cols[0] ?? '',
        newSha: cols[1] ?? '',
        message: msgParts.join('\t').trim(),
        lineCount: lines.length,
      };
    } catch {
      return null;
    }
  }

  watchWorkspace(
    workspacePath: string,
    onChange: (event: { filename: string | null; isGitCommit: boolean }) => void,
    debounceMs = 300
  ): { close: () => void } {
    const resolved = path.resolve(workspacePath);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastGitLogCount = this.readRealGitHeadLog(resolved)?.lineCount ?? 0;

    try {
      const watcher = fs.watch(resolved, { recursive: true }, (_eventType, filename) => {
        const rel = typeof filename === 'string' ? filename.replace(/\\/g, '/') : null;
        if (rel) {
          const firstSeg = rel.split('/')[0];
          if (firstSeg === '.git') {
            if (rel === '.git/logs/HEAD') {
              const latest = this.readRealGitHeadLog(resolved);
              if (latest && latest.lineCount > lastGitLogCount) {
                lastGitLogCount = latest.lineCount;
                onChange({ filename: rel, isGitCommit: true });
              }
            }
            return;
          }
          if (FORCED_IGNORE_DIRS.has(firstSeg)) return;
          if (isSensitiveFile(rel)) return;
        }
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          onChange({ filename: rel, isGitCommit: false });
        }, debounceMs);
      });

      return {
        close: () => {
          if (timer) clearTimeout(timer);
          watcher.close();
        },
      };
    } catch {
      // Fallback polling for platforms where recursive fs.watch is unavailable (e.g. older Linux)
      let prevFingerprint = '';
      const poll = setInterval(() => {
        const latest = this.readRealGitHeadLog(resolved);
        if (latest && latest.lineCount > lastGitLogCount) {
          lastGitLogCount = latest.lineCount;
          onChange({ filename: '.git/logs/HEAD', isGitCommit: true });
        }
        const files = walkWorkspaceFiles(resolved);
        const fp = files
          .map((f) => {
            try {
              const st = fs.statSync(path.join(resolved, ...f.split('/')));
              return `${f}:${st.size}:${Math.floor(st.mtimeMs)}`;
            } catch {
              return f;
            }
          })
          .join('|');
        if (prevFingerprint && fp !== prevFingerprint) {
          onChange({ filename: null, isGitCommit: false });
        }
        prevFingerprint = fp;
      }, Math.max(1000, debounceMs * 3));

      return {
        close: () => {
          if (timer) clearTimeout(timer);
          clearInterval(poll);
        },
      };
    }
  }
}
