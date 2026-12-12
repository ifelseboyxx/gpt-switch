import { defaultCommandRunner } from '../core/command-runner.ts';
import { sanitizeDiagnosticText } from '../core/guards.ts';
import type { KeyringBackend, KeyringHealth, LinuxKeyringOptions } from '../types.ts';

const SECRET_TOOL_BIN = 'secret-tool';
const LOGIN_COLLECTION = 'login';
const MISSING_BIN_MESSAGE = 'Linux Secret Service CLI "secret-tool" not found. Install libsecret-tools / libsecret.';

function isMissingBinaryError(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function scrubSecretText(raw: string, secret: string): string {
  if (secret.length === 0) return raw;
  return raw.split(secret).join('[REDACTED]');
}

export function createLinuxKeyring(options: LinuxKeyringOptions = {}): KeyringBackend {
  const runCommand = options.runCommand ?? defaultCommandRunner;

  return {
    platform: 'linux',

    async get(service: string, account: string): Promise<string | null> {
      try {
        const res = await runCommand(SECRET_TOOL_BIN, ['lookup', 'service', service, 'username', account]);
        if (res.code === 0) {
          const value = res.stdout.replace(/\r?\n$/, '');
          return value.length > 0 ? value : null;
        }
        if (res.stderr.trim().length === 0) return null;
        const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
        throw new Error(`Linux secret-tool read failed (exit ${res.code}): ${detail}`);
      } catch (err: unknown) {
        if (isMissingBinaryError(err)) {
          throw new Error(MISSING_BIN_MESSAGE);
        }
        throw err;
      }
    },

    async set(service: string, account: string, secret: string): Promise<void> {
      const label = `Password for '${account}' on '${service}'`;
      try {
        const loginRes = await runCommand(
          SECRET_TOOL_BIN,
          ['store', `--collection=${LOGIN_COLLECTION}`, `--label=${label}`, 'service', service, 'username', account],
          { stdin: secret },
        );
        if (loginRes.code === 0) return;

        const defaultRes = await runCommand(
          SECRET_TOOL_BIN,
          ['store', `--label=${label}`, 'service', service, 'username', account],
          { stdin: secret },
        );
        if (defaultRes.code !== 0) {
          const defaultErr = defaultRes.stderr.trim();
          const rawErr = defaultErr.length > 0 ? defaultErr : loginRes.stderr.trim();
          const detail = sanitizeDiagnosticText(scrubSecretText(rawErr, secret), `exit ${defaultRes.code}`);
          throw new Error(`Linux secret-tool write failed: ${detail}`);
        }
      } catch (err: unknown) {
        if (isMissingBinaryError(err)) {
          throw new Error(MISSING_BIN_MESSAGE);
        }
        throw err;
      }
    },

    async delete(service: string, account: string): Promise<boolean> {
      const existing = await this.get(service, account);
      if (existing === null) return false;
      try {
        const res = await runCommand(SECRET_TOOL_BIN, ['clear', 'service', service, 'username', account]);
        if (res.code !== 0) {
          const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
          throw new Error(`Linux secret-tool delete failed (exit ${res.code}): ${detail}`);
        }
        return true;
      } catch (err: unknown) {
        if (isMissingBinaryError(err)) {
          throw new Error(MISSING_BIN_MESSAGE);
        }
        throw err;
      }
    },

    async checkHealth(): Promise<KeyringHealth> {
      try {
        const res = await runCommand(SECRET_TOOL_BIN, ['--version']);
        if (res.code === 0) {
          return {
            ok: true,
            backend: 'Linux Secret Service (secret-tool)',
            detail: sanitizeDiagnosticText(res.stdout, 'secret-tool is available.'),
          };
        }
        return {
          ok: false,
          backend: 'Linux Secret Service (secret-tool)',
          detail: sanitizeDiagnosticText(res.stderr, `secret-tool exited with code ${res.code}.`),
        };
      } catch (err: unknown) {
        if (isMissingBinaryError(err)) {
          return {
            ok: false,
            backend: 'Linux Secret Service (secret-tool)',
            detail:
              'secret-tool not found on PATH. Install libsecret-tools (Debian/Ubuntu) or libsecret (Fedora/Arch).',
          };
        }
        return {
          ok: false,
          backend: 'Linux Secret Service (secret-tool)',
          detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'secret-tool check failed.'),
        };
      }
    },
  };
}
