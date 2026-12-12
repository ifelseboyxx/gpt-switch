import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import { APP_NAME, APP_VERSION } from '../src/core/constants.ts';

const INSTALLER = path.resolve(import.meta.dirname, '../scripts/install.sh');
const CLI = path.resolve(import.meta.dirname, '../dist/cli.mjs');

function sandbox(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-install-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'local bin');
  fs.mkdirSync(bin);
  const target = path.join(bin, APP_NAME);
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir };
  const run = (...args: string[]) => spawnSync('sh', [INSTALLER, '--bin-dir', bin, ...args], { env, encoding: 'utf8' });
  return { bin, target, run, env };
}

void describe('Shell installer', { skip: process.platform === 'win32' }, () => {
  void it('installs, updates and removes the bundled CLI in a path with spaces', (t) => {
    const { target, run, env } = sandbox(t);
    for (const action of ['install', 'upgrade']) {
      const result = run('--local', CLI);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        execFileSync(target, ['--version'], { env, encoding: 'utf8' }).trim(),
        `${APP_NAME} ${APP_VERSION}`,
        action,
      );
      assert.deepEqual(fs.readFileSync(target), fs.readFileSync(CLI));
      if (action === 'install') fs.appendFileSync(target, '\n');
    }
    assert.equal(run('--uninstall').status, 0);
    assert.equal(fs.existsSync(target), false);
    assert.equal(run('--uninstall').status, 0);
  });

  void it('leaves a foreign executable intact on install and uninstall', (t) => {
    const { target, run } = sandbox(t);
    const other = '#!/usr/bin/env node\nprocess.exit(42)\n';
    fs.writeFileSync(target, other, { mode: 0o755 });
    assert.equal(run('--local', CLI).status, 1);
    assert.equal(run('--uninstall').status, 1);
    assert.equal(fs.readFileSync(target, 'utf8'), other);
  });

  void it('does not install inside an existing directory named gpt-switch', (t) => {
    const { target, run } = sandbox(t);
    fs.mkdirSync(target);
    assert.equal(run('--local', CLI).status, 1);
    assert.deepEqual(fs.readdirSync(target), []);
  });

  void it('keeps the previous CLI if the extensionless replacement cannot start', (t) => {
    const { bin, target, run } = sandbox(t);
    const previous = '#!/usr/bin/env node\n// gpt-switch-vault\nprocess.stdout.write("gpt-switch old")\n';
    fs.writeFileSync(target, previous, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'package.json'), '{"type":"commonjs"}');
    assert.equal(run('--local', CLI).status, 1);
    assert.equal(fs.readFileSync(target, 'utf8'), previous);
    assert.deepEqual(fs.readdirSync(bin).sort(), [APP_NAME, 'package.json']);
  });
});
