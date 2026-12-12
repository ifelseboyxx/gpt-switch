import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import { isRecord } from '../../core/guards.ts';
import { decodeCodexCredentialOffline } from '../../core/token-codec.ts';
import { readCodexQuota } from '../quota.ts';

const credential = decodeCodexCredentialOffline(
  JSON.stringify({
    tokens: { account_id: 'workspace', refresh_token: 'fixture' },
  }),
);
const active = { ...credential, email: 'me@example.org', userId: 'owner' };
const account = { account: { type: 'chatgpt', email: 'Me@example.org' }, userId: 'owner' };
const weekly = { windowDurationMins: 10080, usedPercent: 100, resetsAt: null };
const hourly = { windowDurationMins: 300, usedPercent: 0, resetsAt: 2000000000 };
const limits = {
  accountId: 'workspace',
  rateLimits: { limitId: 'other', primary: weekly },
  rateLimitsByLimitId: { codex: { limitId: 'codex', primary: weekly, secondary: hourly } },
};

const fakeCodex = `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
const {account, limits, behavior} = JSON.parse(fs.readFileSync('fixture.json','utf8'));
fs.writeFileSync('observed',JSON.stringify({args:process.argv.slice(2),env:process.env})+'\\n');
function send(value) { process.stdout.write(JSON.stringify(value)+'\\n') }
const input = readline.createInterface({input:process.stdin});
input.on('line',line=>{
  const request = JSON.parse(line);
  fs.appendFileSync('observed',line+'\\n');
  const {id,method} = request;
  if(method==='initialize') {
    send({id,result:{userAgent:'fixture'}});
    send({method:'account/rateLimits/updated',params:{rateLimits:limits.rateLimits}});
  } else if(method==='account/read') {
    send({id,result:account});
  } else if(method==='account/rateLimits/read') {
    process.stderr.write('private-backend-diagnostic');
    if(behavior==='hang')return;
    if(behavior==='bad')return process.stdout.write('private-data\\n');
    if(behavior==='overflow')return process.stdout.write('x'.repeat(3000000));
    if(behavior==='error')return send({id,error:{message:'private-error'}});
    if(behavior==='exit')return process.exit(1);
    const response=JSON.stringify({id,result:limits})+'\\n';
    process.stdout.write(response.slice(0,9));
    setImmediate(()=>process.stdout.write(response.slice(9)));
  }
});
`;

function fixture(t: TestContext, overrides: object) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-quota-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'codex'), fakeCodex, { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify({ account, limits, ...overrides }));
  const env = { PATH: dir, HOME: dir, OPENAI_API_KEY: 'secret', CODEX_API_KEY: 'secret', GITHUB_TOKEN: 'secret' };
  const observed = path.join(dir, 'observed');
  return { dir, env, observed };
}

