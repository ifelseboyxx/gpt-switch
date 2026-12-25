import { decodeMacosHexJsonIfNeeded } from '../codex/active-store.ts';
import { normalizeAlias } from '../core/guards.ts';
import { canonicalizeCredentialPayload, decodeCodexCredentialOffline, deriveProfileId } from '../core/token-codec.ts';
import { readVaultSecret, writeVaultSecret } from '../keyring/chunked.ts';
import {
  findAccountByCredential,
  readAccountIndexSync,
  upsertAccountInIndex,
  writeAccountIndexSync,
} from '../store/account-store.ts';
import type {
  AccountIndex,
  AccountRecord,
  CodexActiveLocation,
  CodexActiveReadResult,
  CodexActiveStore,
  CurrentStatus,
  DecodedCodexCredential,
  KeyringBackend,
  SaveAccountOptions,
  SaveAccountResult,
  SwitchAccountOptions,
} from '../types.ts';
import {
  AccountError,
  backupFingerprintMismatch,
  rethrowStoreError,
  rollbackFailure,
  sessionChanged,
} from './account-error.ts';
import {
  assertAliasAvailable,
  assertExpectedSession,
  assertVaultIdentityMatches,
  buildCurrentStatus,
  chooseDefaultAlias,
  isSameCredential,
  matchesVaultFingerprints,
} from './guards.ts';

function isStoreModeError(error: unknown): boolean {
  return (
    error instanceof AccountError &&
    (error.issue.code === 'ephemeral-store' || error.issue.code === 'unsupported-store')
  );
}

async function readActiveSafe(activeStore: CodexActiveStore): Promise<CodexActiveReadResult> {
  try {
    return await activeStore.read();
  } catch (err: unknown) {
    rethrowStoreError(err);
  }
}

async function writeActiveSafe(activeStore: CodexActiveStore, rawSecret: string): Promise<CodexActiveLocation> {
  try {
    return await activeStore.write(rawSecret);
  } catch (err: unknown) {
    rethrowStoreError(err);
  }
}

async function deleteActiveSafe(activeStore: CodexActiveStore): Promise<boolean> {
  try {
    return await activeStore.delete();
  } catch (err: unknown) {
    rethrowStoreError(err);
  }
}

export function sameCanonicalCredential(a: string | null, b: string | null): boolean {
  const aEmpty = a === null || a.trim().length === 0;
  const bEmpty = b === null || b.trim().length === 0;
  if (aEmpty && bEmpty) return true;
  if (aEmpty || bEmpty) return false;
  return decodeCodexCredentialOffline(a).payloadFingerprint === decodeCodexCredentialOffline(b).payloadFingerprint;
}

export async function readVerifiedBackup(
  keyring: KeyringBackend,
  vaultService: string,
  account: AccountRecord,
): Promise<string> {
  const rawVault = await readVaultSecret(keyring, vaultService, account.id);
  if (rawVault === null) {
    throw new AccountError(
      { code: 'backup-missing', alias: account.alias },
      `Vault credential missing for "${account.alias}" in OS keyring. Re-sign in and run "gpt-switch save".`,
    );
  }
  const raw = decodeMacosHexJsonIfNeeded(rawVault);
  const summary = decodeCodexCredentialOffline(raw);
  assertVaultIdentityMatches(account, summary);
  if (!matchesVaultFingerprints(account, summary)) {
    throw backupFingerprintMismatch(account.alias);
  }
  return raw;
}

export async function assertActiveUnchanged(activeStore: CodexActiveStore, expectedRaw: string | null): Promise<void> {
  const current = await readActiveSafe(activeStore);
  if (!sameCanonicalCredential(current.raw, expectedRaw)) {
    throw sessionChanged();
  }
}

