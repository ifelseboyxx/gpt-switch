import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_CLI = path.join(ROOT_DIR, 'dist', 'cli.mjs');
const DIST_INDEX = path.join(ROOT_DIR, 'dist', 'index.mjs');

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${header}.${body}.sig-test-only`;
}

function makeOAuthAuthJson(params: {
  readonly email: string;
  readonly accountId: string;
  readonly userId: string;
  readonly planType: string;
  readonly refreshToken: string;
  readonly paddingBytes?: number;
}): string {
  const pad = params.paddingBytes !== undefined ? 'x'.repeat(params.paddingBytes) : '';
  const idToken = makeJwt({
    email: params.email,
    exp: Math.floor(Date.now() / 1000) + 3600,
    'https://api.openai.com/auth': {
      chatgpt_plan_type: params.planType,
      chatgpt_account_id: params.accountId,
      chatgpt_user_id: params.userId,
    },
    ...(pad.length > 0 ? { pad } : {}),
  });
  const accessToken = makeJwt({
    sub: params.userId,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...(pad.length > 0 ? { pad } : {}),
  });
  return JSON.stringify(
    {
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: {
        id_token: idToken,
        access_token: accessToken,
        refresh_token: params.refreshToken,
        account_id: params.accountId,
      },
      last_refresh: '2026-12-12T10:00:00Z',
    },
    null,
    2,
  );
}

function runDistCli(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  const res = spawnSync(process.execPath, [DIST_CLI, ...args], {
    env,
    encoding: 'utf8',
    timeout: 15_000,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

function withIsolatedMacosKeychain(fn: (ctx: { readonly dir: string; readonly keychainPath: string }) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-e2e-'));
  const keychainPath = path.join(dir, 'test.keychain-db');
  const pass = '';
  try {
    execFileSync('/usr/bin/security', ['create-keychain', '-p', pass, keychainPath], { stdio: 'pipe' });
    try {
      execFileSync('/usr/bin/security', ['unlock-keychain', '-p', pass, keychainPath], { stdio: 'pipe' });
      fn({ dir, keychainPath });
    } finally {
      execFileSync('/usr/bin/security', ['delete-keychain', keychainPath], { stdio: 'pipe' });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function hasCodexBinary(): boolean {
  const res = spawnSync('codex', ['--version'], { encoding: 'utf8', timeout: 5000 });
  return res.status === 0;
}

void describe('dist/cli.mjs and dist/index.mjs end-to-end', () => {
  void it('prints version and help from bundled dist/cli.mjs', () => {
    const ver = runDistCli(['--version'], { PATH: process.env.PATH ?? '' });
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), 'gpt-switch 0.5.0');

    const help = runDistCli(['--help'], { PATH: process.env.PATH ?? '' });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /gpt-switch/);
    assert.match(help.stdout, /--quota/);

    const zhHelp = runDistCli(['--help', '--lang', 'zh'], { PATH: process.env.PATH ?? '' });
    assert.equal(zhHelp.status, 0);
    assert.match(zhHelp.stdout, /Codex 联网/);
  });

  void it('imports dist/index.mjs cleanly as a zero-dependency library', async () => {
    const api = (await import(pathToFileURL(DIST_INDEX).href)) as Record<string, unknown>;
    assert.equal(api.APP_NAME, 'gpt-switch');
    assert.equal(api.APP_VERSION, '0.5.0');
    assert.equal(typeof api.createMemoryKeyring, 'function');
    assert.equal(typeof api.createCodexActiveStore, 'function');
    assert.equal(typeof api.createAccountSwitcherService, 'function');
    assert.equal(typeof api.runDoctor, 'function');
    assert.equal(typeof api.runCli, 'function');
  });

  void it(
    'executes full multi-workspace and keyring lifecycle in an isolated macOS keychain',
    {
      skip: process.platform !== 'darwin',
    },
    () => {
      withIsolatedMacosKeychain(({ dir, keychainPath }) => {
        const codexHome = path.join(dir, 'codex');
        const switchHome = path.join(dir, 'switch');
        fs.mkdirSync(codexHome, { recursive: true });
        fs.writeFileSync(path.join(codexHome, 'config.toml'), 'cli_auth_credentials_store = "file"\n', 'utf8');

        const baseEnv: NodeJS.ProcessEnv = {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: dir,
          CODEX_HOME: codexHome,
          GPT_SWITCH_HOME: switchHome,
          GPT_SWITCH_MACOS_KEYCHAIN: keychainPath,
          NO_COLOR: '1',
        };

        const personalJson = makeOAuthAuthJson({
          email: 'alex@example.com',
          accountId: 'acct-personal',
          userId: 'user-alex',
          planType: 'plus',
          refreshToken: 'rt_personal_secret_token_0001',
          paddingBytes: 1200,
        });
        const teamJson = makeOAuthAuthJson({
          email: 'alex@example.com',
          accountId: 'acct-team',
          userId: 'user-alex',
          planType: 'team',
          refreshToken: 'rt_team_secret_token_0002',
          paddingBytes: 1200,
        });

        // Save first workspace in file mode (with real >3.5KB chunked OS Keychain vault).
        fs.writeFileSync(path.join(codexHome, 'auth.json'), personalJson, { mode: 0o600 });
        const save1 = runDistCli(['save', 'personal', '--json'], baseEnv);
        assert.equal(save1.status, 0, save1.stderr);
        assert.doesNotMatch(save1.stdout, /rt_personal_secret_token_0001/);

        const refresh = runDistCli(['save', 'personal', '--json'], baseEnv);
        assert.equal(refresh.status, 0, refresh.stderr);

        // Save second workspace under the same email.
        fs.writeFileSync(path.join(codexHome, 'auth.json'), teamJson, { mode: 0o600 });
        const save2 = runDistCli(['save', 'work', '--json'], baseEnv);
        assert.equal(save2.status, 0, save2.stderr);
        assert.doesNotMatch(save2.stdout, /rt_team_secret_token_0002/);

        // Ambiguous email query must fail instead of silently picking a workspace.
        const ambiguous = runDistCli(['use', 'alex@example.com', '--force'], baseEnv);
        assert.equal(ambiguous.status, 1);
        assert.match(ambiguous.stderr, /alias/i);

        // Switch to personal and verify auth.json contents and sanitized accounts.json.
        const sw1 = runDistCli(['use', 'personal', '--force', '--json'], baseEnv);
        assert.equal(sw1.status, 0, sw1.stderr);
        assert.doesNotMatch(sw1.stdout, /rt_personal_secret_token_0001/);
        const activeAfterSw1 = JSON.parse(fs.readFileSync(path.join(codexHome, 'auth.json'), 'utf8')) as {
          tokens?: { account_id?: string; refresh_token?: string };
        };
        assert.equal(activeAfterSw1.tokens?.account_id, 'acct-personal');
        assert.equal(activeAfterSw1.tokens?.refresh_token, 'rt_personal_secret_token_0001');

        const accountsJsonRaw = fs.readFileSync(path.join(switchHome, 'accounts.json'), 'utf8');
        assert.doesNotMatch(accountsJsonRaw, /rt_personal_secret_token_0001|rt_team_secret_token_0002|eyJ/);

        // Undo via `-` returns to work.
        const undo = runDistCli(['-', '--force', '--json'], baseEnv);
        assert.equal(undo.status, 0, undo.stderr);
        const activeAfterUndo = JSON.parse(fs.readFileSync(path.join(codexHome, 'auth.json'), 'utf8')) as {
          tokens?: { account_id?: string };
        };
        assert.equal(activeAfterUndo.tokens?.account_id, 'acct-team');

        // Switch Codex config to keyring mode and switch to a compact payload (<4080B) via real macOS Keychain.
        const smallApi = JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test-keyring-0000000000000099' });
        fs.writeFileSync(path.join(codexHome, 'auth.json'), smallApi, { mode: 0o600 });
        const saveApi = runDistCli(['save', 'ci-key', '--json'], baseEnv);
        assert.equal(saveApi.status, 0, saveApi.stderr);

        fs.writeFileSync(path.join(codexHome, 'config.toml'), 'cli_auth_credentials_store = "keyring"\n', 'utf8');
        const swKeyring = runDistCli(['use', 'ci-key', '--force', '--discard-unsaved', '--json'], baseEnv);
        assert.equal(swKeyring.status, 0, swKeyring.stderr);
        assert.equal(fs.existsSync(path.join(codexHome, 'auth.json')), false);

        const doctorKeyring = runDistCli(['doctor', '--json'], baseEnv);
        assert.equal(doctorKeyring.status, 0, doctorKeyring.stdout + doctorKeyring.stderr);
        const doctorJson = JSON.parse(doctorKeyring.stdout) as { ok: boolean; storeMode: string };
        assert.equal(doctorJson.ok, true);
        assert.equal(doctorJson.storeMode, 'keyring');
      });
    },
  );

  void it(
    'interoperates end-to-end with real local codex CLI in an isolated temp home',
    {
      skip: process.platform !== 'darwin' || !hasCodexBinary(),
    },
    () => {
      withIsolatedMacosKeychain(({ dir, keychainPath }) => {
        const homeDir = path.join(dir, 'home');
        const codexHome = path.join(dir, 'codex');
        const switchHome = path.join(dir, 'switch');
        fs.mkdirSync(homeDir, { recursive: true });
        fs.mkdirSync(codexHome, { recursive: true });
        fs.writeFileSync(path.join(codexHome, 'config.toml'), 'cli_auth_credentials_store = "file"\n', 'utf8');

        const isolatedEnv: NodeJS.ProcessEnv = {
          PATH: process.env.PATH ?? '/opt/homebrew/bin:/usr/bin:/bin',
          HOME: homeDir,
          TMPDIR: dir,
          CODEX_HOME: codexHome,
          GPT_SWITCH_HOME: switchHome,
          GPT_SWITCH_MACOS_KEYCHAIN: keychainPath,
          NO_COLOR: '1',
        };

        // Login account A via real codex CLI, save via gpt-switch.
        const loginA = spawnSync('codex', ['login', '--with-api-key'], {
          env: isolatedEnv,
          input: 'sk-e2e-alpha-0000000000000011\n',
          encoding: 'utf8',
          timeout: 10_000,
        });
        assert.equal(loginA.status, 0, loginA.stderr);
        assert.equal(runDistCli(['save', 'alpha'], isolatedEnv).status, 0);

        // Login account B via real codex CLI, save via gpt-switch.
        const loginB = spawnSync('codex', ['login', '--with-api-key'], {
          env: isolatedEnv,
          input: 'sk-e2e-beta-0000000000000022\n',
          encoding: 'utf8',
          timeout: 10_000,
        });
        assert.equal(loginB.status, 0, loginB.stderr);
        assert.equal(runDistCli(['save', 'beta'], isolatedEnv).status, 0);

        // Switch to alpha via gpt-switch and verify real codex login status observes alpha.
        const swAlpha = runDistCli(['use', 'alpha', '--force'], isolatedEnv);
        assert.equal(swAlpha.status, 0, swAlpha.stderr);
        const statusAlpha = spawnSync('codex', ['login', 'status'], {
          env: isolatedEnv,
          encoding: 'utf8',
          timeout: 10_000,
        });
        assert.equal(statusAlpha.status, 0);
        assert.match(statusAlpha.stdout + statusAlpha.stderr, /0011/);

        // Undo via `-` and verify real codex login status observes beta.
        const swBeta = runDistCli(['-', '--force'], isolatedEnv);
        assert.equal(swBeta.status, 0, swBeta.stderr);
        const statusBeta = spawnSync('codex', ['login', 'status'], {
          env: isolatedEnv,
          encoding: 'utf8',
          timeout: 10_000,
        });
        assert.equal(statusBeta.status, 0);
        assert.match(statusBeta.stdout + statusBeta.stderr, /0022/);

        // Logout via gpt-switch and verify real codex login status reports not logged in.
        const logout = runDistCli(['logout', '--force'], isolatedEnv);
        assert.equal(logout.status, 0, logout.stderr);
        const statusEmpty = spawnSync('codex', ['login', 'status'], {
          env: isolatedEnv,
          encoding: 'utf8',
          timeout: 10_000,
        });
        assert.notEqual(statusEmpty.status, 0);
      });
    },
  );
});
