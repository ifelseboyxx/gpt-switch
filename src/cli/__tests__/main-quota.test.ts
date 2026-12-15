import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, type TestContext } from 'node:test';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { QuotaWindow, SwitcherServiceDeps } from '../../types.ts';
import { runCli } from '../main.ts';
import { makeTestChatGptSecret } from './tty.ts';

type ReadQuota = NonNullable<SwitcherServiceDeps['readQuota']>;

const FIVE_HOURS = 300;
const ONE_WEEK = 10080;

function makeHarness(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-cli-quota-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex');
  const switchHome = path.join(root, 'switch');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
  let readQuota: ReadQuota = () => Promise.reject(new Error('quota not stubbed'));
  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    codexHome,
    switchHome,
    platform: 'darwin',
    detectProcesses: () => Promise.resolve([]),
    restartDesktopApp: () => Promise.resolve({ restarted: false, reason: 'skipped' }),
    readQuota: (...args) => readQuota(...args),
  });

  const run = async (argv: readonly string[]) => {
    const stdout = Object.assign(new PassThrough(), { columns: 100 });
    const stderr = new PassThrough();
    const out: string[] = [];
    const err: string[] = [];
    stdout.on('data', (c: Buffer) => out.push(c.toString('utf8')));
    stderr.on('data', (c: Buffer) => err.push(c.toString('utf8')));
    const code = await runCli(argv, {
      stdout,
      stderr,
      isTTY: false,
      env: { CODEX_HOME: codexHome, GPT_SWITCH_HOME: switchHome },
      keyring,
      activeStore,
      service,
    });
    return { code, stdout: out.join(''), stderr: err.join('') };
  };

  return {
    service,
    run,
    signIn: (name: string) =>
      activeStore.write(makeTestChatGptSecret(`${name}@example.com`, { accountId: `ws-${name}` })),
    stubQuota: (next: ReadQuota) => {
      readQuota = next;
    },
  };
}

function windows(fiveHour: number, weekly: number): QuotaWindow[] {
  return [
    { minutes: FIVE_HOURS, remainingPercent: fiveHour, resetsAtMs: null },
    { minutes: ONE_WEEK, remainingPercent: weekly, resetsAtMs: null },
  ];
}

void describe('quota CLI commands', () => {
  void it('refreshes quota explicitly and shows the saved snapshot in list and current', async (t) => {
    const h = makeHarness(t);
    await h.signIn('work');
    await h.service.saveCurrentAccount({ alias: 'work' });

    const before = await h.run(['list']);
    assert.doesNotMatch(before.stdout, /5h/);

    h.stubQuota(() => Promise.resolve(windows(62, 40)));
    const quota = await h.run(['quota']);
    assert.equal(quota.code, 0);
    assert.match(quota.stdout, /work/);
    assert.match(quota.stdout, /5h .*62% left/);
    assert.match(quota.stdout, /7d .*40% left/);

    h.stubQuota(() => Promise.reject(new Error('list and current must stay offline')));
    assert.match((await h.run(['list'])).stdout, /work[^\n]*5h 62% · 7d 40%/);
    assert.match((await h.run(['current'])).stdout, /Quota +5h 62% · 7d 40%/);

    h.stubQuota(() => Promise.resolve(windows(10, 5)));
    const json = await h.run(['quota', '--json']);
    const parsed = JSON.parse(json.stdout) as { persisted: boolean; quota: { windows: QuotaWindow[] } };
    assert.equal(parsed.persisted, true);
    assert.equal(parsed.quota.windows[0]?.remainingPercent, 10);
    assert.doesNotMatch(json.stdout, /access_token|refresh_token/);
  });

  void it('refreshes quota for the new account after use --quota and keeps the switch on failure', async (t) => {
    const h = makeHarness(t);
    await h.signIn('first');
    await h.service.saveCurrentAccount({ alias: 'first' });
    await h.signIn('second');
    await h.service.saveCurrentAccount({ alias: 'second' });

    h.stubQuota((credential) => {
      assert.equal(credential.email, 'first@example.com');
      return Promise.resolve(windows(88, 70));
    });
    const switched = await h.run(['use', 'first', '--quota']);
    assert.equal(switched.code, 0);
    assert.match(switched.stdout, /Quota +5h 88%/);

    h.stubQuota(() => Promise.reject(new Error('private failure detail')));
    const failed = await h.run(['use', 'second', '--quota']);
    assert.equal(failed.code, 0);
    assert.match(failed.stdout, /Switch succeeded, but quota refresh failed/);
    assert.doesNotMatch(failed.stdout, /private failure detail/);
    assert.equal((await h.service.getCurrentStatus()).matchedAccount?.alias, 'second');

    const misuse = await h.run(['list', '--quota']);
    assert.notEqual(misuse.code, 0);
    assert.match(misuse.stderr, /--quota requires current or use/);
  });
});
