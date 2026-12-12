# Codex CLI 兼容性记录

2026-12-12 核查。本机版本为 `codex-cli 0.177.1`。以下结论区分公开契约与单个版本的实现。

## 登录与存储

- [官方认证说明](https://learn.chatgpt.com/docs/auth)列出四种凭据后端。`file` 在 Codex 主目录写明文凭据，`auto` 允许回退至文件，`keyring` 在操作系统凭据库不可用时失败，`ephemeral` 不提供跨进程持久化。管理员策略可能限制后端。`gpt-switch` 遵循选定的存储模式。`auto` 模式下，读取密钥库失败会中止操作，防止把不可读的登录误当成空槽。
- [高级配置说明](https://learn.chatgpt.com/docs/config-file/config-advanced)将配置、会话记录等本地状态放在 `CODEX_HOME`。隔离主目录会连带隔离这部分状态。`gpt-switch` 在同一个主目录内切换凭据，因此账号共享本地历史、配置和技能。
- [0.177.1 登录存储实现](https://github.com/openai/codex/blob/rust-v0.177.1/codex-rs/login/src/auth/storage.rs)把主目录传给凭据后端。直接钥匙串后端用规范化路径区分记录，另有 Secrets 后端。`gpt-switch` 在 macOS 和 Linux 上直接适配该版本的钥匙串记录。账号备份按身份写入 `gpt-switch-vault`，仅切换主目录无法隔离备份。
- [官方命令参考](https://learn.chatgpt.com/docs/developer-commands?surface=cli)说明 `codex login` 默认使用浏览器登录。`codex login status` 的成功退出码说明检测到凭据，不能据此证明订阅、额度、远端有效性或当前邮箱。帐户标签由用户确认。

## 交互边界

新开的 Codex CLI 可能复用仍持有旧登录的后台 daemon。macOS 和 Linux 上，交互式列表通过 `--managed-daemon` 参数和当前 `CODEX_HOME` 下 `app-server-daemon/daemon.pid` 的 `pid` 字段识别受管进程。只有 daemon 在运行时，按 Enter 切换后自动重启。检测到 Codex CLI 或桌面端时，按 Enter 确认切换并重启桌面端和 daemon，按 `s` 仅切换。已有的 CLI 会话需要手动重开。Windows 的 `tasklist` 仅提供进程名，无法据此识别受管 daemon。

命令行切换可指定 `--restart-daemon`。如果跳过或未能完成重启，手动执行 `codex app-server daemon restart`。需要登录时，在同一个 `CODEX_HOME` 下执行 `codex login`。

只有在列表中按 `v` 查额度时才启动官方 `codex app-server` 联网。已在隔离环境中用模拟登录、本地服务和本机 `0.177.1` 验证 [App Server 协议](https://learn.chatgpt.com/docs/app-server)。启动后 Codex 还会检查工作区和插件。接口返回的账号标识可为空，此时不显示额度。会话日志的额度事件缺少可靠的账号归属，因此不从共享历史推测当前账号的用量。

## 本机基线

`tests/cli-e2e.test.ts` 在 macOS 临时目录和临时钥匙串中测试多工作区切换。安装 Codex CLI 后，测试还会通过标准输入传入两把模拟 API key，在 `file` 模式下验证切换、切回和登出后的 `codex login status`。测试不使用真实账号或浏览器 OAuth。
