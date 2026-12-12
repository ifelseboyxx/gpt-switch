import { MAX_ALIAS_LENGTH } from './constants.ts';

export const NODE_RANGE_LABEL = '^22.20.0 || >=24.0.0';

const ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,63}$/;
const AUTH_MODE_PATTERN = /^[A-Za-z0-9._:/-]{1,32}$/;
const PLAN_TYPE_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9._-]{1,96}$/;
const MAX_EMAIL_LENGTH = 254;

export function isSupportedNodeVersion(version: string): boolean {
  const parts = version.replace(/^v/, '').split('.');
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return false;
  if (major >= 24) return true;
  return major === 22 && minor >= 20;
}

export function nonEmptyStr(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidAlias(alias: string): boolean {
  return ALIAS_PATTERN.test(alias);
}

export class AliasValidationError extends Error {
  readonly reason: 'empty' | 'length' | 'characters';

  constructor(reason: AliasValidationError['reason'], message: string) {
    super(message);
    this.reason = reason;
  }
}

export function normalizeAlias(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AliasValidationError('empty', 'Account alias cannot be empty.');
  }
  if (trimmed.length > MAX_ALIAS_LENGTH) {
    throw new AliasValidationError('length', `Account alias exceeds maximum length of ${MAX_ALIAS_LENGTH} characters.`);
  }
  if (!isValidAlias(trimmed)) {
    throw new AliasValidationError(
      'characters',
      'Account alias must start with a letter or digit and contain only letters, digits, ".", "_", "@", "+", or "-".',
    );
  }
  return trimmed;
}

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[REDACTED_JWT]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[REDACTED_API_KEY]'],
  [/\brt_[A-Za-z0-9._-]{16,}/g, '[REDACTED_TOKEN]'],
  [
    /"(access_token|refresh_token|id_token|OPENAI_API_KEY|personal_access_token|client_secret|password|secret)"\s*:\s*"[^"]*"/gi,
    '"$1":"[REDACTED]"',
  ],
  [/FromBase64String\('[^']*'\)/gi, "FromBase64String('[REDACTED]')"],
  [/(-[wX]\s+)(?:"(?:\\.|[^"\\])*"|\S+)/g, '$1"[REDACTED]"'],
];

function isControlCharCode(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (isControlCharCode(value.charCodeAt(i))) return true;
  }
  return false;
}

export function stripTerminalControlChars(raw: string): string {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    if (code === 0x1b) {
      const next = raw.charCodeAt(i + 1);
      if (next === 0x5b) {
        let j = i + 2;
        while (j < raw.length) {
          const ch = raw.charCodeAt(j);
          j += 1;
          if (ch >= 0x40 && ch <= 0x7e) break;
        }
        i = j;
        continue;
      }
      if (next === 0x5d) {
        let j = i + 2;
        while (j < raw.length) {
          const ch = raw.charCodeAt(j);
          if (ch === 0x07) {
            j += 1;
            break;
          }
          if (ch === 0x1b && raw.charCodeAt(j + 1) === 0x5c) {
            j += 2;
            break;
          }
          j += 1;
        }
        i = j;
        continue;
      }
      i += 1;
      continue;
    }
    if (!isControlCharCode(code)) {
      out += raw[i] ?? '';
    }
    i += 1;
  }
  return out;
}

export function sanitizeDiagnosticText(raw: string, fallback: string, maxChars = 240): string {
  let cleaned = stripTerminalControlChars(raw).replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    cleaned = cleaned.replace(pattern, replacement);
  }
  if (cleaned.length === 0) return fallback;
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 3)}...` : cleaned;
}

export function normalizeAuthMode(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!AUTH_MODE_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function normalizePlanType(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!PLAN_TYPE_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function normalizeAccountId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!ACCOUNT_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_EMAIL_LENGTH ||
    !trimmed.includes('@') ||
    trimmed.startsWith('@') ||
    trimmed.endsWith('@') ||
    /\s/.test(trimmed) ||
    hasControlChars(trimmed)
  ) {
    return null;
  }
  return trimmed;
}
