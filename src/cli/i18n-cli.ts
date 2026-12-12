import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import type { CliLocale, CodexActiveLocation, CodexStoreMode, SwitchGuardPrompt } from '../types.ts';
import { formatActiveLocationLabel } from './i18n.ts';
import { GLYPH, padEndVisible } from './ui-tokens.ts';

function formatHelpRows(rows: readonly (readonly [string, string])[], colWidth: number): string[] {
  return rows.map(([left, right]) => `  ${padEndVisible(left, colWidth)}  ${right}`);
}

export interface CliMessages {
  readonly helpText: string;
  readonly noActiveSession: (mode: CodexStoreMode) => string;
  readonly unknownAccount: string;
  readonly currentSessionFallback: string;
  readonly noneAccount: string;
  readonly tagRefreshedOnSwitch: string;
  readonly tagVaulted: string;
  readonly tagUnsaved: string;
  readonly storeLine: (mode: CodexStoreMode, location: CodexActiveLocation) => string;
  readonly saveHint: string;
  readonly emptyNoAccounts: string;
  readonly emptyActiveHint: (identity: string) => string;
  readonly emptySignInHint: string;
  readonly colAlias: string;
  readonly colIdentity: string;
  readonly colAuth: string;
  readonly colLastSwitched: string;
  readonly listUnsavedWarn: (identity: string) => string;
  readonly saveResult: (created: boolean, identity: string) => string;
  readonly switchAlreadyUsing: (targetLabel: string, synced: boolean) => string;
  readonly switchDone: (fromLabel: string, targetLabel: string, location: CodexActiveLocation) => string;
  readonly switchAutoSavedUnsaved: (alias: string) => string;
  readonly switchAutoSyncedPrev: (alias: string) => string;
  readonly switchRestartedApp: string;
  readonly switchRunningProcs: (kinds: string) => string;
  readonly renameResult: (fromAlias: string, toAlias: string) => string;
  readonly removeResult: (label: string) => string;
  readonly removeKeptActive: string;
  readonly logoutNoSession: string;
  readonly logoutCleared: string;
  readonly logoutAutoSynced: (alias: string) => string;
  readonly doctorCodexHome: (home: string) => string;
  readonly doctorStoreMode: (mode: CodexStoreMode) => string;
  readonly doctorSwitchHome: (home: string) => string;
  readonly doctorSubtitle: string;
  readonly doctorHealthy: string;
  readonly doctorIssues: string;
  readonly guardPromptMessage: (prompt: SwitchGuardPrompt) => string;
  readonly promptContinueAnyway: string;
  readonly errMissingTargetUse: string;
  readonly errUsageRename: string;
  readonly errUsageRemove: string;
  readonly errRemoveJsonRequiresForce: string;
  readonly promptSaveUnsavedSwitch: (identity: string) => string;
  readonly promptDiscardUnsavedSwitch: string;
  readonly switchCancelled: string;
  readonly promptConfirmRemove: (label: string) => string;
  readonly removalCancelled: string;
  readonly errAddRequiresTty: string;
  readonly addAutoSaved: (alias: string) => string;
  readonly addBackedUp: (alias: string) => string;
  readonly addTitle: string;
  readonly addSubtitle: string;
  readonly addInstruction: string;
  readonly addWaitingSpinner: string;
  readonly addSameAccountSpinner: (identity: string) => string;
  readonly addCancelledRestored: string;
  readonly addCancelledUnsaved: string;
  readonly addCancelledKept: string;
  readonly addRestoreUnconfirmed: string;
  readonly addCancelled: string;
  readonly addDetected: (identity: string) => string;
  readonly addAliasPrompt: (suggested: string) => string;
}

