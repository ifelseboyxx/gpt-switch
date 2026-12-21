import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, type TestContext } from 'node:test';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { VAULT_KEYRING_SERVICE } from '../../core/constants.ts';
import { AliasValidationError } from '../../core/guards.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { AccountError, type AccountIssue } from '../../service/account-error.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import { formatDiagnostic } from '../diagnostics.ts';
import { runCli } from '../main.ts';
import { makeTestChatGptSecret } from './tty.ts';

async function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-diag-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex');
  const switchHome = path.join(root, 'switch');
  fs.mkdirSync(codexHome, { recursive: true });
  const keyring = createMemoryKeyring();
  const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring });
  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    codexHome,
    switchHome,
    detectProcesses: () => Promise.resolve([]),
  });

  const activate = (email: string, accountId?: string, refreshToken?: string) =>
    activeStore.write(makeTestChatGptSecret(email, { accountId, refreshToken }));

  await activate('a@example.com', 'ws-a', 'rt_work_11111111111111111111');
  const work = await service.saveCurrentAccount({ alias: 'work' });
  await activate('b@example.com', 'ws-b', 'rt_home_22222222222222222222');
  const home = await service.saveCurrentAccount({ alias: 'home' });

  const diagnostic = async (...args: string[]) => {
    const stderr = new PassThrough();
    const code = await runCli(['--lang', 'zh', ...args], { service, keyring, activeStore, stderr, isTTY: false });
    assert.equal(code, 1);
    return String(stderr.read());
  };
  return { keyring, activeStore, service, activate, work: work.account, home: home.account, diagnostic };
}