export async function writeVerifiedBackup(
  activeStore: CodexActiveStore,
  keyring: KeyringBackend,
  vaultService: string,
  account: AccountRecord,
  raw: string,
): Promise<void> {
  await assertActiveUnchanged(activeStore, raw);
  // Store compact single-line JSON in OS keyring vault to avoid macOS security -X hex encoding on pretty-printed auth.json.
  const { canonical, parsed } = canonicalizeCredentialPayload(raw);
  const payloadToStore = parsed !== null ? canonical : raw;
  await writeVaultSecret(keyring, vaultService, account.id, payloadToStore);
  const rawReadback = await readVaultSecret(keyring, vaultService, account.id);
  const readback = rawReadback !== null ? decodeMacosHexJsonIfNeeded(rawReadback) : null;
  if (readback === null || !sameCanonicalCredential(readback, payloadToStore)) {
    throw new AccountError(
      { code: 'backup-verification', alias: account.alias },
      `Vault write verification failed for "${account.alias}". Run "gpt-switch save" before continuing.`,
    );
  }
}

export interface SyncDriftedTokenParams {
  readonly switchHome: string;
  readonly activeStore: CodexActiveStore;
  readonly keyring: KeyringBackend;
  readonly vaultService: string;
  readonly index: AccountIndex;
  readonly account: AccountRecord;
  readonly credential: DecodedCodexCredential;
  readonly rawSecret: string;
  readonly nowIso: string;
}

export async function syncDriftedTokenToVault(
  params: SyncDriftedTokenParams,
): Promise<{ readonly index: AccountIndex; readonly account: AccountRecord }> {
  assertVaultIdentityMatches(params.account, params.credential);
  await readVerifiedBackup(params.keyring, params.vaultService, params.account);
  await writeVerifiedBackup(params.activeStore, params.keyring, params.vaultService, params.account, params.rawSecret);
  const refreshed: AccountRecord = {
    ...params.account,
    authMode: params.credential.authMode ?? params.account.authMode,
    planType: params.credential.planType ?? params.account.planType,
    apiKeyHint: params.credential.apiKeyHint ?? params.account.apiKeyHint,
    tokenFingerprint: params.credential.tokenFingerprint,
    payloadFingerprint: params.credential.payloadFingerprint,
    updatedAt: params.nowIso,
  };
  const index = upsertAccountInIndex(params.index, refreshed);
  writeAccountIndexSync(params.switchHome, index);
  return { index, account: refreshed };
}

export interface SaveCredentialToVaultParams {
  readonly switchHome: string;
  readonly activeStore: CodexActiveStore;
  readonly keyring: KeyringBackend;
  readonly vaultService: string;
  readonly rawSecret: string;
  readonly options: SaveAccountOptions;
  readonly previousAccountId?: string | null;
}

export async function saveCredentialToVault(params: SaveCredentialToVaultParams): Promise<SaveAccountResult> {
  const { switchHome, activeStore, keyring, vaultService, rawSecret, options, previousAccountId } = params;
  const nowIso = (options.now ?? (() => new Date()))().toISOString();
  const index = readAccountIndexSync(switchHome);
  const summary = decodeCodexCredentialOffline(rawSecret);
  assertExpectedSession(summary, options.expectedPayloadFingerprint);
  const existing = findAccountByCredential(index.accounts, summary);
  if (existing !== null) assertVaultIdentityMatches(existing, summary);
  const explicitAlias = options.alias !== undefined ? normalizeAlias(options.alias) : undefined;

  const alias = explicitAlias ?? existing?.alias ?? chooseDefaultAlias(summary, index.accounts);
  assertAliasAvailable(index.accounts, alias, existing?.id);
  const record: AccountRecord = {
    ...existing,
    id: existing?.id ?? deriveProfileId(summary),
    alias,
    authKind: summary.kind,
    authMode: summary.authMode ?? existing?.authMode ?? null,
    email: summary.email ?? existing?.email ?? null,
    planType: summary.planType ?? existing?.planType ?? null,
    accountId: summary.accountId ?? existing?.accountId ?? null,
    apiKeyHint: summary.apiKeyHint ?? existing?.apiKeyHint ?? null,
    tokenFingerprint: summary.tokenFingerprint,
    payloadFingerprint: summary.payloadFingerprint,
    savedAt: existing?.savedAt ?? nowIso,
    updatedAt: nowIso,
    lastSwitchedAt: existing?.lastSwitchedAt ?? null,
  };
  await writeVerifiedBackup(activeStore, keyring, vaultService, record, rawSecret);
  const nextIndex = upsertAccountInIndex(index, record, previousAccountId);
  writeAccountIndexSync(switchHome, nextIndex);
  return { account: record, created: existing === null, updated: existing !== null };
}

