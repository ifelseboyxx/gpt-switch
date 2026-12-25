import { sanitizeDiagnosticText } from '../core/guards.ts';
import { relaunchDesktopApp, startCodexDaemon, stopCodexDaemon, stopDesktopAppGracefully } from '../process/restart.ts';
import type { RunningProcessInfo, SwitchAccountOptions, SwitchAccountResult, SwitcherServiceDeps } from '../types.ts';
import { AccountError, withUnrecoveredProcesses } from './account-error.ts';
import { isRestartRequested } from './guards.ts';

export type LifecycleTarget = 'app' | 'daemon';

export interface TargetStopState {
  readonly mode: 'skip' | 'stopped' | 'legacy' | 'failed';
  readonly reason?: string;
}

export interface PreWriteStopState {
  readonly stoppedAny: boolean;
  readonly app: TargetStopState;
  readonly daemon: TargetStopState;
}

export interface TargetRestartOutcome {
  readonly restarted: boolean;
  readonly reason?: string;
}

export interface PostCommitStartOutcome {
  readonly app: TargetRestartOutcome;
  readonly daemon: TargetRestartOutcome;
}

export interface ProcessLifecycleController {
  stopBeforeWrite(
    running: readonly RunningProcessInfo[] | null,
    options: SwitchAccountOptions,
  ): Promise<PreWriteStopState>;
  startAfterCommit(
    stopState: PreWriteStopState,
    running: readonly RunningProcessInfo[] | null,
    options: SwitchAccountOptions,
  ): Promise<PostCommitStartOutcome>;
  recoverStopped(stopState: PreWriteStopState, options: SwitchAccountOptions): Promise<readonly LifecycleTarget[]>;
}

function stopErrorMessage(target: LifecycleTarget, detail: string): string {
  if (target === 'app') {
    return `Failed to stop Codex.app before switching (${detail}). Close Codex.app manually and retry, or pass --force.`;
  }
  return `Failed to stop Codex daemon before switching (${detail}). Stop it manually and retry, or pass --force.`;
}

