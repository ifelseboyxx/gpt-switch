import { APP_NAME } from '../core/constants.ts';
import { stripTerminalControlChars } from '../core/guards.ts';
import type {
  AccountRecord,
  CliLocale,
  CurrentStatus,
  DoctorReport,
  LogoutResult,
  RemoveAccountResult,
  RenameAccountResult,
  SaveAccountResult,
  SwitchAccountResult,
} from '../types.ts';
import { getCliMessages } from './i18n-cli.ts';
import {
  formatActiveLocationLabel,
  formatAppRestartReason,
  formatDaemonRestartReason,
  formatPendingRestart,
  type ProcessOutcomeLike,
} from './i18n.ts';
import { doctorHeader, type TerminalLogoMode } from './logo.ts';
import { formatQuotaBadge, formatQuotaDetailLine } from './quota-format.ts';
import {
  GLYPH,
  accent,
  danger,
  formatIdentity,
  formatRelativeTime,
  formatSessionIdentity,
  muted,
  padEndVisible,
  strong,
  success,
  visibleLength,
  warning,
} from './ui-tokens.ts';

export interface FormatStyle {
  readonly color: boolean;
  readonly locale?: CliLocale;
}

export function formatShortTimestamp(iso: string | null): string {
  if (iso === null) return '-';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return stripTerminalControlChars(iso);
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 16) + 'Z';
}

export function formatHelpText(locale: CliLocale = 'en'): string {
  return getCliMessages(locale).helpText;
}

export function formatCurrentStatus(status: CurrentStatus, style: FormatStyle): string {
  const locale = style.locale ?? 'en';
  const c = getCliMessages(locale);
  if (!status.signedIn || status.credential === null) {
    return `${warning(GLYPH.inactive, style.color)} ${c.noActiveSession(status.storeMode)}\n`;
  }
  const identity = formatSessionIdentity(status.credential, c.unknownAccount);
  const fp = status.credential.tokenFingerprint.slice(0, 8);
  const auth = stripTerminalControlChars(status.credential.authMode ?? status.credential.kind);
  const loc = formatActiveLocationLabel(status.activeLocation, locale);
  const meta = muted(`store:${status.storeMode} (${loc}) ${GLYPH.dot} auth:${auth} ${GLYPH.dot} fp:${fp}`, style.color);
  const lines: string[] = [];

  if (status.matchedAccount !== null) {
    const alias = stripTerminalControlChars(status.matchedAccount.alias);
    const drift = status.tokenDrifted ? warning(c.tagRefreshedOnSwitch, style.color) : muted(c.tagVaulted, style.color);
    const idDisplay = status.credential.email !== null ? `<${identity}>` : identity;
    lines.push(`${success(GLYPH.active, style.color)} ${strong(alias, style.color)} ${idDisplay}  ${meta}${drift}`);
    const quota = formatQuotaDetailLine(status.matchedAccount.lastQuota, style.color, Date.now(), locale);
    if (quota.length > 0) lines.push(`  ${muted(c.labelQuota, style.color)}  ${quota}`);
  } else {
    const idDisplay = status.credential.email !== null ? `<${identity}>` : identity;
    lines.push(`${warning(GLYPH.warn, style.color)} ${warning(c.tagUnsaved, style.color)} ${idDisplay}  ${meta}`);
    lines.push(muted(c.saveHint, style.color));
  }
  return `${lines.join('\n')}\n`;
}

