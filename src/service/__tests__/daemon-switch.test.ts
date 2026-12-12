import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import type { RunningProcessInfo } from '../../types.ts';
import { AccountError } from '../account-error.ts';
import { runDoctor } from '../doctor.ts';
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
        'https://api.openai.com/auth': { chatgpt_plan_type: 'plus', chatgpt_account_id: accountId },
      }),
      access_token: makeJwt({ exp: 1_780_003_600 }),
      refresh_token: refreshToken,
      account_id: accountId,
    },
  });
}

void describe('Codex managed daemon switch and doctor integration', () => {
  void it('guards running codex-daemon, restarts on opt-in, and preserves switch on restart failure', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-daemon-svc-'));
    try {
      const codexHome = path.join(root, 'codex');
      const switchHome = path.join(root, 'switch');
      fs.mkdirSync(codexHome, { recursive: true });
      const keyring = createMemoryKeyring();
      const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
      let processes: readonly RunningProcessInfo[] = [];
      let daemonRestartOutcome: { restarted: boolean; reason?: string } | Error = {
        restarted: true,
        reason: 'Restarted Codex daemon.',
      };
      let daemonRestartCalls = 0;

      const service = createAccountSwitcherService({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        platform: 'darwin',
        detectProcesses: () => Promise.resolve(processes),
        restartDaemon: () => {
          daemonRestartCalls += 1;
          if (daemonRestartOutcome instanceof Error) return Promise.reject(daemonRestartOutcome);
          return Promise.resolve(daemonRestartOutcome);
        },
      });

      await activeStore.write(makeChatGpt('a@example.com', 'ws-a', 'rt_a_11111111111111111111'));
      await service.saveCurrentAccount({ alias: 'personal' });
      await activeStore.write(makeChatGpt('b@example.com', 'ws-b', 'rt_b_22222222222222222222'));
      await service.saveCurrentAccount({ alias: 'day25' });

      processes = [
        { pid: 14740, kind: 'codex-daemon', command: '/Users/dev/.codex/packages/app-server-daemon/bin/codex' },
      ];
      let blocked: unknown;
      try {
        await service.switchAccount('personal');
      } catch (err: unknown) {
        blocked = err;
      }
      assert.equal(blocked instanceof AccountError, true);
      assert.equal(blocked instanceof AccountError && blocked.issue.code, 'process-running');
      assert.match(blocked instanceof Error ? blocked.message : '', /--restart-daemon/);

      const phases: string[] = [];
      const switched = await service.switchAccount('personal', {
        force: true,
        restartDaemon: true,
        onPhase: (p) => phases.push(p),
      });
      assert.equal(switched.changed, true);
      assert.equal(switched.daemonRestarted, true);
      assert.equal(switched.daemonRestartReason, undefined);
      assert.equal(daemonRestartCalls, 1);
      assert.equal(phases.includes('restarting-daemon'), true);

      daemonRestartOutcome = new Error('daemon socket timeout');
      const switchedWithWarn = await service.switchAccount('day25', { force: true, restartDaemon: true });
      assert.equal(switchedWithWarn.changed, true);
      assert.equal(switchedWithWarn.daemonRestarted, false);
      assert.match(switchedWithWarn.daemonRestartReason ?? '', /daemon socket timeout/);
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'day25');

      processes = [];
      const noDaemon = await service.switchAccount('personal', { force: true, restartDaemon: true });
      assert.equal(noDaemon.daemonRestarted, false);
      assert.match(noDaemon.daemonRestartReason ?? '', /No running Codex daemon/i);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  void it('warns about codex-daemon with restart instruction in runDoctor', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-daemon-doc-'));
    try {
      const codexHome = path.join(root, 'codex');
      const switchHome = path.join(root, 'switch');
      fs.mkdirSync(codexHome, { recursive: true });
      const keyring = createMemoryKeyring();
      const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
      const report = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        platform: 'darwin',
        nodeVersion: '24.0.0',
        detectProcesses: () =>
          Promise.resolve([
            { pid: 14740, kind: 'codex-daemon', command: '/Users/dev/.codex/packages/app-server-daemon/bin/codex' },
          ]),
      });
      assert.equal(report.ok, true);
      const check = report.checks.find((c) => c.id === 'running-processes');
      assert.equal(check?.severity, 'warn');
      assert.match(check?.detail ?? '', /codex-daemon \(pid 14740\)/);
      assert.match(check?.detail ?? '', /codex app-server daemon restart/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
