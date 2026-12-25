import { APP_NAME } from '../core/constants.ts';
import { stripTerminalControlChars } from '../core/guards.ts';
import { analyzeRunningProcesses, hasOnlyDaemon } from '../process/policy.ts';
import { DAEMON_RESTART_COMMAND, formatProcessDetails } from './i18n.ts';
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
  truncateEnd,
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
    const inputLines =
      mode.value.length > 0
        ? wrap(`${mode.prompt}${mode.value}_`).map((line) => strong(line, color))
        : mode.purpose === 'rename'
          ? wrap(`${mode.prompt}_`).map((line) => strong(line, color))
          : (() => {
              const cursorLine = `${mode.prompt}_`;
              const safePlaceholder = stripTerminalControlChars(mode.placeholder);
              if (safePlaceholder.length === 0) return wrap(cursorLine).map((line) => strong(line, color));
              const hint = t.inputDefaultHint(safePlaceholder);
              if (visibleLength(cursorLine) + 2 + visibleLength(hint) <= width) {
                return [`${strong(cursorLine, color)}  ${muted(hint, color)}`];
              }
              return [
                ...wrap(cursorLine).map((line) => strong(line, color)),
                ...wrap(hint).map((line) => muted(line, color)),
              ];
            })();
    return [
      ...wrap(mode.title).map((line) => accent(line, color)),
      ...inputLines,
      ...wrap(mode.error ?? '').map((line) => danger(line, color)),
    ];
  }
  if (mode.kind === 'confirm-remove') {
    const label = formatIdentity(mode.target);
    const hint = mode.isActive ? t.confirmRemoveActiveHint : t.confirmRemoveHint;
    return [
      ...wrap(`${GLYPH.warn} ${t.confirmRemoveTitle(label)}`).map((line) => danger(line, color)),
      ...wrap(hint).map((line) => muted(line, color)),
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
  if (mode.kind === 'confirm-unsaved') {
    if (mode.action.kind === 'switch') {
      const route = `${mode.activeLabel ?? t.noneAccount} ${GLYPH.arrow} ${mode.action.target.alias}`;
      lines.push(...wrap(route).map((line) => strong(line, color)));
    } else if (mode.activeLabel !== null) {
      lines.push(...wrap(mode.activeLabel).map((line) => strong(line, color)));
    }
    lines.push(...wrap(t.confirmUnsavedTitle).map((line) => warning(line, color)));
  } else if (mode.kind === 'confirm-add-running') {
    if (mode.probeFailed === true) {
      lines.push(...wrap(t.processProbeUnknown).map((line) => warning(line, color)));
    } else {
      const details = formatProcessDetails(mode.processes, t, false);
      lines.push(...wrap(t.confirmRunningDetails(details)).map((line) => warning(line, color)));
    }
    lines.push(...wrap(t.confirmAddRunningHint).map((line) => warning(line, color)));
  } else {
    const source =
      list.status.matchedAccount?.alias ??
      (list.status.credential !== null
        ? formatSessionIdentity(list.status.credential, t.currentSessionFallback)
        : null);
    const route = `${source ?? t.noneAccount} ${GLYPH.arrow} ${mode.target.alias}`;
    lines.push(...wrap(route).map((line) => strong(line, color)));
    const guard = analyzeRunningProcesses(mode.processes, mode.probeFailed === true);
    if (guard.kind === 'probe-failed') {
      lines.push(...wrap(t.confirmProbeFailedHint).map((line) => warning(line, color)));
    } else {
      const details = formatProcessDetails(mode.processes, t, false);
      lines.push(...wrap(t.confirmRunningDetails(details)).map((line) => warning(line, color)));
      const hint = guard.kind === 'restartable-only' ? t.confirmRestartableHint : t.confirmBlockedHint;
      lines.push(...wrap(hint).map((line) => warning(line, color)));
    }
  }
  return lines;
}

export function renderDrawer(ctx: TuiRenderContext): string[] {
  return drawerContent(ctx).map((line, i) => {
    const prefix = i === 0 ? accent(GLYPH.railBranch, ctx.color) : muted(GLYPH.rail, ctx.color);
    return `${prefix}  ${line}`;
  });
}

function idleHints({ state, cols, t }: TuiRenderContext): string[] {
  const { list } = state;
  const hints: string[] = [];
  if (list.accounts.length > 1) hints.push(cols < 78 ? t.footerMoveCompact : t.footerMove);
  if (state.details) return [...hints, t.footerHide, t.footerQuit];
  const quota =
    state.canRefreshQuota === true ? [state.quotaRefreshing === true ? t.footerCancelQuota : t.footerQuota] : [];
  if (list.accounts.length === 0) {
    const actions = list.status.signedIn ? [t.footerEmptySave, t.footerAdd] : [t.footerEmptyAdd];
    return [...actions, ...quota, t.footerRefresh, t.footerDetails, t.footerQuit];
  }

  const focused = list.accounts[state.cursor];
  const isFocusedActive = focused !== undefined && focused.id === list.status.matchedAccount?.id;
  if (!isFocusedActive) hints.push(hasOnlyDaemon(state.runningProcesses) ? t.footerRunningDaemon : t.footerSwitch);
  else if (list.status.tokenDrifted) hints.push(t.footerSync);
  else hints.push(t.footerCheck);
  hints.push(...quota);
  if (list.status.signedIn && list.status.unsaved) hints.push(t.footerSave);
  if (state.undoAlias !== null) {
    const maxAliasCols = Math.max(8, cols - 3 - visibleLength(t.footerUndo('')));
    hints.push(t.footerUndo(truncateEnd(stripTerminalControlChars(state.undoAlias), maxAliasCols)));
  }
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
      return [mode.purpose === 'rename' ? t.footerInputRename : t.footerInput];
    case 'confirm-remove':
      return mode.isActive
        ? [t.footerRemoveActiveBackup, t.footerRemoveSignOut, t.footerRemoveKeep]
        : [t.footerRemoveConfirm, t.footerRemoveKeep];
    case 'confirm-unsaved':
      return [t.footerUnsaved(mode.suggestedAlias, mode.action.kind)];
    case 'confirm-switch-running': {
      const guard = analyzeRunningProcesses(mode.processes, mode.probeFailed === true);
      if (guard.kind === 'restartable-only') {
        const primary = guard.hasApp && guard.hasDaemon ? t.footerCloseAppAndDaemon : t.footerCloseApp;
        return [primary, t.footerRecheckR, t.footerForceSwitch, t.footerCancel];
      }
      return [t.footerRecheckEnter, t.footerForceSwitch, t.footerCancel];
    }
    case 'confirm-add-running':
      return [t.footerRecheckEnter, t.footerForceAdd, t.footerCancel];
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
    const isDangerRow =
      row.startsWith(t.footerRemoveConfirm) ||
      row.startsWith(t.footerRemoveActiveBackup) ||
      row.startsWith(t.footerRemoveSignOut);
    const text = isDangerRow ? danger(row, color) : muted(row, color);
    return `${muted(prefix, color)}  ${text}`;
  });
}
