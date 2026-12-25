## gpt-switch v0.5.0

- Added `gpt-switch remove <target> --logout` in the CLI and `[x] Remove & sign out` on the active account in the picker so removing an expired active account can clear the active Codex session and restart a running managed daemon in one atomic step. Removing only the backup now guides you to `gpt-switch logout --discard-unsaved` if you want to sign out later.
- Interactive switching, logging out, and guided `add` now offer three choices when an unsaved active session is present: save (`Enter` / `s`), discard (`d`), or cancel (`Esc` / `c`).
- Updated managed `codex-daemon` detection and restart handling for recent Codex CLI releases (including `0.180.0`): recognizes `app-server.pid` alongside `daemon.pid`, filters `.staging` release binaries, raises the daemon stop timeout to 20 seconds, and automatically stops and restarts a running managed daemon by default across `use`, `-`, `logout`, `add`, and `remove --logout`. Use `--no-restart-daemon` to opt out (requires `--force` in non-TTY runs while the daemon is running) or `--restart-daemon` to explicitly request restart and warn when no daemon is running.
- Made same-account `use <active>` stay idempotent without failing when foreground sessions run or process probing fails, while still auto-restarting a lone daemon or explicit `--force` / `--restart-daemon` requests.
- Polished the picker and CLI ergonomics: pre-filled editable alias on `[r]` rename with `Ctrl+U` clear, clearer empty cursor and default hint on `[s]` save, ellipsized long aliases on narrow terminals, monotonic switch progress phases, localized Chinese `gpt-switch doctor` checks (including Windows `auto` and `ephemeral` store details), and surfaced daemon restart warnings on `add`.
- Library consumers gain `RemoveAccountOptions` (`logout`, `expectedActiveFingerprint`, `restartDaemon`, `force`, `confirmProceed`, `onPhase`), `ProcessRestartPolicy` (`boolean | 'if-running'`), and optional `daemonRestarted` / `daemonRestartReason` fields on `SaveAccountResult`, `RemoveAccountResult`, and `LogoutResult`.

## gpt-switch v0.4.0

- Switching, logging out, and guided `add` now guard against running Codex CLI, Codex IDE extension (`codex-ide`), Codex Desktop (`codex-app`), and managed daemon (`codex-daemon`) processes, including executables under paths with spaces, hyphens, or `=`.
- When live Codex CLI or IDE sessions are running, switching is blocked by default to avoid concurrent multi-account traffic and token-refresh overwrites. In the picker, Enter re-checks processes and `f` forces the switch; in the CLI, `--force` or explicit TTY confirmation is required, and forced switches warn you to exit and reopen old sessions immediately.
- Managed `Codex.app` and `codex-daemon` restarts now follow a stop-before-write lifecycle: `gpt-switch` stops running targets, waits for exit confirmation before writing credentials, and restarts them afterward. If a switch or guided `add` aborts after stopping a target, `gpt-switch` attempts to restart already-stopped targets and reports any target that could not be recovered.
- Non-interactive `use --restart-app` and `--restart-daemon` runs now proceed without `--force` when the requested flags cover every running process, while still aborting on stop failure. TTY prompts and picker banners distinguish managed App/daemon targets from unmanaged CLI/IDE sessions, and guided `add` in the picker stops and restores a lone managed daemon around credential changes.
- Library consumers gain `codex-ide` in `CodexProcessKind`, `stopping-app` / `stopping-daemon` switch phases, `stopCodexApp` / `stopCodexDaemon` hooks, `ignoreMissingRestartTargets`, and `UnrecoveredProcessTarget` on `AccountError.unrecoveredProcesses`.

## gpt-switch v0.3.0

