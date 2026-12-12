import type {
  CliLocale,
  CodexActiveLocation,
  CodexStoreMode,
  RunningProcessInfo,
  SwitchProgressPhase,
} from '../types.ts';
import { GLYPH } from './ui-tokens.ts';

const VALID_EN_TAGS: ReadonlySet<string> = new Set(['en', 'en-us', 'en-gb']);
const VALID_ZH_TAGS: ReadonlySet<string> = new Set(['zh', 'zh-cn', 'zh-hans', 'zh-hant', 'zh-tw', 'zh-hk']);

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

export function resolveCliLocale(flagLang: CliLocale | undefined): CliLocale {
  return flagLang ?? 'en';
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

export function formatActiveLocationLabel(location: CodexActiveLocation, locale: CliLocale = 'en'): string {
  if (locale === 'zh') {
    if (location === 'keyring') return '钥匙串';
    if (location === 'file') return 'auth.json';
    return '无';
  }
  return location === 'file' ? 'auth.json' : location;
}

export function formatSwitchPhaseText(phase: SwitchProgressPhase, detail?: string, locale: CliLocale = 'en'): string {
  return TUI_MESSAGES[locale].switchPhase(phase, detail);
}

export interface TuiMessages {
  readonly vaultSummary: (count: number) => string;
  readonly headerBadgeWide: (mode: CodexStoreMode) => string;
  readonly headerBadgeNarrow: (mode: CodexStoreMode) => string;
  readonly labelActive: string;
  readonly labelStore: string;
  readonly labelNotice: string;
  readonly storeStrip: (mode: CodexStoreMode, location: CodexActiveLocation) => string;
  readonly unknownAccount: string;
  readonly activeSessionFallback: string;
  readonly currentSessionFallback: string;
  readonly newAccountFallback: string;
  readonly previousAccountFallback: string;
  readonly noneAccount: string;
  readonly tagRefreshedAutoSync: string;
  readonly tagVaulted: string;
  readonly tagUnsaved: string;
  readonly notSignedIn: string;
  readonly processBoth: string;
  readonly processProbeUnknown: string;
  readonly processRunning: (procLabel: string) => string;
  readonly emptySignedInReady: (identity: string) => string;
  readonly emptySignedInSaveHint: (aliasHint: string) => string;
  readonly emptyNoAccounts: string;
  readonly emptySignIn: string;
  readonly settledActive: string;
  readonly confirmRemoveTitle: (label: string) => string;
  readonly confirmRemoveHint: string;
  readonly confirmUnsavedTitle: string;
  readonly footerUnsaved: (alias: string) => string;
  readonly confirmRunningTitle: (procLabel: string) => string;
  readonly confirmRunningHint: string;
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
  readonly footerRemoveConfirm: string;
  readonly footerRemoveKeep: string;
  readonly footerRunningApp: string;
  readonly footerRunningCli: string;
  readonly footerAddRunning: string;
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
  readonly footerUndoCompact: string;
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
  readonly toastAlreadyActive: (alias: string) => string;
  readonly toastSwitched: (fromAlias: string, targetIdentity: string) => string;
  readonly toastWrittenLocation: (location: CodexActiveLocation) => string;
  readonly toastAutoSaved: (alias: string) => string;
  readonly toastSynced: (alias: string) => string;
  readonly toastRestartedApp: string;
  readonly toastAppRestartReason: (reason: string) => string;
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
  readonly toastRemoved: (alias: string) => string;
  readonly switchPhase: (phase: SwitchProgressPhase, detail?: string) => string;
}

const EN_TUI: TuiMessages = {
  vaultSummary: (count) => `${count} saved account${count === 1 ? '' : 's'}`,
  headerBadgeWide: (mode) => `${GLYPH.dot} Zero-Network ${GLYPH.dot} OS Keyring Vault ${GLYPH.dot} Codex ${mode}`,
  headerBadgeNarrow: (mode) => `${GLYPH.dot} OS Keyring ${GLYPH.dot} ${mode}`,
  labelActive: 'Active  ',
  labelStore: 'Store   ',
  labelNotice: 'Notice  ',
  storeStrip: (mode, location) => `Codex ${mode} ${GLYPH.dot} active: ${formatActiveLocationLabel(location, 'en')}`,
  unknownAccount: '(unknown account)',
  activeSessionFallback: 'active session',
  currentSessionFallback: 'current session',
  newAccountFallback: 'new account',
  previousAccountFallback: 'previous account',
  noneAccount: 'none',
  tagRefreshedAutoSync: ` ${GLYPH.dot} refreshed (auto-syncs)`,
  tagVaulted: ` ${GLYPH.dot} vaulted`,
  tagUnsaved: 'Unsaved',
  notSignedIn: 'Not signed in',
  processBoth: 'Codex.app & Codex CLI',
  processProbeUnknown: 'Codex process status unknown',
  processRunning: (procLabel) => `${procLabel} running`,
  emptySignedInReady: (identity) => `Ready to save ${identity} into OS keyring vault.`,
  emptySignedInSaveHint: (aliasHint) => `Press [s] or Enter, then confirm "${aliasHint}"`,
  emptyNoAccounts: 'No saved accounts yet.',
  emptySignIn: 'Run "codex login" in another terminal, then press [s] to save.',
  settledActive: 'active',
  confirmRemoveTitle: (label) => `Remove "${label}" from OS keyring vault?`,
  confirmRemoveHint: 'Your active Codex login will stay signed in.',
  confirmUnsavedTitle: 'Current Codex login is unsaved.',
  footerUnsaved: (alias) => `[Enter] Save as "${alias}" & switch  [d] Discard & switch  [Esc] Cancel`,
  confirmRunningTitle: (procLabel) => `${procLabel} is running`,
  confirmRunningHint: '(keeps old session until restarted)',
  confirmAddRunningHint: '(guided add clears the active Codex slot while waiting)',
  guidedAddTitle: '2/3  Waiting for a new login',
  guidedAddAutoSaved: (alias) => `Auto-saved "${alias}" before clearing active slot.`,
  guidedAddBackedUp: (label) => `Backed up "${label}" before clearing active slot.`,
  guidedAddInstructions: 'Run "codex login" in another terminal or sign in via Codex.app.',
  waitingForLogin: 'Waiting for login',
  resize: 'Enlarge terminal',
  toastKeptUnsaved: 'Cancelled add. Kept the new login unsaved. Press [s] to save.',
  toastKeptLogin: 'Cancelled add. Kept the current login.',
  footerInput: '[Enter] Confirm  [Esc] Cancel',
  footerRemoveConfirm: '[y] Remove',
  footerRemoveKeep: '[n / Esc] Keep',
  footerRunningApp: '[Enter] Switch & restart App  [s] Switch only  [Esc] Cancel',
  footerRunningCli: '[Enter] Switch anyway  [Esc] Cancel',
  footerAddRunning: '[Enter] Continue add  [Esc] Cancel',
  footerGuidedCancel: (previousLabel) =>
    `[Esc] Cancel${previousLabel !== null ? ` & try to restore "${previousLabel}"` : ''}`,
  footerWorking: 'Working safely inside OS keyring vault...',
  footerEmptySave: '[Enter] Save',
  footerAdd: '[a] Add',
  footerRefresh: '[r] Refresh',
  footerQuit: '[q] Quit',
  footerMove: '[↑↓/1-9] Move',
  footerMoveCompact: '↑↓',
  footerSwitch: '[Enter] Switch',
  footerSync: '[Enter] Sync',
  footerSave: '[s] Save',
  footerUndo: (alias) => `[u] Undo -> ${alias}`,
  footerUndoCompact: '[u] Undo',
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
  toastAlreadyActive: (alias) => `"${alias}" is already active.`,
  toastSwitched: (fromAlias, targetIdentity) => `Switched ${fromAlias} ${GLYPH.arrow} ${targetIdentity}`,
  toastWrittenLocation: (location) => `via ${formatActiveLocationLabel(location, 'en')}`,
  toastAutoSaved: (alias) => `auto-saved "${alias}"`,
  toastSynced: (alias) => `synced "${alias}"`,
  toastRestartedApp: 'restarted App',
  toastAppRestartReason: (reason) => `App restart ${GLYPH.dot} ${reason}`,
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
  toastRemoved: (alias) => `Removed "${alias}" from OS keyring vault.`,
  switchPhase: (phase, detail) => {
    switch (phase) {
      case 'checking':
        return 'Checking Codex store & active sessions...';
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
    }
  },
};

const ZH_TUI: TuiMessages = {
  vaultSummary: (count) => `已保存 ${count} 个账号`,
  headerBadgeWide: (mode) => `${GLYPH.dot} 零网络请求 ${GLYPH.dot} 系统钥匙串 Vault ${GLYPH.dot} Codex ${mode}`,
  headerBadgeNarrow: (mode) => `${GLYPH.dot} 系统钥匙串 ${GLYPH.dot} ${mode}`,
  labelActive: '当前  ',
  labelStore: '存储  ',
  labelNotice: '提示  ',
  storeStrip: (mode, location) => `Codex ${mode} ${GLYPH.dot} 活跃槽: ${formatActiveLocationLabel(location, 'zh')}`,
  unknownAccount: '(未知账号)',
  activeSessionFallback: '当前会话',
  currentSessionFallback: '当前会话',
  newAccountFallback: '新账号',
  previousAccountFallback: '原账号',
  noneAccount: '无',
  tagRefreshedAutoSync: ` ${GLYPH.dot} 已刷新（切号自动同步）`,
  tagVaulted: ` ${GLYPH.dot} 已保存`,
  tagUnsaved: '未保存',
  notSignedIn: '未登录',
  processBoth: 'Codex.app 与 Codex CLI',
  processProbeUnknown: '无法确认 Codex 进程状态',
  processRunning: (procLabel) => `${procLabel} 运行中`,
  emptySignedInReady: (identity) => `已检测到当前会话 ${identity}，可直接存入系统钥匙串 Vault。`,
  emptySignedInSaveHint: (aliasHint) => `按 [s] 或 Enter，再确认别名 "${aliasHint}"`,
  emptyNoAccounts: '暂无已保存账号。',
  emptySignIn: '请在另一个终端运行 "codex login"，再按 [s] 保存。',
  settledActive: '当前活跃',
  confirmRemoveTitle: (label) => `确认从系统钥匙串 Vault 删除 "${label}"？`,
  confirmRemoveHint: '只删除备份，当前 Codex 登录态不受影响。',
  confirmUnsavedTitle: '当前 Codex 登录尚未保存。',
  footerUnsaved: (alias) => `[Enter] 保存为 "${alias}" 并切换  [d] 放弃并切换  [Esc] 取消`,
  confirmRunningTitle: (procLabel) => `${procLabel} 正在运行`,
  confirmRunningHint: '（重启前仍沿用旧会话）',
  confirmAddRunningHint: '（引导添加期间会暂时清空当前活跃凭据槽）',
  guidedAddTitle: '2/3  等待新账号登录',
  guidedAddAutoSaved: (alias) => `已自动保存原账号 "${alias}"。`,
  guidedAddBackedUp: (label) => `已备份原账号 "${label}"。`,
  guidedAddInstructions: '请在另一个终端运行 "codex login"，或在 Codex.app 中登录。',
  waitingForLogin: '等待登录',
  resize: '请放大终端',
  toastKeptUnsaved: '已取消添加。新登录已保留，尚未保存，按 [s] 保存。',
  toastKeptLogin: '已取消添加，保留当前登录。',
  footerInput: '[Enter] 确认  [Esc] 取消',
  footerRemoveConfirm: '[y] 删除',
  footerRemoveKeep: '[n / Esc] 保留',
  footerRunningApp: '[Enter] 切换并重启 App  [s] 仅切换  [Esc] 取消',
  footerRunningCli: '[Enter] 仍要切换  [Esc] 取消',
  footerAddRunning: '[Enter] 仍要继续  [Esc] 取消',
  footerGuidedCancel: (previousLabel) => `[Esc] 取消${previousLabel !== null ? `并尝试恢复 "${previousLabel}"` : ''}`,
  footerWorking: '正在安全操作系统钥匙串 Vault...',
  footerEmptySave: '[Enter] 保存',
  footerAdd: '[a] 添加',
  footerRefresh: '[r] 刷新',
  footerQuit: '[q] 退出',
  footerMove: '[↑↓/1-9] 移动',
  footerMoveCompact: '↑↓',
  footerSwitch: '[Enter] 切换',
  footerSync: '[Enter] 同步',
  footerSave: '[s] 保存',
  footerUndo: (alias) => `[u] 撤销 -> ${alias}`,
  footerUndoCompact: '[u] 撤销',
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
  toastAlreadyActive: (alias) => `"${alias}" 已是当前活跃账号。`,
  toastSwitched: (fromAlias, targetIdentity) => `已切换 ${fromAlias} ${GLYPH.arrow} ${targetIdentity}`,
  toastWrittenLocation: (location) => `写入 ${formatActiveLocationLabel(location, 'zh')}`,
  toastAutoSaved: (alias) => `已自动保存 "${alias}"`,
  toastSynced: (alias) => `已同步 "${alias}"`,
  toastRestartedApp: '已重启 App',
  toastAppRestartReason: (reason) => `App 重启 ${GLYPH.dot} ${reason}`,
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
  toastRemoved: (alias) => `已从系统钥匙串 Vault 删除 "${alias}"。`,
  switchPhase: (phase, detail) => {
    switch (phase) {
      case 'checking':
        return '正在检查 Codex 凭据存储与运行中会话...';
      case 'saving-unsaved':
        return detail !== undefined ? `正在将 "${detail}" 存入系统钥匙串 Vault...` : '正在保存当前会话至 Vault...';
      case 'syncing-previous':
        return detail !== undefined ? `正在同步 "${detail}" 刷新后的凭据...` : '正在同步刷新后的凭据...';
      case 'writing-active':
        return detail !== undefined ? `正在将 "${detail}" 写入 Codex 活跃存储...` : '正在写入 Codex 活跃凭据...';
      case 'verifying':
        return '正在回读校验摘要...';
      case 'restarting-app':
        return '正在优雅重启 Codex 桌面端...';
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
