export const APP_NAME = 'gpt-switch';
export const APP_VERSION = '0.5.0';

export const CODEX_KEYRING_SERVICE = 'Codex Auth';
export const VAULT_KEYRING_SERVICE = 'gpt-switch-vault';

export const SWITCH_HOME_ENV = 'GPT_SWITCH_HOME';
export const CODEX_HOME_ENV = 'CODEX_HOME';
export const CODEX_BIN = 'codex';
export const CODEX_STORE_ENV = 'GPT_SWITCH_CODEX_STORE';
export const MACOS_KEYCHAIN_ENV = 'GPT_SWITCH_MACOS_KEYCHAIN';

export const SWITCH_SUBDIR = 'gpt-switch';
export const ACCOUNTS_INDEX_FILENAME = 'accounts.json';
export const LOCK_FILENAME = '.lock';
export const CODEX_AUTH_FILENAME = 'auth.json';
export const CODEX_CONFIG_FILENAME = 'config.toml';

export const MAX_ALIAS_LENGTH = 64;
export const MAX_INDEX_BYTES: number = 1024 * 1024;
export const MAX_CONFIG_BYTES: number = 1024 * 1024;
export const MAX_CREDENTIAL_BYTES: number = 512 * 1024;
export const MAX_LOCK_FILE_BYTES: number = 1024;
export const MAX_COMMAND_OUTPUT_BYTES: number = 2 * 1024 * 1024;
export const MAX_SINGLE_KEYRING_ITEM_BYTES = 3400;
export const MAX_VAULT_CHUNKS = 32;

export const CHUNK_MANIFEST_PREFIX = 'gpt-switch-chunked:v1:';
export const CHUNK_MANIFEST_V2_PREFIX = 'gpt-switch-chunked:v2:';

export const KEYRING_COMMAND_TIMEOUT_MS = 15_000;
export const COMMAND_TERMINATION_GRACE_MS = 1500;
export const FILE_LOCK_TIMEOUT_MS = 10_000;
export const FILE_LOCK_STALE_MS = 30_000;
