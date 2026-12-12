import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CODEX_KEYRING_SERVICE, MACOS_KEYCHAIN_ENV } from '../../core/constants.ts';
import type { CommandRunOptions, CommandRunner } from '../../types.ts';
import { createPlatformKeyring } from '../index.ts';
import { createLinuxKeyring } from '../linux.ts';
import { createMacosKeyring, MACOS_INTERACTIVE_MAX_LINE_BYTES, MacosKeychainLimitError } from '../macos.ts';
import { createWindowsKeyring } from '../windows.ts';

interface RecordedCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin?: string;
}

void describe('macOS keyring adapter', () => {
  void it('accepts Codex service with space and account with pipe, and writes ~3.8KB JSON via escaped -w stdin', async () => {
    const calls: RecordedCall[] = [];
    const runner: CommandRunner = (command, args, options?: CommandRunOptions) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === 'find-generic-password') {
        return Promise.resolve({
          code: 44,
          stdout: '',
          stderr: 'The specified item could not be found in the keychain.',
        });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    const service = CODEX_KEYRING_SERVICE;
    const account = 'cli|0123456789abcdef';
    const largeJson = JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        id_token: `hdr.${'A'.repeat(1800)}.sig`,
        access_token: `hdr.${'B'.repeat(1800)}.sig`,
        refresh_token: 'rt_escaped\\path_"quote"',
      },
    });
    assert.equal(largeJson.length > 3700 && largeJson.length < 3900, true);

    await keyring.set(service, account, largeJson);

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.args, ['-i']);
    const stdinLine = calls[0]?.stdin ?? '';
    assert.ok(stdinLine.startsWith('add-generic-password -U -s "Codex Auth" -a "cli|0123456789abcdef" -w "'));
    assert.equal(stdinLine.includes('\\"auth_mode\\":\\"chatgpt\\"'), true);
    assert.equal(stdinLine.includes('\\\\path_'), true);
    assert.equal(Buffer.byteLength(stdinLine, 'utf8') <= MACOS_INTERACTIVE_MAX_LINE_BYTES, true);
  });

  void it('uses -X hex encoding over stdin for non-ASCII or multiline secrets within the 4080-byte line limit', async () => {
    const calls: RecordedCall[] = [];
    const runner: CommandRunner = (command, args, options?: CommandRunOptions) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === 'find-generic-password') {
        return Promise.resolve({ code: 44, stdout: '', stderr: 'could not be found in the keychain' });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    const secret = '{\n  "note": "café"\n}';
    await keyring.set('Codex Auth', 'cli|abcdef0123456789', secret);

    const expectedHex = Buffer.from(secret, 'utf8').toString('hex');
    assert.equal(calls[0]?.stdin?.includes(`-X "${expectedHex}"`), true);
  });

  void it('throws MacosKeychainLimitError above 4080 bytes without touching existing keychain item or falling back to argv', async () => {
    const calls: RecordedCall[] = [];
    const runner: CommandRunner = (command, args, options?: CommandRunOptions) => {
      calls.push({ command, args, stdin: options?.stdin });
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    const tooLargeAscii = JSON.stringify({ payload: 'x'.repeat(4050) });
    await assert.rejects(
      () => keyring.set('Codex Auth', 'cli|0123456789abcdef', tooLargeAscii),
      (err: unknown) => {
        assert.equal(err instanceof MacosKeychainLimitError, true);
        if (err instanceof MacosKeychainLimitError) {
          assert.equal(err.maxBytes, MACOS_INTERACTIVE_MAX_LINE_BYTES);
          assert.equal(err.lineBytes > MACOS_INTERACTIVE_MAX_LINE_BYTES, true);
        }
        return true;
      },
    );
    assert.equal(calls.length, 0);

    const tooLargeUtf8 = `${'é'.repeat(1100)}`;
    await assert.rejects(
      () => keyring.set('Codex Auth', 'cli|0123456789abcdef', tooLargeUtf8),
      MacosKeychainLimitError,
    );
    assert.equal(calls.length, 0);
  });

  void it('rejects unsafe identifiers with leading/trailing spaces, quotes, backslashes, or control chars', async () => {
    const runner: CommandRunner = () => Promise.resolve({ code: 44, stdout: '', stderr: 'not found' });
    const keyring = createMacosKeyring({ runCommand: runner });

    assert.equal(await keyring.get('Codex Auth', 'cli|0123456789abcdef'), null);
    for (const bad of [' Codex Auth', 'Codex Auth ', 'Codex"Auth', 'Codex\\Auth', 'Codex\nAuth', 'Codex\tAuth', '']) {
      await assert.rejects(() => keyring.get(bad, 'cli|0123456789abcdef'), /Unsafe macOS Keychain/);
    }
  });

  void it('preserves previous entry on write failure and scrubs raw, escaped, and hex secret variants from errors', async () => {
    const oldSecret = '{"prev":"keep-me"}';
    const newSecret = '{"secret":"opaque-leak-guard-9911","path":"a\\\\b"}';
    const escapedNew = newSecret.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const hexNew = Buffer.from(newSecret, 'utf8').toString('hex');
    let stored: string | null = oldSecret;
    const runner: CommandRunner = (_command, args) => {
      if (args[0] === 'delete-generic-password') stored = null;
      if (args[0] === '-i') {
        return Promise.resolve({
          code: 1,
          stdout: '',
          stderr: `security: SecKeychain error raw=${newSecret} esc=${escapedNew} hex=${hexNew}`,
        });
      }
      return Promise.resolve({ code: 0, stdout: stored ?? '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    await assert.rejects(
      () => keyring.set('Codex Auth', 'cli|0123456789abcdef', newSecret),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /write failed/i);
        assert.equal(msg.includes('opaque-leak-guard-9911'), false);
        assert.equal(msg.includes(escapedNew), false);
        assert.equal(msg.includes(hexNew), false);
        return true;
      },
    );
    assert.equal(stored, oldSecret);
  });

  void it('keeps a verified update after a timeout and never deletes a concurrent replacement', async () => {
    const next = '{"token":"new-val"}';
    for (const observed of [next, '{"token":"another-login"}']) {
      let stored = 'old';
      const keyring = createMacosKeyring({
        runCommand: (_command, args) => {
          if (args[0] === 'delete-generic-password') stored = '';
          if (args[0] === '-i') {
            stored = observed;
            return Promise.reject(new Error('Command timed out'));
          }
          return Promise.resolve({ code: 0, stdout: stored, stderr: '' });
        },
      });
      const pending = keyring.set('Codex Auth', 'cli|0123456789abcdef', next);
      if (observed === next) await pending;
      else await assert.rejects(pending, /timed out/);
      assert.equal(stored, observed);
    }
  });

  void it('honors GPT_SWITCH_MACOS_KEYCHAIN in createPlatformKeyring and supports Linux and Windows adapters', async () => {
    const darwinCalls: RecordedCall[] = [];
    const darwinKeyring = createPlatformKeyring({
      platform: 'darwin',
      env: { [MACOS_KEYCHAIN_ENV]: '/tmp/custom.keychain-db' },
      runCommand: (command, args, options) => {
        darwinCalls.push({ command, args, stdin: options?.stdin });
        return Promise.resolve({ code: 0, stdout: 'ok\n', stderr: '' });
      },
    });
    assert.equal(await darwinKeyring.get('Codex Auth', 'cli|0123456789abcdef'), 'ok');
    assert.equal(darwinCalls[0]?.args.at(-1), '/tmp/custom.keychain-db');

    const linuxCalls: RecordedCall[] = [];
    const linuxKeyring = createLinuxKeyring({
      runCommand: (command, args, options) => {
        linuxCalls.push({ command, args, stdin: options?.stdin });
        if (args.includes('--collection=login')) {
          return Promise.resolve({ code: 1, stdout: '', stderr: 'no login collection' });
        }
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
    });
    await linuxKeyring.set('Codex Auth', 'cli|0123456789abcdef', 'linux-secret');
    assert.equal(linuxCalls.length, 2);
    assert.equal(linuxCalls[0]?.stdin, 'linux-secret');
    assert.equal(linuxCalls[1]?.args.includes('--collection=login'), false);

    const winCalls: RecordedCall[] = [];
    const winKeyring = createWindowsKeyring({
      runCommand: (command, args, options) => {
        winCalls.push({ command, args, stdin: options?.stdin });
        if (options?.stdin?.includes('[GptSwitchCredInterop]::CredWrite(')) {
          return Promise.resolve({ code: 0, stdout: 'OK\n', stderr: '' });
        }
        const b64 = Buffer.from('{"ok":true}', 'utf8').toString('base64');
        return Promise.resolve({ code: 0, stdout: `FOUND:${b64}\n`, stderr: '' });
      },
    });
    await winKeyring.set('Codex Auth', 'cli|0123456789abcdef', '{"ok":true}');
    assert.equal(await winKeyring.get('Codex Auth', 'cli|0123456789abcdef'), '{"ok":true}');
    assert.equal(winCalls[0]?.stdin?.includes('GptSwitchCredInterop'), true);
    await assert.rejects(() => winKeyring.get("bad'service", 'acct'), /Unsafe Windows Credential Manager/);
    await assert.rejects(() => winKeyring.get('bad$service', 'acct'), /Unsafe Windows Credential Manager/);
    await assert.rejects(() => winKeyring.get(' leading', 'acct'), /Unsafe Windows Credential Manager/);
  });
});
