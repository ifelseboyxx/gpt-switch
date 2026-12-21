import { withFileLock } from '../core/file-lock.ts';
import { decodeCodexCredentialOffline, formatCredentialIdentity } from '../core/token-codec.ts';
import { readAccountIndexSync } from '../store/account-store.ts';
import type {
  AccountRecord,
  CodexActiveLocation,
  CodexActiveReadResult,
  CodexActiveStore,
  KeyringBackend,
  PreparedAddSession,
  RunningProcessInfo,
  SaveAccountOptions,
  SaveAccountResult,
  SwitchAccountOptions,
} from '../types.ts';
import { AccountError, sessionChanged, withUnrecoveredProcesses } from './account-error.ts';
import {
  assertExpectedSession,
  buildCurrentStatus,
  checkUnsavedActiveGuard,
  detectAndCheckProcessGuard,
  isSameCredential,
} from './guards.ts';
import type { ProcessLifecycleController } from './process-lifecycle.ts';
import { sameCanonicalCredential, syncDriftedTokenToVault } from './switch-commit.ts';

export interface AddFlowContext {
  readonly activeStore: CodexActiveStore;
  readonly keyring: KeyringBackend;
  readonly switchHome: string;
  readonly vaultService: string;
  readonly lockPath: string;
  readonly verifyOutgoingSession: (account: AccountRecord | null, rawActive: string | null) => Promise<void>;
  readonly readActive: () => Promise<CodexActiveReadResult>;
  readonly writeActive: (rawSecret: string) => Promise<CodexActiveLocation>;
  readonly deleteActive: () => Promise<boolean>;
  readonly saveSecretIntoVaultLocked: (
    rawSecret: string,
    options: SaveAccountOptions,
    previousAccountId?: string | null,
  ) => Promise<SaveAccountResult>;
  readonly detectProcesses: () => Promise<readonly RunningProcessInfo[]>;
  readonly processLifecycle: ProcessLifecycleController;
}

const RESTART_STOPPED_DAEMON = {
  stoppedAny: true,
  app: { mode: 'skip' as const },
  daemon: { mode: 'stopped' as const },
};

