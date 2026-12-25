import type { CliLocale, CodexActiveLocation, CodexStoreMode, SwitchProgressPhase } from '../types.ts';
import { formatIdeProcessLabel } from './process-format.ts';
import { GLYPH } from './ui-tokens.ts';

export {
  DAEMON_RESTART_COMMAND,
  formatAppRestartReason,
  formatDaemonRestartReason,
  formatIdeProcessLabel,
  formatPendingRestart,
  formatProcessDetails,
  formatProcessSummary,
  type ProcessOutcomeLike,
} from './process-format.ts';

const VALID_EN_TAGS: ReadonlySet<string> = new Set(['en', 'en-us', 'en-gb']);
const VALID_ZH_TAGS: ReadonlySet<string> = new Set(['zh', 'zh-cn', 'zh-hans', 'zh-hant', 'zh-tw', 'zh-hk']);
const LOCALE_ENV_KEYS = ['LC_ALL', 'LC_MESSAGES', 'LANG'] as const;

export function normalizeCliLocale(raw: string | undefined): CliLocale | null {
  if (raw === undefined) return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.(utf-?8)$/i, '')
    .replaceAll('_', '-');
  if (VALID_EN_TAGS.has(cleaned)) return 'en';
  if (VALID_ZH_TAGS.has(cleaned)) return 'zh';
  return null;
}

export function resolveCliLocale(flagLang: CliLocale | undefined, env: NodeJS.ProcessEnv = process.env): CliLocale {
  if (flagLang !== undefined) return flagLang;
  for (const key of LOCALE_ENV_KEYS) {
    const raw = env[key];
    if (raw !== undefined && raw.trim().length > 0) {
      return normalizeCliLocale(raw) ?? 'en';
    }
  }
  return 'en';
}

export function formatActiveLocationLabel(location: CodexActiveLocation, locale: CliLocale = 'en'): string {
  if (locale === 'zh') {
    if (location === 'keyring') return '钥匙串';
    if (location === 'file') return 'auth.json（明文）';
    return '无';
  }
  return location === 'file' ? 'auth.json (plaintext)' : location;
}

export function formatSwitchPhaseText(phase: SwitchProgressPhase, detail?: string, locale: CliLocale = 'en'): string {
  return TUI_MESSAGES[locale].switchPhase(phase, detail);
}

