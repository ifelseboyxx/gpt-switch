import path from 'node:path';

import { createCodexActiveStore } from '../codex/active-store.ts';
import { canQueryQuota, readCodexQuota } from '../codex/quota.ts';
import { CODEX_HOME_ENV, VAULT_KEYRING_SERVICE } from '../core/constants.ts';
import { withFileLock } from '../core/file-lock.ts';
import { normalizeAlias } from '../core/guards.ts';
import { resolveLockPath, resolveSwitchHome } from '../core/paths.ts';
import { decodeCodexCredentialOffline, formatCredentialIdentity } from '../core/token-codec.ts';
import { detectRunningCodexProcesses } from '../process/detector.ts';
import { analyzeRunningProcesses } from '../process/policy.ts';
import { readAccountIndexSync, upsertAccountInIndex, writeAccountIndexSync } from '../store/account-store.ts';
import type {
  AccountRecord,
  AccountSwitcherService,
  CodexActiveLocation,
  CodexActiveReadResult,
  CurrentStatus,
  DecodedCodexCredential,
  ListAccountsResult,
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
  checkProcessGuard,
  checkUnsavedActiveGuard,
  detectAndCheckProcessGuard,
  isRestartRequested,
  probeRunningProcesses,
  resolveSavedAccount,
  resolveSwitchTarget,
} from './guards.ts';
import { buildSwitchRestartFields, createProcessLifecycle, runWithStopRecovery } from './process-lifecycle.ts';
import { refreshActiveQuota } from './quota-sync.ts';
import { createSessionExitHandlers } from './session-exit.ts';
import {
  commitSwitchCredentialAndIndex,
  readVerifiedBackup,
  recheckPostStopActive,
  saveCredentialToVault,
  syncDriftedTokenToVault,
  syncOrVerifySameAccount,
  verifyOutgoingSession,
} from './switch-commit.ts';

