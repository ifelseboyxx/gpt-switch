import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ACCOUNTS_INDEX_FILENAME,
  CODEX_AUTH_FILENAME,
  CODEX_CONFIG_FILENAME,
  CODEX_HOME_ENV,
  LOCK_FILENAME,
  SWITCH_HOME_ENV,
  SWITCH_SUBDIR,
} from './constants.ts';
import { nonEmptyStr } from './guards.ts';

function resolveUserHome(env: NodeJS.ProcessEnv): string {
  const envHome = nonEmptyStr(env.HOME) ?? nonEmptyStr(env.USERPROFILE);
  return envHome !== undefined ? path.resolve(envHome) : os.homedir();
}

export function resolveCodexHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = nonEmptyStr(env[CODEX_HOME_ENV]);
  if (override !== undefined) {
    return path.resolve(override);
  }
  return path.join(resolveUserHome(env), '.codex');
}

export function resolveSwitchHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = nonEmptyStr(env[SWITCH_HOME_ENV]);
  if (override !== undefined) {
    return path.resolve(override);
  }
  return path.join(resolveCodexHome(env), SWITCH_SUBDIR);
}

export function resolveIndexPath(switchHome: string): string {
  return path.join(switchHome, ACCOUNTS_INDEX_FILENAME);
}

export function resolveLockPath(switchHome: string): string {
  return path.join(switchHome, LOCK_FILENAME);
}

export function resolveCodexAuthPath(codexHome: string): string {
  return path.join(codexHome, CODEX_AUTH_FILENAME);
}

export function resolveCodexConfigPath(codexHome: string): string {
  return path.join(codexHome, CODEX_CONFIG_FILENAME);
}

// Matches openai/codex rust-v0.177.1 compute_store_key:
// cli|<sha256(canonical_codex_home_utf8)[:16]>
export function computeCodexKeyringAccount(codexHome: string): string {
  let canonical: string;
  try {
    canonical = fs.realpathSync(codexHome);
  } catch {
    canonical = path.resolve(codexHome);
  }
  const digest = createHash('sha256').update(canonical, 'utf8').digest('hex');
  return `cli|${digest.slice(0, 16)}`;
}
