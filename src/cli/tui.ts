import { chooseDefaultAlias } from '../service/guards.ts';
import type {
  AccountSwitcherService,
  CliLocale,
  ListAccountsResult,
  PreparedAddSession,
  RunningProcessInfo,
} from '../types.ts';
import { formatDiagnostic } from './diagnostics.ts';
import { getTuiMessages, type TuiMessages } from './i18n.ts';
import { detectTerminalLogoMode } from './logo.ts';
import { MOTION_TIMING, createTerminalSurface, isReducedMotion } from './motion.ts';
import { createTuiActions } from './tui-actions.ts';
import { layoutTuiFrame } from './tui-view.ts';
import type { TuiMode, TuiToast, TuiViewState, TuiViewport } from './tui-view.ts';
import { GLYPH, success } from './ui-tokens.ts';

export interface TuiIo {
  readonly stdin: NodeJS.ReadStream;
  readonly stdout: NodeJS.WriteStream;
  readonly color: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly locale?: CliLocale;
  readonly messages?: TuiMessages;
}

export async function runInteractiveTui(service: AccountSwitcherService, io: TuiIo): Promise<number> {
  const env = io.env ?? process.env;
  const locale = io.locale ?? 'en';
  const t = io.messages ?? getTuiMessages(locale);
  const logoMode = detectTerminalLogoMode(io.color, env);
  const reducedMotion = isReducedMotion(env, io.color);
  const surface = createTerminalSurface(io.stdout, { useAltScreen: true });

  let list: ListAccountsResult = await service.listAccounts();
  let runningProcesses: readonly RunningProcessInfo[] = await service.detectRunningProcesses().catch(() => []);
  let cursor = Math.max(
    0,
    list.accounts.findIndex((a) => a.id === list.status.matchedAccount?.id),
  );
  let mode: TuiMode = { kind: 'idle' };
  let toast: TuiToast | null = null;
  let spinnerFrame = 0;
  let settledAccountId: string | null = null;
  let exitSummary: string | null = null;
  let activePreparedAdd: PreparedAddSession | null = null;
  let closed = false;
  let busy = false;

  let refreshGen = 0;
  let spinnerTimer: ReturnType<typeof setInterval> | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const forceClearSpinner = (): void => {
    if (spinnerTimer !== null) {
      clearInterval(spinnerTimer);
      spinnerTimer = null;
    }
  };

  const needsSpinner = (): boolean =>
    !closed && !reducedMotion && (mode.kind === 'working' || mode.kind === 'guided-add');

  const clearSettle = (): void => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    settledAccountId = null;
  };

  const clearToastTimer = (): void => {
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
  };

  const suggestedSaveAlias = (): string | null => {
    if (!list.status.signedIn || list.status.credential === null) return null;
    try {
      return chooseDefaultAlias(list.status.credential, list.accounts);
    } catch {
      return null;
    }
  };

  const getUndoAccount = () =>
    list.accounts.find(
      (account) => account.id === list.previousAccountId && account.id !== list.status.matchedAccount?.id,
    );

  let interactive = false;
  const draw = (): void => {
    if (closed) return;
    const state: TuiViewState = {
      list,
      runningProcesses,
      cursor,
      mode,
      toast,
      spinnerFrame,
      reducedMotion,
      settledAccountId,
      undoAlias: getUndoAccount()?.alias ?? null,
      suggestedSaveAlias: suggestedSaveAlias(),
    };
    const columns = typeof io.stdout.columns === 'number' && io.stdout.columns > 0 ? io.stdout.columns : 80;
    const rows = typeof io.stdout.rows === 'number' && io.stdout.rows > 0 ? io.stdout.rows : 24;
    const viewport: TuiViewport = { columns, rows, color: io.color, locale, messages: t, logoMode };
    const frame = layoutTuiFrame(state, viewport);
    interactive = frame.interactive;
    surface.paint(frame.lines, frame.showKittyLogo);
  };

  const syncSpinner = (): void => {
    if (!needsSpinner()) {
      forceClearSpinner();
      return;
    }
    if (spinnerTimer !== null) return;
    spinnerTimer = setInterval(() => {
      spinnerFrame = (spinnerFrame + 1) % 4;
      draw();
    }, MOTION_TIMING.spinnerMs);
  };

  const setModeState = (next: TuiMode): void => {
    if (next.kind !== 'idle') {
      clearToastTimer();
      toast = null;
    }
    mode = next;
    syncSpinner();
  };

  const ensureSpinner = (): void => {
    syncSpinner();
  };

  const clearSpinner = (): void => {
    syncSpinner();
  };

  const setToast = (tone: TuiToast['tone'], text: string): void => {
    if (closed) return;
    clearToastTimer();
    toast = { tone, text, settled: false };
    draw();
    if (!reducedMotion && tone !== 'err') {
      toastTimer = setTimeout(() => {
        if (!closed && toast !== null && toast.text === text) {
          toast = { ...toast, settled: true };
          draw();
        }
      }, MOTION_TIMING.toastFadeMs);
    }
  };

  const triggerSettleHighlight = (accountId: string): void => {
    if (closed) return;
    clearSettle();
    if (reducedMotion) return;
    settledAccountId = accountId;
    draw();
    settleTimer = setTimeout(() => {
      if (closed) return;
      settledAccountId = null;
      draw();
    }, MOTION_TIMING.settleHighlightMs);
  };

  const refreshState = async (focusAccountId?: string): Promise<void> => {
    const myGen = ++refreshGen;
    const nextList = await service.listAccounts();
    const nextProcs = await service.detectRunningProcesses().catch(() => []);
    if (closed || myGen !== refreshGen) return;
    list = nextList;
    runningProcesses = nextProcs;
    if (focusAccountId !== undefined) {
      const idx = list.accounts.findIndex((a) => a.id === focusAccountId);
      if (idx >= 0) cursor = idx;
    }
    if (cursor >= list.accounts.length) {
      cursor = Math.max(0, list.accounts.length - 1);
    }
  };

  const actions = createTuiActions({
    service,
    locale,
    messages: t,
    getList: () => list,
    setRunningProcesses: (procs) => {
      runningProcesses = procs;
    },
    getMode: () => mode,
    setMode: setModeState,
    setBusy: (next) => {
      busy = next;
    },
    isClosed: () => closed,
    setExitSummary: (summary) => {
      exitSummary = summary;
    },
    getPreparedAdd: () => activePreparedAdd,
    setPreparedAdd: (prepared) => {
      activePreparedAdd = prepared;
    },
    suggestedSaveAlias,
    draw,
    ensureSpinner,
    clearSpinner,
    clearSettle,
    setToast,
    triggerSettleHighlight,
    refreshState,
  });

  return new Promise<number>((resolve) => {
    const wasRaw = io.stdin.isRaw === true;

    const cleanup = (exitCode: number): void => {
      if (closed) return;
      closed = true;
      forceClearSpinner();
      clearSettle();
      clearToastTimer();
      actions.stopPolling();
      io.stdin.removeListener('data', onData);
      io.stdout.removeListener('resize', onResize);
      if (io.stdin.isTTY && !wasRaw) {
        io.stdin.setRawMode(false);
      }
      io.stdin.pause();
      surface.leave();
      if (exitSummary !== null) {
        io.stdout.write(`${success(GLYPH.ok, io.color)} ${exitSummary}\n`);
      }
      resolve(exitCode);
    };

    const onResize = (): void => {
      draw();
    };

    const handleModalKey = async (key: string): Promise<boolean> => {
      if (mode.kind === 'guided-add') {
        if (key === '\u001b' || key === 'q' || key === 'Q') await actions.cancelGuidedAdd();
        return true;
      }
      if (mode.kind === 'input') {
        if (key === '\u001b') {
          if (mode.purpose === 'add-alias') {
            await actions.cancelGuidedAdd();
          } else {
            mode = { kind: 'idle' };
            draw();
          }
        } else if (key === '\r' || key === '\n') {
          await actions.submitInput();
        } else if (key === '\u007f' || key === '\b') {
          mode = { ...mode, value: mode.value.slice(0, -1) };
          draw();
        } else if (key === '\u0015') {
          mode = { ...mode, value: '' };
          draw();
        } else if (/^[\x20-\x7e]+$/.test(key)) {
          mode = { ...mode, value: (mode.value + key).slice(0, 64) };
          draw();
        }
        return true;
      }
      if (mode.kind === 'confirm-remove') {
        if (key === 'y' || key === 'Y') {
          await actions.executeRemove(mode.target);
        } else if (key === 'n' || key === 'N' || key === 'd' || key === 'D' || key === '\u001b') {
          mode = { kind: 'idle' };
          draw();
        }
        return true;
      }
      if (mode.kind === 'confirm-switch-unsaved') {
        if (key === '\u001b' || key === 'n' || key === 'N') {
          setModeState({ kind: 'idle' });
          draw();
          return true;
        }
        const { target, expectedActiveFingerprint } = mode;
        if (key === '\r' || key === '\n' || key === 's' || key === 'S') {
          await actions.confirmSwitchUnsaved(target, {
            autoSaveUnsaved: true,
            discardUnsaved: false,
            expectedActiveFingerprint,
          });
        } else if (key === 'd' || key === 'D') {
          await actions.confirmSwitchUnsaved(target, {
            autoSaveUnsaved: false,
            discardUnsaved: true,
            expectedActiveFingerprint,
          });
        }
        return true;
      }
      if (mode.kind === 'confirm-switch-running') {
        if (key === '\u001b' || key === 'n' || key === 'N') {
          setModeState({ kind: 'idle' });
          draw();
          return true;
        }
        const { target, processes, autoSaveUnsaved, discardUnsaved, expectedActiveFingerprint } = mode;
        const hasApp = processes.some((p) => p.kind === 'codex-app');
        const enter = key === '\r' || key === '\n';
        if (enter || key === 's' || key === 'S') {
          await actions.executeSwitch(target, {
            force: true,
            autoSaveUnsaved,
            discardUnsaved,
            expectedActiveFingerprint,
            restartApp: enter && hasApp,
          });
        }
        return true;
      }
      if (mode.kind === 'confirm-add-running') {
        if (key === '\u001b' || key === 'n' || key === 'N') {
          setModeState({ kind: 'idle' });
          draw();
          return true;
        }
        if (key === '\r' || key === '\n') {
          await actions.startGuidedAdd({ force: true });
        }
        return true;
      }
      return false;
    };

    const handleKey = async (key: string): Promise<void> => {
      if (key === '\u0003') {
        actions.cancelPendingAction();
        if (activePreparedAdd !== null && !actions.isPreparingAdd()) await actions.cancelGuidedAdd();
        await actions.awaitPendingAddCleanup();
        cleanup(0);
        return;
      }
      if (key === '\u001b' && (actions.isPreparingAdd() || actions.isProbingProcesses())) {
        actions.cancelPendingAction();
        return;
      }
      if (busy) return;
      if (!interactive && key !== '\u001b' && !(mode.kind === 'idle' && key.toLowerCase() === 'q')) return;
      if (mode.kind !== 'idle' && (await handleModalKey(key))) return;

      if (key === 'q' || key === 'Q' || key === '\u001b') {
        cleanup(0);
        return;
      }
      if (key === '\u001b[A' || key === 'k') {
        clearSettle();
        if (list.accounts.length > 0) {
          cursor = (cursor - 1 + list.accounts.length) % list.accounts.length;
          draw();
        }
        return;
      }
      if (key === '\u001b[B' || key === 'j') {
        clearSettle();
        if (list.accounts.length > 0) {
          cursor = (cursor + 1) % list.accounts.length;
          draw();
        }
        return;
      }
      if (key >= '1' && key <= '9') {
        const idx = Number.parseInt(key, 10) - 1;
        if (idx >= 0 && idx < list.accounts.length) {
          clearSettle();
          cursor = idx;
          draw();
        }
        return;
      }
      if (key === '\r' || key === '\n') {
        if (list.accounts.length === 0) {
          if (list.status.signedIn) await actions.openSaveInput();
          else await actions.startGuidedAdd();
          return;
        }
        const target = list.accounts[cursor];
        if (target !== undefined) await actions.startSwitchFlow(target);
        return;
      }
      if (key === 's' || key === 'S') {
        await actions.openSaveInput();
        return;
      }
      if (key === 'a' || key === 'A') {
        await actions.startGuidedAdd();
        return;
      }
      if (key === 'u' || key === 'U' || key === '\u007f') {
        const target = getUndoAccount();
        if (target !== undefined) await actions.startSwitchFlow(target);
        return;
      }
      if (key === 'r' || key === 'R') {
        if (list.accounts.length === 0) {
          await refreshState();
          setToast('info', t.toastRefreshedStatus);
          return;
        }
        const target = list.accounts[cursor];
        if (target !== undefined) {
          setModeState({
            kind: 'input',
            purpose: 'rename',
            title: t.renameTitle(target.alias),
            prompt: t.promptNewAlias,
            placeholder: target.alias,
            value: '',
            targetId: target.id,
          });
          draw();
        }
        return;
      }
      if (key === 'd' || key === 'D') {
        const target = list.accounts[cursor];
        if (target !== undefined) {
          setModeState({ kind: 'confirm-remove', target });
          draw();
        }
      }
    };

    const onData = (buf: Buffer): void => {
      void handleKey(buf.toString('utf8')).catch((err: unknown) => {
        setToast('err', formatDiagnostic(err, locale === 'zh' ? '操作失败。' : 'Operation failed.', locale));
      });
    };

    surface.enter();
    io.stdin.setRawMode(true);
    io.stdin.resume();
    io.stdin.on('data', onData);
    io.stdout.on('resize', onResize);
    draw();
  });
}