const EN_USAGE_ROWS: readonly (readonly [string, string])[] = [
  [APP_NAME, 'Open interactive TUI picker (TTY) or list accounts'],
  [`${APP_NAME} -`, 'Switch back to the previous account instantly'],
  [`${APP_NAME} use <target> [flags]`, 'Switch active Codex credential to a saved account'],
  [`${APP_NAME} save [alias]`, 'Snapshot active Codex session into OS keyring vault'],
  [`${APP_NAME} add [alias]`, 'Guided official login via codex login (auto-detects)'],
  [`${APP_NAME} list [--json]`, 'List saved accounts, plan badges, and store status'],
  [`${APP_NAME} current [--json]`, 'Show active Codex session, store mode, and vault status'],
  [`${APP_NAME} rename <target> <alias>`, 'Rename a saved account alias'],
  [`${APP_NAME} remove <target>`, 'Remove an account from OS keyring vault (keeps login)'],
  [`${APP_NAME} logout [flags]`, 'Clear active Codex session from active store'],
  [`${APP_NAME} doctor [--json]`, 'Audit keyring health, Codex store mode, and vault parity'],
];

const EN_FLAG_ROWS: readonly (readonly [string, string])[] = [
  ['-l, --lang <en|zh>', 'UI language (default: en)'],
  ['-a, --alias <name>', 'Alias for save/add'],
  ['-f, --force', 'Bypass running-process guard (or remove prompt)'],
  ['    --discard-unsaved', 'Allow switching/logging out without saving an unsaved session'],
  ['    --restart-app', 'Gracefully restart Codex desktop app after switching'],
  ['    --json', 'Emit machine-readable JSON (never includes secrets)'],
  ['    --no-color', 'Disable ANSI colors and animations'],
  ['-h, --help', 'Show this help message'],
  ['-v, --version', 'Print version'],
];

const ZH_USAGE_ROWS: readonly (readonly [string, string])[] = [
  [APP_NAME, '打开交互式 TUI 面板（非 TTY 自动回退为 list）'],
  [`${APP_NAME} -`, '一键切回上一个活跃账号'],
  [`${APP_NAME} use <目标> [参数]`, '切换 Codex 活跃凭据至已保存账号并回读校验'],
  [`${APP_NAME} save [别名]`, '将当前活跃 Codex 会话快照存入系统钥匙串 Vault'],
  [`${APP_NAME} add [别名]`, '引导式官方登录（自动保护旧号并自动侦测 codex login）'],
  [`${APP_NAME} list [--json]`, '列出已保存账号、套餐标签与存储模式状态'],
  [`${APP_NAME} current [--json]`, '查看当前活跃 Codex 会话、存储模式与 Vault 状态'],
  [`${APP_NAME} rename <目标> <新别名>`, '重命名已保存账号别名'],
  [`${APP_NAME} remove <目标>`, '从系统钥匙串 Vault 删除账号（保留当前登录态）'],
  [`${APP_NAME} logout [参数]`, '清空当前 Codex 活跃存储中的登录会话'],
  [`${APP_NAME} doctor [--json]`, '只读体检系统钥匙串、Codex 存储模式与 Vault 一致性'],
];

const ZH_FLAG_ROWS: readonly (readonly [string, string])[] = [
  ['-l, --lang <en|zh>', '界面语言（默认 en；传入 zh 开启中文界面）'],
  ['-a, --alias <名称>', '为 save/add 指定别名'],
  ['-f, --force', '忽略运行中进程提醒（或跳过 remove 交互确认）'],
  ['    --discard-unsaved', '允许在当前会话未保存时直接切换或登出'],
  ['    --restart-app', '切换后优雅重启 Codex 桌面端'],
  ['    --json', '输出结构化 JSON（永不含原始 Token 或 API Key）'],
  ['    --no-color', '关闭 ANSI 颜色与动效'],
  ['-h, --help', '显示帮助信息'],
  ['-v, --version', '显示版本号'],
];

