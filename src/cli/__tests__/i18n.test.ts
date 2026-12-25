import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { DoctorReport } from '../../types.ts';
import { formatHelpText } from '../format.ts';
import { getCliMessages } from '../i18n-cli.ts';
import { normalizeCliLocale, resolveCliLocale } from '../i18n.ts';
import { runCli } from '../main.ts';
import {
  clipAnsiLine,
  formatIdentity,
  formatRelativeTime,
  formatSessionIdentity,
  stripAnsi,
  truncateEnd,
  visibleLength,
} from '../ui-tokens.ts';
import { makeFakeTtyStreams, makeTestChatGptSecret } from './tty.ts';

async function runCliIsolated(
  argv: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv; readonly seededEmail?: string } = {},
): Promise<string> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-i18n-'));
  try {
    const codexHome = path.join(tmpRoot, 'codex');
    const switchHome = path.join(tmpRoot, 'switch');
    fs.mkdirSync(codexHome, { recursive: true });
    const keyring = createMemoryKeyring();
    const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring });
    if (options.seededEmail !== undefined) {
      await activeStore.write(makeTestChatGptSecret(options.seededEmail, { planType: 'plus' }));
    }
    const service = createAccountSwitcherService({
      keyring,
      activeStore,
      codexHome,
      switchHome,
      detectProcesses: () => Promise.resolve([]),
    });
    const fakeDoctor: DoctorReport = {
      ok: true,
      platform: 'darwin',
      nodeVersion: 'v24.1.0',
      codexHome,
      storeMode: 'file',
      switchHome,
      checks: [{ id: 'keyring-health', severity: 'ok', summary: 'macOS Keychain reachable' }],
    };
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const chunks: string[] = [];
    stdout.on('data', (c: Buffer) => chunks.push(c.toString('utf8')));
    const code = await runCli(argv, {
      stdout,
      stderr,
      isTTY: false,
      env: options.env ?? {},
      keyring,
      activeStore,
      service,
      runDoctorFn: () => Promise.resolve(fakeDoctor),
    });
    assert.equal(code, 0);
    return chunks.join('');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

void describe('CLI locale normalization and resolution', () => {
  void it('normalizes standard en/zh tags and rejects invalid tags', () => {
    assert.equal(normalizeCliLocale('en'), 'en');
    assert.equal(normalizeCliLocale('en-US'), 'en');
    assert.equal(normalizeCliLocale('zh'), 'zh');
    assert.equal(normalizeCliLocale('zh-CN'), 'zh');
    assert.equal(normalizeCliLocale('zh_CN.UTF-8'), 'zh');
    assert.equal(normalizeCliLocale('zh_Hans'), 'zh');
    assert.equal(normalizeCliLocale('zh-foo'), null);
    assert.equal(normalizeCliLocale('fr'), null);
    assert.equal(normalizeCliLocale(''), null);
  });

  void it('auto-detects locale from LC_ALL/LC_MESSAGES/LANG and honors explicit flag overrides', () => {
    assert.equal(resolveCliLocale(undefined, {}), 'en');
    assert.equal(resolveCliLocale(undefined, { LANG: 'zh_CN.UTF-8' }), 'zh');
    assert.equal(resolveCliLocale(undefined, { LC_MESSAGES: 'zh_TW.UTF-8', LANG: 'en_US.UTF-8' }), 'zh');
    assert.equal(resolveCliLocale(undefined, { LC_ALL: 'C', LANG: 'zh_CN.UTF-8' }), 'en');
    assert.equal(resolveCliLocale('en', { LC_ALL: 'zh_CN.UTF-8' }), 'en');
    assert.equal(resolveCliLocale('zh', { LC_ALL: 'C' }), 'zh');
  });
});

