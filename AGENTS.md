# AGENTS.md

Repository guidance for automated agents working in `gpt-switch`.

## Commands

- `pnpm check:fast` - run `oxlint`, `oxfmt --check`, `tsc --noEmit`, and `scripts/validate-all.mts`
- `pnpm verify` - run full verification (`lint`, `format:check`, `typecheck`, `validate`, `build`, `formula:check`, `test`; warnings fail)
- `pnpm verify:fix` - format files and run `pnpm verify`
- `pnpm build` - bundle standalone `dist/cli.mjs`, `dist/index.mjs`, and `.d.mts` declarations
- `pnpm formula:sync` - regenerate `Formula/gpt-switch.rb` from `package.json` and `dist/cli.mjs`
- `pnpm formula:check` - verify `Formula/gpt-switch.rb` matches `package.json` and `dist/cli.mjs`
- `pnpm dist:check` - verify `dist/` freshness, `.d.mts` typechecking, executable bits, and `Formula/gpt-switch.rb` parity
- `node scripts/release-meta.mts gate|notes|verify-ref` - tag, CHANGELOG, and remote-ref checks used by `.github/workflows/release.yml`
- `node scripts/sync-homebrew-tap.mts --tap-dir <path>` - manually copy verified `Formula/gpt-switch.rb` into a local `homebrew-tap` checkout (never auto-runs during `verify` or `build`)

## Environment Variables

- `CODEX_HOME` - overrides Codex CLI home directory (default: `~/.codex`)
- `GPT_SWITCH_HOME` - overrides `gpt-switch` metadata and lock directory (default: `$CODEX_HOME/gpt-switch`)
- `GPT_SWITCH_CODEX_STORE` - overrides Codex credential store mode (`file`, `keyring`, `auto`, or `ephemeral`; otherwise read from `$CODEX_HOME/config.toml`)
- `GPT_SWITCH_MACOS_KEYCHAIN` - isolates macOS Keychain reads and writes to a specified disposable keychain file during tests

## Non-Negotiable Invariants

1. Zero runtime dependencies (`dependencies` in `package.json` must remain omitted or empty `{}`).
2. Zero network modules, zero `fetch()`, zero direct remote OpenAI API calls, and zero `SIGKILL` in `src/`. Only an explicit quota request (`g` in the picker, `gpt-switch quota`, or `--quota`) may start the official Codex App Server for online quota checks. Listing, switching and diagnostics stay offline.
3. Never write raw credentials to `accounts.json`, logs, stdout, or stderr; never pass secrets in subprocess `argv`.
4. Keep every source, script, and test file `<= 500` lines, LF-only, and free of pictographic emoji.
5. Never touch the host user's real OS login keychain in tests; use `MemoryKeyring` or an isolated temporary keychain via `GPT_SWITCH_MACOS_KEYCHAIN`.
6. Keep `Formula/gpt-switch.rb` synchronized with `package.json`, `dist/cli.mjs`, and `homebrew-tap` invariants (`https://`, 64-hex `sha256`, no redundant `version`, `formula_opt_bin("node")`, deterministic `test do`).