export function formatAccountList(
  accounts: readonly AccountRecord[],
  status: CurrentStatus,
  style: FormatStyle,
  nowMs: number = Date.now(),
): string {
  const locale = style.locale ?? 'en';
  const c = getCliMessages(locale);
  const lines: string[] = [];
  if (accounts.length === 0) {
    lines.push(c.emptyNoAccounts);
    lines.push(muted(c.storeLine(status.storeMode, status.activeLocation), style.color));
    if (status.signedIn && status.credential !== null) {
      lines.push(c.emptyActiveHint(formatSessionIdentity(status.credential, c.unknownAccount)));
    } else {
      lines.push(c.emptySignInHint);
    }
    return `${lines.join('\n')}\n`;
  }

  const activeId = status.matchedAccount?.id ?? null;
  const safeAccounts = accounts.map((a) => ({
    raw: a,
    alias: stripTerminalControlChars(a.alias),
    identity: formatSessionIdentity(a.id === activeId && status.credential !== null ? status.credential : a, '-'),
  }));
  const aliasWidth = Math.max(visibleLength(c.colAlias), 5, ...safeAccounts.map((a) => visibleLength(a.alias)));
  const idWidth = Math.max(visibleLength(c.colIdentity), 8, ...safeAccounts.map((a) => visibleLength(a.identity)));
  const badges = accounts.map((a) => formatQuotaBadge(a.lastQuota, style.color, nowMs, false));
  const quotaWidth = Math.max(0, ...badges.map((b) => visibleLength(b)));
  const quotaHeading = quotaWidth > 0 ? `${padEndVisible(c.labelQuota, quotaWidth)}  ` : '';

  lines.push(
    muted(
      `  ${padEndVisible(c.colAlias, aliasWidth)}  ${padEndVisible(c.colIdentity, idWidth)}  ${quotaHeading}${c.colLastSwitched}`,
      style.color,
    ),
  );
  for (const [i, item] of safeAccounts.entries()) {
    const acc = item.raw;
    const quotaText = quotaWidth > 0 ? `${padEndVisible(badges[i] ?? '', quotaWidth)}  ` : '';
    const isActive = acc.id === activeId;
    const marker = isActive ? success(GLYPH.active, style.color) : muted(GLYPH.inactive, style.color);
    const aliasPadded = padEndVisible(item.alias, aliasWidth);
    const aliasText = isActive ? success(aliasPadded, style.color) : aliasPadded;
    const idText = padEndVisible(item.identity, idWidth);
    const switchedText = muted(formatRelativeTime(acc.lastSwitchedAt, nowMs, locale), style.color);
    lines.push(`${marker} ${aliasText}  ${idText}  ${quotaText}${switchedText}`);
  }

  lines.push('');
  lines.push(muted(c.storeLine(status.storeMode, status.activeLocation), style.color));

  const first = safeAccounts[0];
  if (!status.signedIn && first !== undefined) {
    lines.push(c.listSignInHint(first.alias));
  } else if (status.unsaved && status.credential !== null) {
    lines.push(
      `${warning(GLYPH.warn, style.color)} ${c.listUnsavedWarn(formatSessionIdentity(status.credential, c.unknownAccount))}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export function formatSaveResult(result: SaveAccountResult, style: FormatStyle): string {
  const c = getCliMessages(style.locale ?? 'en');
  const tag = success(GLYPH.ok, style.color);
  const identity = strong(formatIdentity(result.account), style.color);
  const lines = [`${tag} ${c.saveResult(result.created, identity)}`];
  appendProcessOutcomeLines(lines, result, style);
  return `${lines.join('\n')}\n`;
}

function appendProcessOutcomeLines(lines: string[], result: ProcessOutcomeLike, style: FormatStyle): void {
  const locale = style.locale ?? 'en';
  const c = getCliMessages(locale);
  const running = result.runningProcesses ?? [];
  if (result.appRestarted === true) {
    lines.push(muted(c.switchRestartedApp, style.color));
  } else if (result.appRestartReason !== undefined) {
    lines.push(
      `  ${warning(GLYPH.warn, style.color)} ${formatAppRestartReason(result.appRestartReason, running, locale)}`,
    );
  }
  if (result.daemonRestarted === true) {
    lines.push(muted(c.switchRestartedDaemon, style.color));
  } else if (result.daemonRestartReason !== undefined) {
    lines.push(
      `  ${warning(GLYPH.warn, style.color)} ${formatDaemonRestartReason(result.daemonRestartReason, locale)}`,
    );
  }
  const pending = formatPendingRestart(result, locale);
  if (pending !== null) lines.push(`  ${warning(GLYPH.warn, style.color)} ${pending}`);
}

export function formatSwitchResult(result: SwitchAccountResult, style: FormatStyle): string {
  const locale = style.locale ?? 'en';
  const c = getCliMessages(locale);
  const tag = success(GLYPH.ok, style.color);
  const lines: string[] = [];
  const targetLabel = strong(formatIdentity(result.target), style.color);

  if (!result.changed) {
    lines.push(`${tag} ${c.switchAlreadyUsing(targetLabel, result.autoSavedPrevious)}`);
    appendProcessOutcomeLines(lines, result, style);
    return `${lines.join('\n')}\n`;
  }

  const fromLabel = result.previousAccount?.alias ?? c.noneAccount;
  lines.push(`${tag} ${c.switchDone(fromLabel, targetLabel, result.writtenLocation)}`);
  if (result.autoSavedUnsavedAccount !== undefined && result.autoSavedUnsavedAccount !== null) {
    lines.push(muted(c.switchAutoSavedUnsaved(result.autoSavedUnsavedAccount.alias), style.color));
  } else if (result.autoSavedPrevious && result.previousAccount !== null) {
    lines.push(muted(c.switchAutoSyncedPrev(result.previousAccount.alias), style.color));
  }
  appendProcessOutcomeLines(lines, result, style);
  return `${lines.join('\n')}\n`;
}

export function formatRenameResult(result: RenameAccountResult, style: FormatStyle): string {
  const c = getCliMessages(style.locale ?? 'en');
  return `${success(GLYPH.ok, style.color)} ${c.renameResult(result.previousAlias, result.account.alias)}\n`;
}

export function formatRemoveResult(result: RemoveAccountResult, style: FormatStyle): string {
  const c = getCliMessages(style.locale ?? 'en');
  const label = formatIdentity(result.removed);
  if (result.loggedOut === true) {
    const lines = [`${success(GLYPH.ok, style.color)} ${c.removeResultLoggedOut(label)}`];
    appendProcessOutcomeLines(lines, result, style);
    return `${lines.join('\n')}\n`;
  }
  const lines = [`${success(GLYPH.ok, style.color)} ${c.removeResult(label)}`];
  if (result.wasActive) {
    lines.push(muted(c.removeKeptActive, style.color));
  }
  return `${lines.join('\n')}\n`;
}

export function formatLogoutResult(result: LogoutResult, style: FormatStyle): string {
  const c = getCliMessages(style.locale ?? 'en');
  if (!result.cleared) {
    return `${warning(GLYPH.inactive, style.color)} ${c.logoutNoSession}\n`;
  }
  const lines = [`${success(GLYPH.ok, style.color)} ${c.logoutCleared}`];
  if (result.autoSavedAccount !== null) {
    lines.push(muted(c.logoutAutoSynced(result.autoSavedAccount.alias), style.color));
  }
  appendProcessOutcomeLines(lines, result, style);
  return `${lines.join('\n')}\n`;
}

export function formatDoctorReport(
  report: DoctorReport,
  style: FormatStyle & { readonly logoMode?: TerminalLogoMode },
): string {
  const c = getCliMessages(style.locale ?? 'en');
  const lines = [
    ...doctorHeader(
      style.color ? (style.logoMode ?? 'none') : 'none',
      `${accent(`${GLYPH.brand} ${APP_NAME} doctor`, style.color)} ${muted(`(${report.platform}, Node ${report.nodeVersion})`, style.color)}`,
      muted(`  ${c.doctorSubtitle}`, style.color),
    ),
    muted(`  ${c.doctorCodexHome(report.codexHome)}`, style.color),
    muted(`  ${c.doctorStoreMode(report.storeMode)}`, style.color),
    muted(`  ${c.doctorSwitchHome(report.switchHome)}`, style.color),
    '',
  ];
  for (const check of report.checks) {
    const badge =
      check.severity === 'ok'
        ? success(GLYPH.ok, style.color)
        : check.severity === 'warn'
          ? warning(GLYPH.warn, style.color)
          : danger(GLYPH.fail, style.color);
    lines.push(`  ${badge} ${strong(check.id, style.color)}: ${stripTerminalControlChars(check.summary)}`);
    if (check.detail !== undefined && check.detail.length > 0) {
      lines.push(`    ${muted(stripTerminalControlChars(check.detail), style.color)}`);
    }
  }
  lines.push('');
  lines.push(
    report.ok
      ? `${success(GLYPH.ok, style.color)} ${success(c.doctorHealthy, style.color)}`
      : `${danger(GLYPH.fail, style.color)} ${danger(c.doctorIssues, style.color)}`,
  );
  return `${lines.join('\n')}\n`;
}
