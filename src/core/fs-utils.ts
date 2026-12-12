import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const READ_CHUNK_BYTES = 16 * 1024;
const MAX_SYMLINK_HOPS = 40;
const DARWIN_SYSTEM_ROOT_SYMLINKS: Readonly<Record<string, string>> = {
  '/var': 'private/var',
  '/tmp': 'private/tmp',
  '/etc': 'private/etc',
};

export function isMainEntry(importMetaUrl: string): boolean {
  const entryArg = process.argv[1];
  if (entryArg === undefined || entryArg.length === 0) return false;
  try {
    const selfPath = fs.realpathSync(fileURLToPath(importMetaUrl));
    const argvPath = fs.realpathSync(path.resolve(entryArg));
    return selfPath === argvPath;
  } catch {
    return path.resolve(fileURLToPath(importMetaUrl)) === path.resolve(entryArg);
  }
}

export function lstatIfPresentSync(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

export function assertNotSymlinkSync(targetPath: string): void {
  const stat = lstatIfPresentSync(targetPath);
  if (stat?.isSymbolicLink()) {
    throw new Error(`Refusing to access symlink at security boundary: ${targetPath}`);
  }
}

function isVerifiedDarwinRootSymlink(segment: string): boolean {
  if (process.platform !== 'darwin') return false;
  const expectedTarget = DARWIN_SYSTEM_ROOT_SYMLINKS[segment];
  if (expectedTarget === undefined) return false;
  try {
    return fs.readlinkSync(segment) === expectedTarget;
  } catch {
    return false;
  }
}

function splitPathSegments(resolvedPath: string): string[] {
  const { root } = path.parse(resolvedPath);
  const rel = resolvedPath.slice(root.length);
  if (rel.length === 0) return [];
  const parts = rel.split(path.sep).filter((part) => part.length > 0);
  const segments: string[] = [];
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    segments.push(current);
  }
  return segments;
}

export function assertNoSymlinkAncestorsSync(dirPath: string): void {
  const resolved = path.resolve(dirPath);
  for (const segment of splitPathSegments(resolved)) {
    const stat = lstatIfPresentSync(segment);
    if (stat === null) break;
    if (stat.isSymbolicLink()) {
      if (isVerifiedDarwinRootSymlink(segment)) continue;
      throw new Error(`Refusing to traverse symlink at security boundary: ${segment}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`Expected directory but found non-directory: ${segment}`);
    }
  }
}

export function ensurePrivateDirSync(dirPath: string): void {
  const resolved = path.resolve(dirPath);
  for (const segment of splitPathSegments(resolved)) {
    const existing = lstatIfPresentSync(segment);
    if (existing !== null) {
      if (existing.isSymbolicLink()) {
        if (isVerifiedDarwinRootSymlink(segment)) continue;
        throw new Error(`Refusing to use symlinked directory: ${segment}`);
      }
      if (!existing.isDirectory()) {
        throw new Error(`Expected directory but found non-directory: ${segment}`);
      }
      continue;
    }

    try {
      fs.mkdirSync(segment, { mode: DIR_MODE });
      if (process.platform !== 'win32') {
        const dirFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_DIRECTORY ?? 0);
        const fd = fs.openSync(segment, dirFlags);
        try {
          if (!fs.fstatSync(fd).isDirectory()) {
            throw new Error(`Expected directory but found non-directory: ${segment}`);
          }
          fs.fchmodSync(fd, DIR_MODE);
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ELOOP') {
        throw new Error(`Refusing to use symlinked directory: ${segment}`);
      }
      if (code !== 'EEXIST') throw err;
      const raced = lstatIfPresentSync(segment);
      if (raced === null || raced.isSymbolicLink() || !raced.isDirectory()) {
        throw new Error(`Refusing to use symlinked or non-directory path: ${segment}`);
      }
    }
  }
}

export function readBoundedFdSync(fd: number, maxBytes: number, filePath: string): string {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const chunkSize = Math.max(1, Math.min(READ_CHUNK_BYTES, maxBytes + 1));

  while (true) {
    const remainingBudget = maxBytes - totalBytes + 1;
    const toRead = Math.min(chunkSize, remainingBudget);
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = fs.readSync(fd, buf, 0, toRead, null);
    if (bytesRead === 0) break;
    totalBytes += bytesRead;
    if (totalBytes > maxBytes) {
      throw new Error(`File exceeds size budget (> ${maxBytes} bytes): ${filePath}`);
    }
    chunks.push(bytesRead === toRead ? buf : buf.subarray(0, bytesRead));
  }

  return Buffer.concat(chunks, totalBytes).toString('utf8');
}

export function readRegularFileSync(filePath: string, maxBytes: number): string | null {
  assertNoSymlinkAncestorsSync(path.dirname(filePath));
  const stat = lstatIfPresentSync(filePath);
  if (stat === null) return null;
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to read symlink: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Expected regular file: ${filePath}`);
  }
  if (stat.size > maxBytes) {
    throw new Error(`File exceeds size budget (${stat.size} > ${maxBytes} bytes): ${filePath}`);
  }
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(filePath, openFlags);
  try {
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile() || fstat.size > maxBytes) {
      throw new Error(`File metadata changed during read: ${filePath}`);
    }
    return readBoundedFdSync(fd, maxBytes, filePath);
  } finally {
    fs.closeSync(fd);
  }
}

