import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { runStepProcess } from '../scripts/verify.mts';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const verifyModuleUrl = pathToFileURL(path.join(repoRoot, 'scripts/verify.mts')).href;

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

void describe('verify step process timeout handling', () => {
  void it(
    'terminates process-group grandchildren on timeout on POSIX',
    { skip: process.platform === 'win32' },
    async () => {
      const childCode = [
        'const { spawn } = require("node:child_process");',
        'const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });',
        'console.log("GC_PID=" + gc.pid);',
        'setInterval(() => {}, 1000);',
      ].join('\n');

      const outcome = await runStepProcess({
        name: 'pgroup-timeout',
        command: process.execPath,
        args: ['-e', childCode],
        timeoutMs: 180,
        graceMs: 250,
      });

      assert.equal(outcome.code, 1);
      assert.match(outcome.stderr, /timed out after 180ms/);
      const match = /GC_PID=(\d+)/.exec(outcome.stdout);
      assert.ok(match !== null, `expected GC_PID in stdout: ${outcome.stdout}`);
      const gcPid = Number(match[1]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(isPidAlive(gcPid), false, `grandchild pid ${gcPid} should be terminated with its process group`);
    },
  );

  void it(
    'detaches stdio handles after grace timeout so parent process exits without hanging',
    {
      skip: process.platform === 'win32',
    },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-verify-timeout-'));
      const pidFile = path.join(dir, 'stubborn.pid');
      t.after(() => {
        try {
          const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
          if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGUSR1');
        } catch {
          // Already exited.
        }
        fs.rmSync(dir, { recursive: true, force: true });
      });

      const stubbornCode = [
        'const fs = require("node:fs");',
        'process.on("SIGTERM", () => {});',
        'process.on("SIGUSR1", () => process.exit(0));',
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
        'setTimeout(() => process.exit(0), 3000);',
      ].join('\n');

      const driverCode = [
        `import { runStepProcess } from ${JSON.stringify(verifyModuleUrl)};`,
        `const out = await runStepProcess({ name: 'stubborn', command: process.execPath, args: ['-e', ${JSON.stringify(stubbornCode)}], timeoutMs: 120, graceMs: 150 });`,
        'process.stdout.write(JSON.stringify({ code: out.code, stderr: out.stderr }));',
      ].join('\n');

      const started = Date.now();
      const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', driverCode], {
        cwd: repoRoot,
        timeout: 5000,
      });
      const elapsedMs = Date.now() - started;

      const parsed = JSON.parse(stdout) as { code: number; stderr: string };
      assert.equal(parsed.code, 1);
      assert.match(parsed.stderr, /timed out after 120ms/);
      assert.ok(elapsedMs < 2000, `parent verify driver hung waiting on detached child (${elapsedMs}ms)`);
    },
  );
});
