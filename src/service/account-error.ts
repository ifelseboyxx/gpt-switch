import { EphemeralCodexStoreError, UnsupportedCodexStoreError } from '../codex/active-store.ts';
import { sanitizeDiagnosticText } from '../core/guards.ts';
import type { AccountIssue, UnrecoveredProcessTarget } from '../types.ts';

export type { AccountIssue, UnrecoveredProcessTarget };

const STORE_DIAGNOSTIC_MAX_CHARS = 320;

export class AccountError extends Error {
  readonly issue: AccountIssue;
  readonly unrecoveredProcesses?: readonly UnrecoveredProcessTarget[];

  constructor(
    issue: AccountIssue,
    message: string,
    options?: ErrorOptions,
    unrecoveredProcesses?: readonly UnrecoveredProcessTarget[],
  ) {
    super(message, options);
    this.name = 'AccountError';
    this.issue = issue;
    if (unrecoveredProcesses !== undefined && unrecoveredProcesses.length > 0) {
      this.unrecoveredProcesses = unrecoveredProcesses;
    }
  }
}

function formatUnrecoveredEnglishNote(unrecovered: readonly UnrecoveredProcessTarget[]): string {
  const hasApp = unrecovered.includes('app');
  const hasDaemon = unrecovered.includes('daemon');
  if (hasApp && hasDaemon) {
    return ' Codex.app and Codex daemon were stopped before abort and could not be restarted; reopen Codex.app and run "codex app-server daemon restart".';
  }
  if (hasApp) {
    return ' Codex.app was stopped before abort and could not be reopened automatically; reopen it manually.';
  }
  return ' Codex daemon was stopped before abort and could not be restarted; run "codex app-server daemon restart".';
}

export function withUnrecoveredProcesses(error: unknown, unrecovered: readonly UnrecoveredProcessTarget[]): Error {
  if (unrecovered.length === 0) {
    return error instanceof Error ? error : new Error(String(error));
  }
  const note = formatUnrecoveredEnglishNote(unrecovered);
  if (error instanceof AccountError) {
    return new AccountError(error.issue, `${error.message}${note}`, { cause: error.cause }, unrecovered);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`${message}${note}`, { cause: error });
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
