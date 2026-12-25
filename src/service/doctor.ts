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
import { formatProcessIdentifier } from '../process/policy.ts';
import { findAccountByCredential, readAccountIndexSync } from '../store/account-store.ts';
import type {
  AccountRecord,
  CliLocale,
  CodexActiveStoreHealth,
  DoctorCheck,
  DoctorDeps,
  DoctorReport,
} from '../types.ts';
import { type DoctorMessages, getDoctorMessages } from './doctor-messages.ts';
import { assertVaultIdentityMatches, matchesVaultFingerprints } from './guards.ts';

const STORE_DIAGNOSTIC_MAX_CHARS = 320;
const HELPER_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  darwin: ['osascript', 'open', 'ps'],
  linux: ['secret-tool', 'ps'],
  win32: ['powershell.exe', 'tasklist'],
};

export function buildHelperBinaryCheck(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  locale: CliLocale = 'en',
): DoctorCheck {
  const m = getDoctorMessages(locale);
  const resolved = [...(HELPER_COMMANDS[platform] ?? []), CODEX_BIN].map(
    (name) => `${name}=${resolveTrustedCommand(name, env, platform) ?? m.helperNotFound}`,
  );
  const { rejected } = partitionPathEntries(env, platform);
  if (rejected.length === 0) {
    return {
      id: 'helper-binaries',
      severity: 'ok',
      summary: m.helperOkSummary,
      detail: resolved.join(', '),
    };
  }
  const shown = rejected.map((entry) => JSON.stringify(entry)).join(', ');
  return {
    id: 'helper-binaries',
    severity: 'warn',
    summary: m.helperWarnSummary(rejected.length),
    detail: m.helperWarnDetail(shown, resolved.join(', ')),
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

function buildCodexStoreCheck(storeHealth: CodexActiveStoreHealth, m: DoctorMessages): DoctorCheck {
  if (!storeHealth.ok) {
    return {
      id: 'codex-store',
      severity: 'fail',
      summary: m.storeUnavailableSummary(storeHealth.mode),
      detail: sanitizeDiagnosticText(
        m.storeUnavailableDetail(storeHealth.detail),
        m.storeUnavailableFallback,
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
      summary: m.storeSplitBrainSummary(storeHealth.mode),
      detail: m.storeSplitBrainDetail(storeHealth.mode, storeHealth.keyringAccount, authPath),
    };
  }
  return {
    id: 'codex-store',
    severity: 'ok',
    summary: m.storeReadySummary(storeHealth.mode),
    detail: sanitizeDiagnosticText(m.storeReadyDetail(storeHealth), m.storeReadyFallback, STORE_DIAGNOSTIC_MAX_CHARS),
  };
}

function buildSwitchHomeCheck(switchHome: string, m: DoctorMessages): DoctorCheck {
  const homeStat = lstatIfPresentSync(switchHome);
  if (homeStat?.isSymbolicLink()) {
    return {
      id: 'switch-home',
      severity: 'fail',
      summary: m.switchHomeSymlink,
      detail: switchHome,
    };
  }
  if (homeStat !== null && !homeStat.isDirectory()) {
    return {
      id: 'switch-home',
      severity: 'fail',
      summary: m.switchHomeNotDir,
      detail: switchHome,
    };
  }
  try {
    assertNoSymlinkAncestorsSync(switchHome);
  } catch (err: unknown) {
    return {
      id: 'switch-home',
      severity: 'fail',
      summary: m.switchHomeAncestorFail,
      detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), switchHome),
    };
  }
  return {
    id: 'switch-home',
    severity: 'ok',
    summary: homeStat === null ? m.switchHomeCreateOnSave : m.switchHomeOk,
    detail: switchHome,
  };
}

export async function runDoctor(deps: DoctorDeps): Promise<DoctorReport> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const locale = deps.locale ?? 'en';
  const m = getDoctorMessages(locale);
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
    checks.push({ id: 'runtime-node', severity: 'ok', summary: m.nodeSatisfies(nodeVersion, NODE_RANGE_LABEL) });
  } else {
    checks.push({
      id: 'runtime-node',
      severity: 'fail',
      summary: m.nodeUnsupported(nodeVersion, NODE_RANGE_LABEL),
    });
  }

  const keyringHealth = await deps.keyring.checkHealth();
  checks.push({
    id: 'keyring-health',
    severity: keyringHealth.ok ? 'ok' : 'fail',
    summary: m.keyringSummary(keyringHealth.backend, keyringHealth.ok),
    detail: sanitizeDiagnosticText(
      m.keyringDetail(keyringHealth.detail, keyringHealth.ok),
      m.keyringDetailFallback(keyringHealth.ok),
    ),
  });

  const storeHealth = await activeStore.checkHealth();
  checks.push(buildCodexStoreCheck(storeHealth, m));
  checks.push(buildSwitchHomeCheck(switchHome, m));
  checks.push(buildHelperBinaryCheck(env, platform, locale));

  let accounts: readonly AccountRecord[] = [];
  try {
    const index = readAccountIndexSync(switchHome);
    accounts = index.accounts;
    checks.push({
      id: 'account-index',
      severity: 'ok',
      summary: m.indexOkSummary(accounts.length),
      detail: resolveIndexPath(switchHome),
    });
  } catch (err: unknown) {
    checks.push({
      id: 'account-index',
      severity: 'fail',
      summary: m.indexFailSummary,
      detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), m.indexFailFallback),
    });
  }

  if (storeHealth.ok) {
    try {
      const activeRead = await activeStore.read();
      if (activeRead.raw === null || activeRead.raw.trim().length === 0) {
        checks.push({
          id: 'active-session',
          severity: 'warn',
          summary: m.activeEmptySummary(activeStore.mode),
          detail: m.activeEmptyDetail,
        });
      } else {
        const decoded = decodeCodexCredentialOffline(activeRead.raw);
        const matched = findAccountByCredential(accounts, decoded);
        const label = formatCredentialIdentity(decoded);
        if (matched === null) {
          checks.push({
            id: 'active-session',
            severity: 'warn',
            summary: m.activeUnsavedSummary(label, activeRead.location),
            detail: m.activeUnsavedDetail,
          });
        } else {
          const drifted = matched.payloadFingerprint !== decoded.payloadFingerprint;
          checks.push({
            id: 'active-session',
            severity: 'ok',
            summary: m.activeMatchedSummary(matched.alias, label, activeRead.location),
            ...(drifted ? { detail: m.activeDriftedDetail } : {}),
          });
        }
      }
    } catch (err: unknown) {
      checks.push({
        id: 'active-session',
        severity: 'fail',
        summary: m.activeFailSummary,
        detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), m.activeFailFallback),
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
        issues.push(m.vaultIssueUnreadable(acc.alias));
        continue;
      }
      if (rawVault === null) {
        issues.push(m.vaultIssueMissing(acc.alias));
        continue;
      }
      const decoded = decodeCodexCredentialOffline(decodeMacosHexJsonIfNeeded(rawVault));
      try {
        assertVaultIdentityMatches(acc, decoded);
      } catch {
        issues.push(m.vaultIssueIdentity(acc.alias));
        continue;
      }
      if (!matchesVaultFingerprints(acc, decoded)) {
        issues.push(m.vaultIssueFingerprint(acc.alias));
      }
    }

    if (issues.length > 0) {
      checks.push({
        id: 'vault-integrity',
        severity: 'fail',
        summary: m.vaultFailSummary(issues.length, accounts.length),
        detail: m.vaultFailDetail(issues),
      });
    } else {
      checks.push({
        id: 'vault-integrity',
        severity: 'ok',
        summary: m.vaultOkSummary(accounts.length),
      });
    }
  }

  try {
    const running = await detectProcesses();
    if (running.length > 0) {
      const detailList = running.map((p) => formatProcessIdentifier(p)).join(', ');
      const hasDaemon = running.some((p) => p.kind === 'codex-daemon');
      checks.push({
        id: 'running-processes',
        severity: 'warn',
        summary: m.processesWarnSummary(running.length),
        detail: hasDaemon ? m.processesWarnDetailWithDaemon(detailList) : detailList,
      });
    } else {
      checks.push({
        id: 'running-processes',
        severity: 'ok',
        summary: m.processesOkSummary,
      });
    }
  } catch (err: unknown) {
    checks.push({
      id: 'running-processes',
      severity: 'warn',
      summary: m.processesProbeFailSummary,
      detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), m.processesProbeFailFallback),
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
