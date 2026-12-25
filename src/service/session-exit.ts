import { withFileLock } from '../core/file-lock.ts';
import { formatCredentialIdentity } from '../core/token-codec.ts';
import { deleteVaultSecret } from '../keyring/chunked.ts';
import { DEFAULT_DAEMON_RESTART_POLICY } from '../process/policy.ts';
import { readAccountIndexSync, removeAccountFromIndex, writeAccountIndexSync } from '../store/account-store.ts';
import type {
  AccountRecord,
  CodexActiveReadResult,
  CodexActiveStore,
  KeyringBackend,
  LogoutResult,
  RemoveAccountOptions,
  RemoveAccountResult,
  RunningProcessInfo,
  SaveAccountOptions,
  SaveAccountResult,
  SwitchAccountOptions,
} from '../types.ts';
import {
  assertExpectedSession,
  buildCurrentStatus,
  checkUnsavedActiveGuard,
  detectAndCheckProcessGuard,
  resolveSavedAccount,
} from './guards.ts';
import {
  type ProcessLifecycleController,
  runWithStopRecovery,
  type TargetRestartOutcome,
} from './process-lifecycle.ts';
import { assertActiveUnchanged, recheckPostStopActive, syncDriftedTokenToVault } from './switch-commit.ts';

export interface SessionExitContext {
  readonly activeStore: CodexActiveStore;
  readonly keyring: KeyringBackend;
  readonly switchHome: string;
  readonly vaultService: string;
  readonly lockPath: string;
  readonly verifyOutgoingSession: (account: AccountRecord | null, rawActive: string | null) => Promise<void>;
  readonly readActive: () => Promise<CodexActiveReadResult>;
  readonly deleteActive: () => Promise<boolean>;
  readonly saveSecretIntoVaultLocked: (
    rawSecret: string,
    options: SaveAccountOptions,
    previousAccountId?: string | null,
  ) => Promise<SaveAccountResult>;
  readonly detectProcesses: () => Promise<readonly RunningProcessInfo[]>;
  readonly processLifecycle: ProcessLifecycleController;
}

function buildDaemonProcessExtras(
  running: readonly RunningProcessInfo[] | null,
  daemonOutcome: TargetRestartOutcome,
): Pick<LogoutResult, 'runningProcesses' | 'processProbeFailed' | 'daemonRestarted' | 'daemonRestartReason'> {
  return {
    ...(running === null ? { runningProcesses: [], processProbeFailed: true as const } : {}),
    ...(running !== null && running.length > 0 ? { runningProcesses: running } : {}),
    ...(daemonOutcome.restarted || daemonOutcome.reason !== undefined
      ? { daemonRestarted: daemonOutcome.restarted }
      : {}),
    ...(daemonOutcome.reason !== undefined ? { daemonRestartReason: daemonOutcome.reason } : {}),
  };
}