export async function verifyOutgoingSession(
  activeStore: CodexActiveStore,
  keyring: KeyringBackend,
  vaultService: string,
  account: AccountRecord | null,
  rawActive: string | null,
): Promise<void> {
  if (account !== null && rawActive !== null) {
    const backupRaw = await readVaultSecret(keyring, vaultService, account.id);
    const backup = backupRaw !== null ? decodeMacosHexJsonIfNeeded(backupRaw) : null;
    if (backup === null || !sameCanonicalCredential(backup, rawActive)) {
      throw new AccountError(
        { code: 'backup-stale', alias: account.alias },
        `Vault backup for "${account.alias}" is missing or out of sync. Run "gpt-switch save" before continuing.`,
      );
    }
  }
  await assertActiveUnchanged(activeStore, rawActive);
}

export async function recheckPostStopActive(
  activeStore: CodexActiveStore,
  accounts: readonly AccountRecord[],
  prevStatus: CurrentStatus,
  prevRaw: string | null,
  expectedId?: string,
): Promise<{
  readonly raw: string | null;
  readonly status: CurrentStatus;
  readonly location: CodexActiveLocation;
}> {
  const postStopRead = await readActiveSafe(activeStore);
  const postStopRaw = postStopRead.raw !== null && postStopRead.raw.trim().length > 0 ? postStopRead.raw : null;
  const postStopStatus = buildCurrentStatus(postStopRead, activeStore.mode, accounts);
  if (expectedId !== undefined) {
    if (
      postStopStatus.matchedAccount?.id !== expectedId ||
      postStopStatus.credential === null ||
      !isSameCredential(prevStatus.credential, postStopStatus.credential)
    ) {
      throw sessionChanged();
    }
  } else if (prevStatus.credential === null) {
    if (!sameCanonicalCredential(postStopRaw, prevRaw)) throw sessionChanged();
  } else if (
    postStopStatus.credential === null ||
    !isSameCredential(prevStatus.credential, postStopStatus.credential)
  ) {
    throw sessionChanged();
  }
  return { raw: postStopRaw, status: postStopStatus, location: postStopRead.location };
}

export interface SyncOrVerifySameAccountParams {
  readonly switchHome: string;
  readonly activeStore: CodexActiveStore;
  readonly keyring: KeyringBackend;
  readonly vaultService: string;
  readonly index: AccountIndex;
  readonly target: AccountRecord;
  readonly activeStatus: CurrentStatus;
  readonly rawActive: string | null;
  readonly options: SwitchAccountOptions;
}

export async function syncOrVerifySameAccount(
  params: SyncOrVerifySameAccountParams,
): Promise<{ readonly current: AccountRecord; readonly autoSavedPrevious: boolean }> {
  const { switchHome, activeStore, keyring, vaultService, index, target, activeStatus, rawActive, options } = params;
  if (rawActive !== null && activeStatus.tokenDrifted && activeStatus.credential !== null) {
    options.onPhase?.('syncing-previous', target.alias);
    const synced = await syncDriftedTokenToVault({
      switchHome,
      activeStore,
      keyring,
      vaultService,
      index,
      account: target,
      credential: activeStatus.credential,
      rawSecret: rawActive,
      nowIso: (options.now ?? (() => new Date()))().toISOString(),
    });
    await assertActiveUnchanged(activeStore, rawActive);
    return { current: synced.account, autoSavedPrevious: true };
  }
  await verifyOutgoingSession(activeStore, keyring, vaultService, target, rawActive);
  return { current: target, autoSavedPrevious: false };
}

