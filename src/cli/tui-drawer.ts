import { APP_NAME } from '../core/constants.ts';
import { stripTerminalControlChars } from '../core/guards.ts';
import { DAEMON_RESTART_COMMAND, formatProcessSummary } from './i18n.ts';
import { hasOnlyDaemon } from './tui-actions.ts';
import { quotaHint } from './tui-quota.ts';
import type { TuiRenderContext, TuiToast } from './tui-view.ts';
import {
  GLYPH,
  SPINNER_FRAMES,
  accent,
  danger,
  formatIdentity,
  formatSessionIdentity,
  muted,
  strong,
  success,
  visibleLength,
  warning,
  wrapText,
} from './ui-tokens.ts';

function spin({ state, color }: TuiRenderContext): string {
  const glyph = state.reducedMotion
    ? GLYPH.dot
    : (SPINNER_FRAMES[state.spinnerFrame % SPINNER_FRAMES.length] ?? GLYPH.dot);
  return accent(glyph, color);
}

function renderToast(toast: TuiToast, color: boolean, width: number): string[] {
  const paint = { ok: success, warn: warning, err: danger, info: accent }[toast.tone];
  const glyph = { ok: GLYPH.ok, warn: GLYPH.warn, err: GLYPH.fail, info: GLYPH.dot }[toast.tone];
  const badge = toast.settled ? muted(GLYPH.dot, color) : paint(glyph, color);
  // Keep the command and subcommand on one line so the recovery step can be copied.
  const text = stripTerminalControlChars(toast.text)
    .replaceAll(DAEMON_RESTART_COMMAND, DAEMON_RESTART_COMMAND.replaceAll(' ', '\u00a0'))
    .replaceAll(`${APP_NAME} `, `${APP_NAME}\u00a0`);
  return wrapText(text, width - 2).map((part, i) => {
    const line = part.replaceAll('\u00a0', ' ');
    const body = toast.settled ? muted(line, color) : toast.tone === 'err' ? danger(line, color) : line;
    return `${i === 0 ? badge : ' '} ${body}`;
  });
}

function drawerContent(ctx: TuiRenderContext): string[] {
  const { state, color, cols, t } = ctx;
  const { mode, list } = state;
  const width = cols - 3;
  const wrap = (text: string) => wrapText(stripTerminalControlChars(text), width);
  if (mode.kind === 'idle' && state.details) {
    const { status, accounts } = list;
    const focused = accounts[state.cursor];
    const source = focused === undefined || focused.id === status.matchedAccount?.id ? status.credential : focused;
    const details: string[] = [];
    if (source !== null) {
      const identity = formatSessionIdentity(source, t.unknownAccount);
      details.push(...wrap(focused === undefined ? identity : `${focused.alias}  ${identity}`));
    }
    if (source?.accountId && source.email !== null) details.push(...wrap(`${t.labelWorkspace}  ${source.accountId}`));
    details.push(...wrap(`${t.labelStore}${t.storeStrip(status.storeMode, status.activeLocation)}`));
    return details;
  }
  if (mode.kind === 'idle') return state.toast === null ? [] : renderToast(state.toast, color, width);
  if (mode.kind === 'working') return [`${spin(ctx)} ${strong(mode.label, color)}`];
  if (mode.kind === 'input') {
    const value = mode.value.length > 0 ? mode.value : mode.placeholder;
    const paint = mode.value.length > 0 ? strong : muted;
    return [
      ...wrap(mode.title).map((line) => accent(line, color)),
      ...wrap(`${mode.prompt}${value}_`).map((line) => paint(line, color)),
      ...wrap(mode.error ?? '').map((line) => danger(line, color)),
    ];
  }
  if (mode.kind === 'confirm-remove') {
    const label = formatIdentity(mode.target);
    return [
      ...wrap(`${GLYPH.warn} ${t.confirmRemoveTitle(label)}`).map((line) => danger(line, color)),
      ...wrap(t.confirmRemoveHint).map((line) => muted(line, color)),
    ];
  }
  if (mode.kind === 'guided-add') {
    const note =
      mode.autoSavedAlias !== null
        ? t.guidedAddAutoSaved(mode.autoSavedAlias)
        : mode.previousLabel !== null
          ? t.guidedAddBackedUp(mode.previousLabel)
          : '';
    return [
      `${spin(ctx)} ${accent(t.guidedAddTitle, color)}`,
      ...wrap(note).map((line) => muted(line, color)),
      ...wrap(t.guidedAddInstructions),
      ...wrap(mode.statusHint ?? '').map((line) => warning(line, color)),
    ];
  }

  const lines: string[] = [];
  if (mode.kind !== 'confirm-add-running') {
    const source =
      mode.kind === 'confirm-switch-unsaved'
        ? mode.activeLabel
        : (list.status.matchedAccount?.alias ??
          (list.status.credential !== null
            ? formatSessionIdentity(list.status.credential, t.currentSessionFallback)
            : null));
    const route = `${source ?? t.noneAccount} ${GLYPH.arrow} ${mode.target.alias}`;
    lines.push(...wrap(route).map((line) => strong(line, color)));
  }
  if (mode.kind === 'confirm-switch-unsaved') {
    lines.push(...wrap(t.confirmUnsavedTitle).map((line) => warning(line, color)));
  } else {
    const proc = formatProcessSummary(mode.processes, t, mode.probeFailed);
    const title = mode.probeFailed === true ? proc : t.confirmRunningTitle(proc);
    const hint = mode.kind === 'confirm-add-running' ? t.confirmAddRunningHint : t.confirmRunningHint;
    const separator = ctx.locale === 'zh' ? '' : ' ';
    lines.push(...wrap(`${title}${separator}${hint}`).map((line) => warning(line, color)));
  }
  return lines;
}

