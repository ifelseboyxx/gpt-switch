import { defaultCommandRunner } from '../core/command-runner.ts';
import { hasControlChars, sanitizeDiagnosticText } from '../core/guards.ts';
import type { KeyringBackend, KeyringHealth, MacosKeyringOptions } from '../types.ts';

export const MACOS_INTERACTIVE_MAX_LINE_BYTES = 4080;

const SECURITY_BIN = '/usr/bin/security';
const ERR_SEC_ITEM_NOT_FOUND = 44;
const SAFE_KEYCHAIN_ARG_RE = /^[A-Za-z0-9._:@+#| /-]+$/;
const PRINTABLE_ASCII_RE = /^[ -~]+$/;

export class MacosKeychainLimitError extends Error {
  readonly lineBytes: number;
  readonly maxBytes: number;

  constructor(lineBytes: number, maxBytes: number = MACOS_INTERACTIVE_MAX_LINE_BYTES, message?: string) {
    super(
      message ??
        `Secret exceeds macOS /usr/bin/security interactive stdin limit (${lineBytes} > ${maxBytes} UTF-8 bytes).`,
    );
    this.name = 'MacosKeychainLimitError';
    this.lineBytes = lineBytes;
    this.maxBytes = maxBytes;
  }
}

function assertSafeIdentifier(label: string, value: string): void {
  if (value.length === 0 || value.trim() !== value || hasControlChars(value) || !SAFE_KEYCHAIN_ARG_RE.test(value)) {
    throw new Error(`Unsafe macOS Keychain ${label} identifier.`);
  }
}

function assertSafeKeychainPath(keychainPath: string): void {
  if (
    keychainPath.length === 0 ||
    keychainPath.trim() !== keychainPath ||
    hasControlChars(keychainPath) ||
    /["\\]/.test(keychainPath)
  ) {
    throw new Error('Unsafe macOS Keychain path.');
  }
}

function escapeInteractiveDoubleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildInteractiveAddLine(service: string, account: string, secret: string, keychainPath?: string): string {
  assertSafeIdentifier('service', service);
  assertSafeIdentifier('account', account);
  if (keychainPath !== undefined) {
    assertSafeKeychainPath(keychainPath);
  }
  const targetSuffix = keychainPath !== undefined ? ` "${keychainPath}"` : '';

  if (PRINTABLE_ASCII_RE.test(secret)) {
    const escaped = escapeInteractiveDoubleQuoted(secret);
    const line = `add-generic-password -U -s "${service}" -a "${account}" -w "${escaped}"${targetSuffix}\n`;
    const lineBytes = Buffer.byteLength(line, 'utf8');
    if (lineBytes <= MACOS_INTERACTIVE_MAX_LINE_BYTES) {
      return line;
    }
    throw new MacosKeychainLimitError(lineBytes, MACOS_INTERACTIVE_MAX_LINE_BYTES);
  }

  const hex = Buffer.from(secret, 'utf8').toString('hex');
  const line = `add-generic-password -U -s "${service}" -a "${account}" -X "${hex}"${targetSuffix}\n`;
  const lineBytes = Buffer.byteLength(line, 'utf8');
  if (lineBytes <= MACOS_INTERACTIVE_MAX_LINE_BYTES) {
    return line;
  }
  throw new MacosKeychainLimitError(lineBytes, MACOS_INTERACTIVE_MAX_LINE_BYTES);
}

function isNotFoundFailure(code: number, stderr: string): boolean {
  return code === ERR_SEC_ITEM_NOT_FOUND || /could not be found in the keychain/i.test(stderr);
}

export function createMacosKeyring(options: MacosKeyringOptions = {}): KeyringBackend {
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const keychainPath = options.keychainPath;

  const withTarget = (args: readonly string[]): string[] =>
    keychainPath !== undefined ? [...args, keychainPath] : [...args];

  const deleteEntry = async (service: string, account: string): Promise<boolean> => {
    assertSafeIdentifier('service', service);
    assertSafeIdentifier('account', account);
    const res = await runCommand(SECURITY_BIN, withTarget(['delete-generic-password', '-s', service, '-a', account]));
    if (res.code === 0) return true;
    if (isNotFoundFailure(res.code, res.stderr)) return false;
    const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
    throw new Error(`macOS Keychain delete failed (exit ${res.code}): ${detail}`);
  };

  const getEntry = async (service: string, account: string): Promise<string | null> => {
    assertSafeIdentifier('service', service);
    assertSafeIdentifier('account', account);
    const res = await runCommand(
      SECURITY_BIN,
      withTarget(['find-generic-password', '-s', service, '-a', account, '-w']),
    );
    if (res.code === 0) {
      return res.stdout.replace(/\r?\n$/, '');
    }
    if (isNotFoundFailure(res.code, res.stderr)) return null;
    const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
    throw new Error(`macOS Keychain read failed (exit ${res.code}): ${detail}`);
  };

  return {
    platform: 'darwin',

    get: getEntry,

    async set(service: string, account: string, secret: string): Promise<void> {
      const stdin = buildInteractiveAddLine(service, account, secret, keychainPath);
      let failure: string;
      try {
        const res = await runCommand(SECURITY_BIN, ['-i'], { stdin });
        if (res.code === 0 && !/security:\s+SecKeychain/i.test(res.stderr)) return;
        failure = `exit ${res.code}`;
      } catch (err: unknown) {
        failure = err instanceof Error && err.message.includes('timed out') ? 'timed out' : 'command failed';
      }

      // A timeout can arrive after publication. A different value may belong to a concurrent login.
      const observed = await getEntry(service, account);
      if (observed === secret) return;
      throw new Error(`macOS Keychain write failed (${failure}).`);
    },

    delete: deleteEntry,

    async checkHealth(): Promise<KeyringHealth> {
      try {
        const res = await runCommand(SECURITY_BIN, withTarget(['show-keychain-info']));
        if (res.code === 0) {
          return {
            ok: true,
            backend: 'macOS Keychain (/usr/bin/security -i)',
            detail:
              keychainPath !== undefined
                ? `Custom keychain accessible: ${keychainPath}`
                : 'Default login keychain is accessible.',
          };
        }
        return {
          ok: false,
          backend: 'macOS Keychain (/usr/bin/security -i)',
          detail: sanitizeDiagnosticText(res.stderr, `Keychain inaccessible (exit ${res.code}).`),
        };
      } catch (err: unknown) {
        return {
          ok: false,
          backend: 'macOS Keychain (/usr/bin/security -i)',
          detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Keychain check failed.'),
        };
      }
    },
  };
}
