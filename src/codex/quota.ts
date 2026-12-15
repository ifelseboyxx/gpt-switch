import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

import { isCodexStoreMode } from '../core/codex-config.ts';
import {
  APP_NAME,
  APP_VERSION,
  CODEX_BIN,
  CODEX_STORE_ENV,
  MACOS_KEYCHAIN_ENV,
  MAX_COMMAND_OUTPUT_BYTES,
} from '../core/constants.ts';
import { resolveTrustedCommand } from '../core/executable.ts';
import { isRecord, nonEmptyStr, normalizeEmail } from '../core/guards.ts';
import type { DecodedCodexCredential, QuotaWindow } from '../types.ts';

const QUOTA_TIMEOUT_MS = 15_000;
const MAX_DATE_MS = 8_640_000_000_000_000;
const REQUESTS = {
  initialize: { clientInfo: { name: APP_NAME, title: null, version: APP_VERSION }, capabilities: null },
  'account/read': { refreshToken: false },
  'account/rateLimits/read': { excludeResetCreditDetails: true },
} as const;

type RequestMethod = keyof typeof REQUESTS;

// Codex cannot honor gpt-switch's disposable keychain override, so quota is unavailable under it.
export function canQueryQuota(
  credential: DecodedCodexCredential | null,
  env: NodeJS.ProcessEnv,
): credential is DecodedCodexCredential & { readonly accountId: string } {
  return (
    nonEmptyStr(env[MACOS_KEYCHAIN_ENV]) === undefined &&
    credential?.kind === 'chatgpt' &&
    credential.accountId !== null &&
    (credential.userId !== null || credential.email !== null)
  );
}

function unavailable(): Error {
  return new Error('Codex quota unavailable.');
}

function matchesUser(value: unknown, credential: DecodedCodexCredential): boolean {
  if (!isRecord(value) || !isRecord(value.account) || value.account.type !== 'chatgpt') return false;
  if (credential.userId !== null && value.userId != null) return credential.userId === value.userId;
  const email = value.account.email;
  return credential.email !== null && typeof email === 'string' && normalizeEmail(email) === credential.email;
}

function parseWindow(value: unknown): QuotaWindow | null {
  if (value == null) return null;
  if (!isRecord(value)) throw unavailable();
  const { windowDurationMins: minutes, usedPercent, resetsAt } = value;
  if (minutes === null) return null;
  if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes <= 0) throw unavailable();
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) {
    throw unavailable();
  }
  if (
    resetsAt != null &&
    (typeof resetsAt !== 'number' || !Number.isSafeInteger(resetsAt) || resetsAt <= 0 || resetsAt * 1000 > MAX_DATE_MS)
  ) {
    throw unavailable();
  }
  return { minutes, remainingPercent: 100 - usedPercent, resetsAtMs: resetsAt == null ? null : resetsAt * 1000 };
}

function parseLimits(value: unknown, accountId: string): QuotaWindow[] {
  if (!isRecord(value) || value.accountId !== accountId) throw unavailable();
  // The single-bucket view may be another model when no Codex bucket exists.
  const buckets = value.rateLimitsByLimitId;
  const bucket = isRecord(buckets) ? buckets.codex : value.rateLimits;
  if (!isRecord(bucket)) throw unavailable();
  if (bucket.limitId !== 'codex' && !(isRecord(buckets) && bucket.limitId == null)) throw unavailable();
  const windows = [parseWindow(bucket.primary), parseWindow(bucket.secondary)].filter((w) => w !== null);
  if (windows.length === 0 || windows[0]?.minutes === windows[1]?.minutes) throw unavailable();
  return windows.sort((a, b) => a.minutes - b.minutes);
}

function codexEnvironment(env: NodeJS.ProcessEnv, codexHome: string): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { CODEX_HOME: codexHome };
  // Preserve OS credential-store discovery without inheriting alternate credentials or runtime injection flags.
  for (const [key, value] of Object.entries(env)) {
    if (
      /^(PATH|HOME|USERPROFILE|SYSTEMROOT|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|SSL_CERT_FILE|SSL_CERT_DIR|HTTPS_PROXY|HTTP_PROXY|NO_PROXY)$/i.test(
        key,
      )
    ) {
      childEnv[key] = value;
    }
  }
  return childEnv;
}

export async function readCodexQuota(
  credential: DecodedCodexCredential,
  codexHome: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<readonly QuotaWindow[]> {
  if (signal.aborted || !canQueryQuota(credential, env)) throw unavailable();
  const args = ['app-server', '--listen', 'stdio://'];
  const override = nonEmptyStr(env[CODEX_STORE_ENV])?.toLowerCase();
  if (override !== undefined) {
    if (!isCodexStoreMode(override) || override === 'ephemeral') throw unavailable();
    args.push('-c', `cli_auth_credentials_store="${override}"`);
  }
  const { accountId } = credential;
  const childEnv = codexEnvironment(env, codexHome);
  const codexBin = resolveTrustedCommand(CODEX_BIN, childEnv, process.platform);
  if (codexBin === null) throw unavailable();
  const child = spawn(codexBin, args, {
    cwd: codexHome,
    env: childEnv,
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });

  return new Promise<readonly QuotaWindow[]>((resolve, reject) => {
    let pending: RequestMethod = 'initialize';
    let totalBytes = 0;
    let settled = false;
    const lines = createInterface({ input: child.stdout });
    const finish = (windows: readonly QuotaWindow[] | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      lines.close();
      child.stdin.destroy();
      child.stdout.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      child.unref();
      if (windows === null) reject(unavailable());
      else resolve(windows);
    };
    const fail = (): void => finish(null);
    const timer = setTimeout(fail, QUOTA_TIMEOUT_MS);
    signal.addEventListener('abort', fail, { once: true });
    child.on('error', fail);
    child.on('close', fail);
    child.stdin.on('error', fail);
    child.stdout.on('error', fail);
    lines.on('error', fail);
    child.stdout.prependListener('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_COMMAND_OUTPUT_BYTES) fail();
    });

    const request = (method: RequestMethod): void => {
      pending = method;
      child.stdin.write(JSON.stringify({ id: method, method, params: REQUESTS[method] }) + '\n');
    };
    const receive = (message: unknown): void => {
      if (!isRecord(message)) return fail();
      if (message.id === undefined && typeof message.method === 'string') return;
      if (message.id !== pending || message.error != null || !isRecord(message.result)) return fail();
      switch (pending) {
        case 'initialize':
          child.stdin.write('{"method":"initialized"}\n');
          return request('account/read');
        case 'account/read':
          if (!matchesUser(message.result, credential)) return fail();
          return request('account/rateLimits/read');
        case 'account/rateLimits/read':
          return finish(parseLimits(message.result, accountId));
      }
    };
    lines.on('line', (line) => {
      if (settled) return;
      try {
        receive(JSON.parse(line));
      } catch {
        fail();
      }
    });
    request('initialize');
  });
}
