import path from 'node:path';

import { createCodexActiveStore, decodeMacosHexJsonIfNeeded } from '../codex/active-store.ts';
import { canQueryQuota, readCodexQuota } from '../codex/quota.ts';
import { CODEX_HOME_ENV, VAULT_KEYRING_SERVICE } from '../core/constants.ts';
import { withFileLock } from '../core/file-lock.ts';
import { normalizeAlias, sanitizeDiagnosticText } from '../core/guards.ts';
import { resolveLockPath, resolveSwitchHome } from '../core/paths.ts';
import { decodeCodexCredentialOffline, deriveProfileId, formatCredentialIdentity } from '../core/token-codec.ts';
import { deleteVaultSecret, readVaultSecret } from '../keyring/chunked.ts';
import { detectRunningCodexProcesses } from '../process/detector.ts';
import { restartCodexDaemon, restartDesktopAppGracefully } from '../process/restart.ts';
import {
  findAccountByCredential,
  readAccountIndexSync,
  removeAccountFromIndex,
  upsertAccountInIndex,
  writeAccountIndexSync,
} from '../store/account-store.ts';
import type {
  AccountRecord,
  AccountSwitcherService,
  CodexActiveLocation,
  CodexActiveReadResult,
  CurrentStatus,
  DecodedCodexCredential,
  ListAccountsResult,
  LogoutResult,
  RemoveAccountResult,
  RenameAccountResult,
  RunningProcessInfo,
  SaveAccountOptions,
  SaveAccountResult,
  SwitchAccountOptions,
  SwitchAccountResult,
  SwitcherServiceDeps,
} from '../types.ts';
import { AccountError, rethrowStoreError } from './account-error.ts';
import { createAddFlowHandlers } from './add-flow.ts';
import {
  assertAliasAvailable,
  assertExpectedSession,
  assertVaultIdentityMatches,
  buildCurrentStatus,
  checkUnsavedActiveGuard,
  chooseDefaultAlias,
  detectAndCheckProcessGuard,
  resolveSavedAccount,
  resolveSwitchTarget,
} from './guards.ts';
import { refreshActiveQuota } from './quota-sync.ts';
import {
  assertActiveUnchanged,
  commitSwitchCredentialAndIndex,
  readVerifiedBackup,
  sameCanonicalCredential,
  syncDriftedTokenToVault,
  writeVerifiedBackup,
} from './switch-commit.ts';

function resolveScopedSwitchHome(
  explicitSwitchHome: string | undefined,
  codexHome: string,
  env: NodeJS.ProcessEnv,
): string {
  if (explicitSwitchHome !== undefined) {
    return path.resolve(explicitSwitchHome);
  }
  return resolveSwitchHome({ ...env, [CODEX_HOME_ENV]: codexHome });
}