export function createSessionExitHandlers(ctx: SessionExitContext): {
  removeAccount(query: string, options?: RemoveAccountOptions): Promise<RemoveAccountResult>;
  logoutActiveAccount(options?: SwitchAccountOptions): Promise<LogoutResult>;
} {
  return {
    async removeAccount(query: string, options: RemoveAccountOptions = {}): Promise<RemoveAccountResult> {
      return withFileLock(ctx.lockPath, async () => {
        const index = readAccountIndexSync(ctx.switchHome);
        const existing = resolveSavedAccount(index.accounts, query);
        const activeRead = await ctx.readActive();
        const initialRaw = activeRead.raw !== null && activeRead.raw.trim().length > 0 ? activeRead.raw : null;
        const initialStatus = buildCurrentStatus(activeRead, ctx.activeStore.mode, index.accounts);
        assertExpectedSession(initialStatus.credential, options.expectedActiveFingerprint);
        const wasActive = initialStatus.matchedAccount?.id === existing.id;

        if (!wasActive || options.logout !== true) {
          const vaultDeleted = await deleteVaultSecret(ctx.keyring, ctx.vaultService, existing.id);
          writeAccountIndexSync(ctx.switchHome, removeAccountFromIndex(index, existing.id));
          return { removed: existing, wasActive, vaultDeleted };
        }

        const guardOpts: SwitchAccountOptions = {
          ...options,
          restartApp: false,
          restartDaemon: options.restartDaemon ?? DEFAULT_DAEMON_RESTART_POLICY,
        };
        const running = await detectAndCheckProcessGuard(ctx.detectProcesses, guardOpts, true);
        const stopState = await ctx.processLifecycle.stopBeforeWrite(running, guardOpts);
        const { vaultDeleted, cleared } = await runWithStopRecovery(
          ctx.processLifecycle,
          stopState,
          guardOpts,
          async () => {
            let expectedRaw = initialRaw;
            if (stopState.stoppedAny) {
              const post = await recheckPostStopActive(
                ctx.activeStore,
                index.accounts,
                initialStatus,
                initialRaw,
                existing.id,
              );
              expectedRaw = post.raw;
            }
            await assertActiveUnchanged(ctx.activeStore, expectedRaw);
            const cleared = await ctx.deleteActive();
            const deleted = await deleteVaultSecret(ctx.keyring, ctx.vaultService, existing.id);
            writeAccountIndexSync(ctx.switchHome, removeAccountFromIndex(index, existing.id));
            return { vaultDeleted: deleted, cleared };
          },
        );

        const { daemon } = await ctx.processLifecycle.startAfterCommit(stopState, running, guardOpts);
        return {
          removed: existing,
          wasActive,
          vaultDeleted,
          loggedOut: cleared,
          ...buildDaemonProcessExtras(running, daemon),
        };
      });
    },

    async logoutActiveAccount(options: SwitchAccountOptions = {}): Promise<LogoutResult> {
      return withFileLock(ctx.lockPath, async () => {
        const activeRead = await ctx.readActive();
        const initialRaw = activeRead.raw !== null && activeRead.raw.trim().length > 0 ? activeRead.raw : null;
        if (initialRaw === null) return { cleared: false, autoSavedAccount: null };
        let rawActive = initialRaw;
        let index = readAccountIndexSync(ctx.switchHome);
        let status = buildCurrentStatus(activeRead, ctx.activeStore.mode, index.accounts);
        assertExpectedSession(status.credential, options.expectedActiveFingerprint);
        if (status.unsaved && status.credential !== null && options.autoSaveUnsaved !== true) {
          await checkUnsavedActiveGuard(status.credential, options);
        }

        const stopOpts: SwitchAccountOptions = { ...options, restartApp: false };
        const running = await detectAndCheckProcessGuard(ctx.detectProcesses, stopOpts, true);
        const stopState = await ctx.processLifecycle.stopBeforeWrite(running, stopOpts);
        const { cleared, autoSavedAccount } = await runWithStopRecovery(
          ctx.processLifecycle,
          stopState,
          stopOpts,
          async () => {
            if (stopState.stoppedAny) {
              const post = await recheckPostStopActive(ctx.activeStore, index.accounts, status, rawActive);
              rawActive = post.raw ?? rawActive;
              status = post.status;
            }

            let savedAccount: AccountRecord | null = null;
            if (status.unsaved && status.credential !== null && options.autoSaveUnsaved === true) {
              options.onPhase?.('saving-unsaved', formatCredentialIdentity(status.credential));
              const saved = await ctx.saveSecretIntoVaultLocked(rawActive, { now: options.now });
              index = readAccountIndexSync(ctx.switchHome);
              savedAccount = saved.account;
            } else if (status.matchedAccount !== null && status.credential !== null && status.tokenDrifted) {
              options.onPhase?.('syncing-previous', status.matchedAccount.alias);
              const synced = await syncDriftedTokenToVault({
                switchHome: ctx.switchHome,
                activeStore: ctx.activeStore,
                keyring: ctx.keyring,
                vaultService: ctx.vaultService,
                index,
                account: status.matchedAccount,
                credential: status.credential,
                rawSecret: rawActive,
                nowIso: (options.now ?? (() => new Date()))().toISOString(),
              });
              index = synced.index;
              savedAccount = synced.account;
            }
            await ctx.verifyOutgoingSession(savedAccount ?? status.matchedAccount, rawActive);
            return { cleared: await ctx.deleteActive(), autoSavedAccount: savedAccount };
          },
        );

        const { daemon } = await ctx.processLifecycle.startAfterCommit(stopState, running, stopOpts);
        return { cleared, autoSavedAccount, ...buildDaemonProcessExtras(running, daemon) };
      });
    },
  };
}
