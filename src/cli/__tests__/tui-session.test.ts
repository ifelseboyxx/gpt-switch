import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { VAULT_KEYRING_SERVICE } from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { AccountSwitcherService, CliLocale, RunningProcessInfo, SwitcherServiceDeps } from '../../types.ts';
import { runInteractiveTui } from '../tui.ts';
import { makeFakeTtyStreams, makeTestChatGptSecret } from './tty.ts';

type ReadQuota = NonNullable<SwitcherServiceDeps['readQuota']>;

interface Session {
  readonly service: AccountSwitcherService;
  readonly stdin: NodeJS.ReadStream;
  readonly stdout: NodeJS.WriteStream;
  readonly signIn: (name: string, planType?: string) => Promise<void>;
  readonly resize: (columns: number, rows: number) => string;
  readonly deleteBackup: (id: string) => Promise<boolean>;
  readonly start: (locale?: CliLocale, readQuota?: ReadQuota) => Promise<string>;
  readonly press: (key: string) => Promise<string>;
  readonly nextFrame: () => Promise<string>;
  readonly openDesktop: () => void;
  readonly openCli: () => void;
  readonly openIde: () => void;
  readonly clearProcesses: () => void;
  readonly quit: (key?: string) => Promise<number>;
}

async function withSession(check: (session: Session) => Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-tui-session-'));
  const codexHome = path.join(root, 'codex');
  const switchHome = path.join(root, 'switch');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
  let runningProcesses: readonly RunningProcessInfo[] = [];
  let quotaImpl: ReadQuota = () => Promise.reject(new Error('quota not stubbed'));

  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    codexHome,
    switchHome,
    platform: 'darwin',
    detectProcesses: () => Promise.resolve(runningProcesses),
    restartDesktopApp: () => Promise.resolve({ restarted: false, reason: 'Reopen Codex manually.' }),
    readQuota: (...args) => quotaImpl(...args),
  });
  const { input, output, stdin, stdout } = makeFakeTtyStreams();
  let running: Promise<number> | undefined;
  let frame = '';
  output.on('data', (chunk: Buffer) => {
    frame = chunk.toString('utf8');
  });

  try {
    await check({
      service,
      stdin,
      stdout,
      openDesktop() {
        runningProcesses = [{ kind: 'codex-app', pid: 123, command: 'Codex' }];
      },
      openCli() {
        runningProcesses = [{ kind: 'codex-cli', pid: 456, command: 'codex' }];
      },
      openIde() {
        runningProcesses = [{ kind: 'codex-ide', host: 'Cursor', pid: 789, command: 'codex' }];
      },
      clearProcesses() {
        runningProcesses = [];
      },
      signIn: async (name, planType) => {
        await activeStore.write(makeTestChatGptSecret(`${name}@example.com`, { accountId: `ws-${name}`, planType }));
      },
      resize(columns, rows) {
        Object.assign(stdout, { columns, rows });
        stdout.emit('resize');
        return frame;
      },
      deleteBackup: (id) => keyring.delete(VAULT_KEYRING_SERVICE, id),
      async start(locale = 'en', readQuota) {
        if (readQuota !== undefined) quotaImpl = readQuota;
        running = runInteractiveTui(service, { stdin, stdout, color: false, locale });
        await setImmediate();
        return frame;
      },
      async press(key) {
        input.write(key);
        await setImmediate();
        return frame;
      },
      async nextFrame() {
        await once(output, 'data', { signal: AbortSignal.timeout(5000) });
        return frame;
      },
      async quit(key = 'q') {
        const task = running;
        running = undefined;
        input.write(key);
        return task !== undefined ? await task : 0;
      },
    });
  } finally {
    if (running !== undefined) {
      input.write('\u0003');
      await running;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

void describe('Interactive TUI session workflows', () => {
  void it('navigates with arrows/jk/1-9, switches, undoes across renames, and renames/removes cleanly', () =>
    withSession(async ({ signIn, service, start, press }) => {
      await signIn('alice', 'pro');
      await service.saveCurrentAccount({ alias: 'work' });
      await signIn('bob', 'plus');
      await service.saveCurrentAccount({ alias: 'personal' });

      const initial = await start();
      assert.match(initial, /›.*personal/);
      assert.match(await press('k'), /›.*work/);
      assert.match(await press('j'), /›.*personal/);
      assert.match(await press('1'), /›.*work/);

      const switched = await press('\r');
      assert.match(switched, /Switched personal -> work/);
      assert.match(switched, /Switch back to personal/);
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'work');

      await press('2');
      assert.match(await press('r'), /Rename "personal"/);
      await press('\u0015');
      await press('home');
      await press('\r');
      assert.equal((await service.listAccounts()).accounts[1]?.alias, 'home');

      await press('u');
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'home');

      await press('1');
      assert.match(await press('d'), /Remove "work/);
      await press('y');
      assert.deepEqual(
        (await service.listAccounts()).accounts.map((a) => a.alias),
        ['home'],
      );
    }));

  void it('saves an external codex login on [s] without manual refresh', () =>
    withSession(async ({ signIn, service, start, press }) => {
      assert.match(await start(), /codex login/);
      await signIn('first', 'plus');
      assert.match(await press('s'), /Save <first@example\.com \[plus\]>/);
      await press('\r');
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'first');
    }));

  void it('protects unsaved sessions and running Codex.app/CLI/IDE processes with re-check and force drawers', () =>
    withSession(async ({ signIn, service, start, press, openDesktop, openCli, openIde, clearProcesses, quit }) => {
      await signIn('work');
      await service.saveCurrentAccount({ alias: 'work' });
      await signIn('unsaved');
      await start();

      const unsavedModal = await press('\r');
      assert.match(unsavedModal, /unsaved@example\.com -> work/);
      assert.match(unsavedModal, /\[d\] Discard & switch/);
      await press('\u001b');
      assert.equal((await service.getCurrentStatus()).unsaved, true);
      await press('\r');
      await press('\r');
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'work');
      assert.ok((await service.listAccounts()).accounts.some((a) => a.alias === 'unsaved'));
      await quit('q');

      await signIn('personal');
      await service.saveCurrentAccount({ alias: 'personal' });
      openDesktop();
      await start();
      await press('1');
      const appPrompt = await press('\r');
      assert.match(appPrompt, /Codex\.app \(pid 123\)/);
      assert.match(appPrompt, /\[Enter\] Close App & switch/);
      assert.match(appPrompt, /\[f\] Force switch/);
      const forcedOnly = await press('f');
      assert.doesNotMatch(forcedOnly, /Reopen Codex manually/);
      await press('3');
      await press('\r');
      const appSwitched = await press('\r');
      assert.match(appSwitched, /Switched work -> personal/);
      assert.match(appSwitched, /Reopen Codex manually/);
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'personal');

      openIde();
      await press('1');
      const idePrompt = await press('\r');
      assert.match(idePrompt, /Cursor Codex \(pid 789\)/);
      assert.match(idePrompt, /\[Enter\] Re-check/);
      assert.match(idePrompt, /\[f\] Force switch/);
      assert.match(await press('\r'), /Cursor Codex \(pid 789\)/);
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'personal');
      clearProcesses();
      assert.match(await press('\r'), /Switched personal -> work/);
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'work');

      openCli();
      const addPrompt = await press('a');
      assert.match(addPrompt, /Codex CLI \(pid 456\)/);
      assert.match(addPrompt, /\[Enter\] Re-check/);
      assert.match(addPrompt, /\[f\] Continue anyway/);
      assert.match(await press('\r'), /Codex CLI \(pid 456\)/);
      clearProcesses();
      assert.match(await press('\r'), /2\/3/);
      await press('\u001b');
    }));

  void it('runs 3-step guided add and handles Esc rollback vs keeping a new login', () =>
    withSession(async ({ signIn, service, start, press, nextFrame }) => {
      await signIn('first');
      await service.saveCurrentAccount({ alias: 'first' });
      await start();

      const waiting = await press('a');
      assert.match(waiting, /2\/3/);
      assert.match(waiting, /codex login/);
      assert.match(await press('\u001b'), /restored "first"/i);
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'first');

      await press('a');
      await signIn('second', 'pro');
      const detected = await nextFrame();
      assert.match(detected, /3\/3.*Detected <second@example\.com \[pro\]>/);
      const cancelled = await press('\u001b');
      assert.match(cancelled, /Kept the new login unsaved/i);
      assert.equal((await service.getCurrentStatus()).credential?.email, 'second@example.com');

      assert.match(await press('a'), /Save as "second" & add/);
      await press('\r');
      await signIn('third');
      assert.match(await nextFrame(), /3\/3.*Detected <third@example\.com>/);
      await press('team-3');
      await press('\r');
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'team-3');
    }));

  void it('blocks destructive confirmations in narrow terminals and cleans up all listeners on quit and Ctrl+C', () =>
    withSession(async ({ signIn, service, stdin, stdout, start, press, resize, quit }) => {
      for (let i = 1; i <= 9; i += 1) {
        await signIn(`user${i}`);
        await service.saveCurrentAccount({ alias: `user${i}` });
      }
      resize(80, 12);
      const initial = await start('zh');
      assert.match(initial, /›.*user9/);
      await press('d');
      resize(28, 4);
      await press('y');
      assert.equal((await service.listAccounts()).accounts.length, 9);
      resize(80, 12);
      await press('\u001b');

      assert.equal(await quit('q'), 0);
      assert.equal(stdin.listenerCount('data'), 0);
      assert.equal(stdout.listenerCount('resize'), 0);
      assert.equal(stdin.isRaw, false);

      await start('en');
      assert.equal(stdin.listenerCount('data'), 1);
      assert.equal(stdout.listenerCount('resize'), 1);
      assert.equal(await quit('\u0003'), 0);
      assert.equal(stdin.listenerCount('data'), 0);
      assert.equal(stdout.listenerCount('resize'), 0);
      assert.equal(stdin.isRaw, false);
    }));

  void it('keeps missing backup recovery commands copyable and actionable in Chinese', () =>
    withSession(async ({ signIn, service, start, press, resize, deleteBackup }) => {
      await signIn('work');
      const saved = await service.saveCurrentAccount({ alias: 'work' });
      await deleteBackup(saved.account.id);
      await signIn('personal');
      await service.saveCurrentAccount({ alias: 'personal' });
      resize(48, 12);
      await start('zh');
      await press('1');
      const failed = await press('\r');
      assert.match(failed, /找不到.*work.*备份/);
      assert.match(failed, /gpt-switch save/);
    }));
});

