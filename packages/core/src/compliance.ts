import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ComplianceFlag, RepoLicenseCategory } from './types.ts';

export interface RepoLicenseResult {
  license: string;
  category: RepoLicenseCategory;
  source?: string;
}

const PERMISSIVE_SPDX = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Unlicense',
  '0BSD',
  'CC0-1.0',
  'Zlib',
  'BSL-1.0',
]);

const WEAK_COPYLEFT_SPDX = new Set([
  'MPL-2.0',
  'LGPL-2.1',
  'LGPL-2.1-only',
  'LGPL-2.1-or-later',
  'LGPL-3.0',
  'LGPL-3.0-only',
  'LGPL-3.0-or-later',
  'EPL-2.0',
]);

const COPYLEFT_SPDX = new Set([
  'GPL-2.0',
  'GPL-2.0-only',
  'GPL-2.0-or-later',
  'GPL-3.0',
  'GPL-3.0-only',
  'GPL-3.0-or-later',
  'AGPL-3.0',
  'AGPL-3.0-only',
  'AGPL-3.0-or-later',
  'SSPL-1.0',
]);

export function classifySpdxLicense(spdxRaw: string): RepoLicenseResult {
  const cleaned = spdxRaw.trim();
  if (!cleaned || /^UNLICENSED$/i.test(cleaned) || /^PROPRIETARY/i.test(cleaned)) {
    return { license: 'PROPRIETARY_OR_UNKNOWN', category: 'proprietary_or_unknown' };
  }

  const unwrapOuterParens = (expr: string): string => {
    let s = expr.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
      let depth = 0;
      let wrapsAll = true;
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '(') depth += 1;
        else if (s[i] === ')') depth -= 1;
        if (depth === 0 && i < s.length - 1) {
          wrapsAll = false;
          break;
        }
      }
      if (!wrapsAll || depth !== 0) break;
      s = s.slice(1, -1).trim();
    }
    return s;
  };

  const splitTopLevel = (expr: string, op: 'OR' | 'AND'): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    const re = new RegExp(`^\\s+${op}\\s+`, 'i');
    for (let i = 0; i < expr.length; i++) {
      if (expr[i] === '(') depth += 1;
      else if (expr[i] === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && (expr[i] === ' ' || expr[i] === '\t')) {
        const m = re.exec(expr.slice(i));
        if (m) {
          parts.push(expr.slice(start, i).trim());
          i += m[0].length - 1;
          start = i + 1;
        }
      }
    }
    parts.push(expr.slice(start).trim());
    return parts.filter(Boolean);
  };

  const permissiveRank: Record<RepoLicenseCategory, number> = {
    permissive: 0,
    'weak-copyleft': 1,
    copyleft: 2,
    proprietary_or_unknown: 3,
  };

  const classifyExpr = (expr: string): RepoLicenseCategory => {
    const inner = unwrapOuterParens(expr);
    if (!inner || /^UNLICENSED$/i.test(inner) || /^PROPRIETARY/i.test(inner)) {
      return 'proprietary_or_unknown';
    }

    const orParts = splitTopLevel(inner, 'OR');
    if (orParts.length > 1) {
      let best: RepoLicenseCategory = 'proprietary_or_unknown';
      for (const p of orParts) {
        const cat = classifyExpr(p);
        if (permissiveRank[cat] < permissiveRank[best]) best = cat;
      }
      return best;
    }

    const andParts = splitTopLevel(inner, 'AND');
    if (andParts.length > 1) {
      let worst: RepoLicenseCategory = 'permissive';
      for (const p of andParts) {
        const cat = classifyExpr(p);
        if (permissiveRank[cat] > permissiveRank[worst]) worst = cat;
      }
      return worst;
    }

    // Handle "Apache-2.0 WITH LLVM-exception" -> classify base license
    const withIdx = inner.search(/\s+WITH\s+/i);
    const base = (withIdx !== -1 ? inner.slice(0, withIdx) : inner).trim();
    const upper = base.toUpperCase();
    for (const id of PERMISSIVE_SPDX) {
      if (upper === id.toUpperCase()) return 'permissive';
    }
    for (const id of WEAK_COPYLEFT_SPDX) {
      if (upper === id.toUpperCase()) return 'weak-copyleft';
    }
    for (const id of COPYLEFT_SPDX) {
      if (upper === id.toUpperCase()) return 'copyleft';
    }
    if (/\bAGPL\b/i.test(base)) return 'copyleft';
    if (/\bGPL\b/i.test(base) && !/\bLGPL\b/i.test(base)) return 'copyleft';
    if (/\b(LGPL|MPL|EPL)\b/i.test(base)) return 'weak-copyleft';
    return 'proprietary_or_unknown';
  };

  // Canonicalize exact single SPDX IDs for clean display
  const unwrapped = unwrapOuterParens(cleaned);
  const upper = unwrapped.toUpperCase();
  for (const id of PERMISSIVE_SPDX) {
    if (upper === id.toUpperCase()) return { license: id, category: 'permissive' };
  }
  for (const id of WEAK_COPYLEFT_SPDX) {
    if (upper === id.toUpperCase()) return { license: id, category: 'weak-copyleft' };
  }
  for (const id of COPYLEFT_SPDX) {
    if (upper === id.toUpperCase()) return { license: id, category: 'copyleft' };
  }

  return { license: unwrapped, category: classifyExpr(unwrapped) };
}

