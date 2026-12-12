import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import { stripTerminalControlChars } from '../core/guards.ts';
import type { AccountRecord, CliLocale, ListAccountsResult, RunningProcessInfo } from '../types.ts';
import { getTuiMessages, type TuiMessages } from './i18n.ts';
import { tuiLogoRows, type TerminalLogoMode } from './logo.ts';
import { formatProcessSummary, renderDrawer, renderFooter } from './tui-drawer.ts';
import {
  GLYPH,
  accent,
  clipAnsiLine,
  formatRelativeTime,
  formatSessionIdentity,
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
  readonly discardUnsaved: boolean;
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

function renderActiveStrip(ctx: TuiRenderContext): string[] {
  const { state, cols, color, t } = ctx;
  const lines: string[] = [];
  const { status } = state.list;
  const r = rail(color);

  if (state.mode.kind === 'guided-add' && !status.signedIn) {
    lines.push(`${r}  ${muted(t.labelActive, color)}${accent(t.waitingForLogin, color)}`);
  } else if (status.signedIn && status.credential !== null) {
    const identity = formatSessionIdentity(status.credential, t.unknownAccount);
    const idWrapped = status.credential.email !== null ? `<${identity}>` : identity;
    if (status.matchedAccount !== null) {
      const alias = stripTerminalControlChars(status.matchedAccount.alias);
      const idText = cols >= 64 ? `${success(alias, color)} ${muted(idWrapped, color)}` : success(alias, color);
      const syncTag = status.tokenDrifted ? warning(t.tagRefreshedAutoSync, color) : muted(t.tagVaulted, color);
      lines.push(
        `${r}  ${muted(t.labelActive, color)}${success(GLYPH.active, color)} ${idText}${cols >= 56 ? syncTag : ''}`,
      );
    } else {
      const shortIdentity = truncateEnd(identity, Math.max(16, cols - 34));
      const shortDisplay = status.credential.email !== null ? `<${shortIdentity}>` : shortIdentity;
      lines.push(
        `${r}  ${muted(t.labelActive, color)}${warning(GLYPH.warn, color)} ${warning(t.tagUnsaved, color)} ${shortDisplay}`,
      );
    }
  } else {
    lines.push(`${r}  ${muted(t.labelActive, color)}${muted(`${GLYPH.inactive} ${t.notSignedIn}`, color)}`);
  }

  if (state.runningProcesses.length > 0 && state.mode.kind === 'idle') {
    const procLabel = formatProcessSummary(state.runningProcesses, t);
    lines.push(
      `${r}  ${muted(t.labelNotice, color)}${warning(GLYPH.warn, color)} ${warning(t.processRunning(procLabel), color)}`,
    );
  }

  lines.push(
    `${r}  ${muted(t.labelStore, color)}${muted(t.storeStrip(status.storeMode, status.activeLocation), color)}`,
  );

  return lines;
}

function renderAccountRows(ctx: TuiRenderContext, focus: number): string[] {
  const { state, cols, color, locale, t } = ctx;
  const { accounts, status } = state.list;
  const r = rail(color);
  const lines: string[] = [];

  if (accounts.length === 0) {
    if (state.mode.kind !== 'idle') return [];
    const hint = (text: string) => wrapText(stripTerminalControlChars(text), cols - 3);
    if (status.signedIn && status.credential !== null) {
      const identity = formatSessionIdentity(status.credential, t.activeSessionFallback);
      const display = status.credential.email !== null ? `<${identity}>` : identity;
      const aliasHint = state.suggestedSaveAlias ?? 'default';
      lines.push(...hint(t.emptySignedInReady(display)).map((line) => `${r}  ${line}`));
      lines.push(...hint(t.emptySignedInSaveHint(aliasHint)).map((line) => `${r}  ${accent(line, color)}`));
    } else {
      lines.push(...hint(t.emptyNoAccounts).map((line) => `${r}  ${muted(line, color)}`));
      lines.push(...hint(t.emptySignIn).map((line) => `${r}  ${line}`));
    }
    return lines;
  }

  const activeId = status.matchedAccount?.id ?? null;
  const nowMs = state.nowMs ?? Date.now();
  const showTime = cols >= 68;
  const showIdentity = cols >= 44;
  const aliasMax = Math.min(20, Math.max(8, ...accounts.map((a) => visibleLength(a.alias))));
  const reservedTail = showTime ? 12 : 0;
  const identityMax = Math.max(12, Math.min(38, cols - aliasMax - reservedTail - 14));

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
    const numTag = accounts.length <= 9 && cols >= 60 ? muted(`${i + 1}`, color) : '';
    const numPrefix = numTag.length > 0 ? `${numTag} ` : '';

    const aliasRaw = padEndVisible(truncateEnd(stripTerminalControlChars(acc.alias), aliasMax), aliasMax);
    const aliasText = isActive ? success(aliasRaw, color) : focused ? strong(aliasRaw, color) : aliasRaw;

    const idPadded = padEndVisible(truncateEnd(formatSessionIdentity(acc, '-'), identityMax), identityMax);
    const idPart = showIdentity ? `  ${focused ? idPadded : muted(idPadded, color)}` : '';

    let tailPart = '';
    if (justSettled) {
      tailPart = `  ${success(`${GLYPH.ok} ${t.settledActive}`, color)}`;
    } else if (showTime) {
      const rel = formatRelativeTime(acc.lastSwitchedAt, nowMs, locale);
      tailPart = `  ${muted(rel, color)}`;
    }

    lines.push(`${leftBar} ${pointer} ${numPrefix}${dot} ${aliasText}${idPart}${tailPart}`);
  }

  return lines;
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
  const storeMode = state.list.status.storeMode;

  const badge = cols >= 74 ? t.headerBadgeWide(storeMode) : t.headerBadgeNarrow(storeMode);
  const title = `${accent(`${GLYPH.brand} ${APP_NAME}`, color)} ${muted(`v${APP_VERSION}`, color)}`;

  const ctx: TuiRenderContext = { state, cols, color, locale, t };
  const drawer = renderDrawer(ctx);
  const footer = renderFooter(ctx);
  const { rows } = viewport;
  const { mode, list } = state;
  const modal = mode.kind !== 'idle';
  const required = footer.length + (modal ? drawer.length : 2);
  if (viewport.columns < 36 || rows < 6 || required > rows) {
    return { lines: [clipAnsiLine(t.resize, viewport.columns)], interactive: false, showKittyLogo: false };
  }

  const focus = 'target' in mode ? list.accounts.findIndex((a) => a.id === mode.target.id) : state.cursor;
  const accounts = renderAccountRows(ctx, focus);
  const active = renderActiveStrip(ctx);
  const space = rows - footer.length;
  const feedback = modal ? drawer : drawer.slice(0, Math.max(0, space - 2));
  let remaining = space - feedback.length;
  const keep = Math.min(remaining, accounts.length, 1);
  const strip = active.slice(0, Math.min(active.length, remaining - keep));
  remaining -= strip.length;
  const logo = tuiLogoRows(color ? (viewport.logoMode ?? 'none') : 'none', cols, rows);
  const showLogo = logo.length > 0 && remaining >= logo.length + accounts.length + 1;
  let header: string[] = [];
  if (showLogo) {
    const labels = [title, muted(badge.replace(/^· /, ''), color), muted(t.vaultSummary(list.accounts.length), color)];
    const offset = Math.floor((logo.length - labels.length) / 2);
    header = logo.map((row, i) => `${i === 0 ? topCorner : r}  ${row}  ${labels[i - offset] ?? ''}`);
  } else if (remaining > keep) {
    header = [`${topCorner}  ${title}${cols >= 52 ? `  ${muted(badge, color)}` : ''}`];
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
