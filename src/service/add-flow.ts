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
import { AccountError } from './account-error.ts';
import {
  assertExpectedSession,
  buildCurrentStatus,
  checkUnsavedActiveGuard,
  detectAndCheckProcessGuard,
  isSameCredential,
} from './guards.ts';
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
}

export function createAddFlowHandlers(ctx: AddFlowContext): {
  prepareAddAccount(options?: SwitchAccountOptions): Promise<PreparedAddSession>;
  completeAddAccount(prepared: PreparedAddSession, options?: SaveAccountOptions): Promise<SaveAccountResult>;
  rollbackAddAccount(prepared: PreparedAddSession): Promise<boolean>;
} {
  return {
    async prepareAddAccount(options: SwitchAccountOptions = {}): Promise<PreparedAddSession> {
      return withFileLock(ctx.lockPath, async () => {
        const activeRead = await ctx.readActive();
        const rawActive = activeRead.raw !== null && activeRead.raw.trim().length > 0 ? activeRead.raw : null;
        let index = readAccountIndexSync(ctx.switchHome);
        const status = buildCurrentStatus(activeRead, ctx.activeStore.mode, index.accounts);

        assertExpectedSession(status.credential, options.expectedActiveFingerprint);
        await detectAndCheckProcessGuard(ctx.detectProcesses, options, false);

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
        };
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
        return ctx.saveSecretIntoVaultLocked(activeRead.raw, options, prepared.previousAccount?.id ?? null);
      });
    },

    async rollbackAddAccount(prepared: PreparedAddSession): Promise<boolean> {
      const previousRawSecret = prepared.previousRawSecret;
      if (previousRawSecret === null || previousRawSecret.trim().length === 0) return false;
      return withFileLock(ctx.lockPath, async () => {
        const currentRead = await ctx.readActive();
        if (currentRead.raw !== null && currentRead.raw.trim().length > 0) {
          return sameCanonicalCredential(currentRead.raw, previousRawSecret);
        }
        await ctx.writeActive(previousRawSecret);
        return true;
      });
    },
  };
}
