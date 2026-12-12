import { defaultCommandRunner } from '../core/command-runner.ts';
import { sanitizeDiagnosticText } from '../core/guards.ts';
import type { RestartDesktopOptions, RestartDesktopResult, RunningProcessInfo } from '../types.ts';
import { detectRunningCodexProcesses } from './detector.ts';

const GRACEFUL_WAIT_MS = 5000;
const POLL_INTERVAL_MS = 250;
const RELAUNCH_TIMEOUT_MS = 4000;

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

export async function restartDesktopAppGracefully(
  runningProcesses: readonly RunningProcessInfo[],
  options: RestartDesktopOptions = {},
): Promise<RestartDesktopResult> {
  const appProcs = runningProcesses.filter((proc) => proc.kind === 'codex-app');
  if (appProcs.length === 0) {
    return { restarted: false, reason: 'Codex desktop app is not running.' };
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
      for (const proc of verified) {
        try {
          process.kill(proc.pid, 'SIGTERM');
        } catch {
          // Process may have already exited.
        }
      }
      exited = await waitForDesktopExit(detect, deadline);
    }
    if (!exited) {
      return {
        restarted: false,
        reason: 'Codex desktop app did not exit gracefully; skipped forced termination. Restart it manually.',
      };
    }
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
    const verified = await verifyMatchingAppPids(detect, appProcs, remainingBudgetMs(deadline));
    for (const proc of verified) {
      try {
        process.kill(proc.pid, 'SIGTERM');
      } catch {
        // Process may have already exited.
      }
    }
    const exited = await waitForDesktopExit(detect, deadline);
    if (!exited) {
      return {
        restarted: false,
        reason: 'Codex desktop app did not exit on SIGTERM; skipped forced termination. Restart it manually.',
      };
    }
    return { restarted: false, reason: 'Closed Codex desktop app gracefully; please reopen it.' };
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
      restarted: false,
      reason: 'Codex desktop app did not exit gracefully; skipped forced termination. Restart it manually.',
    };
  }
  return { restarted: false, reason: 'Closed Codex desktop app gracefully; please reopen it from Start Menu.' };
}
