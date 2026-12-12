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
