import { defaultCommandRunner } from '../core/command-runner.ts';
import { CODEX_BIN, CODEX_HOME_ENV } from '../core/constants.ts';
import { sanitizeDiagnosticText } from '../core/guards.ts';
import type {
  RestartDaemonOptions,
  RestartDaemonResult,
  RestartDesktopOptions,
  RestartDesktopResult,
  RunningProcessInfo,
  StopProcessResult,
} from '../types.ts';
import { detectRunningCodexProcesses } from './detector.ts';

const GRACEFUL_WAIT_MS = 5000;
const POLL_INTERVAL_MS = 250;
const RELAUNCH_TIMEOUT_MS = 4000;
const DAEMON_RESTART_TIMEOUT_MS = 10_000;
const DAEMON_RESTART_ENV_RE =
  /^(PATH|HOME|USERPROFILE|SYSTEMROOT|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS)$/i;

type BoundedDetectFn = (options?: { readonly timeoutMs?: number }) => Promise<readonly RunningProcessInfo[]>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function remainingBudgetMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

async function safeDetect(detect: BoundedDetectFn, timeoutMs: number): Promise<readonly RunningProcessInfo[] | null> {
  if (timeoutMs <= 0) return null;
  try {
    return await detect({ timeoutMs });
  } catch {
    return null;
  }
}

async function waitForDesktopExit(detect: BoundedDetectFn, deadline: number): Promise<boolean> {
  while (true) {
    const remaining = remainingBudgetMs(deadline);
    if (remaining <= 0) return false;
    const running = await safeDetect(detect, remaining);
    if (running !== null && !running.some((proc) => proc.kind === 'codex-app')) {
      return true;
    }
    const sleepMs = Math.min(POLL_INTERVAL_MS, remainingBudgetMs(deadline));
    if (sleepMs <= 0) return false;
    await sleep(sleepMs);
  }
}

async function verifyMatchingAppPids(
  detect: BoundedDetectFn,
  candidates: readonly RunningProcessInfo[],
  timeoutMs: number,
): Promise<readonly RunningProcessInfo[]> {
  const live = await safeDetect(detect, timeoutMs);
  if (live === null) return [];
  const candidateByPid = new Map(candidates.map((proc) => [proc.pid, proc]));
  return live.filter((proc) => {
    if (proc.kind !== 'codex-app') return false;
    const expected = candidateByPid.get(proc.pid);
    if (expected === undefined || expected.command !== proc.command) return false;
    if (expected.startedAt !== undefined) {
      return proc.startedAt === expected.startedAt;
    }
    return true;
  });
}

function isMissingProcessError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === 'ESRCH';
}

function sendSigtermToVerifiedPids(verified: readonly RunningProcessInfo[]): string | null {
  for (const proc of verified) {
    try {
      process.kill(proc.pid, 'SIGTERM');
    } catch (err: unknown) {
      if (!isMissingProcessError(err)) {
        return sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'SIGTERM failed');
      }
    }
  }
  return null;
}