function detectLicenseFromText(text: string): RepoLicenseResult | null {
  const sample = text.slice(0, 8192);
  if (/GNU AFFERO GENERAL PUBLIC LICENSE[\s\S]{0,200}Version 3/i.test(sample)) {
    return { license: 'AGPL-3.0', category: 'copyleft' };
  }
  if (/GNU GENERAL PUBLIC LICENSE[\s\S]{0,200}Version 3/i.test(sample)) {
    return { license: 'GPL-3.0', category: 'copyleft' };
  }
  if (/GNU GENERAL PUBLIC LICENSE[\s\S]{0,200}Version 2/i.test(sample)) {
    return { license: 'GPL-2.0', category: 'copyleft' };
  }
  if (/GNU LESSER GENERAL PUBLIC LICENSE[\s\S]{0,200}Version 3/i.test(sample)) {
    return { license: 'LGPL-3.0', category: 'weak-copyleft' };
  }
  if (/GNU LESSER GENERAL PUBLIC LICENSE[\s\S]{0,200}Version 2\.1/i.test(sample)) {
    return { license: 'LGPL-2.1', category: 'weak-copyleft' };
  }
  if (/Mozilla Public License[\s\S]{0,80}2\.0/i.test(sample)) {
    return { license: 'MPL-2.0', category: 'weak-copyleft' };
  }
  if (/Apache License[\s\S]{0,80}Version 2\.0/i.test(sample)) {
    return { license: 'Apache-2.0', category: 'permissive' };
  }
  if (/Permission is hereby granted, free of charge, to any person obtaining a copy/i.test(sample)) {
    return { license: 'MIT', category: 'permissive' };
  }
  if (/Permission to use, copy, modify, and\/or distribute this software for any\s+purpose/i.test(sample)) {
    return { license: 'ISC', category: 'permissive' };
  }
  if (/Redistribution and use in source and binary forms/i.test(sample)) {
    if (/Neither the name of/i.test(sample)) {
      return { license: 'BSD-3-Clause', category: 'permissive' };
    }
    return { license: 'BSD-2-Clause', category: 'permissive' };
  }
  if (/This is free and unencumbered software released into the public domain/i.test(sample)) {
    return { license: 'Unlicense', category: 'permissive' };
  }
  if (/CC0 1\.0 Universal/i.test(sample)) {
    return { license: 'CC0-1.0', category: 'permissive' };
  }
  return null;
}

/**
 * Compliance Gate ②: detects repository license from LICENSE/COPYING files or package manifests.
 * Zero runtime dependencies; defaults to PROPRIETARY_OR_UNKNOWN when absent or unrecognized.
 */
