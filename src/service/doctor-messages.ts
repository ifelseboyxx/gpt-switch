import type { CliLocale, CodexActiveLocation, CodexActiveStoreHealth, CodexStoreMode } from '../types.ts';

export interface DoctorMessages {
  readonly nodeSatisfies: (version: string, range: string) => string;
  readonly nodeUnsupported: (version: string, range: string) => string;
  readonly keyringSummary: (backend: string, ok: boolean) => string;
  readonly keyringDetail: (rawDetail: string, ok: boolean) => string;
  readonly keyringDetailFallback: (ok: boolean) => string;
  readonly storeUnavailableSummary: (mode: CodexStoreMode) => string;
  readonly storeUnavailableDetail: (rawDetail: string) => string;
  readonly storeUnavailableFallback: string;
  readonly storeSplitBrainSummary: (mode: CodexStoreMode) => string;
  readonly storeSplitBrainDetail: (mode: CodexStoreMode, keyringAccount: string, authPath: string) => string;
  readonly storeReadySummary: (mode: CodexStoreMode) => string;
  readonly storeReadyDetail: (storeHealth: CodexActiveStoreHealth) => string;
  readonly storeReadyFallback: string;
  readonly switchHomeSymlink: string;
  readonly switchHomeNotDir: string;
  readonly switchHomeAncestorFail: string;
  readonly switchHomeCreateOnSave: string;
  readonly switchHomeOk: string;
  readonly helperNotFound: string;
  readonly helperOkSummary: string;
  readonly helperWarnSummary: (count: number) => string;
  readonly helperWarnDetail: (shown: string, resolved: string) => string;
  readonly indexOkSummary: (count: number) => string;
  readonly indexFailSummary: string;
  readonly indexFailFallback: string;
  readonly activeEmptySummary: (mode: CodexStoreMode) => string;
  readonly activeEmptyDetail: string;
  readonly activeUnsavedSummary: (label: string, location: CodexActiveLocation) => string;
  readonly activeUnsavedDetail: string;
  readonly activeMatchedSummary: (alias: string, label: string, location: CodexActiveLocation) => string;
  readonly activeDriftedDetail: string;
  readonly activeFailSummary: string;
  readonly activeFailFallback: string;
  readonly vaultIssueUnreadable: (alias: string) => string;
  readonly vaultIssueMissing: (alias: string) => string;
  readonly vaultIssueIdentity: (alias: string) => string;
  readonly vaultIssueFingerprint: (alias: string) => string;
  readonly vaultFailSummary: (issueCount: number, total: number) => string;
  readonly vaultFailDetail: (issues: readonly string[]) => string;
  readonly vaultOkSummary: (total: number) => string;
  readonly processesWarnSummary: (count: number) => string;
  readonly processesWarnDetailWithDaemon: (detailList: string) => string;
  readonly processesOkSummary: string;
  readonly processesProbeFailSummary: string;
  readonly processesProbeFailFallback: string;
}

function formatZhLocation(location: CodexActiveLocation): string {
  if (location === 'file') return 'auth.json';
  if (location === 'keyring') return 'Keyring';
  return location;
}

function localizeZhKeyringDetail(rawDetail: string, ok: boolean): string {
  if (!ok) return rawDetail;
  if (rawDetail === 'Default login keychain is accessible.') return '默认登录钥匙串可正常访问。';
  if (rawDetail.startsWith('Custom keychain accessible: ')) {
    return `自定义钥匙串可正常访问: ${rawDetail.slice('Custom keychain accessible: '.length)}`;
  }
  if (rawDetail === 'PowerShell P/Invoke backend is available.') return 'PowerShell P/Invoke 凭据后端可用。';
  if (rawDetail === 'secret-tool is available.') return 'secret-tool 凭据后端可用。';
  return rawDetail;
}

function localizeZhStoreUnavailableDetail(rawDetail: string): string {
  if (rawDetail.startsWith('Codex cli_auth_credentials_store is set to "ephemeral".')) {
    return 'Codex 当前凭据模式为 ephemeral（仅存于进程内存），无法在外部读取或切换。请在 config.toml 中将 cli_auth_credentials_store 改为 "keyring"、"auto" 或 "file"。';
  }
  if (rawDetail.startsWith('Codex CLI on Windows in "keyring" mode')) {
    return 'Windows 下的 Codex keyring 模式使用内部 Secrets 后端，无法直接管理。请在 config.toml 中将 cli_auth_credentials_store 改为 "file"（或 "auto"）。';
  }
  if (rawDetail.startsWith('CODEX_HOME path is not a directory: ')) {
    return `CODEX_HOME 路径不是目录：${rawDetail.slice('CODEX_HOME path is not a directory: '.length)}`;
  }
  if (rawDetail === 'Failed to probe Codex keyring entry.') {
    return '无法探测 Codex Keyring 条目。';
  }
  return rawDetail;
}

