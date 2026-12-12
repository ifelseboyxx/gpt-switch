import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { CODEX_KEYRING_SERVICE } from '../../core/constants.ts';
import { computeCodexKeyringAccount, resolveCodexAuthPath } from '../../core/paths.ts';
import { MacosKeychainLimitError } from '../../keyring/macos.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import {
  createCodexActiveStore,
  decodeMacosHexJsonIfNeeded,
  EphemeralCodexStoreError,
  UnsupportedCodexStoreError,
} from '../active-store.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-codex-store-'));
}

void describe('decodeMacosHexJsonIfNeeded', () => {
  void it('decodes even-length 0x7b hex strings that parse as plain JSON objects and leaves other strings untouched', () => {
    const json = '{"auth_mode":"chatgpt","tokens":{"refresh_token":"rt_123"}}';
    const hexLower = Buffer.from(json, 'utf8').toString('hex');
    const hexUpper = hexLower.toUpperCase();

    assert.equal(decodeMacosHexJsonIfNeeded(json), json);
    assert.equal(decodeMacosHexJsonIfNeeded(hexLower), json);
    assert.equal(decodeMacosHexJsonIfNeeded(hexUpper), json);

    // Non-JSON hex, array hex, odd-length hex, and non-7b hex must be preserved verbatim.
    assert.equal(decodeMacosHexJsonIfNeeded('7bdeadbeef'), '7bdeadbeef');
    const arrayHex = Buffer.from('[1,2,3]', 'utf8').toString('hex');
    assert.equal(decodeMacosHexJsonIfNeeded(arrayHex), arrayHex);
    assert.equal(decodeMacosHexJsonIfNeeded('7b7'), '7b7');
    assert.equal(decodeMacosHexJsonIfNeeded('opaque-secret'), 'opaque-secret');
  });
});

