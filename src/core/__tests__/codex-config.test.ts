import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { isCodexStoreMode, parseCodexStoreModeFromToml, resolveCodexStoreMode } from '../codex-config.ts';
import { CODEX_STORE_ENV } from '../constants.ts';
import { computeCodexKeyringAccount } from '../paths.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-cfg-'));
}

void describe('codex-config', () => {
  void it('parses top-level cli_auth_credentials_store modes with quotes, comments, and casing', () => {
    assert.equal(isCodexStoreMode('file'), true);
    assert.equal(isCodexStoreMode('keyring'), true);
    assert.equal(isCodexStoreMode('auto'), true);
    assert.equal(isCodexStoreMode('ephemeral'), true);
    assert.equal(isCodexStoreMode('sqlite'), false);

    assert.equal(
      parseCodexStoreModeFromToml('# comment\ncli_auth_credentials_store = "keyring" # inline\n'),
      'keyring',
    );
    assert.equal(parseCodexStoreModeFromToml("cli_auth_credentials_store = 'AUTO'\n"), 'auto');
    assert.equal(parseCodexStoreModeFromToml('model = "gpt-5"\n'), null);
  });

  void it('stops parsing at the first TOML table header so profiles do not shadow root config', () => {
    const toml = ['model = "gpt-5"', '[profiles.work]', 'cli_auth_credentials_store = "keyring"'].join('\n');
    assert.equal(parseCodexStoreModeFromToml(toml), null);

    const rootAndProfile = [
      'cli_auth_credentials_store = "file"',
      '[profiles.work]',
      'cli_auth_credentials_store = "ephemeral"',
    ].join('\n');
    assert.equal(parseCodexStoreModeFromToml(rootAndProfile), 'file');
  });

  void it('throws on unsupported store modes in config.toml or environment override', () => {
    assert.throws(
      () => parseCodexStoreModeFromToml('cli_auth_credentials_store = "memory"\n'),
      /Unsupported cli_auth_credentials_store/,
    );

    const dir = makeTempDir();
    try {
      assert.throws(
        () => resolveCodexStoreMode(dir, { [CODEX_STORE_ENV]: 'cloud' }),
        /Unsupported GPT_SWITCH_CODEX_STORE/,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('resolves mode with env override priority, config.toml symlink support, and file default', () => {
    const dir = makeTempDir();
    try {
      assert.equal(resolveCodexStoreMode(dir, {}), 'file');

      const realConfig = path.join(dir, 'shared-config.toml');
      fs.writeFileSync(realConfig, 'cli_auth_credentials_store = "auto"\n', 'utf8');
      fs.symlinkSync(realConfig, path.join(dir, 'config.toml'));

      assert.equal(resolveCodexStoreMode(dir, {}), 'auto');
      assert.equal(resolveCodexStoreMode(dir, { [CODEX_STORE_ENV]: 'KEYRING' }), 'keyring');
      assert.equal(resolveCodexStoreMode(dir, { [CODEX_STORE_ENV]: 'ephemeral' }), 'ephemeral');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('computes deterministic Codex keyring account key matching canonical path', () => {
    const dir = makeTempDir();
    try {
      const realHome = path.join(dir, 'real-codex');
      fs.mkdirSync(realHome);
      const linkHome = path.join(dir, 'link-codex');
      fs.symlinkSync(realHome, linkHome);

      const fromReal = computeCodexKeyringAccount(realHome);
      const fromLink = computeCodexKeyringAccount(linkHome);
      assert.match(fromReal, /^cli\|[a-f0-9]{16}$/);
      assert.equal(fromLink, fromReal);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
