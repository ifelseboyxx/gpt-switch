# Architecture

This document explains the module boundaries, storage contracts, switching invariants, and shared `$CODEX_HOME` design decision in `gpt-switch`.

## Layer model

`src/` follows a strict unidirectional dependency graph enforced via AST inspection in `scripts/validate-security.mts`.

```mermaid
flowchart TD
  root["root (src/cli-entry.ts, src/index.ts)"]
  cli["cli (src/cli/)"]
  service["service (src/service/)"]
  codex["codex (src/codex/)"]
  keyring["keyring (src/keyring/)"]
  store["store (src/store/)"]
  process["process (src/process/)"]
  core["core (src/core/)"]
  types["types (src/types.ts)"]

  root --> cli
  cli --> service
  cli --> codex
  service --> codex
  service --> keyring
  service --> store
  service --> process
  codex --> keyring
  keyring --> core
  codex --> core
  store --> core
  process --> core
  service --> core
  cli --> core
  core --> types
```

| Layer | Location | Allowed imports | Responsibility |
| --- | --- | --- | --- |
| `types` | `src/types.ts` | None | Shared domain interfaces and option types. |
| `core` | `src/core/` | `types`, `core` | Constants, path resolution, TOML store-mode parsing, offline JWT codec, guards, bounded file I/O, `.lock`, and subprocess runner. |
| `keyring` | `src/keyring/` | `types`, `core`, `keyring` | Platform OS keyring adapters (`macos`, `linux`, `windows`), `MemoryKeyring`, and two-generation chunked vault protocol. |
| `codex` | `src/codex/` | `types`, `core`, `keyring`, `codex` | Active Codex credential store adapter for `file`, `keyring`, `auto`, and `ephemeral` modes, plus the on-demand quota adapter. |
| `store` | `src/store/` | `types`, `core`, `store` | Sanitized `accounts.json` schema validation, query matching, and `SECRET_LEAK_GUARD_RE` enforcement. |
| `process` | `src/process/` | `types`, `core`, `process` | Codex process detection (`cli`, `ide`, `app`, `daemon`), guard policy classification, and two-phase desktop and daemon stop/start helpers. |
| `service` | `src/service/` | `types`, `core`, `keyring`, `codex`, `store`, `process`, `service` | Transactional account switcher, stop-before-write process lifecycle, add-account workflow, guards, commit and rollback logic, and `doctor` checks. |
| `cli` | `src/cli/` | All lower layers and `cli` | Argument parsing, command formatting, zero-flicker TUI, and English and Chinese localization. |
| `root` | `src/*.ts` | All layers | Package exports (`src/index.ts`) and executable CLI entry (`src/cli-entry.ts`). |

### Static security gate

`scripts/validate-security.mts` parses every non-test `.ts` and `.mts` file in `src/` with `oxc-parser` and fails verification if any of these rules break. `scripts/dist-check.mts` runs the same import and pattern checks (without the layer rule) on `dist/cli.mjs` and `dist/index.mjs`:

- `package.json` declares any runtime `dependencies`.
- Any `src/` file imports a third-party package, a bare built-in name, or a Node built-in outside `ALLOWED_BUILTIN_MODULES` (`node:child_process`, `node:crypto`, `node:fs`, `node:os`, `node:path`, `node:readline`, `node:url`). Adding a built-in requires adding it to the allowlist.
- Any `src/` file uses a non-literal dynamic `import()`, `createRequire`, `getBuiltinModule`, `fetch(`, `WebSocket`, `EventSource`, `XMLHttpRequest`, `eval(`, the `Function` constructor, `process.binding`, `process.dlopen`, `SIGKILL`, `pkill ... -9`, `taskkill ... /F`, or remote OpenAI URLs (`chatgpt.com/backend-api`, `auth.openai.com`, `api.openai.com/v1`).
- Any import crosses outside `LAYER_ORDER`.

Offline JWT claim property names in `src/core/token-codec.ts` (`https://api.openai.com/profile` and `https://api.openai.com/auth`) are local OIDC JSON keys read from `id_token`, never network requests.

### On-demand quota

The tool starts `codex app-server --listen stdio://` only on an explicit quota request (`g` in the picker, `gpt-switch quota`, or `--quota`). The child inherits the selected Codex home and a restricted environment. It may perform its own network requests. No token is provided in arguments or JSON-RPC. `account/read` verifies the ChatGPT user and `account/rateLimits/read` must identify the active workspace. The adapter selects the Codex bucket and sorts windows by their reported duration.

