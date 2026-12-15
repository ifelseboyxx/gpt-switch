import { canQueryQuota } from '../codex/quota.ts';
import { withFileLock } from '../core/file-lock.ts';
import {
  findAccountByCredential,
  readAccountIndexSync,
  upsertAccountInIndex,
  writeAccountIndexSync,
} from '../store/account-store.ts';
import type {
  AccountQuotaSnapshot,
  AccountRecord,
  DecodedCodexCredential,
  RefreshQuotaResult,
  SwitcherServiceDeps,
} from '../types.ts';
import { AccountError } from './account-error.ts';

export interface QuotaSyncContext {
  readonly codexHome: string;
  readonly switchHome: string;
  readonly lockPath: string;
  readonly env: NodeJS.ProcessEnv;
  readonly readQuota: NonNullable<SwitcherServiceDeps['readQuota']>;
  readonly probeActive: () => Promise<DecodedCodexCredential | null>;
  readonly now: () => Date;
}

function quotaUnavailable(cause?: unknown): AccountError {
  return new AccountError(
    { code: 'quota-unavailable' },
    'Quota unavailable. Try /status in a new Codex session.',
    cause === undefined ? undefined : { cause },
  );
}

// The snapshot belongs to the account that owns the queried credential, even if a switch ran meanwhile.
function persistSnapshot(
  ctx: QuotaSyncContext,
  credential: DecodedCodexCredential,
  quota: AccountQuotaSnapshot,
): Promise<AccountRecord | null> {
  return withFileLock(ctx.lockPath, async () => {
    const index = readAccountIndexSync(ctx.switchHome);
    const matched = findAccountByCredential(index.accounts, credential);
    if (matched === null) return null;
    const next: AccountRecord = { ...matched, lastQuota: quota };
    writeAccountIndexSync(ctx.switchHome, upsertAccountInIndex(index, next));
    return next;
  });
}

export async function refreshActiveQuota(ctx: QuotaSyncContext, signal: AbortSignal): Promise<RefreshQuotaResult> {
  const credential = await ctx.probeActive();
  if (credential === null) {
    throw new AccountError({ code: 'no-session' }, 'No active Codex session found. Sign in via "codex login" first.');
  }
  if (!canQueryQuota(credential, ctx.env)) throw quotaUnavailable();

  let windows;
  try {
    windows = await ctx.readQuota(credential, ctx.codexHome, ctx.env, signal);
  } catch (err: unknown) {
    throw quotaUnavailable(err);
  }
  if (signal.aborted) throw quotaUnavailable();
  if ((await ctx.probeActive())?.payloadFingerprint !== credential.payloadFingerprint) {
    throw new AccountError(
      { code: 'session-changed' },
      'Active Codex session changed while checking quota; discarded the result.',
    );
  }

  const quota: AccountQuotaSnapshot = { capturedAt: ctx.now().toISOString(), windows };
  const account = await persistSnapshot(ctx, credential, quota);
  return { account, email: credential.email, quota, persisted: account !== null };
}
