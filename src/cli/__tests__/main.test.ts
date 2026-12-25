import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { APP_NAME, APP_VERSION } from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { runDoctor } from '../../service/doctor.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { CodexStoreMode, RunningProcessInfo } from '../../types.ts';
import { runCli } from '../main.ts';
import { makeFakeTtyStreams, makeTestApiKeySecret, makeTestChatGptSecret, runWithTtyWatchdog } from './tty.ts';

function makeHarness(t: TestContext, mode: CodexStoreMode = 'file') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-cli-main-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex');
  const switchHome = path.join(root, 'switch');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const activeStore = createCodexActiveStore({ codexHome, mode, keyring, platform: 'darwin' });
  let processes: readonly RunningProcessInfo[] = [];

  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    codexHome,
    switchHome,
    platform: 'darwin',
    detectProcesses: () => Promise.resolve(processes),
    restartDesktopApp: () => Promise.resolve({ restarted: true, reason: 'restarted' }),
  });

  const run = async (
    argv: readonly string[],
    options: { readonly isTTY?: boolean; readonly program?: string } = {},
  ) => {
    const stdout = Object.assign(new PassThrough(), { columns: 96 });
    const stderr = new PassThrough();
    const outChunks: string[] = [];
    const errChunks: string[] = [];
    stdout.on('data', (c: Buffer) => outChunks.push(c.toString('utf8')));
    stderr.on('data', (c: Buffer) => errChunks.push(c.toString('utf8')));
    const code = await runCli(argv, {
      stdout,
      stderr,
      isTTY: options.isTTY ?? false,
      env: { CODEX_HOME: codexHome, GPT_SWITCH_HOME: switchHome, LC_ALL: 'C', TERM_PROGRAM: options.program },
      keyring,
      activeStore,
      service,
      runDoctorFn: () =>
        runDoctor({
          keyring,
          activeStore,
          codexHome,
          switchHome,
          platform: 'darwin',
          nodeVersion: '24.1.0',
          detectProcesses: () => Promise.resolve(processes),
        }),
    });
    return { code, stdout: outChunks.join(''), stderr: errChunks.join('') };
  };

  return {
    codexHome,
    switchHome,
    keyring,
    activeStore,
    service,
    run,
    setProcesses: (next: readonly RunningProcessInfo[]) => {
      processes = next;
    },
  };
}

function assertNoSecrets(text: string, rawSecrets: readonly string[]): void {
  for (const secret of rawSecrets) {
    assert.equal(text.includes(secret), false, `Output leaked secret material: ${secret.slice(0, 12)}`);
  }
  assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/);
  assert.doesNotMatch(text, /\brt_test_/);
  assert.doesNotMatch(text, /OPENAI_API_KEY/);
}

