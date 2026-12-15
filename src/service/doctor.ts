import path from 'node:path';

import { createCodexActiveStore, decodeMacosHexJsonIfNeeded } from '../codex/active-store.ts';
import { CODEX_BIN, CODEX_HOME_ENV, VAULT_KEYRING_SERVICE } from '../core/constants.ts';
import { partitionPathEntries, resolveTrustedCommand } from '../core/executable.ts';
import { assertNoSymlinkAncestorsSync, lstatIfPresentSync } from '../core/fs-utils.ts';
import { isSupportedNodeVersion, NODE_RANGE_LABEL, sanitizeDiagnosticText } from '../core/guards.ts';
import { resolveCodexAuthPath, resolveIndexPath, resolveSwitchHome } from '../core/paths.ts';
import { decodeCodexCredentialOffline, formatCredentialIdentity } from '../core/token-codec.ts';
import { readVaultSecret } from '../keyring/chunked.ts';
import { detectRunningCodexProcesses } from '../process/detector.ts';
import { findAccountByCredential, readAccountIndexSync } from '../store/account-store.ts';
import type { AccountRecord, CodexActiveStoreHealth, DoctorCheck, DoctorDeps, DoctorReport } from '../types.ts';
import { assertVaultIdentityMatches, matchesVaultFingerprints } from './guards.ts';

const STORE_DIAGNOSTIC_MAX_CHARS = 320;
// Mirrors the bare command names passed to defaultCommandRunner, restart.ts and quota.ts on each platform.
const HELPER_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  darwin: ['osascript', 'open', 'ps'],
  linux: ['secret-tool', 'ps'],
  win32: ['powershell.exe', 'tasklist'],
};

export function buildHelperBinaryCheck(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): DoctorCheck {
  const resolved = [...(HELPER_COMMANDS[platform] ?? []), CODEX_BIN].map(
    (name) => `${name}=${resolveTrustedCommand(name, env, platform) ?? 'not found'}`,
  );
  const { rejected } = partitionPathEntries(env, platform);
  if (rejected.length === 0) {
    return {
      id: 'helper-binaries',
      severity: 'ok',
      summary: 'Helper binaries resolve from absolute locations only',
      detail: resolved.join(', '),
    };
  }
  const shown = rejected.map((entry) => JSON.stringify(entry)).join(', ');
  return {
    id: 'helper-binaries',
    severity: 'warn',
    summary: `PATH contains ${rejected.length} relative or empty entr${rejected.length === 1 ? 'y' : 'ies'}; gpt-switch ignores them`,
    detail: `Ignored PATH entries: ${shown}. Resolved: ${resolved.join(', ')}. Remove relative entries from PATH.`,
  };
}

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

function buildCodexStoreCheck(storeHealth: CodexActiveStoreHealth): DoctorCheck {
  if (!storeHealth.ok) {
    return {
      id: 'codex-store',
      severity: 'fail',
      summary: `Codex credential store (${storeHealth.mode}) unavailable`,
      detail: sanitizeDiagnosticText(
        storeHealth.detail,
        'Codex credential store check failed.',
        STORE_DIAGNOSTIC_MAX_CHARS,
      ),
    };
  }
  const hasSplitBrain =
    (storeHealth.mode === 'keyring' || storeHealth.mode === 'auto') &&
    storeHealth.authFilePresent &&
    storeHealth.keyringEntryPresent === true;
  if (hasSplitBrain) {
    const authPath = resolveCodexAuthPath(storeHealth.codexHome);
    return {
      id: 'codex-store',
      severity: 'warn',
      summary: `Codex credential store (${storeHealth.mode}) has both keyring entry and auth.json`,
      detail: `Both OS keyring (${storeHealth.keyringAccount}) and ${authPath} are present. Keyring takes precedence in "${storeHealth.mode}" mode; remove stale auth.json or re-switch with "gpt-switch use".`,
    };
  }
  return {
    id: 'codex-store',
    severity: 'ok',
    summary: `Codex credential store (${storeHealth.mode}) ready`,
    detail: sanitizeDiagnosticText(storeHealth.detail, 'Codex credential store ready.', STORE_DIAGNOSTIC_MAX_CHARS),
  };
}

function buildSwitchHomeCheck(switchHome: string): DoctorCheck {
  const homeStat = lstatIfPresentSync(switchHome);
  if (homeStat?.isSymbolicLink()) {
    return {
      id: 'switch-home',
      severity: 'fail',
      summary: 'Switch home directory is a symlink (rejected for security)',
      detail: switchHome,
    };
  }
  if (homeStat !== null && !homeStat.isDirectory()) {
    return {
      id: 'switch-home',
      severity: 'fail',
      summary: 'Switch home path exists but is not a directory',
      detail: switchHome,
    };
  }
  try {
    assertNoSymlinkAncestorsSync(switchHome);
  } catch (err: unknown) {
    return {
      id: 'switch-home',
      severity: 'fail',
      summary: 'Switch home ancestor path failed security boundary check',
      detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), switchHome),
    };
  }
  return {
    id: 'switch-home',
    severity: 'ok',
    summary: homeStat === null ? 'Switch home will be created on first save (mode 0700)' : 'Switch home directory OK',
    detail: switchHome,
  };
}

