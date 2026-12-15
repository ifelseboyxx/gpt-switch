import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { defaultCommandRunner } from '../command-runner.ts';
import { partitionPathEntries, resolveTrustedCommand } from '../executable.ts';

const FAKE_HELPER = 'gpt-switch-fake-helper';

function plantFakeHelper(dir: string, marker: string): void {
  fs.writeFileSync(path.join(dir, FAKE_HELPER), `#!/bin/sh\n: > "${marker}"\n`, { mode: 0o755 });
}

void describe('trusted executable resolution', () => {
  void it('separates absolute PATH entries from relative and empty ones', () => {
    assert.deepEqual(partitionPathEntries({ PATH: '/usr/bin:.::bin:/opt/agy' }, 'linux'), {
      trusted: ['/usr/bin', '/opt/agy'],
      rejected: ['.', '', 'bin'],
    });
    assert.deepEqual(partitionPathEntries({ Path: 'C:\\Windows\\System32;.;tools;D:relative;' }, 'win32'), {
      trusted: ['C:\\Windows\\System32'],
      rejected: ['.', 'tools', 'D:relative'],
    });
  });

  void it('finds helpers only in absolute PATH entries', { skip: process.platform === 'win32' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-exec-'));
    try {
      plantFakeHelper(dir, path.join(dir, 'ran'));
      const relativeDir = path.relative(process.cwd(), dir);
      assert.equal(resolveTrustedCommand(FAKE_HELPER, { PATH: relativeDir }, process.platform), null);
      assert.equal(resolveTrustedCommand(FAKE_HELPER, { PATH: dir }, process.platform), path.join(dir, FAKE_HELPER));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('prefers system directories over a shadowing PATH entry', { skip: process.platform === 'win32' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-exec-shadow-'));
    try {
      fs.writeFileSync(path.join(dir, 'ps'), '#!/bin/sh\n', { mode: 0o755 });
      const resolved = resolveTrustedCommand('ps', { PATH: dir }, process.platform);
      assert.notEqual(resolved, path.join(dir, 'ps'));
      assert.equal(resolved !== null && path.isAbsolute(resolved), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it(
    'does not execute a helper planted behind a relative PATH entry',
    { skip: process.platform === 'win32' },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-exec-run-'));
      const marker = path.join(dir, 'ran');
      try {
        plantFakeHelper(dir, marker);
        await assert.rejects(
          () => defaultCommandRunner(FAKE_HELPER, [], { env: { PATH: `.:${path.relative(process.cwd(), dir)}` } }),
          (err: NodeJS.ErrnoException) => err.code === 'ENOENT',
        );
        assert.equal(fs.existsSync(marker), false);

        const res = await defaultCommandRunner(FAKE_HELPER, [], { env: { PATH: dir } });
        assert.equal(res.code, 0);
        assert.equal(fs.existsSync(marker), true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
