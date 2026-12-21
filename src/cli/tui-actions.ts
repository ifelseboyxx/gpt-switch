import { analyzeRunningProcesses, hasOnlyDaemon } from '../process/policy.ts';
import type {
  AccountRecord,
  AccountSwitcherService,
  CliLocale,
  ListAccountsResult,
  PreparedAddSession,
  RunningProcessInfo,
  SwitchAccountOptions,
} from '../types.ts';
import { formatDiagnostic, isAliasInputError } from './diagnostics.ts';
import { formatAppRestartReason, formatDaemonRestartReason, formatPendingRestart, type TuiMessages } from './i18n.ts';
import { createGuidedAddController } from './tui-add-actions.ts';
import type { TuiMode, TuiToast, UnsavedDecision } from './tui-view.ts';
import { GLYPH, formatSessionIdentity } from './ui-tokens.ts';

export interface TuiSessionContext {
  readonly service: AccountSwitcherService;
  readonly locale: CliLocale;
  readonly messages: TuiMessages;
  getList(): ListAccountsResult;
  setRunningProcesses(procs: readonly RunningProcessInfo[]): void;
  getMode(): TuiMode;
  setMode(mode: TuiMode): void;
  setBusy(busy: boolean): void;
  isClosed(): boolean;
  reportResult(tone: 'ok' | 'warn', text: string): void;
  getPreparedAdd(): PreparedAddSession | null;
  setPreparedAdd(prepared: PreparedAddSession | null): void;
  suggestedSaveAlias(): string | null;
  draw(): void;
  ensureSpinner(): void;
  clearSpinner(): void;
  clearSettle(): void;
  setToast(tone: TuiToast['tone'], text: string): void;
  triggerSettleHighlight(accountId: string): void;
  refreshState(focusAccountId?: string): Promise<void>;
}

export interface TuiActions {
  executeSwitch(
    target: AccountRecord,
    opts: Pick<
      SwitchAccountOptions,
      | 'force'
      | 'confirmProceed'
      | 'autoSaveUnsaved'
      | 'restartApp'
      | 'restartDaemon'
      | 'ignoreMissingRestartTargets'
      | 'expectedActiveFingerprint'
    >,
  ): Promise<void>;
  startSwitchFlow(target: AccountRecord): Promise<void>;
  recheckSwitchRunning(mode: Extract<TuiMode, { kind: 'confirm-switch-running' }>): Promise<void>;
  confirmSwitchUnsaved(target: AccountRecord, opts: UnsavedDecision): Promise<void>;
  openSaveInput(): Promise<void>;
  startGuidedAdd(opts?: { readonly force?: boolean }): Promise<void>;
  cancelGuidedAdd(): Promise<void>;
  isPreparingAdd(): boolean;
  isProbingProcesses(): boolean;
  cancelPendingAction(): void;
  awaitPendingAddCleanup(): Promise<void>;
  submitInput(): Promise<void>;
  executeRemove(target: AccountRecord): Promise<void>;
  stopPolling(): void;
}

export interface ProcessProbeOutcome {
  readonly cancelled: boolean;
  readonly processes: readonly RunningProcessInfo[];
  readonly probeFailed: boolean;
}

