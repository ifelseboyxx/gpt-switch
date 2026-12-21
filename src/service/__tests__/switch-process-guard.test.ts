import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { decodeCodexCredentialOffline } from '../../core/token-codec.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import type { CodexActiveStore, RunningProcessInfo, StopProcessResult } from '../../types.ts';
import { AccountError } from '../account-error.ts';
import { runDoctor } from '../doctor.ts';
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

function setupTwoPhase(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-guard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex');
  const switchHome = path.join(root, 'switch');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const baseStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });

  const events: string[] = [];
  let processes: readonly RunningProcessInfo[] = [];
  let stopAppImpl: (procs: readonly RunningProcessInfo[]) => Promise<StopProcessResult> = () =>
    Promise.resolve({ stopped: true });
  let relaunchAppImpl: () => Promise<{ restarted: boolean; reason?: string }> = () =>
    Promise.resolve({ restarted: true, reason: 'relaunched' });
  let stopDaemonImpl: (procs: readonly RunningProcessInfo[]) => Promise<StopProcessResult> = () =>
    Promise.resolve({ stopped: true });
  let startDaemonImpl: () => Promise<{ restarted: boolean; reason?: string }> = () =>
    Promise.resolve({ restarted: true, reason: 'started' });

  const activeStore: CodexActiveStore = {
    ...baseStore,
    async write(rawSecret: string) {
      events.push('write-active');
      return baseStore.write(rawSecret);
    },
  };

  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    codexHome,
    switchHome,
    platform: 'darwin',
    detectProcesses: () => Promise.resolve(processes),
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
    codexHome,
    switchHome,
    keyring,
    baseStore,
    service,
    events,
    setProcesses: (next: readonly RunningProcessInfo[]) => {
      processes = next;
    },
    setStopApp: (fn: typeof stopAppImpl) => {
      stopAppImpl = fn;
    },
    setRelaunchApp: (fn: typeof relaunchAppImpl) => {
      relaunchAppImpl = fn;
    },
    setStopDaemon: (fn: typeof stopDaemonImpl) => {
      stopDaemonImpl = fn;
    },
    setStartDaemon: (fn: typeof startDaemonImpl) => {
      startDaemonImpl = fn;
    },
  };
}

