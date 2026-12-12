import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertNotSymlinkSync, isMainEntry, lstatIfPresentSync } from '../src/core/fs-utils.ts';
import { nonEmptyStr } from '../src/core/guards.ts';
import { checkHomebrewFormula, FORMULA_POSIX_PATH, readExpectedFormula } from './sync-formula.mts';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAP_DIR_ENV = 'HOMEBREW_TAP_DIR';
const FORMULA_REL_SEGMENTS = ['Formula', 'gpt-switch.rb'] as const;

export interface ParsedSyncTapArgs {
  readonly tapDir: string | null;
  readonly checkOnly: boolean;
  readonly showHelp: boolean;
}

export interface SyncTapOptions {
  readonly rootDir?: string;
  readonly tapDir: string;
  readonly checkOnly?: boolean;
}

export interface SyncTapResult {
  readonly status: 'noop' | 'created' | 'updated' | 'out-of-sync';
  readonly targetPath: string;
  readonly version: string;
  readonly sha256: string;
}

export function parseSyncTapArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): ParsedSyncTapArgs {
  let tapDir: string | null = null;
  let checkOnly = false;
  let showHelp = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '-h' || arg === '--help') {
      showHelp = true;
    } else if (arg === '--check') {
      checkOnly = true;
    } else if (arg === '--tap-dir') {
      const next = nonEmptyStr(argv[i + 1]);
      if (next === undefined) {
        throw new Error('--tap-dir requires a directory path.');
      }
      tapDir = next;
      i += 1;
    } else if (arg.startsWith('--tap-dir=')) {
      const value = nonEmptyStr(arg.slice('--tap-dir='.length));
      if (value === undefined) {
        throw new Error('--tap-dir requires a non-empty directory path.');
      }
      tapDir = value;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (tapDir === null) {
      tapDir = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }

  return {
    tapDir: tapDir ?? nonEmptyStr(env[TAP_DIR_ENV]) ?? null,
    checkOnly,
    showHelp,
  };
}

function writeFormulaAtomically(targetPath: string, content: string): void {
  const parentDir = path.dirname(targetPath);
  const tmpName = `.${path.basename(targetPath)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(parentDir, tmpName);
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, flags, 0o644);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    assertNotSymlinkSync(targetPath);
    fs.renameSync(tmpPath, targetPath);
  } catch (err: unknown) {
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

export function syncFormulaToHomebrewTap(options: SyncTapOptions): SyncTapResult {
  const rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT);
  const tapDir = path.resolve(options.tapDir);

  const localErrors = checkHomebrewFormula(rootDir);
  if (localErrors.length > 0) {
    throw new Error(`Local ${FORMULA_POSIX_PATH} parity check failed: ${localErrors.join('; ')}`);
  }

  const tapStat = lstatIfPresentSync(tapDir);
  if (tapStat === null) {
    throw new Error(`Target homebrew-tap directory does not exist: ${tapDir}`);
  }
  if (tapStat.isSymbolicLink() || !tapStat.isDirectory()) {
    throw new Error(`Target homebrew-tap path must be a non-symlink directory: ${tapDir}`);
  }

  const formulaDir = path.join(tapDir, FORMULA_REL_SEGMENTS[0]);
  const formulaDirStat = lstatIfPresentSync(formulaDir);
  if (formulaDirStat !== null && (formulaDirStat.isSymbolicLink() || !formulaDirStat.isDirectory())) {
    throw new Error(`Refusing to write through non-directory or symlinked Formula path: ${formulaDir}`);
  }

  const targetPath = path.join(formulaDir, FORMULA_REL_SEGMENTS[1]);
  const targetStat = lstatIfPresentSync(targetPath);
  if (targetStat !== null && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
    throw new Error(`Refusing to overwrite symlink or non-regular file: ${targetPath}`);
  }

  const { version, sha256, expected } = readExpectedFormula(rootDir);
  if (targetStat !== null) {
    const existing = fs.readFileSync(targetPath, 'utf8');
    if (existing === expected) {
      return { status: 'noop', targetPath, version, sha256 };
    }
  }

  if (options.checkOnly === true) {
    return { status: 'out-of-sync', targetPath, version, sha256 };
  }

  if (formulaDirStat === null) {
    fs.mkdirSync(formulaDir, { recursive: false, mode: 0o755 });
  }
  writeFormulaAtomically(targetPath, expected);
  return {
    status: targetStat === null ? 'created' : 'updated',
    targetPath,
    version,
    sha256,
  };
}

function formatUsage(): string {
  return [
    'Sync Formula/gpt-switch.rb into a local homebrew-tap checkout.',
    '',
    'Usage:',
    '  node scripts/sync-homebrew-tap.mts --tap-dir <path> [--check]',
    `  ${TAP_DIR_ENV}=<path> node scripts/sync-homebrew-tap.mts [--check]`,
    '',
  ].join('\n');
}

if (isMainEntry(import.meta.url)) {
  try {
    const parsed = parseSyncTapArgs(process.argv.slice(2));
    if (parsed.showHelp) {
      process.stdout.write(formatUsage());
    } else if (parsed.tapDir === null) {
      process.stderr.write(`[FAIL] Missing target tap directory. Pass --tap-dir <path> or set ${TAP_DIR_ENV}.\n`);
      process.stderr.write(formatUsage());
      process.exitCode = 1;
    } else {
      const result = syncFormulaToHomebrewTap({
        rootDir: DEFAULT_ROOT,
        tapDir: parsed.tapDir,
        checkOnly: parsed.checkOnly,
      });
      if (result.status === 'out-of-sync') {
        process.stderr.write(
          `[FAIL] ${result.targetPath} is out of sync with ${FORMULA_POSIX_PATH} (v${result.version})\n`,
        );
        process.exitCode = 1;
      } else if (result.status === 'noop') {
        process.stdout.write(`[OK] ${result.targetPath} already matches ${FORMULA_POSIX_PATH} (v${result.version})\n`);
      } else {
        process.stdout.write(
          `[OK] ${result.status === 'created' ? 'Created' : 'Updated'} ${result.targetPath} (v${result.version}, sha256=${result.sha256.slice(0, 12)}...)\n`,
        );
      }
    }
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[FAIL] ${detail}\n`);
    process.exitCode = 1;
  }
}