export function createTuiActions(ctx: TuiSessionContext): TuiActions {
  const { locale, messages: t } = ctx;
  let probeInFlight = false;
  let probeCancelled = false;

  const probeProcessesForAction = async (): Promise<ProcessProbeOutcome> => {
    if (ctx.isClosed() || probeInFlight) {
      return { cancelled: true, processes: [], probeFailed: false };
    }
    probeInFlight = true;
    probeCancelled = false;
    ctx.setBusy(true);
    ctx.setMode({ kind: 'working', label: t.switchPhase('checking') });
    ctx.draw();
    let processes: readonly RunningProcessInfo[] = [];
    let probeFailed = false;
    try {
      processes = await ctx.service.detectRunningProcesses();
    } catch {
      probeFailed = true;
    } finally {
      probeInFlight = false;
      ctx.setBusy(false);
    }
    if (ctx.isClosed() || probeCancelled) {
      ctx.setMode({ kind: 'idle' });
      ctx.draw();
      return { cancelled: true, processes: [], probeFailed: false };
    }
    ctx.setRunningProcesses(processes);
    return { cancelled: false, processes, probeFailed };
  };

  const reportActionFailure = async (err: unknown, fallback: string): Promise<void> => {
    const needsRefresh = ctx.getMode().kind === 'working';
    ctx.setMode({ kind: 'idle' });
    ctx.clearSpinner();
    const message = formatDiagnostic(err, locale === 'zh' ? '操作失败。' : fallback, locale);
    try {
      if (ctx.getPreparedAdd() !== null) await guidedAdd.cancelGuidedAdd();
      else if (needsRefresh) await ctx.refreshState();
    } catch (refreshErr: unknown) {
      const detail = formatDiagnostic(refreshErr, locale === 'zh' ? '刷新失败。' : 'Refresh failed.', locale);
      ctx.setToast('err', `${message} ${detail}`);
      return;
    }
    ctx.setToast('err', message);
  };

  const guidedAdd = createGuidedAddController(ctx, t, probeProcessesForAction, reportActionFailure);

  const executeSwitch: TuiActions['executeSwitch'] = async (target, opts) => {
    ctx.setBusy(true);
    ctx.clearSettle();
    ctx.setMode({ kind: 'working', label: t.workingSwitching(target.alias) });
    ctx.ensureSpinner();
    ctx.draw();

    try {
      const result = await ctx.service.switchAccount(target.id, {
        ...opts,
        onPhase: (phase, detail) => {
          ctx.setMode({ kind: 'working', label: t.switchPhase(phase, detail) });
          ctx.draw();
        },
      });
      ctx.setMode({ kind: 'idle' });
      ctx.clearSpinner();
      await ctx.refreshState(result.target.id);

      if (!result.changed) {
        const note = result.autoSavedPrevious ? t.toastSyncedRefreshed(result.target.alias) : t.toastRefreshedStatus;
        ctx.setToast('ok', note);
        return;
      }

      const parts: string[] = [t.toastSwitched(result.previousAccount?.alias ?? t.noneAccount, result.target.alias)];
      if (result.autoSavedUnsavedAccount !== undefined && result.autoSavedUnsavedAccount !== null) {
        parts.push(t.toastAutoSaved(result.autoSavedUnsavedAccount.alias));
      } else if (result.autoSavedPrevious && result.previousAccount !== null) {
        parts.push(t.toastSynced(result.previousAccount.alias));
      }
      if (result.appRestarted) {
        parts.push(t.toastRestartedApp);
      }
      if (result.appRestartReason !== undefined) {
        parts.push(
          t.toastAppRestartReason(formatAppRestartReason(result.appRestartReason, result.runningProcesses, locale)),
        );
      }
      if (result.daemonRestarted) {
        parts.push(t.toastRestartedDaemon);
      }
      if (result.daemonRestartReason !== undefined) {
        parts.push(formatDaemonRestartReason(result.daemonRestartReason, result.runningProcesses, locale));
      }
      const pending = formatPendingRestart(result, locale);
      if (pending !== null) parts.push(pending);
      const hasWarning =
        pending !== null || result.appRestartReason !== undefined || result.daemonRestartReason !== undefined;
      ctx.reportResult(hasWarning ? 'warn' : 'ok', parts.join(` ${GLYPH.dot} `));
      ctx.triggerSettleHighlight(result.target.id);
    } catch (err: unknown) {
      await reportActionFailure(err, 'Switch failed.');
    } finally {
      ctx.setBusy(false);
      ctx.draw();
    }
  };

  const proceedSwitchAfterUnsavedCheck = async (target: AccountRecord, opts: UnsavedDecision): Promise<void> => {
    const probe = await probeProcessesForAction();
    if (probe.cancelled) return;
    const guard = analyzeRunningProcesses(probe.processes, probe.probeFailed);
    if (guard.kind === 'clear') {
      await executeSwitch(target, opts);
      return;
    }
    if (guard.kind === 'daemon-only') {
      await executeSwitch(target, {
        ...opts,
        restartDaemon: true,
        ignoreMissingRestartTargets: true,
        confirmProceed: (prompt) =>
          Promise.resolve(
            prompt.reason === 'running-processes' && prompt.processes !== undefined && hasOnlyDaemon(prompt.processes),
          ),
      });
      return;
    }
    ctx.setMode({
      kind: 'confirm-switch-running',
      target,
      processes: probe.processes,
      ...opts,
      probeFailed: probe.probeFailed,
    });
    ctx.draw();
  };

  const recheckSwitchRunning: TuiActions['recheckSwitchRunning'] = async (mode) => {
    await proceedSwitchAfterUnsavedCheck(mode.target, {
      autoSaveUnsaved: mode.autoSaveUnsaved,
      expectedActiveFingerprint: mode.expectedActiveFingerprint,
    });
  };

  const startSwitchFlow = async (target: AccountRecord): Promise<void> => {
    const { status } = ctx.getList();
    if (status.matchedAccount?.id === target.id) {
      if (status.tokenDrifted) {
        await executeSwitch(target, {
          expectedActiveFingerprint: status.credential?.payloadFingerprint ?? null,
        });
        return;
      }
      ctx.setBusy(true);
      ctx.setMode({ kind: 'working', label: t.switchPhase('checking') });
      ctx.draw();
      try {
        await ctx.refreshState();
        ctx.setMode({ kind: 'idle' });
        ctx.setToast('info', t.toastRefreshedStatus);
      } catch (err: unknown) {
        await reportActionFailure(err, 'Refresh failed.');
      } finally {
        ctx.setBusy(false);
      }
      return;
    }

    if (status.signedIn && status.unsaved && status.credential !== null) {
      ctx.setMode({
        kind: 'confirm-switch-unsaved',
        target,
        expectedActiveFingerprint: status.credential.payloadFingerprint,
        activeLabel: formatSessionIdentity(status.credential, t.currentSessionFallback),
        suggestedAlias: ctx.suggestedSaveAlias() ?? 'account',
      });
      ctx.draw();
      return;
    }

    await proceedSwitchAfterUnsavedCheck(target, {
      autoSaveUnsaved: false,
      expectedActiveFingerprint: status.credential?.payloadFingerprint ?? null,
    });
  };

  const openSaveInput = async (): Promise<void> => {
    ctx.setBusy(true);
    try {
      await ctx.refreshState();
    } catch (err: unknown) {
      await reportActionFailure(err, 'Refresh failed.');
      return;
    } finally {
      ctx.setBusy(false);
    }
    if (ctx.isClosed()) return;
    const list = ctx.getList();
    if (!list.status.signedIn || list.status.credential === null) {
      ctx.setToast('warn', t.toastNoActiveSessionSave);
      return;
    }
    const placeholder = list.status.matchedAccount?.alias ?? ctx.suggestedSaveAlias() ?? 'work';
    const identity = formatSessionIdentity(list.status.credential, t.activeSessionFallback);
    const display = list.status.credential.email !== null ? `<${identity}>` : identity;
    ctx.setMode({
      kind: 'input',
      purpose: 'save',
      expectedPayloadFingerprint: list.status.credential.payloadFingerprint,
      title: t.saveTitle(display),
      prompt: t.promptAlias,
      placeholder,
      value: '',
    });
    ctx.draw();
  };

  const submitInput = async (): Promise<void> => {
    const curMode = ctx.getMode();
    if (curMode.kind !== 'input') return;
    const rawValue = curMode.value.trim();
    const chosen = rawValue.length > 0 ? rawValue : curMode.placeholder;
    ctx.setBusy(true);
    ctx.setMode({ kind: 'working', label: t.workingSaving });
    ctx.ensureSpinner();
    ctx.draw();

    try {
      if (curMode.purpose === 'save') {
        const saved = await ctx.service.saveCurrentAccount({
          alias: chosen.length > 0 ? chosen : undefined,
          expectedPayloadFingerprint: curMode.expectedPayloadFingerprint,
        });
        ctx.setMode({ kind: 'idle' });
        ctx.clearSpinner();
        await ctx.refreshState(saved.account.id);
        const msg = t.toastSaved(saved.created, saved.account.alias);
        ctx.reportResult('ok', msg);
        ctx.triggerSettleHighlight(saved.account.id);
      } else if (curMode.purpose === 'rename') {
        if (rawValue.length === 0) {
          ctx.setMode({ kind: 'idle' });
          ctx.clearSpinner();
          ctx.setToast('info', t.toastRenameCancelled);
          return;
        }
        const renamed = await ctx.service.renameAccount(curMode.targetId, rawValue);
        ctx.setMode({ kind: 'idle' });
        ctx.clearSpinner();
        await ctx.refreshState(renamed.account.id);
        const message = t.toastRenamed(renamed.previousAlias, renamed.account.alias);
        ctx.reportResult('ok', message);
      } else if (curMode.purpose === 'add-alias') {
        const prepared = ctx.getPreparedAdd();
        if (prepared === null) {
          ctx.setMode({ kind: 'idle' });
          ctx.clearSpinner();
          return;
        }
        const saved = await ctx.service.completeAddAccount(prepared, {
          alias: chosen.length > 0 ? chosen : undefined,
          expectedPayloadFingerprint: curMode.expectedPayloadFingerprint,
        });
        ctx.setPreparedAdd(null);
        ctx.setMode({ kind: 'idle' });
        ctx.clearSpinner();
        await ctx.refreshState(saved.account.id);
        const msg = t.toastAdded(saved.account.alias);
        ctx.reportResult('ok', msg);
        ctx.triggerSettleHighlight(saved.account.id);
      }
    } catch (err: unknown) {
      if (isAliasInputError(err)) {
        ctx.setMode({ ...curMode, error: formatDiagnostic(err, '', locale) });
        return;
      }
      await reportActionFailure(err, 'Save failed.');
    } finally {
      ctx.setBusy(false);
      ctx.draw();
    }
  };

  const executeRemove = async (target: AccountRecord): Promise<void> => {
    ctx.setBusy(true);
    ctx.setMode({ kind: 'working', label: t.workingRemoving(target.alias) });
    ctx.ensureSpinner();
    ctx.draw();
    try {
      const removed = await ctx.service.removeAccount(target.id);
      ctx.setMode({ kind: 'idle' });
      ctx.clearSpinner();
      await ctx.refreshState();
      const note = removed.wasActive
        ? t.toastRemovedActive(removed.removed.alias)
        : t.toastRemoved(removed.removed.alias);
      ctx.reportResult('ok', note);
    } catch (err: unknown) {
      await reportActionFailure(err, 'Remove failed.');
    } finally {
      ctx.setBusy(false);
      ctx.draw();
    }
  };

  const cancelPendingAction = (): void => {
    if (probeInFlight) {
      probeCancelled = true;
    }
    guidedAdd.cancelPendingAdd();
  };

  return {
    executeSwitch,
    startSwitchFlow,
    recheckSwitchRunning,
    confirmSwitchUnsaved: proceedSwitchAfterUnsavedCheck,
    openSaveInput,
    startGuidedAdd: guidedAdd.startGuidedAdd,
    cancelGuidedAdd: guidedAdd.cancelGuidedAdd,
    isPreparingAdd: guidedAdd.isPreparingAdd,
    isProbingProcesses: () => probeInFlight,
    cancelPendingAction,
    awaitPendingAddCleanup: guidedAdd.awaitPendingAddCleanup,
    submitInput,
    executeRemove,
    stopPolling: guidedAdd.stopPolling,
  };
}