void describe('Codex quota over stdio', { skip: process.platform === 'win32', concurrency: 4 }, () => {
  void it('queries only the verified ChatGPT account and orders the Codex windows by duration', async (t) => {
    const { dir, env, observed } = fixture(t, {});
    const result = await readCodexQuota(
      active,
      dir,
      { ...env, GPT_SWITCH_CODEX_STORE: 'FILE' },
      new AbortController().signal,
    );
    assert.deepEqual(result, [
      { minutes: 300, remainingPercent: 100, resetsAtMs: 2000000000000 },
      { minutes: 10080, remainingPercent: 0, resetsAtMs: null },
    ]);
    const trace = fs.readFileSync(observed, 'utf8');
    assert.doesNotMatch(trace, /secret|owner|workspace|me@example\.org|fixture|Fingerprint/);
    const [spawn, ...requests] = trace
      .trim()
      .split('\n')
      .map((line) => {
        const value: unknown = JSON.parse(line);
        assert.ok(isRecord(value));
        return value;
      });
    assert.ok(spawn && isRecord(spawn.env));
    assert.deepEqual(spawn.args, ['app-server', '--listen', 'stdio://', '-c', 'cli_auth_credentials_store="file"']);
    assert.equal(spawn.env.CODEX_HOME, dir);
    assert.deepEqual(
      requests.map((r) => r.method),
      ['initialize', 'initialized', 'account/read', 'account/rateLimits/read'],
    );
    assert.deepEqual(requests[2]?.params, { refreshToken: false });
    assert.deepEqual(requests[3]?.params, { excludeResetCreditDetails: true });
  });

  void it('accepts a matching email when user ID is absent, and one identified bucket', async (t) => {
    const { dir, env } = fixture(t, {
      account: { ...account, userId: null },
      limits: {
        accountId: 'workspace',
        rateLimitsByLimitId: null,
        rateLimits: { limitId: 'codex', primary: null, secondary: weekly },
      },
    });
    assert.deepEqual(await readCodexQuota(active, dir, env, new AbortController().signal), [
      { minutes: 10080, remainingPercent: 0, resetsAtMs: null },
    ]);
  });

  for (const [label, badAccount] of Object.entries({
    'conflicting user ID': { ...account, userId: 'wrong' },
    'different auth mode': { account: { type: 'apiKey' } },
    'different email': { account: { type: 'chatgpt', email: 'other@example.org' } },
  })) {
    void it(`stops before the usage request on a ${label}`, async (t) => {
      const { dir, env, observed } = fixture(t, { account: badAccount });
      await assert.rejects(readCodexQuota(active, dir, env, new AbortController().signal));
      assert.doesNotMatch(fs.readFileSync(observed, 'utf8'), /account\/rateLimits\/read/);
    });
  }

  for (const [label, badLimits] of Object.entries({
    'wrong workspace': { ...limits, accountId: 'other' },
    'missing workspace': { ...limits, accountId: null },
    'wrong bucket': { ...limits, rateLimitsByLimitId: { other: limits.rateLimits } },
    'invalid percentage': { ...limits, rateLimitsByLimitId: { codex: { primary: { ...hourly, usedPercent: -1 } } } },
    'missing duration': {
      ...limits,
      rateLimitsByLimitId: { codex: { primary: { ...hourly, windowDurationMins: null } } },
    },
    'invalid reset': { ...limits, rateLimitsByLimitId: { codex: { primary: { ...hourly, resetsAt: 'tomorrow' } } } },
  })) {
    void it(`does not display ${label}`, async (t) => {
      const { dir, env } = fixture(t, { limits: badLimits });
      await assert.rejects(readCodexQuota(active, dir, env, new AbortController().signal));
    });
  }

  for (const behavior of ['bad', 'error', 'exit', 'overflow']) {
    void it(`contains backend failures without leaking private data (${behavior})`, async (t) => {
      const { dir, env } = fixture(t, { behavior });
      await assert.rejects(readCodexQuota(active, dir, env, new AbortController().signal), {
        message: 'Codex quota unavailable.',
      });
    });
  }

  void it('stops an outstanding query on cancellation', async (t) => {
    const { dir, env, observed } = fixture(t, { behavior: 'hang' });
    const abort = new AbortController();
    const watcher = fs.watch(dir, () => {
      if (!fs.existsSync(observed) || !fs.readFileSync(observed, 'utf8').includes('account/rateLimits/read')) return;
      abort.abort();
    });
    try {
      await assert.rejects(readCodexQuota(active, dir, env, abort.signal));
    } finally {
      watcher.close();
    }
    assert.equal(abort.signal.aborted, true);
  });
});

void it('refuses to launch without a verifiable account or after cancellation', async (t) => {
  const { dir, env, observed } = fixture(t, {});
  await assert.rejects(readCodexQuota({ ...active, kind: 'apikey' }, dir, env, new AbortController().signal));
  await assert.rejects(readCodexQuota({ ...active, accountId: null }, dir, env, new AbortController().signal));
  await assert.rejects(readCodexQuota(credential, dir, env, new AbortController().signal));
  await assert.rejects(
    readCodexQuota(active, dir, { ...env, GPT_SWITCH_MACOS_KEYCHAIN: 'isolated' }, new AbortController().signal),
  );
  await assert.rejects(
    readCodexQuota(active, dir, { ...env, GPT_SWITCH_CODEX_STORE: 'bad' }, new AbortController().signal),
  );
  await assert.rejects(readCodexQuota(active, dir, env, AbortSignal.abort()));
  assert.equal(fs.existsSync(observed), false);
});