const EN_CLI: CliMessages = {
  helpText: [
    `${GLYPH.brand} ${APP_NAME} v${APP_VERSION} - Zero-network OS-keyring account switcher for OpenAI Codex CLI`,
    '',
    'Usage:',
    ...formatHelpRows(EN_USAGE_ROWS, 33),
    '',
    'Flags:',
    ...formatHelpRows(EN_FLAG_ROWS, 21),
    '',
  ].join('\n'),
  noActiveSession: (mode) => `No active Codex session found (${mode} store).`,
  unknownAccount: '(unknown account)',
  currentSessionFallback: 'current session',
  noneAccount: 'none',
  tagRefreshedOnSwitch: ` ${GLYPH.dot} refreshed (auto-syncs on switch)`,
  tagVaulted: ` ${GLYPH.dot} vaulted`,
  tagUnsaved: 'Unsaved',
  storeLine: (mode, location) => `Store: ${mode} (active: ${formatActiveLocationLabel(location, 'en')})`,
  saveHint: `  Run "${APP_NAME} save" to archive this session in OS keyring vault.`,
  emptyNoAccounts: 'No saved accounts in OS keyring vault yet.',
  emptyActiveHint: (identity) => `Active session detected (${identity}). Run "${APP_NAME} save" to archive it.`,
  emptySignInHint: `Sign in via "codex login" first, then run "${APP_NAME} save".`,
  colAlias: 'ALIAS',
  colIdentity: 'IDENTITY',
  colAuth: 'AUTH',
  colLastSwitched: 'LAST SWITCHED',
  listUnsavedWarn: (identity) => `Active session (${identity}) is not saved yet. Run "${APP_NAME} save".`,
  saveResult: (created, identity) => `${created ? 'Saved' : 'Updated'} ${identity} in OS keyring vault.`,
  switchAlreadyUsing: (targetLabel, synced) =>
    `Already using ${targetLabel}${synced ? ' (synced refreshed credential to vault)' : ''}.`,
  switchDone: (fromLabel, targetLabel, location) =>
    `Switched ${fromLabel} ${GLYPH.arrow} ${targetLabel} (${formatActiveLocationLabel(location, 'en')})`,
  switchAutoSavedUnsaved: (alias) => `  Auto-saved previous unsaved session as "${alias}" in OS keyring vault.`,
  switchAutoSyncedPrev: (alias) => `  Auto-synced refreshed credential for "${alias}" before switching.`,
  switchRestartedApp: '  Gracefully restarted Codex desktop app.',
  switchRunningProcs: (kinds) =>
    `Running processes detected (${kinds}); restart active sessions to pick up the new account.`,
  renameResult: (fromAlias, toAlias) => `Renamed "${fromAlias}" ${GLYPH.arrow} "${toAlias}".`,
  removeResult: (label) => `Removed ${label} from OS keyring vault.`,
  removeKeptActive: `  Active Codex session was left intact; run "${APP_NAME} logout" to sign out too.`,
  logoutNoSession: 'No active Codex session to clear.',
  logoutCleared: 'Cleared active Codex session.',
  logoutAutoSynced: (alias) => `  Auto-synced refreshed credential for "${alias}" before clearing.`,
  doctorCodexHome: (home) => `Codex home: ${home}`,
  doctorStoreMode: (mode) => `Store mode: ${mode}`,
  doctorSwitchHome: (home) => `Switch home: ${home}`,
  doctorSubtitle: `Zero-Network ${GLYPH.dot} OS Keyring Vault Security Audit`,
  doctorHealthy: 'Status: healthy',
  doctorIssues: 'Status: issues detected',
  guardPromptMessage: (prompt) => prompt.message,
  promptContinueAnyway: 'Continue anyway?',
  errMissingTargetUse: `Missing target account. Usage: ${APP_NAME} use <alias|email|id|->`,
  errUsageRename: `Usage: ${APP_NAME} rename <target> <new-alias>`,
  errUsageRemove: `Usage: ${APP_NAME} remove <alias|email|id>`,
  errRemoveJsonRequiresForce: `Refusing non-interactive JSON removal on TTY without --force. Re-run with "${APP_NAME} remove <target> --json --force".`,
  promptSaveUnsavedSwitch: (identity) =>
    `Active session (${identity}) is not saved yet. Save it to OS keyring vault and switch?`,
  promptDiscardUnsavedSwitch: 'Discard unsaved session and continue switching?',
  switchCancelled: 'Switch cancelled.',
  promptConfirmRemove: (label) => `Remove "${label}" from OS keyring vault? (active login stays intact)`,
  removalCancelled: 'Removal cancelled.',
  errAddRequiresTty: `The "add" command requires an interactive terminal. Use "${APP_NAME} logout" + "codex login" + "${APP_NAME} save" in scripts.`,
  addAutoSaved: (alias) => `Auto-saved current session as "${alias}" before clearing active slot.`,
  addBackedUp: (alias) => `Backed up "${alias}" safely in OS keyring vault.`,
  addTitle: 'Guided Add',
  addSubtitle: '(100% official codex login · auto-detecting)',
  addInstruction: '  Run "codex login" in another terminal or sign in via Codex.app.',
  addWaitingSpinner: 'Waiting for official Codex login (Esc / Ctrl+C to cancel)...',
  addSameAccountSpinner: (identity) =>
    `Detected same account (${identity}) — sign in with a different Codex account or workspace (Esc / Ctrl+C to cancel)...`,
  addCancelledRestored: 'Cancelled. Restored previous active account.',
  addCancelledUnsaved: `Cancelled. Kept the new login. It is not saved yet. Run "${APP_NAME} save" to save it.`,
  addCancelledKept: 'Cancelled. Kept the current login.',
  addRestoreUnconfirmed: `Cancelled. Could not confirm whether the previous account was restored. Run "${APP_NAME} current" to check.`,
  addCancelled: 'Cancelled.',
  addDetected: (identity) => `Detected ${identity} in Codex store.`,
  addAliasPrompt: (suggested) => `Alias [${suggested}]: `,
};