export interface TuiMessages {
  readonly vaultSummary: (count: number) => string;
  readonly labelAccount: string;
  readonly labelLogin: string;
  readonly labelLastSwitch: string;
  readonly labelWorkspace: string;
  readonly footerDetails: string;
  readonly footerHide: string;
  readonly footerEmptyAdd: string;
  readonly footerCheck: string;
  readonly labelActive: string;
  readonly labelQuota: string;
  readonly quotaRefreshing: string;
  readonly footerQuota: string;
  readonly footerCancelQuota: string;
  readonly toastQuotaAccountChanged: string;
  readonly toastQuotaUnavailable: string;
  readonly labelStore: string;
  readonly storeStrip: (mode: CodexStoreMode, location: CodexActiveLocation) => string;
  readonly unknownAccount: string;
  readonly activeSessionFallback: string;
  readonly currentSessionFallback: string;
  readonly newAccountFallback: string;
  readonly previousAccountFallback: string;
  readonly noneAccount: string;
  readonly tagRefreshedAutoSync: string;
  readonly tagUnsaved: string;
  readonly notSignedIn: string;
  readonly ideLabel: (host?: string) => string;
  readonly processJoin: (labels: readonly string[]) => string;
  readonly processProbeUnknown: string;
  readonly processExitBeforeSwitch: (procLabel: string) => string;
  readonly processRestartableNotice: (procLabel: string) => string;
  readonly emptySignedInSaveHint: (aliasHint: string) => string;
  readonly emptySignIn: string;
  readonly settledActive: string;
  readonly confirmRemoveTitle: (label: string) => string;
  readonly confirmRemoveHint: string;
  readonly confirmRemoveActiveHint: string;
  readonly confirmUnsavedTitle: string;
  readonly footerUnsaved: (alias: string, action: 'switch' | 'add') => string;
  readonly confirmRunningDetails: (details: string) => string;
  readonly confirmBlockedHint: string;
  readonly confirmRestartableHint: string;
  readonly confirmProbeFailedHint: string;
  readonly confirmAddRunningHint: string;
  readonly guidedAddTitle: string;
  readonly guidedAddAutoSaved: (alias: string) => string;
  readonly guidedAddBackedUp: (label: string) => string;
  readonly guidedAddInstructions: string;
  readonly waitingForLogin: string;
  readonly resize: string;
  readonly toastKeptUnsaved: string;
  readonly toastKeptLogin: string;
  readonly footerInput: string;
  readonly footerInputRename: string;
  readonly inputDefaultHint: (placeholder: string) => string;
  readonly footerRemoveConfirm: string;
  readonly footerRemoveActiveBackup: string;
  readonly footerRemoveSignOut: string;
  readonly footerRemoveKeep: string;
  readonly footerRunningDaemon: string;
  readonly footerCloseApp: string;
  readonly footerCloseAppAndDaemon: string;
  readonly footerRecheckEnter: string;
  readonly footerRecheckR: string;
  readonly footerForceSwitch: string;
  readonly footerForceAdd: string;
  readonly footerCancel: string;
  readonly footerGuidedCancel: (previousLabel: string | null) => string;
  readonly footerWorking: string;
  readonly footerEmptySave: string;
  readonly footerAdd: string;
  readonly footerRefresh: string;
  readonly footerQuit: string;
  readonly footerMove: string;
  readonly footerMoveCompact: string;
  readonly footerSwitch: string;
  readonly footerSync: string;
  readonly footerSave: string;
  readonly footerUndo: (alias: string) => string;
  readonly footerRename: string;
  readonly footerRemove: string;
  readonly renameTitle: (alias: string) => string;
  readonly promptNewAlias: string;
  readonly promptAlias: string;
  readonly saveTitle: (identity: string) => string;
  readonly detectedTitle: (identity: string) => string;
  readonly toastRefreshedStatus: string;
  readonly workingSwitching: (alias: string) => string;
  readonly toastSyncedRefreshed: (alias: string) => string;
  readonly toastSwitched: (fromAlias: string, targetIdentity: string) => string;
  readonly toastAutoSaved: (alias: string) => string;
  readonly toastSynced: (alias: string) => string;
  readonly toastRestartedApp: string;
  readonly toastAppRestartReason: (reason: string) => string;
  readonly toastRestartedDaemon: string;
  readonly toastNoActiveSessionSave: string;
  readonly toastCancelledAddRestored: (alias: string) => string;
  readonly toastCancelledAdd: string;
  readonly workingPreparingAdd: string;
  readonly guidedAddSameAccountHint: (identity: string) => string;
  readonly workingSaving: string;
  readonly toastSaved: (created: boolean, identity: string) => string;
  readonly toastRenameCancelled: string;
  readonly toastRenamed: (fromAlias: string, toAlias: string) => string;
  readonly toastAdded: (identity: string) => string;
  readonly workingRemoving: (alias: string) => string;
  readonly toastRemovedActive: (alias: string) => string;
  readonly toastRemovedSignedOut: (alias: string) => string;
  readonly toastRemoved: (alias: string) => string;
  readonly switchPhase: (phase: SwitchProgressPhase, detail?: string) => string;
}

