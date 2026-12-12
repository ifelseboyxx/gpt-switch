import fs from 'node:fs';
import path from 'node:path';

import { resolveCodexStoreMode } from '../core/codex-config.ts';
import { CODEX_KEYRING_SERVICE, MAX_CREDENTIAL_BYTES } from '../core/constants.ts';
import {
  assertNotSymlinkSync,
  atomicWriteCodexAuthFileSync,
  readBoundedFileFollowingSymlinksSync,
} from '../core/fs-utils.ts';
import { isRecord, sanitizeDiagnosticText } from '../core/guards.ts';
import { computeCodexKeyringAccount, resolveCodexAuthPath, resolveCodexHome } from '../core/paths.ts';
import { canonicalizeCredentialPayload } from '../core/token-codec.ts';
import type {
  CodexActiveLocation,
  CodexActiveReadResult,
  CodexActiveStore,
  CodexActiveStoreHealth,
  CodexActiveStoreOptions,
} from '../types.ts';

const EVEN_HEX_RE = /^(?:[0-9a-fA-F]{2})+$/;

const EPHEMERAL_STORE_MESSAGE =
  'Codex cli_auth_credentials_store is set to "ephemeral". Credentials exist only in Codex process memory and cannot be read or switched externally. Set cli_auth_credentials_store to "keyring", "auto", or "file" in config.toml.';

const WINDOWS_KEYRING_UNSUPPORTED_MESSAGE =
  'Codex CLI on Windows in "keyring" mode stores credentials in Codex\'s internal Secrets backend rather than a direct Generic Credential entry. Set cli_auth_credentials_store = "file" in config.toml (or use "auto" mode) to switch accounts.';

export class EphemeralCodexStoreError extends Error {
  constructor(message: string = EPHEMERAL_STORE_MESSAGE) {
    super(message);
    this.name = 'EphemeralCodexStoreError';
  }
}

export class UnsupportedCodexStoreError extends Error {
  constructor(message: string = WINDOWS_KEYRING_UNSUPPORTED_MESSAGE) {
    super(message);
    this.name = 'UnsupportedCodexStoreError';
  }
}

// macOS /usr/bin/security find-generic-password -w emits hex when a stored payload
// contains non-printable bytes (such as newlines or non-ASCII UTF-8). Decode back
// to UTF-8 only when it starts with 0x7b ('{') and parses as a plain JSON object.
export function decodeMacosHexJsonIfNeeded(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) return raw;
  if (
    trimmed.length < 4 ||
    trimmed.length % 2 !== 0 ||
    !EVEN_HEX_RE.test(trimmed) ||
    trimmed.slice(0, 2).toLowerCase() !== '7b'
  ) {
    return raw;
  }
  try {
    const decoded = Buffer.from(trimmed, 'hex').toString('utf8');
    const parsed: unknown = JSON.parse(decoded);
    return isRecord(parsed) ? decoded : raw;
  } catch {
    return raw;
  }
}

function deleteAuthFileSync(authPath: string): boolean {
  assertNotSymlinkSync(authPath);
  try {
    fs.unlinkSync(authPath);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false;
    }
    throw err;
  }
}

function isAuthFilePresentSync(authPath: string): boolean {
  try {
    return fs.statSync(authPath).isFile();
  } catch {
    return false;
  }
}

function checkCodexHomeDirError(codexHome: string): string | null {
  try {
    const stat = fs.statSync(codexHome);
    if (!stat.isDirectory()) {
      return `CODEX_HOME path is not a directory: ${codexHome}`;
    }
    return null;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    return sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'CODEX_HOME is inaccessible.');
  }
}

