import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import type { CliLocale, CodexActiveLocation, CodexStoreMode } from '../types.ts';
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
  readonly listSignInHint: (alias: string) => string;
  readonly colLastSwitched: string;
  readonly listUnsavedWarn: (identity: string) => string;
  readonly saveResult: (created: boolean, identity: string) => string;
  readonly switchAlreadyUsing: (targetLabel: string, synced: boolean) => string;
  readonly switchDone: (fromLabel: string, targetLabel: string, location: CodexActiveLocation) => string;
  readonly labelQuota: string;
  readonly spinnerFetchingQuota: string;
  readonly switchQuotaRefreshFailed: (detail: string) => string;
  readonly switchAutoSavedUnsaved: (alias: string) => string;
  readonly switchAutoSyncedPrev: (alias: string) => string;
  readonly switchRestartedApp: string;
  readonly switchRestartedDaemon: string;
  readonly renameResult: (fromAlias: string, toAlias: string) => string;
  readonly removeResult: (label: string) => string;
  readonly removeResultLoggedOut: (label: string) => string;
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
  readonly runningSessions: (label: string) => string;
  readonly runningManagedOnly: (details: string, managed: string) => string;
  readonly runningManagedMixed: (details: string, managed: string, unmanaged: string) => string;
  readonly promptContinueAnyway: string;
  readonly promptStopAndSwitch: string;
  readonly errMissingTargetUse: string;
  readonly errUsageRename: string;
  readonly errUsageRemove: string;
  readonly errRemoveJsonRequiresForce: string;
  readonly promptUnsavedHint: string;
  readonly promptSaveUnsavedSwitch: (identity: string, target: string) => string;
  readonly promptSaveUnsavedLogout: (identity: string) => string;
  readonly promptSaveUnsavedAdd: (identity: string) => string;
  readonly promptConfirmRemove: (label: string) => string;
  readonly promptConfirmRemoveLogout: (label: string) => string;
  readonly removalCancelled: string;
  readonly errAddRequiresTty: string;
  readonly addAutoSaved: (alias: string) => string;
  readonly addBackedUp: (alias: string) => string;
  readonly addTitle: string;
  readonly addInstruction: string;
  readonly addWaitingSpinner: string;
  readonly addSameAccountSpinner: (identity: string) => string;
  readonly addCancelledRestored: string;
  readonly addCancelledUnsaved: string;
  readonly addCancelledKept: string;
  readonly addRestoreUnconfirmed: string;
  readonly cancelled: string;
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
  [`${APP_NAME} current [--quota]`, 'Show active Codex session, store mode, vault and quota status'],
  [`${APP_NAME} quota [--json]`, 'Refresh active account quota online via Codex'],
  [`${APP_NAME} rename <target> <alias>`, 'Rename a saved account alias'],
  [`${APP_NAME} remove <target>`, 'Remove from OS keyring vault (add --logout to sign out)'],
  [`${APP_NAME} logout [flags]`, 'Clear active Codex session from active store'],
  [`${APP_NAME} doctor [--json]`, 'Audit keyring health, Codex store mode, and vault parity'],
];

const EN_FLAG_ROWS: readonly (readonly [string, string])[] = [
  ['-l, --lang <en|zh>', 'UI language (auto-detected from LANG/LC_*, default: en)'],
  ['-a, --alias <name>', 'Alias for save/add'],
  ['-f, --force', 'Bypass running-process guard (or remove prompt)'],
  ['    --logout', 'Also clear active Codex session when removing active account'],
  ['    --discard-unsaved', 'Allow switching/logging out without saving an unsaved session'],
  ['    --restart-app', 'Stop Codex desktop app before switching and relaunch after'],
  ['    --restart-daemon', 'Explicitly stop/restart Codex managed daemon (default if running)'],
  ['    --no-restart-daemon', 'Skip automatic daemon stop/restart (needs --force if running)'],
  ['    --quota', 'Refresh live active-account quota online via Codex (current/use)'],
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
  [`${APP_NAME} current [--quota]`, '查看当前活跃 Codex 会话、存储模式、Vault 与额度状态'],
  [`${APP_NAME} quota [--json]`, '由 Codex 联网刷新当前账号额度'],
  [`${APP_NAME} rename <目标> <新别名>`, '重命名已保存账号别名'],
  [`${APP_NAME} remove <目标>`, '从系统钥匙串 Vault 删除账号（加 --logout 同时登出）'],
  [`${APP_NAME} logout [参数]`, '清空当前 Codex 活跃存储中的登录会话'],
  [`${APP_NAME} doctor [--json]`, '只读体检系统钥匙串、Codex 存储模式与 Vault 一致性'],
];

