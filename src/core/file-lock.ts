import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { FILE_LOCK_STALE_MS, FILE_LOCK_TIMEOUT_MS, MAX_LOCK_FILE_BYTES } from './constants.ts';
import {
  assertNoSymlinkAncestorsSync,
  ensurePrivateDirSync,
  lstatIfPresentSync,
  readBoundedFdSync,
} from './fs-utils.ts';

const FILE_MODE = 0o600;
const LOCK_RETRY_MS = 25;

interface LockSnapshot {
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
  readonly content: string;
}

export interface FileLockOptions {
  readonly timeoutMs?: number;
  readonly staleMs?: number;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function assertValidLockTargetSync(lockPath: string): void {
  const stat = lstatIfPresentSync(lockPath);
  if (stat === null) return;
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to access symlink at security boundary: ${lockPath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Refusing to use non-regular lock file: ${lockPath}`);
  }
}

function readLockSnapshotSync(lockPath: string): LockSnapshot | null {
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(lockPath, openFlags);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    if (code === 'ELOOP') {
      throw new Error(`Refusing to access symlink at security boundary: ${lockPath}`);
    }
    throw err;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error(`Refusing to use non-regular lock file: ${lockPath}`);
    }
    if (stat.size > MAX_LOCK_FILE_BYTES) {
      return null;
    }
    const content = readBoundedFdSync(fd, MAX_LOCK_FILE_BYTES, lockPath);
    return {
      dev: stat.dev,
      ino: stat.ino,
      mtimeMs: stat.mtimeMs,
      content,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function isSameLockSnapshot(a: LockSnapshot, b: LockSnapshot): boolean {
  const inodeMatches = a.ino === 0 || b.ino === 0 || (a.dev === b.dev && a.ino === b.ino);
  return inodeMatches && a.content === b.content;
}

function isStaleLockSnapshot(snapshot: LockSnapshot, staleMs: number): boolean {
  const ageMs = Date.now() - snapshot.mtimeMs;
  if (ageMs < staleMs) return false;
  const pid = Number(snapshot.content.trim().split(':')[0]);
  return !(Number.isInteger(pid) && pid > 0 && isProcessAlive(pid));
}

function tryCreateExclusiveLockSync(lockPath: string, openFlags: number, nonce: string): LockSnapshot | null {
  const payload = `${process.pid}:${Date.now()}:${nonce}\n`;
  let fd: number;
  try {
    fd = fs.openSync(lockPath, openFlags, FILE_MODE);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null;
    throw err;
  }
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    if (process.platform !== 'win32') {
      fs.fchmodSync(fd, FILE_MODE);
    }
    const stat = fs.fstatSync(fd);
    return {
      dev: stat.dev,
      ino: stat.ino,
      mtimeMs: stat.mtimeMs,
      content: payload,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function releaseOwnedLock(lockPath: string, owned: LockSnapshot): void {
  try {
    const current = readLockSnapshotSync(lockPath);
    if (current === null || !isSameLockSnapshot(owned, current)) {
      return;
    }
    fs.unlinkSync(lockPath);
  } catch {
    // Ignore if lock was already removed or replaced.
  }
}

function tryReclaimAndAcquireStaleLock(
  lockPath: string,
  staleMs: number,
  openFlags: number,
  nonce: string,
): LockSnapshot | null {
  const snapshot = readLockSnapshotSync(lockPath);
  if (snapshot === null || !isStaleLockSnapshot(snapshot, staleMs)) {
    return null;
  }

  const reclaimPath = `${lockPath}.reclaim`;
  assertValidLockTargetSync(reclaimPath);
  const ownedReclaim = tryCreateExclusiveLockSync(reclaimPath, openFlags, randomBytes(16).toString('hex'));
  if (ownedReclaim === null) {
    const reclaimSnap = readLockSnapshotSync(reclaimPath);
    if (reclaimSnap !== null && isStaleLockSnapshot(reclaimSnap, staleMs)) {
      releaseOwnedLock(reclaimPath, reclaimSnap);
    }
    return null;
  }

  try {
    const verify = readLockSnapshotSync(lockPath);
    if (verify === null) {
      return tryCreateExclusiveLockSync(lockPath, openFlags, nonce);
    }
    if (!isStaleLockSnapshot(verify, staleMs)) {
      return null;
    }
    fs.unlinkSync(lockPath);
    return tryCreateExclusiveLockSync(lockPath, openFlags, nonce);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return tryCreateExclusiveLockSync(lockPath, openFlags, nonce);
    }
    throw err;
  } finally {
    releaseOwnedLock(reclaimPath, ownedReclaim);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function withFileLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? FILE_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? FILE_LOCK_STALE_MS;
  const parentDir = path.dirname(lockPath);
  ensurePrivateDirSync(parentDir);

  const deadline = Date.now() + timeoutMs;
  const openFlags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const nonce = randomBytes(16).toString('hex');

  let ownedLock: LockSnapshot | null = null;
  while (ownedLock === null) {
    assertNoSymlinkAncestorsSync(parentDir);
    assertValidLockTargetSync(lockPath);
    ownedLock = tryCreateExclusiveLockSync(lockPath, openFlags, nonce);
    if (ownedLock !== null) break;
    ownedLock = tryReclaimAndAcquireStaleLock(lockPath, staleMs, openFlags, nonce);
    if (ownedLock !== null) break;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for lock file (${lockPath}). Another gpt-switch process may be running.`);
    }
    await sleep(LOCK_RETRY_MS);
  }

  try {
    return await task();
  } finally {
    releaseOwnedLock(lockPath, ownedLock);
  }
}
