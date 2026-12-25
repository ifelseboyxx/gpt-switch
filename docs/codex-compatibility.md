# Codex CLI 兼容性记录

2026-12-12 初次核查（`codex-cli 0.177.1`），2026-12-25 复核至 `codex-cli 0.180.0`。以下结论区分公开契约与单个版本的实现。

## 登录与存储

- [官方认证说明](https://learn.chatgpt.com/docs/auth)列出四种凭据后端。`file` 在 Codex 主目录写明文凭据，`auto` 允许回退至文件，`keyring` 在操作系统凭据库不可用时失败，`ephemeral` 不提供跨进程持久化。管理员策略可能限制后端。`gpt-switch` 遵循选定的存储模式。`auto` 模式下，读取密钥库失败会中止操作，防止把不可读的登录误当成空槽。
- [高级配置说明](https://learn.chatgpt.com/docs/config-file/config-advanced)将配置、会话记录等本地状态放在 `CODEX_HOME`。隔离主目录会连带隔离这部分状态。`gpt-switch` 在同一个主目录内切换凭据，因此账号共享本地历史、配置和技能。
- [0.177.1 登录存储实现](https://github.com/openai/codex/blob/rust-v0.177.1/codex-rs/login/src/auth/storage.rs)把主目录传给凭据后端。直接钥匙串后端用规范化路径区分记录，另有 Secrets 后端。`gpt-switch` 在 macOS 和 Linux 上直接适配该版本的钥匙串记录。账号备份按身份写入 `gpt-switch-vault`，仅切换主目录无法隔离备份。
- [官方命令参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli)说明 `codex login` 默认使用浏览器登录。`codex login status` 的成功退出码说明检测到凭据，不能据此证明订阅、额度、远端有效性或当前邮箱。帐户标签由用户确认。

## 交互边界

新开的 Codex CLI 可能复用仍持有旧登录的后台 daemon，Cursor、VS Code 等 IDE 插件也会单独拉起内置 `codex -c features.code_mode_host=true app-server` 进程并共享同一份 `$CODEX_HOME` 登录态。macOS 和 Linux 上，`gpt-switch` 通过可执行路径识别 IDE 插件（`codex-ide`）和桌面端（含 `Codex.app/Contents/Resources/.../codex` 子进程），过滤 `.staging` 升级暂存二进制，并通过 `--managed-daemon` 参数与当前 `CODEX_HOME` 下 `app-server-daemon/daemon.pid` 及 `app-server-daemon/app-server.pid` 的 `pid` 字段识别受管 daemon。只有受管 daemon 在运行时，交互式列表与命令行默认都会先停止它、写入新凭据再重新启动（命令行可传 `--no-restart-daemon` 跳过；非交互下若 daemon 仍在运行须配合 `--force`）。只检测到 `Codex.app`（及可选 daemon）时，按 Enter 先停止再切换并重开。只要检测到运行中的 CLI 或 IDE 插件，交互式列表会列出具体来源与 PID，按 Enter 重新检测而不是直接切号，强制覆盖需显式按 `f`（仍会自动重启运行中的受管 daemon）。Windows 的 `tasklist` 仅提供进程名，无法据此区分 IDE 插件或受管 daemon。

命令行 `use`、`-`、`logout`、`add` 与 `remove --logout` 默认在受管 daemon 运行时自动执行停启（可用 `--restart-daemon` 显式停启并在未检测到 daemon 时给出提示，或用 `--no-restart-daemon` 跳过），`use` 还可额外指定 `--restart-app`，二者均在写入新凭据之前先执行停止（受管 daemon 调用 `codex app-server daemon stop`，默认等待 20 秒超时，写入校验通过后再执行 `codex app-server daemon start`，已在本机 `codex-cli 0.179.0` 与 `0.180.0` 核验）。未传 `--force` 且停止失败时，切换在改写凭据前中止。如果切换后启动失败或跳过重启，手动执行 `codex app-server daemon restart`。需要登录时，在同一个 `CODEX_HOME` 下执行 `codex login`。切号后应开启新会话并运行 `/status` 核对身份，避免在共享 `$CODEX_HOME` 下跨账号执行 `codex resume`。

只有在列表中按 `g`、`gpt-switch quota` 或 `--quota` 查额度时才启动官方 `codex app-server` 联网。已在隔离环境中用模拟登录、本地服务和本机 `0.177.1` 验证 [App Server 协议](https://learn.chatgpt.com/docs/app-server)。启动后 Codex 还会检查工作区和插件。接口返回的账号标识可为空，此时不显示额度。会话日志的额度事件缺少可靠的账号归属，因此不从共享历史推测当前账号的用量。

## 本机基线

`tests/cli-e2e.test.ts` 在 macOS 临时目录和临时钥匙串中测试多工作区切换。安装 Codex CLI 后，测试还会通过标准输入传入两把模拟 API key，在 `file` 模式下验证切换、切回和登出后的 `codex login status`。测试不使用真实账号或浏览器 OAuth。
