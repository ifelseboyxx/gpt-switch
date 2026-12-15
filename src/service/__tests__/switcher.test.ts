import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { CODEX_KEYRING_SERVICE, VAULT_KEYRING_SERVICE } from '../../core/constants.ts';
import { computeCodexKeyringAccount, resolveCodexAuthPath, resolveIndexPath } from '../../core/paths.ts';
import { decodeCodexCredentialOffline } from '../../core/token-codec.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import type { CodexActiveStore, CodexStoreMode, RunningProcessInfo } from '../../types.ts';
import { AccountError } from '../account-error.ts';
import { sameCanonicalCredential } from '../switch-commit.ts';
import { createAccountSwitcherService } from '../switcher.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-svc-'));
}

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${header}.${body}.sig-stub`;
}

function makeChatGpt(
  email: string,
  accountId: string,
  refreshToken: string,
  planType?: string,
  pretty = false,
): string {
  const authClaim: Record<string, unknown> = { chatgpt_account_id: accountId };
  if (planType !== undefined) authClaim.chatgpt_plan_type = planType;
  const payload = {
    auth_mode: 'chatgpt',
    last_refresh: '2026-12-01T10:00:00Z',
    tokens: {
      id_token: makeJwt({ email, exp: 1_780_000_000, 'https://api.openai.com/auth': authClaim }),
      access_token: makeJwt({ exp: 1_780_003_600 }),
      refresh_token: refreshToken,
      account_id: accountId,
    },
  };
  return pretty ? `${JSON.stringify(payload, null, 2)}\n` : JSON.stringify(payload);
}

function makeApiKey(apiKey: string, pretty = false): string {
  const payload = { auth_mode: 'apikey', OPENAI_API_KEY: apiKey };
  return pretty ? `${JSON.stringify(payload, null, 2)}\n` : JSON.stringify(payload);
}

async function expectAccountError(fn: () => Promise<unknown>, code: string): Promise<AccountError> {
  let caught: unknown;
  try {
    await fn();
  } catch (err: unknown) {
    caught = err;
  }
  assert.equal(caught instanceof AccountError, true, `expected AccountError(${code})`);
  if (!(caught instanceof AccountError)) throw new Error('unreachable');
  assert.equal(caught.issue.code, code);
  return caught;
}

function makeHarness(mode: CodexStoreMode = 'file', platform: NodeJS.Platform = 'darwin') {
  const root = makeTempDir();
  const codexHome = path.join(root, 'codex-home');
  const switchHome = path.join(root, 'switch-home');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const activeStore = createCodexActiveStore({ codexHome, mode, keyring, platform });
  let processes: readonly RunningProcessInfo[] = [];
  let probeError: Error | null = null;
  let restartCalls = 0;

  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    codexHome,
    switchHome,
    platform,
    detectProcesses: () => (probeError !== null ? Promise.reject(probeError) : Promise.resolve(processes)),
    restartDesktopApp: () => {
      restartCalls += 1;
      return Promise.resolve({ restarted: true, reason: 'restarted' });
    },
  });

  return {
    codexHome,
    switchHome,
    keyring,
    activeStore,
    service,
    setProcesses: (next: readonly RunningProcessInfo[]) => {
      processes = next;
    },
    setProbeError: (err: Error | null) => {
      probeError = err;
    },
    getRestartCalls: () => restartCalls,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

void describe('AccountSwitcherService', () => {
  void it('saves, switches across file/keyring/auto modes, handles "-" undo, and treats pretty/compact JSON equivalently', async () => {
    const h = makeHarness('file');
    try {
      await expectAccountError(() => h.service.saveCurrentAccount(), 'no-session');

      const alicePretty = makeChatGpt('alice@example.com', 'ws-alice', 'rt_alice_1111111111111111', 'plus', true);
      const bobCompact = makeChatGpt('bob@example.com', 'ws-bob', 'rt_bob_222222222222222222', 'pro');

      await h.activeStore.write(alicePretty);
      const savedA = await h.service.saveCurrentAccount();
      assert.equal(savedA.created, true);
      assert.equal(savedA.account.alias, 'alice');
      assert.equal((await h.service.probeActiveCredential())?.email, 'alice@example.com');

      await expectAccountError(
        () => h.service.saveCurrentAccount({ expectedPayloadFingerprint: '0'.repeat(64) }),
        'session-changed',
      );
      await expectAccountError(() => h.service.switchAccount('-'), 'no-previous');

      await h.activeStore.write(bobCompact);
      const savedB = await h.service.saveCurrentAccount({ alias: 'bob-main' });
      assert.equal(savedB.created, true);

      const phases: string[] = [];
      const swToA = await h.service.switchAccount('alice', { onPhase: (p) => phases.push(p) });
      assert.equal(swToA.changed, true);
      assert.equal(swToA.writtenLocation, 'file');
      assert.equal(swToA.previousAccount?.id, savedB.account.id);
      assert.equal(phases.includes('writing-active') && phases.includes('verifying'), true);
      assert.equal(sameCanonicalCredential((await h.activeStore.read()).raw, alicePretty), true);

      const swBack = await h.service.switchAccount('-');
      assert.equal(swBack.changed, true);
      assert.equal(swBack.target.id, savedB.account.id);
      assert.equal((await h.service.listAccounts()).previousAccountId, savedA.account.id);
      assert.equal((await h.service.switchAccount('bob-main')).changed, false);

      // Keyring mode writes compact JSON to keyring and cleans fallback auth.json.
      const krStore = createCodexActiveStore({
        codexHome: h.codexHome,
        mode: 'keyring',
        keyring: h.keyring,
        platform: 'darwin',
      });
      const krSvc = createAccountSwitcherService({
        keyring: h.keyring,
        activeStore: krStore,
        codexHome: h.codexHome,
        switchHome: h.switchHome,
        platform: 'darwin',
        detectProcesses: () => Promise.resolve([]),
      });
      const swKr = await krSvc.switchAccount('alice');
      assert.equal(swKr.writtenLocation, 'keyring');
      assert.equal(fs.existsSync(resolveCodexAuthPath(h.codexHome)), false);
      assert.equal((await krSvc.getCurrentStatus()).activeLocation, 'keyring');

      // Auto mode: pretty-printed auth.json matches compact vault backup without false drift or backup-stale.
      await h.keyring.delete(CODEX_KEYRING_SERVICE, computeCodexKeyringAccount(h.codexHome));
      fs.writeFileSync(resolveCodexAuthPath(h.codexHome), alicePretty, 'utf8');
      const autoStore = createCodexActiveStore({
        codexHome: h.codexHome,
        mode: 'auto',
        keyring: h.keyring,
        platform: 'darwin',
      });
      const autoSvc = createAccountSwitcherService({
        keyring: h.keyring,
        activeStore: autoStore,
        codexHome: h.codexHome,
        switchHome: h.switchHome,
        platform: 'darwin',
        detectProcesses: () => Promise.resolve([]),
      });
      const autoStatus = await autoSvc.getCurrentStatus();
      assert.equal(autoStatus.activeLocation, 'file');
      assert.equal(autoStatus.tokenDrifted, false);
      assert.equal(autoStatus.matchedAccount?.alias, 'alice');
      const swAuto = await autoSvc.switchAccount('bob-main');
      assert.equal(swAuto.changed, true);
      assert.equal(swAuto.writtenLocation, 'keyring');
      assert.equal(swAuto.autoSavedPrevious, false);
    } finally {
      h.cleanup();
    }
  });

  void it('auto-syncs drifted refresh_token and planType on switch and restores rotated token when switching back', async () => {
    const h = makeHarness('file');
    try {
      const aV1 = makeChatGpt('alice@example.com', 'ws-a', 'rt_alice_v1_aaaaaaaaaaaaaaaaaaaa', 'plus');
      const aV2 = makeChatGpt('alice@example.com', 'ws-a', 'rt_alice_v2_bbbbbbbbbbbbbbbbbbbb', 'pro');
      const bRaw = makeChatGpt('bob@example.com', 'ws-b', 'rt_bob_v1_cccccccccccccccccccccc', 'plus');

      await h.activeStore.write(aV1);
      await h.service.saveCurrentAccount();
      await h.activeStore.write(bRaw);
      await h.service.saveCurrentAccount();
      await h.service.switchAccount('alice');

      await h.activeStore.write(aV2);
      assert.equal((await h.service.getCurrentStatus()).tokenDrifted, true);

      const swToB = await h.service.switchAccount('bob');
      assert.equal(swToB.autoSavedPrevious, true);
      assert.equal(swToB.previousAccount?.planType, 'pro');
      assert.equal(swToB.previousAccount?.payloadFingerprint, decodeCodexCredentialOffline(aV2).payloadFingerprint);

      await h.service.switchAccount('alice');
      assert.equal(sameCanonicalCredential((await h.activeStore.read()).raw, aV2), true);
    } finally {
      h.cleanup();
    }
  });

  void it('supports multi-workspace same-email accounts, throws ambiguous-email, and handles API key accounts', async () => {
    const h = makeHarness('file');
    try {
      const ws1 = makeChatGpt('alice@example.com', 'ws-personal-1', 'rt_ws1_111111111111111111', 'plus');
      const ws2 = makeChatGpt('alice@example.com', 'ws-work-2', 'rt_ws2_222222222222222222', 'team');
      const ws3 = makeChatGpt('alice@example.com', 'ws-org-3', 'rt_ws3_333333333333333333', 'team');
      const rawApiKey = 'sk-proj-synthetic-secret-key-9876';

      await h.activeStore.write(ws1);
      assert.equal((await h.service.saveCurrentAccount()).account.alias, 'alice');
      await h.activeStore.write(ws2);
      assert.equal((await h.service.saveCurrentAccount()).account.alias, 'alice-team');
      await h.activeStore.write(ws3);
      assert.equal((await h.service.saveCurrentAccount()).account.alias, 'alice-ws-org');
      await h.activeStore.write(makeApiKey(rawApiKey, true));
      const savedApi = await h.service.saveCurrentAccount();
      assert.equal(savedApi.account.alias, 'apikey');
      assert.equal(savedApi.account.authKind, 'apikey');
      assert.equal(savedApi.account.apiKeyHint, 'sk-...9876');
      assert.equal(fs.readFileSync(resolveIndexPath(h.switchHome), 'utf8').includes(rawApiKey), false);

      const ambErr = await expectAccountError(() => h.service.switchAccount('alice@example.com'), 'ambiguous-email');
      assert.equal(ambErr.issue.code === 'ambiguous-email' ? ambErr.issue.count : 0, 3);

      assert.equal((await h.service.switchAccount('alice-team')).target.accountId, 'ws-work-2');
      assert.equal((await h.service.switchAccount('chatgpt:alice@example.com/ws-personal-1')).target.alias, 'alice');
      assert.equal((await h.service.switchAccount('apikey')).target.authKind, 'apikey');
      assert.equal((await h.service.getCurrentStatus()).credential?.apiKeyHint, 'sk-...9876');
    } finally {
      h.cleanup();
    }
  });

  void it('enforces process guard, unsaved guard, autoSaveUnsaved, and desktop restart with positive controls', async () => {
    const h = makeHarness('file');
    try {
      const aRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_a_1111111111111111111111');
      const bRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_b_2222222222222222222222');
      const unsavedRaw = makeChatGpt('unsaved@example.com', 'ws-u', 'rt_u_3333333333333333333333');

      await h.activeStore.write(aRaw);
      await h.service.saveCurrentAccount();
      await h.activeStore.write(bRaw);
      await h.service.saveCurrentAccount();

      // Positive control: clean switch succeeds.
      assert.equal((await h.service.switchAccount('a')).changed, true);

      h.setProcesses([{ pid: 4321, kind: 'codex-app', command: '/Applications/Codex.app/Contents/MacOS/Codex' }]);
      await expectAccountError(() => h.service.switchAccount('b'), 'process-running');
      await expectAccountError(
        () => h.service.switchAccount('b', { confirmProceed: () => Promise.resolve(false) }),
        'running-cancelled',
      );
      const forced = await h.service.switchAccount('b', { force: true, restartApp: true });
      assert.equal(forced.changed, true);
      assert.equal(forced.appRestarted, true);
      assert.equal(h.getRestartCalls(), 1);

      h.setProcesses([]);
      h.setProbeError(new Error('ps unavailable'));
      await expectAccountError(() => h.service.switchAccount('a'), 'process-probe');
      const unverified = await h.service.switchAccount('a', { force: true, restartDaemon: true });
      assert.equal(unverified.changed, true);
      assert.equal(unverified.processProbeFailed, true);
      assert.equal(unverified.daemonRestarted, false);
      assert.equal(unverified.daemonRestartReason, undefined);
      h.setProbeError(null);

      await h.activeStore.write(unsavedRaw);
      await expectAccountError(() => h.service.switchAccount('b'), 'unsaved');
      const autoSaved = await h.service.switchAccount('b', { autoSaveUnsaved: true });
      assert.equal(autoSaved.changed, true);
      assert.equal(autoSaved.autoSavedUnsavedAccount?.alias, 'unsaved');
      assert.equal((await h.service.listAccounts()).accounts.length, 3);
    } finally {
      h.cleanup();
    }
  });

  void it('completes add flow, rolls back empty slot idempotently, and protects external new logins on rollback', async () => {
    const h = makeHarness('file');
    try {
      const aRaw = makeChatGpt('alice@example.com', 'ws-1', 'rt_add_a_111111111111111111');
      const ws2Raw = makeChatGpt('alice@example.com', 'ws-2', 'rt_add_ws2_2222222222222222');
      const extRaw = makeChatGpt('carol@example.com', 'ws-carol', 'rt_add_carol_333333333333');

      await h.activeStore.write(aRaw);
      const prepared = await h.service.prepareAddAccount({ autoSaveUnsaved: true });
      assert.equal(prepared.autoSavedAccount?.alias, 'alice');
      assert.equal((await h.activeStore.read()).raw, null);

      await expectAccountError(() => h.service.completeAddAccount(prepared), 'no-session');
      await h.activeStore.write(aRaw);
      await assert.rejects(() => h.service.completeAddAccount(prepared), /same account/i);

      await h.activeStore.write(ws2Raw);
      const completed = await h.service.completeAddAccount(prepared, { alias: 'alice-ws2' });
      assert.equal(completed.created, true);
      assert.equal((await h.service.listAccounts()).previousAccountId, prepared.previousAccount?.id);

      const prep2 = await h.service.prepareAddAccount();
      assert.equal(await h.service.rollbackAddAccount(prep2), true);
      assert.equal(sameCanonicalCredential((await h.activeStore.read()).raw, ws2Raw), true);
      assert.equal(await h.service.rollbackAddAccount(prep2), true);

      const prep3 = await h.service.prepareAddAccount();
      await h.activeStore.write(extRaw);
      assert.equal(await h.service.rollbackAddAccount(prep3), false);
      assert.equal(sameCanonicalCredential((await h.activeStore.read()).raw, extRaw), true);
    } finally {
      h.cleanup();
    }
  });

  void it('rolls back active slot on write/verify/index failure and leaves external racing logins intact', async () => {
    const h = makeHarness('file');
    try {
      const aRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_rb_a_11111111111111111111');
      const bRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_rb_b_22222222222222222222');
      const cRace = makeChatGpt('c@example.com', 'ws-c', 'rt_rb_c_33333333333333333333');

      await h.activeStore.write(aRaw);
      await h.service.saveCurrentAccount();
      await h.activeStore.write(bRaw);
      await h.service.saveCurrentAccount();
      await h.service.switchAccount('a');

      let mode: 'none' | 'throw' | 'empty' | 'race' = 'throw';
      const flakyStore: CodexActiveStore = {
        ...h.activeStore,
        async write(rawSecret: string) {
          if (mode === 'throw') {
            mode = 'none';
            throw new Error('disk full');
          }
          if (mode === 'empty') {
            mode = 'none';
            await h.activeStore.delete();
            return 'file';
          }
          if (mode === 'race') {
            mode = 'none';
            await h.activeStore.write(cRace);
            return 'file';
          }
          return h.activeStore.write(rawSecret);
        },
      };
      const flakySvc = createAccountSwitcherService({
        keyring: h.keyring,
        activeStore: flakyStore,
        codexHome: h.codexHome,
        switchHome: h.switchHome,
        detectProcesses: () => Promise.resolve([]),
      });

      await assert.rejects(() => flakySvc.switchAccount('b'), /disk full/);
      assert.equal(sameCanonicalCredential((await h.activeStore.read()).raw, aRaw), true);

      mode = 'empty';
      await expectAccountError(() => flakySvc.switchAccount('b'), 'credential-verification');
      assert.equal(sameCanonicalCredential((await h.activeStore.read()).raw, aRaw), true);

      // Index persistence failure rolls back active slot from B to A and reports index-failed.
      const indexPath = resolveIndexPath(h.switchHome);
      const savedIndexContent = fs.readFileSync(indexPath, 'utf8');
      const decoyPath = path.join(h.switchHome, 'decoy.json');
      fs.writeFileSync(decoyPath, '{}', 'utf8');
      await expectAccountError(
        () =>
          flakySvc.switchAccount('b', {
            onPhase: (phase) => {
              if (phase === 'verifying') {
                fs.unlinkSync(indexPath);
                fs.symlinkSync(decoyPath, indexPath);
              }
            },
          }),
        'index-failed',
      );
      fs.unlinkSync(indexPath);
      fs.writeFileSync(indexPath, savedIndexContent, 'utf8');
      assert.equal(sameCanonicalCredential((await h.activeStore.read()).raw, aRaw), true);

      const refreshed = makeChatGpt('b@example.com', 'ws-b', 'rt_rb_b_refreshed');
      const changed = await expectAccountError(
        () =>
          flakySvc.switchAccount('b', {
            onPhase: (phase) => {
              if (phase === 'verifying') fs.writeFileSync(resolveCodexAuthPath(h.codexHome), refreshed);
            },
          }),
        'rollback-failed',
      );
      assert.ok(changed.issue.code === 'rollback-failed' && changed.issue.sessionChanged);
      assert.equal((await h.activeStore.read()).raw, refreshed);
      await h.activeStore.write(aRaw);

      mode = 'race';
      const rbErr = await expectAccountError(() => flakySvc.switchAccount('b'), 'rollback-failed');
      assert.equal(rbErr.issue.code === 'rollback-failed' ? rbErr.issue.sessionChanged : false, true);
      assert.equal(sameCanonicalCredential((await h.activeStore.read()).raw, cRace), true);
    } finally {
      h.cleanup();
    }
  });

  void it('supports rename, remove, logout with drifted sync, and rejects ephemeral and Windows keyring stores', async () => {
    const h = makeHarness('file');
    try {
      const aV1 = makeChatGpt('alpha@example.com', 'ws-alpha', 'rt_alpha_11111111111111111');
      const aV2 = makeChatGpt('alpha@example.com', 'ws-alpha', 'rt_alpha_22222222222222222');
      const bRaw = makeChatGpt('beta@example.com', 'ws-beta', 'rt_beta_222222222222222222');

      await h.activeStore.write(aV1);
      await h.service.saveCurrentAccount();
      await h.activeStore.write(bRaw);
      await h.service.saveCurrentAccount();

      const renamed = await h.service.renameAccount('alpha', 'primary');
      assert.equal(renamed.previousAlias, 'alpha');
      assert.equal(renamed.account.alias, 'primary');
      await expectAccountError(() => h.service.renameAccount('beta', 'primary'), 'alias-conflict');
      const miss = await expectAccountError(() => h.service.renameAccount('primry', 'other'), 'account-missing');
      assert.equal(miss.issue.code === 'account-missing' ? miss.issue.suggestion : undefined, 'primary');

      const removed = await h.service.removeAccount('beta');
      assert.equal(removed.wasActive, true);
      assert.equal(removed.vaultDeleted, true);
      assert.equal(await h.keyring.get(VAULT_KEYRING_SERVICE, removed.removed.id), null);

      await expectAccountError(() => h.service.logoutActiveAccount(), 'unsaved');
      assert.equal((await h.service.logoutActiveAccount({ discardUnsaved: true })).cleared, true);
      assert.equal((await h.service.logoutActiveAccount()).cleared, false);

      // Logout auto-syncs drifted saved session before clearing.
      await h.activeStore.write(aV2);
      const outDrifted = await h.service.logoutActiveAccount();
      assert.equal(outDrifted.cleared, true);
      assert.equal(
        outDrifted.autoSavedAccount?.payloadFingerprint,
        decodeCodexCredentialOffline(aV2).payloadFingerprint,
      );

      const ephSvc = createAccountSwitcherService({
        keyring: h.keyring,
        activeStore: createCodexActiveStore({ codexHome: h.codexHome, mode: 'ephemeral', keyring: h.keyring }),
        codexHome: h.codexHome,
        switchHome: h.switchHome,
      });
      await expectAccountError(() => ephSvc.getCurrentStatus(), 'ephemeral-store');
      await expectAccountError(() => ephSvc.saveCurrentAccount(), 'ephemeral-store');

      const winSvc = createAccountSwitcherService({
        keyring: h.keyring,
        activeStore: createCodexActiveStore({
          codexHome: h.codexHome,
          mode: 'keyring',
          keyring: h.keyring,
          platform: 'win32',
        }),
        codexHome: h.codexHome,
        switchHome: h.switchHome,
        platform: 'win32',
      });
      await expectAccountError(() => winSvc.getCurrentStatus(), 'unsupported-store');
    } finally {
      h.cleanup();
    }
  });
});
