import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function expandHome(inputPath: string): string {
  if (!inputPath) return inputPath;
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

const KNOWN_PKG_NAMES = new Set(['wheelbarrowforall', '@muxiao/wheelbarrow', 'wheelbarrow', 'trajectory-harvester']);

export function resolvePackageRoot(importMetaUrl: string): string {
  let dir = path.dirname(fileURLToPath(importMetaUrl));
  for (let i = 0; i < 8; i++) {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string };
        if (pkg.name && KNOWN_PKG_NAMES.has(pkg.name)) {
          return dir;
        }
      } catch {
        // continue walking
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.dirname(fileURLToPath(importMetaUrl));
}

let cachedVersion: string | null = null;
export function getPackageVersion(importMetaUrl: string): string {
  if (cachedVersion) return cachedVersion;
  const root = resolvePackageRoot(importMetaUrl);
  const pkgPath = path.join(root, 'package.json');
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    cachedVersion = typeof pkg.version === 'string' ? pkg.version : '1.0.0';
  } catch {
    cachedVersion = '1.0.0';
  }
  return cachedVersion;
}

export function getDefaultDataDir(): string {
  const override = process.env.WHEELBARROW_DATA_DIR ?? process.env.HARVESTER_DATA_DIR;
  if (override && override.trim().length > 0) {
    return path.resolve(expandHome(override.trim()));
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'wheelbarrow');
  }
  const xdg = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'wheelbarrow');
}

export function getLegacyDataDir(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'trajectory-harvester');
  }
  const xdg = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'trajectory-harvester');
}

function isAbsoluteAnyPlatform(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\\\');
}

export function normalizeWorkspacePath(inputPath: string): string {
  const expanded = expandHome(inputPath.trim());
  if (!expanded) return expanded;

  // Keep already-virtualized roots untouched
  if (expanded.startsWith('/workspace/') || expanded === '/workspace' || expanded.startsWith('/home/user')) {
    return expanded.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  }

  // Resolve relative paths (".", "./foo", "..", etc.) to absolute paths so workspaceId matches everywhere
  const absolute = isAbsoluteAnyPlatform(expanded) ? expanded : path.resolve(expanded);
  let normalized = absolute.replace(/\\/g, '/').replace(/\/+/g, '/');

  // Strip trailing slash except for drive root ("c:/") or posix root ("/")
  if (normalized.length > 1 && normalized.endsWith('/') && !/^[A-Za-z]:\/$/.test(normalized)) {
    normalized = normalized.slice(0, -1);
  }
  // Windows paths are case-insensitive: lowercase full path so C:\Users\Alice\Repo === c:/users/alice/repo
  if (/^[A-Za-z]:\//.test(normalized)) {
    normalized = normalized.toLowerCase();
  } else if (/^[A-Za-z]:$/.test(normalized)) {
    normalized = normalized.toLowerCase() + '/';
  }
  return normalized;
}

export function workspaceId(inputPath: string): string {
  const norm = normalizeWorkspacePath(inputPath);
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

export function encodeClaudeProjectDir(workspacePath: string): string {
  return path.resolve(expandHome(workspacePath)).replace(/[^a-zA-Z0-9]/g, '-');
}

export function parseDurationMs(input: string | undefined, fallbackMs = 24 * 60 * 60 * 1000): number {
  if (!input) return fallbackMs;
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/i.exec(input.trim());
  if (!match) return NaN;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit === 'ms') return value;
  if (unit === 's') return value * 1000;
  if (unit === 'm') return value * 60 * 1000;
  if (unit === 'h') return value * 60 * 60 * 1000;
  if (unit === 'd') return value * 24 * 60 * 60 * 1000;
  return NaN;
}