export async function stopDesktopAppGracefully(
  runningProcesses: readonly RunningProcessInfo[],
  options: RestartDesktopOptions = {},
): Promise<StopProcessResult> {
  const appProcs = runningProcesses.filter((proc) => proc.kind === 'codex-app');
  if (appProcs.length === 0) {
    return { stopped: false, reason: 'Codex desktop app is not running.' };
  }

  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const waitMs = Math.max(0, options.waitMs ?? GRACEFUL_WAIT_MS);
  const deadline = Date.now() + waitMs;
  const detect: BoundedDetectFn =
    options.detectProcesses ??
    ((detectOpts) => detectRunningCodexProcesses({ platform, runCommand, timeoutMs: detectOpts?.timeoutMs }));

  if (platform === 'darwin') {
    const quitBudget = remainingBudgetMs(deadline);
    if (quitBudget > 0) {
      await runCommand('osascript', ['-e', 'tell application "Codex" to quit'], {
        timeoutMs: quitBudget,
      }).catch(() => undefined);
    }
    const phase1Deadline = Math.min(deadline, Date.now() + Math.ceil(remainingBudgetMs(deadline) * 0.6));
    let exited = await waitForDesktopExit(detect, phase1Deadline);
    if (!exited && remainingBudgetMs(deadline) > 0) {
      const verified = await verifyMatchingAppPids(detect, appProcs, remainingBudgetMs(deadline));
      const signalError = sendSigtermToVerifiedPids(verified);
      if (signalError !== null) {
        return {
          stopped: false,
          reason: `Could not signal Codex desktop app (${signalError}). Restart it manually.`,
        };
      }
      exited = await waitForDesktopExit(detect, deadline);
    }
    if (!exited) {
      return {
        stopped: false,
        reason: 'Codex desktop app did not exit gracefully; skipped forced termination. Restart it manually.',
      };
    }
    return { stopped: true };
  }

  if (platform === 'linux') {
    const verified = await verifyMatchingAppPids(detect, appProcs, remainingBudgetMs(deadline));
    const signalError = sendSigtermToVerifiedPids(verified);
    if (signalError !== null) {
      return {
        stopped: false,
        reason: `Could not signal Codex desktop app (${signalError}). Restart it manually.`,
      };
    }
    const exited = await waitForDesktopExit(detect, deadline);
    if (!exited) {
      return {
        stopped: false,
        reason: 'Codex desktop app did not exit on SIGTERM; skipped forced termination. Restart it manually.',
      };
    }
    return { stopped: true };
  }

  const verifiedWin = await verifyMatchingAppPids(detect, appProcs, remainingBudgetMs(deadline));
  for (const proc of verifiedWin) {
    if (!Number.isInteger(proc.pid) || proc.pid <= 0) continue;
    const closeBudget = remainingBudgetMs(deadline);
    if (closeBudget <= 0) break;
    await runCommand(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$p = Get-Process -Id ${proc.pid} -ErrorAction SilentlyContinue; if ($null -ne $p) { $null = $p.CloseMainWindow() }`,
      ],
      { timeoutMs: closeBudget },
    ).catch(() => undefined);
  }
  const exited = await waitForDesktopExit(detect, deadline);
  if (!exited) {
    return {
      stopped: false,
      reason: 'Codex desktop app did not exit gracefully; skipped forced termination. Restart it manually.',
    };
  }
  return { stopped: true };
}

export async function relaunchDesktopApp(options: RestartDesktopOptions = {}): Promise<RestartDesktopResult> {
  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? defaultCommandRunner;
  if (platform === 'darwin') {
    try {
      const relaunch = await runCommand('open', ['-a', 'Codex'], { timeoutMs: RELAUNCH_TIMEOUT_MS });
      if (relaunch.code !== 0) {
        const detail = sanitizeDiagnosticText(relaunch.stderr, `exit ${relaunch.code}`);
        return { restarted: false, reason: `Failed to relaunch Codex: ${detail}` };
      }
      return { restarted: true, reason: 'Gracefully restarted Codex desktop app.' };
    } catch (err: unknown) {
      const detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'relaunch failed');
      return { restarted: false, reason: `Failed to relaunch Codex: ${detail}` };
    }
  }
  if (platform === 'linux') {
    return { restarted: false, reason: 'Closed Codex desktop app gracefully; please reopen it.' };
  }
  return { restarted: false, reason: 'Closed Codex desktop app gracefully; please reopen it from Start Menu.' };
}

export async function restartDesktopAppGracefully(
  runningProcesses: readonly RunningProcessInfo[],
  options: RestartDesktopOptions = {},
): Promise<RestartDesktopResult> {
  const stopped = await stopDesktopAppGracefully(runningProcesses, options);
  if (!stopped.stopped) {
    return {
      restarted: false,
      reason: stopped.reason ?? 'Codex desktop app did not exit gracefully.',
    };
  }
  return relaunchDesktopApp(options);
}

function buildDaemonRestartEnv(env: NodeJS.ProcessEnv, codexHome: string): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { [CODEX_HOME_ENV]: codexHome };
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && DAEMON_RESTART_ENV_RE.test(key)) {
      childEnv[key] = value;
    }
  }
  return childEnv;
}

async function runDaemonSubcommand(
  action: 'stop' | 'start' | 'restart',
  options: RestartDaemonOptions,
): Promise<{ readonly ok: boolean; readonly detail?: string }> {
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const timeoutMs = Math.max(1, options.timeoutMs ?? DAEMON_RESTART_TIMEOUT_MS);
  const env = buildDaemonRestartEnv(options.env ?? process.env, options.codexHome);
  try {
    const res = await runCommand(CODEX_BIN, ['app-server', 'daemon', action], { timeoutMs, env });
    if (res.code !== 0) {
      const output = res.stderr.trim().length > 0 ? res.stderr : res.stdout;
      return { ok: false, detail: sanitizeDiagnosticText(output, `exit ${res.code}`) };
    }
    return { ok: true };
  } catch (err: unknown) {
    return {
      ok: false,
      detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), `${action} failed`),
    };
  }
}

async function waitForDaemonExit(
  detect: BoundedDetectFn,
  candidates: readonly RunningProcessInfo[],
  deadline: number,
): Promise<boolean> {
  const candidateByPid = new Map(candidates.map((proc) => [proc.pid, proc]));
  while (true) {
    const remaining = remainingBudgetMs(deadline);
    if (remaining <= 0) return false;
    const running = await safeDetect(detect, remaining);
    if (running !== null) {
      const stillAlive = running.some((proc) => {
        if (proc.kind !== 'codex-daemon') return false;
        const expected = candidateByPid.get(proc.pid);
        if (expected === undefined || expected.command !== proc.command) return false;
        return expected.startedAt === undefined || proc.startedAt === expected.startedAt;
      });
      if (!stillAlive) return true;
    }
    const sleepMs = Math.min(POLL_INTERVAL_MS, remainingBudgetMs(deadline));
    if (sleepMs <= 0) return false;
    await sleep(sleepMs);
  }
}

export async function stopCodexDaemon(
  runningProcesses: readonly RunningProcessInfo[],
  options: RestartDaemonOptions,
): Promise<StopProcessResult> {
  const daemonProcs = runningProcesses.filter((proc) => proc.kind === 'codex-daemon');
  if (daemonProcs.length === 0) {
    return { stopped: false, reason: 'Codex daemon is not running.' };
  }
  const res = await runDaemonSubcommand('stop', options);
  if (!res.ok) {
    return { stopped: false, reason: `Failed to stop Codex daemon (${res.detail ?? 'stop failed'}).` };
  }
  const platform = options.platform ?? process.platform;
  if (platform === 'win32' && options.detectProcesses === undefined) {
    return { stopped: true };
  }
  const waitMs = Math.max(0, options.waitMs ?? GRACEFUL_WAIT_MS);
  if (waitMs === 0) return { stopped: true };
  const detect: BoundedDetectFn =
    options.detectProcesses ??
    ((detectOpts) =>
      detectRunningCodexProcesses({
        platform,
        runCommand: options.runCommand,
        timeoutMs: detectOpts?.timeoutMs,
      }));
  const exited = await waitForDaemonExit(detect, daemonProcs, Date.now() + waitMs);
  if (!exited) {
    return {
      stopped: false,
      reason: 'Codex daemon did not exit after stop; skipped forced termination.',
    };
  }
  return { stopped: true };
}

export async function startCodexDaemon(options: RestartDaemonOptions): Promise<RestartDaemonResult> {
  const res = await runDaemonSubcommand('start', options);
  if (!res.ok) {
    return { restarted: false, reason: `Failed to start Codex daemon (${res.detail ?? 'start failed'}).` };
  }
  return { restarted: true, reason: 'Restarted Codex daemon.' };
}

export async function restartCodexDaemon(
  runningProcesses: readonly RunningProcessInfo[],
  options: RestartDaemonOptions,
): Promise<RestartDaemonResult> {
  if (!runningProcesses.some((proc) => proc.kind === 'codex-daemon')) {
    return { restarted: false, reason: 'Codex daemon is not running.' };
  }
  const res = await runDaemonSubcommand('restart', options);
  if (!res.ok) {
    return { restarted: false, reason: `Failed to restart Codex daemon (${res.detail ?? 'restart failed'}).` };
  }
  return { restarted: true, reason: 'Restarted Codex daemon.' };
}
