import type { CodexProcessKind, ProcessRestartPolicy, RunningProcessInfo } from '../types.ts';

export const DEFAULT_DAEMON_RESTART_POLICY: ProcessRestartPolicy = 'if-running';

export type ProcessGuardState =
  | { readonly kind: 'clear' }
  | { readonly kind: 'probe-failed' }
  | { readonly kind: 'daemon-only'; readonly processes: readonly RunningProcessInfo[] }
  | {
      readonly kind: 'restartable-only';
      readonly processes: readonly RunningProcessInfo[];
      readonly hasApp: boolean;
      readonly hasDaemon: boolean;
    }
  | {
      readonly kind: 'blocked-sessions';
      readonly processes: readonly RunningProcessInfo[];
      readonly blocking: readonly RunningProcessInfo[];
      readonly hasApp: boolean;
      readonly hasDaemon: boolean;
    };

export function isBlockingSessionKind(kind: CodexProcessKind): boolean {
  switch (kind) {
    case 'codex-cli':
    case 'codex-ide':
      return true;
    case 'codex-app':
    case 'codex-daemon':
      return false;
    default: {
      const unreachable: never = kind;
      return Boolean(unreachable);
    }
  }
}

export function hasOnlyDaemon(processes: readonly RunningProcessInfo[]): boolean {
  return processes.length > 0 && processes.every((p) => p.kind === 'codex-daemon');
}

export function analyzeRunningProcesses(
  processes: readonly RunningProcessInfo[],
  probeFailed: boolean = false,
): ProcessGuardState {
  if (probeFailed) return { kind: 'probe-failed' };
  if (processes.length === 0) return { kind: 'clear' };
  let hasApp = false;
  let hasDaemon = false;
  const blocking: RunningProcessInfo[] = [];
  for (const proc of processes) {
    switch (proc.kind) {
      case 'codex-app':
        hasApp = true;
        break;
      case 'codex-daemon':
        hasDaemon = true;
        break;
      case 'codex-cli':
      case 'codex-ide':
        blocking.push(proc);
        break;
      default: {
        const unreachable: never = proc.kind;
        if (unreachable !== undefined) blocking.push(proc);
        break;
      }
    }
  }
  if (blocking.length > 0) {
    return { kind: 'blocked-sessions', processes, blocking, hasApp, hasDaemon };
  }
  if (hasDaemon && !hasApp) {
    return { kind: 'daemon-only', processes };
  }
  return { kind: 'restartable-only', processes, hasApp, hasDaemon };
}

export function formatProcessIdentifier(proc: RunningProcessInfo): string {
  if (proc.kind === 'codex-ide' && proc.host !== undefined && proc.host.length > 0) {
    return `codex-ide [${proc.host}] (pid ${proc.pid})`;
  }
  return `${proc.kind} (pid ${proc.pid})`;
}
