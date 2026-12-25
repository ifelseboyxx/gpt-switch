<div align="center">

<img src="assets/logo.png" width="84" alt="gpt-switch logo">

# gpt-switch

**在终端里一键切换 OpenAI Codex CLI 账号。**<br>
工作和个人账号共用一个 <code>$CODEX_HOME</code>，已保存的凭据由系统密钥库保管。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Offline switching](https://img.shields.io/badge/switching-offline-10B981)
![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-22D3EE)
![OS Keyring](https://img.shields.io/badge/vault-OS%20Keyring-34D399)
![Platform: macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey.svg)

[安装](#安装) · [更新](#更新) · [快速上手](#快速上手) · [命令一览](#命令一览) · [本地自测](#本地自测) · [English](README.md)

<img src="assets/preview.zh-CN.png" width="100%" alt="gpt-switch 交互界面，当前账号为 work，光标选中 personal，展示 work 的模拟额度与重置时间，以及两个账号已保存的额度">
<br>
<sub>用方向键选择账号，按 <kbd>Enter</kbd> 切换，按 <kbd>u</kbd> 切回，按 <kbd>g</kbd> 由 Codex 联网刷新当前账号额度。</sub>

</div>

## 安全与隔离约束

`gpt-switch` 通过代码边界和静态检查保证以下行为：

- 零运行时依赖。`package.json` 不声明 `dependencies`，打包后的 `dist/cli.mjs` 仅依赖 Node.js 内置模块。
- 查看列表、切换账号和本地体检均离线运行。只有显式刷新额度（交互界面按 <kbd>g</kbd>、`gpt-switch quota` 或 `--quota`）时，工具才启动官方 Codex 联网。`scripts/validate-security.mts` 使用 `oxc-parser` 对 `src/` 做 AST 静态检查，只允许运行时实际用到的 Node 内置模块（`node:child_process`、`node:crypto`、`node:fs`、`node:os`、`node:path`、`node:readline`、`node:url`），并禁止 `fetch()`、`WebSocket`、`eval()`、`Function` 构造器、非常量动态 `import()` 以及 OpenAI 远端 API 地址。`pnpm dist:check` 对实际分发的 `dist/cli.mjs` 与 `dist/index.mjs` 执行同一套检查。
- 辅助二进制只从 `PATH` 中的绝对路径目录解析。`codex`、`secret-tool`、`powershell.exe`、`ps` 等不会从当前目录或 `.` 这类相对条目加载，`/usr/bin/security` 直接按绝对路径调用。`gpt-switch doctor` 会列出每个辅助二进制实际解析到的路径。
- 无第三方 OAuth 客户端、无 API 代理、无后台额度轮询。所有登录均由官方 `codex login` 完成。
- 磁盘不落盘明文备份。已保存账号凭据只存于 OS keyring 的 `gpt-switch-vault` 服务中，写入子进程时仅通过 `stdin` 传递。
- 不强制终止进程。`src/` 禁止调用 `SIGKILL`、`pkill -9` 或 `taskkill /F`。

## 运行要求

- Node.js `^22.20.0 || >=24.0.0`
- OpenAI Codex CLI（已基于 `codex-cli 0.177.1` 核验）
- 可用的 OS keyring 后端：
  - macOS 使用系统 Keychain（`/usr/bin/security`）。
  - Linux 使用 Secret Service（`secret-tool`，Debian 和 Ubuntu 安装 `libsecret-tools`，Fedora 和 Arch 安装 `libsecret`）。
  - Windows 使用 Windows Credential Manager（`powershell.exe` 调用 `advapi32.dll`）。

## 安装

### Homebrew（macOS 与 Linux）

```sh
brew install ifelseboyxx/tap/gpt-switch
```

### Shell 安装脚本（macOS 与 Linux）

脚本会下载 GitHub Release 产物，对照 `SHA256SUMS.txt` 校验 SHA-256，随后安装到 `~/.local/bin/gpt-switch`。

```sh
curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/gpt-switch/main/scripts/install.sh | sh
```

`scripts/install.sh` 支持以下选项：

- `--version <vX.Y.Z>` 安装指定版本的 Release 标签。
- `--bin-dir <dir>` 指定安装目录（也可通过 `GPT_SWITCH_BIN_DIR` 设置）。
- `--from-main` 直接从 `main` 分支安装 `dist/cli.mjs`，跳过 `SHA256SUMS.txt` 校验。
- `--local <file>` 从本地构建好的 `dist/cli.mjs` 安装。
- `--uninstall` 卸载已安装的二进制文件。

### PowerShell 安装脚本（Windows）

脚本会校验 `SHA256SUMS.txt`，并将 `cli.mjs` 与 `gpt-switch.cmd` 安装到 `%LOCALAPPDATA%\gpt-switch`。

```powershell
irm https://raw.githubusercontent.com/ifelseboyxx/gpt-switch/main/scripts/install.ps1 | iex
```

`scripts/install.ps1` 支持 `-Version <vX.Y.Z>`、`-InstallDir <dir>`、`-FromMain` 与 `-Uninstall`。

### npm 或 pnpm 全局安装

从 GitHub Release 安装，任选一条命令。

```sh
npm install -g https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.5.0/gpt-switch-0.5.0.tgz
pnpm add -g https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.5.0/gpt-switch-0.5.0.tgz
```

### 更新

按你当初的安装方式执行对应命令，完成后用 `gpt-switch --version` 确认版本：

- **Homebrew（macOS 与 Linux）**

  ```sh
  brew update && brew upgrade ifelseboyxx/tap/gpt-switch
  ```

- **Shell 安装脚本（macOS 与 Linux）**：重新执行安装命令即可校验 `SHA256SUMS.txt` 并覆盖更新为最新正式版（指定版本可加 `-s -- --version vX.Y.Z`）：

  ```sh
  curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/gpt-switch/main/scripts/install.sh | sh
  ```

- **PowerShell 安装脚本（Windows）**：重新执行安装命令即可校验并覆盖更新 `cli.mjs` 为最新正式版：

  ```powershell
  irm https://raw.githubusercontent.com/ifelseboyxx/gpt-switch/main/scripts/install.ps1 | iex
  ```

- **npm 或 pnpm 全局安装**：使用 GitHub Releases 中目标版本的 `.tgz` 链接重新执行 `npm install -g` 或 `pnpm add -g`。

## 快速上手

1. 若当前尚未登录 Codex，先执行 `codex login`。
2. 将当前激活账号归档到 OS keyring vault。

   ```sh
   gpt-switch save -a work
   ```

3. 添加第二个账号。`gpt-switch add` 会先备份当前账号并清空激活槽位，引导执行 `codex login`，再保存新登录。

   ```sh
   gpt-switch add -a personal
   ```

4. 启动交互式账号列表、按别名直接切换，或切回上一个账号。

   ```sh
   gpt-switch
   gpt-switch -l zh
   gpt-switch use work
   gpt-switch -
   ```

   当仅有受管 `codex-daemon` 运行时，`use`、`-`、`logout`、`add` 与 `remove --logout` 默认都会在改写凭据前先停止它，完成后再重新启动（若停止失败或同时存在 CLI/IDE 会话会在写入前中止；传 `--no-restart-daemon` 可跳过，非交互终端下若 daemon 仍在运行须同时传 `--force`；传 `--restart-daemon` 会显式尝试停启并在未检测到 daemon 时给出提示；传 `--force` 可覆盖进程拦截或停止失败）。若写入后启动 daemon 失败，新账号已生效，执行 `codex app-server daemon restart` 即可重试。

5. 检查密钥库状态、Codex 存储模式与 vault 完整性。

   ```sh
   gpt-switch doctor
   ```

## 选择账号和查看额度

`●` 标记当前登录，`›` 指向准备操作的账号。移动光标不会切换登录。列表默认遮住部分邮箱，别名保持原样。

| 操作 | 按键和结果 |
| --- | --- |
| 切换 | 用方向键或数字键选中账号，按 Enter。只有后台 daemon 在运行时，交互界面先停止它、写入新凭据，再重新启动。 |
| 有终端或 IDE 插件在运行 | 界面会列出正在运行的会话及 PID（包含 Cursor、VS Code、Windsurf、Antigravity 的 Codex 插件）。退出这些会话后按 Enter 重新检测即可继续切换，按 `f` 强行切换（仍会自动重启运行中的受管 daemon），按 Esc 取消。 |
| 仅有 Codex.app 在运行 | 按 Enter 先关闭 `Codex.app`（及受管 daemon）再写入新凭据并重开，按 `r` 重新检测，按 `f` 强行切换，按 Esc 取消。 |
| 切回 | 按 `u`，与 `gpt-switch -` 一致。只有两个已保存账号时，没有上次切换记录也能切到另一个。 |
| 刷新额度 | 按 `g` 由官方 Codex 联网刷新**当前登录**的额度，刷新中按 Esc 取消。 |
| 查看详情 | 按 `i` 查看选中账号的完整身份和当前存储位置，再按 `i` 或 Esc 收起。 |
| 刷新 | 在当前账号上按 Enter 重新读取登录状态。如提示同步，按 Enter 会更新备份。 |
| 管理备份 | `a` 添加，`s` 保存，`r` 重命名（预填原别名，Ctrl+U 清空），`d` 打开删除确认。按 `y` 仅删除备份（当前登录保持不变），对当前活跃账号按 `x` 可删除并同时登出。 |

在交互界面之外，`gpt-switch quota` 刷新当前登录的额度，`gpt-switch current --quota` 与 `gpt-switch use <目标> --quota` 在执行命令的同时刷新。`use` 之后的刷新失败不影响已完成的切换。

百分比表示剩余比例，时间为本地时间。仅显示 Codex 返回的窗口，例如 `5h` 和 `7d`。刷新使用官方 [App Server](https://learn.chatgpt.com/docs/app-server) 的 `account/rateLimits/read`。Codex 启动时也可能联网检查工作区和插件。已保存账号会在 `accounts.json` 中保留最近一次快照（只有百分比和重置时间，不含凭据），交互界面、`list` 与 `current` 离线显示该结果及其时间。已过重置时间的窗口显示 100%。工具不轮询，不读取其他账号的备份来查额度。若刷新期间登录变更、无法核实身份或工作区，则丢弃该结果。API Key 登录不提供此入口。也可在新开的 Codex 会话中输入 `/status`。

当前登录未保存时，交互式切换、添加或登出会提示先保存（Enter / `s`）、直接放弃/丢弃（`d`）或取消（Esc / `c`）。非交互命令中放弃未保存登录须显式传入 `--discard-unsaved`。

## 命令一览

| 命令 | 别名 | 说明 |
| --- | --- | --- |
| `gpt-switch` | 无 | 打开交互式账号列表（加 `-l zh` 切换中文界面）。 |
| `gpt-switch -` | 无 | 切回上一个激活账号；仅保存两个账号时直接切到另一个。 |
| `gpt-switch use <query>` | `switch` | 按别名、唯一邮箱、显式账号 ID 或 `-` 切换激活账号。 |
| `gpt-switch save` | 无 | 将当前激活的 Codex 凭据保存或刷新到 `gpt-switch-vault`。 |
| `gpt-switch add` | 无 | 备份当前登录、清空激活槽位并保存新的 `codex login`，取消时若尚未登录则恢复原登录，若已登录则保留新登录。 |
| `gpt-switch list` | `ls` | 列出已保存账号并标记当前激活项。 |
| `gpt-switch current` | `whoami`, `status` | 查看当前会话身份、Codex 存储模式、落位与令牌漂移状态。 |
| `gpt-switch rename <query> <new-alias>` | `mv` | 仅在 `accounts.json` 中重命名别名，不改动密钥库凭据。 |
| `gpt-switch remove <query>` | `rm`, `delete` | 从 `gpt-switch-vault` 和 `accounts.json` 移除账号；加 `--logout` 可在删除当前活跃账号时同时登出。 |
| `gpt-switch logout` | 无 | 校验或同步当前会话后，清空 Codex 激活凭据槽位。 |
| `gpt-switch doctor` | 无 | 检查 Node.js 版本、OS keyring、Codex 存储后端、`accounts.json`、vault 完整性与运行中进程。 |

`<query>` 优先匹配别名；若同一邮箱仅对应一个已保存账号，也可直接传邮箱。同一邮箱关联多个 OpenAI workspace 时，请传别名或显式账号 ID（`chatgpt:<email>/<accountId>`）。API key 登录使用 `apikey:<fp16>`。

## 常用参数

| 参数 | 适用命令 | 作用 |
| --- | --- | --- |
| `-l, --lang <en\|zh>` | 全部 | 指定 CLI 与 TUI 语言（英文或简体中文；默认按 `LC_ALL`/`LC_MESSAGES`/`LANG` 自动识别，否则为 `en`）。 |
| `-a, --alias <name>` | `save`, `add` | 显式指定账号别名（1 至 64 字符，字母或数字开头，允许 `.`、`_`、`@`、`+`、`-`）。 |
| `-f, --force` | `use`, `add`, `logout`, `remove` | 忽略进程检测警告。在交互终端执行 `remove` 时跳过确认。 |
| `--logout` | `remove` | 删除当前活跃账号时同时清空 Codex 激活凭据槽位。 |
| `--discard-unsaved` | `use`, `add`, `logout` | 跳过未保存会话拦截，直接覆盖或清空当前登录。 |
| `--restart-app` | `use` | 写入凭据前温和停止运行中的 Codex 桌面应用（不使用 `SIGKILL`），切换后在 macOS 上重新打开。 |
| `--restart-daemon` | `use`, `logout`, `add`, `remove --logout` | 显式停启 Codex 受管后台守护进程，未检测到运行时给出提示（默认在运行时已自动停启）。 |
| `--no-restart-daemon` | `use`, `logout`, `add`, `remove --logout` | 跳过自动停止与重启 Codex 受管后台守护进程（非交互终端下若 daemon 仍在运行须配合 `--force`）。 |
| `--json` | 各子命令 | 将脱敏 JSON 写入标准输出。`add` 仍需交互终端，提示写入标准错误。 |
| `--no-color` | 全部 | 禁用 ANSI 颜色和终端图标。 |

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CODEX_HOME` | `~/.codex` | 覆盖 Codex CLI 主目录路径。 |
| `GPT_SWITCH_HOME` | `$CODEX_HOME/gpt-switch` | 覆盖元数据索引与 `.lock` 锁文件目录。 |
| `GPT_SWITCH_CODEX_STORE` | 读取 `$CODEX_HOME/config.toml` | 覆盖 Codex 凭据存储模式（`file`、`keyring`、`auto` 或 `ephemeral`）。 |
| `GPT_SWITCH_MACOS_KEYCHAIN` | 系统默认登录钥匙串 | 测试时将 macOS Keychain 读写隔离到指定临时钥匙串文件。 |
| `NO_COLOR` | 未设置 | 设置后禁用 ANSI 颜色和终端图标。 |
| `REDUCED_MOTION` | 未设置 | 设为 `REDUCED_MOTION=1` 可关闭 TUI 动效。 |

## 凭据存储与 Codex 模式

### Vault 与本地元数据

`gpt-switch` 严格分离凭据正文与元数据：

- **OS keyring vault。** 全部已归档账号的原始凭据保存在 `gpt-switch-vault` 服务中。超过 3400 UTF-8 字节的载荷会转为 base64 并按最多 32 个分片写入，采用双代清单（`gpt-switch-chunked:v2:<gen>:<count>:<sha256>`）避免写入中断损坏旧数据，每次读取均校验 SHA-256。
- **本地元数据索引。** `$CODEX_HOME/gpt-switch/accounts.json`（或 `$GPT_SWITCH_HOME/accounts.json`）只存脱敏字段，包括 `id`、`alias`、`authKind`、`authMode`、`email`、`planType`、`accountId`、脱敏后的 `apiKeyHint`、SHA-256 `tokenFingerprint`、SHA-256 `payloadFingerprint` 与 ISO 时间戳。写入在独占 `.lock` 下以 `0600` 权限原子替换，且读写两端均由 `SECRET_LEAK_GUARD_RE` 拦截令牌与密钥模式。

### Codex 激活槽位模式

`gpt-switch` 读取 `$CODEX_HOME/config.toml` 顶层的 `cli_auth_credentials_store`（或 `GPT_SWITCH_CODEX_STORE` 覆盖值），适配 Codex CLI 的四种模式：

| 模式 | 行为 |
| --- | --- |
| `file`（Codex `0.177.1` 默认） | 以 `0600` 权限原子替换 `$CODEX_HOME/auth.json`，保留合法符号链接目标，拒绝硬链接与只读文件。 |
| `keyring` | macOS 和 Linux 读写 OS keyring 服务 `Codex Auth`、账号 `cli\|<sha256(canonical_codex_home)[:16]>`，仅通过 `stdin` 传参（macOS `/usr/bin/security -i` 单行上限 4080 字节），并清理回退残留的 `auth.json`。Windows 下 Codex `keyring` 模式默认使用其内置加密 `Secrets` 存储，`gpt-switch` 会明确拒绝写入以免损坏数据，请在 Windows 使用 `file` 或 `auto` 模式。 |
| `auto` | macOS 和 Linux 只在确认 keyring 条目不存在时读取 `auth.json`。写入 keyring 失败时，须先清除旧条目才能回退到文件。读取或清除失败会中止操作。Windows 直接使用 `auth.json`。 |
| `ephemeral` | 凭据仅存于 Codex 进程内存，无法持久化切换，`gpt-switch` 会显式拒绝并报错。 |

`file` 模式下，以及 `auto` 模式写入 keyring 失败回退后，当前登录以明文 `auth.json` 保存，切换结果与 `gpt-switch current` 会标注 `auth.json（明文）`。已保存账号的备份始终在 OS keyring 中。Windows 上 `0600`、`0700` 权限位不生效，`auth.json` 与 `accounts.json` 依赖用户目录的 ACL 保护。

文件模式下可以通过符号链接更新 `auth.json`。需要删除 `auth.json` 的操作（包括 `add` 和 `logout`）遇到符号链接会停止。

## 安全切换机制

每次切换均在独占 `.lock` 内执行，包含以下保护：

1. 检查运行中的 Codex 进程，覆盖 Codex CLI 终端、IDE 插件（Cursor、VS Code、Windsurf、Antigravity）、`Codex.app` 以及当前 `$CODEX_HOME` 的受管 daemon。只有受管 daemon 在运行时，交互式列表与命令行（`use`、`-`、`logout`、`add`、`remove --logout`）默认都会自动先停再改写凭据并重拉（传入 `--no-restart-daemon` 可跳过）。检测到 CLI 或 IDE 会话时，列表会展示来源和 PID，并把 Enter 设为重新检测，避免顺手带会话强切。脚本中当受管开关已覆盖全部运行进程时无需 `--force`；其余场景的 `use` 仍需确认或传入 `--force`。
2. 当前登录尚未归档到 `gpt-switch-vault` 时拦截切换，避免丢失会话，除非先执行 `save`、在交互提示中显式选择放弃/丢弃，或传入 `--discard-unsaved`。
3. 默认停止运行中的受管 daemon（除非传入 `--no-restart-daemon`），指定 `--restart-app` 时同时温和停止 `Codex.app`（macOS 使用 `osascript` 退出与 `SIGTERM`，Linux 发送 `SIGTERM`，Windows 调用 `CloseMainWindow()`，不使用 `SIGKILL`；daemon 使用 `codex app-server daemon stop`）。若未传 `--force` 且停止失败，切换在改写激活槽位之前中止，不留下新旧错位状态。
4. 若当前已保存账号的 `payloadFingerprint` 发生漂移（包括桌面端或 daemon 退出前刚完成的令牌刷新），切换前先将新凭据回写到 `gpt-switch-vault` 并读回校验。
5. 写入目标账号前校验其 vault 身份与指纹，写入后再次读回激活槽位校验 SHA-256 `payloadFingerprint`。
6. 若写入校验或更新 `accounts.json` 失败，自动回滚至原凭据；若期间检测到第三方并发执行了 `codex login`，则保留新登录不覆盖。
7. 写入校验通过后，重新启动此前停止的受管 daemon（`codex app-server daemon start`），并在 macOS 上重新打开 `Codex.app`。

### 建议切号顺序

运行中的 Codex 会话会在内存中持有旧凭据，刷新令牌时可能把旧号写回本地激活槽位。由于各账号共用同一个 `$CODEX_HOME` 下的本地历史，切号时建议按以下顺序操作：

1. 先退出运行中的 Codex CLI 终端和 IDE 插件（如 Cursor、VS Code），并关闭 `Codex.app`（如果只开着 `Codex.app`，也可以让交互界面代为先关再切）。
2. 执行 `gpt-switch` 或 `gpt-switch use <别名>` 切换账号。
3. 新开 Codex 会话，运行 `/status` 核对当前生效的账号。
4. 开启新会话继续工作，不要跨账号执行 `codex resume` 续接旧账号的对话线程。

## 文档与开发

- [架构与存储契约](docs/architecture.md)
- [Codex CLI 兼容性记录](docs/codex-compatibility.md)
- [安全报告指引](SECURITY.md)
- [代码规范](CODING_STANDARDS.md)

### 本地自测

在源码目录运行 `pnpm demo`。中文界面用两个模拟账号、临时目录和内存密钥库。退出后自动清理。仅修改 `CODEX_HOME` 不会隔离系统中的 `gpt-switch-vault`。

1. 确认当前账号为 `personal`，按 `1` 选中 `work`，再按回车。当前账号应变为 `work`。
2. 按 `u` 切回 `personal`。
3. 按 `a`，等界面提示登录后直接按 `Esc`。演示时无需运行 `codex login`。确认界面显示已恢复 `personal`。
4. 按 `q` 退出。

运行 `node --test tests/cli-e2e.test.ts` 检查打包后的 CLI。macOS 使用临时钥匙串。检测到本机 Codex CLI 时，测试还会用模拟 API key 验证 `codex login status` 能跟随切换、切回和登出。

### 发布

推送 `vX.Y.Z` tag 会触发 `.github/workflows/release.yml`。门禁检查 tag 与 `package.json` 版本一致、`CHANGELOG.md` 含 `## gpt-switch vX.Y.Z` 段落、稳定版 tag 可从 `main` 到达，并运行 `pnpm dist:check --git-clean` 与 `pnpm verify`。通过后构建 `gpt-switch.mjs`、`gpt-switch-<版本号>.tgz` 和 `SHA256SUMS.txt`，核对 `Formula/gpt-switch.rb` 的 `sha256`，再发布 GitHub Release。配置了 `HOMEBREW_TAP_TOKEN` 时，把 Formula 提交到 `ifelseboyxx/homebrew-tap`；配置了 `NPM_TOKEN` 时，执行 `npm publish --provenance`。

如需在本地检查同一批文件，运行 `pnpm release:prepare`。

#### 本地发行文件

运行 `pnpm release:prepare`。命令依次执行 `pnpm verify`、`pnpm dist:check` 和打包，不会上传文件。若修改源码后 Formula 校验失败，先运行 `pnpm build && pnpm formula:sync`，再重新执行。

`release/v<版本号>/` 中的 `gpt-switch.mjs` 和 `SHA256SUMS.txt` 供 GitHub Release 安装脚本使用。`gpt-switch-<版本号>.tgz` 为 npm 包。在该目录运行 `shasum -a 256 -c SHA256SUMS.txt`，两项均应显示 `OK`。
