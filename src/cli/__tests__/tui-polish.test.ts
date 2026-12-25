import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { AccountSwitcherService, CliLocale, RunningProcessInfo, SwitchAccountOptions } from '../../types.ts';
import { askText } from '../prompts.ts';
import { runInteractiveTui } from '../tui.ts';
import { stripAnsi, visibleLength } from '../ui-tokens.ts';
import { makeFakeTtyStreams, makeTestChatGptSecret, runWithTtyWatchdog } from './tty.ts';

const DAEMON: RunningProcessInfo = {
  pid: 14740,
  kind: 'codex-daemon',
  command: 'codex app-server --managed-daemon',
};

function setupTui(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-tui-polish-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex');
  const switchHome = path.join(root, 'switch');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
  let processes: readonly RunningProcessInfo[] = [];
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
      return Promise.resolve({ stopped: true });
    },
    startDaemon: () => {
      events.push('start-daemon');
      return Promise.resolve({ restarted: true });
    },
  });

  const signIn = (name: string) =>
    activeStore.write(makeTestChatGptSecret(`${name}@example.com`, { accountId: `ws-${name}`, planType: 'plus' }));

  const open = async (
    options: {
      readonly locale?: CliLocale;
      readonly columns?: number;
      readonly rows?: number;
      readonly svc?: AccountSwitcherService;
    } = {},
  ) => {
    const { input, output, stdin, stdout } = makeFakeTtyStreams(options.columns ?? 88, options.rows ?? 24);
    const frames: string[] = [];
    output.on('data', (c: Buffer) => {
      frames.push(c.toString('utf8'));
    });
    const running = runInteractiveTui(options.svc ?? service, {
      stdin,
      stdout,
      color: false,
      locale: options.locale ?? 'en',
      env: { REDUCED_MOTION: '1' },
    });
    t.after(async () => {
      input.write('\u0003');
      await running;
    });
    await setImmediate();
    return {
      frames,
      latest: () => frames.at(-1) ?? '',
      nextFrame: async () => {
        await once(output, 'data', { signal: AbortSignal.timeout(3000) });
        return frames.at(-1) ?? '';
      },
      press: async (key: string) => {
        input.write(key);
        await setImmediate();
        return frames.at(-1) ?? '';
      },
    };
  };

  return {
    activeStore,
    service,
    signIn,
    open,
    setProcesses: (next: readonly RunningProcessInfo[]) => {
      processes = next;
    },
    events,
  };
}

