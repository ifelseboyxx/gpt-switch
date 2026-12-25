import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, type TestContext } from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { RunningProcessInfo } from '../../types.ts';
import { parseCliArgs } from '../args.ts';
import { runCli } from '../main.ts';
import { makeFakeTtyStreams, makeTestChatGptSecret, runWithTtyWatchdog } from './tty.ts';

const DAEMON: RunningProcessInfo = {
  pid: 14740,
  kind: 'codex-daemon',
  command: '/Users/dev/.codex/packages/app-server-daemon/bin/codex app-server --managed-daemon',
};
const CLI_PROC: RunningProcessInfo = {
  pid: 16664,
  kind: 'codex-cli',
  command: 'codex --token sk-secret-should-not-leak',
};

function setupHarness(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-unsaved-flow-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex');
  const switchHome = path.join(root, 'switch');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
  let processes: readonly RunningProcessInfo[] = [];
  let stopDaemonImpl = () => Promise.resolve<{ stopped: boolean; reason?: string }>({ stopped: true });
  let startDaemonImpl = () => Promise.resolve<{ restarted: boolean; reason?: string }>({ restarted: true });
  const events: string[] = [];

  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    codexHome,
    switchHome,
    platform: 'darwin',
    detectProcesses: () => Promise.resolve(processes),
    stopDaemon: () => {
      events.push('stop-daemon');
      return stopDaemonImpl();
    },
    startDaemon: () => {
      events.push('start-daemon');
      return startDaemonImpl();
    },
  });

  const signIn = (name: string) =>
    activeStore.write(makeTestChatGptSecret(`${name}@example.com`, { accountId: `ws-${name}`, planType: 'plus' }));

  const run = async (argv: readonly string[], extraEnv: NodeJS.ProcessEnv = {}) => {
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
      env: { CODEX_HOME: codexHome, GPT_SWITCH_HOME: switchHome, LC_ALL: 'C', ...extraEnv },
      keyring,
      activeStore,
      service,
    });
    return { code, stdout: out.join(''), stderr: err.join('') };
  };

  const runTty = async (
    argv: readonly string[],
    onOutput: (text: string, write: (chunk: string) => void) => void,
    extraEnv: NodeJS.ProcessEnv = {},
  ) => {
    const { input, output, stdin, stdout } = makeFakeTtyStreams();
    const stderr = new PassThrough();
    let out = '';
    let err = '';
    output.on('data', (c: Buffer) => {
      out += c.toString('utf8');
      onOutput(out + err, (chunk) => queueMicrotask(() => input.write(chunk)));
    });
    stderr.on('data', (c: Buffer) => {
      err += c.toString('utf8');
      onOutput(out + err, (chunk) => queueMicrotask(() => input.write(chunk)));
    });
    const code = await runWithTtyWatchdog(
      input,
      () => out + err,
      () =>
        runCli([...argv, '--no-color'], {
          stdin,
          stdout,
          stderr,
          isTTY: true,
          env: { CODEX_HOME: codexHome, GPT_SWITCH_HOME: switchHome, REDUCED_MOTION: '1', LC_ALL: 'C', ...extraEnv },
          keyring,
          activeStore,
          service,
        }),
    );
    return { code, stdout: out, stderr: err, text: out + err };
  };

  return {
    codexHome,
    switchHome,
    keyring,
    activeStore,
    service,
    signIn,
    run,
    runTty,
    setProcesses: (next: readonly RunningProcessInfo[]) => {
      processes = next;
    },
    setStopDaemon: (fn: typeof stopDaemonImpl) => {
      stopDaemonImpl = fn;
    },
    setStartDaemon: (fn: typeof startDaemonImpl) => {
      startDaemonImpl = fn;
    },
    events,
  };
}