void describe('CLI diagnostics', () => {
  void it('distinguishes missing target backups from stale outgoing backups', async (t) => {
    const { keyring, service, diagnostic, home } = await setup(t);
    assert.equal((await service.switchAccount('work')).changed, true);
    await service.switchAccount('home');
    await keyring.delete(VAULT_KEYRING_SERVICE, home.id);
    assert.match(await diagnostic('use', 'work'), /home.*备份.*gpt-switch save/);
    await service.saveCurrentAccount();
    await service.switchAccount('work');
    await keyring.delete(VAULT_KEYRING_SERVICE, home.id);
    assert.match(await diagnostic('use', 'home'), /home.*codex login.*gpt-switch save/);
    assert.match(await diagnostic('use', 'home', '--lang', 'en'), /Vault credential missing for "home"/);
  });

  void it('directs users to inspect mismatched backups without leaking raw contents', async (t) => {
    const { keyring, service, diagnostic, work } = await setup(t);
    assert.equal((await service.switchAccount('work')).changed, true);
    await service.switchAccount('home');
    await keyring.set(
      VAULT_KEYRING_SERVICE,
      work.id,
      makeTestChatGptSecret('a@example.com', { accountId: 'ws-a', refreshToken: 'rt_tampered_9999999999999999' }),
    );
    assert.match(await diagnostic('use', 'work'), /work.*指纹.*gpt-switch doctor/);
    await keyring.set(
      VAULT_KEYRING_SERVICE,
      work.id,
      makeTestChatGptSecret('unknown@example.com', { accountId: 'ws-other' }),
    );
    const mismatch = await diagnostic('use', 'work');
    assert.match(mismatch, /work.*身份.*gpt-switch doctor/);
    assert.doesNotMatch(mismatch, /unknown@example/);
  });

  void it('reports multi-workspace ambiguous email cleanly in en and zh', async (t) => {
    const { activate, service, diagnostic } = await setup(t);
    await activate('shared@example.com', 'ws-one', 'rt_shared_1111111111111111');
    await service.saveCurrentAccount({ alias: 'shared-1' });
    await activate('shared@example.com', 'ws-two', 'rt_shared_2222222222222222');
    await service.saveCurrentAccount({ alias: 'shared-2' });

    const zhMsg = await diagnostic('use', 'shared@example.com');
    assert.match(zhMsg, /2 个已保存账号共用邮箱/);
    assert.match(zhMsg, /gpt-switch list/);

    const enMsg = await diagnostic('use', 'shared@example.com', '--lang', 'en');
    assert.match(enMsg, /Multiple saved accounts \(2\) share email/);
  });

  void it('keeps alias conflicts, validation rules, typo hints, and secret redaction actionable', async (t) => {
    const { diagnostic } = await setup(t);
    assert.match(await diagnostic('rename', 'work', 'home'), /别名.*home.*已.*其他/);
    assert.match(await diagnostic('rename', 'work', 'bad name'), /别名.*字母.*数字/);
    assert.match(await diagnostic('rename', 'work', 'a'.repeat(65)), /别名.*64/);
    assert.match(await diagnostic('use', 'wok'), /找不到.*wok.*work/);

    const leaked = await diagnostic('remove', 'sk-proj-supersecretkey1234567890');
    assert.match(leaked, /找不到.*REDACTED_API_KEY/);
    assert.doesNotMatch(leaked, /supersecretkey/);
  });

  void it('maps every AccountError.issue code and AliasValidationError reason in both locales', () => {
    const issues: readonly AccountIssue[] = [
      { code: 'backup-missing', alias: 'work' },
      { code: 'backup-stale', alias: 'work' },
      { code: 'backup-fingerprint', alias: 'work' },
      { code: 'backup-identity', alias: 'work' },
      { code: 'backup-verification', alias: 'work' },
      { code: 'credential-verification', alias: 'work' },
      { code: 'alias-conflict', alias: 'work' },
      { code: 'account-missing', query: 'wrk', suggestion: 'work' },
      { code: 'ambiguous-email', query: 'alice@example.com', count: 2 },
      { code: 'process-probe', detail: 'ps failed' },
      { code: 'process-running', detail: 'codex-cli (pid 12)' },
      { code: 'process-stop-failed', target: 'app', detail: 'timed out' },
      { code: 'process-stop-failed', target: 'daemon', detail: 'socket busy' },
      { code: 'unsaved', detail: 'alice@example.com' },
      { code: 'ephemeral-store', detail: 'ephemeral mode active' },
      { code: 'unsupported-store', detail: 'windows keyring unsupported' },
      { code: 'session-changed' },
      { code: 'no-session' },
      { code: 'no-previous' },
      { code: 'alias-exhausted' },
      { code: 'probe-cancelled' },
      { code: 'running-cancelled' },
      { code: 'unsaved-cancelled' },
      { code: 'index-failed' },
      { code: 'rollback-failed', sessionChanged: false, detail: 'EACCES' },
      { code: 'rollback-failed', sessionChanged: true, detail: '' },
    ];

    for (const issue of issues) {
      const err = new AccountError(issue, `English detail for ${issue.code}`, { cause: new Error('disk full') });
      const zh = formatDiagnostic(err, 'fallback', 'zh');
      const en = formatDiagnostic(err, 'fallback', 'en');
      assert.ok(zh.length > 0, `expected zh message for ${issue.code}`);
      assert.ok(en.includes(issue.code), `expected en message for ${issue.code}`);
      assert.equal(zh.includes('\x1b'), false);
    }

    assert.match(formatDiagnostic(new AliasValidationError('empty', 'empty'), 'fb', 'zh'), /不能为空/);
    assert.match(formatDiagnostic(new AliasValidationError('length', 'too long'), 'fb', 'zh'), /64/);
    assert.match(formatDiagnostic(new AliasValidationError('characters', 'bad'), 'fb', 'zh'), /英文字母或数字/);

    const unrecoveredZh = formatDiagnostic(
      new AccountError(
        { code: 'process-stop-failed', target: 'daemon', detail: 'timed out' },
        'Failed to stop Codex daemon.',
        undefined,
        ['app'],
      ),
      'fb',
      'zh',
    );
    assert.match(unrecoveredZh, /Codex\.app 已关闭且无法自动重开/);
  });

  void it('sanitizes raw JWTs, refresh tokens, API keys, and ANSI escapes from system errors', () => {
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6ImFAYi5jIn0.signature1234';
    const rawErr = new Error(`EACCES \x1b[31m${jwt} rt_secret_1234567890abcdef sk-secretkey1234567890abcdef`);
    const cleaned = formatDiagnostic(rawErr, 'fallback', 'en');
    assert.equal(cleaned.includes('\x1b'), false);
    assert.match(cleaned, /REDACTED_JWT/);
    assert.match(cleaned, /REDACTED_TOKEN/);
    assert.match(cleaned, /REDACTED_API_KEY/);
    assert.doesNotMatch(cleaned, /signature1234|secret_1234|secretkey/);
  });
});
