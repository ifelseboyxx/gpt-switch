export type CodexStoreMode = 'file' | 'keyring' | 'auto' | 'ephemeral';

export type CodexActiveLocation = 'file' | 'keyring' | 'none';

export type CodexAuthKind = 'chatgpt' | 'apikey' | 'opaque';

export interface DecodedCodexCredential {
  readonly kind: CodexAuthKind;
  readonly authMode: string | null;
  readonly email: string | null;
  readonly planType: string | null;
  readonly accountId: string | null;
  readonly userId: string | null;
  readonly apiKeyHint: string | null;
  readonly expiryMs: number | null;
  readonly lastRefresh: string | null;
  readonly hasRefreshToken: boolean;
  readonly tokenFingerprint: string;
  readonly payloadFingerprint: string;
}

export interface QuotaWindow {
  readonly minutes: number;
  readonly remainingPercent: number;
  readonly resetsAtMs: number | null;
}

export interface AccountQuotaSnapshot {
  readonly capturedAt: string;
  readonly windows: readonly QuotaWindow[];
}

export interface AccountRecord {
  readonly id: string;
  readonly alias: string;
  readonly authKind: CodexAuthKind;
  readonly authMode: string | null;
  readonly email: string | null;
  readonly planType: string | null;
  readonly accountId: string | null;
  readonly apiKeyHint: string | null;
  readonly tokenFingerprint: string;
  readonly payloadFingerprint: string;
  readonly savedAt: string;
  readonly updatedAt: string;
  readonly lastSwitchedAt: string | null;
  readonly lastQuota?: AccountQuotaSnapshot | null;
}

export interface AccountIndex {
  readonly version: 1;
  readonly previousAccountId?: string | null;
  readonly accounts: readonly AccountRecord[];
}

export interface KeyringHealth {
  readonly ok: boolean;
  readonly backend: string;
  readonly detail: string;
}

export interface KeyringBackend {
  readonly platform: string;
  get(service: string, account: string): Promise<string | null>;
  set(service: string, account: string, secret: string): Promise<void>;
  delete(service: string, account: string): Promise<boolean>;
  deleteMany?(service: string, accounts: readonly string[]): Promise<void>;
  checkHealth(): Promise<KeyringHealth>;
}

export interface CodexActiveReadResult {
  readonly raw: string | null;
  readonly location: CodexActiveLocation;
}

export interface CodexActiveStoreHealth {
  readonly ok: boolean;
  readonly mode: CodexStoreMode;
  readonly codexHome: string;
  readonly keyringAccount: string;
  readonly detail: string;
  readonly authFilePresent: boolean;
  readonly keyringEntryPresent: boolean | null;
}

export interface CodexActiveStore {
  readonly codexHome: string;
  readonly mode: CodexStoreMode;
  readonly keyringService: string;
  readonly keyringAccount: string;
  read(): Promise<CodexActiveReadResult>;
  write(rawSecret: string): Promise<CodexActiveLocation>;
  delete(): Promise<boolean>;
  checkHealth(): Promise<CodexActiveStoreHealth>;
}

export interface CodexActiveStoreOptions {
  readonly codexHome?: string;
  readonly mode?: CodexStoreMode;
  readonly keyring: KeyringBackend;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly allowWindowsDirectKeyring?: boolean;
}

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CommandRunOptions {
  readonly stdin?: string;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly signal?: AbortSignal;
  readonly windowsVerbatimArguments?: boolean;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: CommandRunOptions,
) => Promise<CommandResult>;

export type CodexProcessKind = 'codex-cli' | 'codex-ide' | 'codex-app' | 'codex-daemon';

export interface RunningProcessInfo {
  readonly pid: number;
  readonly kind: CodexProcessKind;
  readonly command: string;
  readonly host?: string;
  readonly startedAt?: string;
}

export interface CurrentStatus {
  readonly signedIn: boolean;
  readonly storeMode: CodexStoreMode;
  readonly activeLocation: CodexActiveLocation;
  readonly credential: DecodedCodexCredential | null;
  readonly matchedAccount: AccountRecord | null;
  readonly unsaved: boolean;
  readonly tokenDrifted: boolean;
}

