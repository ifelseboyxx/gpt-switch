import { MAX_ALIAS_LENGTH } from '../core/constants.ts';
import { isValidAlias, sanitizeDiagnosticText } from '../core/guards.ts';
import { decodeCodexCredentialOffline, deriveProfileId, formatCredentialIdentity } from '../core/token-codec.ts';
import { analyzeRunningProcesses, formatProcessIdentifier } from '../process/policy.ts';
import {
  countAccountsByEmail,
  findAccountByCredential,
  findAccountByQuery,
  findClosestAccountAlias,
} from '../store/account-store.ts';
import type {
  AccountIndex,
  AccountRecord,
  CodexActiveReadResult,
  CodexStoreMode,
  CurrentStatus,
  DecodedCodexCredential,
  ProcessRestartPolicy,
  RunningProcessInfo,
  SwitchAccountOptions,
  SwitchGuardPrompt,
} from '../types.ts';
import { AccountError, backupFingerprintMismatch, sessionChanged } from './account-error.ts';

function fitAliasWithSuffix(prefix: string, suffix: string): string {
  const ending = `-${suffix}`;
  const maxPrefixLen = MAX_ALIAS_LENGTH - ending.length;
  if (maxPrefixLen <= 0) return '';
  return `${prefix.slice(0, maxPrefixLen)}${ending}`;
}

export function chooseDefaultAlias(summary: DecodedCodexCredential, existing: readonly AccountRecord[]): string {
  const taken = new Set(existing.map((acc) => acc.alias.toLowerCase()));
  const candidates: string[] = [];

  if (summary.email !== null) {
    const localPart = summary.email.split('@')[0] ?? '';
    const cleanedLocal = localPart.replace(/[^A-Za-z0-9._+-]/g, '-').replace(/^-+|-+$/g, '');
    if (isValidAlias(cleanedLocal)) {
      candidates.push(cleanedLocal);
      if (summary.planType !== null) {
        const withPlan = fitAliasWithSuffix(cleanedLocal, summary.planType);
        if (isValidAlias(withPlan)) candidates.push(withPlan);
      }
      if (summary.accountId !== null) {
        const acctPrefix = summary.accountId.slice(0, 6);
        const withAcct = fitAliasWithSuffix(cleanedLocal, acctPrefix);
        if (isValidAlias(withAcct)) candidates.push(withAcct);
      }
    }
    if (isValidAlias(summary.email)) candidates.push(summary.email);
  } else if (summary.kind === 'apikey') {
    candidates.push('apikey');
  }

  const fallbackBase = candidates[0] ?? `account-${summary.tokenFingerprint.slice(0, 8)}`;
  if (candidates.length === 0) candidates.push(fallbackBase);

  for (const candidate of candidates) {
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }

  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = fitAliasWithSuffix(fallbackBase, String(suffix));
    if (isValidAlias(candidate) && !taken.has(candidate.toLowerCase())) return candidate;
  }
  throw new AccountError({ code: 'alias-exhausted' }, 'Unable to generate a unique alias; pass --alias explicitly.');
}

export function assertAliasAvailable(
  accounts: readonly AccountRecord[],
  alias: string,
  ignoreAccountId?: string,
): void {
  const lower = alias.toLowerCase();
  const conflict = accounts.find((acc) => acc.alias.toLowerCase() === lower && acc.id !== ignoreAccountId);
  if (conflict !== undefined) {
    throw new AccountError(
      { code: 'alias-conflict', alias },
      `Alias "${alias}" is already used by account "${conflict.email ?? conflict.id}".`,
    );
  }
}

export function isSameCredential(a: DecodedCodexCredential | null, b: DecodedCodexCredential): boolean {
  if (a === null) return false;
  return deriveProfileId(a) === deriveProfileId(b);
}

function assertRecordIdMetadataConsistent(record: AccountRecord): void {
  if (record.id.startsWith('chatgpt:')) {
    const expected =
      record.email !== null && record.accountId !== null ? `chatgpt:${record.email}/${record.accountId}` : null;
    if (expected !== record.id) {
      throw new AccountError(
        { code: 'backup-identity', alias: record.alias },
        `Vault integrity mismatch for "${record.alias}": chatgpt account id does not match email/accountId metadata.`,
      );
    }
    return;
  }
  if (record.id.startsWith('email:')) {
    if (record.email === null || record.id !== `email:${record.email}`) {
      throw new AccountError(
        { code: 'backup-identity', alias: record.alias },
        `Vault integrity mismatch for "${record.alias}": account id does not match email metadata.`,
      );
    }
    return;
  }
  if (record.id.startsWith('acct:')) {
    if (record.accountId === null || record.id !== `acct:${record.accountId}`) {
      throw new AccountError(
        { code: 'backup-identity', alias: record.alias },
        `Vault integrity mismatch for "${record.alias}": account id does not match accountId metadata.`,
      );
    }
  }
}