const EN_TUI: TuiMessages = {
  labelAccount: 'Account',
  labelLogin: 'Login',
  labelLastSwitch: 'Last switch',
  labelWorkspace: 'Workspace',
  footerDetails: '[i] Details',
  footerHide: '[i/Esc] Hide',
  footerEmptyAdd: '[Enter/a] Add',
  footerCheck: '[Enter] Refresh',
  vaultSummary: (count) => `${count} saved account${count === 1 ? '' : 's'}`,
  labelActive: 'Active  ',
  labelQuota: 'Quota   ',
  quotaRefreshing: 'Checking quota via Codex...',
  footerQuota: '[g] Quota',
  footerCancelQuota: '[Esc] Cancel quota',
  toastQuotaAccountChanged: 'Active account changed. Refresh quota again.',
  toastQuotaUnavailable: 'Quota unavailable. Try /status in a new Codex session.',
  labelStore: 'Store   ',
  storeStrip: (mode, location) => `Codex ${mode} ${GLYPH.dot} active: ${formatActiveLocationLabel(location, 'en')}`,
  unknownAccount: '(unknown account)',
  activeSessionFallback: 'active session',
  currentSessionFallback: 'current session',
  newAccountFallback: 'new account',
  previousAccountFallback: 'previous account',
  noneAccount: 'none',
  tagRefreshedAutoSync: ` ${GLYPH.dot} refreshed (auto-syncs)`,
  tagUnsaved: 'Unsaved',
  notSignedIn: 'Not signed in',
  ideLabel: (host) => formatIdeProcessLabel(host, 'en'),
  processJoin: (labels) =>
    labels.length <= 1 ? (labels[0] ?? '') : `${labels.slice(0, -1).join(', ')} & ${labels[labels.length - 1] ?? ''}`,
  processProbeUnknown: 'Codex process status unknown',
  processExitBeforeSwitch: (procLabel) => `Exit ${procLabel} before switching.`,
  processRestartableNotice: (procLabel) => `${procLabel} running. Press Enter to close & switch.`,
  emptySignedInSaveHint: (aliasHint) => `Press Enter to save as "${aliasHint}" or choose another alias.`,
  emptySignIn: 'Press Enter to add an account, or run "codex login" and press [r] to refresh.',
  settledActive: 'active',
  confirmRemoveTitle: (label) => `Remove "${label}" from OS keyring vault?`,
  confirmRemoveHint: 'Your active Codex login will stay signed in.',
  confirmRemoveActiveHint: 'Currently active. [y] keeps Codex signed in; [x] also signs out.',
  confirmUnsavedTitle: 'Current Codex login is unsaved.',
  footerUnsaved: (alias, action) => `[Enter] Save as "${alias}" & ${action}  [d] Discard & ${action}  [Esc] Cancel`,
  confirmRunningDetails: (details) => `Running: ${details}`,
  confirmBlockedHint: 'Exit these sessions before switching to avoid concurrent accounts and token overwrites.',
  confirmRestartableHint: 'Codex.app will be closed before switching to avoid token overwrites.',
  confirmProbeFailedHint: 'Codex process status unknown. Exit active sessions before switching.',
  confirmAddRunningHint: 'Adding an account clears the active login. Exit active sessions first.',
  guidedAddTitle: '2/3  Waiting for a new login',
  guidedAddAutoSaved: (alias) => `Auto-saved "${alias}" before clearing active slot.`,
  guidedAddBackedUp: (label) => `Backed up "${label}" before clearing active slot.`,
  guidedAddInstructions: 'Run "codex login" in another terminal or sign in via Codex.app.',
  waitingForLogin: 'Waiting for login',
  resize: 'Enlarge terminal',
  toastKeptUnsaved: 'Cancelled add. Kept the new login unsaved. Press [s] to save.',
  toastKeptLogin: 'Cancelled add. Kept the current login.',
  footerInput: '[Enter] Confirm  [Esc] Cancel',
  footerInputRename: '[Enter] Confirm  [Ctrl+U] Clear  [Esc] Cancel',
  inputDefaultHint: (placeholder) => `(Enter: ${placeholder})`,
  footerRemoveConfirm: '[y] Remove',
  footerRemoveActiveBackup: '[y] Remove backup',
  footerRemoveSignOut: '[x] Remove & sign out',
  footerRemoveKeep: '[n / Esc] Keep',
  footerRunningDaemon: '[Enter] Switch & restart daemon',
  footerCloseApp: '[Enter] Close App & switch',
  footerCloseAppAndDaemon: '[Enter] Close App/daemon & switch',
  footerRecheckEnter: '[Enter] Re-check',
  footerRecheckR: '[r] Re-check',
  footerForceSwitch: '[f] Force switch',
  footerForceAdd: '[f] Continue anyway',
  footerCancel: '[Esc] Cancel',
  footerGuidedCancel: (previousLabel) =>
    `[Esc] Cancel${previousLabel !== null ? ` & try to restore "${previousLabel}"` : ''}`,
  footerWorking: 'Working...',
  footerEmptySave: '[Enter] Save',
  footerAdd: '[a] Add',
  footerRefresh: '[r] Refresh',
  footerQuit: '[q] Quit',
  footerMove: '[↑↓/1-9] Move',
  footerMoveCompact: '↑↓',
  footerSwitch: '[Enter] Switch',
  footerSync: '[Enter] Sync',
  footerSave: '[s] Save',
  footerUndo: (alias) => `[u] Switch back to ${alias}`,
  footerRename: '[r] Rename',
  footerRemove: '[d] Remove',
  renameTitle: (alias) => `Rename "${alias}"`,
  promptNewAlias: 'New alias: ',
  promptAlias: 'Alias: ',
  saveTitle: (identity) => `Save ${identity}`,
  detectedTitle: (identity) => `3/3  Detected ${identity}`,
  toastRefreshedStatus: 'Refreshed Codex credential status.',
  workingSwitching: (alias) => `Switching to "${alias}"...`,
  toastSyncedRefreshed: (alias) => `Synced refreshed credential for "${alias}".`,
  toastSwitched: (fromAlias, targetIdentity) => `Switched ${fromAlias} ${GLYPH.arrow} ${targetIdentity}`,
  toastAutoSaved: (alias) => `auto-saved "${alias}"`,
  toastSynced: (alias) => `synced "${alias}"`,
  toastRestartedApp: 'restarted App',
  toastAppRestartReason: (reason) => `App restart ${GLYPH.dot} ${reason}`,
  toastRestartedDaemon: 'restarted daemon',
  toastNoActiveSessionSave: 'No active Codex session found. Run "codex login" first.',
  toastCancelledAddRestored: (alias) => `Cancelled add ${GLYPH.dot} restored "${alias}".`,
  toastCancelledAdd: 'Cancelled add flow.',
  workingPreparingAdd: '1/3  Backing up the current login...',
  guidedAddSameAccountHint: (identity) =>
    `Detected same account (${identity}). Sign in with a different Codex account or workspace.`,
  workingSaving: 'Saving to OS keyring vault...',
  toastSaved: (created, identity) => `${created ? 'Saved' : 'Updated'} ${identity}.`,
  toastRenameCancelled: 'Rename cancelled.',
  toastRenamed: (fromAlias, toAlias) => `Renamed "${fromAlias}" ${GLYPH.arrow} "${toAlias}".`,
  toastAdded: (identity) => `Added ${identity}.`,
  workingRemoving: (alias) => `Removing "${alias}" from OS keyring vault...`,
  toastRemovedActive: (alias) => `Removed "${alias}" from vault (active session kept intact).`,
  toastRemovedSignedOut: (alias) => `Removed "${alias}" from vault and signed out`,
  toastRemoved: (alias) => `Removed "${alias}" from OS keyring vault.`,
  switchPhase: (phase, detail) => {
    switch (phase) {
      case 'checking':
        return 'Checking Codex store & active sessions...';
      case 'stopping-app':
        return 'Stopping Codex desktop app...';
      case 'stopping-daemon':
        return 'Stopping Codex daemon...';
      case 'saving-unsaved':
        return detail !== undefined ? `Saving "${detail}" to OS keyring vault...` : 'Saving active session to vault...';
      case 'syncing-previous':
        return detail !== undefined
          ? `Syncing refreshed credential for "${detail}"...`
          : 'Syncing refreshed credential...';
      case 'writing-active':
        return detail !== undefined ? `Writing "${detail}" to Codex store...` : 'Writing active Codex credential...';
      case 'verifying':
        return 'Verifying readback digest...';
      case 'restarting-app':
        return 'Gracefully restarting Codex desktop app...';
      case 'restarting-daemon':
        return 'Restarting Codex daemon...';
    }
  },
};