function resolveScopedSwitchHome(
  explicitSwitchHome: string | undefined,
  codexHome: string,
  env: NodeJS.ProcessEnv,
): string {
  return explicitSwitchHome !== undefined
    ? path.resolve(explicitSwitchHome)
    : resolveSwitchHome({ ...env, [CODEX_HOME_ENV]: codexHome });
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
  const processLifecycle = createProcessLifecycle(deps, platform, codexHome, env);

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

  const saveSecretIntoVaultLocked = (
    rawSecret: string,
    options: SaveAccountOptions,
    previousAccountId?: string | null,
  ): Promise<SaveAccountResult> =>
    saveCredentialToVault({
      switchHome,
      activeStore,
      keyring: deps.keyring,
      vaultService,
      rawSecret,
      options,
      previousAccountId,
    });

  const verifyOutgoing = (account: AccountRecord | null, rawActive: string | null): Promise<void> =>
    verifyOutgoingSession(activeStore, deps.keyring, vaultService, account, rawActive);

  const flowCtx = {
    activeStore,
    keyring: deps.keyring,
    switchHome,
    vaultService,
    lockPath,
    verifyOutgoingSession: verifyOutgoing,
    readActive,
    writeActive,
    deleteActive,
    saveSecretIntoVaultLocked,
    detectProcesses,
    processLifecycle,
  };
  const addFlow = createAddFlowHandlers(flowCtx);
  const sessionExit = createSessionExitHandlers(flowCtx);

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
        let index = readAccountIndexSync(switchHome);
        const activeRead = await readActive();
        let rawActive = activeRead.raw !== null && activeRead.raw.trim().length > 0 ? activeRead.raw : null;
        let activeStatus = buildCurrentStatus(activeRead, activeStore.mode, index.accounts);

        assertExpectedSession(activeStatus.credential, options.expectedActiveFingerprint);
        const target = resolveSwitchTarget(index, activeStatus.matchedAccount, query);
        if (activeStatus.matchedAccount?.id === target.id) {
          const wantsAppRestart = isRestartRequested(options.restartApp);
          const wantsDaemonRestart = isRestartRequested(options.restartDaemon);
          const explicitRestart = options.restartApp === true || options.restartDaemon === true;
          const syncSame = (st: CurrentStatus, raw: string | null) =>
            syncOrVerifySameAccount({
              switchHome,
              activeStore,
              keyring: deps.keyring,
              vaultService,
              index,
              target,
              activeStatus: st,
              rawActive: raw,
              options,
            });
          const fastPath = async (
            extra: Partial<Pick<SwitchAccountResult, 'runningProcesses' | 'processProbeFailed'>> = {},
          ): Promise<SwitchAccountResult> => {
            const { current, autoSavedPrevious } = await syncSame(activeStatus, rawActive);
            return {
              target: current,
              previousAccount: current,
              changed: false,
              writtenLocation: activeRead.location,
              autoSavedPrevious,
              autoSavedUnsavedAccount: null,
              runningProcesses: extra.runningProcesses ?? [],
              ...(extra.processProbeFailed ? { processProbeFailed: true as const } : {}),
              appRestarted: false,
              daemonRestarted: false,
            };
          };
          if (!wantsAppRestart && !wantsDaemonRestart) return fastPath();

          let running: readonly RunningProcessInfo[] | null;
          if (!explicitRestart && options.force !== true) {
            try {
              running = await detectProcesses();
            } catch {
              return fastPath({ processProbeFailed: true });
            }
          } else {
            running = await probeRunningProcesses(detectProcesses, options);
          }
          if (running !== null) {
            const hasRequestedTarget =
              (wantsAppRestart && running.some((p) => p.kind === 'codex-app')) ||
              (wantsDaemonRestart && running.some((p) => p.kind === 'codex-daemon'));
            const strictTarget = explicitRestart && options.ignoreMissingRestartTargets !== true;
            if (!hasRequestedTarget && !strictTarget) return fastPath();
            if (!explicitRestart && options.force !== true) {
              const guard = analyzeRunningProcesses(running);
              const canAutoRestart =
                (guard.kind === 'daemon-only' && wantsDaemonRestart) ||
                (guard.kind === 'restartable-only' &&
                  (!guard.hasApp || wantsAppRestart) &&
                  (!guard.hasDaemon || wantsDaemonRestart));
              if (!canAutoRestart) return fastPath({ runningProcesses: running });
            }
            await checkProcessGuard(running, options, true);
          }

          const stopState = await processLifecycle.stopBeforeWrite(running, options);
          const { current, autoSavedPrevious, writtenLocation } = await runWithStopRecovery(
            processLifecycle,
            stopState,
            options,
            async () => {
              let location: CodexActiveLocation = activeRead.location;
              if (stopState.stoppedAny) {
                const post = await recheckPostStopActive(
                  activeStore,
                  index.accounts,
                  activeStatus,
                  rawActive,
                  target.id,
                );
                rawActive = post.raw;
                activeStatus = post.status;
                location = post.location;
              }
              return { ...(await syncSame(activeStatus, rawActive)), writtenLocation: location };
            },
          );
          const outcomes = await processLifecycle.startAfterCommit(stopState, running, options);
          return {
            target: current,
            previousAccount: current,
            changed: false,
            writtenLocation,
            autoSavedPrevious,
            autoSavedUnsavedAccount: null,
            ...buildSwitchRestartFields(running, outcomes),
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
        const stopState = await processLifecycle.stopBeforeWrite(running, options);
        const { previousAccount, autoSavedUnsavedAccount, autoSavedPrevious, switchedTarget, writtenLocation } =
          await runWithStopRecovery(processLifecycle, stopState, options, async () => {
            if (stopState.stoppedAny) {
              const post = await recheckPostStopActive(activeStore, index.accounts, activeStatus, rawActive);
              rawActive = post.raw;
              activeStatus = post.status;
            }

            let prevAccount = activeStatus.matchedAccount;
            let savedUnsaved: AccountRecord | null = null;
            let syncedPrev = false;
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
              prevAccount = saved.account;
              savedUnsaved = saved.account;
            }

            if (
              savedUnsaved === null &&
              rawActive !== null &&
              prevAccount !== null &&
              activeStatus.credential !== null
            ) {
              assertVaultIdentityMatches(prevAccount, activeStatus.credential);
              if (activeStatus.tokenDrifted) {
                options.onPhase?.('syncing-previous', prevAccount.alias);
                const synced = await syncDriftedTokenToVault({
                  switchHome,
                  activeStore,
                  keyring: deps.keyring,
                  vaultService,
                  index,
                  account: prevAccount,
                  credential: activeStatus.credential,
                  rawSecret: rawActive,
                  nowIso: (options.now ?? (() => new Date()))().toISOString(),
                });
                index = synced.index;
                prevAccount = synced.account;
                syncedPrev = true;
              }
            }

            options.onPhase?.('writing-active', target.alias);
            await verifyOutgoing(prevAccount, rawActive);
            const committed = await commitSwitchCredentialAndIndex({
              activeStore,
              switchHome,
              index,
              target,
              targetSecret,
              rawActive,
              previousAccount: prevAccount,
              options,
            });
            return {
              previousAccount: prevAccount,
              autoSavedUnsavedAccount: savedUnsaved,
              autoSavedPrevious: syncedPrev,
              switchedTarget: committed.switchedTarget,
              writtenLocation: committed.writtenLocation,
            };
          });

        const outcomes = await processLifecycle.startAfterCommit(stopState, running, options);
        return {
          target: switchedTarget,
          previousAccount,
          changed: true,
          writtenLocation,
          autoSavedPrevious,
          autoSavedUnsavedAccount,
          ...buildSwitchRestartFields(running, outcomes),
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

    removeAccount: (query, options) => sessionExit.removeAccount(query, options),
    logoutActiveAccount: (options) => sessionExit.logoutActiveAccount(options),
    prepareAddAccount: (options) => addFlow.prepareAddAccount(options),
    completeAddAccount: (prepared, options) => addFlow.completeAddAccount(prepared, options),
    rollbackAddAccount: (prepared) => addFlow.rollbackAddAccount(prepared),
  };
}