void describe('TUI Bug 1/2 flows and polish improvements', () => {
  void it('lets [d] discard an unsaved expired active session on switch and on guided add', async (t) => {
    const h = setupTui(t);
    await h.signIn('work');
    await h.service.saveCurrentAccount({ alias: 'work' });
    await h.signIn('expired');

    const ui = await h.open();
    const switchPrompt = await ui.press('\r');
    assert.match(switchPrompt, /\[Enter\] Save as "expired" & switch/);
    assert.match(switchPrompt, /\[d\] Discard & switch/);

    const cancelledWithC = await ui.press('c');
    assert.doesNotMatch(cancelledWithC, /\[d\] Discard & switch/);
    assert.equal((await h.service.getCurrentStatus()).unsaved, true);

    await ui.press('\r');
    const switched = await ui.press('d');
    assert.match(switched, /Switched none -> work/);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'work');
    assert.deepEqual(
      (await h.service.listAccounts()).accounts.map((a) => a.alias),
      ['work'],
    );

    await h.signIn('expired-add');
    await ui.press('\r');
    const addPrompt = await ui.press('a');
    assert.match(addPrompt, /\[Enter\] Save as "expired-add" & add/);
    assert.match(addPrompt, /\[d\] Discard & add/);

    const waiting = await ui.press('d');
    assert.match(waiting, /2\/3/);
    await h.signIn('fresh');
    let detected = ui.latest();
    while (!/3\/3/.test(detected)) detected = await ui.nextFrame();
    assert.match(detected, /3\/3/);
    await ui.press('fresh');
    await ui.press('\r');
    assert.deepEqual(
      (await h.service.listAccounts()).accounts.map((a) => a.alias),
      ['work', 'fresh'],
    );
  });

  void it('offers [x] Remove & sign out only on the active account and restarts running daemon', async (t) => {
    const h = setupTui(t);
    await h.signIn('first');
    await h.service.saveCurrentAccount({ alias: 'first' });
    await h.signIn('second');
    await h.service.saveCurrentAccount({ alias: 'second' });
    h.setProcesses([DAEMON]);

    const ui = await h.open();
    await ui.press('1');
    const inactiveModal = await ui.press('d');
    assert.match(inactiveModal, /\[y\] Remove/);
    assert.doesNotMatch(inactiveModal, /\[x\]/);
    await ui.press('x');
    assert.equal((await h.service.listAccounts()).accounts.length, 2);
    await ui.press('\u001b');

    await ui.press('2');
    const activeModal = await ui.press('d');
    assert.match(activeModal, /\[y\] Remove backup/);
    assert.match(activeModal, /\[x\] Remove & sign out/);

    await h.signIn('first');
    const swappedToast = await ui.press('x');
    assert.match(swappedToast, /Active session changed/);
    assert.equal((await h.service.listAccounts()).accounts.length, 2);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'first');

    await h.service.switchAccount('second', { force: true });
    await ui.press('\r');
    await ui.press('2');
    await ui.press('d');
    h.events.length = 0;

    const removedAndOut = await ui.press('x');
    assert.match(removedAndOut, /Removed "second" from vault and signed out/);
    assert.match(removedAndOut, /restarted daemon/);
    assert.equal((await h.service.getCurrentStatus()).signedIn, false);
    assert.deepEqual(
      (await h.service.listAccounts()).accounts.map((a) => a.alias),
      ['first'],
    );
    assert.deepEqual(h.events, ['stop-daemon', 'start-daemon']);
  });

  void it('pre-fills alias on [r] rename and renders honest empty cursor before default hint on [s] save', async (t) => {
    const h = setupTui(t);
    await h.signIn('work');
    await h.service.saveCurrentAccount({ alias: 'personal' });

    const ui = await h.open();
    const renameOpen = await ui.press('r');
    assert.match(renameOpen, /New alias: personal_/);
    assert.match(renameOpen, /\[Ctrl\+U\] Clear/);

    const unchanged = await ui.press('\r');
    assert.match(unchanged, /Rename cancelled/);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'personal');

    await ui.press('r');
    const afterBackspace = await ui.press('\u007f');
    assert.match(afterBackspace, /New alias: persona_/);
    await ui.press('\r');
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'persona');

    await ui.press('r');
    const afterClear = await ui.press('\u0015');
    assert.match(afterClear, /New alias: _/);
    assert.doesNotMatch(afterClear, /New alias: persona_/);
    await ui.press('team');
    await ui.press('\r');
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'team');

    await h.signIn('unsaved');
    const saveOpen = await ui.press('s');
    assert.match(saveOpen, /Alias: _ {2}\(Enter: unsaved\)/);
    await ui.press('\u001b');

    const uiZh = await h.open({ locale: 'zh' });
    const saveOpenZh = await uiZh.press('s');
    assert.match(saveOpenZh, /别名: _ {2}（回车默认: unsaved）/);
  });

  void it('truncates long active and undo aliases with ellipsis at 42x12 without overflowing width', async (t) => {
    const h = setupTui(t);
    const longFirst = 'very-long-previous-production-workspace-alpha';
    const longSecond = 'very-long-active-production-workspace-beta';
    await h.signIn('first');
    await h.service.saveCurrentAccount({ alias: longFirst });
    await h.signIn('second');
    await h.service.saveCurrentAccount({ alias: longSecond });
    await h.service.switchAccount(longFirst);
    await h.service.switchAccount(longSecond);

    const ui = await h.open({ columns: 42, rows: 12 });
    const frame = stripAnsi(ui.latest());
    const lines = frame.split('\n');
    for (const line of lines) {
      assert.ok(visibleLength(line) <= 42, `line exceeded 42 cols (${visibleLength(line)}): ${line}`);
    }
    const activeLine = lines.find((line) => line.includes('Active'));
    assert.ok(activeLine !== undefined);
    assert.match(activeLine, /\.\.\./);
    const undoLine = lines.find((line) => line.includes('[u] Switch back to'));
    assert.ok(undoLine !== undefined);
    assert.match(undoLine, /\.\.\./);
  });

  void it('keeps switch working phases monotonic without regressing to Checking', async (t) => {
    const h = setupTui(t);
    await h.signIn('first');
    await h.service.saveCurrentAccount({ alias: 'first' });
    await h.signIn('second');
    await h.service.saveCurrentAccount({ alias: 'second' });

    const wrapped: AccountSwitcherService = {
      ...h.service,
      async switchAccount(query: string, options?: SwitchAccountOptions) {
        options?.onPhase?.('checking');
        await setImmediate();
        options?.onPhase?.('writing-active', 'first');
        await setImmediate();
        return h.service.switchAccount(query, options);
      },
    };

    const ui = await h.open({ svc: wrapped });
    ui.frames.length = 0;
    await ui.press('1');
    ui.frames.length = 0;
    await ui.press('\r');
    await delay(20);

    const plainFrames = ui.frames.map((f) => stripAnsi(f));
    const switchingIndex = plainFrames.findIndex((f) => f.includes('Switching to "first"'));
    assert.ok(switchingIndex >= 0, 'expected Switching to "first" working frame');
    const regressed = plainFrames.slice(switchingIndex + 1).some((f) => f.includes('Checking Codex store'));
    assert.equal(regressed, false, 'working phase regressed from Switching back to Checking');
  });

  void it('unblocks a stalled askText prompt quickly via runWithTtyWatchdog and reports last output', async () => {
    const { input, output, stdin, stdout } = makeFakeTtyStreams();
    let captured = '';
    output.on('data', (c: Buffer) => {
      captured += c.toString('utf8');
    });
    await assert.rejects(
      runWithTtyWatchdog(
        input,
        () => captured,
        () => askText({ input: stdin, output: stdout }, 'Proceed [S/d/c]? '),
        60,
      ),
      /TTY prompt timed out after 60ms.*Proceed \[S\/d\/c\]\?/,
    );
  });
});
