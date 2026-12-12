import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  canonicalizeCredentialPayload,
  decodeCodexCredentialOffline,
  deriveProfileId,
  formatCredentialIdentity,
} from '../token-codec.ts';

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${header}.${body}.signature-stub`;
}

void describe('token-codec', () => {
  void it('decodes ChatGPT OAuth payload with nested OpenAI JWT claims and derives chatgpt profile id', () => {
    const idToken = makeJwt({
      email: 'Alice@Example.com',
      exp: 1_760_000_000,
      'https://api.openai.com/auth': {
        chatgpt_plan_type: 'Pro',
        chatgpt_account_id: 'ws-jwt-123',
        chatgpt_user_id: 'user-42',
      },
    });
    const accessToken = makeJwt({ exp: 1_760_003_600 });
    const raw = JSON.stringify(
      {
        auth_mode: 'chatgpt',
        last_refresh: '2026-12-01T10:00:00Z',
        tokens: {
          id_token: idToken,
          access_token: accessToken,
          refresh_token: 'rt_test_refresh_token_1234567890',
          account_id: 'ws-explicit-999',
        },
      },
      null,
      2,
    );

    const decoded = decodeCodexCredentialOffline(raw);
    assert.equal(decoded.kind, 'chatgpt');
    assert.equal(decoded.authMode, 'chatgpt');
    assert.equal(decoded.email, 'alice@example.com');
    assert.equal(decoded.planType, 'pro');
    assert.equal(decoded.accountId, 'ws-explicit-999');
    assert.equal(decoded.userId, 'user-42');
    assert.equal(decoded.apiKeyHint, null);
    assert.equal(decoded.expiryMs, 1_760_003_600_000);
    assert.equal(decoded.lastRefresh, '2026-12-01T10:00:00Z');
    assert.equal(decoded.hasRefreshToken, true);
    assert.equal(deriveProfileId(decoded), 'chatgpt:alice@example.com/ws-explicit-999');
    assert.equal(formatCredentialIdentity(decoded), 'alice@example.com (pro)');

    const compact = JSON.stringify(JSON.parse(raw));
    const decodedCompact = decodeCodexCredentialOffline(compact);
    assert.equal(decodedCompact.payloadFingerprint, decoded.payloadFingerprint);
    assert.equal(decodedCompact.tokenFingerprint, decoded.tokenFingerprint);
  });

  void it('falls back to profile claim email, JWT account_id, and millisecond exp', () => {
    const idToken = makeJwt({
      exp: 1_760_005_000_000,
      'https://api.openai.com/profile': { email: 'bob@example.com' },
      'https://api.openai.com/auth': {
        chatgpt_account_id: 'acct-from-jwt',
        user_id: 'uid-9',
      },
    });
    const decoded = decodeCodexCredentialOffline(
      JSON.stringify({
        tokens: { id_token: idToken },
      }),
    );

    assert.equal(decoded.email, 'bob@example.com');
    assert.equal(decoded.accountId, 'acct-from-jwt');
    assert.equal(decoded.userId, 'uid-9');
    assert.equal(decoded.expiryMs, 1_760_005_000_000);
    assert.equal(decoded.hasRefreshToken, false);
    assert.equal(deriveProfileId(decoded), 'chatgpt:bob@example.com/acct-from-jwt');
    assert.equal(formatCredentialIdentity(decoded), 'bob@example.com');
  });

  void it('derives email-only and account-only IDs when one identifier is absent', () => {
    const emailOnly = decodeCodexCredentialOffline(
      JSON.stringify({ tokens: { id_token: makeJwt({ email: 'solo@example.com' }) } }),
    );
    assert.equal(deriveProfileId(emailOnly), 'email:solo@example.com');

    const acctOnly = decodeCodexCredentialOffline(
      JSON.stringify({ tokens: { id_token: makeJwt({}), account_id: 'org-only-1' } }),
    );
    assert.equal(deriveProfileId(acctOnly), 'acct:org-only-1');
    assert.equal(formatCredentialIdentity(acctOnly), 'acct:org-only-1');
  });

  void it('decodes API key credentials with masked hint and opaque credentials cleanly', () => {
    const apiKeyCred = decodeCodexCredentialOffline(
      JSON.stringify({ OPENAI_API_KEY: 'sk-proj-synthetic-key-value-9876' }),
    );
    assert.equal(apiKeyCred.kind, 'apikey');
    assert.equal(apiKeyCred.apiKeyHint, 'sk-...9876');
    assert.match(deriveProfileId(apiKeyCred), /^apikey:[a-f0-9]{16}$/);
    assert.equal(formatCredentialIdentity(apiKeyCred), 'API key (sk-...9876)');

    const shortKeyCred = decodeCodexCredentialOffline(JSON.stringify({ OPENAI_API_KEY: 'short-key' }));
    assert.equal(shortKeyCred.apiKeyHint, 'configured');

    const opaque = decodeCodexCredentialOffline('  not-json-opaque-secret  ');
    assert.equal(opaque.kind, 'opaque');
    assert.equal(canonicalizeCredentialPayload('  not-json-opaque-secret  ').canonical, 'not-json-opaque-secret');
    assert.match(deriveProfileId(opaque), /^fp:[a-f0-9]{16}$/);
    assert.match(formatCredentialIdentity(opaque), /^fp:[a-f0-9]{8}$/);
  });
});