`src/service/quota-sync.ts` checks the active credential fingerprint before and after the read and discards the result if it changed. Under the file lock it stores the windows as `lastQuota` on the saved account that matches the queried credential; an unsaved login's result stays in the caller's memory. An abort signal invalidates late replies on cancellation, another action, or exit. Missing identity, unverifiable results and process failures never produce estimated percentages. The demo and disposable macOS keychain do not start the adapter.

## Storage contracts

### OS keyring vault

All saved account credentials live in the OS native keyring under service `gpt-switch-vault`.

#### Profile IDs

`deriveProfileId()` in `src/core/token-codec.ts` decodes `auth.json` payloads offline and assigns a stable vault key:

| Auth kind | Profile ID format | Distinction |
| --- | --- | --- |
| `chatgpt` | `chatgpt:<email>/<accountId>` | Distinguishes multiple OpenAI workspaces under the same email. |
| `chatgpt` (no `accountId`) | `email:<email>` | Fallback when only email is present in `id_token`. |
| `chatgpt` (no `email`) | `acct:<accountId>` | Fallback when only workspace `account_id` is present. |
| `apikey` | `apikey:<tokenFingerprint[:16]>` | Keyed by SHA-256 of `apikey:<OPENAI_API_KEY>`. |
| `opaque` | `fp:<tokenFingerprint[:16]>` | Keyed by SHA-256 of canonical raw payload. |

Before writing to the vault, `writeVerifiedBackup()` compacts JSON credentials into a single line via `canonicalizeCredentialPayload()`. Single-line printable ASCII prevents macOS `/usr/bin/security` from falling back to hex encoding on pretty-printed `auth.json`.

#### Two-generation chunking

`src/keyring/chunked.ts` handles OS keyring entry size limits:

1. Payloads at or below `MAX_SINGLE_KEYRING_ITEM_BYTES` (3400 UTF-8 bytes) write directly under `<profileId>`. If macOS rejects the line because escaping or non-ASCII hex encoding pushes `/usr/bin/security -i` over `MACOS_INTERACTIVE_MAX_LINE_BYTES` (4080 bytes), the writer falls through to base64 chunking.
2. Larger payloads are base64-encoded and split into chunks of up to 3400 ASCII characters, capped at `MAX_VAULT_CHUNKS` (32 chunks).
3. Writes stage all chunks into the inactive generation (`0` or `1`) under keys `<profileId>#g.<gen>.<index>`.
4. Once all staged chunks succeed, the writer publishes the manifest under `<profileId>` as `gpt-switch-chunked:v2:<gen>:<count>:<sha256>`.
5. After publication, orphan chunks from the opposite generation and legacy `v1` keys (`<profileId>#chunk.<index>`) are deleted. If manifest publication fails or times out, the writer re-reads `<profileId>` and discards staged chunks only when the previous manifest is still active.
6. Reads reassemble chunks according to the manifest, decode base64, and reject the entry if the recomputed SHA-256 differs from the manifest digest.

#### Platform keyring backends

Secrets never appear in subprocess `argv`. Every backend transfers credential payloads over `stdin` and scrubs raw secret values from error diagnostics:

| Platform | Implementation | Transport and write behavior |
| --- | --- | --- |
| macOS (`darwin`) | `src/keyring/macos.ts` | Uses `/usr/bin/security -i` over `stdin` (4080-byte line cap). Updates entries in place with `add-generic-password -U`. After an error it accepts a matching readback and leaves any other value intact. Tests use `GPT_SWITCH_MACOS_KEYCHAIN` for isolation. |
| Linux (`linux`) | `src/keyring/linux.ts` | Uses `secret-tool store` over `stdin` (tries `--collection=login`, then default collection) and `lookup` and `clear` for reads and deletes. |
| Windows (`win32`) | `src/keyring/windows.ts` | Sends a P/Invoke script over `stdin` to `powershell.exe -NoProfile -NonInteractive -Command -` calling `advapi32.dll` (`CredRead`, `CredWrite`, `CredDelete`, `CredFree`) with `CRED_TYPE_GENERIC` and `CRED_PERSIST_LOCAL_MACHINE`, target `<service>:<account>`. Supports batch `deleteMany`. |
| Tests | `src/keyring/memory.ts` | In-memory `MemoryKeyring` so unit and integration tests never touch a real OS login keyring. |

### Sanitized metadata index