export function createCodexActiveStore(options: CodexActiveStoreOptions): CodexActiveStore {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const codexHome = options.codexHome !== undefined ? path.resolve(options.codexHome) : resolveCodexHome(env);
  const mode = options.mode ?? resolveCodexStoreMode(codexHome, env);
  const keyring = options.keyring;
  const keyringService = CODEX_KEYRING_SERVICE;
  const keyringAccount = computeCodexKeyringAccount(codexHome);
  const authPath = resolveCodexAuthPath(codexHome);
  const windowsKeyringBlocked = platform === 'win32' && options.allowWindowsDirectKeyring !== true;
  const useFile = mode === 'file' || (mode === 'auto' && windowsKeyringBlocked);

  const readFileActive = (): CodexActiveReadResult => {
    const raw = readBoundedFileFollowingSymlinksSync(authPath, MAX_CREDENTIAL_BYTES);
    return { raw, location: raw !== null ? 'file' : 'none' };
  };

  const writeFileActive = (rawSecret: string): CodexActiveLocation => {
    atomicWriteCodexAuthFileSync(authPath, rawSecret);
    return 'file';
  };

  return {
    codexHome,
    mode,
    keyringService,
    keyringAccount,

    async read(): Promise<CodexActiveReadResult> {
      if (mode === 'ephemeral') {
        throw new EphemeralCodexStoreError();
      }
      if (useFile) return readFileActive();
      if (windowsKeyringBlocked) throw new UnsupportedCodexStoreError();

      const raw = await keyring.get(keyringService, keyringAccount);
      if (raw !== null) return { raw: decodeMacosHexJsonIfNeeded(raw), location: 'keyring' };
      return mode === 'auto' ? readFileActive() : { raw: null, location: 'none' };
    },

    async write(rawSecret: string): Promise<CodexActiveLocation> {
      if (mode === 'ephemeral') {
        throw new EphemeralCodexStoreError();
      }
      if (useFile) return writeFileActive(rawSecret);
      if (windowsKeyringBlocked) throw new UnsupportedCodexStoreError();

      assertNotSymlinkSync(authPath);
      const { canonical } = canonicalizeCredentialPayload(rawSecret);
      try {
        await keyring.set(keyringService, keyringAccount, canonical);
      } catch (err) {
        if (mode === 'keyring') throw err;
        await keyring.delete(keyringService, keyringAccount);
        return writeFileActive(rawSecret);
      }
      deleteAuthFileSync(authPath);
      return 'keyring';
    },

    async delete(): Promise<boolean> {
      if (mode === 'ephemeral') {
        throw new EphemeralCodexStoreError();
      }
      if (useFile) return deleteAuthFileSync(authPath);
      if (windowsKeyringBlocked) throw new UnsupportedCodexStoreError();

      assertNotSymlinkSync(authPath);
      const keyringRemoved = await keyring.delete(keyringService, keyringAccount);
      const fileRemoved = deleteAuthFileSync(authPath);
      return keyringRemoved || fileRemoved;
    },

    async checkHealth(): Promise<CodexActiveStoreHealth> {
      const authFilePresent = isAuthFilePresentSync(authPath);

      if (mode === 'ephemeral') {
        return {
          ok: false,
          mode,
          codexHome,
          keyringAccount,
          detail: EPHEMERAL_STORE_MESSAGE,
          authFilePresent,
          keyringEntryPresent: null,
        };
      }

      if (mode === 'file') {
        const dirError = checkCodexHomeDirError(codexHome);
        return {
          ok: dirError === null,
          mode,
          codexHome,
          keyringAccount,
          detail:
            dirError ??
            (authFilePresent
              ? 'Codex file store ready (auth.json present).'
              : 'Codex file store ready (no active auth.json).'),
          authFilePresent,
          keyringEntryPresent: null,
        };
      }

      const dirError = mode === 'auto' ? checkCodexHomeDirError(codexHome) : null;
      if (windowsKeyringBlocked) {
        return {
          ok: mode === 'auto' && dirError === null,
          mode,
          codexHome,
          keyringAccount,
          detail:
            mode === 'keyring'
              ? WINDOWS_KEYRING_UNSUPPORTED_MESSAGE
              : (dirError ??
                'Windows auto mode uses auth.json because Codex Windows Secrets keyring storage is opaque.'),
          authFilePresent,
          keyringEntryPresent: null,
        };
      }

      const health = { mode, codexHome, keyringAccount, authFilePresent };
      try {
        const kh = await keyring.checkHealth();
        if (!kh.ok) {
          return { ...health, ok: false, detail: kh.detail, keyringEntryPresent: null };
        }
        const entry = await keyring.get(keyringService, keyringAccount);
        const keyringEntryPresent = entry !== null;
        return {
          ...health,
          ok: dirError === null,
          detail:
            dirError ??
            (keyringEntryPresent
              ? `Codex ${mode} store ready (active keyring entry present).`
              : `Codex ${mode} store ready (no active keyring entry).`),
          keyringEntryPresent,
        };
      } catch (err: unknown) {
        return {
          ...health,
          ok: false,
          detail: sanitizeDiagnosticText(
            err instanceof Error ? err.message : String(err),
            'Failed to probe Codex keyring entry.',
          ),
          keyringEntryPresent: null,
        };
      }
    },
  };
}
