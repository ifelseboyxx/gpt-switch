import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { VAULT_KEYRING_SERVICE } from '../../core/constants.ts';
import { decodeCodexCredentialOffline } from '../../core/token-codec.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import type { CodexActiveStore, RunningProcessInfo, StopProcessResult } from '../../types.ts';
import { AccountError } from '../account-error.ts';
import { sameCanonicalCredential } from '../switch-commit.ts';
import { createAccountSwitcherService } from '../switcher.ts';

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${header}.${body}.sig-stub`;
}

function makeChatGpt(email: string, accountId: string, refreshToken: string): string {
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      id_token: makeJwt({
        email,
        'https://api.openai.com/auth': { chatgpt_plan_type: 'pro', chatgpt_account_id: accountId },
      }),
      access_token: makeJwt({ exp: 1_780_003_600 }),
      refresh_token: refreshToken,
      account_id: accountId,
    },
  });
}

function setupHarness(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-exit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex');
  const switchHome = path.join(root, 'switch');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const baseStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });

  const events: string[] = [];
  let detectImpl: () => Promise<readonly RunningProcessInfo[]> = () => Promise.resolve([]);
  let stopDaemonImpl: (procs: readonly RunningProcessInfo[]) => Promise<StopProcessResult> = () =>
    Promise.resolve({ stopped: true });
  let startDaemonImpl: () => Promise<{ restarted: boolean; reason?: string }> = () =>
    Promise.resolve({ restarted: true, reason: 'started' });
  let stopAppImpl: (procs: readonly RunningProcessInfo[]) => Promise<StopProcessResult> = () =>
    Promise.resolve({ stopped: true });
  let relaunchAppImpl: () => Promise<{ restarted: boolean; reason?: string }> = () =>
    Promise.resolve({ restarted: true, reason: 'relaunched' });

  const activeStore: CodexActiveStore = {
    ...baseStore,
    async write(rawSecret: string) {
      events.push('write-active');
      return baseStore.write(rawSecret);
    },
    async delete() {
      events.push('delete-active');
      return baseStore.delete();
    },
  };

  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    codexHome,
    switchHome,
    platform: 'darwin',
    detectProcesses: () => detectImpl(),
    stopDesktopApp: async (procs) => {
      events.push('stop-app');
      return stopAppImpl(procs);
    },
    relaunchDesktopApp: async () => {
      events.push('relaunch-app');
      return relaunchAppImpl();
    },
    stopDaemon: async (procs) => {
      events.push('stop-daemon');
      return stopDaemonImpl(procs);
    },
    startDaemon: async () => {
      events.push('start-daemon');
      return startDaemonImpl();
    },
  });

  return {
    keyring,
    baseStore,
    service,
    events,
    setProcesses: (next: readonly RunningProcessInfo[]) => {
      detectImpl = () => Promise.resolve(next);
    },
    setDetectProcesses: (fn: typeof detectImpl) => {
      detectImpl = fn;
    },
    setStopDaemon: (fn: typeof stopDaemonImpl) => {
      stopDaemonImpl = fn;
    },
    setStartDaemon: (fn: typeof startDaemonImpl) => {
      startDaemonImpl = fn;
    },
    setStopApp: (fn: typeof stopAppImpl) => {
      stopAppImpl = fn;
    },
    setRelaunchApp: (fn: typeof relaunchAppImpl) => {
      relaunchAppImpl = fn;
    },
  };
}

const DAEMON_PROC: RunningProcessInfo = {
  pid: 202,
  kind: 'codex-daemon',
  command: '/Users/dev/.codex/packages/app-server-daemon/releases/0.180.0/bin/codex',
};
const CLI_PROC: RunningProcessInfo = { pid: 303, kind: 'codex-cli', command: '/opt/homebrew/bin/codex' };
const APP_PROC: RunningProcessInfo = {
  pid: 101,
  kind: 'codex-app',
  command: '/Applications/Codex.app/Contents/MacOS/Codex',
};

void describe('same-account restart policy and ProcessRestartPolicy semantics', () => {
  void it('restarts running daemon on same-account switch, bypasses confirmProceed for daemon-only, and handles if-running vs strict', async (t) => {
    const h = setupHarness(t);
    const alphaV1 = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_v1_1111111111111');
    const alphaV2 = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_v2_2222222222222');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_1111111111111111');

    await h.baseStore.write(alphaV1);
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    await h.service.saveCurrentAccount({ alias: 'beta' });
    await h.service.switchAccount('alpha');

    h.setProcesses([DAEMON_PROC]);
    h.setStopDaemon(async () => {
      await h.baseStore.write(alphaV2);
      return { stopped: true };
    });
    h.events.length = 0;

    const sameTrue = await h.service.switchAccount('alpha', { restartDaemon: true });
    assert.equal(sameTrue.changed, false);
    assert.equal(sameTrue.autoSavedPrevious, true);
    assert.equal(sameTrue.daemonRestarted, true);
    assert.equal(sameTrue.daemonRestartReason, undefined);
    assert.deepEqual(sameTrue.runningProcesses, [DAEMON_PROC]);
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);
    assert.equal(sameTrue.target.payloadFingerprint, decodeCodexCredentialOffline(alphaV2).payloadFingerprint);

    h.setStopDaemon(() => Promise.resolve({ stopped: true }));
    let confirmCalls = 0;
    h.events.length = 0;
    const sameIfRunning = await h.service.switchAccount('alpha', {
      restartDaemon: 'if-running',
      confirmProceed: () => {
        confirmCalls += 1;
        return Promise.resolve(false);
      },
    });
    assert.equal(confirmCalls, 0);
    assert.equal(sameIfRunning.changed, false);
    assert.equal(sameIfRunning.daemonRestarted, true);
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);

    h.setProcesses([]);
    h.events.length = 0;
    const sameNoDaemon = await h.service.switchAccount('alpha', { restartDaemon: 'if-running' });
    assert.equal(sameNoDaemon.changed, false);
    assert.equal(sameNoDaemon.daemonRestarted, false);
    assert.equal(sameNoDaemon.daemonRestartReason, undefined);
    assert.deepEqual(sameNoDaemon.runningProcesses, []);
    assert.deepEqual(h.events, []);

    const sameMixed = await h.service.switchAccount('alpha', {
      restartApp: true,
      restartDaemon: 'if-running',
    });
    assert.equal(sameMixed.changed, false);
    assert.equal(sameMixed.appRestarted, false);
    assert.match(sameMixed.appRestartReason ?? '', /No running desktop app/i);
    assert.equal(sameMixed.daemonRestarted, false);
    assert.equal(sameMixed.daemonRestartReason, undefined);

    const crossMixed = await h.service.switchAccount('beta', {
      restartApp: true,
      restartDaemon: 'if-running',
    });
    assert.equal(crossMixed.changed, true);
    assert.equal(crossMixed.appRestarted, false);
    assert.match(crossMixed.appRestartReason ?? '', /No running desktop app/i);
    assert.equal(crossMixed.daemonRestarted, false);
    assert.equal(crossMixed.daemonRestartReason, undefined);

    h.setProcesses([DAEMON_PROC]);
    confirmCalls = 0;
    h.events.length = 0;
    const crossDaemonOnly = await h.service.switchAccount('alpha', {
      restartDaemon: 'if-running',
      confirmProceed: () => {
        confirmCalls += 1;
        return Promise.resolve(false);
      },
    });
    assert.equal(confirmCalls, 0);
    assert.equal(crossDaemonOnly.changed, true);
    assert.equal(crossDaemonOnly.daemonRestarted, true);
    assert.deepEqual(h.events, ['stop-daemon', 'write-active', 'start-daemon']);
  });

  void it('aborts with session-changed and recovers daemon if active account changes while stopping on same-account restart', async (t) => {
    const h = setupHarness(t);
    const alphaRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_22222222222222');

    await h.baseStore.write(alphaRaw);
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    await h.service.saveCurrentAccount({ alias: 'beta' });
    await h.service.switchAccount('alpha');

    h.setProcesses([DAEMON_PROC]);
    h.setStopDaemon(async () => {
      await h.baseStore.write(betaRaw);
      return { stopped: true };
    });
    h.events.length = 0;

    await assert.rejects(
      h.service.switchAccount('alpha', { restartDaemon: 'if-running' }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'session-changed',
    );
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, betaRaw), true);
  });

  void it('keeps implicit same-account switch idempotent when foreground sessions run or probe fails', async (t) => {
    const h = setupHarness(t);
    const alphaRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111');
    await h.baseStore.write(alphaRaw);
    await h.service.saveCurrentAccount({ alias: 'alpha' });

    h.setProcesses([DAEMON_PROC, CLI_PROC]);
    h.events.length = 0;
    const withCli = await h.service.switchAccount('alpha', { restartDaemon: 'if-running' });
    assert.equal(withCli.changed, false);
    assert.equal(withCli.daemonRestarted, false);
    assert.deepEqual(withCli.runningProcesses, [DAEMON_PROC, CLI_PROC]);
    assert.deepEqual(h.events, []);

    h.setProcesses([DAEMON_PROC, APP_PROC]);
    const withApp = await h.service.switchAccount('alpha', { restartDaemon: 'if-running' });
    assert.equal(withApp.changed, false);
    assert.equal(withApp.daemonRestarted, false);
    assert.deepEqual(withApp.runningProcesses, [DAEMON_PROC, APP_PROC]);
    assert.deepEqual(h.events, []);

    h.setDetectProcesses(() => Promise.reject(new Error('ps denied')));
    const probeFailed = await h.service.switchAccount('alpha', { restartDaemon: 'if-running' });
    assert.equal(probeFailed.changed, false);
    assert.equal(probeFailed.daemonRestarted, false);
    assert.equal(probeFailed.processProbeFailed, true);
    assert.deepEqual(h.events, []);

    h.setProcesses([DAEMON_PROC, CLI_PROC]);
    await assert.rejects(
      h.service.switchAccount('alpha', { restartDaemon: true }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'process-running',
    );

    const forced = await h.service.switchAccount('alpha', { force: true, restartDaemon: 'if-running' });
    assert.equal(forced.changed, false);
    assert.equal(forced.daemonRestarted, true);
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);
  });
});

void describe('session-exit removeAccount and logoutActiveAccount', () => {
  void it('removes active account with logout and daemon restart atomically, and guards against blocking processes', async (t) => {
    const h = setupHarness(t);
    const alphaRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_22222222222222');

    await h.baseStore.write(alphaRaw);
    const savedAlpha = await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    const savedBeta = await h.service.saveCurrentAccount({ alias: 'beta' });

    h.setProcesses([CLI_PROC]);
    h.events.length = 0;
    const removedInactive = await h.service.removeAccount('alpha', {
      logout: true,
      restartDaemon: 'if-running',
    });
    assert.equal(removedInactive.wasActive, false);
    assert.equal(removedInactive.vaultDeleted, true);
    assert.equal(removedInactive.loggedOut, undefined);
    assert.equal(await h.keyring.get(VAULT_KEYRING_SERVICE, savedAlpha.account.id), null);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, betaRaw), true);
    assert.deepEqual(h.events, []);

    await assert.rejects(
      h.service.removeAccount('beta', { logout: true, restartDaemon: 'if-running' }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'process-running',
    );
    assert.notEqual(await h.keyring.get(VAULT_KEYRING_SERVICE, savedBeta.account.id), null);
    assert.equal((await h.service.listAccounts()).accounts.length, 1);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, betaRaw), true);

    h.setProcesses([DAEMON_PROC]);
    let confirmCalls = 0;
    h.events.length = 0;
    const removedActive = await h.service.removeAccount('beta', {
      logout: true,
      restartDaemon: 'if-running',
      confirmProceed: () => {
        confirmCalls += 1;
        return Promise.resolve(false);
      },
    });
    assert.equal(confirmCalls, 0);
    assert.equal(removedActive.wasActive, true);
    assert.equal(removedActive.vaultDeleted, true);
    assert.equal(removedActive.loggedOut, true);
    assert.equal(removedActive.daemonRestarted, true);
    assert.equal(removedActive.daemonRestartReason, undefined);
    assert.deepEqual(removedActive.runningProcesses, [DAEMON_PROC]);
    assert.equal(await h.keyring.get(VAULT_KEYRING_SERVICE, savedBeta.account.id), null);
    assert.equal((await h.service.listAccounts()).accounts.length, 0);
    assert.equal((await h.baseStore.read()).raw, null);
    assert.deepEqual(h.events, ['stop-daemon', 'delete-active', 'start-daemon']);
  });

  void it('aborts active remove+logout with session-changed and recovers daemon if login switches while stopping', async (t) => {
    const h = setupHarness(t);
    const alphaRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_22222222222222');

    await h.baseStore.write(alphaRaw);
    const savedAlpha = await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    await h.service.saveCurrentAccount({ alias: 'beta' });
    await h.service.switchAccount('alpha');

    h.setProcesses([DAEMON_PROC]);
    h.setStopDaemon(async () => {
      await h.baseStore.write(betaRaw);
      return { stopped: true };
    });
    h.events.length = 0;

    await assert.rejects(
      h.service.removeAccount('alpha', { logout: true, restartDaemon: 'if-running' }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'session-changed',
    );
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);
    assert.notEqual(await h.keyring.get(VAULT_KEYRING_SERVICE, savedAlpha.account.id), null);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, betaRaw), true);
  });

  void it('re-verifies active credential before delete even without stopping processes and defaults daemon restart for active remove+logout', async (t) => {
    const h = setupHarness(t);
    const alphaRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_22222222222222');

    await h.baseStore.write(alphaRaw);
    const savedAlpha = await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    await h.service.saveCurrentAccount({ alias: 'beta' });
    await h.service.switchAccount('alpha');

    await assert.rejects(
      h.service.removeAccount('alpha', {
        logout: true,
        expectedActiveFingerprint: decodeCodexCredentialOffline(betaRaw).payloadFingerprint,
      }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'session-changed',
    );
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, alphaRaw), true);

    h.setDetectProcesses(async () => {
      await h.baseStore.write(betaRaw);
      return [];
    });
    h.events.length = 0;
    await assert.rejects(
      h.service.removeAccount('alpha', { logout: true }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'session-changed',
    );
    assert.deepEqual(h.events, []);
    assert.notEqual(await h.keyring.get(VAULT_KEYRING_SERVICE, savedAlpha.account.id), null);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, betaRaw), true);

    h.setProcesses([DAEMON_PROC]);
    h.events.length = 0;
    const defaultDaemonRemove = await h.service.removeAccount('beta', { logout: true });
    assert.equal(defaultDaemonRemove.loggedOut, true);
    assert.equal(defaultDaemonRemove.daemonRestarted, true);
    assert.deepEqual(h.events, ['stop-daemon', 'delete-active', 'start-daemon']);
  });

  void it('stops daemon before clearing active store on logoutActiveAccount, syncs rotated token, and never stops Codex.app', async (t) => {
    const h = setupHarness(t);
    const alphaV1 = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_v1_1111111111111');
    const alphaV2 = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_v2_2222222222222');

    await h.baseStore.write(alphaV1);
    await h.service.saveCurrentAccount({ alias: 'alpha' });

    h.setProcesses([APP_PROC]);
    await assert.rejects(
      h.service.logoutActiveAccount({ restartApp: true, restartDaemon: 'if-running' }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'process-running',
    );

    h.setProcesses([DAEMON_PROC]);
    h.setStopDaemon(async () => {
      await h.baseStore.write(alphaV2);
      return { stopped: true };
    });
    let confirmCalls = 0;
    h.events.length = 0;

    const out = await h.service.logoutActiveAccount({
      restartDaemon: 'if-running',
      confirmProceed: () => {
        confirmCalls += 1;
        return Promise.resolve(false);
      },
    });
    assert.equal(confirmCalls, 0);
    assert.equal(out.cleared, true);
    assert.equal(out.autoSavedAccount?.payloadFingerprint, decodeCodexCredentialOffline(alphaV2).payloadFingerprint);
    assert.equal(out.daemonRestarted, true);
    assert.equal(out.daemonRestartReason, undefined);
    assert.deepEqual(out.runningProcesses, [DAEMON_PROC]);
    assert.equal((await h.baseStore.read()).raw, null);
    assert.deepEqual(h.events, ['stop-daemon', 'delete-active', 'start-daemon']);

    await h.baseStore.write(alphaV2);
    h.setProcesses([]);
    h.events.length = 0;
    const cleanOut = await h.service.logoutActiveAccount({ restartDaemon: 'if-running' });
    assert.deepEqual(cleanOut, { cleared: true, autoSavedAccount: null });
    assert.deepEqual(h.events, ['delete-active']);
  });
});
