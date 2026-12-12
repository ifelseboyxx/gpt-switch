import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { withFileLock } from '../file-lock.ts';
import {
  atomicWriteCodexAuthFileSync,
  atomicWritePrivateFileSync,
  ensurePrivateDirSync,
  readBoundedFileFollowingSymlinksSync,
  readRegularFileSync,
} from '../fs-utils.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-fs-'));
}

void describe('fs-utils and file-lock', () => {
  void it('writes and reads private regular files atomically with owner-only permissions', () => {
    const dir = makeTempDir();
    try {
      const target = path.join(dir, 'sub', 'accounts.json');
      atomicWritePrivateFileSync(target, '{"version":1}\n');
      assert.equal(readRegularFileSync(target, 1024), '{"version":1}\n');
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(target).mode & 0o777, 0o600);
        assert.equal(fs.statSync(path.dirname(target)).mode & 0o777, 0o700);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('refuses symlinked files and symlinked ancestors on private file read/write', () => {
    const dir = makeTempDir();
    try {
      const realDir = path.join(dir, 'real');
      fs.mkdirSync(realDir);
      const realFile = path.join(realDir, 'accounts.json');
      atomicWritePrivateFileSync(realFile, '{"ok":true}');
      assert.equal(readRegularFileSync(realFile, 1024), '{"ok":true}');

      const linkFile = path.join(dir, 'link.json');
      fs.symlinkSync(realFile, linkFile);
      assert.throws(() => readRegularFileSync(linkFile, 1024), /symlink/i);
      assert.throws(() => atomicWritePrivateFileSync(linkFile, '{"hack":true}'), /symlink/i);

      const linkDir = path.join(dir, 'link-dir');
      fs.symlinkSync(realDir, linkDir);
      assert.throws(() => ensurePrivateDirSync(path.join(linkDir, 'nested')), /symlink/i);
      assert.throws(() => atomicWritePrivateFileSync(path.join(linkDir, 'nested', 'x.json'), '{}'), /symlink/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('atomicWriteCodexAuthFileSync follows symlink targets while preserving the symlink', () => {
    const dir = makeTempDir();
    try {
      const targetDir = path.join(dir, 'vault-target');
      fs.mkdirSync(targetDir);
      const realAuth = path.join(targetDir, 'real-auth.json');
      fs.writeFileSync(realAuth, '{"old":true}', { mode: 0o600 });

      const codexDir = path.join(dir, 'codex');
      fs.mkdirSync(codexDir);
      const linkAuth = path.join(codexDir, 'auth.json');
      fs.symlinkSync(realAuth, linkAuth);

      atomicWriteCodexAuthFileSync(linkAuth, '{"new":true}');

      assert.equal(fs.lstatSync(linkAuth).isSymbolicLink(), true);
      assert.equal(readBoundedFileFollowingSymlinksSync(linkAuth, 1024), '{"new":true}');
      assert.equal(fs.readFileSync(realAuth, 'utf8'), '{"new":true}');
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(realAuth).mode & 0o777, 0o600);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('atomicWriteCodexAuthFileSync rejects hard-linked and read-only credential files after control check', () => {
    if (process.platform === 'win32') return;
    const dir = makeTempDir();
    try {
      const authPath = path.join(dir, 'auth.json');
      atomicWriteCodexAuthFileSync(authPath, '{"step":1}');
      assert.equal(readBoundedFileFollowingSymlinksSync(authPath, 1024), '{"step":1}');

      const hardLinkPath = path.join(dir, 'auth-hardlink.json');
      fs.linkSync(authPath, hardLinkPath);
      assert.throws(() => atomicWriteCodexAuthFileSync(authPath, '{"step":2}'), /hard-linked/i);
      assert.equal(fs.readFileSync(authPath, 'utf8'), '{"step":1}');
      fs.unlinkSync(hardLinkPath);

      fs.chmodSync(authPath, 0o400);
      assert.throws(() => atomicWriteCodexAuthFileSync(authPath, '{"step":3}'));
      assert.equal(fs.readFileSync(authPath, 'utf8'), '{"step":1}');
      fs.chmodSync(authPath, 0o600);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('serializes concurrent tasks with withFileLock and enforces lock timeout', async () => {
    const dir = makeTempDir();
    try {
      const lockPath = path.join(dir, '.lock');
      const events: string[] = [];

      const first = withFileLock(lockPath, async () => {
        events.push('first:start');
        await new Promise((resolve) => setTimeout(resolve, 60));
        events.push('first:end');
        return 1;
      });

      await new Promise((resolve) => setTimeout(resolve, 15));
      const second = withFileLock(lockPath, () => {
        events.push('second:run');
        return Promise.resolve(2);
      });

      const results = await Promise.all([first, second]);
      assert.deepEqual(results, [1, 2]);
      assert.deepEqual(events, ['first:start', 'first:end', 'second:run']);
      assert.equal(fs.existsSync(lockPath), false);

      // Active lock held by current live PID blocks another contender past timeoutMs.
      fs.writeFileSync(lockPath, `${process.pid}:${Date.now()}:live-holder\n`, 'utf8');
      await assert.rejects(
        () => withFileLock(lockPath, () => Promise.resolve('never'), { timeoutMs: 80, staleMs: 5000 }),
        /Timed out waiting for lock file/,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('reclaims stale locks from dead PIDs and respects live reclaim guard', async () => {
    const dir = makeTempDir();
    try {
      const lockPath = path.join(dir, '.lock');
      const reclaimPath = `${lockPath}.reclaim`;
      const past = new Date(Date.now() - 120_000);

      fs.writeFileSync(lockPath, '99999999:0:dead\n', 'utf8');
      fs.utimesSync(lockPath, past, past);
      const acquired = await withFileLock(lockPath, () => Promise.resolve('ok'), { staleMs: 1000 });
      assert.equal(acquired, 'ok');
      assert.equal(fs.existsSync(lockPath), false);

      fs.writeFileSync(lockPath, '99999999:0:dead\n', 'utf8');
      fs.utimesSync(lockPath, past, past);
      fs.writeFileSync(reclaimPath, `${process.pid}:${Date.now()}:active-reclaim\n`, 'utf8');
      await assert.rejects(
        () => withFileLock(lockPath, () => Promise.resolve('blocked'), { timeoutMs: 90, staleMs: 1000 }),
        /Timed out waiting for lock file/,
      );
      assert.equal(fs.existsSync(lockPath), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('refuses POSIX FIFO at readRegularFileSync and withFileLock without blocking', async () => {
    if (process.platform === 'win32') return;
    const dir = makeTempDir();
    try {
      const fifoPath = path.join(dir, 'trap.fifo');
      execFileSync('mkfifo', [fifoPath]);
      assert.throws(() => readRegularFileSync(fifoPath, 1024), /regular file/i);

      const startedAt = Date.now();
      await assert.rejects(
        () => withFileLock(fifoPath, () => Promise.resolve('never'), { timeoutMs: 5000, staleMs: 1000 }),
        /regular lock file/i,
      );
      assert.equal(Date.now() - startedAt < 1000, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