void describe('Identity formatting, CJK width, and localized relative time', () => {
  void it('formats ChatGPT email with plan badge and API key hints cleanly', () => {
    assert.equal(
      formatIdentity({ alias: 'work', email: 'alice@acme.com', planType: 'pro', authKind: 'chatgpt' }),
      'work <alice@acme.com> [pro]',
    );
    assert.equal(
      formatIdentity({ alias: 'personal', email: 'alice@gmail.com', planType: null, authKind: 'chatgpt' }),
      'personal <alice@gmail.com>',
    );
    assert.equal(
      formatIdentity({ alias: 'ci', email: null, authKind: 'apikey', apiKeyHint: 'sk-...1234' }),
      'ci · API key (sk-...1234)',
    );
    assert.equal(
      formatSessionIdentity({ email: null, authKind: 'apikey', apiKeyHint: 'sk-...9876' }),
      'API key (sk-...9876)',
    );
    assert.equal(
      formatSessionIdentity({ email: 'dev@acme.com', planType: 'plus', authKind: 'chatgpt' }),
      'dev@acme.com [plus]',
    );
  });

  void it('measures East Asian full-width characters as 2 columns and clips cleanly', () => {
    assert.equal(visibleLength('中文'), 4);
    assert.equal(visibleLength('┌  当前  ● work'), 15);
    assert.equal(visibleLength('\x1b[36;1m本地切换中\x1b[0m'), 10);

    const clipped = clipAnsiLine('\x1b[32;1m当前账号已切换完成\x1b[0m', 10);
    assert.ok(visibleLength(clipped) <= 10);
    assert.equal(clipped.endsWith('\x1b[0m'), true);
    assert.equal(stripAnsi(clipped), '当前账号');
    assert.equal(truncateEnd('当前账号已切换', 10), '当前账...');
  });

  void it('formats relative timestamps in en and zh', () => {
    const nowMs = Date.parse('2026-12-08T10:00:00Z');
    assert.equal(formatRelativeTime('2026-12-08T09:59:40Z', nowMs), 'just now');
    assert.equal(formatRelativeTime('2026-12-08T09:56:00Z', nowMs), '4m ago');
    assert.equal(formatRelativeTime('2026-12-08T09:59:40Z', nowMs, 'zh'), '刚刚');
    assert.equal(formatRelativeTime('2026-12-08T09:56:00Z', nowMs, 'zh'), '4分钟前');
    assert.equal(formatRelativeTime('2026-12-07T19:00:00Z', nowMs, 'zh'), '15小时前');
    assert.equal(formatRelativeTime('2026-12-05T10:00:00Z', nowMs, 'zh'), '3天前');
    assert.equal(formatRelativeTime('2026-11-20T10:00:00Z', nowMs, 'zh'), '11月20日');
  });
});

