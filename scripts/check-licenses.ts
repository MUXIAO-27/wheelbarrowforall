import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../packages/core/src/index.ts';

const ROOT = resolvePackageRoot(import.meta.url);

const ALLOWLIST = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
]);

// Non-OSI / Rider / Copyleft packages explicitly forbidden in source imports
const FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /from\s+['"](?:coding_agent_session_search|@dicklesworthstone\/cass|cass)['"]/i,
    reason: 'coding_agent_session_search (CASS) includes a non-OSI OpenAI/Anthropic Rider.',
  },
  {
    pattern: /github\.com\/Dicklesworthstone\/coding_agent_session_search/i,
    reason: 'Direct source reference/vendoring of CASS is blocked by license policy.',
  },
];

interface LicenseViolation {
  target: string;
  issue: string;
}

const violations: LicenseViolation[] = [];
const checkedPackages: Array<{ name: string; license: string }> = [];

function checkPackageJson(pkgPath: string, label: string): void {
  if (!fs.existsSync(pkgPath)) return;
  const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
    name?: string;
    license?: string;
  };
  const license = String(raw.license ?? 'UNLICENSED').trim();
  checkedPackages.push({ name: raw.name ?? label, license });
  if (!ALLOWLIST.has(license)) {
    violations.push({
      target: label,
      issue: `License "${license}" is not in OSI permissive allowlist (${[...ALLOWLIST].join(', ')})`,
    });
  }
}

function scanSourceDir(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === 'docs' || entry.name === 'tests') {
        continue;
      }
      scanSourceDir(full);
    } else if (/\.(ts|js|mjs|cjs)$/i.test(entry.name)) {
      // Skip self-check script so it does not match its own blocklist definitions
      if (path.resolve(full) === path.resolve(ROOT, 'scripts', 'check-licenses.ts')) continue;
      const content = fs.readFileSync(full, 'utf8');
      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.pattern.test(content)) {
          violations.push({
            target: path.relative(ROOT, full),
            issue: rule.reason,
          });
        }
      }
    }
  }
}

checkPackageJson(path.join(ROOT, 'package.json'), 'package.json');

const nodeModulesDir = path.join(ROOT, 'node_modules');
if (fs.existsSync(nodeModulesDir)) {
  for (const entry of fs.readdirSync(nodeModulesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (entry.name.startsWith('@')) {
      const scopeDir = path.join(nodeModulesDir, entry.name);
      for (const scoped of fs.readdirSync(scopeDir, { withFileTypes: true })) {
        if (scoped.isDirectory()) {
          checkPackageJson(
            path.join(scopeDir, scoped.name, 'package.json'),
            `node_modules/${entry.name}/${scoped.name}`
          );
        }
      }
    } else {
      checkPackageJson(
        path.join(nodeModulesDir, entry.name, 'package.json'),
        `node_modules/${entry.name}`
      );
    }
  }
}

scanSourceDir(path.join(ROOT, 'packages'));
scanSourceDir(path.join(ROOT, 'adapters'));
scanSourceDir(path.join(ROOT, 'scripts'));

const report = {
  ok: violations.length === 0,
  allowlist: [...ALLOWLIST],
  checkedPackages,
  violations,
};

console.log(JSON.stringify(report, null, 2));
if (violations.length > 0) {
  process.exit(1);
}
