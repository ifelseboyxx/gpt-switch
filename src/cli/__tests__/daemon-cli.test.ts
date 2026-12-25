import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { AccountRecord, ListAccountsResult, RunningProcessInfo } from '../../types.ts';
import { parseCliArgs } from '../args.ts';
import { runCli } from '../main.ts';
import { renderTuiFrame, type TuiViewState } from '../tui-view.ts';
import { runInteractiveTui } from '../tui.ts';
import { stripAnsi, visibleLength } from '../ui-tokens.ts';
import { makeFakeTtyStreams, makeTestChatGptSecret, runWithTtyWatchdog } from './tty.ts';

function setupCli(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-daemon-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex');
  const switchHome = path.join(root, 'switch');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
  let processes: readonly RunningProcessInfo[] | Error = [];
  let appRestarts = 0;
  let daemonRestarts = 0;
  let daemonResult: { restarted: boolean; reason?: string } = { restarted: true, reason: 'Restarted Codex daemon.' };

  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    codexHome,
    switchHome,
    platform: 'darwin',
    detectProcesses: () => (processes instanceof Error ? Promise.reject(processes) : Promise.resolve(processes)),
    restartDesktopApp: () => {
      appRestarts += 1;
      return Promise.resolve({ restarted: true, reason: 'restarted' });
    },
    restartDaemon: () => {
      daemonRestarts += 1;
      return Promise.resolve(daemonResult);
    },
  });

  const run = async (argv: readonly string[]) => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const out: string[] = [];
    const err: string[] = [];
    stdout.on('data', (c: Buffer) => out.push(c.toString('utf8')));
    stderr.on('data', (c: Buffer) => err.push(c.toString('utf8')));
    const code = await runCli(argv, {
      stdout,
      stderr,
      isTTY: false,
      env: { CODEX_HOME: codexHome, GPT_SWITCH_HOME: switchHome, LC_ALL: 'C' },
      keyring,
      activeStore,
      service,
    });
    return { code, stdout: out.join(''), stderr: err.join('') };
  };

  return {
    activeStore,
    service,
    run,
    setProcesses: (next: readonly RunningProcessInfo[] | Error) => {
      processes = next;
    },
    setDaemonResult: (next: { restarted: boolean; reason?: string }) => {
      daemonResult = next;
    },
    counts: () => ({ appRestarts, daemonRestarts }),
  };
}

