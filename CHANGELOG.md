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