export function resolveFollowSymlinkPathSync(inputPath: string): string {
  let current = path.resolve(inputPath);
  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop += 1) {
    const stat = lstatIfPresentSync(current);
    if (stat === null || !stat.isSymbolicLink()) {
      return current;
    }
    const target = fs.readlinkSync(current);
    current = path.isAbsolute(target) ? target : path.resolve(path.dirname(current), target);
  }
  throw new Error(`Too many symlink hops while resolving ${inputPath}`);
}

export function readBoundedFileFollowingSymlinksSync(filePath: string, maxBytes: number): string | null {
  const resolved = resolveFollowSymlinkPathSync(filePath);
  let fd: number;
  try {
    fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error(`Expected regular file: ${resolved}`);
    }
    if (stat.size > maxBytes) {
      throw new Error(`File exceeds size budget (${stat.size} > ${maxBytes} bytes): ${resolved}`);
    }
    return readBoundedFdSync(fd, maxBytes, resolved);
  } finally {
    fs.closeSync(fd);
  }
}

export function atomicWritePrivateFileSync(filePath: string, content: string): void {
  const parentDir = path.dirname(filePath);
  ensurePrivateDirSync(parentDir);
  assertNotSymlinkSync(filePath);

  const tmpName = `.${path.basename(filePath)}.tmp.${process.pid}.${randomBytes(8).toString('hex')}`;
  const tmpPath = path.join(parentDir, tmpName);
  const openFlags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0);

  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, openFlags, FILE_MODE);
    fs.writeFileSync(fd, content, 'utf8');
    if (process.platform !== 'win32') {
      fs.fchmodSync(fd, FILE_MODE);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    assertNoSymlinkAncestorsSync(parentDir);
    assertNotSymlinkSync(filePath);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error while unwinding.
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error if temp file was never created.
    }
    throw err;
  }
}

// Replaces a Codex credential file atomically while preserving symlink targets and rejecting
// hard-linked or read-only files (mirrors codex-rs/login/src/auth/storage_file.rs).
export function atomicWriteCodexAuthFileSync(filePath: string, content: string): void {
  const resolved = resolveFollowSymlinkPathSync(filePath);
  const parentDir = path.dirname(resolved);
  fs.mkdirSync(parentDir, { recursive: true, mode: DIR_MODE });

  const existing = lstatIfPresentSync(resolved);
  if (existing !== null) {
    if (!existing.isFile()) {
      throw new Error(`Expected regular credential file: ${resolved}`);
    }
    if (process.platform !== 'win32' && existing.nlink > 1) {
      throw new Error(`Refusing to atomically replace hard-linked credential file: ${resolved}`);
    }
    const writeCheckFd = fs.openSync(resolved, fs.constants.O_WRONLY);
    fs.closeSync(writeCheckFd);
  }

  const tmpName = `.auth-${process.pid}-${randomBytes(8).toString('hex')}.tmp`;
  const tmpPath = path.join(parentDir, tmpName);
  const openFlags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0);

  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, openFlags, FILE_MODE);
    fs.writeFileSync(fd, content, 'utf8');
    if (process.platform !== 'win32') {
      fs.fchmodSync(fd, FILE_MODE);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error while unwinding.
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error if temp file was never created.
    }
    throw err;
  }
}
