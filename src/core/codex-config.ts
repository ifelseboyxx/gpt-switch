import type { CodexStoreMode } from '../types.ts';
import { CODEX_STORE_ENV, MAX_CONFIG_BYTES } from './constants.ts';
import { readBoundedFileFollowingSymlinksSync } from './fs-utils.ts';
import { nonEmptyStr } from './guards.ts';
import { resolveCodexConfigPath } from './paths.ts';

const VALID_STORE_MODES: ReadonlySet<string> = new Set(['file', 'keyring', 'auto', 'ephemeral']);
const TOP_LEVEL_KEY_RE = /^cli_auth_credentials_store\s*=\s*(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$/;

export function isCodexStoreMode(value: string): value is CodexStoreMode {
  return VALID_STORE_MODES.has(value);
}

export function parseCodexStoreModeFromToml(tomlText: string): CodexStoreMode | null {
  let found: CodexStoreMode | null = null;
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    // Stop at the first TOML table header so [profiles.*] sections do not shadow root config.
    if (trimmed.startsWith('[')) break;
    const match = TOP_LEVEL_KEY_RE.exec(trimmed);
    if (match === null) continue;
    const rawValue = (match[1] ?? match[2] ?? '').trim().toLowerCase();
    if (!isCodexStoreMode(rawValue)) {
      throw new Error(
        `Unsupported cli_auth_credentials_store value "${rawValue}" in config.toml. Expected one of: file, keyring, auto, ephemeral.`,
      );
    }
    found = rawValue;
  }
  return found;
}

export function resolveCodexStoreMode(codexHome: string, env: NodeJS.ProcessEnv = process.env): CodexStoreMode {
  const envOverride = nonEmptyStr(env[CODEX_STORE_ENV]);
  if (envOverride !== undefined) {
    const normalized = envOverride.toLowerCase();
    if (!isCodexStoreMode(normalized)) {
      throw new Error(
        `Unsupported ${CODEX_STORE_ENV} value "${envOverride}". Expected one of: file, keyring, auto, ephemeral.`,
      );
    }
    return normalized;
  }

  const configPath = resolveCodexConfigPath(codexHome);
  const rawConfig = readBoundedFileFollowingSymlinksSync(configPath, MAX_CONFIG_BYTES);
  if (rawConfig === null) {
    return 'file';
  }
  return parseCodexStoreModeFromToml(rawConfig) ?? 'file';
}
