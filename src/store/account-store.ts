import { MAX_INDEX_BYTES } from '../core/constants.ts';
import { atomicWritePrivateFileSync, readRegularFileSync } from '../core/fs-utils.ts';
import {
  hasControlChars,
  isRecord,
  nonEmptyStr,
  normalizeAccountId,
  normalizeAlias,
  normalizeAuthMode,
  normalizeEmail,
  normalizePlanType,
} from '../core/guards.ts';
import { resolveIndexPath } from '../core/paths.ts';
import { deriveProfileId } from '../core/token-codec.ts';
import type {
  AccountIndex,
  AccountQuotaSnapshot,
  AccountRecord,
  CodexAuthKind,
  DecodedCodexCredential,
  QuotaWindow,
} from '../types.ts';

const INDEX_SCHEMA_VERSION = 1;
const MAX_API_KEY_HINT_LENGTH = 32;
const VALID_AUTH_KINDS: ReadonlySet<string> = new Set(['chatgpt', 'apikey', 'opaque']);
const EXPLICIT_ID_PREFIXES: readonly string[] = ['chatgpt:', 'email:', 'acct:', 'apikey:', 'fp:'];
const SECRET_LEAK_GUARD_RE =
  /go-keyring-base64:|refresh_token|access_token|id_token|OPENAI_API_KEY|personal_access_token|\bsk-[A-Za-z0-9_-]{16,}|\brt_[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const APIKEY_ACCOUNT_ID_RE = /^apikey:[a-f0-9]{16,64}$/;
const FP_ACCOUNT_ID_RE = /^fp:[a-f0-9]{16,64}$/;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isStrictIsoTimestamp(value: string): boolean {
  return !hasControlChars(value) && ISO_TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value));
}

function isCodexAuthKind(value: string): value is CodexAuthKind {
  return VALID_AUTH_KINDS.has(value);
}

function parseOptionalEmail(rawValue: unknown, idx: number): string | null {
  if (rawValue === null || rawValue === undefined) return null;
  const email = normalizeEmail(nonEmptyStr(rawValue));
  if (email === null) {
    throw new Error(`Invalid account entry at index ${idx}: invalid email.`);
  }
  return email;
}

function parseOptionalAccountId(rawValue: unknown, idx: number): string | null {
  if (rawValue === null || rawValue === undefined) return null;
  const accountId = normalizeAccountId(nonEmptyStr(rawValue));
  if (accountId === null) {
    throw new Error(`Invalid account entry at index ${idx}: invalid accountId.`);
  }
  return accountId;
}

function parseOptionalApiKeyHint(rawValue: unknown, idx: number): string | null {
  if (rawValue === null || rawValue === undefined) return null;
  const hint = nonEmptyStr(rawValue);
  if (hint === undefined || hint.length > MAX_API_KEY_HINT_LENGTH || hasControlChars(hint)) {
    throw new Error(`Invalid account entry at index ${idx}: invalid apiKeyHint.`);
  }
  return hint;
}

function validateAccountIdConsistency(id: string, email: string | null, accountId: string | null, idx: number): void {
  if (id.startsWith('chatgpt:')) {
    const body = id.slice('chatgpt:'.length);
    const slashIdx = body.lastIndexOf('/');
    if (slashIdx <= 0 || slashIdx >= body.length - 1) {
      throw new Error(`Invalid account entry at index ${idx}: malformed chatgpt account id.`);
    }
    const idEmail = normalizeEmail(body.slice(0, slashIdx));
    const idAccountId = normalizeAccountId(body.slice(slashIdx + 1));
    if (idEmail === null || idAccountId === null || id !== `chatgpt:${idEmail}/${idAccountId}`) {
      throw new Error(`Invalid account entry at index ${idx}: malformed chatgpt account id.`);
    }
    if (email !== idEmail || accountId !== idAccountId) {
      throw new Error(`Invalid account entry at index ${idx}: email and accountId must match chatgpt account id.`);
    }
    return;
  }

  if (id.startsWith('email:')) {
    const idEmail = normalizeEmail(id.slice('email:'.length));
    if (idEmail === null || id !== `email:${idEmail}`) {
      throw new Error(`Invalid account entry at index ${idx}: malformed email account id.`);
    }
    if (email !== idEmail) {
      throw new Error(`Invalid account entry at index ${idx}: email field must match email-keyed account id.`);
    }
    return;
  }

  if (id.startsWith('acct:')) {
    const idAccountId = normalizeAccountId(id.slice('acct:'.length));
    if (idAccountId === null || id !== `acct:${idAccountId}`) {
      throw new Error(`Invalid account entry at index ${idx}: malformed acct account id.`);
    }
    if (accountId !== idAccountId) {
      throw new Error(`Invalid account entry at index ${idx}: accountId field must match acct account id.`);
    }
    return;
  }

  if (APIKEY_ACCOUNT_ID_RE.test(id) || FP_ACCOUNT_ID_RE.test(id)) {
    return;
  }

  throw new Error(`Invalid account entry at index ${idx}: unsupported account id format.`);
}

