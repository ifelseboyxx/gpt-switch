import { analyzeRunningProcesses, DEFAULT_DAEMON_RESTART_POLICY, hasOnlyDaemon } from '../process/policy.ts';
import { chooseDefaultAlias, isSameCredential } from '../service/guards.ts';
import type { PreparedAddSession } from '../types.ts';
import { formatDiagnostic } from './diagnostics.ts';
import { getCliMessages } from './i18n-cli.ts';
import type { TuiMessages } from './i18n.ts';
import { MOTION_TIMING } from './motion.ts';
import type { ProcessProbeOutcome, TuiSessionContext } from './tui-actions.ts';
import { unsavedPolicyToServiceOptions, type UnsavedPolicy } from './tui-view.ts';
import { formatSessionIdentity } from './ui-tokens.ts';

export interface StartGuidedAddOptions {
  readonly force?: boolean;
  readonly unsavedPolicy?: UnsavedPolicy;
  readonly expectedActiveFingerprint?: string | null;
}

export interface GuidedAddController {
  readonly startGuidedAdd: (opts?: StartGuidedAddOptions) => Promise<void>;
  readonly cancelGuidedAdd: () => Promise<void>;
  readonly isPreparingAdd: () => boolean;
  readonly cancelPendingAdd: () => void;
  readonly awaitPendingAddCleanup: () => Promise<void>;
  readonly stopPolling: () => void;
}