void describe('two-phase stop-before-write process lifecycle and IDE guards', () => {
  void it('stops App then daemon before writing credentials and starts daemon then App after commit', async (t) => {
    const h = setupTwoPhase(t);
    await h.baseStore.write(makeChatGpt('a@example.com', 'ws-a', 'rt_a_11111111111111111111'));
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(makeChatGpt('b@example.com', 'ws-b', 'rt_b_22222222222222222222'));
    await h.service.saveCurrentAccount({ alias: 'beta' });

    h.setProcesses([
      { pid: 100, kind: 'codex-app', command: '/Applications/Codex.app/Contents/MacOS/Codex' },
      { pid: 200, kind: 'codex-daemon', command: '/Users/dev/.codex/packages/app-server-daemon/bin/codex' },
    ]);
    h.events.length = 0;
    const phases: string[] = [];

    const result = await h.service.switchAccount('alpha', {
      confirmProceed: () => Promise.resolve(true),
      restartApp: true,
      restartDaemon: true,
      onPhase: (phase) => phases.push(phase),
    });

    assert.equal(result.changed, true);
    assert.equal(result.appRestarted, true);
    assert.equal(result.daemonRestarted, true);
    assert.deepEqual(h.events, ['stop-app', 'stop-daemon', 'write-active', 'start-daemon', 'relaunch-app']);
    assert.deepEqual(phases, [
      'checking',
      'stopping-app',
      'stopping-daemon',
      'writing-active',
      'verifying',
      'restarting-daemon',
      'restarting-app',
    ]);
  });

  void it('captures an outgoing token refreshed right before process exit into vault before overwriting', async (t) => {
    const h = setupTwoPhase(t);
    const alphaV1 = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_v1_1111111111111');
    const alphaV2 = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_v2_2222222222222');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_v1_33333333333333');

    await h.baseStore.write(alphaV1);
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    await h.service.saveCurrentAccount({ alias: 'beta' });
    await h.service.switchAccount('alpha');

    h.setProcesses([{ pid: 100, kind: 'codex-app', command: '/Applications/Codex.app/Contents/MacOS/Codex' }]);
    h.setStopApp(async () => {
      await h.baseStore.write(alphaV2);
      return { stopped: true };
    });

    const swToBeta = await h.service.switchAccount('beta', {
      confirmProceed: () => Promise.resolve(true),
      restartApp: true,
    });
    assert.equal(swToBeta.changed, true);
    assert.equal(swToBeta.autoSavedPrevious, true);
    assert.equal(
      swToBeta.previousAccount?.payloadFingerprint,
      decodeCodexCredentialOffline(alphaV2).payloadFingerprint,
    );

    h.setProcesses([]);
    await h.service.switchAccount('alpha');
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, alphaV2), true);
  });

  void it('aborts with session-changed if a different account logs in while stopping processes', async (t) => {
    const h = setupTwoPhase(t);
    const alphaRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111111');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_22222222222222222');
    const carolRaw = makeChatGpt('c@example.com', 'ws-c', 'rt_carol_3333333333333333');

    await h.baseStore.write(alphaRaw);
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    await h.service.saveCurrentAccount({ alias: 'beta' });
    await h.service.switchAccount('alpha');

    h.setProcesses([{ pid: 100, kind: 'codex-app', command: '/Applications/Codex.app/Contents/MacOS/Codex' }]);
    h.setStopApp(async () => {
      await h.baseStore.write(carolRaw);
      return { stopped: true };
    });

    let caught: unknown;
    try {
      await h.service.switchAccount('beta', { confirmProceed: () => Promise.resolve(true), restartApp: true });
    } catch (err: unknown) {
      caught = err;
    }
    assert.equal(caught instanceof AccountError, true);
    assert.equal(caught instanceof AccountError && caught.issue.code, 'session-changed');
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, carolRaw), true);
  });

  void it('aborts before writing on stop failure without --force, proceeds with warning on --force, and keeps switch on start failure', async (t) => {
    const h = setupTwoPhase(t);
    const alphaRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111111');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_22222222222222222');

    await h.baseStore.write(alphaRaw);
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    await h.service.saveCurrentAccount({ alias: 'beta' });

    h.setProcesses([{ pid: 100, kind: 'codex-app', command: '/Applications/Codex.app/Contents/MacOS/Codex' }]);
    h.setStopApp(() => Promise.resolve({ stopped: false, reason: 'App refused to quit.' }));
    h.events.length = 0;

    let stopErr: unknown;
    try {
      await h.service.switchAccount('alpha', { confirmProceed: () => Promise.resolve(true), restartApp: true });
    } catch (err: unknown) {
      stopErr = err;
    }
    assert.equal(stopErr instanceof AccountError, true);
    assert.deepEqual(stopErr instanceof AccountError ? stopErr.issue : null, {
      code: 'process-stop-failed',
      target: 'app',
      detail: 'App refused to quit.',
    });
    assert.deepEqual(h.events, ['stop-app']);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, betaRaw), true);

    h.events.length = 0;
    const forced = await h.service.switchAccount('alpha', { force: true, restartApp: true });
    assert.equal(forced.changed, true);
    assert.equal(forced.appRestarted, false);
    assert.match(forced.appRestartReason ?? '', /App refused to quit/);
    assert.deepEqual(h.events, ['stop-app', 'write-active']);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, alphaRaw), true);

    h.setProcesses([{ pid: 200, kind: 'codex-daemon', command: 'codex' }]);
    h.setStopDaemon(() => Promise.resolve({ stopped: true }));
    h.setStartDaemon(() => Promise.resolve({ restarted: false, reason: 'Failed to start Codex daemon (ENOENT).' }));
    h.events.length = 0;

    const startFailed = await h.service.switchAccount('beta', {
      confirmProceed: () => Promise.resolve(true),
      restartDaemon: true,
    });
    assert.equal(startFailed.changed, true);
    assert.equal(startFailed.daemonRestarted, false);
    assert.match(startFailed.daemonRestartReason ?? '', /ENOENT/);
    assert.deepEqual(h.events, ['stop-daemon', 'write-active', 'start-daemon']);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, betaRaw), true);
  });

  void it('blocks switch and reports host and PID in doctor when codex-ide is running', async (t) => {
    const h = setupTwoPhase(t);
    await h.baseStore.write(makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111111'));
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(makeChatGpt('b@example.com', 'ws-b', 'rt_beta_22222222222222222'));
    await h.service.saveCurrentAccount({ alias: 'beta' });

    const ideProc: RunningProcessInfo = {
      pid: 7788,
      kind: 'codex-ide',
      host: 'Cursor',
      command: '/Users/dev/.cursor/extensions/openai.chatgpt-1.0/bin/macos-aarch64/codex',
    };
    h.setProcesses([ideProc]);

    let blocked: unknown;
    try {
      await h.service.switchAccount('alpha');
    } catch (err: unknown) {
      blocked = err;
    }
    assert.equal(blocked instanceof AccountError, true);
    assert.equal(blocked instanceof AccountError && blocked.issue.code, 'process-running');
    assert.match(blocked instanceof Error ? blocked.message : '', /codex-ide \[Cursor\] \(pid 7788\)/);

    const report = await runDoctor({
      keyring: h.keyring,
      activeStore: h.baseStore,
      codexHome: h.codexHome,
      switchHome: h.switchHome,
      platform: 'darwin',
      nodeVersion: '24.0.0',
      detectProcesses: () => Promise.resolve([ideProc]),
    });
    const procCheck = report.checks.find((c) => c.id === 'running-processes');
    assert.equal(procCheck?.severity, 'warn');
    assert.match(procCheck?.detail ?? '', /codex-ide \[Cursor\] \(pid 7788\)/);
  });

  void it('recovers stopped Codex.app when daemon stop or post-stop verification aborts', async (t) => {
    const h = setupTwoPhase(t);
    const alphaRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111111');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_2222222222222222');
    const carolRaw = makeChatGpt('c@example.com', 'ws-c', 'rt_carol_3333333333333333');

    await h.baseStore.write(alphaRaw);
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    await h.service.saveCurrentAccount({ alias: 'beta' });

    h.setProcesses([
      { pid: 100, kind: 'codex-app', command: '/Applications/Codex.app/Contents/MacOS/Codex' },
      { pid: 200, kind: 'codex-daemon', command: 'codex' },
    ]);
    h.setStopDaemon(() => Promise.resolve({ stopped: false, reason: 'daemon hung' }));
    h.events.length = 0;

    let daemonFailErr: unknown;
    try {
      await h.service.switchAccount('alpha', {
        confirmProceed: () => Promise.resolve(true),
        restartApp: true,
        restartDaemon: true,
      });
    } catch (err: unknown) {
      daemonFailErr = err;
    }
    assert.equal(daemonFailErr instanceof AccountError, true);
    assert.equal(daemonFailErr instanceof AccountError && daemonFailErr.issue.code, 'process-stop-failed');
    assert.equal(daemonFailErr instanceof AccountError ? daemonFailErr.unrecoveredProcesses : null, undefined);
    assert.deepEqual(h.events, ['stop-app', 'stop-daemon', 'relaunch-app']);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, betaRaw), true);

    h.setRelaunchApp(() => Promise.resolve({ restarted: false, reason: 'reopen manually' }));
    h.events.length = 0;
    let unrecoveredErr: unknown;
    try {
      await h.service.switchAccount('alpha', {
        confirmProceed: () => Promise.resolve(true),
        restartApp: true,
        restartDaemon: true,
      });
    } catch (err: unknown) {
      unrecoveredErr = err;
    }
    assert.equal(unrecoveredErr instanceof AccountError, true);
    assert.deepEqual(unrecoveredErr instanceof AccountError ? unrecoveredErr.unrecoveredProcesses : null, ['app']);
    assert.match(unrecoveredErr instanceof Error ? unrecoveredErr.message : '', /Codex\.app was stopped/);

    h.setRelaunchApp(() => Promise.resolve({ restarted: true, reason: 'relaunched' }));
    h.setStopDaemon(() => Promise.resolve({ stopped: true }));
    h.setProcesses([{ pid: 100, kind: 'codex-app', command: '/Applications/Codex.app/Contents/MacOS/Codex' }]);
    h.setStopApp(async () => {
      await h.baseStore.write(carolRaw);
      return { stopped: true };
    });
    h.events.length = 0;
    await assert.rejects(
      h.service.switchAccount('alpha', { confirmProceed: () => Promise.resolve(true), restartApp: true }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'session-changed',
    );
    assert.deepEqual(h.events, ['stop-app', 'relaunch-app']);
  });

  void it('allows non-TTY restart flags when all running processes are managed and stops daemon for add', async (t) => {
    const h = setupTwoPhase(t);
    const alphaRaw = makeChatGpt('a@example.com', 'ws-a', 'rt_alpha_1111111111111111');
    const betaRaw = makeChatGpt('b@example.com', 'ws-b', 'rt_beta_2222222222222222');
    const carolRaw = makeChatGpt('c@example.com', 'ws-c', 'rt_carol_3333333333333333');

    await h.baseStore.write(alphaRaw);
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.baseStore.write(betaRaw);
    await h.service.saveCurrentAccount({ alias: 'beta' });

    const daemon = { pid: 200, kind: 'codex-daemon', command: 'codex' } as const;
    const cli = { pid: 300, kind: 'codex-cli', command: 'codex' } as const;

    h.setProcesses([daemon, cli]);
    await assert.rejects(
      h.service.switchAccount('alpha', { restartDaemon: true }),
      (err: unknown) =>
        err instanceof AccountError &&
        err.issue.code === 'process-running' &&
        err.issue.canRestartDaemon !== true &&
        !/--restart-daemon/.test(err.message),
    );

    h.setProcesses([daemon]);
    h.events.length = 0;
    const nonTtyManaged = await h.service.switchAccount('alpha', { restartDaemon: true });
    assert.equal(nonTtyManaged.changed, true);
    assert.equal(nonTtyManaged.daemonRestarted, true);
    assert.deepEqual(h.events, ['stop-daemon', 'write-active', 'start-daemon']);

    h.setStopDaemon(() => Promise.resolve({ stopped: false, reason: 'daemon refused stop' }));
    h.events.length = 0;
    await assert.rejects(
      h.service.switchAccount('beta', { restartDaemon: true }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'process-stop-failed',
    );
    assert.deepEqual(h.events, ['stop-daemon']);
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, alphaRaw), true);

    await assert.rejects(
      h.service.prepareAddAccount({ restartDaemon: true }),
      (err: unknown) => err instanceof AccountError && err.issue.code === 'process-stop-failed',
    );
    assert.equal(sameCanonicalCredential((await h.baseStore.read()).raw, alphaRaw), true);

    h.setStopDaemon(() => Promise.resolve({ stopped: true }));
    h.events.length = 0;
    const prepared = await h.service.prepareAddAccount({ restartDaemon: true });
    assert.equal(prepared.stoppedDaemon, true);
    assert.equal((await h.baseStore.read()).raw, null);
    assert.deepEqual(h.events, ['stop-daemon']);
    assert.equal(await h.service.rollbackAddAccount(prepared), true);
    assert.deepEqual(h.events, ['stop-daemon', 'write-active', 'start-daemon']);

    h.events.length = 0;
    const preparedComplete = await h.service.prepareAddAccount({ restartDaemon: true });
    await h.baseStore.write(carolRaw);
    await h.service.completeAddAccount(preparedComplete, { alias: 'carol' });
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);
  });
});