- Quota now matches `agy-switch`. Press `g` in the picker to refresh the active login's quota, and Esc to cancel a refresh in progress. The old `v` toggle is gone.
- `gpt-switch quota` refreshes from the command line. Add `--quota` to `current` or `use` to refresh along with the command. A failed refresh after `use` keeps the switch.
- Each saved account keeps its latest quota snapshot in `accounts.json` (window percentages and reset times, no credentials). The picker, `list`, and `current` show it offline with its age, and a window past its reset shows 100%. Older versions ignore the new field.
- Helper binaries (`codex`, `secret-tool`, `powershell.exe`, `ps`, and others) now resolve from system directories first, then absolute `PATH` entries. The current directory and relative entries such as `.` are never searched, so a planted binary there cannot receive credentials. `gpt-switch doctor` lists the path each helper resolves to.
- Switch results and `gpt-switch current` label an `auth.json` active slot as plaintext, including the `auto` mode fallback after a failed keyring write.
- The security validator allows only the Node built-ins the runtime uses, blocks `WebSocket`, `eval()`, and the `Function` constructor, and `pnpm dist:check` applies the same checks to `dist/cli.mjs` and `dist/index.mjs`.
- GitHub Actions now runs `pnpm dist:check --git-clean` and `pnpm verify` on Linux, macOS, and Windows for pushes to `main` and pull requests.
- Release tags publish the GitHub Release assets and `SHA256SUMS.txt` from CI after the same gate. The workflow can also sync the Homebrew tap and publish to npm with provenance.

## gpt-switch v0.2.1

- On macOS and Linux, switching accounts in the picker now restarts the managed Codex daemon for the current `CODEX_HOME`. If only the daemon is running, one Enter is enough.
- With a Codex terminal or desktop app open, Enter at the prompt switches and restarts the detected app and daemon. Press `s` to switch only or Esc to cancel. Reopen existing CLI sessions manually.
- The picker and exit summary warn when a restart is still needed. If the daemon restart fails, the selected account stays active. Run `codex app-server daemon restart` to retry.
- Use `--restart-daemon` with `gpt-switch use` or `gpt-switch -` to request the same daemon restart. The JSON result includes `daemonRestarted`, an optional `daemonRestartReason`, and `processProbeFailed` if you proceed after a failed check. Library consumers should handle the new `codex-daemon` process kind and `restarting-daemon` phase.

## gpt-switch v0.2.0

- Press `v` in the picker to check the active ChatGPT account's remaining quota and local reset times. Codex goes online only on request. Listing and switching stay offline.
- Press `i` for full account details. The picker masks emails by default and labels the last switch. Press Enter on the active row to refresh or sync. Press `u` to switch back, with the same two-account fallback as `gpt-switch -`.
- Enter at a running-app confirmation now switches without restarting. Use Shift+R to switch and restart the desktop app. Existing sessions keep their login until restarted.
- Interactive switching and logout offer to save an unsaved login or cancel. Discard requires `--discard-unsaved`. Correct invalid aliases in place in the picker.
- Existing account storage and command JSON formats are unchanged.

## gpt-switch v0.1.0

Switch between work and personal Codex CLI accounts while keeping the same local history, settings and skills.

- Save accounts in your OS keyring and switch by alias or with the interactive picker. Press `u` to switch back.
- Sign in with the official `codex login` flow. The switcher makes no network requests and has no runtime dependencies.
- Use `gpt-switch doctor` to check local storage. The CLI and picker support English and Simplified Chinese.

### Get started

On macOS and Linux, use Homebrew. Other installation methods require Node.js `^22.20.0 || >=24.0.0`. All platforms need an accessible OS keyring.

```sh
brew install ifelseboyxx/tap/gpt-switch
gpt-switch --version
```

Already signed in to Codex? Run `gpt-switch save -a work`, then `gpt-switch add -a personal`. Run `gpt-switch` to open the picker. Restart existing Codex sessions to use the selected account.

For a standalone install, download `gpt-switch.mjs` and verify it against `SHA256SUMS.txt`. Run `node gpt-switch.mjs --help` to see the commands.

[English guide](https://github.com/ifelseboyxx/gpt-switch/blob/v0.1.0/README.md) · [简体中文](https://github.com/ifelseboyxx/gpt-switch/blob/v0.1.0/README.zh-CN.md)