Non-secret account metadata lives at `$GPT_SWITCH_HOME/accounts.json` (default `$CODEX_HOME/gpt-switch/accounts.json`):

- Directory `$GPT_SWITCH_HOME` is created with mode `0700`. `ensurePrivateDirSync` and `assertNoSymlinkAncestorsSync` reject symlinked directories and symlinked ancestors (permitting only verified macOS root symlinks `/var`, `/tmp`, and `/etc`).
- `accounts.json` schema (`version: 1`) holds `previousAccountId` and an array of `AccountRecord` entries containing `id`, `alias`, `authKind`, `authMode`, `email`, `planType`, `accountId`, masked `apiKeyHint` (`sk-...xxxx` or `configured`), 64-hex `tokenFingerprint`, 64-hex `payloadFingerprint`, `savedAt`, `updatedAt`, and `lastSwitchedAt`.
- `SECRET_LEAK_GUARD_RE` scans raw JSON on both read and write and rejects `refresh_token`, `access_token`, `id_token`, `OPENAI_API_KEY`, `personal_access_token`, `go-keyring-base64:`, `sk-` keys, `rt_` tokens, and JWT patterns.
- `atomicWritePrivateFileSync` writes to an exclusive temporary file (`O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW`) with mode `0600`, runs `fsync`, re-checks symlinks, and renames atomically.
- `$GPT_SWITCH_HOME/.lock` (`src/core/file-lock.ts`) serializes mutations with exclusive file creation (`<pid>:<timestamp>:<nonce>`), a 10-second acquisition timeout, and stale lock reclamation after 30 seconds once the recorded PID is dead, coordinated through a `.lock.reclaim` file.
- Bounded file reads cap `accounts.json` and `config.toml` at 1 MiB, credentials at 512 KiB, and lock files at 1 KiB.

### Codex active store adapter

`src/codex/active-store.ts` abstracts the active credential slot owned by Codex CLI.

Store mode resolution (`src/core/codex-config.ts`) checks `GPT_SWITCH_CODEX_STORE` first, then reads top-level `cli_auth_credentials_store` from `$CODEX_HOME/config.toml` (stopping at the first `[table]` header so `[profiles.*]` sections do not shadow root config), defaulting to `file`.

| Mode | Read | Write | Delete | Notes |
| --- | --- | --- | --- | --- |
| `file` | Bounded read of `$CODEX_HOME/auth.json` following symlinks (max 40 hops). | `atomicWriteCodexAuthFileSync` writes mode `0600` temp file, `fsync`, atomic rename to resolved target. | Refuses symlinks before removing `auth.json`. | Rejects hard-linked (`nlink > 1`) and read-only files, matching Codex `storage_file.rs`. |
| `keyring` | Reads service `Codex Auth` and account `cli\|<sha256(realpath(codexHome))[:16]>`, decoding macOS hex JSON if needed. | Writes compact JSON via `stdin`, then removes fallback `auth.json`. Cleanup errors propagate. | Deletes keyring entry and fallback `auth.json`. | Refused on Windows with `UnsupportedCodexStoreError` because Codex Windows `keyring` uses Codex's internal encrypted `Secrets` store. |
| `auto` | Reads `auth.json` only when the keyring confirms no entry on macOS and Linux. Uses `auth.json` on Windows. | Tries keyring and removes `auth.json` on macOS and Linux. On keyring write failure, deletes stale keyring entry before falling back to atomic `auth.json`. | Stops if keyring deletion fails, then removes `auth.json` on success. | Prevents split-brain where Codex loads stale keyring data instead of a newer `auth.json`. |
| `ephemeral` | Throws `EphemeralCodexStoreError`. | Throws `EphemeralCodexStoreError`. | Throws `EphemeralCodexStoreError`. | In-memory credentials cannot be switched externally. |

## Safe switching and rollback

`AccountSwitcherService.switchAccount` runs inside `withFileLock` and guards every mutation against data loss and external races.