void describe('CLI remove --logout, 3-way unsaved prompts, default daemon restart, and doctor locale', () => {
  void it('validates --logout and --no-restart-daemon flag combinations', () => {
    assert.equal(parseCliArgs(['remove', 'work', '--logout']).logout, true);
    assert.equal(parseCliArgs(['remove', 'work', '--logout', '--no-restart-daemon']).noRestartDaemon, true);
    assert.equal(parseCliArgs(['use', 'work', '--no-restart-daemon']).noRestartDaemon, true);
    assert.equal(parseCliArgs(['-', '--no-restart-daemon']).noRestartDaemon, true);
    assert.equal(parseCliArgs(['logout', '--restart-daemon']).restartDaemon, true);
    assert.equal(parseCliArgs(['logout', '--no-restart-daemon']).noRestartDaemon, true);
    assert.equal(parseCliArgs(['add', '--restart-daemon']).restartDaemon, true);
    assert.equal(parseCliArgs(['add', '--no-restart-daemon']).noRestartDaemon, true);

    assert.throws(
      () => parseCliArgs(['use', 'work', '--restart-daemon', '--no-restart-daemon']),
      /Cannot combine --restart-daemon and --no-restart-daemon/,
    );
    assert.throws(() => parseCliArgs(['use', 'work', '--logout']), /--logout requires remove/);
    assert.throws(() => parseCliArgs(['remove', 'work', '--restart-daemon']), /--restart-daemon requires/);
    assert.throws(() => parseCliArgs(['remove', 'work', '--no-restart-daemon']), /--no-restart-daemon requires/);
    assert.throws(() => parseCliArgs(['list', '--no-restart-daemon']), /--no-restart-daemon requires/);
  });

  void it('guides active removal toward logout --discard-unsaved and supports remove --logout with daemon restart', async (t) => {
    const h = setupHarness(t);
    await h.signIn('first');
    await h.service.saveCurrentAccount({ alias: 'first' });
    await h.signIn('second');
    await h.service.saveCurrentAccount({ alias: 'second' });

    const keepActiveEn = await h.run(['remove', 'second']);
    assert.equal(keepActiveEn.code, 0);
    assert.match(keepActiveEn.stdout, /gpt-switch logout --discard-unsaved/);
    assert.equal((await h.service.getCurrentStatus()).signedIn, true);

    await h.service.saveCurrentAccount({ alias: 'second' });
    const keepActiveZh = await h.run(['remove', 'second', '-l', 'zh']);
    assert.equal(keepActiveZh.code, 0);
    assert.match(keepActiveZh.stdout, /gpt-switch logout --discard-unsaved/);

    await h.service.saveCurrentAccount({ alias: 'second' });
    h.setProcesses([DAEMON]);
    const removeInactiveLogout = await h.run(['remove', 'first', '--logout']);
    assert.equal(removeInactiveLogout.code, 0);
    assert.doesNotMatch(removeInactiveLogout.stdout, /cleared active Codex session/i);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'second');
    assert.deepEqual(h.events, []);

    const removeActiveLogout = await h.run(['remove', 'second', '--logout']);
    assert.equal(removeActiveLogout.code, 0, removeActiveLogout.stderr);
    assert.match(removeActiveLogout.stdout, /Removed second .* cleared active Codex session/);
    assert.match(removeActiveLogout.stdout, /Restarted Codex daemon\./);
    assert.equal((await h.service.getCurrentStatus()).signedIn, false);
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);

    await h.signIn('third');
    await h.service.saveCurrentAccount({ alias: 'third' });
    h.setProcesses([DAEMON, CLI_PROC]);
    const jsonOut = await h.run(['remove', 'third', '--logout', '--force', '--json']);
    assert.equal(jsonOut.code, 0, jsonOut.stderr);
    assert.doesNotMatch(jsonOut.stdout, /sk-secret-should-not-leak/);
    const payload = JSON.parse(jsonOut.stdout) as {
      loggedOut: boolean;
      daemonRestarted: boolean;
      runningProcesses: Array<Record<string, unknown>>;
    };
    assert.equal(payload.loggedOut, true);
    assert.equal(payload.daemonRestarted, true);
    assert.deepEqual(payload.runningProcesses, [
      { pid: DAEMON.pid, kind: 'codex-daemon' },
      { pid: CLI_PROC.pid, kind: 'codex-cli' },
    ]);
  });

  void it('offers save, discard, and cancel for unsaved active sessions on use, logout, and add', async (t) => {
    const h = setupHarness(t);
    await h.signIn('work');
    await h.service.saveCurrentAccount({ alias: 'work' });
    await h.signIn('expired');

    const ask = (argv: readonly string[], reply: string) => {
      let sent = false;
      return h.runTty(argv, (text, write) => {
        if (!sent && /\[d\]/i.test(text)) {
          sent = true;
          write(reply);
        }
      });
    };

    const cancelled = await ask(['use', 'work'], 'c\r');
    assert.equal(cancelled.code, 1);
    assert.match(cancelled.text, /Cancelled/);
    assert.equal((await h.service.getCurrentStatus()).unsaved, true);

    const discardedSwitch = await ask(['use', 'work'], 'd\r');
    assert.equal(discardedSwitch.code, 0, discardedSwitch.text);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'work');
    assert.deepEqual(
      (await h.service.listAccounts()).accounts.map((a) => a.alias),
      ['work'],
    );

    await h.signIn('temp-logout');
    const discardedLogout = await ask(['logout'], 'd\r');
    assert.equal(discardedLogout.code, 0, discardedLogout.text);
    assert.equal((await h.service.getCurrentStatus()).signedIn, false);
    assert.deepEqual(
      (await h.service.listAccounts()).accounts.map((a) => a.alias),
      ['work'],
    );

    await h.signIn('temp-add');
    const cancelledAdd = await ask(['add'], 'n\r');
    assert.equal(cancelledAdd.code, 1);
    assert.match(cancelledAdd.text, /Cancelled/);
    assert.equal((await h.service.getCurrentStatus()).credential?.email, 'temp-add@example.com');

    let repliedDiscard = false;
    let wroteNew = false;
    let repliedAlias = false;
    const discardedAdd = await h.runTty(['add'], (text, write) => {
      if (!repliedDiscard && /\[d\]/i.test(text)) {
        repliedDiscard = true;
        write('d\r');
      } else if (!wroteNew && text.includes('codex login')) {
        wroteNew = true;
        void delay(20).then(() => h.signIn('fresh'));
      } else if (!repliedAlias && text.includes('Alias [')) {
        repliedAlias = true;
        write('fresh\r');
      }
    });
    assert.equal(discardedAdd.code, 0, discardedAdd.text);
    assert.deepEqual(
      (await h.service.listAccounts()).accounts.map((a) => a.alias),
      ['work', 'fresh'],
    );
  });

  void it('auto-restarts lone daemon by default on use, -, same-account use, logout, and add, and skips with --no-restart-daemon', async (t) => {
    const h = setupHarness(t);
    await h.signIn('alpha');
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    await h.signIn('beta');
    await h.service.saveCurrentAccount({ alias: 'beta' });
    h.setProcesses([DAEMON]);

    const sw = await h.run(['use', 'alpha']);
    assert.equal(sw.code, 0, sw.stderr);
    assert.match(sw.stdout, /Restarted Codex daemon\./);
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);

    h.events.length = 0;
    const sameUse = await h.run(['use', 'alpha']);
    assert.equal(sameUse.code, 0, sameUse.stderr);
    assert.match(sameUse.stdout, /Already using alpha/);
    assert.match(sameUse.stdout, /Restarted Codex daemon\./);
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);

    h.events.length = 0;
    const dash = await h.run(['-']);
    assert.equal(dash.code, 0, dash.stderr);
    assert.match(dash.stdout, /Restarted Codex daemon\./);
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);

    h.events.length = 0;
    const blockedNoRestart = await h.run(['use', 'alpha', '--no-restart-daemon']);
    assert.equal(blockedNoRestart.code, 1);
    assert.match(blockedNoRestart.stderr, /codex-daemon/);
    assert.deepEqual(h.events, []);

    const forcedNoRestart = await h.run(['use', 'alpha', '--force', '--no-restart-daemon']);
    assert.equal(forcedNoRestart.code, 0, forcedNoRestart.stderr);
    assert.match(forcedNoRestart.stdout, /codex app-server daemon restart/);
    assert.deepEqual(h.events, []);

    h.events.length = 0;
    const logoutAuto = await h.run(['logout']);
    assert.equal(logoutAuto.code, 0, logoutAuto.stderr);
    assert.match(logoutAuto.stdout, /Restarted Codex daemon\./);
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);

    await h.service.switchAccount('alpha', { force: true });
    h.events.length = 0;
    let escSent = false;
    const addAuto = await h.runTty(['add'], (text, write) => {
      if (!escSent && text.includes('codex login')) {
        escSent = true;
        void setImmediate().then(() => write('\u001b'));
      }
    });
    assert.equal(addAuto.code, 1);
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);
  });

  void it('reports daemon stop/restart warnings and failures on add --restart-daemon and add --force', async (t) => {
    const h = setupHarness(t);
    await h.signIn('alpha');
    await h.service.saveCurrentAccount({ alias: 'alpha' });
    h.setProcesses([]);

    let escSent = false;
    const cancelledNoDaemon = await h.runTty(['add', '--restart-daemon'], (text, write) => {
      if (!escSent && text.includes('codex login')) {
        escSent = true;
        void setImmediate().then(() => write('\u001b'));
      }
    });
    assert.equal(cancelledNoDaemon.code, 1);
    assert.match(cancelledNoDaemon.text, /No running Codex daemon detected\./);

    let wroteNew = false;
    let repliedAlias = false;
    const addedNoDaemonZh = await h.runTty(['add', '--restart-daemon', '-l', 'zh'], (text, write) => {
      if (!wroteNew && text.includes('codex login')) {
        wroteNew = true;
        void delay(20).then(() => h.signIn('beta'));
      } else if (!repliedAlias && text.includes('别名 [')) {
        repliedAlias = true;
        write('beta\r');
      }
    });
    assert.equal(addedNoDaemonZh.code, 0, addedNoDaemonZh.text);
    assert.match(addedNoDaemonZh.text, /未检测到正在运行的 Codex daemon/);

    h.setProcesses([DAEMON]);
    h.setStopDaemon(() => Promise.resolve({ stopped: false, reason: 'daemon stop refused' }));
    wroteNew = false;
    repliedAlias = false;
    const forcedStopFail = await h.runTty(['add', '--force', '--json'], (text, write) => {
      if (!wroteNew && text.includes('codex login')) {
        wroteNew = true;
        void delay(20).then(() => h.signIn('gamma'));
      } else if (!repliedAlias && text.includes('Alias [')) {
        repliedAlias = true;
        write('gamma\r');
      }
    });
    assert.equal(forcedStopFail.code, 0, forcedStopFail.text);
    const forcedPayload = JSON.parse(forcedStopFail.stdout) as {
      daemonRestarted?: boolean;
      daemonRestartReason?: string;
    };
    assert.equal(forcedPayload.daemonRestarted, false);
    assert.equal(forcedPayload.daemonRestartReason, 'daemon stop refused');

    h.setStopDaemon(() => Promise.resolve({ stopped: true }));
    h.setStartDaemon(() => Promise.resolve({ restarted: false, reason: 'daemon start ENOENT' }));
    wroteNew = false;
    repliedAlias = false;
    const startFail = await h.runTty(['add'], (text, write) => {
      if (!wroteNew && text.includes('codex login')) {
        wroteNew = true;
        void delay(20).then(() => h.signIn('delta'));
      } else if (!repliedAlias && text.includes('Alias [')) {
        repliedAlias = true;
        write('delta\r');
      }
    });
    assert.equal(startFail.code, 0, startFail.text);
    assert.match(startFail.stdout, /codex app-server daemon restart/);
    assert.match(startFail.stdout, /daemon start ENOENT/);
  });

  void it('forwards explicit and auto-detected Chinese locale into doctor checks and respects LC_ALL=C', async (t) => {
    const h = setupHarness(t);
    await h.signIn('work');
    await h.service.saveCurrentAccount({ alias: 'work' });

    const runRealDoctor = async (argv: readonly string[], env: NodeJS.ProcessEnv) => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const out: string[] = [];
      stdout.on('data', (c: Buffer) => out.push(c.toString('utf8')));
      const code = await runCli(argv, {
        stdout,
        stderr,
        isTTY: false,
        env: { CODEX_HOME: h.codexHome, GPT_SWITCH_HOME: h.switchHome, ...env },
        keyring: h.keyring,
        activeStore: h.activeStore,
      });
      return { code, stdout: out.join('') };
    };

    const zhFlag = await runRealDoctor(['doctor', '-l', 'zh'], { LC_ALL: 'C' });
    assert.equal(zhFlag.code, 0);
    assert.match(zhFlag.stdout, /满足版本要求/);
    assert.match(zhFlag.stdout, /脱敏账号索引有效/);
    assert.match(zhFlag.stdout, /状态: 健康/);

    const zhLang = await runRealDoctor(['doctor'], { LANG: 'zh_CN.UTF-8' });
    assert.equal(zhLang.code, 0);
    assert.match(zhLang.stdout, /脱敏账号索引有效/);
    assert.match(zhLang.stdout, /状态: 健康/);

    const lcAllOverridesLang = await runRealDoctor(['doctor'], { LC_ALL: 'C', LANG: 'zh_CN.UTF-8' });
    assert.equal(lcAllOverridesLang.code, 0);
    assert.match(lcAllOverridesLang.stdout, /Sanitized account index valid/);
    assert.match(lcAllOverridesLang.stdout, /Status: healthy/);
  });
});