function localizeZhStoreReadyDetail(storeHealth: CodexActiveStoreHealth): string {
  if (storeHealth.mode === 'file') {
    return storeHealth.authFilePresent
      ? 'Codex file 存储就绪（已存在 auth.json）。'
      : 'Codex file 存储就绪（当前无活跃 auth.json）。';
  }
  if (
    storeHealth.mode === 'auto' &&
    storeHealth.detail === 'Windows auto mode uses auth.json because Codex Windows Secrets keyring storage is opaque.'
  ) {
    return 'Windows auto 模式使用 auth.json，因为 Codex 的 Windows Secrets Keyring 存储不可直接读取。';
  }
  if (storeHealth.keyringEntryPresent === true) {
    return `Codex ${storeHealth.mode} 存储就绪（Keyring 中存在活跃条目）。`;
  }
  if (storeHealth.keyringEntryPresent === false) {
    return `Codex ${storeHealth.mode} 存储就绪（Keyring 中暂无活跃条目）。`;
  }
  return storeHealth.detail;
}

const EN_DOCTOR: DoctorMessages = {
  nodeSatisfies: (version, range) => `Node ${version} satisfies ${range}`,
  nodeUnsupported: (version, range) => `Node ${version} does not satisfy ${range}`,
  keyringSummary: (backend) => backend,
  keyringDetail: (rawDetail) => rawDetail,
  keyringDetailFallback: (ok) => (ok ? 'Keyring accessible.' : 'Keyring unavailable.'),
  storeUnavailableSummary: (mode) => `Codex credential store (${mode}) unavailable`,
  storeUnavailableDetail: (rawDetail) => rawDetail,
  storeUnavailableFallback: 'Codex credential store check failed.',
  storeSplitBrainSummary: (mode) => `Codex credential store (${mode}) has both keyring entry and auth.json`,
  storeSplitBrainDetail: (mode, keyringAccount, authPath) =>
    `Both OS keyring (${keyringAccount}) and ${authPath} are present. Keyring takes precedence in "${mode}" mode; remove stale auth.json or re-switch with "gpt-switch use".`,
  storeReadySummary: (mode) => `Codex credential store (${mode}) ready`,
  storeReadyDetail: (storeHealth) => storeHealth.detail,
  storeReadyFallback: 'Codex credential store ready.',
  switchHomeSymlink: 'Switch home directory is a symlink (rejected for security)',
  switchHomeNotDir: 'Switch home path exists but is not a directory',
  switchHomeAncestorFail: 'Switch home ancestor path failed security boundary check',
  switchHomeCreateOnSave: 'Switch home will be created on first save (mode 0700)',
  switchHomeOk: 'Switch home directory OK',
  helperNotFound: 'not found',
  helperOkSummary: 'Helper binaries resolve from absolute locations only',
  helperWarnSummary: (count) =>
    `PATH contains ${count} relative or empty entr${count === 1 ? 'y' : 'ies'}; gpt-switch ignores them`,
  helperWarnDetail: (shown, resolved) =>
    `Ignored PATH entries: ${shown}. Resolved: ${resolved}. Remove relative entries from PATH.`,
  indexOkSummary: (count) => `Sanitized account index valid (${count} saved account${count === 1 ? '' : 's'})`,
  indexFailSummary: 'Account index unreadable or invalid',
  indexFailFallback: 'Account index error.',
  activeEmptySummary: (mode) => `No active Codex session found (${mode} store)`,
  activeEmptyDetail: 'Sign in with "codex login" or switch to a saved account with "gpt-switch use".',
  activeUnsavedSummary: (label, location) => `Active session (${label}) via ${location} is not yet saved in vault`,
  activeUnsavedDetail: 'Run "gpt-switch save" to archive it safely.',
  activeMatchedSummary: (alias, label, location) =>
    `Active session matched saved account "${alias}" (${label}) via ${location}`,
  activeDriftedDetail: 'Active token has refreshed since last save; will auto-sync on next switch.',
  activeFailSummary: 'Failed to inspect active Codex credential',
  activeFailFallback: 'Active credential check error.',
  vaultIssueUnreadable: (alias) => `"${alias}" (unreadable, check keyring access and chunk integrity)`,
  vaultIssueMissing: (alias) => `"${alias}" (missing)`,
  vaultIssueIdentity: (alias) => `"${alias}" (identity mismatch)`,
  vaultIssueFingerprint: (alias) => `"${alias}" (fingerprint mismatch)`,
  vaultFailSummary: (issueCount, total) =>
    `Vault integrity issues in ${issueCount} of ${total} saved account${total === 1 ? '' : 's'}`,
  vaultFailDetail: (issues) =>
    `${issues.join(', ')}. For each missing or mismatched backup, sign in to that account and run "gpt-switch save".`,
  vaultOkSummary: (total) => `All ${total} vaulted keyring slot${total === 1 ? '' : 's'} verified`,
  processesWarnSummary: (count) => `Detected ${count} running Codex process${count === 1 ? '' : 'es'}`,
  processesWarnDetailWithDaemon: (detailList) =>
    `${detailList}. If you switched without restarting the daemon, run "codex app-server daemon restart".`,
  processesOkSummary: 'No running Codex processes detected',
  processesProbeFailSummary: 'Unable to probe running Codex processes',
  processesProbeFailFallback: 'Process probe failed.',
};