void describe('runCli end-to-end commands', () => {
  void it('only prints the doctor image in a capable interactive terminal with color', async (t) => {
    const h = makeHarness(t);
    const tty = { isTTY: true, program: 'iTerm.app' };
    const output = await h.run(['doctor'], tty);
    assert.match(output.stdout, /1337;File=inline=1/);
    assert.match(output.stdout, /gpt-switch doctor/);
    const plain = await h.run(['doctor', '--no-color'], tty);
    const json = await h.run(['doctor', '--json'], tty);
    const piped = await h.run(['doctor'], { ...tty, isTTY: false });
    assert.equal(plain.stdout, piped.stdout);
    assert.equal(plain.stdout.includes('\x1b'), false);
    assert.equal((JSON.parse(json.stdout) as { ok: boolean }).ok, true);
  });

  void it('prints help, version, and falls back to list in non-TTY mode', async (t) => {
    const h = makeHarness(t);

    const help = await h.run(['--help']);
    assert.equal(help.code, 0);
    assert.ok(help.stdout.includes(`${APP_NAME} v${APP_VERSION}`));
    assert.match(help.stdout, /codex login/);
    assert.match(help.stdout, /\[g\].*online/);
    assert.equal(help.stdout.includes('--quota'), true);

    const ver = await h.run(['--version']);
    assert.equal(ver.code, 0);
    assert.equal(ver.stdout, `${APP_NAME} ${APP_VERSION}\n`);

    const fallback = await h.run([]);
    assert.equal(fallback.code, 0);
    assert.match(fallback.stdout, /No saved accounts/);
    assert.match(fallback.stdout, /Store: file/);

    const fallbackJson = await h.run(['--json']);
    assert.equal(fallbackJson.code, 0);
    const parsed = JSON.parse(fallbackJson.stdout) as { accounts: unknown[]; status: { storeMode: string } };
    assert.deepEqual(parsed.accounts, []);
    assert.equal(parsed.status.storeMode, 'file');
  });

  void it('supports save, list, current, use, "-", rename, remove, logout, and doctor with secret-free JSON', async (t) => {
    const h = makeHarness(t, 'keyring');
    const rtAlice = 'rt_test_alice_secret_998877665544';
    const apiKey = 'sk-proj-supersecretapikey1234567890abcd9876';
    const aliceRaw = makeTestChatGptSecret('alice@example.com', {
      accountId: 'ws-alice',
      planType: 'pro',
      refreshToken: rtAlice,
    });
    const apiKeyRaw = makeTestApiKeySecret(apiKey);
    const secrets = [rtAlice, apiKey];

    await h.activeStore.write(aliceRaw);
    const curUnsaved = await h.run(['current']);
    assert.equal(curUnsaved.code, 0);
    assert.match(curUnsaved.stdout, /Unsaved/);
    assert.match(curUnsaved.stdout, /alice@example\.com \[pro\]/);
    assert.match(curUnsaved.stdout, /store:keyring \(keyring\)/);

    const saveA = await h.run(['save', '--alias', 'work', '--json']);
    assert.equal(saveA.code, 0);
    assertNoSecrets(saveA.stdout, secrets);
    assert.equal((JSON.parse(saveA.stdout) as { account: { alias: string } }).account.alias, 'work');

    await h.activeStore.write(apiKeyRaw);
    const saveKey = await h.run(['save', 'ci']);
    assert.equal(saveKey.code, 0);
    assert.match(saveKey.stdout, /Saved ci · API key \(sk-\.\.\.9876\)/);
    assertNoSecrets(saveKey.stdout, secrets);

    const listText = await h.run(['list']);
    assert.equal(listText.code, 0);
    assert.match(listText.stdout, /work/);
    assert.match(listText.stdout, /alice@example\.com \[pro\]/);
    assert.match(listText.stdout, /API key \(sk-\.\.\.9876\)/);
    assert.match(listText.stdout, /Store: keyring \(active: keyring\)/);
    assert.match(listText.stdout, /LAST SWITCHED/);
    assert.doesNotMatch(listText.stdout, /AUTH/);
    assert.match(listText.stdout, /● ci/);

    const listJson = await h.run(['list', '--json']);
    assert.equal(listJson.code, 0);
    assertNoSecrets(listJson.stdout, secrets);
    const listObj = JSON.parse(listJson.stdout) as { accounts: Array<{ alias: string }> };
    assert.deepEqual(
      listObj.accounts.map((a) => a.alias),
      ['work', 'ci'],
    );

    h.setProcesses([
      { pid: 4242, kind: 'codex-cli', command: `codex --token ${apiKey}` },
      { pid: 4343, kind: 'codex-ide', host: 'Cursor', command: '/Users/dev/.cursor/extensions/openai.chatgpt/codex' },
    ]);
    const blockedSwitch = await h.run(['use', 'work']);
    assert.equal(blockedSwitch.code, 1);
    assert.match(blockedSwitch.stderr, /codex-cli/);
    assert.match(blockedSwitch.stderr, /codex-ide \[Cursor\] \(pid 4343\)/);
    assertNoSecrets(blockedSwitch.stderr, secrets);

    const forcedSwitch = await h.run(['use', 'work', '--force', '--json']);
    assert.equal(forcedSwitch.code, 0);
    assertNoSecrets(forcedSwitch.stdout, secrets);
    const switchObj = JSON.parse(forcedSwitch.stdout) as {
      changed: boolean;
      writtenLocation: string;
      runningProcesses: Array<Record<string, unknown>>;
    };
    assert.equal(switchObj.changed, true);
    assert.equal(switchObj.writtenLocation, 'keyring');
    assert.deepEqual(switchObj.runningProcesses, [
      { pid: 4242, kind: 'codex-cli' },
      { pid: 4343, kind: 'codex-ide', host: 'Cursor' },
    ]);
    h.setProcesses([]);

    const undoDash = await h.run(['-']);
    assert.equal(undoDash.code, 0);
    assert.match(undoDash.stdout, /Switched work -> ci · API key \(sk-\.\.\.9876\) \(keyring\)/);

    const currentJson = await h.run(['current', '--json']);
    assert.equal(currentJson.code, 0);
    assertNoSecrets(currentJson.stdout, secrets);
    assert.equal((JSON.parse(currentJson.stdout) as { matchedAccount: { alias: string } }).matchedAccount.alias, 'ci');

    const renamed = await h.run(['rename', 'ci', 'build-bot']);
    assert.equal(renamed.code, 0);
    assert.match(renamed.stdout, /Renamed "ci" -> "build-bot"/);

    const doctor = await h.run(['doctor']);
    assert.equal(doctor.code, 0);
    assert.match(doctor.stdout, /Codex home:/);
    assert.match(doctor.stdout, /Store mode: keyring/);
    assert.match(doctor.stdout, /Switch home:/);
    assert.match(doctor.stdout, /Status: healthy/);

    const doctorJson = await h.run(['doctor', '--json']);
    assert.equal(doctorJson.code, 0);
    assertNoSecrets(doctorJson.stdout, secrets);
    assert.equal((JSON.parse(doctorJson.stdout) as { ok: boolean }).ok, true);

    const removed = await h.run(['remove', 'build-bot']);
    assert.equal(removed.code, 0);
    assert.match(removed.stdout, /Removed build-bot/);
    assert.match(removed.stdout, /left intact/);

    const logoutUnsaved = await h.run(['logout']);
    assert.equal(logoutUnsaved.code, 1);
    assert.match(logoutUnsaved.stderr, /not saved/);

    const logoutDiscarded = await h.run(['logout', '--discard-unsaved']);
    assert.equal(logoutDiscarded.code, 0);
    assert.match(logoutDiscarded.stdout, /Cleared active Codex session/);

    const logoutEmpty = await h.run(['logout']);
    assert.equal(logoutEmpty.code, 0);
    assert.match(logoutEmpty.stdout, /No active Codex session to clear/);
  });

  function startTty(
    h: ReturnType<typeof makeHarness>,
    argv: readonly string[],
    onChunk?: (part: string, write: (chunk: string) => void) => void,
  ) {
    const { input, output, stdin, stdout } = makeFakeTtyStreams();
    const stderr = new PassThrough();
    let text = '';
    const write = (chunk: string) => setImmediate(() => input.write(chunk));
    output.on('data', (c: Buffer) => {
      const part = c.toString('utf8');
      text += part;
      onChunk?.(part, write);
    });
    stderr.on('data', (c: Buffer) => {
      text += c.toString('utf8');
    });
    const done = runWithTtyWatchdog(
      input,
      () => text,
      () =>
        runCli([...argv, '--no-color'], {
          stdin,
          stdout,
          stderr,
          isTTY: true,
          env: { REDUCED_MOTION: '1', LC_ALL: 'C' },
          keyring: h.keyring,
          activeStore: h.activeStore,
          service: h.service,
        }),
    );
    return { input, stdin, done, getText: () => text };
  }

  async function answerPrompt(h: ReturnType<typeof makeHarness>, argv: string[], answer: string) {
    let prompts = 0;
    const run = startTty(h, argv, (part, write) => {
      if (!/\[y\/n\]|\[S\](?:ave|保存)/i.test(part)) return;
      prompts++;
      write(prompts === 1 ? answer : 'n\r');
    });
    const code = await run.done;
    assert.equal(run.stdin.isRaw, false);
    return { code, prompts, text: run.getText() };
  }

  void it('cancels unsaved switches and logouts on cancel, Esc, or Ctrl+C', async (t) => {
    const h = makeHarness(t);
    await h.activeStore.write(makeTestChatGptSecret('work@example.com'));
    await h.service.saveCurrentAccount({ alias: 'work' });
    await h.activeStore.write(makeTestChatGptSecret('personal@example.com'));
    const before = await h.service.listAccounts();
    for (const argv of [['use', 'work'], ['logout']]) {
      for (const key of ['c\r', 'n\r', '\u001b', '\u0003']) {
        const { code, text, prompts } = await answerPrompt(h, argv, key);
        assert.equal(code, 1);
        assert.equal(prompts, 1);
        assert.match(text, /\[d\]iscard/i);
        assert.match(text, /cancelled/i);
        assert.deepEqual(await h.service.listAccounts(), before);
      }
    }
  });

  void it('saves unsaved logins before switching or logging out on Enter', async (t) => {
    const h = makeHarness(t);
    await h.activeStore.write(makeTestChatGptSecret('work@example.com'));
    await h.service.saveCurrentAccount({ alias: 'work' });
    await h.activeStore.write(makeTestChatGptSecret('personal@example.com'));
    const switched = await answerPrompt(h, ['use', 'work'], '\r');
    assert.equal(switched.code, 0, switched.text);
    assert.match(switched.text, /switching to "work"/);
    assert.match(switched.text, /Auto-saved.*personal/);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'work');
    await h.activeStore.write(makeTestChatGptSecret('other@example.com'));
    const logout = await answerPrompt(h, ['logout', '-l', 'zh'], '\r');
    assert.equal(logout.code, 0, logout.text);
    assert.match(logout.text, /已保存.*other/);
    const list = await h.service.listAccounts();
    assert.equal(list.status.signedIn, false);
    assert.deepEqual(
      list.accounts.map((a) => a.email),
      ['work@example.com', 'personal@example.com', 'other@example.com'],
    );
    assert.match((await h.run(['list'])).stdout, /gpt-switch use work/);
  });

  void it('reports successful desktop restart and remaining CLI sessions separately', async (t) => {
    const h = makeHarness(t);
    await h.activeStore.write(makeTestChatGptSecret('work@example.com'));
    await h.service.saveCurrentAccount({ alias: 'work' });
    await h.activeStore.write(makeTestChatGptSecret('home@example.com'));
    await h.service.saveCurrentAccount({ alias: 'home' });
    h.setProcesses([
      { pid: 1, kind: 'codex-cli', command: 'codex' },
      { pid: 2, kind: 'codex-app', command: 'Codex' },
    ]);
    const result = await h.run(['use', 'work', '--force', '--restart-app']);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Switched home -> work/);
    assert.match(result.stdout, /Restarted Codex.app/);
    assert.match(result.stdout, /Exit and reopen Codex CLI/);
    assert.doesNotMatch(result.stdout, /Restart Codex.app|Exit and reopen Codex\.app/);
  });

  void it('lets Esc cancel a running-process prompt before add can clear the login', async (t) => {
    const h = makeHarness(t);
    await h.activeStore.write(makeTestChatGptSecret('work@example.com'));
    await h.service.saveCurrentAccount({ alias: 'work' });
    h.setProcesses([
      { pid: 123, kind: 'codex-cli', command: 'codex' },
      { pid: 456, kind: 'codex-ide', host: 'Cursor', command: 'codex' },
    ]);
    const before = await h.service.listAccounts();
    const result = await answerPrompt(h, ['add'], '\u001b');
    assert.equal(result.code, 1);
    assert.match(result.text, /Codex CLI \(pid 123\)/);
    assert.match(result.text, /Cursor Codex \(pid 456\)/);
    assert.match(result.text, /overwrite/i);
    assert.match(result.text, /cancelled/i);
    assert.deepEqual(await h.service.listAccounts(), before);
  });

  void it('rejects extra targets before changing the active login or saved accounts', async (t) => {
    const h = makeHarness(t);
    await h.activeStore.write(makeTestApiKeySecret());
    await h.service.saveCurrentAccount({ alias: 'work' });
    const before = await h.service.listAccounts();
    for (const args of [
      ['logout', 'personal'],
      ['rm', 'work', 'personal'],
      ['save', 'work', '-a', 'personal'],
    ]) {
      assert.equal((await h.run(args)).code, 1);
      assert.deepEqual(await h.service.listAccounts(), before);
    }
  });

  void it('keeps guided add prompts out of redirected JSON output', async (t) => {
    const h = makeHarness(t);
    const { input, stdin, stdout: stderr } = makeFakeTtyStreams();
    const stdout = new PassThrough();
    const json: string[] = [];
    const prompts: string[] = [];
    stdout.on('data', (chunk: Buffer) => json.push(chunk.toString()));
    stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      prompts.push(text);
      if (text.includes('codex login')) fs.writeFileSync(path.join(h.codexHome, 'auth.json'), makeTestApiKeySecret());
    });
    const code = await runWithTtyWatchdog(
      input,
      () => prompts.join(''),
      () =>
        runCli(['add', 'work', '--json', '--no-color'], {
          stdin,
          stdout,
          stderr,
          env: { LC_ALL: 'C' },
          service: h.service,
          keyring: h.keyring,
        }),
    );
    assert.equal(code, 0, prompts.join(''));
    assert.match(prompts.join(''), /codex login/);
    assert.equal((JSON.parse(json.join('')) as { account: { alias: string } }).account.alias, 'work');
  });

  void it('enforces interactive TTY guards for remove --json, non-TTY add, and zh localized output', async (t) => {
    const h = makeHarness(t);
    await h.activeStore.write(makeTestChatGptSecret('alice@example.com'));
    await h.service.saveCurrentAccount({ alias: 'work' });

    const nonTtyAdd = await h.run(['add']);
    assert.equal(nonTtyAdd.code, 1);
    assert.match(nonTtyAdd.stderr, /requires an interactive terminal/);

    const { stdin, stdout } = makeFakeTtyStreams();
    const stderr = new PassThrough();
    const errChunks: string[] = [];
    stderr.on('data', (c: Buffer) => errChunks.push(c.toString('utf8')));
    const refuseJsonRemove = await runCli(['remove', 'work', '--json'], {
      stdin,
      stdout,
      stderr,
      isTTY: true,
      env: { LC_ALL: 'C' },
      keyring: h.keyring,
      activeStore: h.activeStore,
      service: h.service,
    });
    assert.equal(refuseJsonRemove, 1);
    assert.match(errChunks.join(''), /without --force/);

    const zhCurrent = await h.run(['current', '--lang', 'zh']);
    assert.equal(zhCurrent.code, 0);
    assert.match(zhCurrent.stdout, /已保存/);

    const badDoctor = await runCli(['doctor'], {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      isTTY: false,
      env: { LC_ALL: 'C' },
      keyring: h.keyring,
      activeStore: h.activeStore,
      service: h.service,
      runDoctorFn: () =>
        Promise.resolve({
          ok: false,
          platform: 'darwin',
          nodeVersion: '24.1.0',
          codexHome: h.codexHome,
          storeMode: 'ephemeral',
          switchHome: h.switchHome,
          checks: [{ id: 'codex-store', severity: 'fail', summary: 'ephemeral unsupported' }],
        }),
    });
    assert.equal(badDoctor, 1);
  });

  void it('runs interactive CLI guided add and rolls back cleanly on Esc', async (t) => {
    const h = makeHarness(t);
    await h.activeStore.write(makeTestChatGptSecret('first@example.com', { accountId: 'ws-first' }));
    await h.service.saveCurrentAccount({ alias: 'first' });

    const cancelRun = startTty(h, ['add']);
    await delay(50);
    cancelRun.input.write('\u001b');
    assert.equal(await cancelRun.done, 1);
    assert.match(cancelRun.getText(), /Restored previous active account/);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'first');

    const replies = ['first', 'bad!', 'second'];
    const okRun = startTty(h, ['add'], (part, write) => {
      if (!part.includes('Alias [')) return;
      const answer = replies.shift();
      write(answer === undefined ? '\u0003' : answer + '\r');
    });
    await delay(50);
    await h.activeStore.write(
      makeTestChatGptSecret('second@example.com', { accountId: 'ws-second', planType: 'plus' }),
    );
    assert.equal(await okRun.done, 0);
    assert.equal(replies.length, 0);
    assert.match(okRun.getText(), /already used/);
    assert.match(okRun.getText(), /Detected second@example\.com \[plus\]/);
    assert.match(okRun.getText(), /Saved second <second@example\.com> \[plus\]/);
  });
});