const MAX_QUOTA_WINDOWS = 4;

function parseQuotaWindow(raw: unknown): QuotaWindow | null {
  if (!isRecord(raw)) return null;
  const { minutes, remainingPercent, resetsAtMs } = raw;
  if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes <= 0) return null;
  if (typeof remainingPercent !== 'number' || !(remainingPercent >= 0 && remainingPercent <= 100)) return null;
  if (resetsAtMs !== null && (typeof resetsAtMs !== 'number' || !Number.isSafeInteger(resetsAtMs) || resetsAtMs <= 0))
    return null;
  return { minutes, remainingPercent, resetsAtMs };
}

// A quota snapshot is a cache, so a malformed one is dropped instead of rejecting the whole index.
function parseQuotaSnapshot(raw: unknown): AccountQuotaSnapshot | null {
  if (!isRecord(raw) || !Array.isArray(raw.windows) || raw.windows.length > MAX_QUOTA_WINDOWS) return null;
  const capturedAt = nonEmptyStr(raw.capturedAt);
  if (capturedAt === undefined || !isStrictIsoTimestamp(capturedAt)) return null;
  const windows = raw.windows.map(parseQuotaWindow);
  if (windows.length === 0 || windows.some((w) => w === null)) return null;
  return { capturedAt, windows: windows.filter((w): w is QuotaWindow => w !== null) };
}

function parseAccountRecord(raw: unknown, idx: number): AccountRecord {
  if (!isRecord(raw)) {
    throw new Error(`Invalid account entry at index ${idx}: expected object.`);
  }
  const id = nonEmptyStr(raw.id);
  const rawAlias = nonEmptyStr(raw.alias);
  const rawAuthKind = nonEmptyStr(raw.authKind);
  const tokenFingerprint = nonEmptyStr(raw.tokenFingerprint);
  const payloadFingerprint = nonEmptyStr(raw.payloadFingerprint);
  const savedAt = nonEmptyStr(raw.savedAt);
  const updatedAt = nonEmptyStr(raw.updatedAt);

  if (
    id === undefined ||
    hasControlChars(id) ||
    rawAlias === undefined ||
    rawAuthKind === undefined ||
    !isCodexAuthKind(rawAuthKind) ||
    tokenFingerprint === undefined ||
    payloadFingerprint === undefined ||
    savedAt === undefined ||
    hasControlChars(savedAt) ||
    updatedAt === undefined ||
    hasControlChars(updatedAt)
  ) {
    throw new Error(`Invalid account entry at index ${idx}: missing or invalid required fields.`);
  }
  if (!SHA256_HEX_RE.test(tokenFingerprint) || !SHA256_HEX_RE.test(payloadFingerprint)) {
    throw new Error(`Invalid account entry at index ${idx}: invalid SHA-256 fingerprint.`);
  }
  if (!isStrictIsoTimestamp(savedAt) || !isStrictIsoTimestamp(updatedAt)) {
    throw new Error(`Invalid account entry at index ${idx}: invalid ISO timestamp.`);
  }

  const alias = normalizeAlias(rawAlias);
  const email = parseOptionalEmail(raw.email, idx);
  const accountId = parseOptionalAccountId(raw.accountId, idx);
  validateAccountIdConsistency(id, email, accountId, idx);

  const authMode =
    raw.authMode === null || raw.authMode === undefined ? null : normalizeAuthMode(nonEmptyStr(raw.authMode));
  const planType =
    raw.planType === null || raw.planType === undefined ? null : normalizePlanType(nonEmptyStr(raw.planType));
  const apiKeyHint = parseOptionalApiKeyHint(raw.apiKeyHint, idx);

  let lastSwitchedAt: string | null = null;
  if (raw.lastSwitchedAt !== null && raw.lastSwitchedAt !== undefined) {
    const rawLastSwitched = nonEmptyStr(raw.lastSwitchedAt);
    if (rawLastSwitched === undefined || !isStrictIsoTimestamp(rawLastSwitched)) {
      throw new Error(`Invalid account entry at index ${idx}: invalid lastSwitchedAt ISO timestamp.`);
    }
    lastSwitchedAt = rawLastSwitched;
  }

  const lastQuota = raw.lastQuota === null || raw.lastQuota === undefined ? null : parseQuotaSnapshot(raw.lastQuota);

  return {
    id,
    alias,
    authKind: rawAuthKind,
    authMode,
    email,
    planType,
    accountId,
    apiKeyHint,
    tokenFingerprint,
    payloadFingerprint,
    savedAt,
    updatedAt,
    lastSwitchedAt,
    ...(lastQuota !== null ? { lastQuota } : {}),
  };
}