const ZH_TUI: TuiMessages = {
  labelAccount: '账号',
  labelLogin: '登录身份',
  labelLastSwitch: '上次切入',
  labelWorkspace: '工作区',
  footerDetails: '[i] 详情',
  footerHide: '[i/Esc] 收起',
  footerEmptyAdd: '[Enter/a] 添加',
  footerCheck: '[Enter] 刷新',
  vaultSummary: (count) => `已保存 ${count} 个账号`,
  labelActive: '当前  ',
  labelQuota: '额度  ',
  quotaRefreshing: '正在由 Codex 查询额度...',
  footerQuota: '[g] 额度',
  footerCancelQuota: '[Esc] 取消查询',
  toastQuotaAccountChanged: '当前账号已变更，请重新刷新额度。',
  toastQuotaUnavailable: '无法核实额度，请在新开的 Codex 中输入 /status。',
  labelStore: '存储  ',
  storeStrip: (mode, location) => `Codex ${mode} ${GLYPH.dot} 活跃槽: ${formatActiveLocationLabel(location, 'zh')}`,
  unknownAccount: '(未知账号)',
  activeSessionFallback: '当前会话',
  currentSessionFallback: '当前会话',
  newAccountFallback: '新账号',
  previousAccountFallback: '原账号',
  noneAccount: '无',
  tagRefreshedAutoSync: ` ${GLYPH.dot} 已刷新（切号自动同步）`,
  tagUnsaved: '未保存',
  notSignedIn: '未登录',
  ideLabel: (host) => formatIdeProcessLabel(host, 'zh'),
  processJoin: (labels) =>
    labels.length <= 1 ? (labels[0] ?? '') : `${labels.slice(0, -1).join('、')} 与 ${labels[labels.length - 1] ?? ''}`,
  processProbeUnknown: '无法确认 Codex 进程状态',
  processExitBeforeSwitch: (procLabel) => `切换前请先退出 ${procLabel}。`,
  processRestartableNotice: (procLabel) => `${procLabel} 运行中，按 Enter 可先关闭再切换。`,
  emptySignedInSaveHint: (aliasHint) => `按 Enter 保存为 "${aliasHint}"，也可修改别名。`,
  emptySignIn: '按 Enter 添加账号，或运行 "codex login" 后按 [r] 刷新。',
  settledActive: '当前活跃',
  confirmRemoveTitle: (label) => `确认从系统钥匙串 Vault 删除 "${label}"？`,
  confirmRemoveHint: '只删除备份，当前 Codex 登录态不受影响。',
  confirmRemoveActiveHint: '该账号当前处于登录态。[y] 仅删备份并保留登录；[x] 删除并同时登出。',
  confirmUnsavedTitle: '当前 Codex 登录尚未保存。',
  footerUnsaved: (alias, action) => {
    const verb = action === 'switch' ? '切换' : '添加';
    return `[Enter] 保存为 "${alias}" 并${verb}  [d] 丢弃并${verb}  [Esc] 取消`;
  },
  confirmRunningDetails: (details) => `运行中: ${details}`,
  confirmBlockedHint: '请先退出以上会话再切换，避免多号并行或刷新令牌覆盖新登录。',
  confirmRestartableHint: '切换前将先关闭 Codex.app，避免刷新令牌覆盖新登录。',
  confirmProbeFailedHint: '无法确认 Codex 进程状态。切换前请先退出活跃会话。',
  confirmAddRunningHint: '添加账号会暂时清空当前登录，请先退出运行中的会话。',
  guidedAddTitle: '2/3  等待新账号登录',
  guidedAddAutoSaved: (alias) => `已自动保存原账号 "${alias}"。`,
  guidedAddBackedUp: (label) => `已备份原账号 "${label}"。`,
  guidedAddInstructions: '请在另一个终端运行 "codex login"，或在 Codex.app 中登录。',
  waitingForLogin: '等待登录',
  resize: '请放大终端',
  toastKeptUnsaved: '已取消添加。新登录已保留，尚未保存，按 [s] 保存。',
  toastKeptLogin: '已取消添加，保留当前登录。',
  footerInput: '[Enter] 确认  [Esc] 取消',
  footerInputRename: '[Enter] 确认  [Ctrl+U] 清空  [Esc] 取消',
  inputDefaultHint: (placeholder) => `（回车默认: ${placeholder}）`,
  footerRemoveConfirm: '[y] 删除',
  footerRemoveActiveBackup: '[y] 仅删备份',
  footerRemoveSignOut: '[x] 删除并登出',
  footerRemoveKeep: '[n / Esc] 保留',
  footerRunningDaemon: '[Enter] 切换并重启 daemon',
  footerCloseApp: '[Enter] 关闭 App 并切换',
  footerCloseAppAndDaemon: '[Enter] 关闭 App/daemon 并切换',
  footerRecheckEnter: '[Enter] 重新检测',
  footerRecheckR: '[r] 重新检测',
  footerForceSwitch: '[f] 强行切换',
  footerForceAdd: '[f] 仍要继续',
  footerCancel: '[Esc] 取消',
  footerGuidedCancel: (previousLabel) => `[Esc] 取消${previousLabel !== null ? `并尝试恢复 "${previousLabel}"` : ''}`,
  footerWorking: '处理中...',
  footerEmptySave: '[Enter] 保存',
  footerAdd: '[a] 添加',
  footerRefresh: '[r] 刷新',
  footerQuit: '[q] 退出',
  footerMove: '[↑↓/1-9] 移动',
  footerMoveCompact: '↑↓',
  footerSwitch: '[Enter] 切换',
  footerSync: '[Enter] 同步',
  footerSave: '[s] 保存',
  footerUndo: (alias) => `[u] 切回 ${alias}`,
  footerRename: '[r] 重命名',
  footerRemove: '[d] 删除',
  renameTitle: (alias) => `重命名 "${alias}"`,
  promptNewAlias: '新别名: ',
  promptAlias: '别名: ',
  saveTitle: (identity) => `保存 ${identity}`,
  detectedTitle: (identity) => `3/3  检测到新账号 ${identity}`,
  toastRefreshedStatus: '已刷新 Codex 凭据状态。',
  workingSwitching: (alias) => `正在切换到 "${alias}"...`,
  toastSyncedRefreshed: (alias) => `已同步 "${alias}" 刷新后的凭据。`,
  toastSwitched: (fromAlias, targetIdentity) => `已切换 ${fromAlias} ${GLYPH.arrow} ${targetIdentity}`,
  toastAutoSaved: (alias) => `已自动保存 "${alias}"`,
  toastSynced: (alias) => `已同步 "${alias}"`,
  toastRestartedApp: '已重启 App',
  toastAppRestartReason: (reason) => `App 重启 ${GLYPH.dot} ${reason}`,
  toastRestartedDaemon: '已重启 daemon',
  toastNoActiveSessionSave: '未检测到活跃 Codex 会话，请先运行 "codex login"。',
  toastCancelledAddRestored: (alias) => `已取消添加 ${GLYPH.dot} 已恢复 "${alias}"。`,
  toastCancelledAdd: '已取消添加流程。',
  workingPreparingAdd: '1/3  正在备份当前登录...',
  guidedAddSameAccountHint: (identity) => `检测到同一账号（${identity}），请改用其他 Codex 账号或工作区登录。`,
  workingSaving: '正在写入系统钥匙串 Vault...',
  toastSaved: (created, identity) => `${created ? '已保存' : '已更新'} ${identity}。`,
  toastRenameCancelled: '已取消重命名。',
  toastRenamed: (fromAlias, toAlias) => `已重命名 "${fromAlias}" ${GLYPH.arrow} "${toAlias}"。`,
  toastAdded: (identity) => `已添加 ${identity}。`,
  workingRemoving: (alias) => `正在从系统钥匙串 Vault 删除 "${alias}"...`,
  toastRemovedActive: (alias) => `已从 Vault 删除 "${alias}"（当前活跃登录态保持不变）。`,
  toastRemovedSignedOut: (alias) => `已从 Vault 删除 "${alias}" 并登出`,
  toastRemoved: (alias) => `已从系统钥匙串 Vault 删除 "${alias}"。`,
  switchPhase: (phase, detail) => {
    switch (phase) {
      case 'checking':
        return '正在检查 Codex 凭据存储与运行中会话...';
      case 'stopping-app':
        return '正在关闭 Codex 桌面端...';
      case 'stopping-daemon':
        return '正在停止 Codex daemon...';
      case 'saving-unsaved':
        return detail !== undefined ? `正在将 "${detail}" 存入系统钥匙串 Vault...` : '正在保存当前会话至 Vault...';
      case 'syncing-previous':
        return detail !== undefined ? `正在同步 "${detail}" 刷新后的凭据...` : '正在同步刷新后的凭据...';
      case 'writing-active':
        return detail !== undefined ? `正在将 "${detail}" 写入 Codex 活跃存储...` : '正在写入 Codex 活跃凭据...';
      case 'verifying':
        return '正在回读校验摘要...';
      case 'restarting-app':
        return '正在重启 Codex 桌面端...';
      case 'restarting-daemon':
        return '正在重启 Codex daemon...';
    }
  },
};

const TUI_MESSAGES: Readonly<Record<CliLocale, TuiMessages>> = {
  en: EN_TUI,
  zh: ZH_TUI,
};

export function getTuiMessages(locale: CliLocale = 'en'): TuiMessages {
  return TUI_MESSAGES[locale];
}