export function renderDrawer(ctx: TuiRenderContext): string[] {
  return drawerContent(ctx).map((line, i) => {
    const prefix = i === 0 ? accent(GLYPH.railBranch, ctx.color) : muted(GLYPH.rail, ctx.color);
    return `${prefix}  ${line}`;
  });
}

function idleHints({ state, cols, t, locale }: TuiRenderContext): string[] {
  const { list } = state;
  const hints: string[] = [];
  if (list.accounts.length > 1) hints.push(cols < 78 ? t.footerMoveCompact : t.footerMove);
  if (state.details) return [...hints, t.footerHide, t.footerQuit];
  const quota = state.quota === undefined ? [] : [quotaHint(state.quota, locale)];
  const querying = state.quota !== undefined && state.quota.kind !== 'idle';
  if (list.accounts.length === 0) {
    if (querying) return [...quota, t.footerQuit];
    const actions = list.status.signedIn ? [t.footerEmptySave, t.footerAdd] : [t.footerEmptyAdd];
    return [...actions, ...quota, t.footerRefresh, t.footerDetails, t.footerQuit];
  }

  const focused = list.accounts[state.cursor];
  const isFocusedActive = focused !== undefined && focused.id === list.status.matchedAccount?.id;
  if (!isFocusedActive) hints.push(hasOnlyDaemon(state.runningProcesses) ? t.footerRunningDaemon : t.footerSwitch);
  else if (list.status.tokenDrifted) hints.push(t.footerSync);
  else hints.push(t.footerCheck);
  hints.push(...quota);
  if (querying) return [...hints, t.footerQuit];
  if (list.status.signedIn && list.status.unsaved) hints.push(t.footerSave);
  if (state.undoAlias !== null) hints.push(t.footerUndo(state.undoAlias));
  const manage = [t.footerAdd, t.footerDetails, t.footerRename, t.footerRemove, t.footerQuit];
  const group = manage.join('  ');
  if (visibleLength(group) <= cols - 3) hints.push(group);
  else hints.push(...manage);

  return hints;
}

function footerHints(ctx: TuiRenderContext): string[] {
  const {
    state: { mode },
    t,
  } = ctx;
  switch (mode.kind) {
    case 'idle':
      return idleHints(ctx);
    case 'input':
      return [t.footerInput];
    case 'confirm-remove':
      return [t.footerRemoveConfirm, t.footerRemoveKeep];
    case 'confirm-switch-unsaved':
      return [t.footerUnsaved(mode.suggestedAlias)];
    case 'confirm-switch-running': {
      const hasApp = mode.processes.some((p) => p.kind === 'codex-app');
      const hasDaemon = mode.processes.some((p) => p.kind === 'codex-daemon');
      if (hasApp && hasDaemon) return [t.footerRunningAppAndDaemon, t.footerSwitchOnly];
      if (hasApp) return [t.footerRunningApp, t.footerSwitchOnly];
      if (hasDaemon) return [t.footerRunningDaemon, t.footerSwitchOnly];
      return [t.footerRunningCli];
    }
    case 'confirm-add-running':
      return [t.footerAddRunning];
    case 'guided-add':
      return [t.footerGuidedCancel(mode.previousLabel)];
    case 'working':
      return [t.footerWorking];
  }
}

export function renderFooter(ctx: TuiRenderContext): string[] {
  const { color, cols, t } = ctx;
  const width = cols - 3;
  const rows: string[] = [];
  const hints = footerHints(ctx);
  const groups = ctx.state.mode.kind === 'idle' ? hints : hints.flatMap((group) => group.split('  '));
  for (const hint of groups) {
    const last = rows.at(-1);
    if (last !== undefined && visibleLength(last) + 2 + visibleLength(hint) <= width) {
      rows[rows.length - 1] = `${last}  ${hint}`;
    } else {
      rows.push(...wrapText(hint, width));
    }
  }
  return rows.map((row, i) => {
    const prefix = i === rows.length - 1 ? GLYPH.railEnd : GLYPH.rail;
    const text = row.startsWith(t.footerRemoveConfirm) ? danger(row, color) : muted(row, color);
    return `${muted(prefix, color)}  ${text}`;
  });
}
