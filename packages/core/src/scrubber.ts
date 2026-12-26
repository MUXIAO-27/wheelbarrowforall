import os from 'node:os';
import {
  isIgnoredSafeEmail,
  isPrivateIpv4,
  isValidCnResidentId,
  isValidLuhnCard,
} from './compliance.ts';
import { normalizeWorkspacePath } from './paths.ts';

function shannonEntropy(str: string): number {
  const counts = new Map<string, number>();
  for (const ch of str) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const SECRET_REGEX_RULES: Array<{ kind: string; regex: RegExp }> = [
  {
    kind: 'PRIVATE_KEY',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    kind: 'API_KEY',
    regex: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    kind: 'STRIPE_KEY',
    regex: /\b(?:rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  },
  {
    kind: 'GITHUB_TOKEN',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  },
  {
    kind: 'SLACK_TOKEN',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
  },
  {
    kind: 'HF_TOKEN',
    regex: /\bhf_[A-Za-z0-9]{20,}\b/g,
  },
  {
    kind: 'AWS_KEY',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    kind: 'GOOGLE_KEY',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    kind: 'JWT',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    kind: 'URL_BASIC_AUTH',
    regex: /(?<=:\/\/[^:\s/@]+:)([^@\s/]+)(?=@)/g,
  },
  {
    kind: 'BEARER_TOKEN',
    regex: /(?<=Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/gi,
  },
  {
    kind: 'ENV_SECRET',
    regex: /(?<=(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|PASSWD|CLIENT_SECRET|PRIVATE_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|DEEPSEEK_API_KEY)\s*[=:]\s*['"]?)([^\s'"\r\n]{8,})/gi,
  },
];

// High-entropy token candidate (mixed case/digits/symbols, length >= 28)
const HIGH_ENTROPY_TOKEN = /\b[A-Za-z0-9+/=_-]{28,}\b/g;

function isLikelyFalsePositive(token: string): boolean {
  if (/^[a-f0-9]{28,}$/i.test(token)) return true;
  if (token.startsWith('REDACTED_')) return true;
  if (/^[a-z0-9-]+$/i.test(token) && token.includes('-') && !/[A-Z]/.test(token)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) return true;
  if (/^[a-z_]+$/i.test(token)) return true;
  return false;
}

export interface SecretScrubberOptions {
  customWords?: string[];
  redactSecrets?: boolean;
  redactPii?: boolean;
  redactHighRiskPii?: boolean;
}

const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const CN_ID_REGEX = /(?<![A-Za-z0-9_])(\d{17}[\dXx])(?![A-Za-z0-9_])/g;
const CARD_CANDIDATE_REGEX = /(?<![A-Za-z0-9_])(\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,7})(?![A-Za-z0-9_])/g;
const CN_MOBILE_REGEX = /(?<![A-Za-z0-9_])(?:\+?86[-\s]?)?(1[3-9]\d{9})(?![A-Za-z0-9_])/g;
const US_PHONE_REGEX = /(?<![A-Za-z0-9_])(?:\+1[-\s]?)?(?:\(\d{3}\)|\d{3})[-\s]\d{3}[-\s]\d{4}(?![A-Za-z0-9_])/g;
const IPV4_REGEX = /(?<![A-Za-z0-9_.])(\d{1,3}(?:\.\d{1,3}){3})(?![A-Za-z0-9_.])/g;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class SecretScrubber {
  private readonly mapping: Map<string, string>;
  private readonly counters: Map<string, number>;
  private readonly customWords: string[];
  private readonly redactSecrets: boolean;
  private readonly redactPii: boolean;
  private readonly redactHighRiskPii: boolean;
  public redactionCount: number;
  public piiRedactionCount: number;
  public customWordRedactionCount: number;

  constructor(options: SecretScrubberOptions = {}) {
    this.mapping = new Map();
    this.counters = new Map();
    this.customWords = (options.customWords ?? []).filter((w) => w.trim().length > 0);
    this.redactSecrets = options.redactSecrets ?? true;
    this.redactPii = options.redactPii ?? true;
    this.redactHighRiskPii = options.redactHighRiskPii ?? true;
    this.redactionCount = 0;
    this.piiRedactionCount = 0;
    this.customWordRedactionCount = 0;
  }

  private placeholder(kind: string, secret: string, bucket: 'secret' | 'pii' | 'custom' = 'secret'): string {
    const existing = this.mapping.get(secret);
    if (existing) return existing;
    const next = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, next);
    const token = `<REDACTED_${kind}_${next}>`;
    this.mapping.set(secret, token);
    this.redactionCount += 1;
    if (bucket === 'pii') this.piiRedactionCount += 1;
    if (bucket === 'custom') this.customWordRedactionCount += 1;
    return token;
  }

  scrubText(input: string): string {
    if (!input) return input;
    let out = input;

    // 1. User-defined sensitive words / company names / client codenames (redact-words.txt)
    for (const word of this.customWords) {
      const re = new RegExp(escapeRegex(word), 'gi');
      out = out.replace(re, (match) => {
        if (match.startsWith('<REDACTED_')) return match;
        return this.placeholder('CUSTOM', match, 'custom');
      });
    }

    // 2. Credential & API key regex rules
    if (this.redactSecrets) {
      for (const rule of SECRET_REGEX_RULES) {
        out = out.replace(rule.regex, (match) => {
          if (match.startsWith('<REDACTED_')) return match;
          return this.placeholder(rule.kind, match, 'secret');
        });
      }
    }

    // 3. Compliance Gate ④: PII redaction (email, validated CN ID, validated Luhn card, phone, private IPv4)
    if (this.redactPii) {
      out = out.replace(EMAIL_REGEX, (match) => {
        if (isIgnoredSafeEmail(match)) return match;
        return this.placeholder('EMAIL', match, 'pii');
      });
      if (this.redactHighRiskPii) {
        out = out.replace(CN_ID_REGEX, (match) => {
          if (!isValidCnResidentId(match)) return match;
          return this.placeholder('CN_ID', match, 'pii');
        });
        out = out.replace(CARD_CANDIDATE_REGEX, (match) => {
          if (!isValidLuhnCard(match)) return match;
          return this.placeholder('CARD', match, 'pii');
        });
      }
      out = out.replace(CN_MOBILE_REGEX, (match) => {
        return this.placeholder('PHONE', match, 'pii');
      });
      out = out.replace(US_PHONE_REGEX, (match) => {
        return this.placeholder('PHONE', match, 'pii');
      });
      out = out.replace(IPV4_REGEX, (match) => {
        if (!isPrivateIpv4(match)) return match;
        return this.placeholder('PRIVATE_IP', match, 'pii');
      });
    }

    // 4. High-entropy token heuristic
    if (this.redactSecrets) {
      out = out.replace(HIGH_ENTROPY_TOKEN, (match, offset: number, full: string) => {
        if (isLikelyFalsePositive(match)) return match;
        const prevChar = offset > 0 ? full[offset - 1] : '';
        if (prevChar === '/' || prevChar === '\\') return match;
        const hasDigit = /\d/.test(match);
        const hasUpper = /[A-Z]/.test(match);
        const hasLower = /[a-z]/.test(match);
        if (hasDigit && (hasUpper || hasLower) && shannonEntropy(match) > 4.3) {
          return this.placeholder('TOKEN', match, 'secret');
        }
        return match;
      });
    }

    return out;
  }

  scrubValue<T>(value: T): T {
    if (typeof value === 'string') {
      return this.scrubText(value) as T;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.scrubValue(item)) as T;
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = this.scrubValue(v);
      }
      return out as T;
    }
    return value;
  }
}

export class PathVirtualizer {
  private readonly workspaceReal: string | null;
  private readonly workspaceVirtual: string;
  private readonly homeReal: string;
  private readonly homeVirtual: string;

  constructor(
    workspaceRootReal?: string,
    workspaceVirtual = '/workspace/repo',
    homeDir = os.homedir(),
    homeVirtual = '/home/user'
  ) {
    this.workspaceReal =
      workspaceRootReal && !workspaceRootReal.startsWith('/workspace')
        ? normalizeWorkspacePath(workspaceRootReal)
        : null;
    this.workspaceVirtual = workspaceVirtual;
    this.homeReal = normalizeWorkspacePath(homeDir);
    this.homeVirtual = homeVirtual;
  }

  virtualizeText(input: string): string {
    if (!input) return input;
    let out = input;

    const replacePrefix = (realNorm: string, virtualPrefix: string) => {
      if (!realNorm || realNorm.length < 3) return;
      const isWin = /^[a-z]:\//.test(realNorm);
      const body = isWin
        ? realNorm
            .split('')
            .map((ch) => {
              if (ch === '/') return '[\\\\/]+';
              return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            })
            .join('')
        : realNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(
        `${body}(?=$|[\\\\/\\s"'\`<>|*?.,;:)[\\]}])`,
        isWin ? 'gi' : 'g'
      );

      out = out.replace(pattern, () => virtualPrefix);
    };

    if (this.workspaceReal) {
      replacePrefix(this.workspaceReal, this.workspaceVirtual);
    }
    replacePrefix(this.homeReal, this.homeVirtual);

    // Normalize path separators (including JSON-escaped `\\`) immediately following virtual roots
    out = out.replace(/\/workspace\/repo([\\/]+[^\s"'`<>|*?]+)/g, (_m, rest: string) => {
      return `/workspace/repo${rest.replace(/[\\/]+/g, '/')}`;
    });
    out = out.replace(/\/home\/user([\\/]+[^\s"'`<>|*?]+)/g, (_m, rest: string) => {
      return `/home/user${rest.replace(/[\\/]+/g, '/')}`;
    });

    return out;
  }

  virtualizeValue<T>(value: T): T {
    if (typeof value === 'string') {
      return this.virtualizeText(value) as T;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.virtualizeValue(item)) as T;
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = this.virtualizeValue(v);
      }
      return out as T;
    }
    return value;
  }
}