export function detectRepoLicense(workspacePath: string): RepoLicenseResult {
  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return { license: 'PROPRIETARY_OR_UNKNOWN', category: 'proprietary_or_unknown' };
  }

  // 1. Check standard manifest SPDX fields first
  let fallbackManifestResult: RepoLicenseResult | null = null;
  const isExplicitProprietary = (raw: string) =>
    /^UNLICENSED$/i.test(raw.trim()) || /^PROPRIETARY/i.test(raw.trim());

  const pkgJsonPath = path.join(workspacePath, 'package.json');
  if (fs.existsSync(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { license?: unknown };
      if (typeof pkg.license === 'string' && pkg.license.trim()) {
        const rawLic = pkg.license.trim();
        const seeMatch = /^SEE LICENSE IN\s+(.+)$/i.exec(rawLic);
        if (seeMatch) {
          const refFile = seeMatch[1].trim().replace(/^["']|["']$/g, '');
          const rootResolved = path.resolve(workspacePath);
          const refResolved = path.resolve(rootResolved, refFile);
          const rel = path.relative(rootResolved, refResolved);
          if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(refResolved)) {
            try {
              const refText = fs.readFileSync(refResolved, 'utf8');
              const detected = detectLicenseFromText(refText);
              if (detected) {
                return { ...detected, source: `package.json -> ${refFile}` };
              }
            } catch {
              // fall through to standard LICENSE file scan
            }
          }
        } else {
          const res = classifySpdxLicense(rawLic);
          if (res.category !== 'proprietary_or_unknown' || isExplicitProprietary(rawLic)) {
            return { ...res, source: 'package.json' };
          }
          fallbackManifestResult = { ...res, source: 'package.json' };
        }
      }
    } catch {
      // fall through
    }
  }

  const cargoPath = path.join(workspacePath, 'Cargo.toml');
  if (fs.existsSync(cargoPath)) {
    try {
      const raw = fs.readFileSync(cargoPath, 'utf8');
      const m = /^\s*license\s*=\s*["']([^"']+)["']/m.exec(raw);
      if (m) {
        const res = classifySpdxLicense(m[1]);
        if (res.category !== 'proprietary_or_unknown' || isExplicitProprietary(m[1])) {
          return { ...res, source: 'Cargo.toml' };
        }
        fallbackManifestResult ??= { ...res, source: 'Cargo.toml' };
      }
    } catch {
      // fall through
    }
  }

  const pyprojectPath = path.join(workspacePath, 'pyproject.toml');
  if (fs.existsSync(pyprojectPath)) {
    try {
      const raw = fs.readFileSync(pyprojectPath, 'utf8');
      const m = /^\s*license\s*=\s*(?:["']([^"']+)["']|\{[^}]*text\s*=\s*["']([^"']+)["'][^}]*\})/m.exec(raw);
      const val = m?.[1] ?? m?.[2];
      if (val) {
        const res = classifySpdxLicense(val);
        if (res.category !== 'proprietary_or_unknown' || isExplicitProprietary(val)) {
          return { ...res, source: 'pyproject.toml' };
        }
        fallbackManifestResult ??= { ...res, source: 'pyproject.toml' };
      }
    } catch {
      // fall through
    }
  }

  // 2. Check LICENSE / COPYING prose files
  for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'COPYING', 'COPYING.txt']) {
    const full = path.join(workspacePath, name);
    if (fs.existsSync(full)) {
      try {
        const text = fs.readFileSync(full, 'utf8');
        const detected = detectLicenseFromText(text);
        if (detected) return { ...detected, source: name };
      } catch {
        // ignore unreadable license file
      }
    }
  }

  return fallbackManifestResult ?? { license: 'PROPRIETARY_OR_UNKNOWN', category: 'proprietary_or_unknown' };
}

/**
 * GB 11643-1999 weighted modulo-11 checksum validation for 18-digit CN Resident IDs.
 */
export function isValidCnResidentId(raw: string): boolean {
  const id = raw.toUpperCase();
  if (!/^\d{17}[\dX]$/.test(id)) return false;
  const year = Number(id.slice(6, 10));
  const month = Number(id.slice(10, 12));
  const day = Number(id.slice(12, 14));
  if (year < 1900 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return false;
  }
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checkChars = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    sum += Number(id[i]) * weights[i];
  }
  return checkChars[sum % 11] === id[17];
}

/**
 * Luhn mod-10 checksum validation for payment card numbers (13–19 digits).
 */
export function isValidLuhnCard(raw: string): boolean {
  const digits = raw.replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(digits)) return false;
  if (/^(.)\1+$/.test(digits)) return false;
  if (!/^[3456]/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function getRedactWordsPath(dataDir: string): string {
  return path.join(dataDir, 'redact-words.txt');
}

export function loadCustomRedactWords(dataDir: string): string[] {
  const filePath = getRedactWordsPath(dataDir);
  if (!fs.existsSync(filePath)) return [];
  try {
    const words: string[] = [];
    const seen = new Set<string>();
    for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      if (!seen.has(line)) {
        seen.add(line);
        words.push(line);
      }
    }
    return words;
  } catch {
    return [];
  }
}

