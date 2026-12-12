import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { resolveIndexPath } from '../../core/paths.ts';
import type { AccountIndex, AccountRecord, DecodedCodexCredential } from '../../types.ts';
import {
  countAccountsByEmail,
  createEmptyIndex,
  findAccountByCredential,
  findAccountByQuery,
  findClosestAccountAlias,
  readAccountIndexSync,
  removeAccountFromIndex,
  upsertAccountInIndex,
  writeAccountIndexSync,
} from '../account-store.ts';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);
const SHA_D = 'd'.repeat(64);
const ISO_TIME = '2026-12-01T12:00:00.000Z';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-store-'));
}

function makeRecord(overrides: Partial<AccountRecord>): AccountRecord {
  return {
    id: 'chatgpt:alice@example.com/ws-Personal',
    alias: 'personal',
    authKind: 'chatgpt',
    authMode: 'chatgpt',
    email: 'alice@example.com',
    planType: 'plus',
    accountId: 'ws-Personal',
    apiKeyHint: null,
    tokenFingerprint: SHA_A,
    payloadFingerprint: SHA_B,
    savedAt: ISO_TIME,
    updatedAt: ISO_TIME,
    lastSwitchedAt: null,
    ...overrides,
  };
}

void describe('account-store', () => {
  void it('persists and reloads all supported account ID formats and supports upsert/remove', () => {
    const dir = makeTempDir();
    try {
      assert.deepEqual(readAccountIndexSync(dir), createEmptyIndex());

      const records: AccountRecord[] = [
        makeRecord({ id: 'chatgpt:alice@example.com/ws-Personal', alias: 'personal', accountId: 'ws-Personal' }),
        makeRecord({
          id: 'email:solo@example.com',
          alias: 'solo',
          email: 'solo@example.com',
          accountId: null,
        }),
        makeRecord({
          id: 'acct:Org-42',
          alias: 'org42',
          email: null,
          accountId: 'Org-42',
        }),
        makeRecord({
          id: `apikey:${'1234abcd'.repeat(2)}`,
          alias: 'api-prod',
          authKind: 'apikey',
          authMode: 'apikey',
          email: null,
          planType: null,
          accountId: null,
          apiKeyHint: 'sk-...9876',
        }),
        makeRecord({
          id: `fp:${'fedc5678'.repeat(2)}`,
          alias: 'opaque1',
          authKind: 'opaque',
          authMode: null,
          email: null,
          planType: null,
          accountId: null,
        }),
      ];

      let index: AccountIndex = createEmptyIndex();
      for (const rec of records) {
        index = upsertAccountInIndex(index, rec, records[0]?.id ?? null);
      }
      writeAccountIndexSync(dir, index);

      const loaded = readAccountIndexSync(dir);
      assert.equal(loaded.accounts.length, 5);
      assert.equal(loaded.previousAccountId, 'chatgpt:alice@example.com/ws-Personal');

      const trimmed = removeAccountFromIndex(loaded, 'chatgpt:alice@example.com/ws-Personal');
      assert.equal(trimmed.accounts.length, 4);
      assert.equal(trimmed.previousAccountId, null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('disambiguates multiple workspaces sharing the same email via alias, explicit ID, and countAccountsByEmail', () => {
    const wsPersonal = makeRecord({
      id: 'chatgpt:alice@example.com/ws-Personal',
      alias: 'alice-personal',
      accountId: 'ws-Personal',
      tokenFingerprint: SHA_A,
    });
    const wsWork = makeRecord({
      id: 'chatgpt:alice@example.com/ws-Work',
      alias: 'alice-work',
      accountId: 'ws-Work',
      tokenFingerprint: SHA_C,
    });
    const uniqueBob = makeRecord({
      id: 'chatgpt:bob@example.com/ws-Bob',
      alias: 'bob',
      email: 'bob@example.com',
      accountId: 'ws-Bob',
      tokenFingerprint: SHA_D,
    });
    const accounts = [wsPersonal, wsWork, uniqueBob];

    assert.equal(countAccountsByEmail(accounts, 'Alice@Example.com'), 2);
    assert.equal(countAccountsByEmail(accounts, 'bob@example.com'), 1);
    assert.equal(countAccountsByEmail(accounts, 'nobody@example.com'), 0);

    // Ambiguous email returns null so caller requires alias or explicit ID.
    assert.equal(findAccountByQuery(accounts, 'alice@example.com'), null);
    // Unambiguous email succeeds.
    assert.equal(findAccountByQuery(accounts, 'BOB@example.com')?.id, uniqueBob.id);
    // Exact alias and explicit chatgpt: ID resolve cleanly.
    assert.equal(findAccountByQuery(accounts, 'ALICE-WORK')?.id, wsWork.id);
    assert.equal(findAccountByQuery(accounts, 'chatgpt:alice@example.com/ws-Personal')?.id, wsPersonal.id);
    assert.equal(findClosestAccountAlias(accounts, 'alice-wrk')?.alias, 'alice-work');

    // Credential matching picks exact workspace by deriveProfileId first, then opaque tokenFingerprint fallback.
    const workCred: DecodedCodexCredential = {
      kind: 'chatgpt',
      authMode: 'chatgpt',
      email: 'alice@example.com',
      planType: 'team',
      accountId: 'ws-Work',
      userId: null,
      apiKeyHint: null,
      expiryMs: null,
      lastRefresh: null,
      hasRefreshToken: true,
      tokenFingerprint: 'f'.repeat(64),
      payloadFingerprint: 'e'.repeat(64),
    };
    assert.equal(findAccountByCredential(accounts, workCred)?.id, wsWork.id);

    const opaqueFallback: DecodedCodexCredential = {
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
      tokenFingerprint: SHA_D,
      payloadFingerprint: '0'.repeat(64),
    };
    assert.equal(findAccountByCredential(accounts, opaqueFallback)?.id, uniqueBob.id);
  });

  void it('enforces secret leak guard on both write and read and rejects mismatched account IDs', () => {
    const dir = makeTempDir();
    try {
      const secretSamples = [
        'refresh_token',
        'access_token',
        'id_token',
        'OPENAI_API_KEY',
        'personal_access_token',
        'sk-proj-1234567890abcdef',
        'rt_1234567890abcdef',
        'eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6ImFAYi5jb20ifQ.sig12345',
        'go-keyring-base64:abc',
      ];

      for (const sample of secretSamples) {
        const badWrite = {
          version: 1 as const,
          previousAccountId: sample,
          accounts: [],
        };
        assert.throws(() => writeAccountIndexSync(dir, badWrite), /Security invariant violation/);

        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(resolveIndexPath(dir), JSON.stringify({ version: 1, accounts: [], leak: sample }), 'utf8');
        assert.throws(() => readAccountIndexSync(dir), /Security invariant violation/);
      }

      // Mismatched chatgpt id vs record email/accountId must be rejected.
      const mismatched = {
        version: 1,
        accounts: [
          makeRecord({
            id: 'chatgpt:alice@example.com/ws-1',
            email: 'alice@example.com',
            accountId: 'ws-2',
          }),
        ],
      };
      fs.writeFileSync(resolveIndexPath(dir), JSON.stringify(mismatched), 'utf8');
      assert.throws(() => readAccountIndexSync(dir), /must match chatgpt account id/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