export interface SaveAccountOptions {
  readonly expectedPayloadFingerprint?: string;
  readonly alias?: string;
  readonly now?: () => Date;
}

export interface SaveAccountResult {
  readonly account: AccountRecord;
  readonly created: boolean;
  readonly updated: boolean;
  readonly daemonRestarted?: boolean;
  readonly daemonRestartReason?: string;
}

export type SwitchProgressPhase =
  | 'checking'
  | 'stopping-app'
  | 'stopping-daemon'
  | 'saving-unsaved'
  | 'syncing-previous'
  | 'writing-active'
  | 'verifying'
  | 'restarting-app'
  | 'restarting-daemon';

export type ProcessRestartPolicy = boolean | 'if-running';

export interface SwitchAccountOptions {
  readonly expectedActiveFingerprint?: string | null;
  readonly force?: boolean;
  readonly discardUnsaved?: boolean;
  readonly autoSaveUnsaved?: boolean;
  readonly restartApp?: ProcessRestartPolicy;
  readonly restartDaemon?: ProcessRestartPolicy;
  readonly ignoreMissingRestartTargets?: boolean;
  readonly now?: () => Date;
  readonly confirmProceed?: (warning: SwitchGuardPrompt) => Promise<boolean>;
  readonly onPhase?: (phase: SwitchProgressPhase, detail?: string) => void;
}

export type SwitchGuardReason = 'running-processes' | 'process-probe-failed' | 'unsaved-active';

export interface SwitchGuardPrompt {
  readonly reason: SwitchGuardReason;
  readonly message: string;
  readonly processes?: readonly RunningProcessInfo[];
  readonly activeLabel?: string | null;
}

export interface SwitchAccountResult {
  readonly target: AccountRecord;
  readonly previousAccount: AccountRecord | null;
  readonly changed: boolean;
  readonly writtenLocation: CodexActiveLocation;
  readonly autoSavedPrevious: boolean;
  readonly autoSavedUnsavedAccount?: AccountRecord | null;
  readonly runningProcesses: readonly RunningProcessInfo[];
  readonly processProbeFailed?: true;
  readonly appRestarted: boolean;
  readonly appRestartReason?: string;
  readonly daemonRestarted: boolean;
  readonly daemonRestartReason?: string;
}

export interface RenameAccountResult {
  readonly account: AccountRecord;
  readonly previousAlias: string;
}

export interface RemoveAccountOptions {
  readonly expectedActiveFingerprint?: string | null;
  readonly logout?: boolean;
  readonly force?: boolean;
  readonly restartDaemon?: ProcessRestartPolicy;
  readonly ignoreMissingRestartTargets?: boolean;
  readonly confirmProceed?: SwitchAccountOptions['confirmProceed'];
  readonly onPhase?: SwitchAccountOptions['onPhase'];
}

export interface RemoveAccountResult {
  readonly removed: AccountRecord;
  readonly wasActive: boolean;
  readonly vaultDeleted: boolean;
  readonly loggedOut?: boolean;
  readonly runningProcesses?: readonly RunningProcessInfo[];
  readonly processProbeFailed?: true;
  readonly daemonRestarted?: boolean;
  readonly daemonRestartReason?: string;
}

export interface LogoutResult {
  readonly cleared: boolean;
  readonly autoSavedAccount: AccountRecord | null;
  readonly runningProcesses?: readonly RunningProcessInfo[];
  readonly processProbeFailed?: true;
  readonly daemonRestarted?: boolean;
  readonly daemonRestartReason?: string;
}

export type DoctorSeverity = 'ok' | 'warn' | 'fail';

export interface DoctorCheck {
  readonly id: string;
  readonly severity: DoctorSeverity;
  readonly summary: string;
  readonly detail?: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly platform: NodeJS.Platform;
  readonly nodeVersion: string;
  readonly codexHome: string;
  readonly storeMode: CodexStoreMode;
  readonly switchHome: string;
  readonly checks: readonly DoctorCheck[];
}

