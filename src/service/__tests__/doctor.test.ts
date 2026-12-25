import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createCodexActiveStore } from '../../codex/active-store.ts';
import { CHUNK_MANIFEST_V2_PREFIX, VAULT_KEYRING_SERVICE } from '../../core/constants.ts';
import { resolveCodexAuthPath } from '../../core/paths.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import type { DoctorCheck, DoctorReport } from '../../types.ts';
import { buildHelperBinaryCheck, runDoctor } from '../doctor.ts';
import { createAccountSwitcherService } from '../switcher.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-doctor-'));
}

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${header}.${body}.sig-stub`;
}

function makeChatGptPayload(email: string, accountId: string, refreshToken: string): string {
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      id_token: makeJwt({
        email,
        'https://api.openai.com/auth': { chatgpt_plan_type: 'pro', chatgpt_account_id: accountId },
      }),
      access_token: makeJwt({ exp: 1_780_003_600 }),
      refresh_token: refreshToken,
      account_id: accountId,
    },
  });
}

function findCheck(report: DoctorReport, id: string): DoctorCheck {
  const found = report.checks.find((c) => c.id === id);
  if (found === undefined) {
    assert.fail(`expected doctor check "${id}"`);
  }
  return found;
}

void describe('runDoctor', () => {
  void it('produces a healthy report with all checks ok and never leaks raw credentials', async () => {
    const root = makeTempDir();
    try {
      const codexHome = path.join(root, 'codex');
      const switchHome = path.join(root, 'switch');
      fs.mkdirSync(codexHome, { recursive: true });
      const keyring = createMemoryKeyring();
      const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
      const svc = createAccountSwitcherService({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
      });

      const secretRefresh = 'rt_super_secret_doctor_canary_9999';
      await activeStore.write(makeChatGptPayload('alice@example.com', 'ws-1', secretRefresh));
      await svc.saveCurrentAccount();

      const report = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        platform: 'darwin',
        nodeVersion: '22.20.0',
        detectProcesses: () => Promise.resolve([]),
      });

      assert.equal(report.ok, true);
      assert.equal(report.storeMode, 'file');
      for (const id of [
        'runtime-node',
        'keyring-health',
        'codex-store',
        'switch-home',
        'account-index',
        'active-session',
        'vault-integrity',
        'running-processes',
      ]) {
        assert.equal(findCheck(report, id).severity, 'ok');
      }
      assert.equal(JSON.stringify(report).includes(secretRefresh), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  void it('warns on unsaved active sessions and reports auto-sync detail on drifted tokens', async () => {
    const root = makeTempDir();
    try {
      const codexHome = path.join(root, 'codex');
      const switchHome = path.join(root, 'switch');
      fs.mkdirSync(codexHome, { recursive: true });
      const keyring = createMemoryKeyring();
      const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
      const svc = createAccountSwitcherService({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
      });

      await activeStore.write(makeChatGptPayload('unsaved@example.com', 'ws-u', 'rt_unsaved_11111111111111'));
      const unsavedReport = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        nodeVersion: '24.0.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(unsavedReport.ok, true);
      const unsavedCheck = findCheck(unsavedReport, 'active-session');
      assert.equal(unsavedCheck.severity, 'warn');
      assert.match(unsavedCheck.summary, /not yet saved/i);

      await svc.saveCurrentAccount();
      await activeStore.write(makeChatGptPayload('unsaved@example.com', 'ws-u', 'rt_rotated_22222222222222'));
      const driftedReport = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        nodeVersion: '24.0.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(driftedReport.ok, true);
      const driftedCheck = findCheck(driftedReport, 'active-session');
      assert.equal(driftedCheck.severity, 'ok');
      assert.match(driftedCheck.detail ?? '', /auto-sync/i);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  void it('fails vault-integrity on missing, identity-mismatched, fingerprint-mismatched, or corrupt vault entries', async () => {
    const root = makeTempDir();
    try {
      const codexHome = path.join(root, 'codex');
      const switchHome = path.join(root, 'switch');
      fs.mkdirSync(codexHome, { recursive: true });
      const keyring = createMemoryKeyring();
      const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
      const svc = createAccountSwitcherService({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
      });

      const aliceRaw = makeChatGptPayload('alice@example.com', 'ws-a', 'rt_vault_a_11111111111111');
      await activeStore.write(aliceRaw);
      const saved = await svc.saveCurrentAccount();

      // Positive control: intact vault passes.
      const clean = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        nodeVersion: '22.20.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(findCheck(clean, 'vault-integrity').severity, 'ok');

      // 1. Fingerprint mismatch (same workspace, altered refresh token in vault).
      await keyring.set(
        VAULT_KEYRING_SERVICE,
        saved.account.id,
        makeChatGptPayload('alice@example.com', 'ws-a', 'rt_tampered_22222222222222'),
      );
      const fpFail = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        nodeVersion: '22.20.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(fpFail.ok, false);
      assert.equal(findCheck(fpFail, 'vault-integrity').severity, 'fail');
      assert.match(findCheck(fpFail, 'vault-integrity').detail ?? '', /fingerprint mismatch/);

      // 2. Identity mismatch (wrong workspace stored in vault slot).
      await keyring.set(
        VAULT_KEYRING_SERVICE,
        saved.account.id,
        makeChatGptPayload('alice@example.com', 'ws-other', 'rt_vault_a_11111111111111'),
      );
      const idFail = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        nodeVersion: '22.20.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(idFail.ok, false);
      assert.match(findCheck(idFail, 'vault-integrity').detail ?? '', /identity mismatch/);

      // 3. Corrupt chunk manifest.
      await keyring.set(VAULT_KEYRING_SERVICE, saved.account.id, `${CHUNK_MANIFEST_V2_PREFIX}CORRUPT`);
      const corruptFail = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        nodeVersion: '22.20.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(corruptFail.ok, false);
      assert.match(findCheck(corruptFail, 'vault-integrity').detail ?? '', /unreadable/);

      // 4. Missing vault slot.
      await keyring.delete(VAULT_KEYRING_SERVICE, saved.account.id);
      const missingFail = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        nodeVersion: '22.20.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(missingFail.ok, false);
      assert.match(findCheck(missingFail, 'vault-integrity').detail ?? '', /missing/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  void it('reports ephemeral store failure, split-brain warning, running processes warning, and symlink switch-home failure', async () => {
    const root = makeTempDir();
    try {
      const codexHome = path.join(root, 'codex');
      const realSwitchHome = path.join(root, 'real-switch');
      const symlinkSwitchHome = path.join(root, 'link-switch');
      fs.mkdirSync(codexHome, { recursive: true });
      fs.mkdirSync(realSwitchHome, { recursive: true });
      fs.symlinkSync(realSwitchHome, symlinkSwitchHome);

      const keyring = createMemoryKeyring();

      // Positive control: auto mode with only keyring entry has codex-store ok.
      const autoStore = createCodexActiveStore({ codexHome, mode: 'auto', keyring, platform: 'darwin' });
      const payload = makeChatGptPayload('bob@example.com', 'ws-bob', 'rt_bob_111111111111111111');
      await autoStore.write(payload);
      const cleanAuto = await runDoctor({
        keyring,
        activeStore: autoStore,
        codexHome,
        switchHome: realSwitchHome,
        platform: 'darwin',
        nodeVersion: '22.20.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(findCheck(cleanAuto, 'codex-store').severity, 'ok');
      assert.equal(findCheck(cleanAuto, 'switch-home').severity, 'ok');
      assert.equal(findCheck(cleanAuto, 'running-processes').severity, 'ok');

      // Split-brain warning when both auth.json and keyring entry exist in auto mode.
      fs.writeFileSync(resolveCodexAuthPath(codexHome), payload, 'utf8');
      const splitReport = await runDoctor({
        keyring,
        activeStore: autoStore,
        codexHome,
        switchHome: realSwitchHome,
        platform: 'darwin',
        nodeVersion: '22.20.0',
        detectProcesses: () => Promise.resolve([{ pid: 9999, kind: 'codex-cli', command: '/usr/local/bin/codex' }]),
      });
      assert.equal(splitReport.ok, true);
      assert.equal(findCheck(splitReport, 'codex-store').severity, 'warn');
      assert.match(findCheck(splitReport, 'codex-store').detail ?? '', /auth\.json/);
      assert.equal(findCheck(splitReport, 'running-processes').severity, 'warn');
      assert.match(findCheck(splitReport, 'running-processes').detail ?? '', /codex-cli \(pid 9999\)/);

      // Ephemeral store failure.
      const ephStore = createCodexActiveStore({ codexHome, mode: 'ephemeral', keyring, platform: 'darwin' });
      const ephReport = await runDoctor({
        keyring,
        activeStore: ephStore,
        codexHome,
        switchHome: realSwitchHome,
        platform: 'darwin',
        nodeVersion: '22.20.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(ephReport.ok, false);
      assert.equal(ephReport.storeMode, 'ephemeral');
      assert.equal(findCheck(ephReport, 'codex-store').severity, 'fail');

      // Symlinked switch-home failure + unsupported Node version failure.
      const symReport = await runDoctor({
        keyring,
        activeStore: autoStore,
        codexHome,
        switchHome: symlinkSwitchHome,
        platform: 'darwin',
        nodeVersion: '20.10.0',
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(symReport.ok, false);
      assert.equal(findCheck(symReport, 'switch-home').severity, 'fail');
      assert.equal(findCheck(symReport, 'runtime-node').severity, 'fail');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  void it('lists resolved helper paths and warns about relative PATH entries', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-doctor-path-'));
    try {
      const codexName = process.platform === 'win32' ? 'codex.exe' : 'codex';
      fs.writeFileSync(path.join(dir, codexName), '#!/bin/sh\n', { mode: 0o755 });
      const clean = buildHelperBinaryCheck({ PATH: dir }, process.platform);
      assert.equal(clean.severity, 'ok');
      assert.equal(clean.detail?.includes(`codex=${path.join(dir, codexName)}`), true);

      const sep = process.platform === 'win32' ? ';' : ':';
      const tainted = buildHelperBinaryCheck({ PATH: ['.', dir].join(sep) }, process.platform);
      assert.equal(tainted.severity, 'warn');
      assert.equal(tainted.detail?.includes('Ignored PATH entries: "."'), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('localizes all doctor checks in zh across healthy, warn, and fail states without leaking secrets', async () => {
    const root = makeTempDir();
    try {
      const codexHome = path.join(root, 'codex');
      const switchHome = path.join(root, 'switch');
      const symlinkSwitchHome = path.join(root, 'link-switch');
      fs.mkdirSync(codexHome, { recursive: true });
      fs.mkdirSync(switchHome, { recursive: true });
      fs.symlinkSync(switchHome, symlinkSwitchHome);

      const keyring = createMemoryKeyring();
      const activeStore = createCodexActiveStore({ codexHome, mode: 'file', keyring, platform: 'darwin' });
      const svc = createAccountSwitcherService({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
      });

      const secretRefresh = 'rt_zh_doctor_secret_canary_7777';
      await activeStore.write(makeChatGptPayload('alice@example.com', 'ws-1', secretRefresh));
      const saved = await svc.saveCurrentAccount({ alias: 'work' });

      const healthyZh = await runDoctor({
        keyring,
        activeStore,
        codexHome,
        switchHome,
        platform: 'darwin',
        nodeVersion: '22.20.0',
        locale: 'zh',
        env: { PATH: '/usr/bin' },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(healthyZh.ok, true);
      assert.equal(JSON.stringify(healthyZh).includes(secretRefresh), false);
      for (const id of [
        'runtime-node',
        'keyring-health',
        'codex-store',
        'switch-home',
        'helper-binaries',
        'account-index',
        'active-session',
        'vault-integrity',
        'running-processes',
      ]) {
        const check = findCheck(healthyZh, id);
        assert.equal(check.severity, 'ok', `${id} should be ok`);
        assert.match(check.summary, /[\u4e00-\u9fff]/, `${id} summary should be localized in zh: ${check.summary}`);
      }

      const autoStore = createCodexActiveStore({ codexHome, mode: 'auto', keyring, platform: 'darwin' });
      const rotated = makeChatGptPayload('alice@example.com', 'ws-1', 'rt_zh_rotated_8888');
      await autoStore.write(rotated);
      fs.writeFileSync(resolveCodexAuthPath(codexHome), rotated, 'utf8');
      const warnZh = await runDoctor({
        keyring,
        activeStore: autoStore,
        codexHome,
        switchHome,
        platform: 'darwin',
        nodeVersion: '24.0.0',
        locale: 'zh',
        env: { PATH: '.:/usr/bin' },
        detectProcesses: () =>
          Promise.resolve([
            { pid: 14740, kind: 'codex-daemon', command: '/Users/dev/.codex/packages/app-server-daemon/bin/codex' },
          ]),
      });
      assert.equal(warnZh.ok, true);
      assert.equal(findCheck(warnZh, 'codex-store').severity, 'warn');
      assert.match(findCheck(warnZh, 'codex-store').summary, /auth\.json/);
      assert.match(findCheck(warnZh, 'codex-store').summary, /[\u4e00-\u9fff]/);
      assert.equal(findCheck(warnZh, 'helper-binaries').severity, 'warn');
      assert.match(findCheck(warnZh, 'helper-binaries').summary, /PATH/);
      assert.match(findCheck(warnZh, 'helper-binaries').detail ?? '', /[\u4e00-\u9fff]/);
      assert.match(findCheck(warnZh, 'active-session').detail ?? '', /自动同步/);
      assert.equal(findCheck(warnZh, 'running-processes').severity, 'warn');
      assert.match(findCheck(warnZh, 'running-processes').detail ?? '', /codex app-server daemon restart/);
      assert.match(findCheck(warnZh, 'running-processes').detail ?? '', /[\u4e00-\u9fff]/);

      await keyring.delete(VAULT_KEYRING_SERVICE, saved.account.id);
      const ephStore = createCodexActiveStore({ codexHome, mode: 'ephemeral', keyring, platform: 'darwin' });
      const failZh = await runDoctor({
        keyring,
        activeStore: ephStore,
        codexHome,
        switchHome,
        platform: 'darwin',
        nodeVersion: '20.10.0',
        locale: 'zh',
        env: { PATH: '/usr/bin' },
        detectProcesses: () => Promise.reject(new Error('ps failed')),
      });
      assert.equal(failZh.ok, false);
      assert.equal(findCheck(failZh, 'runtime-node').severity, 'fail');
      assert.match(findCheck(failZh, 'runtime-node').summary, /不满足/);
      assert.equal(findCheck(failZh, 'codex-store').severity, 'fail');
      assert.match(findCheck(failZh, 'codex-store').summary, /不可用/);
      assert.match(findCheck(failZh, 'codex-store').detail ?? '', /仅存于进程内存/);

      const winAutoStore = createCodexActiveStore({ codexHome, mode: 'auto', keyring, platform: 'win32' });
      const winAutoZh = await runDoctor({
        keyring,
        activeStore: winAutoStore,
        codexHome,
        switchHome,
        platform: 'win32',
        nodeVersion: '24.0.0',
        locale: 'zh',
        env: { PATH: '/usr/bin' },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(findCheck(winAutoZh, 'codex-store').severity, 'ok');
      assert.match(findCheck(winAutoZh, 'codex-store').detail ?? '', /Windows auto 模式使用 auth\.json/);
      assert.equal(findCheck(failZh, 'vault-integrity').severity, 'fail');
      assert.match(findCheck(failZh, 'vault-integrity').detail ?? '', /缺失/);
      assert.match(findCheck(failZh, 'vault-integrity').detail ?? '', /gpt-switch save/);
      assert.equal(findCheck(failZh, 'running-processes').severity, 'warn');
      assert.match(findCheck(failZh, 'running-processes').summary, /无法探测/);

      const symZh = await runDoctor({
        keyring,
        activeStore: ephStore,
        codexHome,
        switchHome: symlinkSwitchHome,
        platform: 'darwin',
        nodeVersion: '24.0.0',
        locale: 'zh',
        env: { PATH: '/usr/bin' },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(symZh.ok, false);
      assert.equal(findCheck(symZh, 'switch-home').severity, 'fail');
      assert.match(findCheck(symZh, 'switch-home').summary, /符号链接/);
      assert.equal(findCheck(symZh, 'account-index').severity, 'fail');
      assert.match(findCheck(symZh, 'account-index').summary, /账号索引/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