export function assertVaultIdentityMatches(record: AccountRecord, decoded: DecodedCodexCredential): void {
  assertRecordIdMetadataConsistent(record);
  const derivedId = deriveProfileId(decoded);
  if (record.id !== derivedId) {
    throw new AccountError(
      { code: 'backup-identity', alias: record.alias },
      `Vault integrity mismatch for "${record.alias}": expected "${record.id}" but found "${derivedId}".`,
    );
  }
  if (record.email !== null && record.email !== decoded.email) {
    throw new AccountError(
      { code: 'backup-identity', alias: record.alias },
      `Vault integrity mismatch for "${record.alias}": expected email "${record.email}" but found "${decoded.email ?? 'none'}".`,
    );
  }
  if (record.accountId !== null && record.accountId !== decoded.accountId) {
    throw new AccountError(
      { code: 'backup-identity', alias: record.alias },
      `Vault integrity mismatch for "${record.alias}": expected workspace "${record.accountId}" but found "${decoded.accountId ?? 'none'}".`,
    );
  }
  if (record.email === null && record.accountId === null && record.tokenFingerprint !== decoded.tokenFingerprint) {
    throw backupFingerprintMismatch(record.alias);
  }
}

export function matchesVaultFingerprints(account: AccountRecord, summary: DecodedCodexCredential): boolean {
  return (
    account.tokenFingerprint === summary.tokenFingerprint && account.payloadFingerprint === summary.payloadFingerprint
  );
}

export function assertExpectedSession(
  credential: DecodedCodexCredential | null,
  expected: string | null | undefined,
): void {
  if (expected !== undefined && (credential?.payloadFingerprint ?? null) !== expected) {
    throw sessionChanged();
  }
}

export function isRestartRequested(policy: ProcessRestartPolicy | undefined): boolean {
  return policy === true || policy === 'if-running';
}

export async function probeRunningProcesses(
  detectProcesses: () => Promise<readonly RunningProcessInfo[]>,
  options: SwitchAccountOptions,
): Promise<readonly RunningProcessInfo[] | null> {
  try {
    return await detectProcesses();
  } catch (err: unknown) {
    if (options.force === true) {
      return null;
    }
    const detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'process probe failed');
    const prompt: SwitchGuardPrompt = {
      reason: 'process-probe-failed',
      message: `Unable to verify whether Codex processes are running (${detail}).`,
    };
    if (options.confirmProceed !== undefined) {
      const allowed = await options.confirmProceed(prompt);
      if (!allowed) {
        throw new AccountError(
          { code: 'probe-cancelled' },
          'Operation cancelled because running Codex processes could not be verified.',
        );
      }
      return null;
    }
    throw new AccountError(
      { code: 'process-probe', detail },
      `Unable to verify whether Codex is running (${detail}). Close active sessions and re-run with --force to override.`,
    );
  }
}

export async function detectAndCheckProcessGuard(
  detectProcesses: () => Promise<readonly RunningProcessInfo[]>,
  options: SwitchAccountOptions,
  allowRestartDaemonHint: boolean,
): Promise<readonly RunningProcessInfo[] | null> {
  const running = await probeRunningProcesses(detectProcesses, options);
  if (running === null) return null;
  await checkProcessGuard(running, options, allowRestartDaemonHint);
  return running;
}

export async function checkProcessGuard(
  running: readonly RunningProcessInfo[],
  options: SwitchAccountOptions,
  allowRestartDaemonHint: boolean,
): Promise<void> {
  if (running.length === 0 || options.force === true) return;
  const guard = analyzeRunningProcesses(running);
  const manageDaemon = isRestartRequested(options.restartDaemon);
  const manageApp = isRestartRequested(options.restartApp);
  if (guard.kind === 'daemon-only' && manageDaemon) return;
  if (
    guard.kind === 'restartable-only' &&
    (!guard.hasApp || manageApp) &&
    (!guard.hasDaemon || manageDaemon) &&
    options.confirmProceed === undefined
  ) {
    return;
  }
  const summary = running.map((p) => formatProcessIdentifier(p)).join(', ');
  const prompt: SwitchGuardPrompt = {
    reason: 'running-processes',
    message: `Active Codex process detected: ${summary}. Active sessions will not pick up the new account until restarted.`,
    processes: running,
  };
  if (options.confirmProceed !== undefined) {
    const allowed = await options.confirmProceed(prompt);
    if (!allowed) {
      throw new AccountError({ code: 'running-cancelled' }, 'Operation cancelled because Codex is currently running.');
    }
    return;
  }
  const canRestartDaemon = allowRestartDaemonHint && guard.kind === 'daemon-only' && options.restartDaemon !== false;
  const daemonOptOut = allowRestartDaemonHint && guard.kind === 'daemon-only' && options.restartDaemon === false;
  const daemonHint = canRestartDaemon
    ? ' (or pass --restart-daemon to stop and restart the Codex daemon)'
    : daemonOptOut
      ? ' (or remove --no-restart-daemon)'
      : '';
  throw new AccountError(
    {
      code: 'process-running',
      detail: summary,
      ...(canRestartDaemon ? { canRestartDaemon: true } : {}),
      ...(daemonOptOut ? { daemonOptOut: true } : {}),
    },
    `Refused to modify credentials while Codex is running (${summary}). Close active sessions first or pass --force${daemonHint}.`,
  );
}

