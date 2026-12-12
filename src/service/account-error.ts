import { EphemeralCodexStoreError, UnsupportedCodexStoreError } from '../codex/active-store.ts';
import { sanitizeDiagnosticText } from '../core/guards.ts';
import type { AccountIssue } from '../types.ts';

export type { AccountIssue };

const STORE_DIAGNOSTIC_MAX_CHARS = 320;

export class AccountError extends Error {
  readonly issue: AccountIssue;

  constructor(issue: AccountIssue, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AccountError';
    this.issue = issue;
  }
}

export function sessionChanged(): AccountError {
  return new AccountError({ code: 'session-changed' }, 'Active session changed. Check "gpt-switch current" and retry.');
}

export function backupFingerprintMismatch(alias: string): AccountError {
  return new AccountError(
    { code: 'backup-fingerprint', alias },
    `Vault fingerprint mismatch for "${alias}". Run "gpt-switch doctor" to inspect.`,
  );
}

export function rollbackFailure(error: unknown): AccountIssue {
  return {
    code: 'rollback-failed',
    sessionChanged: error instanceof AccountError && error.issue.code === 'session-changed',
    detail: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error), ''),
  };
}

export function rethrowStoreError(error: unknown): never {
  if (error instanceof EphemeralCodexStoreError) {
    const detail = sanitizeDiagnosticText(
      error.message,
      'Codex credential store is ephemeral and cannot be managed externally.',
      STORE_DIAGNOSTIC_MAX_CHARS,
    );
    throw new AccountError({ code: 'ephemeral-store', detail }, detail, { cause: error });
  }
  if (error instanceof UnsupportedCodexStoreError) {
    const detail = sanitizeDiagnosticText(
      error.message,
      'Codex credential store mode is unsupported on this platform.',
      STORE_DIAGNOSTIC_MAX_CHARS,
    );
    throw new AccountError({ code: 'unsupported-store', detail }, detail, { cause: error });
  }
  throw error;
}
