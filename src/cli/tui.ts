import { AccountError } from '../service/account-error.ts';
import { chooseDefaultAlias, findSwitchBackTarget } from '../service/guards.ts';
import type {
  AccountQuotaSnapshot,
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
import { handleModalKey } from './tui-modal.ts';
import { layoutTuiFrame } from './tui-view.ts';
import type { TuiMode, TuiToast, TuiViewState, TuiViewport } from './tui-view.ts';
import { GLYPH, success, warning } from './ui-tokens.ts';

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
  let details = false;
  let quotaRequest: AbortController | null = null;
  // Quota of an unsaved login has no account record to live on, so it is kept only for this session.
  let liveQuota: AccountQuotaSnapshot | null = null;
  const clearQuota = (): void => {
    quotaRequest?.abort();
    quotaRequest = null;
  };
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
    !closed && !reducedMotion && (mode.kind === 'working' || mode.kind === 'guided-add' || quotaRequest !== null);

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

  const getUndoAccount = () => findSwitchBackTarget(list, list.status.matchedAccount);

  let interactive = false;
  const draw = (): void => {
    if (closed) return;
    const state: TuiViewState = {
      list,
      runningProcesses,
      cursor,
      details,
      quotaRefreshing: quotaRequest !== null,
      canRefreshQuota: service.canRefreshQuota(list.status.credential),
      liveQuota,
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
      details = false;
      clearQuota();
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
    if (!reducedMotion && tone !== 'err' && tone !== 'warn') {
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
    const focus =
      focusAccountId ??
      (list.accounts[cursor]?.id === list.status.matchedAccount?.id
        ? nextList.status.matchedAccount?.id
        : list.accounts[cursor]?.id);
    if (list.status.credential?.payloadFingerprint !== nextList.status.credential?.payloadFingerprint) {
      clearQuota();
      liveQuota = null;
      exitSummary = null;
    }
    list = nextList;
    runningProcesses = nextProcs;
    if (focus !== undefined) {
      const idx = list.accounts.findIndex((a) => a.id === focus);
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
    reportResult: (tone, text) => {
      const badge = tone === 'warn' ? warning(GLYPH.warn, io.color) : success(GLYPH.ok, io.color);
      exitSummary = badge + ' ' + text;
      setToast(tone, text);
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
      clearQuota();
      io.stdin.removeListener('data', onData);
      io.stdout.removeListener('resize', onResize);
      if (io.stdin.isTTY && !wasRaw) {
        io.stdin.setRawMode(false);
      }
      io.stdin.pause();
      surface.leave();
      if (exitSummary !== null) {
        io.stdout.write(`${exitSummary}\n`);
      }
      resolve(exitCode);
    };

    const onResize = (): void => {
      draw();
    };

    const update = (next: TuiMode): void => {
      setModeState(next);
      draw();
    };

    const dismissToast = (): void => {
      clearToastTimer();
      toast = null;
    };

    const refreshQuota = async (): Promise<void> => {
      if (quotaRequest !== null || !service.canRefreshQuota(list.status.credential)) return;
      const request = new AbortController();
      quotaRequest = request;
      dismissToast();
      syncSpinner();
      draw();
      try {
        const result = await service.refreshActiveQuota({ signal: request.signal });
        if (request.signal.aborted) return;
        liveQuota = result.persisted ? null : result.quota;
        await refreshState();
      } catch (err: unknown) {
        if (request.signal.aborted) return;
        if (err instanceof AccountError && err.issue.code === 'session-changed') {
          await refreshState();
          setToast('warn', t.toastQuotaAccountChanged);
        } else {
          setToast('err', formatDiagnostic(err, t.toastQuotaUnavailable, locale));
        }
      } finally {
        if (quotaRequest === request) quotaRequest = null;
        syncSpinner();
        draw();
      }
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
      if (mode.kind !== 'idle') return handleModalKey(mode, key, actions, update, locale);

      if (key === '\u001b' && quotaRequest !== null && !details) {
        clearQuota();
        syncSpinner();
        draw();
        return;
      }
      if (key === 'g' || key === 'G') {
        if (!details) await refreshQuota();
        return;
      }
      if (key === 'i' || key === 'I' || (key === '\u001b' && details)) {
        details = key !== '\u001b' && !details;
        dismissToast();
        draw();
        return;
      }

      if (key === 'q' || key === 'Q' || key === '\u001b') {
        cleanup(0);
        return;
      }
      const up = key === '\u001b[A' || key === 'k';
      const down = key === '\u001b[B' || key === 'j';
      if (up || down || /^[1-9]$/.test(key)) {
        const count = list.accounts.length;
        if (count === 0) return;
        const index = up || down ? (cursor + count + (up ? -1 : 1)) % count : Number(key) - 1;
        if (index >= count) return;
        clearSettle();
        dismissToast();
        cursor = index;
        draw();
        return;
      }
      if (details) return;
      if (key === '\r' || key === '\n') {
        clearQuota();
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
        clearQuota();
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
            value: target.alias,
            targetId: target.id,
          });
          draw();
        }
        return;
      }
      if (key === 'd' || key === 'D') {
        const target = list.accounts[cursor];
        if (target !== undefined) {
          setModeState({
            kind: 'confirm-remove',
            target,
            isActive: target.id === list.status.matchedAccount?.id,
            expectedActiveFingerprint: list.status.credential?.payloadFingerprint ?? null,
          });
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