void describe('Account context and reversible actions', () => {
  void it('refreshes an externally changed login without switching back or retaining old hints', () =>
    withSession(async ({ signIn, service, start, press }) => {
      await signIn('personal');
      await service.saveCurrentAccount({ alias: 'personal' });
      await signIn('work');
      await service.saveCurrentAccount({ alias: 'work' });
      await start();
      await signIn('personal');
      const refreshed = await press('\r');
      assert.match(refreshed, /● personal/);
      assert.doesNotMatch(refreshed, /● work/);
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'personal');
      assert.doesNotMatch(await press('2'), /refreshed/i);
    }));

  void it('keeps the input open for corrections and hides private details on Escape', () =>
    withSession(async ({ signIn, service, start, press }) => {
      await signIn('personal');
      await service.saveCurrentAccount({ alias: 'home' });
      assert.doesNotMatch(await start(), /personal@example/);
      assert.match(await press('i'), /personal@example/);
      assert.doesNotMatch(await press('\u001b'), /personal@example/);
      await press('r');
      await press('\u0015');
      await press('name!');
      assert.match(await press('\r'), /name!/);
      await press('\u007f');
      await press('\r');
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'name');
    }));

  void it('preserves the selected account through failure and cancels an in-flight retry on switch back', () =>
    withSession(async ({ signIn, service, start, press, nextFrame }) => {
      await signIn('work');
      await service.saveCurrentAccount({ alias: 'work' });
      await signIn('home');
      await service.saveCurrentAccount({ alias: 'home' });
      const calls: AbortSignal[] = [];
      const initial = await start('en', async (_credential, _home, _env, signal) => {
        calls.push(signal);
        if (calls.length === 1) throw new Error('private error text');
        await once(signal, 'abort');
        return [{ minutes: 300, remainingPercent: 99, resetsAtMs: null }];
      });
      assert.match(initial, /Switch back to work/);
      let failed = await press('g');
      while (!/Quota unavailable/.test(failed)) failed = await nextFrame();
      assert.match(failed, /Quota unavailable/);
      assert.doesNotMatch(failed, /private error text/);
      assert.match(await press('g'), /Checking quota/);
      const switched = await press('u');
      assert.ok(calls[1]?.aborted);
      assert.match(switched, /● work/);
      assert.doesNotMatch(switched, /99%/);
    }));

  void it('refreshes quota on g, cancels on Esc and keeps the result on the queried account', () =>
    withSession(async ({ signIn, service, start, press, nextFrame }) => {
      await signIn('first');
      await service.saveCurrentAccount({ alias: 'first' });
      await signIn('second');
      await service.saveCurrentAccount({ alias: 'second' });
      const queries: AbortSignal[] = [];
      const window = { minutes: 300, remainingPercent: 62, resetsAtMs: null };
      let finish: () => void = () => assert.fail('missing pending request');
      const initial = await start('zh', async (credential, _home, _env, signal) => {
        assert.equal(credential.email, 'second@example.com');
        queries.push(signal);
        if (queries.length !== 2)
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        return [window];
      });
      assert.match(initial, /\[g\] 额度/);
      await press('1');
      assert.equal(queries.length, 0);
      assert.match(await press('g'), /正在由 Codex 查询额度/);
      assert.match(await press('\u001b'), /\[g\] 额度/);
      assert.ok(queries[0]?.aborted);
      finish();
      let shown = await press('g');
      while (!/额度\s+5h 62%/.test(shown)) shown = await nextFrame();
      assert.match(shown, /second[^\n]*62%/);

      await signIn('first');
      let frame = await press('\r');
      while (!/● first/.test(frame)) frame = await nextFrame();
      assert.doesNotMatch(frame, /额度\s+5h 62%/);
      assert.match(frame, /second[^\n]*62%/);
    }));

  void it('skips stale restart warnings when App/daemon exits before Enter and stops lone daemon on add', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-tui-twophase-'));
    try {
      const codexHome = path.join(root, 'codex');
      const switchHome = path.join(root, 'switch');
      fs.mkdirSync(codexHome, { recursive: true });
      const keyring = createMemoryKeyring();
      const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
      const events: string[] = [];
      let procs: readonly RunningProcessInfo[] = [
        { kind: 'codex-app', pid: 10, command: 'Codex' },
        { kind: 'codex-daemon', pid: 20, command: 'codex' },
      ];
      let stopDaemonOk = true;
      const service = createAccountSwitcherService({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        platform: 'darwin',
        detectProcesses: () => Promise.resolve(procs),
        stopDesktopApp: () => {
          events.push('stop-app');
          return Promise.resolve({ stopped: true });
        },
        relaunchDesktopApp: () => {
          events.push('relaunch-app');
          return Promise.resolve({ restarted: true });
        },
        stopDaemon: () => {
          events.push('stop-daemon');
          return Promise.resolve(stopDaemonOk ? { stopped: true } : { stopped: false, reason: 'stop hung' });
        },
        startDaemon: () => {
          events.push('start-daemon');
          return Promise.resolve({ restarted: true });
        },
      });
      await activeStore.write(makeTestChatGptSecret('first@example.com', { accountId: 'ws-1' }));
      await service.saveCurrentAccount({ alias: 'first' });
      await activeStore.write(makeTestChatGptSecret('second@example.com', { accountId: 'ws-2' }));
      await service.saveCurrentAccount({ alias: 'second' });

      const { input, output, stdin, stdout } = makeFakeTtyStreams();
      let frame = '';
      output.on('data', (c: Buffer) => {
        frame = c.toString('utf8');
      });
      const session = runInteractiveTui(service, { stdin, stdout, color: false, locale: 'en' });
      const press = async (key: string) => {
        input.write(key);
        await setImmediate();
        return frame;
      };
      try {
        await setImmediate();
        await press('1');
        assert.match(await press('\r'), /Close App\/daemon & switch/);
        procs = [];
        const switched = await press('\r');
        assert.match(switched, /✓ Switched second -> first/);
        assert.doesNotMatch(switched, /No running|Open Codex manually|!/);
        assert.deepEqual(events, []);

        procs = [{ kind: 'codex-daemon', pid: 20, command: 'codex' }];
        stopDaemonOk = false;
        const addFailed = await press('a');
        assert.match(addFailed, /stop hung/);
        assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'first');

        stopDaemonOk = true;
        events.length = 0;
        const waiting = await press('a');
        assert.match(waiting, /2\/3/);
        assert.deepEqual(events, ['stop-daemon']);
        assert.match(await press('\u001b'), /restored "first"/i);
        assert.deepEqual(events, ['stop-daemon', 'start-daemon']);
      } finally {
        input.write('\u0003');
        await session;
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