```mermaid
sequenceDiagram
  participant Caller
  participant Service as AccountSwitcherService
  participant Procs as Desktop / Daemon
  participant Vault as OS Keyring Vault
  participant Active as CodexActiveStore
  participant Index as accounts.json

  Caller->>Service: switchAccount(query, options)
  Service->>Index: readAccountIndexSync (under .lock)
  Service->>Active: read active credential
  Service->>Vault: readVerifiedBackup(target)
  Service->>Service: checkUnsavedActiveGuard + checkProcessGuard
  opt Daemon running (default) / --restart-app
    Service->>Procs: stopBeforeWrite (App first, then Daemon)
    Service->>Active: re-read active slot (capture pre-exit refresh)
  end
  opt Active token drifted since last save
    Service->>Vault: writeVerifiedBackup(outgoing) + readback check
    Service->>Index: atomic update outgoing fingerprints
  end
  Service->>Active: assertActiveUnchanged(rawActive)
  Service->>Active: write(targetSecret)
  Service->>Active: readback + verify payloadFingerprint
  alt Write, verification, or post-stop check fails
    Service->>Active: rollbackActiveSlot (preserve racing third-party login)
    Service->>Procs: recoverStopped (best-effort restart stopped targets)
    Service-->>Caller: throw error
  else Readback matches target
    Service->>Index: atomic update lastSwitchedAt + previousAccountId
    alt Index write fails
      Service->>Active: rollbackActiveSlot
      Service->>Procs: recoverStopped
      Service-->>Caller: throw index-failed error
    else Success
      opt Stopped processes
        Service->>Procs: startAfterCommit (Daemon first, then App)
      end
      Service-->>Caller: SwitchAccountResult
    end
  end
```

Key transaction invariants:

- **Outgoing refresh-token sync.** If Codex rotated `access_token` or `refresh_token` while an account was active, `syncDriftedTokenToVault` verifies account identity, writes the refreshed payload to `gpt-switch-vault`, confirms readback equality, and updates `accounts.json` before overwriting the active slot.
- **Race-safe rollback.** Before restoring `rawActive` (or clearing an originally empty slot), `rollbackActiveSlot` reads the active slot again. If the slot contains a different payload, rollback leaves it intact even when the account ID matches the target.
- **Add-account flow.** `prepareAddAccount` enforces process and unsaved guards, syncs any drifted token, verifies the outgoing backup, and clears the active slot. `completeAddAccount` rejects re-logging into the same account (`isSameCredential`), and `rollbackAddAccount` restores `previousRawSecret` if the user cancels `codex login`.

## Process detection and graceful stop-before-write

- On POSIX, `src/process/detector.ts` runs `ps -axo pid=,lstart=,command=`. It classifies four kinds: `codex-cli`, `codex-ide` (IDE extension binaries matching `/extensions/openai.chatgpt.../codex`, with static host labels for Cursor, VS Code, Windsurf, and Antigravity, including paths with spaces and leading flags such as `-c features.code_mode_host=true app-server`), `codex-app` (`Codex.app/Contents/MacOS/Codex` and bundled `Codex.app/Contents/Resources/.../codex` helpers), and `codex-daemon` (`app-server --managed-daemon` whose PID matches `$CODEX_HOME/app-server-daemon/daemon.pid` or `$CODEX_HOME/app-server-daemon/app-server.pid`). Transient `codex app-server daemon` helpers and `.staging` release binaries are ignored. On Windows, `tasklist /FO CSV /NH` exposes image names only, so the probe cannot distinguish IDE extensions or a managed daemon from `codex.exe`. Both probes have a 4-second timeout.
- `src/process/policy.ts` (`analyzeRunningProcesses`) reduces detected processes into one `ProcessGuardState`: `clear`, `probe-failed`, `daemon-only`, `restartable-only` (desktop app with optional daemon, zero CLI/IDE sessions), or `blocked-sessions` (at least one `codex-cli` or `codex-ide`).
- In the picker, `daemon-only` switches immediately by stopping and restarting the daemon (`restartDaemon: 'if-running'`). `restartable-only` prompts with `[Enter]` to close `Codex.app` (and daemon) before writing credentials, `[r]` to re-check, `[f]` to force-switch (still restarting a running managed daemon), or `Esc` to cancel. `blocked-sessions` and `probe-failed` show exact host and PID details and bind `[Enter]` and `[r]` to re-check instead of switching; forcing requires explicit `[f]` (still restarting any running managed daemon). Removing an active account with `[x]` (or `remove --logout`) clears the active slot and restarts a running managed daemon. The service repeats the process check under the switch lock before modifying state.
- Command-line `use`, `-`, `logout`, `add`, and `remove --logout` default to `restartDaemon: 'if-running'` (explicit `--restart-daemon` warns if no daemon is running; `--no-restart-daemon` opts out and requires `--force` in non-TTY runs while a daemon is running), and `use` also accepts `--restart-app`. In non-TTY runs, when managed lifecycle policies cover every running process (no CLI or IDE sessions, with `--restart-app` whenever `Codex.app` is running), the guard proceeds without requiring `--force` so stop failures still abort safely. `src/service/process-lifecycle.ts` runs stop-before-write inside the switch lock: it stops `Codex.app` first and the managed daemon second (`codex app-server daemon stop` with a 20-second timeout, restricted `CODEX_HOME` environment, and bounded POSIX exit polling), re-reads the active slot to capture any final pre-exit token refresh (rejecting account swaps as `session-changed`), commits and verifies the target credential, then runs `codex app-server daemon start` and relaunches `Codex.app`. If stopping or any post-stop step fails without `--force`, the switch aborts before committing and attempts to restart any already-stopped targets (reporting unrecovered targets in the error). If starting after a verified commit fails, the new login stays active.
- Desktop shutdown stays within a 5-second budget with zero `SIGKILL`:
  - On macOS, `osascript -e 'tell application "Codex" to quit'` runs first, followed by `SIGTERM` on PIDs re-verified against `pid`, `command`, and `startedAt`, then `open -a Codex` after commit.
  - On Linux, verified `SIGTERM` closes the app and `gpt-switch` prompts you to reopen it after commit.
  - On Windows, PowerShell calls `CloseMainWindow()` on verified PIDs and `gpt-switch` prompts you to reopen the app from Start Menu after commit.