void describe('createCodexActiveStore', () => {
  void it('reads, writes, deletes, and checks health in file mode', async () => {
    const dir = makeTempDir();
    try {
      const keyring = createMemoryKeyring();
      const store = createCodexActiveStore({ codexHome: dir, mode: 'file', keyring, platform: 'darwin' });

      assert.deepEqual(await store.read(), { raw: null, location: 'none' });
      assert.equal(await store.delete(), false);

      const payload = '{"OPENAI_API_KEY":"sk-test-1234567890123456"}';
      assert.equal(await store.write(payload), 'file');
      assert.deepEqual(await store.read(), { raw: payload, location: 'file' });

      const health = await store.checkHealth();
      assert.equal(health.ok, true);
      assert.equal(health.mode, 'file');
      assert.equal(health.authFilePresent, true);
      assert.equal(health.keyringEntryPresent, null);

      assert.equal(await store.delete(), true);
      assert.deepEqual(await store.read(), { raw: null, location: 'none' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('compacts JSON, decodes macOS hex readback, and cleans fallback auth.json in keyring mode', async () => {
    const dir = makeTempDir();
    try {
      const keyring = createMemoryKeyring();
      const store = createCodexActiveStore({ codexHome: dir, mode: 'keyring', keyring, platform: 'darwin' });
      const authPath = resolveCodexAuthPath(dir);
      fs.writeFileSync(authPath, '{"stale":true}', 'utf8');

      const prettyJson = '{\n  "auth_mode": "chatgpt",\n  "tokens": {\n    "account_id": "ws-1"\n  }\n}\n';
      assert.equal(await store.write(prettyJson), 'keyring');
      assert.equal(fs.existsSync(authPath), false);

      const accountKey = computeCodexKeyringAccount(dir);
      assert.equal(
        await keyring.get(CODEX_KEYRING_SERVICE, accountKey),
        '{"auth_mode":"chatgpt","tokens":{"account_id":"ws-1"}}',
      );

      // Simulate macOS security -w returning hex-encoded JSON.
      const hexJson = Buffer.from('{\n  "auth_mode": "chatgpt"\n}', 'utf8').toString('hex');
      await keyring.set(CODEX_KEYRING_SERVICE, accountKey, hexJson);
      assert.deepEqual(await store.read(), { raw: '{\n  "auth_mode": "chatgpt"\n}', location: 'keyring' });

      const health = await store.checkHealth();
      assert.equal(health.ok, true);
      assert.equal(health.keyringEntryPresent, true);

      fs.writeFileSync(authPath, '{"leftover":true}', 'utf8');
      assert.equal(await store.delete(), true);
      assert.equal(fs.existsSync(authPath), false);
      assert.equal(await keyring.get(CODEX_KEYRING_SERVICE, accountKey), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('refuses Windows keyring mode unless allowWindowsDirectKeyring is enabled', async () => {
    const dir = makeTempDir();
    try {
      const keyring = createMemoryKeyring();
      const blocked = createCodexActiveStore({ codexHome: dir, mode: 'keyring', keyring, platform: 'win32' });

      await assert.rejects(() => blocked.read(), UnsupportedCodexStoreError);
      await assert.rejects(() => blocked.write('{}'), UnsupportedCodexStoreError);
      await assert.rejects(() => blocked.delete(), UnsupportedCodexStoreError);

      const health = await blocked.checkHealth();
      assert.equal(health.ok, false);
      assert.match(health.detail, /Secrets/i);
      assert.match(health.detail, /"file"/);

      const allowed = createCodexActiveStore({
        codexHome: dir,
        mode: 'keyring',
        keyring,
        platform: 'win32',
        allowWindowsDirectKeyring: true,
      });
      assert.equal(await allowed.write('{"ok":true}'), 'keyring');
      assert.deepEqual(await allowed.read(), { raw: '{"ok":true}', location: 'keyring' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('falls back from keyring to auth.json in auto mode and clears stale keyring entry on write failure', async () => {
    const dir = makeTempDir();
    try {
      const baseKeyring = createMemoryKeyring();
      const accountKey = computeCodexKeyringAccount(dir);
      const stalePayload = '{"auth_mode":"chatgpt","tokens":{"account_id":"stale-ws"}}';
      const largePayload = JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: { account_id: 'fresh-ws', pad: 'x'.repeat(4200) },
      });

      await baseKeyring.set(CODEX_KEYRING_SERVICE, accountKey, stalePayload);

      let failWrites = true;
      const limitKeyring = {
        ...baseKeyring,
        set(service: string, account: string, secret: string): Promise<void> {
          if (failWrites) {
            return Promise.reject(new MacosKeychainLimitError(4300));
          }
          return baseKeyring.set(service, account, secret);
        },
      };

      const store = createCodexActiveStore({ codexHome: dir, mode: 'auto', keyring: limitKeyring, platform: 'darwin' });
      assert.equal(await store.write(largePayload), 'file');

      // Stale keyring item MUST be deleted so Codex auto load does not read stale-ws!
      assert.equal(await baseKeyring.get(CODEX_KEYRING_SERVICE, accountKey), null);
      assert.deepEqual(await store.read(), { raw: largePayload, location: 'file' });

      // When keyring writes succeed again, auth.json is cleaned up and keyring takes precedence.
      failWrites = false;
      assert.equal(await store.write('{"auth_mode":"chatgpt","tokens":{"account_id":"new-kr"}}'), 'keyring');
      assert.equal(fs.existsSync(resolveCodexAuthPath(dir)), false);
      assert.deepEqual(await store.read(), {
        raw: '{"auth_mode":"chatgpt","tokens":{"account_id":"new-kr"}}',
        location: 'keyring',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('requires a confirmed empty keyring before reading the auto fallback', async (t) => {
    const dir = makeTempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const denied = new Error('keyring locked');
    const keyring = { ...createMemoryKeyring(), get: () => Promise.reject(denied) };
    const store = createCodexActiveStore({ codexHome: dir, mode: 'auto', keyring, platform: 'darwin' });

    await assert.rejects(store.read(), denied);
    fs.writeFileSync(resolveCodexAuthPath(dir), '{"stale":true}');
    await assert.rejects(store.read(), denied);
    assert.equal((await store.checkHealth()).ok, false);
  });

  void it('leaves the fallback unchanged when clearing the auto keyring fails', async (t) => {
    const dir = makeTempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const denied = new Error('keyring delete denied');
    const memory = createMemoryKeyring();
    const keyring = {
      ...memory,
      set: () => Promise.reject(new MacosKeychainLimitError(4300)),
      delete: () => Promise.reject(denied),
    };
    const store = createCodexActiveStore({ codexHome: dir, mode: 'auto', keyring, platform: 'darwin' });
    await memory.set(CODEX_KEYRING_SERVICE, store.keyringAccount, '{"active":true}');
    const authPath = resolveCodexAuthPath(dir);
    fs.writeFileSync(authPath, '{"old":true}');

    await assert.rejects(store.delete(), denied);
    assert.equal(fs.readFileSync(authPath, 'utf8'), '{"old":true}');
    await assert.rejects(store.write('{"new":true}'), denied);
    assert.equal(fs.readFileSync(authPath, 'utf8'), '{"old":true}');
    assert.deepEqual(await store.read(), { raw: '{"active":true}', location: 'keyring' });
  });

  void it('preserves auth.json symlinks on file writes and refuses to unlink them', async (t) => {
    const dir = makeTempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const keyring = createMemoryKeyring();
    const authPath = resolveCodexAuthPath(dir);
    const target = path.join(dir, 'target.json');
    fs.writeFileSync(target, '{}');
    fs.symlinkSync(target, authPath);
    const file = createCodexActiveStore({ codexHome: dir, mode: 'file', keyring, platform: 'darwin' });
    await file.write('{"file":true}');
    await assert.rejects(file.delete(), /symlink/);

    for (const mode of ['keyring', 'auto'] as const) {
      const store = createCodexActiveStore({ codexHome: dir, mode, keyring, platform: 'darwin' });
      await keyring.set(CODEX_KEYRING_SERVICE, store.keyringAccount, '{"active":true}');
      await assert.rejects(store.delete(), /symlink/);
      await assert.rejects(store.write('{"new":true}'), /symlink/);
      assert.deepEqual(await store.read(), { raw: '{"active":true}', location: 'keyring' });
    }
    assert.equal(fs.readlinkSync(authPath), target);
    assert.equal(fs.readFileSync(target, 'utf8'), '{"file":true}');
  });

  void it('uses auth.json safely in Windows auto mode and reports opaque Windows Secrets in health', async () => {
    const dir = makeTempDir();
    try {
      let keyringTouched = false;
      const keyring = {
        ...createMemoryKeyring(),
        get(): Promise<string | null> {
          keyringTouched = true;
          return Promise.resolve(null);
        },
        set(): Promise<void> {
          keyringTouched = true;
          return Promise.resolve();
        },
      };

      const store = createCodexActiveStore({ codexHome: dir, mode: 'auto', keyring, platform: 'win32' });
      assert.equal(await store.write('{"ok":true}'), 'file');
      assert.deepEqual(await store.read(), { raw: '{"ok":true}', location: 'file' });
      const health = await store.checkHealth();
      assert.equal(health.ok, true);
      assert.match(health.detail, /auth\.json/i);
      assert.equal(keyringTouched, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('throws EphemeralCodexStoreError and reports unhealthy in ephemeral mode', async () => {
    const dir = makeTempDir();
    try {
      const store = createCodexActiveStore({
        codexHome: dir,
        mode: 'ephemeral',
        keyring: createMemoryKeyring(),
        platform: 'darwin',
      });
      await assert.rejects(() => store.read(), EphemeralCodexStoreError);
      await assert.rejects(() => store.write('{}'), EphemeralCodexStoreError);
      await assert.rejects(() => store.delete(), EphemeralCodexStoreError);
      const health = await store.checkHealth();
      assert.equal(health.ok, false);
      assert.equal(health.mode, 'ephemeral');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
