import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import { stripTerminalControlChars } from '../core/guards.ts';
import { analyzeRunningProcesses } from '../process/policy.ts';
import type {
  AccountQuotaSnapshot,
  AccountRecord,
  CliLocale,
  ListAccountsResult,
  RunningProcessInfo,
} from '../types.ts';
import { formatProcessSummary, getTuiMessages, type TuiMessages } from './i18n.ts';
import { tuiLogoRows, type TerminalLogoMode } from './logo.ts';
import { formatQuotaBadge, formatQuotaDetailLine } from './quota-format.ts';
import { renderDrawer, renderFooter } from './tui-drawer.ts';
import {
  GLYPH,
  SPINNER_FRAMES,
  type IdentityDetailInput,
  accent,
  clipAnsiLine,
  formatRelativeTime,
  formatSessionIdentity,
  maskEmail,
  muted,
  padEndVisible,
  strong,
  success,
  truncateEnd,
  visibleLength,
  warning,
  wrapText,
} from './ui-tokens.ts';

export type TuiToastTone = 'ok' | 'info' | 'warn' | 'err';

export interface TuiToast {
  readonly tone: TuiToastTone;
  readonly text: string;
  readonly settled: boolean;
}

export interface UnsavedDecision {
  readonly autoSaveUnsaved: boolean;
  readonly expectedActiveFingerprint: string | null;
}

export type TuiMode =
  | { readonly kind: 'idle' }
  | ({
      readonly kind: 'input';
      readonly title: string;
      readonly prompt: string;
      readonly placeholder: string;
      readonly value: string;
      readonly error?: string;
    } & (
      | { readonly purpose: 'save' | 'add-alias'; readonly expectedPayloadFingerprint: string }
      | { readonly purpose: 'rename'; readonly targetId: string }
    ))
  | {
      readonly kind: 'confirm-remove';
      readonly target: AccountRecord;
    }
  | {
      readonly kind: 'confirm-switch-unsaved';
      readonly target: AccountRecord;
      readonly expectedActiveFingerprint: string;
      readonly activeLabel: string | null;
      readonly suggestedAlias: string;
    }
  | (UnsavedDecision & {
      readonly kind: 'confirm-switch-running';
      readonly target: AccountRecord;
      readonly processes: readonly RunningProcessInfo[];
      readonly probeFailed?: boolean;
    })
  | {
      readonly kind: 'confirm-add-running';
      readonly expectedActiveFingerprint: string | null;
      readonly processes: readonly RunningProcessInfo[];
      readonly probeFailed?: boolean;
    }
  | {
      readonly kind: 'guided-add';
      readonly previousLabel: string | null;
      readonly autoSavedAlias: string | null;
      readonly statusHint: string | null;
    }
  | {
      readonly kind: 'working';
      readonly label: string;
    };

export interface TuiViewState {
  readonly list: ListAccountsResult;
  readonly runningProcesses: readonly RunningProcessInfo[];
  readonly cursor: number;
  readonly mode: TuiMode;
  readonly toast: TuiToast | null;
  readonly spinnerFrame: number;
  readonly reducedMotion: boolean;
  readonly settledAccountId: string | null;
  readonly undoAlias: string | null;
  readonly suggestedSaveAlias: string | null;
  readonly nowMs?: number;
  readonly details?: boolean;
  readonly quotaRefreshing?: boolean;
  readonly canRefreshQuota?: boolean;
  readonly liveQuota?: AccountQuotaSnapshot | null;
}

export interface TuiViewport {
  readonly columns: number;
  readonly rows: number;
  readonly color: boolean;
  readonly locale?: CliLocale;
  readonly messages?: TuiMessages;
  readonly logoMode?: TerminalLogoMode;
}

function rail(color: boolean, focused: boolean = false): string {
  return focused ? accent(GLYPH.railFocus, color) : muted(GLYPH.rail, color);
}

export interface TuiRenderContext {
  readonly state: TuiViewState;
  readonly cols: number;
  readonly color: boolean;
  readonly locale: CliLocale;
  readonly t: TuiMessages;
}

function maskedIdentity(source: IdentityDetailInput, fallback: string): string {
  return formatSessionIdentity(
    source.email === null ? source : { ...source, email: maskEmail(source.email) },
    fallback,
  );
}

function renderQuotaLine({ state, color, t, locale }: TuiRenderContext): string | null {
  const label = muted(t.labelQuota, color);
  if (state.quotaRefreshing === true) {
    const frame = state.reducedMotion
      ? GLYPH.dot
      : (SPINNER_FRAMES[state.spinnerFrame % SPINNER_FRAMES.length] ?? GLYPH.dot);
    return `${label}${accent(frame, color)} ${muted(t.quotaRefreshing, color)}`;
  }
  const snapshot = state.list.status.matchedAccount?.lastQuota ?? state.liveQuota ?? null;
  const detail = formatQuotaDetailLine(snapshot, color, state.nowMs ?? Date.now(), locale);
  return detail.length > 0 ? `${label}${detail}` : null;
}