export function createEmptyIndex(): AccountIndex {
  return {
    version: INDEX_SCHEMA_VERSION,
    previousAccountId: null,
    accounts: [],
  };
}

export function readAccountIndexSync(switchHome: string): AccountIndex {
  const indexPath = resolveIndexPath(switchHome);
  const raw = readRegularFileSync(indexPath, MAX_INDEX_BYTES);
  if (raw === null) return createEmptyIndex();
  if (SECRET_LEAK_GUARD_RE.test(raw)) {
    throw new Error(`Security invariant violation: refused to load credential material from ${indexPath}.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse account index (${indexPath}): ${detail}`);
  }

  if (!isRecord(parsed) || parsed.version !== INDEX_SCHEMA_VERSION || !Array.isArray(parsed.accounts)) {
    throw new Error(`Unsupported or corrupt account index schema in ${indexPath}.`);
  }

  const accounts = parsed.accounts.map((entry, idx) => parseAccountRecord(entry, idx));
  const rawPrevId =
    parsed.previousAccountId === null || parsed.previousAccountId === undefined
      ? null
      : (nonEmptyStr(parsed.previousAccountId) ?? null);
  const previousAccountId = rawPrevId !== null && !hasControlChars(rawPrevId) ? rawPrevId : null;

  return { version: INDEX_SCHEMA_VERSION, previousAccountId, accounts };
}

export function writeAccountIndexSync(switchHome: string, index: AccountIndex): void {
  const serialized = `${JSON.stringify(index, null, 2)}\n`;
  if (SECRET_LEAK_GUARD_RE.test(serialized)) {
    throw new Error('Security invariant violation: refused to serialize credential material into accounts.json.');
  }
  atomicWritePrivateFileSync(resolveIndexPath(switchHome), serialized);
}

export function countAccountsByEmail(accounts: readonly AccountRecord[], email: string): number {
  const normalized = normalizeEmail(email);
  if (normalized === null) return 0;
  return accounts.filter((acc) => acc.email?.toLowerCase() === normalized).length;
}

export function findAccountByQuery(accounts: readonly AccountRecord[], query: string): AccountRecord | null {
  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  if (needle.length === 0) return null;

  if (EXPLICIT_ID_PREFIXES.some((prefix) => needle.startsWith(prefix))) {
    const exact = accounts.find((acc) => acc.id === trimmed);
    if (exact !== undefined) return exact;
    return accounts.find((acc) => acc.id.toLowerCase() === needle) ?? null;
  }

  const byAlias = accounts.find((acc) => acc.alias.toLowerCase() === needle);
  if (byAlias !== undefined) return byAlias;

  // Match by email only when unambiguous across workspaces.
  const emailMatches = accounts.filter((acc) => acc.email?.toLowerCase() === needle);
  return emailMatches.length === 1 ? (emailMatches[0] ?? null) : null;
}

export function findAccountByCredential(
  accounts: readonly AccountRecord[],
  summary: DecodedCodexCredential,
): AccountRecord | null {
  const derivedId = deriveProfileId(summary);
  const byId = accounts.find((acc) => acc.id === derivedId);
  if (byId !== undefined) return byId;
  return accounts.find((acc) => acc.tokenFingerprint === summary.tokenFingerprint) ?? null;
}

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = Array.from({ length: n + 1 }, () => 0);
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[n] ?? Math.max(m, n);
}

export function findClosestAccountAlias(accounts: readonly AccountRecord[], query: string): AccountRecord | null {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0 || accounts.length === 0) return null;

  const prefixMatches = accounts.filter((acc) => acc.alias.toLowerCase().startsWith(needle));
  if (prefixMatches.length === 1) {
    return prefixMatches[0] ?? null;
  }

  let best: AccountRecord | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const acc of accounts) {
    const d = editDistance(needle, acc.alias.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      best = acc;
    }
  }
  const threshold = needle.length <= 4 ? 1 : 2;
  return bestDist <= threshold ? best : null;
}

export function upsertAccountInIndex(
  index: AccountIndex,
  record: AccountRecord,
  previousAccountId?: string | null,
): AccountIndex {
  const existingIdx = index.accounts.findIndex((acc) => acc.id === record.id);
  const next = [...index.accounts];
  if (existingIdx >= 0) {
    next[existingIdx] = record;
  } else {
    next.push(record);
  }
  return {
    version: INDEX_SCHEMA_VERSION,
    previousAccountId: previousAccountId !== undefined ? previousAccountId : (index.previousAccountId ?? null),
    accounts: next,
  };
}

export function removeAccountFromIndex(index: AccountIndex, accountId: string): AccountIndex {
  return {
    version: INDEX_SCHEMA_VERSION,
    previousAccountId: index.previousAccountId === accountId ? null : (index.previousAccountId ?? null),
    accounts: index.accounts.filter((acc) => acc.id !== accountId),
  };
}