export interface MacosKeyringOptions {
  readonly runCommand?: CommandRunner;
  readonly keychainPath?: string;
}

export interface LinuxKeyringOptions {
  readonly runCommand?: CommandRunner;
}

export interface WindowsKeyringOptions {
  readonly runCommand?: CommandRunner;
}

export interface PlatformKeyringOptions {
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
  readonly env?: NodeJS.ProcessEnv;
}

export interface ProcessDetectorOptions {
  readonly codexHome?: string;
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
  readonly selfPid?: number;
  readonly timeoutMs?: number;
}

export interface StopProcessResult {
  readonly stopped: boolean;
  readonly reason?: string;
}

export interface RestartDesktopResult {
  readonly restarted: boolean;
  readonly reason: string;
}

export interface RestartDesktopOptions {
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
  readonly waitMs?: number;
  readonly detectProcesses?: (options?: { readonly timeoutMs?: number }) => Promise<readonly RunningProcessInfo[]>;
}

export interface RestartDaemonResult {
  readonly restarted: boolean;
  readonly reason: string;
}

export interface RestartDaemonOptions {
  readonly codexHome: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly runCommand?: CommandRunner;
  readonly timeoutMs?: number;
  readonly waitMs?: number;
  readonly detectProcesses?: (options?: { readonly timeoutMs?: number }) => Promise<readonly RunningProcessInfo[]>;
}

export interface SwitcherServiceDeps {
  readonly keyring: KeyringBackend;
  readonly activeStore?: CodexActiveStore;
  readonly codexHome?: string;
  readonly switchHome?: string;
  readonly vaultService?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly detectProcesses?: () => Promise<readonly RunningProcessInfo[]>;
  readonly stopDesktopApp?: (processes: readonly RunningProcessInfo[]) => Promise<StopProcessResult>;
  readonly relaunchDesktopApp?: () => Promise<{ restarted: boolean; reason?: string }>;
  readonly stopDaemon?: (processes: readonly RunningProcessInfo[]) => Promise<StopProcessResult>;
  readonly startDaemon?: () => Promise<{ restarted: boolean; reason?: string }>;
  /** @deprecated Prefer stopDesktopApp + relaunchDesktopApp for stop-before-write safety. */
  readonly restartDesktopApp?: (
    processes: readonly RunningProcessInfo[],
  ) => Promise<{ restarted: boolean; reason?: string }>;
  /** @deprecated Prefer stopDaemon + startDaemon for stop-before-write safety. */
  readonly restartDaemon?: (
    processes: readonly RunningProcessInfo[],
  ) => Promise<{ restarted: boolean; reason?: string }>;
  readonly readQuota?: (
    credential: DecodedCodexCredential,
    codexHome: string,
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
  ) => Promise<readonly QuotaWindow[]>;
}

export interface RefreshQuotaResult {
  readonly account: AccountRecord | null;
  readonly email: string | null;
  readonly quota: AccountQuotaSnapshot;
  readonly persisted: boolean;
}

export interface ListAccountsResult {
  readonly accounts: readonly AccountRecord[];
  readonly status: CurrentStatus;
  readonly previousAccountId: string | null;
}

export interface PreparedAddSession {
  readonly previousRawSecret: string | null;
  readonly previousSummary: DecodedCodexCredential | null;
  readonly previousAccount: AccountRecord | null;
  readonly autoSavedAccount?: AccountRecord | null;
  readonly stoppedDaemon?: boolean;
  readonly daemonStopReason?: string;
}