## Shared CODEX_HOME and OS keyring vault tradeoffs

`gpt-switch` switches the active credential inside one shared `$CODEX_HOME` and archives inactive logins in the OS keyring, rather than creating an isolated `CODEX_HOME` directory per account.

Why this design was chosen:

- Users keep shared `skills/`, `rules/`, `AGENTS.md`, `config.toml`, and `thread_history` SQLite databases across account switches without duplicating or symlinking them.
- Standard `codex` commands and `Codex.app` pick up the active account directly without shell wrappers or per-command environment overrides.
- Inactive credentials stay out of plaintext files on disk because only the OS keyring vault stores archived sessions.

Tradeoffs acknowledged from [codex-compatibility.md](codex-compatibility.md):

- **One active login per `CODEX_HOME`.** A new Codex CLI session can reuse a running daemon that still holds the previous login. Restart the daemon after switching if the picker or command did not restart it. Reopen existing CLI sessions manually. To run different accounts in parallel, give each process its own `CODEX_HOME`.
- **Shared local state.** Conversation history, skills, and configuration are shared across switched accounts inside the same `$CODEX_HOME`. They are not isolated between personal and work identities.
- **Direct keyring protocol coupling.** `keyring` and `auto` modes rely on Codex `0.177.1`'s `Codex Auth` service name and `cli|<sha256(canonical_codex_home)[:16]>` account key. On Windows, Codex `keyring` mode uses Codex's internal `Secrets` backend, so `gpt-switch` refuses `keyring` mode there instead of risking corruption.
- **No OS-user boundary.** All saved accounts belong to the same OS user. The vault prevents accidental plaintext copies on disk, but it cannot isolate credentials from another process running as the same OS user.

## Verification gates

Every change is verified by `pnpm verify`, which runs linting (`oxlint`), formatting (`oxfmt`), typechecking (`tsc --noEmit`), structural checks (`scripts/validate-all.mts`), bundling (`pnpm build`), Homebrew formula parity (`pnpm formula:check`), and the `node:test` suite:

| Script | Enforced invariant |
| --- | --- |
| `scripts/validate-security.mts` | Zero runtime dependencies, zero network APIs and URLs, zero `SIGKILL`, unidirectional `src/` layer graph. |
| `scripts/validate-no-emoji.mts` | Zero pictographic emoji across repository source, scripts, configs, and Markdown docs. |
| `scripts/validate-source-maintainability.mts` | LF line endings, `<= 500` lines per source, script, and test file, bounded comment density. |
| `scripts/validate-tsconfig-coverage.mts` | Every typed `.ts` and `.mts` file is included in CLI and IDE TypeScript projects. |
| `scripts/validate-test-layout.mts` | Unit tests live in sibling `__tests__/` directories and integration tests live in `tests/`. |
| `scripts/dist-check.mts` | `dist/` artifacts match a fresh build, `.d.mts` declarations typecheck, executable bits are set, and `Formula/gpt-switch.rb` matches `package.json` and `dist/cli.mjs`. |

See [../SECURITY.md](../SECURITY.md) for vulnerability reporting and [../CODING_STANDARDS.md](../CODING_STANDARDS.md) for review criteria.
