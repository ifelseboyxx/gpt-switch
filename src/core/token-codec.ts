import { createHash } from 'node:crypto';

import type { CodexAuthKind, DecodedCodexCredential } from '../types.ts';
import {
  isRecord,
  nonEmptyStr,
  normalizeAccountId,
  normalizeAuthMode,
  normalizeEmail,
  normalizePlanType,
} from './guards.ts';

const HASH_PREFIX_REFRESH = 'refresh:';
const HASH_PREFIX_APIKEY = 'apikey:';
const HASH_PREFIX_RAW = 'raw:';
const OPENAI_PROFILE_CLAIM = 'https://api.openai.com/profile';
const OPENAI_AUTH_CLAIM = 'https://api.openai.com/auth';
const MS_EPOCH_THRESHOLD = 10_000_000_000;

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function decodeBase64UrlToUtf8(segment: string): string | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    return Buffer.from(padded, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

function decodeJwtPayloadOffline(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  const payloadSegment = parts[1];
  if (payloadSegment === undefined || payloadSegment.length === 0) return null;
  const decoded = decodeBase64UrlToUtf8(payloadSegment);
  if (decoded === null) return null;
  try {
    const parsed: unknown = JSON.parse(decoded);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseExpMs(claims: Record<string, unknown> | null): number | null {
  const rawExp = claims?.exp;
  if (typeof rawExp === 'number' && Number.isFinite(rawExp) && rawExp > 0) {
    return rawExp > MS_EPOCH_THRESHOLD ? Math.round(rawExp) : Math.round(rawExp * 1000);
  }
  return null;
}

function maskApiKeyHint(apiKey: string): string {
  if (apiKey.length < 16) return 'configured';
  const prefix = apiKey.startsWith('sk-') ? 'sk-' : apiKey.slice(0, 3);
  const suffix = apiKey.slice(-4);
  return `${prefix}...${suffix}`;
}

export function canonicalizeCredentialPayload(rawSecret: string): {
  readonly canonical: string;
  readonly parsed: Record<string, unknown> | null;
} {
  const trimmed = rawSecret.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) {
        return { canonical: JSON.stringify(parsed), parsed };
      }
    } catch {
      return { canonical: trimmed, parsed: null };
    }
  }
  return { canonical: trimmed, parsed: null };
}

export function decodeCodexCredentialOffline(rawSecret: string): DecodedCodexCredential {
  const { canonical, parsed } = canonicalizeCredentialPayload(rawSecret);
  const payloadFingerprint = sha256Hex(canonical);

  if (parsed === null) {
    return {
      kind: 'opaque',
      authMode: null,
      email: null,
      planType: null,
      accountId: null,
      userId: null,
      apiKeyHint: null,
      expiryMs: null,
      lastRefresh: null,
      hasRefreshToken: false,
      tokenFingerprint: sha256Hex(`${HASH_PREFIX_RAW}${canonical}`),
      payloadFingerprint,
    };
  }

  const tokens = isRecord(parsed.tokens) ? parsed.tokens : null;
  const idToken = nonEmptyStr(tokens?.id_token);
  const accessToken = nonEmptyStr(tokens?.access_token);
  const refreshToken = nonEmptyStr(tokens?.refresh_token);
  const apiKey = nonEmptyStr(parsed.OPENAI_API_KEY);
  const authMode = normalizeAuthMode(nonEmptyStr(parsed.auth_mode));
  const rawLastRefresh = nonEmptyStr(parsed.last_refresh);
  const lastRefresh =
    rawLastRefresh !== undefined && Number.isFinite(Date.parse(rawLastRefresh)) ? rawLastRefresh : null;

  const idClaims = idToken !== undefined ? decodeJwtPayloadOffline(idToken) : null;
  const accessClaims = accessToken !== undefined ? decodeJwtPayloadOffline(accessToken) : null;
  const profileClaims = isRecord(idClaims?.[OPENAI_PROFILE_CLAIM]) ? idClaims[OPENAI_PROFILE_CLAIM] : null;
  const authClaims = isRecord(idClaims?.[OPENAI_AUTH_CLAIM]) ? idClaims[OPENAI_AUTH_CLAIM] : null;

  const email = normalizeEmail(nonEmptyStr(idClaims?.email)) ?? normalizeEmail(nonEmptyStr(profileClaims?.email));
  const planType = normalizePlanType(nonEmptyStr(authClaims?.chatgpt_plan_type));
  const accountId =
    normalizeAccountId(nonEmptyStr(tokens?.account_id)) ??
    normalizeAccountId(nonEmptyStr(authClaims?.chatgpt_account_id));
  const userId =
    normalizeAccountId(nonEmptyStr(authClaims?.chatgpt_user_id)) ??
    normalizeAccountId(nonEmptyStr(authClaims?.user_id));

  const hasOAuthTokens = idToken !== undefined || accessToken !== undefined || refreshToken !== undefined;
  let kind: CodexAuthKind = 'opaque';
  if (hasOAuthTokens) {
    kind = 'chatgpt';
  } else if (apiKey !== undefined) {
    kind = 'apikey';
  }

  const expiryMs = parseExpMs(accessClaims) ?? parseExpMs(idClaims);
  const apiKeyHint = kind === 'apikey' && apiKey !== undefined ? maskApiKeyHint(apiKey) : null;

  let tokenFingerprint: string;
  if (refreshToken !== undefined) {
    tokenFingerprint = sha256Hex(`${HASH_PREFIX_REFRESH}${refreshToken}`);
  } else if (apiKey !== undefined && !hasOAuthTokens) {
    tokenFingerprint = sha256Hex(`${HASH_PREFIX_APIKEY}${apiKey}`);
  } else {
    tokenFingerprint = sha256Hex(`${HASH_PREFIX_RAW}${canonical}`);
  }

  return {
    kind,
    authMode,
    email,
    planType,
    accountId,
    userId,
    apiKeyHint,
    expiryMs,
    lastRefresh,
    hasRefreshToken: refreshToken !== undefined,
    tokenFingerprint,
    payloadFingerprint,
  };
}

export function deriveProfileId(summary: DecodedCodexCredential): string {
  if (summary.kind === 'chatgpt') {
    if (summary.email !== null && summary.accountId !== null) {
      return `chatgpt:${summary.email}/${summary.accountId}`;
    }
    if (summary.email !== null) {
      return `email:${summary.email}`;
    }
    if (summary.accountId !== null) {
      return `acct:${summary.accountId}`;
    }
  }
  if (summary.kind === 'apikey') {
    return `apikey:${summary.tokenFingerprint.slice(0, 16)}`;
  }
  return `fp:${summary.tokenFingerprint.slice(0, 16)}`;
}

export function formatCredentialIdentity(summary: DecodedCodexCredential): string {
  if (summary.email !== null) {
    return summary.planType !== null ? `${summary.email} (${summary.planType})` : summary.email;
  }
  if (summary.kind === 'apikey') {
    return summary.apiKeyHint !== null ? `API key (${summary.apiKeyHint})` : 'API key';
  }
  if (summary.accountId !== null) {
    return `acct:${summary.accountId}`;
  }
  return `fp:${summary.tokenFingerprint.slice(0, 8)}`;
}
