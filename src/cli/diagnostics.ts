import { APP_NAME, MAX_ALIAS_LENGTH } from '../core/constants.ts';
import { AliasValidationError, sanitizeDiagnosticText } from '../core/guards.ts';
import { AccountError } from '../service/account-error.ts';
import type { CliLocale } from '../types.ts';

const DIAGNOSTIC_MAX_CHARS = 320;

function chineseAliasMessage(reason: AliasValidationError['reason']): string {
  switch (reason) {
    case 'empty':
      return '别名不能为空。';
    case 'length':
      return `别名不能超过 ${MAX_ALIAS_LENGTH} 个字符。`;
    case 'characters':
      return '别名须以英文字母或数字开头，只能包含英文字母、数字和 . _ @ + - 这五种符号。';
  }
}

function chineseAccountMessage(error: AccountError): string {
  const { issue } = error;
  switch (issue.code) {
    case 'backup-missing':
      return `找不到「${issue.alias}」的备份。请先运行 codex login 登录该账号，再运行 ${APP_NAME} save。`;
    case 'backup-stale':
      return `「${issue.alias}」的备份缺失或与当前会话不一致。请先用 ${APP_NAME} current 确认账号，再运行 ${APP_NAME} save。`;
    case 'backup-fingerprint':
      return `「${issue.alias}」的备份指纹与账号记录不一致。请运行 ${APP_NAME} doctor 检查。`;
    case 'backup-identity':
      return `无法核实「${issue.alias}」的账号身份。请运行 ${APP_NAME} doctor 检查备份与账号记录。`;
    case 'backup-verification':
      return `「${issue.alias}」的备份写入后校验失败。请检查系统钥匙串，确认当前账号后重新运行 ${APP_NAME} save。`;
    case 'credential-verification':
      return `切换到「${issue.alias}」时凭据校验失败。请运行 ${APP_NAME} current 确认当前账号。`;
    case 'session-changed':
      return `当前会话已变更。请运行 ${APP_NAME} current 确认账号后重试。`;
    case 'rollback-failed': {
      const action = issue.sessionChanged ? '会话已变更，已停止回滚' : '回滚失败';
      const cause =
        error.cause instanceof AccountError && error.cause.issue.code === 'credential-verification'
          ? `切换到「${error.cause.issue.alias}」时凭据校验失败。`
          : formatDiagnostic(error.cause, '操作失败', 'zh');
      const detail = issue.sessionChanged || !issue.detail ? '' : ` 回滚时出错：${issue.detail}`;
      return `${action}。请运行 ${APP_NAME} current 确认账号，并用 ${APP_NAME} doctor 检查。${cause}${detail}`;
    }
    case 'index-failed':
      return `账号索引保存失败。请运行 ${APP_NAME} current 确认当前账号。系统提示：${formatDiagnostic(error.cause, '原因未知', 'zh')}`;
    case 'alias-conflict':
      return `别名「${issue.alias}」已被其他账号使用，请换一个别名。`;
    case 'alias-exhausted':
      return '无法自动生成可用别名。请用 --alias 指定其他别名。';
    case 'account-missing': {
      const hint = issue.suggestion === undefined ? '' : `你要找的是「${issue.suggestion}」吗？`;
      return `找不到账号「${issue.query}」。${hint}请运行 ${APP_NAME} list 查看已保存的账号。`;
    }
    case 'ambiguous-email':
      return `有 ${issue.count} 个已保存账号共用邮箱「${issue.query.trim()}」。请运行 ${APP_NAME} list 并使用别名或显式账号 ID。`;
    case 'no-previous':
      return `没有可切回的上一个账号。请运行 ${APP_NAME} list 查看已保存的账号。`;
    case 'no-session':
      return `未检测到活跃 Codex 会话。请先运行 codex login 登录，再运行 ${APP_NAME} save。`;
    case 'ephemeral-store':
      return 'Codex 当前凭据模式为 ephemeral（仅存于进程内存），无法在外部读取或切换。请在 config.toml 中将 cli_auth_credentials_store 改为 "keyring"、"auto" 或 "file"。';
    case 'unsupported-store':
      return '当前平台的 Codex 凭据存储模式不受外部直接管理支持。请在 config.toml 中将 cli_auth_credentials_store 改为 "file"（或 "auto"）后重试。';
    case 'process-probe':
      return `无法确认 Codex 是否正在运行。请先关闭相关进程再重试。系统提示：${issue.detail}`;
    case 'process-running':
      if (issue.canRestartDaemon === true) {
        return `请先关闭正在运行的 Codex 进程（${issue.detail}）再重试，或使用 --restart-daemon 先停再切并重启后台 daemon。`;
      }
      if (issue.daemonOptOut === true) {
        return `请先关闭正在运行的 Codex 进程（${issue.detail}）再重试，或移除 --no-restart-daemon / 使用 --force 覆盖。`;
      }
      return `请先关闭正在运行的 Codex 进程（${issue.detail}）再重试，或使用 --force 覆盖。`;
    case 'process-stop-failed':
      return issue.target === 'app'
        ? `切换前无法停止 Codex.app（${issue.detail}）。请先手动关闭 Codex.app 后重试，或使用 --force。`
        : `切换前无法停止 Codex daemon（${issue.detail}）。请先手动停止后再重试，或使用 --force。`;
    case 'unsaved':
      return `当前会话（${issue.detail}）尚未保存。请先运行 ${APP_NAME} save。`;
    case 'probe-cancelled':
      return '无法确认 Codex 是否正在运行，已取消操作。';
    case 'running-cancelled':
      return 'Codex 仍在运行，已取消操作。';
    case 'quota-unavailable':
      return '无法核实额度，请在新开的 Codex 中输入 /status。';
    case 'unsaved-cancelled':
      return `当前会话尚未保存，已取消操作。请先运行 ${APP_NAME} save。`;
  }
}

export function isAliasInputError(err: unknown): boolean {
  return err instanceof AliasValidationError || (err instanceof AccountError && err.issue.code === 'alias-conflict');
}

function chineseUnrecoveredSuffix(unrecovered: readonly ('app' | 'daemon')[]): string {
  const hasApp = unrecovered.includes('app');
  const hasDaemon = unrecovered.includes('daemon');
  if (hasApp && hasDaemon) {
    return ' Codex.app 与 Codex daemon 已停止且未能自动恢复，请手动重开并执行 "codex app-server daemon restart"。';
  }
  if (hasApp) {
    return ' Codex.app 已关闭且无法自动重开，请手动重新打开。';
  }
  return ' Codex daemon 已停止且未能自动重拉，请执行 "codex app-server daemon restart"。';
}

export function formatDiagnostic(err: unknown, fallback: string, locale: CliLocale): string {
  let message = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  if (locale === 'zh') {
    if (err instanceof AccountError) {
      message = chineseAccountMessage(err);
      if (err.unrecoveredProcesses !== undefined && err.unrecoveredProcesses.length > 0) {
        message += chineseUnrecoveredSuffix(err.unrecoveredProcesses);
      }
    }
    if (err instanceof AliasValidationError) message = chineseAliasMessage(err.reason);
  }
  return sanitizeDiagnosticText(message, fallback, DIAGNOSTIC_MAX_CHARS);
}
