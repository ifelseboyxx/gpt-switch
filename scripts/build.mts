import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build as viteBuild, type LogLevel } from 'vite';

import { isMainEntry } from '../src/core/fs-utils.ts';
import { createViteBuildConfig, ENTRY_INPUTS } from '../vite.config.ts';

const DEFAULT_ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_BUILD_REL_DIR = path.join('.cache', 'gpt-switch-build');

export interface BuildOptions {
  readonly rootDir?: string;
  readonly outDir?: string;
  readonly logLevel?: LogLevel;
}

function isWithinDir(parentDir: string, childDir: string): boolean {
  const rel = path.relative(parentDir, childDir);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function moveFileSync(srcPath: string, dstPath: string): void {
  try {
    renameSync(srcPath, dstPath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    copyFileSync(srcPath, dstPath);
    rmSync(srcPath, { force: true });
  }
}

export async function runBuild(options: BuildOptions = {}): Promise<string> {
  const rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT_DIR);
  const outDir = path.resolve(options.outDir ?? path.join(rootDir, 'dist'));
  const useRepoCache = isWithinDir(rootDir, outDir);
  const stagingParent = useRepoCache ? path.join(rootDir, CACHE_BUILD_REL_DIR) : path.dirname(outDir);
  const stagingDir = path.join(stagingParent, `.staging-${process.pid}-${randomBytes(6).toString('hex')}`);

  mkdirSync(stagingDir, { recursive: true });
  try {
    const entries: ReadonlyArray<readonly [string, string, boolean]> = Object.entries(ENTRY_INPUTS).map(
      ([k, v]) => [k, v, k === 'index'] as const,
    );

    await Promise.all(
      entries.map(([name, entryPath, emitDts]) =>
        viteBuild(
          createViteBuildConfig({
            rootDir,
            outDir: stagingDir,
            input: { [name]: entryPath },
            emitDts,
            codeSplitting: false,
            logLevel: options.logLevel ?? 'silent',
          }),
        ),
      ),
    );

    mkdirSync(outDir, { recursive: true });
    const stagedNames = new Set(readdirSync(stagingDir));
    for (const fileName of stagedNames) {
      moveFileSync(path.join(stagingDir, fileName), path.join(outDir, fileName));
    }
    for (const existing of readdirSync(outDir)) {
      if (!stagedNames.has(existing)) {
        rmSync(path.join(outDir, existing), { recursive: true, force: true });
      }
    }
    return outDir;
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
    if (useRepoCache) {
      try {
        rmdirSync(stagingParent);
      } catch {
        // Keep staging parent intact if another build is concurrently using it.
      }
    }
  }
}

if (isMainEntry(import.meta.url)) {
  void runBuild().catch((err: unknown) => {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Build failed: ${detail}\n`);
    process.exitCode = 1;
  });
}
