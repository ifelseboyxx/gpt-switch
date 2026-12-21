import type { AccountIssue, AccountSwitcherService, CliRuntimeDeps, CodexActiveStore, CodexActiveStoreOptions, CodexStoreMode, DecodedCodexCredential, DoctorDeps, DoctorReport, KeyringBackend, ParsedCliArgs, PlatformKeyringOptions, SwitcherServiceDeps, UnrecoveredProcessTarget } from "./types.mjs";
export declare function parseCliArgs(argv: readonly string[]): ParsedCliArgs;
export declare function runCli(argv: readonly string[], deps?: CliRuntimeDeps): Promise<number>;
export declare function createCodexActiveStore(options: CodexActiveStoreOptions): CodexActiveStore;
export declare function resolveCodexStoreMode(codexHome: string, env?: NodeJS.ProcessEnv): CodexStoreMode;
export declare const APP_NAME = "gpt-switch";
export declare const APP_VERSION = "0.4.0";
export declare const CODEX_KEYRING_SERVICE = "Codex Auth";
export declare const VAULT_KEYRING_SERVICE = "gpt-switch-vault";
export declare function computeCodexKeyringAccount(codexHome: string): string;
export declare function resolveCodexHome(env?: NodeJS.ProcessEnv): string;
export declare function resolveSwitchHome(env?: NodeJS.ProcessEnv): string;
export declare function decodeCodexCredentialOffline(rawSecret: string): DecodedCodexCredential;
export declare function deriveProfileId(summary: DecodedCodexCredential): string;
export declare function createMemoryKeyring(initialEntries?: ReadonlyArray<readonly [string, string, string]>): KeyringBackend;
export declare function createPlatformKeyring(options?: PlatformKeyringOptions): KeyringBackend;
export declare class AccountError extends Error {
	readonly issue: AccountIssue;
	readonly unrecoveredProcesses?: readonly UnrecoveredProcessTarget[];
	constructor(issue: AccountIssue, message: string, options?: ErrorOptions, unrecoveredProcesses?: readonly UnrecoveredProcessTarget[]);
}
export declare function runDoctor(deps: DoctorDeps): Promise<DoctorReport>;
export declare function createAccountSwitcherService(deps: SwitcherServiceDeps): AccountSwitcherService;
export * from "./types.mjs";