export function createProcessLifecycle(
  deps: Pick<
    SwitcherServiceDeps,
    'stopDesktopApp' | 'relaunchDesktopApp' | 'stopDaemon' | 'startDaemon' | 'restartDesktopApp' | 'restartDaemon'
  >,
  platform: NodeJS.Platform,
  codexHome: string,
  env: NodeJS.ProcessEnv,
): ProcessLifecycleController {
  const legacyApp =
    deps.restartDesktopApp !== undefined && deps.stopDesktopApp === undefined && deps.relaunchDesktopApp === undefined;
  const legacyDaemon =
    deps.restartDaemon !== undefined && deps.stopDaemon === undefined && deps.startDaemon === undefined;

  const stopDesktop =
    deps.stopDesktopApp ?? ((procs: readonly RunningProcessInfo[]) => stopDesktopAppGracefully(procs, { platform }));
  const relaunchDesktop = deps.relaunchDesktopApp ?? (() => relaunchDesktopApp({ platform }));
  const stopDaemonFn =
    deps.stopDaemon ?? ((procs: readonly RunningProcessInfo[]) => stopCodexDaemon(procs, { codexHome, platform, env }));
  const startDaemonFn = deps.startDaemon ?? (() => startCodexDaemon({ codexHome, env }));

  const stopTarget = async (
    target: LifecycleTarget,
    running: readonly RunningProcessInfo[] | null,
    options: SwitchAccountOptions,
  ): Promise<TargetStopState> => {
    const desktop = target === 'app';
    const policy = desktop ? options.restartApp : options.restartDaemon;
    if (!isRestartRequested(policy) || running === null) return { mode: 'skip' };
    if (!running.some((p) => p.kind === `codex-${target}`)) {
      if (policy === 'if-running' || options.ignoreMissingRestartTargets === true) return { mode: 'skip' };
      return {
        mode: 'failed',
        reason: desktop ? 'No running desktop app detected. Open Codex manually.' : 'No running Codex daemon detected.',
      };
    }
    if (desktop ? legacyApp : legacyDaemon) {
      return { mode: 'legacy' };
    }

    const fallback = desktop ? 'Failed to stop Codex desktop app.' : 'Failed to stop Codex daemon.';
    options.onPhase?.(desktop ? 'stopping-app' : 'stopping-daemon');
    let detail: string | null = null;
    try {
      const res = await (desktop ? stopDesktop(running) : stopDaemonFn(running));
      if (res.stopped) return { mode: 'stopped' };
      detail = sanitizeDiagnosticText(res.reason ?? '', fallback);
    } catch (err: unknown) {
      detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), fallback);
    }
    if (options.force !== true) {
      throw new AccountError({ code: 'process-stop-failed', target, detail }, stopErrorMessage(target, detail));
    }
    return { mode: 'failed', reason: detail };
  };

  const finishTarget = async (
    target: LifecycleTarget,
    state: TargetStopState,
    running: readonly RunningProcessInfo[] | null,
    options: SwitchAccountOptions,
  ): Promise<TargetRestartOutcome> => {
    if (state.mode === 'skip') return { restarted: false };
    if (state.mode === 'failed') {
      return state.reason !== undefined ? { restarted: false, reason: state.reason } : { restarted: false };
    }
    const desktop = target === 'app';
    const fallback = desktop ? 'Restart Codex manually.' : 'Daemon restart failed.';
    options.onPhase?.(desktop ? 'restarting-app' : 'restarting-daemon');
    try {
      const res =
        state.mode === 'legacy'
          ? await (desktop ? deps.restartDesktopApp!(running ?? []) : deps.restartDaemon!(running ?? []))
          : await (desktop ? relaunchDesktop() : startDaemonFn());
      if (res.restarted) return { restarted: true };
      return { restarted: false, reason: sanitizeDiagnosticText(res.reason ?? '', fallback) };
    } catch (err: unknown) {
      return {
        restarted: false,
        reason: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), fallback),
      };
    }
  };

  const recoverStopped = async (
    stopState: PreWriteStopState,
    options: SwitchAccountOptions,
  ): Promise<readonly LifecycleTarget[]> => {
    const unrecovered: LifecycleTarget[] = [];
    if (stopState.daemon.mode === 'stopped') {
      const daemonOutcome = await finishTarget('daemon', stopState.daemon, null, options);
      if (!daemonOutcome.restarted) unrecovered.push('daemon');
    }
    if (stopState.app.mode === 'stopped') {
      const appOutcome = await finishTarget('app', stopState.app, null, options);
      if (!appOutcome.restarted) unrecovered.push('app');
    }
    return unrecovered;
  };

  return {
    async stopBeforeWrite(
      running: readonly RunningProcessInfo[] | null,
      options: SwitchAccountOptions,
    ): Promise<PreWriteStopState> {
      const app = await stopTarget('app', running, options);
      let daemon: TargetStopState;
      try {
        daemon = await stopTarget('daemon', running, options);
      } catch (err: unknown) {
        if (app.mode === 'stopped') {
          const unrecovered = await recoverStopped({ stoppedAny: true, app, daemon: { mode: 'skip' } }, options);
          throw withUnrecoveredProcesses(err, unrecovered);
        }
        throw err;
      }
      return {
        stoppedAny: app.mode === 'stopped' || daemon.mode === 'stopped',
        app,
        daemon,
      };
    },

    async startAfterCommit(
      stopState: PreWriteStopState,
      running: readonly RunningProcessInfo[] | null,
      options: SwitchAccountOptions,
    ): Promise<PostCommitStartOutcome> {
      const daemon = await finishTarget('daemon', stopState.daemon, running, options);
      const app = await finishTarget('app', stopState.app, running, options);
      return { app, daemon };
    },

    recoverStopped,
  };
}

export async function runWithStopRecovery<T>(
  lifecycle: ProcessLifecycleController,
  stopState: PreWriteStopState,
  options: SwitchAccountOptions,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (err: unknown) {
    if (stopState.stoppedAny) {
      const unrecovered = await lifecycle.recoverStopped(stopState, options);
      throw withUnrecoveredProcesses(err, unrecovered);
    }
    throw err;
  }
}

export function buildSwitchRestartFields(
  running: readonly RunningProcessInfo[] | null,
  outcomes: PostCommitStartOutcome,
): Pick<
  SwitchAccountResult,
  | 'runningProcesses'
  | 'processProbeFailed'
  | 'appRestarted'
  | 'appRestartReason'
  | 'daemonRestarted'
  | 'daemonRestartReason'
> {
  return {
    runningProcesses: running ?? [],
    ...(running === null ? { processProbeFailed: true as const } : {}),
    appRestarted: outcomes.app.restarted,
    ...(outcomes.app.reason !== undefined ? { appRestartReason: outcomes.app.reason } : {}),
    daemonRestarted: outcomes.daemon.restarted,
    ...(outcomes.daemon.reason !== undefined ? { daemonRestartReason: outcomes.daemon.reason } : {}),
  };
}