function renderActiveStrip(ctx: TuiRenderContext, available: number): string[] {
  const { state, cols, color, t } = ctx;
  const { status } = state.list;
  const r = rail(color);
  const label = `${r}  ${muted(t.labelActive, color)}`;
  let active: string;
  if (state.mode.kind === 'guided-add' && !status.signedIn) {
    active = accent(t.waitingForLogin, color);
  } else if (!status.signedIn || status.credential === null) {
    active = muted(`${GLYPH.inactive} ${t.notSignedIn}`, color);
  } else if (status.matchedAccount === null) {
    const identity = maskedIdentity(status.credential, t.unknownAccount);
    active = `${warning(GLYPH.warn + ' ' + t.tagUnsaved, color)} ${identity}`;
  } else {
    const alias = stripTerminalControlChars(status.matchedAccount.alias);
    const drift = status.tokenDrifted ? warning(t.tagRefreshedAutoSync, color) : '';
    active = `${success(GLYPH.active + ' ' + alias, color)}${drift}`;
  }

  const lines = [`${label}${active}`];
  if (state.mode.kind !== 'idle' || state.details) return lines;
  const quota = renderQuotaLine(ctx);
  if (quota !== null && lines.length < available) lines.push(`${r}  ${quota}`);
  const guard = analyzeRunningProcesses(state.runningProcesses);
  if (
    (guard.kind === 'blocked-sessions' || guard.kind === 'restartable-only') &&
    state.list.accounts.length > 0 &&
    state.toast?.tone !== 'warn'
  ) {
    const foreground = state.runningProcesses.filter((p) => p.kind !== 'codex-daemon');
    const procLabel = formatProcessSummary(foreground, t);
    const body =
      guard.kind === 'restartable-only' ? t.processRestartableNotice(procLabel) : t.processExitBeforeSwitch(procLabel);
    const notice = wrapText(`${GLYPH.warn} ${body}`, cols - 3);
    if (lines.length + notice.length <= available) {
      lines.push(...notice.map((line) => `${r}  ${warning(line, color)}`));
    }
  }
  return lines;
}

interface AccountTable {
  readonly heading?: string;
  readonly lines: string[];
}

function renderAccountRows(ctx: TuiRenderContext, focus: number, available: number): AccountTable {
  const { state, cols, color, locale, t } = ctx;
  const { accounts, status } = state.list;
  const r = rail(color);
  const lines: string[] = [];
  if (accounts.length === 0) {
    if (state.mode.kind !== 'idle' || state.details) return { lines };
    const hint = status.signedIn ? t.emptySignedInSaveHint(state.suggestedSaveAlias ?? 'default') : t.emptySignIn;
    return { lines: wrapText(stripTerminalControlChars(hint), cols - 3).map((line) => `${r}  ${line}`) };
  }

  const activeId = status.matchedAccount?.id ?? null;
  const nowMs = state.nowMs ?? Date.now();
  const showTime = cols >= 68 && available > accounts.length && accounts.some((a) => a.lastSwitchedAt !== null);
  const showNumber = cols >= 60;
  const showIdentity = cols >= 44;
  const aliasMax = Math.min(20, Math.max(8, ...accounts.map((a) => visibleLength(a.alias))));
  const compactQuota = cols < 96;
  const badges = cols >= 60 ? accounts.map((a) => formatQuotaBadge(a.lastQuota, color, nowMs, compactQuota)) : [];
  const quotaWidth = Math.max(0, ...badges.map((b) => visibleLength(b)));
  const reservedTail = (showTime ? visibleLength(t.labelLastSwitch) + 2 : 0) + (quotaWidth > 0 ? quotaWidth + 2 : 0);
  const identityMax = Math.min(38, cols - aliasMax - reservedTail - (showNumber ? 10 : 8));
  const heading = showTime
    ? muted(
        `${r}       ${padEndVisible(t.labelAccount, aliasMax)}  ${padEndVisible(t.labelLogin, identityMax)}  ${quotaWidth > 0 ? `${padEndVisible(t.labelQuota.trim(), quotaWidth)}  ` : ''}${t.labelLastSwitch}`,
        color,
      )
    : undefined;

  for (let i = 0; i < accounts.length; i += 1) {
    const acc = accounts[i];
    if (acc === undefined) continue;
    const focused =
      i === focus &&
      (state.mode.kind === 'idle' ||
        'target' in state.mode ||
        (state.mode.kind === 'input' && state.mode.purpose === 'rename'));
    const isActive = acc.id === activeId;
    const justSettled = state.settledAccountId === acc.id;

    const leftBar = rail(color, focused);
    const pointer = focused ? accent(GLYPH.pointer, color) : ' ';
    const dot = isActive ? success(GLYPH.active, color) : muted(GLYPH.inactive, color);
    const numPrefix = showNumber ? muted(i < 9 ? `${i + 1} ` : '  ', color) : '';

    const aliasRaw = padEndVisible(truncateEnd(stripTerminalControlChars(acc.alias), aliasMax), aliasMax);
    const aliasText = isActive ? success(aliasRaw, color) : focused ? strong(aliasRaw, color) : aliasRaw;

    const idPadded = padEndVisible(
      truncateEnd(maskedIdentity(isActive && status.credential !== null ? status.credential : acc, '-'), identityMax),
      identityMax,
    );
    const idPart = showIdentity ? `  ${focused ? idPadded : muted(idPadded, color)}` : '';
    const quotaPart = quotaWidth > 0 ? `  ${padEndVisible(badges[i] ?? '', quotaWidth)}` : '';

    let tailPart = '';
    if (justSettled) {
      tailPart = `  ${success(`${GLYPH.ok} ${t.settledActive}`, color)}`;
    } else if (showTime) {
      const rel = formatRelativeTime(acc.lastSwitchedAt, nowMs, locale);
      tailPart = `  ${muted(rel, color)}`;
    }

    lines.push(`${leftBar} ${pointer} ${numPrefix}${dot} ${aliasText}${idPart}${quotaPart}${tailPart}`);
  }

  return { lines, heading };
}

