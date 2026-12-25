<div align="center">

<img src="assets/logo.png" width="84" alt="gpt-switch logo">

# gpt-switch

**Switch OpenAI Codex CLI accounts from your terminal.**<br>
Keep one <code>$CODEX_HOME</code> for work and personal accounts. Your OS keyring stores the saved credentials.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Offline switching](https://img.shields.io/badge/switching-offline-10B981)
![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-22D3EE)
![OS Keyring](https://img.shields.io/badge/vault-OS%20Keyring-34D399)
![Platform: macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey.svg)

[Install](#install) · [Upgrade](#upgrade) · [Quick start](#quick-start) · [Commands](#commands) · [Local demo](#try-the-cli-locally) · [简体中文](README.zh-CN.md)

<img src="assets/preview.png" width="100%" alt="gpt-switch with work active, personal selected, sample quota and reset times for work, and saved quota for both accounts">
<br>
<sub>Select an account with the arrow keys, press <kbd>Enter</kbd> to switch, press <kbd>u</kbd> to switch back, or press <kbd>g</kbd> to refresh quota online via Codex.</sub>

</div>

## Security and isolation

`gpt-switch` enforces these local boundaries in code and automated validation:

- Zero runtime dependencies. `package.json` omits `dependencies`, and `dist/cli.mjs` runs on Node.js built-ins alone.
- Listing, switching, and local diagnostics work offline. Only an explicit quota refresh (`g` in the picker, `gpt-switch quota`, or `--quota`) starts Codex for online access. `scripts/validate-security.mts` parses `src/` with `oxc-parser`, allows only the Node built-ins the runtime uses (`node:child_process`, `node:crypto`, `node:fs`, `node:os`, `node:path`, `node:readline`, `node:url`), and blocks `fetch()`, `WebSocket`, `eval()`, the `Function` constructor, dynamic non-literal `import()`, and OpenAI API URLs. `pnpm dist:check` applies the same checks to the shipped `dist/cli.mjs` and `dist/index.mjs`.
- Helper binaries resolve from absolute `PATH` entries only. `codex`, `secret-tool`, `powershell.exe`, `ps`, and the other helpers never run from the current directory or from relative entries such as `.`. `/usr/bin/security` is called by absolute path. `gpt-switch doctor` lists the path each helper resolves to.
- Zero third-party OAuth clients, API proxies, or background quota polling. Official `codex login` performs all authentication.
- Zero plaintext account backups on disk. Saved credentials live in the OS native keyring under service `gpt-switch-vault`, and secrets pass to OS keyring tools over `stdin` only.
- Zero forced process kills. `src/` never calls `SIGKILL`, `pkill -9`, or `taskkill /F`.

## Requirements

- Node.js `^22.20.0 || >=24.0.0`
- OpenAI Codex CLI (verified against `codex-cli 0.177.1`)
- An accessible OS keyring backend:
  - macOS uses Keychain via `/usr/bin/security`.
  - Linux uses Secret Service via `secret-tool` (`libsecret-tools` on Debian and Ubuntu, `libsecret` on Fedora and Arch).
  - Windows uses Windows Credential Manager via `powershell.exe` and `advapi32.dll`.

## Install

### Homebrew (macOS and Linux)

```sh
brew install ifelseboyxx/tap/gpt-switch
```

### Shell installer (macOS and Linux)

The installer downloads a GitHub Release artifact and verifies its SHA-256 digest against `SHA256SUMS.txt` before installing to `~/.local/bin/gpt-switch`.

```sh
curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/gpt-switch/main/scripts/install.sh | sh
```

You can pass options to `scripts/install.sh`:

- `--version <vX.Y.Z>` installs a specific release tag.
- `--bin-dir <dir>` changes the install directory (also configurable with `GPT_SWITCH_BIN_DIR`).
- `--from-main` installs `dist/cli.mjs` from `main` without `SHA256SUMS.txt` verification.
- `--local <file>` installs from a local `dist/cli.mjs` build.
- `--uninstall` removes the installed binary.

### PowerShell installer (Windows)

The installer verifies `SHA256SUMS.txt` and installs `cli.mjs` plus a `gpt-switch.cmd` shim into `%LOCALAPPDATA%\gpt-switch`.

```powershell
irm https://raw.githubusercontent.com/ifelseboyxx/gpt-switch/main/scripts/install.ps1 | iex
```

`scripts/install.ps1` supports `-Version <vX.Y.Z>`, `-InstallDir <dir>`, `-FromMain`, and `-Uninstall`.

### npm or pnpm

Choose one command to install the package from the GitHub release.

```sh
npm install -g https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.5.0/gpt-switch-0.5.0.tgz
pnpm add -g https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.5.0/gpt-switch-0.5.0.tgz
```

### Upgrade

Use the command matching how you installed `gpt-switch`, then verify with `gpt-switch --version`:

- **Homebrew (macOS and Linux)**

  ```sh
  brew update && brew upgrade ifelseboyxx/tap/gpt-switch
  ```

- **Shell installer (macOS and Linux)** — re-run to replace the binary with the latest SHA-256 verified release (or pass `-s -- --version vX.Y.Z`):

  ```sh
  curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/gpt-switch/main/scripts/install.sh | sh
  ```

- **PowerShell installer (Windows)** — re-run to replace `cli.mjs` with the latest SHA-256 verified release:

  ```powershell
  irm https://raw.githubusercontent.com/ifelseboyxx/gpt-switch/main/scripts/install.ps1 | iex
  ```

- **npm or pnpm** — re-run `npm install -g` or `pnpm add -g` with the target release `.tgz` URL from GitHub Releases.

## Quick start

1. Sign in with `codex login` if you do not have an active Codex session.
2. Archive the active session in the OS keyring vault.

   ```sh
   gpt-switch save -a work
   ```

3. Add a second account. `gpt-switch add` backs up your active session, clears the active Codex slot, prompts you to run `codex login`, and saves the new login.

   ```sh
   gpt-switch add -a personal
   ```

4. Launch the interactive picker, switch directly by alias, or toggle back to the previous account.

   ```sh
   gpt-switch
   gpt-switch -l zh
   gpt-switch use work
   gpt-switch -
   ```

   When a managed `codex-daemon` is running, `use`, `-`, `logout`, `add`, and `remove --logout` automatically stop it before changing credentials and start it again after (aborts before writing if stopping fails or if a CLI/IDE session is running; pass `--no-restart-daemon` to opt out, which requires `--force` in non-TTY runs while the daemon is running, `--restart-daemon` to explicitly request daemon restart and warn if none is running, or `--force` to override guards/stop failures). If starting fails after the write, the new login stays active. Run `codex app-server daemon restart` to retry.

5. Check keyring health, Codex store configuration, and vault integrity.

   ```sh
   gpt-switch doctor
   ```

## Using the picker

`●` marks the active login. `›` marks the selected row. Moving the cursor never switches accounts. The list masks email addresses and leaves aliases visible.

| Action | Keys and behavior |
| --- | --- |
| Switch | Select an account with the arrows or a number and press Enter. If only the managed daemon is running, the picker stops it before writing credentials and starts it again after switching. |
| With CLI or IDE extensions open | The picker lists each running session with its PID (including Cursor, VS Code, Windsurf, and Antigravity Codex extensions). Exit those sessions first, then press Enter to re-check and continue. Press `f` to force-switch (still restarting any running managed daemon), or Esc to cancel. |
| With only Codex.app open | Press Enter to close `Codex.app` (and any managed daemon) before writing credentials and reopen it after switching, `r` to re-check, `f` to force-switch, or Esc to cancel. |
| Switch back | Press `u`. Like `gpt-switch -`, this selects the other account if two are saved and there is no previous switch. |
| Refresh quota | Press `g` to refresh the **active login** online via Codex. Press Esc to cancel a refresh in progress. |
| Inspect | Press `i` for the selected identity and current storage location. Press `i` or Esc to close. |
| Refresh | Press Enter on the active account to reread the login, or sync a refreshed credential when prompted. |
| Manage backups | Press `a` to add, `s` to save, `r` to rename (pre-filled; Ctrl+U clears), or `d` to review a removal. Press `y` to remove only the backup (active login stays signed in), or `x` on the active account to remove and sign out. |

Outside the picker, `gpt-switch quota` refreshes the active login, and `gpt-switch current --quota` or `gpt-switch use <target> --quota` refreshes it along with the command. If the refresh after `use` fails, the switch still stands.

Percentages show what remains. Times are local. Only the windows returned by Codex appear, such as `5h` and `7d`. The refresh requests `account/rateLimits/read` through the official [App Server](https://learn.chatgpt.com/docs/app-server). Codex may also check workspaces and plugins at startup. A saved account keeps its latest snapshot in `accounts.json` (percentages and reset times only, no credentials), so the picker, `list`, and `current` show the last result and its age offline. A window past its reset time shows 100%. The tool never polls or opens inactive backups for this check. It drops a result if the login changes during the refresh or it cannot verify the user and workspace. API key logins have no quota action. You can also run `/status` in a new Codex session.

When switching, adding, or signing out interactively with an unsaved login, press Enter (`s`) to save first, `d` to discard and proceed, or Esc (`c`) to cancel. In non-interactive commands, pass `--discard-unsaved` to discard an unsaved login.

## Commands

| Command | Aliases | Action |
| --- | --- | --- |
| `gpt-switch` | none | Open the interactive picker (`-l zh` for Chinese). |
| `gpt-switch -` | none | Switch to the previously active account, or to the other account when two are saved. |
| `gpt-switch use <query>` | `switch` | Activate a saved account by alias, unambiguous email, explicit ID, or `-`. |
| `gpt-switch save` | none | Save or refresh the current active Codex credential into `gpt-switch-vault`. |
| `gpt-switch add` | none | Back up the current login and save a new one. Cancelling restores the previous login if the slot is empty and keeps a new login if present. |
| `gpt-switch list` | `ls` | List saved accounts and mark the active session. |
| `gpt-switch current` | `whoami`, `status` | Show active session identity, Codex store mode, storage location, and drift state. |
| `gpt-switch rename <query> <new-alias>` | `mv` | Rename a saved alias in `accounts.json` without changing keyring secrets. |
| `gpt-switch remove <query>` | `rm`, `delete` | Delete a saved account from `gpt-switch-vault` and `accounts.json`. Add `--logout` to also sign out if it is active. |
| `gpt-switch logout` | none | Sync or guard the active session, then clear the active Codex credential slot. |
| `gpt-switch doctor` | none | Verify Node.js version, OS keyring, Codex store, `accounts.json`, vault integrity, and running processes. |

`<query>` matches an alias first, then an email address if only one saved account uses that email. When multiple workspaces share an email, pass the alias or the explicit account ID (`chatgpt:<email>/<accountId>`). API key logins use `apikey:<fp16>`.

## Flags

| Flag | Commands | Effect |
| --- | --- | --- |
| `-l, --lang <en\|zh>` | All | Set CLI and TUI language to English or Simplified Chinese (auto-detected from `LC_ALL`/`LC_MESSAGES`/`LANG`, default `en`). |
| `-a, --alias <name>` | `save`, `add` | Assign an explicit alias (1 to 64 chars, starts with alphanumeric, allows `.`, `_`, `@`, `+`, `-`). |
| `-f, --force` | `use`, `add`, `logout`, `remove` | Bypass the process guard or skip the interactive removal prompt. |
| `--logout` | `remove` | Also clear the active Codex credential slot when removing the active account. |
| `--discard-unsaved` | `use`, `add`, `logout` | Proceed without saving an active session that is not yet in `gpt-switch-vault`. |
| `--restart-app` | `use` | Stop a running Codex desktop app gracefully before writing credentials and relaunch it on macOS after switching (no `SIGKILL`). |
| `--restart-daemon` | `use`, `logout`, `add`, `remove --logout` | Explicitly stop and restart the Codex managed `app-server` daemon, warning if none is running (already automatic when running by default). |
| `--no-restart-daemon` | `use`, `logout`, `add`, `remove --logout` | Skip automatically stopping and restarting the Codex managed `app-server` daemon (non-TTY runs still require `--force` while the daemon is running). |
| `--json` | Subcommands | Write sanitized JSON to stdout. `add` still requires a terminal and sends prompts to stderr. |
| `--no-color` | All | Disable ANSI colors and the terminal logo. |

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_HOME` | `~/.codex` | Override the Codex CLI home directory. |
| `GPT_SWITCH_HOME` | `$CODEX_HOME/gpt-switch` | Override the metadata index and `.lock` directory. |
| `GPT_SWITCH_CODEX_STORE` | Read from `$CODEX_HOME/config.toml` | Override Codex credential store mode (`file`, `keyring`, `auto`, or `ephemeral`). |
| `GPT_SWITCH_MACOS_KEYCHAIN` | Default login keychain | Isolate macOS Keychain reads and writes to a custom keychain file during tests. |
| `NO_COLOR` | Unset | Disable ANSI colors and the terminal logo when set. |
| `REDUCED_MOTION` | Unset | Set `REDUCED_MOTION=1` to disable TUI motion effects. |

## Credential storage and Codex modes

### Vault and disk metadata

`gpt-switch` splits secrets from metadata:

- **OS keyring vault.** All saved account credentials live under service `gpt-switch-vault`. Payloads larger than 3400 UTF-8 bytes are base64-encoded and split across up to 32 chunks using a two-generation manifest (`gpt-switch-chunked:v2:<gen>:<count>:<sha256>`). Every read verifies the SHA-256 digest before returning the secret.
- **Disk metadata index.** `$CODEX_HOME/gpt-switch/accounts.json` (or `$GPT_SWITCH_HOME/accounts.json`) stores only sanitized fields: `id`, `alias`, `authKind`, `authMode`, `email`, `planType`, `accountId`, masked `apiKeyHint`, SHA-256 `tokenFingerprint`, SHA-256 `payloadFingerprint`, and ISO timestamps. Writes are atomic with `0600` permissions under an exclusive `.lock` file, and `SECRET_LEAK_GUARD_RE` rejects token or API key patterns on both read and write.

### Codex active store modes

`gpt-switch` reads top-level `cli_auth_credentials_store` from `$CODEX_HOME/config.toml` (or `GPT_SWITCH_CODEX_STORE`) and adapts to all four Codex CLI modes:

| Mode | Behavior |
| --- | --- |
| `file` (Codex `0.177.1` default) | Replaces `$CODEX_HOME/auth.json` atomically with mode `0600`. Preserves symlink targets and rejects hard-linked or read-only files. |
| `keyring` | On macOS and Linux, reads and writes OS keyring service `Codex Auth` with account `cli\|<sha256(canonical_codex_home)[:16]>` over `stdin` (4080-byte line limit on macOS `/usr/bin/security -i`) and removes fallback `auth.json`. On Windows, Codex `keyring` mode uses Codex's encrypted `Secrets` store, so `gpt-switch` refuses it to avoid corruption. Set `file` or `auto` on Windows. |
| `auto` | On macOS and Linux, reads `auth.json` only if the keyring entry is absent. After a failed keyring write, clears the stale entry before writing the file. Read or deletion errors stop the operation. Windows uses `auth.json`. |
| `ephemeral` | Refused with an explicit error because in-memory credentials cannot be switched persistently. |

In `file` mode, and in `auto` mode after a failed keyring write, the active login is a plaintext `auth.json`. Switch results and `gpt-switch current` label it `auth.json (plaintext)`. Saved backups stay in the OS keyring either way. On Windows, the `0600` and `0700` modes have no effect, so `auth.json` and `accounts.json` rely on the ACL of your user profile directory.

File mode can update the target of an `auth.json` symlink. Operations that remove `auth.json`, including `add` and `logout`, refuse to unlink it.

## Safe switching

Every switch runs inside an exclusive `.lock` and follows these checks:

1. Checks for running Codex processes, including Codex CLI terminals, IDE extensions (Cursor, VS Code, Windsurf, and Antigravity), `Codex.app`, and the managed daemon for `$CODEX_HOME`. If only the managed daemon is running, both the picker and CLI (`use`, `-`, `logout`, `add`, `remove --logout`) automatically stop it before writing credentials and start it again after unless `--no-restart-daemon` is passed. If a CLI or IDE session is running, the picker lists each PID and defaults Enter to re-checking so you can exit those sessions first. In scripts, `use` (and `use --restart-app`) proceeds without `--force` when managed flags cover all running processes; otherwise it requires confirmation or `--force`.
2. Blocks switching away from an unsaved active login unless you save it, choose discard interactively, or pass `--discard-unsaved`.
3. Stops the managed daemon by default (unless `--no-restart-daemon`), and `Codex.app` with `--restart-app`, before syncing outgoing tokens or writing the new credential (`osascript` quit and `SIGTERM` on macOS, `SIGTERM` on Linux, `CloseMainWindow()` on Windows, `codex app-server daemon stop` for the daemon, no `SIGKILL`). If stopping fails without `--force`, the switch aborts before touching the active credential slot.
4. Auto-syncs refreshed `refresh_token` and `access_token` payloads back to `gpt-switch-vault` when the active session's `payloadFingerprint` has drifted since the last save, including any final refresh written while the desktop app or daemon exited.
5. Verifies the target credential in `gpt-switch-vault` before writing, then reads back the active slot and checks its SHA-256 `payloadFingerprint`.
6. Rolls back to the previous credential if write verification or index persistence fails, while leaving any concurrent third-party `codex login` intact.
7. After a verified write, starts the stopped managed daemon (`codex app-server daemon start`) and relaunches `Codex.app` on macOS.

### Recommended switching routine

Running Codex sessions keep their credentials in memory and can overwrite the active credential slot when they refresh tokens. Because all accounts share local state inside `$CODEX_HOME`, follow this order when switching accounts:

1. Exit open Codex CLI terminals and IDE extensions (such as Cursor or VS Code), and close `Codex.app` (or let the picker close `Codex.app` when no CLI or IDE session is running).
2. Switch accounts with `gpt-switch` or `gpt-switch use <alias>`.
3. Open a new Codex session and run `/status` to confirm the active account.
4. Start a fresh thread instead of running `codex resume` on a thread created under another account.

## Documentation and development

- [Architecture and storage contracts](docs/architecture.md)
- [Codex CLI compatibility notes](docs/codex-compatibility.md)
- [Security policy](SECURITY.md)
- [Coding standards](CODING_STANDARDS.md)

### Try the CLI locally

Run `pnpm demo` in the source directory. The Chinese TUI uses two simulated accounts, a temporary home, and an in-memory keyring. It cleans up on exit. Changing `CODEX_HOME` alone does not isolate the system vault.

1. Check that `personal` is active. Press `1`, then Enter. The active account changes to `work`.
2. Press `u` to return to `personal`.
3. Press `a`. At the login prompt, press Esc without running `codex login`. Check that the TUI restores `personal`.
4. Press `q` to exit.

Run `node --test tests/cli-e2e.test.ts` to check the bundled CLI. On macOS, the tests use a disposable keychain. If Codex CLI is available, the tests use synthetic API keys to check `codex login status` after switching, switching back, and signing out.

### Release

Pushing a `vX.Y.Z` tag runs `.github/workflows/release.yml`. The gate checks that the tag matches `package.json`, that `CHANGELOG.md` has a `## gpt-switch vX.Y.Z` section, that a stable tag is reachable from `main`, and runs `pnpm dist:check --git-clean` and `pnpm verify`. The workflow then builds `gpt-switch.mjs`, `gpt-switch-<version>.tgz`, and `SHA256SUMS.txt`, checks the `sha256` in `Formula/gpt-switch.rb`, and publishes the GitHub Release. If `HOMEBREW_TAP_TOKEN` is set, it commits the Formula to `ifelseboyxx/homebrew-tap`. If `NPM_TOKEN` is set, it runs `npm publish --provenance`.

To inspect the same files locally, run `pnpm release:prepare`.

#### Local release files

Run `pnpm release:prepare`. It runs `pnpm verify` and `pnpm dist:check` before packaging. It uploads nothing. If a source change invalidates the Formula, run `pnpm build && pnpm formula:sync` and retry.

In `release/v<version>/`, the GitHub Release installers use `gpt-switch.mjs` and `SHA256SUMS.txt`. The npm package is `gpt-switch-<version>.tgz`. Run `shasum -a 256 -c SHA256SUMS.txt` in that directory. Both files should report `OK`.