export function createAccountSwitcherService(deps: SwitcherServiceDeps): AccountSwitcherService {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const activeStore =
    deps.activeStore ??
    createCodexActiveStore({
      codexHome: deps.codexHome,
      keyring: deps.keyring,
      env,
      platform,
    });
  const codexHome = activeStore.codexHome;
  const switchHome = resolveScopedSwitchHome(deps.switchHome, codexHome, env);
  const vaultService = deps.vaultService ?? VAULT_KEYRING_SERVICE;
  const lockPath = resolveLockPath(switchHome);
  const detectProcesses = deps.detectProcesses ?? (() => detectRunningCodexProcesses({ platform, codexHome }));
  const restartDesktop =
    deps.restartDesktopApp ??
    ((procs: readonly RunningProcessInfo[]) => restartDesktopAppGracefully(procs, { platform }));
  const restartDaemon =
    deps.restartDaemon ?? ((procs: readonly RunningProcessInfo[]) => restartCodexDaemon(procs, { codexHome, env }));

  const runOptionalRestart = async (
    target: 'app' | 'daemon',
    running: readonly RunningProcessInfo[] | null,
    options: SwitchAccountOptions,
  ): Promise<{ readonly restarted: boolean; readonly reason?: string }> => {
    const desktop = target === 'app';
    const requested = desktop ? options.restartApp : options.restartDaemon;
    if (!requested || running === null) return { restarted: false };
    if (!running.some((p) => p.kind === `codex-${target}`)) {
      const reason = desktop
        ? 'No running desktop app detected. Open Codex manually.'
        : 'No running Codex daemon detected.';
      return { restarted: false, reason };
    }
    const execute = desktop ? restartDesktop : restartDaemon;
    const fallback = desktop ? 'Restart Codex manually.' : 'Daemon restart failed.';
    options.onPhase?.(`restarting-${target}`);
    try {
      const res = await execute(running);
      if (res.restarted) return { restarted: true };
      return { restarted: false, reason: sanitizeDiagnosticText(res.reason ?? '', fallback) };
    } catch (err: unknown) {
      return {
        restarted: false,
        reason: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), fallback),
      };
    }
  };

  const readActive = async (): Promise<CodexActiveReadResult> => {
    try {
      return await activeStore.read();
    } catch (err: unknown) {
      rethrowStoreError(err);
    }
  };

  const probeActive = async (): Promise<DecodedCodexCredential | null> => {
    const activeRead = await readActive();
    if (activeRead.raw === null || activeRead.raw.trim().length === 0) return null;
    return decodeCodexCredentialOffline(activeRead.raw);
  };

  const writeActive = async (rawSecret: string): Promise<CodexActiveLocation> => {
    try {
      return await activeStore.write(rawSecret);
    } catch (err: unknown) {
      rethrowStoreError(err);
    }
  };

  const deleteActive = async (): Promise<boolean> => {
    try {
      return await activeStore.delete();
    } catch (err: unknown) {
      rethrowStoreError(err);
    }
  };

  const saveSecretIntoVaultLocked = async (
    rawSecret: string,
    options: SaveAccountOptions,
    previousAccountId?: string | null,
  ): Promise<SaveAccountResult> => {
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
    await writeVerifiedBackup(activeStore, deps.keyring, vaultService, record, rawSecret);
    const nextIndex = upsertAccountInIndex(index, record, previousAccountId);
    writeAccountIndexSync(switchHome, nextIndex);
    return { account: record, created: existing === null, updated: existing !== null };
  };

  const verifyOutgoingSession = async (account: AccountRecord | null, rawActive: string | null): Promise<void> => {
    if (account !== null && rawActive !== null) {
      const backupRaw = await readVaultSecret(deps.keyring, vaultService, account.id);
      const backup = backupRaw !== null ? decodeMacosHexJsonIfNeeded(backupRaw) : null;
      if (backup === null || !sameCanonicalCredential(backup, rawActive)) {
        throw new AccountError(
          { code: 'backup-stale', alias: account.alias },
          `Vault backup for "${account.alias}" is missing or out of sync. Run "gpt-switch save" before continuing.`,
        );
      }
    }
    await assertActiveUnchanged(activeStore, rawActive);
  };

  const addFlow = createAddFlowHandlers({
    activeStore,
    keyring: deps.keyring,
    switchHome,
    vaultService,
    lockPath,
    verifyOutgoingSession,
    readActive,
    writeActive,
    deleteActive,
    saveSecretIntoVaultLocked,
    detectProcesses,
  });

  return {
    codexHome,
    switchHome,
    storeMode: activeStore.mode,

    async getCurrentStatus(): Promise<CurrentStatus> {
      const index = readAccountIndexSync(switchHome);
      const activeRead = await readActive();
      return buildCurrentStatus(activeRead, activeStore.mode, index.accounts);
    },

    async listAccounts(): Promise<ListAccountsResult> {
      const index = readAccountIndexSync(switchHome);
      const activeRead = await readActive();
      const status = buildCurrentStatus(activeRead, activeStore.mode, index.accounts);
      return {
        accounts: index.accounts,
        status,
        previousAccountId: index.previousAccountId ?? null,
      };
    },

    detectRunningProcesses(): Promise<readonly RunningProcessInfo[]> {
      return detectProcesses();
    },

    probeActiveCredential: probeActive,

    canRefreshQuota(credential: DecodedCodexCredential | null): boolean {
      return canQueryQuota(credential, env);
    },

    refreshActiveQuota(options: { readonly signal?: AbortSignal } = {}) {
      const quotaCtx = {
        codexHome,
        switchHome,
        lockPath,
        env,
        readQuota: deps.readQuota ?? readCodexQuota,
        probeActive,
        now: () => new Date(),
      };
      return refreshActiveQuota(quotaCtx, options.signal ?? new AbortController().signal);
    },

    async saveCurrentAccount(options: SaveAccountOptions = {}): Promise<SaveAccountResult> {
      return withFileLock(lockPath, async () => {
        const activeRead = await readActive();
        if (activeRead.raw === null || activeRead.raw.trim().length === 0) {
          throw new AccountError(
            { code: 'no-session' },
            'No active Codex session found. Sign in via "codex login" first.',
          );
        }
        return saveSecretIntoVaultLocked(activeRead.raw, options);
      });
    },

    async switchAccount(query: string, options: SwitchAccountOptions = {}): Promise<SwitchAccountResult> {
      return withFileLock(lockPath, async () => {
        options.onPhase?.('checking');
        const nowIso = (options.now ?? (() => new Date()))().toISOString();
        let index = readAccountIndexSync(switchHome);
        const activeRead = await readActive();
        const rawActive = activeRead.raw !== null && activeRead.raw.trim().length > 0 ? activeRead.raw : null;
        const activeStatus = buildCurrentStatus(activeRead, activeStore.mode, index.accounts);

        assertExpectedSession(activeStatus.credential, options.expectedActiveFingerprint);
        const target = resolveSwitchTarget(index, activeStatus.matchedAccount, query);
        if (activeStatus.matchedAccount?.id === target.id) {
          let current = target;
          if (rawActive !== null && activeStatus.tokenDrifted && activeStatus.credential !== null) {
            options.onPhase?.('syncing-previous', target.alias);
            const synced = await syncDriftedTokenToVault({
              switchHome,
              activeStore,
              keyring: deps.keyring,
              vaultService,
              index,
              account: target,
              credential: activeStatus.credential,
              rawSecret: rawActive,
              nowIso,
            });
            current = synced.account;
            await assertActiveUnchanged(activeStore, rawActive);
          } else {
            await verifyOutgoingSession(target, rawActive);
          }
          return {
            target: current,
            previousAccount: current,
            changed: false,
            writtenLocation: activeRead.location,
            autoSavedPrevious: activeStatus.tokenDrifted,
            autoSavedUnsavedAccount: null,
            runningProcesses: [],
            appRestarted: false,
            daemonRestarted: false,
          };
        }

        const targetSecret = await readVerifiedBackup(deps.keyring, vaultService, target);
        if (
          activeStatus.signedIn &&
          activeStatus.unsaved &&
          activeStatus.credential !== null &&
          options.autoSaveUnsaved !== true
        ) {
          await checkUnsavedActiveGuard(activeStatus.credential, options);
        }

        const running = await detectAndCheckProcessGuard(detectProcesses, options, true);

        let previousAccount = activeStatus.matchedAccount;
        let autoSavedUnsavedAccount: AccountRecord | null = null;
        if (
          activeStatus.signedIn &&
          activeStatus.unsaved &&
          activeStatus.credential !== null &&
          options.autoSaveUnsaved === true &&
          rawActive !== null
        ) {
          options.onPhase?.('saving-unsaved', formatCredentialIdentity(activeStatus.credential));
          const saved = await saveSecretIntoVaultLocked(rawActive, { now: options.now });
          index = readAccountIndexSync(switchHome);
          previousAccount = saved.account;
          autoSavedUnsavedAccount = saved.account;
        }

        let autoSavedPrevious = false;
        if (
          autoSavedUnsavedAccount === null &&
          rawActive !== null &&
          previousAccount !== null &&
          activeStatus.credential !== null
        ) {
          assertVaultIdentityMatches(previousAccount, activeStatus.credential);
          if (activeStatus.tokenDrifted) {
            options.onPhase?.('syncing-previous', previousAccount.alias);
            const synced = await syncDriftedTokenToVault({
              switchHome,
              activeStore,
              keyring: deps.keyring,
              vaultService,
              index,
              account: previousAccount,
              credential: activeStatus.credential,
              rawSecret: rawActive,
              nowIso: (options.now ?? (() => new Date()))().toISOString(),
            });
            index = synced.index;
            previousAccount = synced.account;
            autoSavedPrevious = true;
          }
        }

        options.onPhase?.('writing-active', target.alias);
        await verifyOutgoingSession(previousAccount, rawActive);
        const { switchedTarget, writtenLocation } = await commitSwitchCredentialAndIndex({
          activeStore,
          switchHome,
          index,
          target,
          targetSecret,
          rawActive,
          previousAccount,
          options,
        });

        const daemonOutcome = await runOptionalRestart('daemon', running, options);
        const appOutcome = await runOptionalRestart('app', running, options);

        return {
          target: switchedTarget,
          previousAccount,
          changed: true,
          writtenLocation,
          autoSavedPrevious,
          autoSavedUnsavedAccount,
          runningProcesses: running ?? [],
          ...(running === null ? { processProbeFailed: true } : {}),
          appRestarted: appOutcome.restarted,
          ...(appOutcome.reason !== undefined ? { appRestartReason: appOutcome.reason } : {}),
          daemonRestarted: daemonOutcome.restarted,
          ...(daemonOutcome.reason !== undefined ? { daemonRestartReason: daemonOutcome.reason } : {}),
        };
      });
    },

    async renameAccount(query: string, newAlias: string): Promise<RenameAccountResult> {
      return withFileLock(lockPath, () => {
        const index = readAccountIndexSync(switchHome);
        const existing = resolveSavedAccount(index.accounts, query);
        const normalized = normalizeAlias(newAlias);
        assertAliasAvailable(index.accounts, normalized, existing.id);
        const updated: AccountRecord = {
          ...existing,
          alias: normalized,
          updatedAt: new Date().toISOString(),
        };
        writeAccountIndexSync(switchHome, upsertAccountInIndex(index, updated));
        return Promise.resolve({ account: updated, previousAlias: existing.alias });
      });
    },

    async removeAccount(query: string): Promise<RemoveAccountResult> {
      return withFileLock(lockPath, async () => {
        const index = readAccountIndexSync(switchHome);
        const existing = resolveSavedAccount(index.accounts, query);
        const activeRead = await readActive();
        const activeStatus = buildCurrentStatus(activeRead, activeStore.mode, index.accounts);
        const wasActive = activeStatus.matchedAccount?.id === existing.id;

        const vaultDeleted = await deleteVaultSecret(deps.keyring, vaultService, existing.id);
        writeAccountIndexSync(switchHome, removeAccountFromIndex(index, existing.id));
        return { removed: existing, wasActive, vaultDeleted };
      });
    },

    async logoutActiveAccount(options: SwitchAccountOptions = {}): Promise<LogoutResult> {
      return withFileLock(lockPath, async () => {
        const activeRead = await readActive();
        const rawActive = activeRead.raw !== null && activeRead.raw.trim().length > 0 ? activeRead.raw : null;
        if (rawActive === null) {
          return { cleared: false, autoSavedAccount: null };
        }
        let index = readAccountIndexSync(switchHome);
        const status = buildCurrentStatus(activeRead, activeStore.mode, index.accounts);
        assertExpectedSession(status.credential, options.expectedActiveFingerprint);
        if (status.unsaved && status.credential !== null && options.autoSaveUnsaved !== true) {
          await checkUnsavedActiveGuard(status.credential, options);
        }
        await detectAndCheckProcessGuard(detectProcesses, options, false);

        const nowIso = (options.now ?? (() => new Date()))().toISOString();
        let autoSavedAccount: AccountRecord | null = null;
        if (status.unsaved && status.credential !== null && options.autoSaveUnsaved === true) {
          const saved = await saveSecretIntoVaultLocked(rawActive, { now: options.now });
          index = readAccountIndexSync(switchHome);
          autoSavedAccount = saved.account;
        } else if (status.matchedAccount !== null && status.credential !== null && status.tokenDrifted) {
          const synced = await syncDriftedTokenToVault({
            switchHome,
            activeStore,
            keyring: deps.keyring,
            vaultService,
            index,
            account: status.matchedAccount,
            credential: status.credential,
            rawSecret: rawActive,
            nowIso,
          });
          index = synced.index;
          autoSavedAccount = synced.account;
        }
        await verifyOutgoingSession(autoSavedAccount ?? status.matchedAccount, rawActive);
        const cleared = await deleteActive();
        return { cleared, autoSavedAccount };
      });
    },

    prepareAddAccount: (options) => addFlow.prepareAddAccount(options),
    completeAddAccount: (prepared, options) => addFlow.completeAddAccount(prepared, options),
    rollbackAddAccount: (prepared) => addFlow.rollbackAddAccount(prepared),
  };
}