export async function checkUnsavedActiveGuard(
  activeSummary: DecodedCodexCredential,
  options: SwitchAccountOptions,
): Promise<void> {
  if (options.discardUnsaved === true) return;
  const label = formatCredentialIdentity(activeSummary);
  const prompt: SwitchGuardPrompt = {
    reason: 'unsaved-active',
    message: `Current active session (${label}) is not saved in the vault. Switching without saving will lose this session.`,
    activeLabel: label,
  };
  if (options.confirmProceed !== undefined) {
    const allowed = await options.confirmProceed(prompt);
    if (!allowed) {
      throw new AccountError(
        { code: 'unsaved-cancelled' },
        'Operation cancelled to protect unsaved active session. Run "gpt-switch save" first.',
      );
    }
    return;
  }
  throw new AccountError(
    { code: 'unsaved', detail: label },
    `Current active session (${label}) is not saved. Run "gpt-switch save" first or pass --discard-unsaved.`,
  );
}

export function buildCurrentStatus(
  readResult: CodexActiveReadResult,
  storeMode: CodexStoreMode,
  accounts: readonly AccountRecord[],
): CurrentStatus {
  if (readResult.raw === null || readResult.raw.trim().length === 0) {
    return {
      signedIn: false,
      storeMode,
      activeLocation: 'none',
      credential: null,
      matchedAccount: null,
      unsaved: false,
      tokenDrifted: false,
    };
  }
  const credential = decodeCodexCredentialOffline(readResult.raw);
  const matchedAccount = findAccountByCredential(accounts, credential);
  return {
    signedIn: true,
    storeMode,
    activeLocation: readResult.location,
    credential,
    matchedAccount,
    unsaved: matchedAccount === null,
    tokenDrifted: matchedAccount !== null && matchedAccount.payloadFingerprint !== credential.payloadFingerprint,
  };
}

export function findSwitchBackTarget(
  { accounts, previousAccountId }: Pick<AccountIndex, 'accounts' | 'previousAccountId'>,
  active: AccountRecord | null,
): AccountRecord | undefined {
  const previous = accounts.find((acc) => acc.id === previousAccountId && acc.id !== active?.id);
  if (previous !== undefined || accounts.length !== 2 || active === null) return previous;
  return accounts.find((acc) => acc.id !== active.id);
}

export function resolveSwitchTarget(
  index: Pick<AccountIndex, 'accounts' | 'previousAccountId'>,
  active: AccountRecord | null,
  query: string,
): AccountRecord {
  if (query.trim() === '-') {
    const previous = findSwitchBackTarget(index, active);
    if (previous !== undefined) return previous;
    throw new AccountError(
      { code: 'no-previous' },
      'No previous account to switch back to yet. Run "gpt-switch list" to inspect saved accounts.',
    );
  }
  return resolveSavedAccount(index.accounts, query);
}

export function resolveSavedAccount(accounts: readonly AccountRecord[], query: string): AccountRecord {
  const target = findAccountByQuery(accounts, query);
  if (target !== null) return target;
  const emailCount = countAccountsByEmail(accounts, query);
  if (emailCount >= 2) {
    throw new AccountError(
      { code: 'ambiguous-email', query, count: emailCount },
      `Multiple saved accounts (${emailCount}) share email "${query.trim()}". Use an alias or explicit account ID from "gpt-switch list".`,
    );
  }
  const closest = findClosestAccountAlias(accounts, query);
  const hint = closest !== null ? ` Did you mean "${closest.alias}"?` : '';
  throw new AccountError(
    { code: 'account-missing', query, suggestion: closest?.alias },
    `Account "${query}" not found.${hint} Run "gpt-switch list" to inspect saved accounts.`,
  );
}