void describe('CLI and TUI language switching', () => {
  void it('marks an auth.json active slot as plaintext in switch output', () => {
    assert.match(getCliMessages('en').switchDone('a', 'b', 'file'), /auth\.json \(plaintext\)/);
    assert.match(getCliMessages('zh').switchDone('a', 'b', 'file'), /auth\.json（明文）/);
    assert.doesNotMatch(getCliMessages('en').switchDone('a', 'b', 'keyring'), /plaintext/);
  });

  void it('auto-detects Chinese help from LANG while honoring LC_ALL=C and --lang en overrides', async () => {
    const autoZh = await runCliIsolated(['--help'], { env: { LANG: 'zh_CN.UTF-8' } });
    assert.equal(autoZh.includes('离线切换 OpenAI Codex CLI 账号'), true);
    assert.equal(autoZh.includes('--lang'), true);
    assert.equal(autoZh.includes('--quota'), true);

    const lcAllEn = await runCliIsolated(['--help'], { env: { LC_ALL: 'C', LANG: 'zh_CN.UTF-8' } });
    assert.equal(lcAllEn.includes('Offline account switching for OpenAI Codex CLI'), true);

    const flagEn = await runCliIsolated(['--help', '--lang', 'en'], { env: { LC_ALL: 'zh_CN.UTF-8' } });
    assert.equal(flagEn.includes('Offline account switching for OpenAI Codex CLI'), true);
  });

  void it('renders aligned Chinese help, list, and doctor output while keeping JSON unchanged', async () => {
    const out = await runCliIsolated(['--help', '--lang', 'zh']);
    assert.equal(out.includes('Codex 联网'), true);
    const usageLine = formatHelpText('zh')
      .split('\n')
      .find((line) => line.includes('use <目标>'));
    assert.ok(usageLine !== undefined);
    const descStart = visibleLength(usageLine.slice(0, usageLine.indexOf('切换 Codex 活跃凭据')));
    assert.equal(descStart, 37);

    const zhList = await runCliIsolated(['list', '-l', 'zh']);
    assert.equal(zhList.includes('系统钥匙串 Vault 中暂无已保存账号'), true);
    assert.equal(zhList.includes('存储模式: file'), true);

    const zhDoctor = await runCliIsolated(['doctor', '--lang=zh']);
    assert.equal(zhDoctor.includes('Codex 目录:'), true);
    assert.equal(zhDoctor.includes('存储模式: file'), true);
    assert.equal(zhDoctor.includes('配置目录:'), true);
    assert.equal(zhDoctor.includes('状态: 健康'), true);

    const zhJson = await runCliIsolated(['list', '--lang', 'zh', '--json']);
    const parsed = JSON.parse(zhJson) as { accounts: unknown[] };
    assert.deepEqual(parsed.accounts, []);
  });

  void it('auto-detects Chinese TUI from LANG and honors LC_ALL=C and explicit --lang overrides', async () => {
    const runTuiOnce = async (argv: readonly string[], env: NodeJS.ProcessEnv, waitFor: string): Promise<string> => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-tui-i18n-'));
      try {
        const codexHome = path.join(tmpRoot, 'codex');
        const switchHome = path.join(tmpRoot, 'switch');
        fs.mkdirSync(codexHome, { recursive: true });
        const keyring = createMemoryKeyring();
        const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring });
        await activeStore.write(makeTestChatGptSecret('alex.work@acme.example', { planType: 'pro' }));
        const service = createAccountSwitcherService({
          keyring,
          activeStore,
          codexHome,
          switchHome,
          detectProcesses: () => Promise.resolve([]),
        });
        await service.saveCurrentAccount({ alias: 'work' });

        const { stdin, stdout, input, output } = makeFakeTtyStreams();
        const stderr = new PassThrough();
        const chunks: string[] = [];
        let settled = false;
        let resolveWait: (() => void) | null = null;
        output.on('data', (chunk: Buffer) => {
          chunks.push(chunk.toString('utf8'));
          if (!settled && stripAnsi(chunks.join('')).includes(waitFor)) {
            settled = true;
            resolveWait?.();
          }
        });
        const waitReady = new Promise<void>((resolve, reject) => {
          if (stripAnsi(chunks.join('')).includes(waitFor)) {
            resolve();
            return;
          }
          const timer = setTimeout(() => reject(new Error(`Timed out waiting for: ${waitFor}`)), 2000);
          resolveWait = () => {
            clearTimeout(timer);
            resolve();
          };
        });

        const done = runCli(argv, { stdin, stdout, stderr, isTTY: true, env, keyring, activeStore, service });
        await waitReady;
        input.write('q');
        const code = await done;
        assert.equal(code, 0);
        return stripAnsi(chunks.join(''));
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    };

    const autoZhOut = await runTuiOnce(
      [],
      { LANG: 'zh_CN.UTF-8', TERM: 'xterm-256color', REDUCED_MOTION: '1' },
      '当前  ● work',
    );
    assert.equal(autoZhOut.includes('当前  ● work'), true);
    assert.equal(autoZhOut.includes('[q] 退出'), true);

    const lcAllEnOut = await runTuiOnce(
      [],
      { LC_ALL: 'C', LANG: 'zh_CN.UTF-8', TERM: 'xterm-256color', REDUCED_MOTION: '1' },
      'Active',
    );
    assert.equal(lcAllEnOut.includes('Active'), true);
    assert.equal(lcAllEnOut.includes('al***@acme.example [pro]'), true);

    const flagEnOut = await runTuiOnce(
      ['--lang', 'en'],
      { LANG: 'zh_CN.UTF-8', TERM: 'xterm-256color', REDUCED_MOTION: '1' },
      'Active',
    );
    assert.equal(flagEnOut.includes('Active'), true);

    const zhOut = await runTuiOnce(
      ['--lang', 'zh'],
      { LC_ALL: 'C', TERM: 'xterm-256color', REDUCED_MOTION: '1' },
      '当前  ● work',
    );
    assert.equal(zhOut.includes('当前  ● work'), true);
    assert.equal(zhOut.includes('[q] 退出'), true);
  });
});
