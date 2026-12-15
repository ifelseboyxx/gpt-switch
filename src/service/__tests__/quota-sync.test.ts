import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { readAccountIndexSync } from '../../store/account-store.ts';
import type { QuotaWindow, SwitcherServiceDeps } from '../../types.ts';
import { AccountError } from '../account-error.ts';
import { createAccountSwitcherService } from '../switcher.ts';

const WINDOWS: readonly QuotaWindow[] = [
  { minutes: 300, remainingPercent: 72, resetsAtMs: 1_900_000_000_000 },
  { minutes: 10_080, remainingPercent: 40, resetsAtMs: null },
];

function makeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(payload)}.sig-stub`;
}

function makeChatGpt(email: string, accountId: string): string {
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      id_token: makeJwt({ email, 'https://api.openai.com/auth': { chatgpt_account_id: accountId } }),
      access_token: makeJwt({ exp: 1_780_003_600 }),
      refresh_token: `rt-${accountId}`,
      account_id: accountId,
    },
  });
}

async function withService(
  readQuota: NonNullable<SwitcherServiceDeps['readQuota']>,
  run: (ctx: {
    service: ReturnType<typeof createAccountSwitcherService>;
    switchHome: string;
    authPath: string;
  }) => Promise<void>,
): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-quota-sync-'));
  try {
    const codexHome = path.join(root, 'codex');
    const switchHome = path.join(root, 'switch');
    fs.mkdirSync(codexHome, { recursive: true });
    const keyring = createMemoryKeyring();
    const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
    const service = createAccountSwitcherService({
      keyring,
      activeStore,
      codexHome,
      switchHome,
      platform: 'darwin',
      env: {},
      detectProcesses: () => Promise.resolve([]),
      readQuota,
    });
    await run({ service, switchHome, authPath: path.join(codexHome, 'auth.json') });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

void describe('refreshActiveQuota', () => {
  void it('stores the snapshot on the saved account and keeps it across a switch', async () => {
    await withService(
      () => Promise.resolve(WINDOWS),
      async ({ service, switchHome, authPath }) => {
        fs.writeFileSync(authPath, makeChatGpt('work@example.com', 'acct-work'));
        await service.saveCurrentAccount({ alias: 'work' });
        const result = await service.refreshActiveQuota();
        assert.equal(result.persisted, true);
        assert.equal(result.account?.alias, 'work');
        assert.deepEqual(result.quota.windows, WINDOWS);

        fs.writeFileSync(authPath, makeChatGpt('home@example.com', 'acct-home'));
        await service.saveCurrentAccount({ alias: 'home' });
        await service.switchAccount('work', { force: true });
        const work = readAccountIndexSync(switchHome).accounts.find((a) => a.alias === 'work');
        assert.deepEqual(work?.lastQuota?.windows, WINDOWS);
      },
    );
  });

  void it('returns an unsaved session quota without persisting it', async () => {
    await withService(
      () => Promise.resolve(WINDOWS),
      async ({ service, switchHome, authPath }) => {
        fs.writeFileSync(authPath, makeChatGpt('new@example.com', 'acct-new'));
        const result = await service.refreshActiveQuota();
        assert.equal(result.persisted, false);
        assert.equal(result.account, null);
        assert.deepEqual(readAccountIndexSync(switchHome).accounts, []);
      },
    );
  });

  void it('discards the result when the active session changes during the query', async () => {
    let authPath = '';
    await withService(
      () => {
        fs.writeFileSync(authPath, makeChatGpt('other@example.com', 'acct-other'));
        return Promise.resolve(WINDOWS);
      },
      async (ctx) => {
        authPath = ctx.authPath;
        fs.writeFileSync(authPath, makeChatGpt('work@example.com', 'acct-work'));
        await ctx.service.saveCurrentAccount({ alias: 'work' });
        await assert.rejects(
          () => ctx.service.refreshActiveQuota(),
          (err: unknown) => err instanceof AccountError && err.issue.code === 'session-changed',
        );
        assert.equal(readAccountIndexSync(ctx.switchHome).accounts[0]?.lastQuota, undefined);
      },
    );
  });

  void it('reports quota-unavailable when Codex cannot answer', async () => {
    await withService(
      () => Promise.reject(new Error('codex exited')),
      async ({ service, authPath }) => {
        fs.writeFileSync(authPath, makeChatGpt('work@example.com', 'acct-work'));
        await assert.rejects(
          () => service.refreshActiveQuota(),
          (err: unknown) => err instanceof AccountError && err.issue.code === 'quota-unavailable',
        );
      },
    );
  });
});