export interface TuiFrame {
  readonly lines: string[];
  readonly interactive: boolean;
  readonly showKittyLogo: boolean;
}

export function layoutTuiFrame(state: TuiViewState, viewport: TuiViewport): TuiFrame {
  const cols = Math.max(36, viewport.columns);
  const { color } = viewport;
  const locale = viewport.locale ?? 'en';
  const t = viewport.messages ?? getTuiMessages(locale);
  const topCorner = muted(GLYPH.railTop, color);
  const r = rail(color);
  const summary = muted(t.vaultSummary(state.list.accounts.length), color);
  const title = `${accent(`${GLYPH.brand} ${APP_NAME}`, color)} ${muted(`v${APP_VERSION}`, color)}`;

  const ctx: TuiRenderContext = { state, cols, color, locale, t };
  const drawer = renderDrawer(ctx);
  const footer = renderFooter(ctx);
  const { rows } = viewport;
  const { mode, list } = state;
  const modal = mode.kind !== 'idle' || state.details;
  const required = footer.length + (modal ? drawer.length : 2);
  if (viewport.columns < 36 || rows < 6 || required > rows) {
    return { lines: [clipAnsiLine(t.resize, viewport.columns)], interactive: false, showKittyLogo: false };
  }

  const focus = 'target' in mode ? list.accounts.findIndex((a) => a.id === mode.target.id) : state.cursor;
  const space = rows - footer.length;
  const feedback = modal ? drawer : drawer.slice(0, Math.max(0, space - 2));
  let remaining = space - feedback.length;
  const active = renderActiveStrip(ctx, remaining - Math.min(1, list.accounts.length));
  const { lines: accounts, heading } = renderAccountRows(ctx, focus, remaining - active.length);
  const keep = Math.min(remaining, accounts.length, 1);
  const strip = active.slice(0, Math.min(active.length, remaining - keep));
  remaining -= strip.length;
  const columns = heading === undefined ? [] : [heading];
  remaining -= columns.length;
  const logo = tuiLogoRows(color ? (viewport.logoMode ?? 'none') : 'none', cols, rows);
  const showLogo = logo.length > 0 && remaining >= logo.length + accounts.length + 1;
  let header: string[] = [];
  if (showLogo) {
    const labels = [title, summary];
    const offset = Math.floor((logo.length - labels.length) / 2);
    header = logo.map((row, i) => `${i === 0 ? topCorner : r}  ${row}  ${labels[i - offset] ?? ''}`);
  } else if (remaining > Math.min(2, accounts.length)) {
    header = [
      `${topCorner}  ${title}${visibleLength(title) + 6 + visibleLength(summary) <= cols ? `  ${summary}` : ''}`,
    ];
  }
  remaining -= header.length;
  const gaps = Math.min(Math.max(0, remaining - accounts.length), feedback.length > 0 ? 4 : 3);
  const count = remaining - gaps;
  const start = Math.max(0, Math.min(focus - Math.floor(count / 2), accounts.length - count));
  const lines = [
    ...header,
    ...(gaps >= 3 ? [r] : []),
    ...strip,
    ...(gaps >= 2 ? [r] : []),
    ...columns,
    ...accounts.slice(start, start + count),
    ...(gaps >= 1 && feedback.length > 0 ? [r] : []),
    ...feedback,
    ...(gaps >= 4 || (gaps >= 1 && feedback.length === 0) ? [r] : []),
    ...footer,
  ];
  return {
    lines: lines.map((line) => clipAnsiLine(line, cols)),
    interactive: true,
    showKittyLogo: showLogo && viewport.logoMode === 'kitty',
  };
}

export function renderTuiFrame(state: TuiViewState, viewport: TuiViewport): string[] {
  return layoutTuiFrame(state, viewport).lines;
}
