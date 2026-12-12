# Reporting a Security Issue

If a bug could expose a Codex session, leak an OAuth token or `OPENAI_API_KEY`, overwrite another account, or bypass a credential or symlink check, keep the details private.

Open the repository's **Security** tab and choose **Report a vulnerability** if available. If that option is missing, open a public issue asking the maintainer for a private contact channel without including technical details.

## What to Include

- Affected `gpt-switch` version, OS, and Node.js version
- Codex CLI version and credential store mode (`file`, `keyring`, `auto`, or `ephemeral`, including any `GPT_SWITCH_CODEX_STORE` override)
- Expected behavior and observed outcome
- A minimal reproduction using `createMemoryKeyring()`, invented account aliases, and temporary `CODEX_HOME` / `GPT_SWITCH_HOME` directories (or an isolated `GPT_SWITCH_MACOS_KEYCHAIN` keychain on macOS)

## What to Omit

Never send real credentials, `auth.json` files, OS keyring exports, `accounts.json`, API keys, tokens, email addresses, or unredacted logs and screenshots.

## Local Trust Model

- `gpt-switch` has zero runtime dependencies. Listing, switching and diagnostics run offline.
- Pressing `v` in the interactive picker starts the official `codex app-server` over stdio. Codex uses its own authentication and network configuration and may make startup requests in addition to the quota request. Use a trusted Codex executable on your PATH.
- The picker checks the login before and after the query, verifies the user and workspace, and retains the result only in memory. No credentials are sent in the quota RPCs. Child output and errors are never relayed to the terminal.
- Saved account secrets are stored in the OS credential store under service `gpt-switch-vault`, never in `accounts.json`.
- Active Codex credentials remain owned by Codex CLI in `$CODEX_HOME` (`auth.json` or OS keyring service `Codex Auth`, depending on `cli_auth_credentials_store`).