export function createGuidedAddController(
  ctx: TuiSessionContext,
  t: TuiMessages,
  probeProcessesForAction: () => Promise<ProcessProbeOutcome>,
  reportActionFailure: (err: unknown, fallback: string) => Promise<void>,
): GuidedAddController {
  let addPollTimer: ReturnType<typeof setInterval> | null = null;
  let pollingInFlight = false;
  let prepareAddGen = 0;
  let preparingAdd = false;
  let pendingPrepareCancelled = false;
  let prepareAddTask: Promise<void> | null = null;

  const stopPolling = (): void => {
    if (addPollTimer !== null) {
      clearInterval(addPollTimer);
      addPollTimer = null;
    }
    pollingInFlight = false;
  };

  const restoreLogin = async (prepared: PreparedAddSession): Promise<void> => {
    stopPolling();
    ctx.setPreparedAdd(null);
    ctx.setMode({ kind: 'idle' });
    ctx.clearSpinner();
    ctx.setBusy(true);
    const locale = ctx.locale;
    const unconfirmed = getCliMessages(locale).addRestoreUnconfirmed;
    try {
      const restored = await ctx.service.rollbackAddAccount(prepared);
      await ctx.refreshState();
      if (ctx.isClosed()) return;
      const { credential, unsaved } = ctx.getList().status;
      let message = t.toastCancelledAdd;
      if (
        restored &&
        credential !== null &&
        credential.payloadFingerprint === prepared.previousSummary?.payloadFingerprint
      ) {
        message = t.toastCancelledAddRestored(prepared.previousAccount?.alias ?? t.previousAccountFallback);
      } else if (credential !== null) {
        message = unsaved ? t.toastKeptUnsaved : t.toastKeptLogin;
      } else if (restored) {
        ctx.setToast('err', unconfirmed);
        return;
      }
      ctx.setToast('info', message);
    } catch (err: unknown) {
      const detail = formatDiagnostic(err, '', locale);
      throw new Error(`${unconfirmed} ${detail}`.trim(), { cause: err });
    } finally {
      ctx.setBusy(false);
    }
  };

  const cancelGuidedAdd = async (): Promise<void> => {
    const prepared = ctx.getPreparedAdd();
    if (prepared !== null) await restoreLogin(prepared);
  };

  const pollLogin = async (prepared: PreparedAddSession): Promise<void> => {
    const isCurrent = () => !ctx.isClosed() && ctx.getPreparedAdd() === prepared;
    try {
      const probe = await ctx.service.probeActiveCredential();
      if (!isCurrent()) return;
      if (probe?.payloadFingerprint !== ctx.getList().status.credential?.payloadFingerprint) {
        await ctx.refreshState();
      }
      const mode = ctx.getMode();
      if (!isCurrent() || mode.kind !== 'guided-add') return;
      const {
        status: { credential, matchedAccount },
        accounts,
      } = ctx.getList();
      if (credential === null || isSameCredential(prepared.previousSummary, credential)) {
        const statusHint =
          credential === null
            ? null
            : t.guidedAddSameAccountHint(formatSessionIdentity(credential, t.currentSessionFallback));
        ctx.setMode({ ...mode, statusHint });
        ctx.draw();
        return;
      }
      stopPolling();
      const identity = formatSessionIdentity(credential, t.newAccountFallback);
      const display = credential.email !== null ? `<${identity}>` : identity;
      ctx.setMode({
        kind: 'input',
        purpose: 'add-alias',
        expectedPayloadFingerprint: credential.payloadFingerprint,
        title: t.detectedTitle(display),
        prompt: t.promptAlias,
        placeholder: matchedAccount?.alias ?? chooseDefaultAlias(credential, accounts),
        value: '',
      });
      ctx.clearSpinner();
      ctx.draw();
    } catch (err: unknown) {
      if (isCurrent()) await reportActionFailure(err, 'Could not detect login.');
    } finally {
      if (isCurrent()) pollingInFlight = false;
    }
  };

  const startPolling = (): void => {
    addPollTimer = setInterval(() => {
      const prepared = ctx.getPreparedAdd();
      if (pollingInFlight || ctx.isClosed() || prepared === null || ctx.getMode().kind !== 'guided-add') return;
      pollingInFlight = true;
      void pollLogin(prepared);
    }, MOTION_TIMING.addPollMs);
  };

  const startGuidedAdd = async (opts: StartGuidedAddOptions = {}): Promise<void> => {
    if (ctx.isClosed() || preparingAdd) return;
    const { status } = ctx.getList();
    if (opts.unsavedPolicy === undefined && status.signedIn && status.unsaved && status.credential !== null) {
      ctx.setMode({
        kind: 'confirm-unsaved',
        action: { kind: 'add' },
        expectedActiveFingerprint: status.credential.payloadFingerprint,
        activeLabel: formatSessionIdentity(status.credential, t.currentSessionFallback),
        suggestedAlias: ctx.suggestedSaveAlias() ?? 'account',
      });
      ctx.draw();
      return;
    }

    const mode = ctx.getMode();
    const unsavedPolicy: UnsavedPolicy =
      opts.unsavedPolicy ?? (mode.kind === 'confirm-add-running' ? mode.unsavedPolicy : 'none');
    const expectedActiveFingerprint =
      opts.expectedActiveFingerprint !== undefined
        ? opts.expectedActiveFingerprint
        : mode.kind === 'confirm-add-running'
          ? mode.expectedActiveFingerprint
          : (status.credential?.payloadFingerprint ?? null);
    if (opts.force !== true) {
      const probe = await probeProcessesForAction();
      if (probe.cancelled) return;
      const guard = analyzeRunningProcesses(probe.processes, probe.probeFailed);
      if (guard.kind !== 'clear' && guard.kind !== 'daemon-only') {
        ctx.setMode({
          kind: 'confirm-add-running',
          unsavedPolicy,
          expectedActiveFingerprint,
          processes: probe.processes,
          probeFailed: probe.probeFailed,
        });
        ctx.draw();
        return;
      }
    }
    if (ctx.isClosed() || preparingAdd) return;

    const myGen = ++prepareAddGen;
    preparingAdd = true;
    pendingPrepareCancelled = false;
    ctx.setBusy(true);
    ctx.setMode({ kind: 'working', label: t.workingPreparingAdd });
    ctx.ensureSpinner();
    ctx.draw();

    const isAborted = (): boolean => ctx.isClosed() || pendingPrepareCancelled || prepareAddGen !== myGen;

    const run = async (): Promise<void> => {
      try {
        const prepared = await ctx.service.prepareAddAccount({
          force: opts.force === true,
          ...unsavedPolicyToServiceOptions(unsavedPolicy),
          expectedActiveFingerprint,
          restartDaemon: DEFAULT_DAEMON_RESTART_POLICY,
          ...(opts.force === true
            ? {}
            : {
                confirmProceed: (prompt) =>
                  Promise.resolve(
                    prompt.reason === 'running-processes' &&
                      prompt.processes !== undefined &&
                      hasOnlyDaemon(prompt.processes),
                  ),
              }),
          onPhase: (phase, detail) => {
            ctx.setMode({ kind: 'working', label: t.switchPhase(phase, detail) });
            ctx.draw();
          },
        });
        if (isAborted()) {
          await restoreLogin(prepared);
          return;
        }
        ctx.setPreparedAdd(prepared);
        await ctx.refreshState();
        if (isAborted()) {
          await restoreLogin(prepared);
          return;
        }
        const previousLabel =
          prepared.previousAccount?.alias ??
          (prepared.previousSummary !== null
            ? formatSessionIdentity(prepared.previousSummary, t.previousAccountFallback)
            : null);
        ctx.setMode({
          kind: 'guided-add',
          previousLabel,
          autoSavedAlias: prepared.autoSavedAccount?.alias ?? null,
          statusHint: null,
        });
        ctx.ensureSpinner();
        ctx.draw();
        startPolling();
      } catch (err: unknown) {
        if (!ctx.isClosed() && prepareAddGen === myGen) {
          await reportActionFailure(err, 'Add failed.');
        }
      } finally {
        if (prepareAddGen === myGen) {
          preparingAdd = false;
          prepareAddTask = null;
          ctx.setBusy(false);
          if (!ctx.isClosed()) ctx.draw();
        }
      }
    };

    prepareAddTask = run();
    await prepareAddTask;
  };

  return {
    startGuidedAdd,
    cancelGuidedAdd,
    isPreparingAdd: () => preparingAdd,
    cancelPendingAdd: () => {
      if (preparingAdd) pendingPrepareCancelled = true;
    },
    awaitPendingAddCleanup: async () => {
      if (prepareAddTask !== null) await prepareAddTask;
    },
    stopPolling,
  };
}
