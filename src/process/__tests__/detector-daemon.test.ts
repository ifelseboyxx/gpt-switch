import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { classifyProcessCommand, detectRunningCodexProcesses, inspectProcessCommand } from '../detector.ts';

void describe('Codex 0.180.0 managed daemon detection', () => {
  void it('recognizes app-server.pid alone and alongside daemon.pid while filtering unrelated daemons', async (t) => {
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-daemon-pids-'));
    t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));
    const dir = path.join(codexHome, 'app-server-daemon');
    fs.mkdirSync(dir);
    const daemonPidPath = path.join(dir, 'daemon.pid');
    const appServerPidPath = path.join(dir, 'app-server.pid');
    const exe = '/Users/dev/.codex/packages/app-server-daemon/releases/0.180.0-aarch64-apple-darwin/bin/codex';
    const stdout = [
      `101 ${exe} app-server --listen unix:// --managed-daemon`,
      `202 ${exe} app-server --listen unix:// --managed-daemon`,
      `303 ${exe} app-server --listen unix:// --managed-daemon`,
      `404 ${exe} app-server --listen stdio://`,
    ].join('\n');

    const probe = () =>
      detectRunningCodexProcesses({
        codexHome,
        platform: 'darwin',
        selfPid: 999,
        runCommand: () => Promise.resolve({ code: 0, stdout, stderr: '' }),
      });

    fs.writeFileSync(appServerPidPath, JSON.stringify({ pid: 202 }));
    assert.deepEqual(await probe(), [
      { pid: 202, kind: 'codex-daemon', command: exe },
      { pid: 404, kind: 'codex-cli', command: exe },
    ]);

    fs.writeFileSync(daemonPidPath, JSON.stringify({ pid: 101 }));
    assert.deepEqual(await probe(), [
      { pid: 101, kind: 'codex-daemon', command: exe },
      { pid: 202, kind: 'codex-daemon', command: exe },
      { pid: 404, kind: 'codex-cli', command: exe },
    ]);

    fs.unlinkSync(daemonPidPath);
    fs.unlinkSync(appServerPidPath);
    assert.deepEqual(await probe(), [{ pid: 404, kind: 'codex-cli', command: exe }]);
  });

  void it('rejects malformed or invalid app-server.pid files even when daemon.pid is valid', async (t) => {
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-daemon-badpid-'));
    t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));
    const dir = path.join(codexHome, 'app-server-daemon');
    fs.mkdirSync(dir);
    const daemonPidPath = path.join(dir, 'daemon.pid');
    const appServerPidPath = path.join(dir, 'app-server.pid');
    const stdout = '202 /opt/homebrew/bin/codex app-server --listen unix:// --managed-daemon\n';

    const probe = () =>
      detectRunningCodexProcesses({
        codexHome,
        platform: 'darwin',
        selfPid: 999,
        runCommand: () => Promise.resolve({ code: 0, stdout, stderr: '' }),
      });

    fs.writeFileSync(daemonPidPath, JSON.stringify({ pid: 202 }));

    fs.writeFileSync(appServerPidPath, '{not-json');
    await assert.rejects(probe(), /Invalid Codex app-server\.pid JSON\./);

    for (const bad of ['{"pid":"202"}', '{"pid":0}', '{"pid":-5}', '{"pid":1.5}', '{}']) {
      fs.writeFileSync(appServerPidPath, bad);
      await assert.rejects(probe(), /Invalid PID in Codex app-server\.pid\./);
    }
  });

  void it('ignores Codex 0.180.0 daemon release .staging probe binaries while keeping real binaries', () => {
    assert.equal(
      inspectProcessCommand(
        '/Users/dev/.codex/packages/app-server-daemon/releases/.staging-abc123/bin/codex --version',
      ),
      null,
    );
    assert.equal(
      inspectProcessCommand(
        '/Users/Jane Doe/.codex/packages/app-server-daemon/releases/.staging/bin/codex app-server --managed-daemon',
      ),
      null,
    );
    assert.equal(
      inspectProcessCommand(
        '"C:\\Users\\dev\\.codex\\packages\\app-server-daemon\\releases\\.staging-xyz\\bin\\codex.exe" --version',
      ),
      null,
    );

    assert.equal(
      classifyProcessCommand(
        '/Users/dev/.codex/packages/app-server-daemon/releases/0.180.0-aarch64-apple-darwin/bin/codex app-server --listen unix:// --managed-daemon',
      ),
      'codex-daemon',
    );
    assert.equal(
      classifyProcessCommand(
        '/opt/homebrew/bin/codex --cwd=/Users/dev/.codex/packages/app-server-daemon/releases/.staging-1/bin/codex',
      ),
      'codex-cli',
    );
  });
});
