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
- An explicit quota refresh (`g` in the interactive picker, `gpt-switch quota`, or `--quota` on `current` and `use`) starts the official `codex app-server` over stdio. Codex uses its own authentication and network configuration and may make startup requests in addition to the quota request. `codex` and the other helper binaries resolve from absolute `PATH` entries only, never from the current directory or relative entries. A helper earlier on `PATH` still runs with your credentials, so keep those directories writable only by you. `gpt-switch doctor` shows the resolved paths.
- The refresh checks the login before and after the query and verifies the user and workspace. For a saved account it stores the window percentages and reset times in `accounts.json`; for an unsaved login it keeps them only in memory. No credentials are sent in the quota RPCs. Child output and errors are never relayed to the terminal.
- Saved account secrets are stored in the OS credential store under service `gpt-switch-vault`, never in `accounts.json`.
- Active Codex credentials remain owned by Codex CLI in `$CODEX_HOME` (`auth.json` or OS keyring service `Codex Auth`, depending on `cli_auth_credentials_store`). In `file` mode, and in `auto` mode after a failed keyring write, `auth.json` is plaintext protected by file permissions (`0600`) or, on Windows, by the user profile ACL.

## Out of Scope

- Offline guarantees describe `gpt-switch` itself. Malware running as your user can read the OS keyring and `auth.json` the same way `gpt-switch` and Codex do.
- `gpt-switch` does not decide whether using several accounts complies with OpenAI's terms, and it never rotates accounts on its own.
- Installers verify downloads against `SHA256SUMS.txt` from the same GitHub release. This detects corrupted downloads, not a compromised maintainer account. `--from-main` and `-FromMain` skip verification. Homebrew pins the `sha256` in `Formula/gpt-switch.rb`.
- `scripts/validate-security.mts` stops accidental network or code-execution APIs in `src/` and `dist/`. It is not proof against a malicious maintainer; reviewing the single-file `dist/cli.mjs` and rebuilding it from `src/` with `pnpm dist:check` is.
