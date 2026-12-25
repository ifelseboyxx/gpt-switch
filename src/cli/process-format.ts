import type { CliLocale, RunningProcessInfo } from '../types.ts';
import type { TuiMessages } from './i18n.ts';

export interface ProcessOutcomeLike {
  readonly runningProcesses?: readonly RunningProcessInfo[];
  readonly processProbeFailed?: true;
  readonly appRestarted?: boolean;
  readonly appRestartReason?: string;
  readonly daemonRestarted?: boolean;
  readonly daemonRestartReason?: string;
}

export const DAEMON_RESTART_COMMAND = 'codex app-server daemon restart';

export function formatIdeProcessLabel(host: string | undefined, locale: CliLocale): string {
  if (locale === 'zh') {
    return host !== undefined && host.length > 0 ? `${host} Codex 插件` : 'Codex IDE 插件';
  }
  return host !== undefined && host.length > 0 ? `${host} Codex` : 'Codex IDE';
}

function processLabelFromMessages(
  proc: Pick<RunningProcessInfo, 'kind' | 'host'>,
  t: Pick<TuiMessages, 'ideLabel'>,
): string {
  switch (proc.kind) {
    case 'codex-app':
      return 'Codex.app';
    case 'codex-daemon':
      return 'Codex daemon';
    case 'codex-ide':
      return t.ideLabel(proc.host);
    case 'codex-cli':
      return 'Codex CLI';
  }
}

const SUMMARY_KIND_ORDER: readonly RunningProcessInfo['kind'][] = [
  'codex-app',
  'codex-daemon',
  'codex-ide',
  'codex-cli',
];

export function formatProcessSummary(
  procs: readonly RunningProcessInfo[],
  t: Pick<TuiMessages, 'processJoin' | 'processProbeUnknown' | 'ideLabel'>,
  probeFailed?: boolean,
): string {
  if (probeFailed === true) return t.processProbeUnknown;
  if (procs.length === 0) return '';
  const labels: string[] = [];
  const pushUnique = (label: string): void => {
    if (!labels.includes(label)) labels.push(label);
  };
  for (const kind of SUMMARY_KIND_ORDER) {
    for (const proc of procs) {
      if (proc.kind === kind) pushUnique(processLabelFromMessages(proc, t));
    }
  }
  for (const proc of procs) {
    pushUnique(processLabelFromMessages(proc, t));
  }
  return t.processJoin(labels);
}

export function formatProcessDetails(
  procs: readonly RunningProcessInfo[],
  t: Pick<TuiMessages, 'processProbeUnknown' | 'ideLabel'>,
  probeFailed?: boolean,
): string {
  if (probeFailed === true) return t.processProbeUnknown;
  if (procs.length === 0) return 'Codex CLI';
  return procs.map((proc) => `${processLabelFromMessages(proc, t)} (pid ${proc.pid})`).join(', ');
}

export function formatAppRestartReason(
  reason: string,
  processes: readonly RunningProcessInfo[],
  locale: CliLocale,
): string {
  if (locale === 'en') return reason;
  if (!processes.some((p) => p.kind === 'codex-app')) {
    return '未检测到正在运行的 Codex 桌面端，请手动打开。';
  }
  return `请手动重启 Codex 桌面端。系统提示：${reason}`;
}

export function formatDaemonRestartReason(reason: string, locale: CliLocale): string {
  if (/^no running/i.test(reason)) {
    return locale === 'en' ? reason : '未检测到正在运行的 Codex daemon。';
  }
  if (locale === 'en') return `Run "${DAEMON_RESTART_COMMAND}". ${reason}`;
  return `请执行 "${DAEMON_RESTART_COMMAND}"。系统提示：${reason}`;
}

export function formatPendingRestart(result: ProcessOutcomeLike, locale: CliLocale): string | null {
  if (result.processProbeFailed) {
    return locale === 'zh'
      ? '无法确认进程状态。请退出并重新打开运行中的 Codex 会话并重启 daemon。'
      : 'Could not check processes. Exit and reopen any running Codex sessions and restart the daemon.';
  }
  const desktopHandled = result.appRestarted === true || result.appRestartReason !== undefined;
  const daemonHandled = result.daemonRestarted === true || result.daemonRestartReason !== undefined;
  const remaining = (result.runningProcesses ?? []).filter(
    (p) => (!desktopHandled || p.kind !== 'codex-app') && (!daemonHandled || p.kind !== 'codex-daemon'),
  );
  if (remaining.length === 0) return null;
  const hasDaemon = remaining.some((p) => p.kind === 'codex-daemon');
  const foreground = remaining.filter((p) => p.kind !== 'codex-daemon');
  if (foreground.length === 0) {
    return locale === 'zh'
      ? `Codex daemon 仍在运行，请执行 "${DAEMON_RESTART_COMMAND}"。`
      : `Codex daemon is still running. Run "${DAEMON_RESTART_COMMAND}".`;
  }
  const join = (labels: readonly string[]): string =>
    labels.length <= 1
      ? (labels[0] ?? '')
      : locale === 'zh'
        ? `${labels.slice(0, -1).join('、')} 与 ${labels[labels.length - 1] ?? ''}`
        : `${labels.slice(0, -1).join(', ')} & ${labels[labels.length - 1] ?? ''}`;
  const label = formatProcessSummary(foreground, {
    processJoin: join,
    processProbeUnknown: locale === 'zh' ? '无法确认 Codex 进程状态' : 'Codex process status unknown',
    ideLabel: (host) => formatIdeProcessLabel(host, locale),
  });
  if (!hasDaemon) {
    return locale === 'zh'
      ? `请立即退出并重新打开 ${label}，避免旧会话刷新令牌覆盖新登录。`
      : `Exit and reopen ${label}; old sessions may overwrite the new login on token refresh.`;
  }
  return locale === 'zh'
    ? `请立即退出并重新打开 ${label}，并执行 "${DAEMON_RESTART_COMMAND}"，避免旧会话刷新令牌覆盖新登录。`
    : `Exit and reopen ${label}, and run "${DAEMON_RESTART_COMMAND}"; old sessions may overwrite the new login on token refresh.`;
}