const ZH_FLAG_ROWS: readonly (readonly [string, string])[] = [
  ['-l, --lang <en|zh>', '界面语言（自动识别 LANG/LC_*，默认 en）'],
  ['-a, --alias <名称>', '为 save/add 指定别名'],
  ['-f, --force', '忽略运行中进程提醒（或跳过 remove 交互确认）'],
  ['    --logout', '删除当前活跃账号时同时清空活跃 Codex 会话'],
  ['    --discard-unsaved', '允许在当前会话未保存时直接切换或登出'],
  ['    --restart-app', '切换前关闭 Codex 桌面端并在切换后重新打开'],
  ['    --restart-daemon', '显式停启 Codex 受管 daemon（默认在运行时自动停启）'],
  ['    --no-restart-daemon', '跳过自动停启受管 daemon（非交互运行中时须配 --force）'],
  ['    --quota', '在 current/use 时由 Codex 联网刷新实时额度'],
  ['    --json', '输出结构化 JSON（永不含原始 Token 或 API Key）'],
  ['    --no-color', '关闭 ANSI 颜色与动效'],
  ['-h, --help', '显示帮助信息'],
  ['-v, --version', '显示版本号'],
];

const EN_CLI: CliMessages = {
  helpText: [
    `${GLYPH.brand} ${APP_NAME} v${APP_VERSION} - Offline account switching for OpenAI Codex CLI`,
    'Press [g] in the picker to refresh quota online via Codex. No automatic checks.',
    '',
    'Usage:',
    ...formatHelpRows(EN_USAGE_ROWS, 33),
    '',
    'Flags:',
    ...formatHelpRows(EN_FLAG_ROWS, 23),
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
  listSignInHint: (alias) => `Signed out. Run "${APP_NAME} use ${alias}" to switch to ${alias}.`,
  colLastSwitched: 'LAST SWITCHED',
  listUnsavedWarn: (identity) => `Active session (${identity}) is not saved yet. Run "${APP_NAME} save".`,
  saveResult: (created, identity) => `${created ? 'Saved' : 'Updated'} ${identity} in OS keyring vault.`,
  switchAlreadyUsing: (targetLabel, synced) =>
    `Already using ${targetLabel}${synced ? ' (synced refreshed credential to vault)' : ''}.`,
  labelQuota: 'Quota',
  spinnerFetchingQuota: 'Checking active account quota via Codex...',
  switchQuotaRefreshFailed: (detail) => `Switch succeeded, but quota refresh failed: ${detail}`,
  switchDone: (fromLabel, targetLabel, location) =>
    `Switched ${fromLabel} ${GLYPH.arrow} ${targetLabel} (${formatActiveLocationLabel(location, 'en')})`,
  switchAutoSavedUnsaved: (alias) => `  Auto-saved previous unsaved session as "${alias}" in OS keyring vault.`,
  switchAutoSyncedPrev: (alias) => `  Auto-synced refreshed credential for "${alias}" before switching.`,
  switchRestartedApp: '  Restarted Codex.app.',
  switchRestartedDaemon: '  Restarted Codex daemon.',
  renameResult: (fromAlias, toAlias) => `Renamed "${fromAlias}" ${GLYPH.arrow} "${toAlias}".`,
  removeResult: (label) => `Removed ${label} from OS keyring vault.`,
  removeResultLoggedOut: (label) => `Removed ${label} from OS keyring vault and cleared active Codex session.`,
  removeKeptActive: `  Active Codex session was left intact; run "${APP_NAME} logout --discard-unsaved" to sign out too.`,
  logoutNoSession: 'No active Codex session to clear.',
  logoutCleared: 'Cleared active Codex session.',
  logoutAutoSynced: (alias) => `  Saved "${alias}" to the OS keyring before signing out.`,
  doctorCodexHome: (home) => `Codex home: ${home}`,
  doctorStoreMode: (mode) => `Store mode: ${mode}`,
  doctorSwitchHome: (home) => `Switch home: ${home}`,
  doctorSubtitle: `Offline ${GLYPH.dot} OS Keyring Vault Security Audit`,
  doctorHealthy: 'Status: healthy',
  doctorIssues: 'Status: issues detected',
  runningSessions: (label) =>
    `Running: ${label}. Switching now may leave concurrent accounts active or overwrite the new login on token refresh.`,
  runningManagedOnly: (details, managed) =>
    `Running: ${details}. Continuing will stop ${managed} before switching and restart it after.`,
  runningManagedMixed: (details, managed, unmanaged) =>
    `Running: ${details}. Continuing will stop ${managed}, but will not close ${unmanaged}; those sessions may overwrite the new login on token refresh.`,
  promptContinueAnyway: 'Continue anyway?',
  promptStopAndSwitch: 'Stop and switch?',
  errMissingTargetUse: `Missing target account. Usage: ${APP_NAME} use <alias|email|id|->`,
  errUsageRename: `Usage: ${APP_NAME} rename <target> <new-alias>`,
  errUsageRemove: `Usage: ${APP_NAME} remove <alias|email|id>`,
  errRemoveJsonRequiresForce: `Refusing non-interactive JSON removal on TTY without --force. Re-run with "${APP_NAME} remove <target> --json --force".`,
  promptUnsavedHint: '[S]ave / [d]iscard / [c]ancel',
  promptSaveUnsavedSwitch: (identity, target) => `Unsaved session ${identity}: save before switching to "${target}"?`,
  promptSaveUnsavedLogout: (identity) => `Unsaved session ${identity}: save before signing out?`,
  promptSaveUnsavedAdd: (identity) => `Unsaved session ${identity}: save before adding a new account?`,
  promptConfirmRemove: (label) => `Remove "${label}" from OS keyring vault? (active login stays intact)`,
  promptConfirmRemoveLogout: (label) => `Remove "${label}" from OS keyring vault and sign out of active Codex session?`,
  removalCancelled: 'Removal cancelled.',
  errAddRequiresTty: `The "add" command requires an interactive terminal. Use "${APP_NAME} logout" + "codex login" + "${APP_NAME} save" in scripts.`,
  addAutoSaved: (alias) => `Auto-saved current session as "${alias}" before clearing active slot.`,
  addBackedUp: (alias) => `Backed up "${alias}" safely in OS keyring vault.`,
  addTitle: 'Add account',
  addInstruction: '  Run "codex login" in another terminal or sign in via Codex.app.',
  addWaitingSpinner: 'Waiting for official Codex login (Esc / Ctrl+C to cancel)...',
  addSameAccountSpinner: (identity) =>
    `Still signed in as ${identity}. Choose another account or workspace (Esc / Ctrl+C to cancel).`,
  addCancelledRestored: 'Cancelled. Restored previous active account.',
  addCancelledUnsaved: `Cancelled. Kept the new login. It is not saved yet. Run "${APP_NAME} save" to save it.`,
  addCancelledKept: 'Cancelled. Kept the current login.',
  addRestoreUnconfirmed: `Cancelled. Could not confirm whether the previous account was restored. Run "${APP_NAME} current" to check.`,
  cancelled: 'Cancelled.',
  addDetected: (identity) => `Detected ${identity} in Codex store.`,
  addAliasPrompt: (suggested) => `Alias [${suggested}]: `,
};

const ZH_CLI: CliMessages = {
  helpText: [
    `${GLYPH.brand} ${APP_NAME} v${APP_VERSION} - 离线切换 OpenAI Codex CLI 账号`,
    '在交互界面按 [g] 由 Codex 联网刷新当前账号额度。不会自动查询。',
    '',
    '用法:',
    ...formatHelpRows(ZH_USAGE_ROWS, 33),
    '',
    '参数:',
    ...formatHelpRows(ZH_FLAG_ROWS, 23),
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
  listSignInHint: (alias) => `当前未登录。运行 "${APP_NAME} use ${alias}" 可切换到 ${alias}。`,
  colLastSwitched: '上次切入',
  listUnsavedWarn: (identity) => `当前活跃会话（${identity}）尚未保存，请运行 "${APP_NAME} save"。`,
  saveResult: (created, identity) => `${created ? '已保存' : '已更新'} ${identity} 至系统钥匙串 Vault。`,
  switchAlreadyUsing: (targetLabel, synced) =>
    `当前已在使用 ${targetLabel}${synced ? '（已同步刷新后的凭据至 Vault）' : ''}。`,
  labelQuota: '额度',
  spinnerFetchingQuota: '正在由 Codex 查询当前账号额度...',
  switchQuotaRefreshFailed: (detail) => `切换成功，但额度刷新失败：${detail}`,
  switchDone: (fromLabel, targetLabel, location) =>
    `已切换 ${fromLabel} ${GLYPH.arrow} ${targetLabel}（写入 ${formatActiveLocationLabel(location, 'zh')}）`,
  switchAutoSavedUnsaved: (alias) => `  切换前已自动将未保存会话归档为 "${alias}"。`,
  switchAutoSyncedPrev: (alias) => `  切换前已自动同步 "${alias}" 刷新后的凭据。`,
  switchRestartedApp: '  已重启 Codex.app。',
  switchRestartedDaemon: '  已重启 Codex daemon。',
  renameResult: (fromAlias, toAlias) => `已重命名 "${fromAlias}" ${GLYPH.arrow} "${toAlias}"。`,
  removeResult: (label) => `已从系统钥匙串 Vault 删除 ${label}。`,
  removeResultLoggedOut: (label) => `已从系统钥匙串 Vault 删除 ${label}，并已清空当前活跃 Codex 会话。`,
  removeKeptActive: `  当前 Codex 活跃登录态保持不变；如需登出请运行 "${APP_NAME} logout --discard-unsaved"。`,
  logoutNoSession: '当前没有可清空的活跃 Codex 会话。',
  logoutCleared: '已清空当前活跃 Codex 会话。',
  logoutAutoSynced: (alias) => `  登出前已保存 "${alias}" 到系统钥匙串。`,
  doctorCodexHome: (home) => `Codex 目录: ${home}`,
  doctorStoreMode: (mode) => `存储模式: ${mode}`,
  doctorSwitchHome: (home) => `配置目录: ${home}`,
  doctorSubtitle: `离线检查 ${GLYPH.dot} 系统钥匙串 Vault 安全体检`,
  doctorHealthy: '状态: 健康',
  doctorIssues: '状态: 发现异常',
  runningSessions: (label) => `正在运行: ${label}。此时切换可能导致多号并行，或原会话刷新令牌时覆盖新登录。`,
  runningManagedOnly: (details, managed) => `正在运行: ${details}。继续执行将先关闭 ${managed}，切换后再重新启动。`,
  runningManagedMixed: (details, managed, unmanaged) =>
    `正在运行: ${details}。继续执行将先关闭 ${managed}，但不会关闭 ${unmanaged}；这些会话刷新令牌时仍可能覆盖新登录。`,
  promptContinueAnyway: '仍要继续吗？',
  promptStopAndSwitch: '确认先关闭再切换吗？',
  errMissingTargetUse: `缺少目标账号。用法: ${APP_NAME} use <别名|邮箱|ID|->`,
  errUsageRename: `用法: ${APP_NAME} rename <目标> <新别名>`,
  errUsageRemove: `用法: ${APP_NAME} remove <别名|邮箱|ID>`,
  errRemoveJsonRequiresForce: `在交互终端使用 remove --json 时必须显式传入 --force，请执行 "${APP_NAME} remove <目标> --json --force"。`,
  promptUnsavedHint: '[S]保存 / [d]放弃 / [c]取消',
  promptSaveUnsavedSwitch: (identity, target) => `当前会话 ${identity} 尚未保存，切换到「${target}」前要保存吗？`,
  promptSaveUnsavedLogout: (identity) => `当前会话 ${identity} 尚未保存，登出前要保存吗？`,
  promptSaveUnsavedAdd: (identity) => `当前会话 ${identity} 尚未保存，添加新账号前要保存吗？`,
  promptConfirmRemove: (label) => `确认从系统钥匙串 Vault 删除 "${label}"？（当前活跃登录态保持不变）`,
  promptConfirmRemoveLogout: (label) => `确认从系统钥匙串 Vault 删除 "${label}" 并同时清空当前活跃 Codex 会话？`,
  removalCancelled: '已取消删除。',
  errAddRequiresTty: `"add" 命令需要交互式终端；脚本场景请使用 "${APP_NAME} logout" + "codex login" + "${APP_NAME} save"。`,
  addAutoSaved: (alias) => `清空活跃槽前已自动将当前会话保存为 "${alias}"。`,
  addBackedUp: (alias) => `已将 "${alias}" 安全备份在系统钥匙串 Vault 中。`,
  addTitle: '添加账号',
  addInstruction: '  请在另一个终端运行 "codex login"，或在 Codex.app 中登录。',
  addWaitingSpinner: '正在等待官方 Codex 登录会话（Esc / Ctrl+C 取消）...',
  addSameAccountSpinner: (identity) => `当前仍为 ${identity}。请换个账号或工作区登录（Esc / Ctrl+C 取消）。`,
  addCancelledRestored: '已取消，已恢复原活跃账号。',
  addCancelledUnsaved: `已取消添加。新登录的会话已保留，尚未保存。请运行 "${APP_NAME} save" 保存。`,
  addCancelledKept: '已取消添加，保留当前登录。',
  addRestoreUnconfirmed: `已取消添加。无法确认原账号是否恢复，请运行 "${APP_NAME} current" 核对。`,
  cancelled: '已取消。',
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
