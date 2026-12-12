import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CHUNK_MANIFEST_V2_PREFIX, VAULT_KEYRING_SERVICE as VAULT } from '../../core/constants.ts';
import { deleteVaultSecret, readVaultSecret, writeVaultSecret } from '../chunked.ts';
import { MacosKeychainLimitError } from '../macos.ts';
import { createMemoryKeyring } from '../memory.ts';
import { createWindowsKeyring } from '../windows.ts';

const PROFILE = 'chatgpt:work@example.com/org-123';
const ORIGINAL = 'A'.repeat(3500);
const UPDATED = 'B'.repeat(3500);

void describe('chunked vault storage', () => {
  void it('uses two-generation chunk keys so mid-write failure preserves the prior generation', async () => {
    const base = createMemoryKeyring();
    await writeVaultSecret(base, VAULT, PROFILE, ORIGINAL);
    assert.equal(await readVaultSecret(base, VAULT, PROFILE), ORIGINAL);
    assert.notEqual(await base.get(VAULT, `${PROFILE}#g.0.0`), null);

    let failChunk = true;
    const flaky = {
      ...base,
      set(service: string, account: string, secret: string): Promise<void> {
        if (failChunk && account.includes('#g.1.1')) {
          return Promise.reject(new Error('injected mid-write failure'));
        }
        return base.set(service, account, secret);
      },
    };

    await assert.rejects(() => writeVaultSecret(flaky, VAULT, PROFILE, UPDATED), /injected mid-write failure/);
    assert.equal(await readVaultSecret(base, VAULT, PROFILE), ORIGINAL);
    assert.equal(await base.get(VAULT, `${PROFILE}#g.1.0`), null);

    failChunk = false;
    await writeVaultSecret(flaky, VAULT, PROFILE, UPDATED);
    assert.equal(await readVaultSecret(base, VAULT, PROFILE), UPDATED);
    assert.equal(await base.get(VAULT, `${PROFILE}#g.0.0`), null);
    assert.notEqual(await base.get(VAULT, `${PROFILE}#g.1.0`), null);
  });

  for (const failure of ['before commit', 'after commit', 'during readback'] as const) {
    void it(`preserves the active generation after a manifest timeout ${failure}`, async () => {
      const base = createMemoryKeyring();
      await writeVaultSecret(base, VAULT, PROFILE, ORIGINAL);
      assert.equal(await readVaultSecret(base, VAULT, PROFILE), ORIGINAL);

      let readback = false;
      const backend = {
        ...base,
        async set(service: string, account: string, secret: string): Promise<void> {
          if (account !== PROFILE) return base.set(service, account, secret);
          if (failure !== 'before commit') await base.set(service, account, secret);
          readback = true;
          throw new Error('manifest timeout');
        },
        get(service: string, account: string): Promise<string | null> {
          if (readback && failure === 'during readback') {
            return Promise.reject(new Error('keyring unavailable'));
          }
          return base.get(service, account);
        },
      };

      await assert.rejects(() => writeVaultSecret(backend, VAULT, PROFILE, UPDATED), /manifest timeout/);
      if (failure === 'before commit') {
        assert.equal(await readVaultSecret(base, VAULT, PROFILE), ORIGINAL);
        assert.equal(await base.get(VAULT, `${PROFILE}#g.1.0`), null);
      } else {
        assert.equal(await readVaultSecret(base, VAULT, PROFILE), UPDATED);
      }
    });
  }

  void it('detects tampered chunks, heals corrupt manifests on overwrite, and cleans orphans on shrink/delete', async () => {
    const backend = createMemoryKeyring();
    await writeVaultSecret(backend, VAULT, PROFILE, ORIGINAL);
    assert.equal(await readVaultSecret(backend, VAULT, PROFILE), ORIGINAL);

    await backend.set(VAULT, `${PROFILE}#g.0.0`, 'TAMPERED');
    await assert.rejects(() => readVaultSecret(backend, VAULT, PROFILE), /Integrity check failed/);

    await backend.set(VAULT, PROFILE, `${CHUNK_MANIFEST_V2_PREFIX}CORRUPT`);
    await backend.set(VAULT, `${PROFILE}#chunk.2`, 'orphan-legacy');
    await writeVaultSecret(backend, VAULT, PROFILE, 'small-secret');
    assert.equal(await readVaultSecret(backend, VAULT, PROFILE), 'small-secret');
    assert.equal(await backend.get(VAULT, `${PROFILE}#g.0.0`), null);
    assert.equal(await backend.get(VAULT, `${PROFILE}#chunk.2`), null);

    assert.equal(await deleteVaultSecret(backend, VAULT, PROFILE), true);
    assert.equal(await readVaultSecret(backend, VAULT, PROFILE), null);
  });

  void it('falls back to base64 chunks when single-item set throws MacosKeychainLimitError', async () => {
    const base = createMemoryKeyring();
    const nonAsciiSmall = 'é'.repeat(1100);
    const macLike = {
      ...base,
      set(service: string, account: string, secret: string): Promise<void> {
        if (account === PROFILE && !secret.startsWith(CHUNK_MANIFEST_V2_PREFIX)) {
          return Promise.reject(new MacosKeychainLimitError(4500));
        }
        return base.set(service, account, secret);
      },
    };

    await writeVaultSecret(macLike, VAULT, PROFILE, nonAsciiSmall);
    assert.equal(await readVaultSecret(base, VAULT, PROFILE), nonAsciiSmall);
    assert.notEqual(await base.get(VAULT, `${PROFILE}#g.0.0`), null);
  });

  void it('propagates chunk deletion failures in deleteVaultSecret and batches cleanup on Windows', async () => {
    const base = createMemoryKeyring();
    await writeVaultSecret(base, VAULT, PROFILE, ORIGINAL);

    const failingDelete = {
      ...base,
      delete(service: string, account: string): Promise<boolean> {
        if (account.endsWith('#g.0.1')) {
          return Promise.reject(new Error('keychain locked during delete'));
        }
        return base.delete(service, account);
      },
    };
    await assert.rejects(() => deleteVaultSecret(failingDelete, VAULT, PROFILE), /keychain locked during delete/);
    assert.notEqual(await base.get(VAULT, PROFILE), null);

    const calls: string[] = [];
    const winBackend = createWindowsKeyring({
      runCommand: (_command, _args, options) => {
        const script = options?.stdin ?? '';
        calls.push(script);
        return Promise.resolve({ code: 0, stdout: script.includes('::CredRead(') ? 'NOT_FOUND' : 'OK', stderr: '' });
      },
    });
    await writeVaultSecret(winBackend, VAULT, PROFILE, ORIGINAL);
    const cleanupScripts = calls.filter((script) => script.includes('[GptSwitchCredInterop]::CredDelete('));
    assert.equal(cleanupScripts.length, 1);
    assert.equal(cleanupScripts[0]?.includes(`${PROFILE}#g.0.2`), true);
    assert.equal(cleanupScripts[0]?.includes(`${PROFILE}#g.0.0'`), false);
  });
});