export interface AccountSwitcherService {
  readonly codexHome: string;
  readonly switchHome: string;
  readonly storeMode: CodexStoreMode;
  getCurrentStatus(): Promise<CurrentStatus>;
  listAccounts(): Promise<ListAccountsResult>;
  detectRunningProcesses(): Promise<readonly RunningProcessInfo[]>;
  probeActiveCredential(): Promise<DecodedCodexCredential | null>;
  canRefreshQuota(credential: DecodedCodexCredential | null): boolean;
  refreshActiveQuota(options?: { readonly signal?: AbortSignal }): Promise<RefreshQuotaResult>;
  saveCurrentAccount(options?: SaveAccountOptions): Promise<SaveAccountResult>;
  switchAccount(query: string, options?: SwitchAccountOptions): Promise<SwitchAccountResult>;
  renameAccount(query: string, newAlias: string): Promise<RenameAccountResult>;
  removeAccount(query: string, options?: RemoveAccountOptions): Promise<RemoveAccountResult>;
  logoutActiveAccount(options?: SwitchAccountOptions): Promise<LogoutResult>;
  prepareAddAccount(options?: SwitchAccountOptions): Promise<PreparedAddSession>;
  completeAddAccount(prepared: PreparedAddSession, options?: SaveAccountOptions): Promise<SaveAccountResult>;
  rollbackAddAccount(prepared: PreparedAddSession): Promise<boolean>;
}

export interface DoctorDeps {
  readonly keyring: KeyringBackend;
  readonly activeStore?: CodexActiveStore;
  readonly codexHome?: string;
  readonly switchHome?: string;
  readonly vaultService?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly nodeVersion?: string;
  readonly locale?: CliLocale;
  readonly detectProcesses?: () => Promise<readonly RunningProcessInfo[]>;
}

export type CliCommand =
  | 'tui'
  | 'list'
  | 'current'
  | 'save'
  | 'add'
  | 'use'
  | 'rename'
  | 'remove'
  | 'logout'
  | 'quota'
  | 'doctor'
  | 'help'
  | 'version';

export type CliLocale = 'en' | 'zh';

export interface ParsedCliArgs {
  readonly command: CliCommand;
  readonly positionals: readonly string[];
  readonly json: boolean;
  readonly force: boolean;
  readonly discardUnsaved: boolean;
  readonly restartApp: boolean;
  readonly restartDaemon: boolean;
  readonly noRestartDaemon: boolean;
  readonly logout: boolean;
  readonly quota: boolean;
  readonly noColor: boolean;
  readonly alias?: string;
  readonly lang?: CliLocale;
}

export interface CliRuntimeDeps {
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly stderr?: NodeJS.WritableStream;
  readonly isTTY?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly keyring?: KeyringBackend;
  readonly activeStore?: CodexActiveStore;
  readonly service?: AccountSwitcherService;
  readonly runDoctorFn?: () => Promise<DoctorReport>;
}

export type UnrecoveredProcessTarget = 'app' | 'daemon';

export type AccountIssue =
  | {
      readonly code:
        | 'backup-missing'
        | 'backup-stale'
        | 'backup-fingerprint'
        | 'backup-identity'
        | 'backup-verification'
        | 'credential-verification'
        | 'alias-conflict';
      readonly alias: string;
    }
  | { readonly code: 'account-missing'; readonly query: string; readonly suggestion: string | undefined }
  | { readonly code: 'ambiguous-email'; readonly query: string; readonly count: number }
  | {
      readonly code: 'process-running';
      readonly detail: string;
      readonly canRestartDaemon?: boolean;
      readonly daemonOptOut?: boolean;
    }
  | {
      readonly code: 'process-stop-failed';
      readonly target: 'app' | 'daemon';
      readonly detail: string;
    }
  | {
      readonly code: 'process-probe' | 'unsaved' | 'ephemeral-store' | 'unsupported-store';
      readonly detail: string;
    }
  | {
      readonly code:
        | 'session-changed'
        | 'no-session'
        | 'no-previous'
        | 'alias-exhausted'
        | 'probe-cancelled'
        | 'running-cancelled'
        | 'unsaved-cancelled'
        | 'index-failed'
        | 'quota-unavailable';
    }
  | { readonly code: 'rollback-failed'; readonly sessionChanged: boolean; readonly detail: string };