export async function runDoctor(deps: DoctorDeps): Promise<DoctorReport> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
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
  const detectProcesses = deps.detectProcesses ?? (() => detectRunningCodexProcesses({ platform, codexHome }));

  const checks: DoctorCheck[] = [];

  if (isSupportedNodeVersion(nodeVersion)) {
    checks.push({ id: 'runtime-node', severity: 'ok', summary: `Node ${nodeVersion} satisfies ${NODE_RANGE_LABEL}` });
  } else {
    checks.push({
      id: 'runtime-node',
      severity: 'fail',
      summary: `Node ${nodeVersion} does not satisfy ${NODE_RANGE_LABEL}`,
    });
  }

  const keyringHealth = await deps.keyring.checkHealth();
  checks.push({
    id: 'keyring-health',
    severity: keyringHealth.ok ? 'ok' : 'fail',
    summary: keyringHealth.backend,
    detail: sanitizeDiagnosticText(
      keyringHealth.detail,
      keyringHealth.ok ? 'Keyring accessible.' : 'Keyring unavailable.',
    ),
  });

  const storeHealth = await activeStore.checkHealth();
  checks.push(buildCodexStoreCheck(storeHealth));
  checks.push(buildSwitchHomeCheck(switchHome));
  checks.push(buildHelperBinaryCheck(env, platform));

  let accounts: readonly AccountRecord[] = [];
  try {
    const index = readAccountIndexSync(switchHome);
    accounts = index.accounts;
    checks.push({
      id: 'account-index',
      severity: 'ok',
      summary: `Sanitized account index valid (${accounts.length} saved account${accounts.length === 1 ? '' : 's'})`,
      detail: resolveIndexPath(switchHome),
    });
  } catch (err: unknown) {
    checks.push({
      id: 'account-index',
      severity: 'fail',
      summary: 'Account index unreadable or invalid',
      detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Account index error.'),
    });
  }

  if (storeHealth.ok) {
    try {
      const activeRead = await activeStore.read();
      if (activeRead.raw === null || activeRead.raw.trim().length === 0) {
        checks.push({
          id: 'active-session',
          severity: 'warn',
          summary: `No active Codex session found (${activeStore.mode} store)`,
          detail: 'Sign in with "codex login" or switch to a saved account with "gpt-switch use".',
        });
      } else {
        const decoded = decodeCodexCredentialOffline(activeRead.raw);
        const matched = findAccountByCredential(accounts, decoded);
        const label = formatCredentialIdentity(decoded);
        if (matched === null) {
          checks.push({
            id: 'active-session',
            severity: 'warn',
            summary: `Active session (${label}) via ${activeRead.location} is not yet saved in vault`,
            detail: 'Run "gpt-switch save" to archive it safely.',
          });
        } else {
          const drifted = matched.payloadFingerprint !== decoded.payloadFingerprint;
          checks.push({
            id: 'active-session',
            severity: 'ok',
            summary: `Active session matched saved account "${matched.alias}" (${label}) via ${activeRead.location}`,
            ...(drifted
              ? { detail: 'Active token has refreshed since last save; will auto-sync on next switch.' }
              : {}),
          });
        }
      }
    } catch (err: unknown) {
      checks.push({
        id: 'active-session',
        severity: 'fail',
        summary: 'Failed to inspect active Codex credential',
        detail: sanitizeDiagnosticText(
          err instanceof Error ? err.message : String(err),
          'Active credential check error.',
        ),
      });
    }
  }

  if (keyringHealth.ok) {
    const issues: string[] = [];
    for (const acc of accounts) {
      let rawVault: string | null;
      try {
        rawVault = await readVaultSecret(deps.keyring, vaultService, acc.id);
      } catch {
        issues.push(`"${acc.alias}" (unreadable, check keyring access and chunk integrity)`);
        continue;
      }
      if (rawVault === null) {
        issues.push(`"${acc.alias}" (missing)`);
        continue;
      }
      const decoded = decodeCodexCredentialOffline(decodeMacosHexJsonIfNeeded(rawVault));
      try {
        assertVaultIdentityMatches(acc, decoded);
      } catch {
        issues.push(`"${acc.alias}" (identity mismatch)`);
        continue;
      }
      if (!matchesVaultFingerprints(acc, decoded)) {
        issues.push(`"${acc.alias}" (fingerprint mismatch)`);
      }
    }

    if (issues.length > 0) {
      checks.push({
        id: 'vault-integrity',
        severity: 'fail',
        summary: `Vault integrity issues in ${issues.length} of ${accounts.length} saved account${accounts.length === 1 ? '' : 's'}`,
        detail: `${issues.join(', ')}. For each missing or mismatched backup, sign in to that account and run "gpt-switch save".`,
      });
    } else {
      checks.push({
        id: 'vault-integrity',
        severity: 'ok',
        summary: `All ${accounts.length} vaulted keyring slot${accounts.length === 1 ? '' : 's'} verified`,
      });
    }
  }

  try {
    const running = await detectProcesses();
    if (running.length > 0) {
      const detailList = running.map((p) => `${p.kind} (pid ${p.pid})`).join(', ');
      const hasDaemon = running.some((p) => p.kind === 'codex-daemon');
      checks.push({
        id: 'running-processes',
        severity: 'warn',
        summary: `Detected ${running.length} running Codex process${running.length === 1 ? '' : 'es'}`,
        detail: hasDaemon
          ? `${detailList}. If you switched without restarting the daemon, run "codex app-server daemon restart".`
          : detailList,
      });
    } else {
      checks.push({
        id: 'running-processes',
        severity: 'ok',
        summary: 'No running Codex processes detected',
      });
    }
  } catch (err: unknown) {
    checks.push({
      id: 'running-processes',
      severity: 'warn',
      summary: 'Unable to probe running Codex processes',
      detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Process probe failed.'),
    });
  }

  return {
    ok: !checks.some((c) => c.severity === 'fail'),
    platform,
    nodeVersion,
    codexHome,
    storeMode: activeStore.mode,
    switchHome,
    checks,
  };
}