export function createAddFlowHandlers(ctx: AddFlowContext): {
  prepareAddAccount(options?: SwitchAccountOptions): Promise<PreparedAddSession>;
  completeAddAccount(prepared: PreparedAddSession, options?: SaveAccountOptions): Promise<SaveAccountResult>;
  rollbackAddAccount(prepared: PreparedAddSession): Promise<boolean>;
} {
  return {
    async prepareAddAccount(options: SwitchAccountOptions = {}): Promise<PreparedAddSession> {
      return withFileLock(ctx.lockPath, async () => {
        let activeRead = await ctx.readActive();
        let rawActive = activeRead.raw !== null && activeRead.raw.trim().length > 0 ? activeRead.raw : null;
        let index = readAccountIndexSync(ctx.switchHome);
        let status = buildCurrentStatus(activeRead, ctx.activeStore.mode, index.accounts);

        assertExpectedSession(status.credential, options.expectedActiveFingerprint);
        const running = await detectAndCheckProcessGuard(ctx.detectProcesses, options, false);
        const stopOpts: SwitchAccountOptions = { ...options, restartApp: false };
        const stopState = await ctx.processLifecycle.stopBeforeWrite(running, stopOpts);

        try {
          if (stopState.stoppedAny) {
            const postStopRead = await ctx.readActive();
            const postStopRaw =
              postStopRead.raw !== null && postStopRead.raw.trim().length > 0 ? postStopRead.raw : null;
            const postStopStatus = buildCurrentStatus(postStopRead, ctx.activeStore.mode, index.accounts);
            if (status.credential === null) {
              if (!sameCanonicalCredential(postStopRaw, rawActive)) throw sessionChanged();
            } else if (
              postStopStatus.credential === null ||
              !isSameCredential(status.credential, postStopStatus.credential)
            ) {
              throw sessionChanged();
            }
            activeRead = postStopRead;
            rawActive = postStopRaw;
            status = postStopStatus;
          }

          let previousAccount = status.matchedAccount;
          let autoSavedAccount: AccountRecord | null = null;
          if (rawActive !== null && status.signedIn && status.unsaved && status.credential !== null) {
            if (options.autoSaveUnsaved === true) {
              const saved = await ctx.saveSecretIntoVaultLocked(rawActive, { now: options.now });
              index = readAccountIndexSync(ctx.switchHome);
              previousAccount = saved.account;
              autoSavedAccount = saved.account;
            } else {
              await checkUnsavedActiveGuard(status.credential, options);
            }
          }

          const nowIso = (options.now ?? (() => new Date()))().toISOString();
          if (
            autoSavedAccount === null &&
            rawActive !== null &&
            previousAccount !== null &&
            status.credential !== null &&
            status.tokenDrifted
          ) {
            const synced = await syncDriftedTokenToVault({
              switchHome: ctx.switchHome,
              activeStore: ctx.activeStore,
              keyring: ctx.keyring,
              vaultService: ctx.vaultService,
              index,
              account: previousAccount,
              credential: status.credential,
              rawSecret: rawActive,
              nowIso,
            });
            index = synced.index;
            previousAccount = synced.account;
          }
          await ctx.verifyOutgoingSession(previousAccount, rawActive);

          if (activeRead.raw !== null) {
            await ctx.deleteActive();
          }

          return {
            previousRawSecret: rawActive,
            previousSummary: status.credential,
            previousAccount,
            autoSavedAccount,
            ...(stopState.daemon.mode === 'stopped' ? { stoppedDaemon: true } : {}),
          };
        } catch (err: unknown) {
          if (stopState.stoppedAny) {
            const unrecovered = await ctx.processLifecycle.recoverStopped(stopState, stopOpts);
            throw withUnrecoveredProcesses(err, unrecovered);
          }
          throw err;
        }
      });
    },

    async completeAddAccount(
      prepared: PreparedAddSession,
      options: SaveAccountOptions = {},
    ): Promise<SaveAccountResult> {
      return withFileLock(ctx.lockPath, async () => {
        const activeRead = await ctx.readActive();
        if (activeRead.raw === null || activeRead.raw.trim().length === 0) {
          throw new AccountError(
            { code: 'no-session' },
            'No new active Codex session detected yet. Complete "codex login" first.',
          );
        }
        const newSummary = decodeCodexCredentialOffline(activeRead.raw);
        if (isSameCredential(prepared.previousSummary, newSummary)) {
          throw new Error(
            `Detected the same account (${formatCredentialIdentity(newSummary)}). Sign in with a different Codex account or workspace.`,
          );
        }
        const saved = await ctx.saveSecretIntoVaultLocked(
          activeRead.raw,
          options,
          prepared.previousAccount?.id ?? null,
        );
        if (prepared.stoppedDaemon === true) {
          await ctx.processLifecycle.recoverStopped(RESTART_STOPPED_DAEMON, {});
        }
        return saved;
      });
    },

    async rollbackAddAccount(prepared: PreparedAddSession): Promise<boolean> {
      const previousRawSecret = prepared.previousRawSecret;
      if (previousRawSecret === null || previousRawSecret.trim().length === 0) {
        if (prepared.stoppedDaemon === true) {
          await ctx.processLifecycle.recoverStopped(RESTART_STOPPED_DAEMON, {});
        }
        return false;
      }
      return withFileLock(ctx.lockPath, async () => {
        const currentRead = await ctx.readActive();
        if (currentRead.raw !== null && currentRead.raw.trim().length > 0) {
          const matches = sameCanonicalCredential(currentRead.raw, previousRawSecret);
          if (prepared.stoppedDaemon === true) {
            await ctx.processLifecycle.recoverStopped(RESTART_STOPPED_DAEMON, {});
          }
          return matches;
        }
        await ctx.writeActive(previousRawSecret);
        if (prepared.stoppedDaemon === true) {
          await ctx.processLifecycle.recoverStopped(RESTART_STOPPED_DAEMON, {});
        }
        return true;
      });
    },
  };
}