export interface CommitSwitchParams {
  readonly activeStore: CodexActiveStore;
  readonly switchHome: string;
  readonly index: AccountIndex;
  readonly target: AccountRecord;
  readonly targetSecret: string;
  readonly rawActive: string | null;
  readonly previousAccount: AccountRecord | null;
  readonly options: SwitchAccountOptions;
}

async function rollbackActiveSlot(params: CommitSwitchParams): Promise<void> {
  const { activeStore, rawActive, targetSecret } = params;
  const current = (await readActiveSafe(activeStore)).raw;
  const isEmpty = current === null || current.trim().length === 0;
  if (sameCanonicalCredential(current, rawActive)) return;
  if (!isEmpty && !sameCanonicalCredential(current, targetSecret)) {
    throw new AccountError({ code: 'session-changed' }, 'Active session changed. Left the new login intact.');
  }
  if (rawActive !== null && rawActive.trim().length > 0) {
    await writeActiveSafe(activeStore, rawActive);
    return;
  }
  await deleteActiveSafe(activeStore);
}

export async function commitSwitchCredentialAndIndex(params: CommitSwitchParams): Promise<{
  readonly switchedTarget: AccountRecord;
  readonly nextIndex: AccountIndex;
  readonly writtenLocation: CodexActiveLocation;
}> {
  const { activeStore, switchHome, target, targetSecret, rawActive, options } = params;

  let writtenLocation: CodexActiveLocation;
  try {
    writtenLocation = await writeActiveSafe(activeStore, targetSecret);
    options.onPhase?.('verifying', target.alias);
    const readback = await readActiveSafe(activeStore);
    if (readback.raw === null || readback.raw.trim().length === 0) {
      throw new AccountError(
        { code: 'credential-verification', alias: target.alias },
        'Credential write verification failed: active Codex credential slot is empty after write.',
      );
    }
    const verifySummary = decodeCodexCredentialOffline(readback.raw);
    if (verifySummary.payloadFingerprint !== target.payloadFingerprint) {
      throw new AccountError(
        { code: 'credential-verification', alias: target.alias },
        'Credential write verification failed: readback digest does not match target payload.',
      );
    }
  } catch (writeErr: unknown) {
    if (isStoreModeError(writeErr)) {
      throw writeErr;
    }
    const baseMsg = writeErr instanceof Error ? writeErr.message : String(writeErr);
    try {
      await rollbackActiveSlot(params);
    } catch (rollbackErr: unknown) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      const action = rawActive !== null ? 'restore previous active credential' : 'clear dirty active credential';
      throw new AccountError(
        rollbackFailure(rollbackErr),
        `${baseMsg} Rollback failed: could not ${action} (${rbMsg}). Active Codex credential slot may be inconsistent; run "gpt-switch doctor".`,
        { cause: writeErr },
      );
    }
    throw writeErr;
  }

  let switchedTarget: AccountRecord;
  let nextIndex: AccountIndex;
  try {
    const commitIso = (options.now ?? (() => new Date()))().toISOString();
    switchedTarget = {
      ...target,
      lastSwitchedAt: commitIso,
    };
    nextIndex = upsertAccountInIndex(params.index, switchedTarget, params.previousAccount?.id ?? null);
    writeAccountIndexSync(switchHome, nextIndex);
  } catch (indexErr: unknown) {
    const indexMsg = indexErr instanceof Error ? indexErr.message : String(indexErr);
    try {
      await rollbackActiveSlot(params);
    } catch (rollbackErr: unknown) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      throw new AccountError(
        rollbackFailure(rollbackErr),
        `Account index persistence failed after updating Codex credential (${indexMsg}), and rollback of the active credential slot also failed (${rbMsg}). Active slot may already point to "${target.alias}"; run "gpt-switch doctor".`,
        { cause: indexErr },
      );
    }
    throw new AccountError(
      { code: 'index-failed' },
      `Account index persistence failed (${indexMsg}); rolled back active Codex credential slot to its previous state.`,
      { cause: indexErr },
    );
  }

  return { switchedTarget, nextIndex, writtenLocation };
}