void describe('Codex daemon CLI flags, output, and TUI restart flow', () => {
  void it('parses --restart-daemon and --no-restart-daemon for supported commands and rejects invalid combos', () => {
    assert.equal(parseCliArgs([]).restartDaemon, false);
    assert.equal(parseCliArgs([]).noRestartDaemon, false);
    const parsed = parseCliArgs(['use', 'work', '--force', '--restart-daemon']);
    assert.equal(parsed.command, 'use');
    assert.equal(parsed.restartDaemon, true);
    assert.equal(parseCliArgs(['-', '--restart-daemon']).restartDaemon, true);
    assert.equal(parseCliArgs(['logout', '--restart-daemon']).restartDaemon, true);
    assert.equal(parseCliArgs(['add', '--restart-daemon']).restartDaemon, true);
    assert.equal(parseCliArgs(['use', 'work', '--no-restart-daemon']).noRestartDaemon, true);
    assert.throws(() => parseCliArgs(['list', '--restart-daemon']), /--restart-daemon requires/);
    assert.throws(() => parseCliArgs(['remove', 'work', '--restart-daemon']), /--restart-daemon requires/);
  });

  void it('auto-restarts lone daemon by default, respects --no-restart-daemon, and reports fallback hints', async (t) => {
    const h = setupCli(t);
    await h.activeStore.write(makeTestChatGptSecret('personal@example.com', { accountId: 'ws-p' }));
    await h.service.saveCurrentAccount({ alias: 'personal' });
    await h.activeStore.write(makeTestChatGptSecret('day25@example.com', { accountId: 'ws-d' }));
    await h.service.saveCurrentAccount({ alias: 'day25' });

    assert.match((await h.run(['--help'])).stdout, /--restart-daemon/);
    assert.match((await h.run(['--help'])).stdout, /--no-restart-daemon/);
    assert.match((await h.run(['--help', '--lang', 'zh'])).stdout, /--restart-daemon/);

    h.setProcesses([
      { pid: 14740, kind: 'codex-daemon', command: '/Users/dev/.codex/packages/app-server-daemon/bin/codex' },
    ]);
    const daemonOnlyAutoZh = await h.run(['use', 'personal', '--lang', 'zh']);
    assert.equal(daemonOnlyAutoZh.code, 0, daemonOnlyAutoZh.stderr);
    assert.match(daemonOnlyAutoZh.stdout, /已重启 Codex daemon/);

    const daemonOnlyOptOutZh = await h.run(['use', 'day25', '--no-restart-daemon', '--lang', 'zh']);
    assert.equal(daemonOnlyOptOutZh.code, 1);
    assert.match(daemonOnlyOptOutZh.stderr, /codex-daemon/);
    assert.match(daemonOnlyOptOutZh.stderr, /--no-restart-daemon/);
    assert.match(daemonOnlyOptOutZh.stderr, /--force/);
    assert.doesNotMatch(daemonOnlyOptOutZh.stderr, /--restart-daemon/);

    const daemonOnlyOptOutEn = await h.run(['use', 'day25', '--no-restart-daemon']);
    assert.equal(daemonOnlyOptOutEn.code, 1);
    assert.match(daemonOnlyOptOutEn.stderr, /codex-daemon/);
    assert.match(daemonOnlyOptOutEn.stderr, /remove --no-restart-daemon/);
    assert.doesNotMatch(daemonOnlyOptOutEn.stderr, /--restart-daemon/);

    h.setProcesses([
      { pid: 14740, kind: 'codex-daemon', command: '/Users/dev/.codex/packages/app-server-daemon/bin/codex' },
      { pid: 16664, kind: 'codex-cli', command: 'codex' },
    ]);

    const blockedZh = await h.run(['use', 'day25', '--lang', 'zh']);
    assert.equal(blockedZh.code, 1);
    assert.match(blockedZh.stderr, /codex-daemon/);
    assert.match(blockedZh.stderr, /codex-cli/);
    assert.doesNotMatch(blockedZh.stderr, /--restart-daemon/);

    const blockedLogoutEn = await h.run(['logout']);
    assert.equal(blockedLogoutEn.code, 1);
    assert.match(blockedLogoutEn.stderr, /codex-daemon/);
    assert.doesNotMatch(blockedLogoutEn.stderr, /--restart-daemon/);

    const blockedLogoutZh = await h.run(['logout', '--lang', 'zh']);
    assert.equal(blockedLogoutZh.code, 1);
    assert.match(blockedLogoutZh.stderr, /codex-daemon/);
    assert.doesNotMatch(blockedLogoutZh.stderr, /--restart-daemon/);

    const forceDefault = await h.run(['use', 'day25', '--force']);
    assert.equal(forceDefault.code, 0);
    assert.match(forceDefault.stdout, /Restarted Codex daemon\./);
    assert.match(forceDefault.stdout, /Exit and reopen Codex CLI/);
    assert.doesNotMatch(forceDefault.stdout, /codex app-server daemon restart/);

    const forceOptOut = await h.run(['use', 'personal', '--force', '--no-restart-daemon']);
    assert.equal(forceOptOut.code, 0);
    assert.match(forceOptOut.stdout, /Exit and reopen Codex CLI/);
    assert.match(forceOptOut.stdout, /overwrite the new login/);
    assert.match(forceOptOut.stdout, /codex app-server daemon restart/);

    const forceOptOutZh = await h.run(['use', 'day25', '--force', '--no-restart-daemon', '--lang', 'zh']);
    assert.equal(forceOptOutZh.code, 0);
    assert.match(forceOptOutZh.stdout, /请立即退出并重新打开 Codex CLI/);
    assert.doesNotMatch(forceOptOutZh.stdout, /切换后请重启/);

    const withRestart = await h.run(['use', 'personal', '--force', '--restart-daemon']);
    assert.equal(withRestart.code, 0);
    assert.match(withRestart.stdout, /Restarted Codex daemon\./);
    assert.match(withRestart.stdout, /Exit and reopen Codex CLI/);
    assert.doesNotMatch(withRestart.stdout, /Restart Codex daemon|after switching/);

    const jsonSwitch = await h.run(['use', 'day25', '--force', '--restart-daemon', '--json']);
    assert.equal(jsonSwitch.code, 0);
    const parsed = JSON.parse(jsonSwitch.stdout) as { daemonRestarted: boolean };
    assert.equal(parsed.daemonRestarted, true);

    h.setDaemonResult({ restarted: false, reason: 'Failed to restart Codex daemon (ENOENT).' });
    const failedZh = await h.run(['use', 'personal', '--force', '--restart-daemon', '--lang', 'zh']);
    assert.equal(failedZh.code, 0);
    assert.equal(failedZh.stdout.match(/codex app-server daemon restart/g)?.length, 1);
  });

  void it('explains planned App/daemon shutdown in TTY confirmation prompts before stopping', async (t) => {
    const h = setupCli(t);
    await h.activeStore.write(makeTestChatGptSecret('personal@example.com', { accountId: 'ws-p' }));
    await h.service.saveCurrentAccount({ alias: 'personal' });
    await h.activeStore.write(makeTestChatGptSecret('day25@example.com', { accountId: 'ws-d' }));
    await h.service.saveCurrentAccount({ alias: 'day25' });

    const runTty = async (argv: readonly string[], reply: string) => {
      const { input, output, stdin, stdout } = makeFakeTtyStreams();
      const stderr = new PassThrough();
      let text = '';
      let replied = false;
      output.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8');
        if (!replied && /\[y\/n\]/i.test(text)) {
          replied = true;
          queueMicrotask(() => input.write(reply));
        }
      });
      stderr.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8');
      });
      const code = await runWithTtyWatchdog(
        input,
        () => text,
        () =>
          runCli([...argv, '--no-color'], {
            stdin,
            stdout,
            stderr,
            isTTY: true,
            env: { LC_ALL: 'C' },
            service: h.service,
            activeStore: h.activeStore,
          }),
      );
      return { code, text };
    };

    h.setProcesses([{ pid: 100, kind: 'codex-app', command: 'Codex' }]);
    const appOnlyDeclined = await runTty(['use', 'personal', '--restart-app'], 'n\n');
    assert.equal(appOnlyDeclined.code, 1);
    assert.match(appOnlyDeclined.text, /Continuing will stop Codex\.app before switching/);
    assert.match(appOnlyDeclined.text, /Stop and switch\?/);
    assert.equal(h.counts().appRestarts, 0);

    h.setProcesses([
      { pid: 100, kind: 'codex-app', command: 'Codex' },
      { pid: 101, kind: 'codex-cli', command: 'codex' },
    ]);
    const mixedZh = await runTty(['use', 'personal', '--restart-app', '--lang', 'zh'], 'n\n');
    assert.equal(mixedZh.code, 1);
    assert.match(mixedZh.text, /将先关闭 Codex\.app，但不会关闭 Codex CLI \(pid 101\)/);
    assert.match(mixedZh.text, /仍要继续吗？/);
  });

  void it('renders daemon and App+daemon confirmation drawers within 44 columns in en and zh', () => {
    const work: AccountRecord = {
      id: 'chatgpt:a@example.com/ws-a',
      alias: 'work',
      authKind: 'chatgpt',
      authMode: 'chatgpt',
      email: 'a@example.com',
      planType: 'plus',
      accountId: 'ws-a',
      apiKeyHint: null,
      tokenFingerprint: 'a'.repeat(64),
      payloadFingerprint: 'b'.repeat(64),
      savedAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-08T00:00:00Z',
      lastSwitchedAt: null,
    };
    const list: ListAccountsResult = {
      accounts: [work],
      previousAccountId: null,
      status: {
        signedIn: false,
        storeMode: 'file',
        activeLocation: 'none',
        credential: null,
        matchedAccount: null,
        unsaved: false,
        tokenDrifted: false,
      },
    };
    const base: Omit<TuiViewState, 'mode'> = {
      list,
      runningProcesses: [],
      cursor: 0,
      toast: null,
      spinnerFrame: 0,
      reducedMotion: true,
      settledAccountId: null,
      undoAlias: null,
      suggestedSaveAlias: null,
    };

    const cases: ReadonlyArray<{
      readonly processes: readonly RunningProcessInfo[];
      readonly enPattern: RegExp;
      readonly zhPattern: RegExp;
    }> = [
      {
        processes: [
          { pid: 14740, kind: 'codex-daemon', command: 'codex' },
          { pid: 101, kind: 'codex-cli', command: 'codex' },
        ],
        enPattern: /\[Enter\] Re-check/,
        zhPattern: /\[Enter\] 重新检测/,
      },
      {
        processes: [
          { pid: 100, kind: 'codex-app', command: 'Codex' },
          { pid: 14740, kind: 'codex-daemon', command: 'codex' },
        ],
        enPattern: /\[Enter\] Close App\/daemon & switch/,
        zhPattern: /\[Enter\] 关闭 App\/daemon 并切换/,
      },
    ];

    for (const item of cases) {
      for (const locale of ['en', 'zh'] as const) {
        const lines = renderTuiFrame(
          {
            ...base,
            mode: {
              kind: 'confirm-switch-running',
              target: work,
              processes: item.processes,
              unsavedPolicy: 'none',
              expectedActiveFingerprint: null,
            },
          },
          { columns: 44, rows: 24, color: true, locale },
        );
        const text = stripAnsi(lines.join('\n'));
        assert.match(text, locale === 'en' ? item.enPattern : item.zhPattern);
        assert.match(text, locale === 'en' ? /\[f\] Force switch/ : /\[f\] 强行切换/);
        for (const line of lines) {
          assert.ok(visibleLength(line) <= 44, `line exceeded 44 cols: ${stripAnsi(line)}`);
        }
      }
    }
  });

  const daemon = { pid: 14740, kind: 'codex-daemon', command: 'codex' } as const;
  const cli = { pid: 101, kind: 'codex-cli', command: 'codex' } as const;
  const app = { pid: 100, kind: 'codex-app', command: 'Codex' } as const;

  async function openPicker(t: TestContext, processes: readonly RunningProcessInfo[] | Error) {
    const h = setupCli(t);
    for (const alias of ['first', 'second']) {
      await h.activeStore.write(makeTestChatGptSecret(alias + '@example.com'));
      await h.service.saveCurrentAccount({ alias });
    }
    h.setProcesses(processes);
    const { input, output, stdin, stdout } = makeFakeTtyStreams();
    let frame = '';
    output.on('data', (c: Buffer) => {
      frame = c.toString('utf8');
    });
    const session = runInteractiveTui(h.service, { stdin, stdout, color: false, locale: 'en' });
    t.after(async () => {
      input.write('\u0003');
      assert.equal(await session, 0);
    });
    await setImmediate();
    return {
      ...h,
      async press(key: string) {
        input.write(key);
        await setImmediate();
        return frame;
      },
    };
  }

  void it('automatically restarts a lone daemon on Enter and undo, but not on refresh', async (t) => {
    const h = await openPicker(t, [daemon]);
    assert.match(await h.press('1'), /\[Enter\] Switch & restart daemon/);
    const switched = await h.press('\r');
    assert.match(switched, /✓ Switched second -> first .* restarted daemon/);
    assert.doesNotMatch(switched, /Restart Codex daemon after switching/);
    assert.doesNotMatch(await h.press('\r'), /Restart Codex daemon after switching/);
    assert.deepEqual(h.counts(), { appRestarts: 0, daemonRestarts: 1 });
    assert.match(await h.press('u'), /✓ Switched first -> second .* restarted daemon/);
    assert.deepEqual(h.counts(), { appRestarts: 0, daemonRestarts: 2 });
  });

  void it('blocks on CLI/IDE until exited, then lets Enter close App and daemon to switch', async (t) => {
    const h = await openPicker(t, [daemon, app, cli]);
    await h.press('1');
    assert.match(await h.press('\r'), /\[Enter\] Re-check/);
    assert.match(await h.press('\r'), /Codex CLI \(pid 101\)/);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'second');
    assert.deepEqual(h.counts(), { appRestarts: 0, daemonRestarts: 0 });

    h.setProcesses([daemon, app]);
    assert.match(await h.press('\r'), /\[Enter\] Close App\/daemon & switch/);
    const result = await h.press('\r');
    assert.match(result, /✓ Switched second -> first .* restarted App .* restarted daemon/);
    assert.doesNotMatch(result, /Restart Codex (daemon|App)|Restart Codex\.app/);
    assert.deepEqual(h.counts(), { appRestarts: 1, daemonRestarts: 1 });
  });

  void it('restarts running daemon on [f] force switch and warns with fallback command if restart fails', async (t) => {
    const h = await openPicker(t, [daemon, cli]);
    await h.press('1');
    assert.match(await h.press('\r'), /\[f\] Force switch/);
    const restarted = await h.press('f');
    assert.match(restarted, /! Switched second -> first .* restarted daemon .* Exit and reopen Codex CLI/);
    assert.doesNotMatch(restarted, /codex app-server daemon restart/);
    assert.deepEqual(h.counts(), { appRestarts: 0, daemonRestarts: 1 });

    h.setDaemonResult({ restarted: false, reason: 'daemon timeout' });
    await h.press('2');
    assert.match(await h.press('\r'), /\[f\] Force switch/);
    const failedRestart = await h.press('f');
    const unwrapped = stripAnsi(failedRestart).replace(/\n│\s+/g, ' ');
    assert.match(unwrapped, /! Switched first -> second .*codex app-server daemon restart.*Exit and reopen Codex CLI/);
    assert.match(await h.press('q'), /^! Switched first -> second .*codex app-server daemon restart/);
  });

  void it('stops before writing when a foreground process appears or the recheck fails', async (t) => {
    const h = await openPicker(t, [daemon]);
    await h.press('1');
    for (const recheck of [[daemon, cli], new Error('probe failed')]) {
      h.setProcesses([daemon]);
      const switching = h.press('\r');
      h.setProcesses(recheck);
      assert.match(await switching, /cancelled/);
      assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'second');
    }
    assert.deepEqual(h.counts(), { appRestarts: 0, daemonRestarts: 0 });
  });

  void it('requires re-check or f and warns when the process probe fails', async (t) => {
    const h = await openPicker(t, new Error('probe failed'));
    await h.press('1');
    assert.match(await h.press('\r'), /process status unknown/);
    assert.match(await h.press('\r'), /\[f\] Force switch/);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'second');
    assert.match(await h.press('f'), /! Switched second -> first .* Could not check processes/);
    assert.deepEqual(h.counts(), { appRestarts: 0, daemonRestarts: 0 });
  });

  void it('keeps the switch but warns with a recovery command when restart fails', async (t) => {
    const h = await openPicker(t, [daemon]);
    h.setDaemonResult({ restarted: false, reason: 'daemon timeout' });
    await h.press('1');
    const result = await h.press('\r');
    assert.match(result, /! Switched second -> first/);
    assert.equal(result.match(/codex app-server daemon restart/g)?.length, 1);
    assert.match(result, /timeout/);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'first');
    assert.match(await h.press('q'), /^! Switched second -> first/);
  });
});