export function addCustomRedactWord(
  dataDir: string,
  word: string
): { path: string; words: string[]; added: boolean } {
  const trimmed = word.trim();
  if (!trimmed) {
    throw new Error('Custom redact word cannot be empty.');
  }
  const filePath = getRedactWordsPath(dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const existing = loadCustomRedactWords(dataDir);
  if (existing.includes(trimmed)) {
    return { path: filePath, words: existing, added: false };
  }
  const header = fs.existsSync(filePath)
    ? ''
    : '# One sensitive word, company name, or client codename per line\n';
  const existingRaw = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const sep = existingRaw && !existingRaw.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(filePath, `${header}${existingRaw}${sep}${trimmed}\n`, 'utf8');
  return { path: filePath, words: [...existing, trimmed], added: true };
}

export function removeCustomRedactWord(
  dataDir: string,
  word: string
): { path: string; words: string[]; removed: boolean } {
  const trimmed = word.trim();
  if (!trimmed) {
    throw new Error('Custom redact word cannot be empty.');
  }
  const filePath = getRedactWordsPath(dataDir);
  if (!fs.existsSync(filePath)) {
    return { path: filePath, words: [], removed: false };
  }
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const kept: string[] = [];
  let removed = false;
  for (const raw of lines) {
    const lineTrim = raw.trim();
    if (!lineTrim) continue;
    if (!lineTrim.startsWith('#') && lineTrim === trimmed) {
      removed = true;
      continue;
    }
    kept.push(raw);
  }
  if (removed) {
    fs.writeFileSync(filePath, kept.length > 0 ? `${kept.join('\n')}\n` : '', 'utf8');
  }
  return { path: filePath, words: loadCustomRedactWords(dataDir), removed };
}

export function isIgnoredSafeEmail(email: string): boolean {
  const lower = email.toLowerCase();
  return (
    lower.endsWith('@example.com') ||
    lower.endsWith('@example.org') ||
    lower.endsWith('@example.net') ||
    lower.endsWith('@localhost') ||
    lower.endsWith('@users.noreply.github.com') ||
    lower.endsWith('@noreply.github.com')
  );
}

export function isPrivateIpv4(ip: string): boolean {
  if (ip === '127.0.0.1' || ip.startsWith('127.')) return false;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  if (parts[0] === 10) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskSample(raw: string): string {
  if (raw.length <= 6) return '***';
  return `${raw.slice(0, 3)}***${raw.slice(-2)}`;
}

/**
 * Compliance Gate ④: scans serialized export text for unresolved high-risk secrets,
 * validated CN IDs, validated payment cards, or unredacted custom sensitive words.
 */
export function scanComplianceFlags(text: string, customWords: string[] = []): ComplianceFlag[] {
  if (!text) return [];
  const counts = new Map<string, { count: number; sample: string }>();
  const add = (kind: string, match: string) => {
    const cur = counts.get(kind);
    if (cur) {
      cur.count += 1;
    } else {
      counts.set(kind, { count: 1, sample: maskSample(match) });
    }
  };

  for (const m of text.matchAll(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g)) {
    add('PRIVATE_KEY', m[0]);
  }
  for (const m of text.matchAll(/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g)) {
    add('API_KEY', m[0]);
  }
  for (const m of text.matchAll(/\b(?:rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g)) {
    add('STRIPE_KEY', m[0]);
  }
  for (const m of text.matchAll(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g)) {
    add('GITHUB_TOKEN', m[0]);
  }
  for (const m of text.matchAll(/\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g)) {
    add('SLACK_TOKEN', m[0]);
  }
  for (const m of text.matchAll(/\bhf_[A-Za-z0-9]{20,}\b/g)) {
    add('HF_TOKEN', m[0]);
  }
  for (const m of text.matchAll(/\bAKIA[0-9A-Z]{16}\b/g)) {
    add('AWS_KEY', m[0]);
  }
  for (const m of text.matchAll(/\bAIza[0-9A-Za-z_-]{35}\b/g)) {
    add('GOOGLE_KEY', m[0]);
  }
  for (const m of text.matchAll(/(?<=Bearer\s+)(?!<REDACTED_)[A-Za-z0-9._~+/=-]{20,}/gi)) {
    add('BEARER_TOKEN', m[0]);
  }
  for (const m of text.matchAll(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g)) {
    add('JWT', m[0]);
  }
  for (const m of text.matchAll(/(?<![A-Za-z0-9_])(\d{17}[\dXx])(?![A-Za-z0-9_])/g)) {
    if (isValidCnResidentId(m[1])) add('CN_ID', m[1]);
  }
  for (const m of text.matchAll(/(?<![A-Za-z0-9_])(\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,7})(?![A-Za-z0-9_])/g)) {
    if (isValidLuhnCard(m[1])) add('PAYMENT_CARD', m[1]);
  }
  for (const word of customWords) {
    if (!word) continue;
    const re = new RegExp(escapeRegExp(word), 'gi');
    for (const m of text.matchAll(re)) {
      add('CUSTOM_WORD', m[0]);
    }
  }

  return [...counts.entries()].map(([kind, v]) => ({ kind, count: v.count, sample: v.sample }));
}

/**
 * Non-blocking detection of optional OSI-permissive external compliance scanners on PATH.
 * - gitleaks (MIT)
 * - scancode (Apache-2.0, ScanCode Toolkit)
 * - licensee (MIT)
 */
export function detectOptionalComplianceScanners(): string[] {
  const candidates = ['gitleaks', 'scancode', 'licensee'];
  const found: string[] = [];
  const finder = process.platform === 'win32' ? 'where' : 'which';
  for (const bin of candidates) {
    try {
      execFileSync(finder, [bin], { stdio: 'ignore', timeout: 1000 });
      found.push(bin);
    } catch {
      // optional binary not installed
    }
  }
  return found;
}