const ZH_DOCTOR: DoctorMessages = {
  nodeSatisfies: (version, range) => `Node ${version} 满足版本要求（${range}）`,
  nodeUnsupported: (version, range) => `Node ${version} 不满足版本要求（${range}）`,
  keyringSummary: (backend, ok) => (ok ? `Keyring 可用（${backend}）` : `Keyring 不可用（${backend}）`),
  keyringDetail: localizeZhKeyringDetail,
  keyringDetailFallback: (ok) => (ok ? 'Keyring 可正常访问。' : 'Keyring 不可用。'),
  storeUnavailableSummary: (mode) => `Codex 凭据存储（${mode}）不可用`,
  storeUnavailableDetail: localizeZhStoreUnavailableDetail,
  storeUnavailableFallback: 'Codex 凭据存储检查失败。',
  storeSplitBrainSummary: (mode) => `Codex 凭据存储（${mode}）同时存在 Keyring 条目与 auth.json`,
  storeSplitBrainDetail: (mode, keyringAccount, authPath) =>
    `系统 Keyring（${keyringAccount}）与 ${authPath} 同时存在。在 "${mode}" 模式下 Keyring 优先；请删除过期的 auth.json 或运行 "gpt-switch use" 重新切换。`,
  storeReadySummary: (mode) => `Codex 凭据存储（${mode}）就绪`,
  storeReadyDetail: localizeZhStoreReadyDetail,
  storeReadyFallback: 'Codex 凭据存储就绪。',
  switchHomeSymlink: '配置目录为符号链接（出于安全原因已拒绝）',
  switchHomeNotDir: '配置目录路径已存在但不是目录',
  switchHomeAncestorFail: '配置目录上级路径未通过安全边界检查',
  switchHomeCreateOnSave: '配置目录将在首次保存时自动创建（权限 0700）',
  switchHomeOk: '配置目录正常',
  helperNotFound: '未找到',
  helperOkSummary: '辅助二进制均仅从绝对路径解析',
  helperWarnSummary: (count) => `PATH 包含 ${count} 个相对路径或空项；gpt-switch 会自动忽略它们`,
  helperWarnDetail: (shown, resolved) =>
    `已忽略的 PATH 项: ${shown}。已解析: ${resolved}。建议从 PATH 移除相对路径项。`,
  indexOkSummary: (count) => `脱敏账号索引有效（已保存 ${count} 个账号）`,
  indexFailSummary: '账号索引无法读取或格式无效',
  indexFailFallback: '账号索引异常。',
  activeEmptySummary: (mode) => `未检测到活跃 Codex 会话（${mode} 存储）`,
  activeEmptyDetail: '请运行 "codex login" 登录，或运行 "gpt-switch use" 切换至已保存账号。',
  activeUnsavedSummary: (label, location) =>
    `当前活跃会话（${label}，来源 ${formatZhLocation(location)}）尚未存入 Vault`,
  activeUnsavedDetail: '请运行 "gpt-switch save" 安全归档。',
  activeMatchedSummary: (alias, label, location) =>
    `当前活跃会话匹配已保存账号 "${alias}"（${label}，来源 ${formatZhLocation(location)}）`,
  activeDriftedDetail: '当前令牌在上次保存后已刷新，将在下次切换时自动同步。',
  activeFailSummary: '检查当前活跃 Codex 凭据失败',
  activeFailFallback: '活跃凭据检查异常。',
  vaultIssueUnreadable: (alias) => `"${alias}"（无法读取，请检查 Keyring 权限与分片完整性）`,
  vaultIssueMissing: (alias) => `"${alias}"（缺失）`,
  vaultIssueIdentity: (alias) => `"${alias}"（身份不匹配）`,
  vaultIssueFingerprint: (alias) => `"${alias}"（指纹不匹配）`,
  vaultFailSummary: (issueCount, total) => `${total} 个已保存账号中有 ${issueCount} 个存在 Vault 完整性异常`,
  vaultFailDetail: (issues) =>
    `${issues.join('、')}。对于缺失或不匹配的备份，请重新登录对应账号并运行 "gpt-switch save"。`,
  vaultOkSummary: (total) => `全部 ${total} 个 Vault Keyring 槽位校验通过`,
  processesWarnSummary: (count) => `检测到 ${count} 个正在运行的 Codex 进程`,
  processesWarnDetailWithDaemon: (detailList) =>
    `${detailList}。若切换账号时未重启 daemon，请运行 "codex app-server daemon restart"。`,
  processesOkSummary: '未检测到正在运行的 Codex 进程',
  processesProbeFailSummary: '无法探测运行中的 Codex 进程',
  processesProbeFailFallback: '进程探测失败。',
};

const DOCTOR_MESSAGES: Readonly<Record<CliLocale, DoctorMessages>> = {
  en: EN_DOCTOR,
  zh: ZH_DOCTOR,
};

export function getDoctorMessages(locale: CliLocale = 'en'): DoctorMessages {
  return DOCTOR_MESSAGES[locale];
}