const ZH_CLI: CliMessages = {
  helpText: [
    `${GLYPH.brand} ${APP_NAME} v${APP_VERSION} - 零网络请求、基于系统原生钥匙串的 OpenAI Codex CLI 多账号切换工具`,
    '',
    '用法:',
    ...formatHelpRows(ZH_USAGE_ROWS, 33),
    '',
    '参数:',
    ...formatHelpRows(ZH_FLAG_ROWS, 21),
    '',
  ].join('\n'),
  noActiveSession: (mode) => `未检测到活跃 Codex 会话（${mode} 存储模式）。`,
  unknownAccount: '(未知账号)',
  currentSessionFallback: '当前会话',
  noneAccount: '无',
  tagRefreshedOnSwitch: ` ${GLYPH.dot} 已刷新（切号自动同步）`,
  tagVaulted: ` ${GLYPH.dot} 已保存`,
  tagUnsaved: '未保存',
  storeLine: (mode, location) => `存储模式: ${mode}（活跃槽: ${formatActiveLocationLabel(location, 'zh')}）`,
  saveHint: `  运行 "${APP_NAME} save" 将当前会话归档至系统钥匙串 Vault。`,
  emptyNoAccounts: '系统钥匙串 Vault 中暂无已保存账号。',
  emptyActiveHint: (identity) => `检测到活跃会话（${identity}），运行 "${APP_NAME} save" 即可归档保存。`,
  emptySignInHint: `请先运行 "codex login" 登录，再运行 "${APP_NAME} save"。`,
  colAlias: '别名',
  colIdentity: '账号',
  colAuth: '认证',
  colLastSwitched: '上次切换',
  listUnsavedWarn: (identity) => `当前活跃会话（${identity}）尚未保存，请运行 "${APP_NAME} save"。`,
  saveResult: (created, identity) => `${created ? '已保存' : '已更新'} ${identity} 至系统钥匙串 Vault。`,
  switchAlreadyUsing: (targetLabel, synced) =>
    `当前已在使用 ${targetLabel}${synced ? '（已同步刷新后的凭据至 Vault）' : ''}。`,
  switchDone: (fromLabel, targetLabel, location) =>
    `已切换 ${fromLabel} ${GLYPH.arrow} ${targetLabel}（写入 ${formatActiveLocationLabel(location, 'zh')}）`,
  switchAutoSavedUnsaved: (alias) => `  切换前已自动将未保存会话归档为 "${alias}"。`,
  switchAutoSyncedPrev: (alias) => `  切换前已自动同步 "${alias}" 刷新后的凭据。`,
  switchRestartedApp: '  已优雅重启 Codex 桌面端。',
  switchRunningProcs: (kinds) => `检测到正在运行的进程（${kinds}），请重启对应会话以加载新账号。`,
  renameResult: (fromAlias, toAlias) => `已重命名 "${fromAlias}" ${GLYPH.arrow} "${toAlias}"。`,
  removeResult: (label) => `已从系统钥匙串 Vault 删除 ${label}。`,
  removeKeptActive: `  当前 Codex 活跃登录态保持不变；如需登出请运行 "${APP_NAME} logout"。`,
  logoutNoSession: '当前没有可清空的活跃 Codex 会话。',
  logoutCleared: '已清空当前活跃 Codex 会话。',
  logoutAutoSynced: (alias) => `  清空前已自动同步 "${alias}" 刷新后的凭据。`,
  doctorCodexHome: (home) => `Codex 目录: ${home}`,
  doctorStoreMode: (mode) => `存储模式: ${mode}`,
  doctorSwitchHome: (home) => `配置目录: ${home}`,
  doctorSubtitle: `零网络请求 ${GLYPH.dot} 系统原生钥匙串 Vault 安全体检`,
  doctorHealthy: '状态: 健康',
  doctorIssues: '状态: 发现异常',
  guardPromptMessage: (prompt) => {
    if (prompt.reason === 'unsaved-active') {
      const label = prompt.activeLabel ?? '当前会话';
      return `当前活跃会话（${label}）尚未保存到系统钥匙串 Vault。`;
    }
    if (prompt.reason === 'process-probe-failed') {
      return '无法探测当前是否有正在运行的 Codex 进程，继续操作可能影响活跃会话。';
    }
    const kinds = [...new Set((prompt.processes ?? []).map((p) => p.kind))];
    const label = kinds.length > 0 ? kinds.join(', ') : 'Codex';
    return `检测到正在运行的进程（${label}），切号后需重启对应会话才能生效。`;
  },
  promptContinueAnyway: '仍要继续吗？',
  errMissingTargetUse: `缺少目标账号。用法: ${APP_NAME} use <别名|邮箱|ID|->`,
  errUsageRename: `用法: ${APP_NAME} rename <目标> <新别名>`,
  errUsageRemove: `用法: ${APP_NAME} remove <别名|邮箱|ID>`,
  errRemoveJsonRequiresForce: `在交互终端使用 remove --json 时必须显式传入 --force，请执行 "${APP_NAME} remove <目标> --json --force"。`,
  promptSaveUnsavedSwitch: (identity) => `当前活跃会话（${identity}）尚未保存，是否存入系统钥匙串 Vault 并切换？`,
  promptDiscardUnsavedSwitch: '放弃未保存会话并继续切换？',
  switchCancelled: '已取消切换。',
  promptConfirmRemove: (label) => `确认从系统钥匙串 Vault 删除 "${label}"？（当前活跃登录态保持不变）`,
  removalCancelled: '已取消删除。',
  errAddRequiresTty: `"add" 命令需要交互式终端；脚本场景请使用 "${APP_NAME} logout" + "codex login" + "${APP_NAME} save"。`,
  addAutoSaved: (alias) => `清空活跃槽前已自动将当前会话保存为 "${alias}"。`,
  addBackedUp: (alias) => `已将 "${alias}" 安全备份在系统钥匙串 Vault 中。`,
  addTitle: '引导式添加账号',
  addSubtitle: '（100% 官方 codex login · 自动侦测）',
  addInstruction: '  请在另一个终端运行 "codex login"，或在 Codex.app 中登录。',
  addWaitingSpinner: '正在等待官方 Codex 登录会话（Esc / Ctrl+C 取消）...',
  addSameAccountSpinner: (identity) =>
    `检测到同一账号（${identity}）— 请改用其他 Codex 账号或工作区登录（Esc / Ctrl+C 取消）...`,
  addCancelledRestored: '已取消，已恢复原活跃账号。',
  addCancelledUnsaved: `已取消添加。新登录的会话已保留，尚未保存。请运行 "${APP_NAME} save" 保存。`,
  addCancelledKept: '已取消添加，保留当前登录。',
  addRestoreUnconfirmed: `已取消添加。无法确认原账号是否恢复，请运行 "${APP_NAME} current" 核对。`,
  addCancelled: '已取消。',
  addDetected: (identity) => `已在 Codex 存储中检测到 ${identity}。`,
  addAliasPrompt: (suggested) => `别名 [${suggested}]: `,
};

const CLI_MESSAGES: Readonly<Record<CliLocale, CliMessages>> = {
  en: EN_CLI,
  zh: ZH_CLI,
};

export function getCliMessages(locale: CliLocale = 'en'): CliMessages {
  return CLI_MESSAGES[locale];
}
