import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSync } from 'oxc-parser';
import ts from 'typescript';

import { APP_VERSION } from '../src/core/constants.ts';
import { isMainEntry } from '../src/core/fs-utils.ts';
import { runBuild } from './build.mts';
import { EXECUTABLE_REPO_PATHS, EXPECTED_DIST_FILES } from './lib/dist-manifest.mts';
import { checkHomebrewFormula, FORMULA_POSIX_PATH } from './sync-formula.mts';
import { validateRuntimeBundle } from './validate-security.mts';

export { EXECUTABLE_REPO_PATHS, EXPECTED_DIST_FILES };

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function scanDistFiles(dirPath: string): { files: string[]; unexpected: string[] } {
  const files: string[] = [];
  const unexpected: string[] = [];
  if (!existsSync(dirPath)) return { files, unexpected };
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.isFile()) {
      files.push(entry.name);
    } else {
      unexpected.push(`dist/${entry.name}`);
    }
  }
  files.sort();
  unexpected.sort();
  return { files, unexpected };
}

export function compareDistTrees(actualDir: string, expectedDir: string): string[] {
  const errors: string[] = [];
  if (!existsSync(actualDir)) {
    return [`Missing dist directory: ${actualDir} (run "pnpm build")`];
  }
  const actual = scanDistFiles(actualDir);
  const expected = scanDistFiles(expectedDir);
  for (const item of actual.unexpected) {
    errors.push(`Tracked dist/ contains unexpected non-file entry: ${item}`);
  }
  for (const item of expected.unexpected) {
    errors.push(`Fresh build produced unexpected non-file entry: ${item}`);
  }

  const actualSet = new Set(actual.files);
  const expectedSet = new Set(expected.files);
  for (const rel of EXPECTED_DIST_FILES) {
    if (!expectedSet.has(rel)) errors.push(`Fresh build did not emit dist/${rel}`);
    if (!actualSet.has(rel)) errors.push(`Tracked dist/ is missing dist/${rel} (run "pnpm build")`);
  }
  for (const rel of actual.files) {
    if (!expectedSet.has(rel)) errors.push(`Tracked dist/ contains stale file dist/${rel}`);
  }
  for (const rel of expected.files) {
    if (!actualSet.has(rel)) continue;
    if (sha256File(path.join(actualDir, rel)) !== sha256File(path.join(expectedDir, rel))) {
      errors.push(`dist/${rel} is out of date with src/ (run "pnpm build")`);
    }
  }
  return errors;
}

export function verifyDistDeclarations(distDir: string): string[] {
  const indexDts = path.join(distDir, 'index.d.mts');
  const typesDts = path.join(distDir, 'types.d.mts');
  if (!existsSync(indexDts) || !existsSync(typesDts)) return [];

  for (const dtsName of ['index.d.mts', 'types.d.mts']) {
    const full = path.join(distDir, dtsName);
    const parsed = parseSync(full, readFileSync(full, 'utf8'));
    if (parsed.errors.length > 0) {
      return parsed.errors.map((err) => `dist/${dtsName} syntax error: ${err.message}`);
    }
  }

  const consumerPath = path.join(distDir, '__dist_check_consumer__.mts');
  const consumerSource = [
    'import * as api from "./index.mjs";',
    'import type { AccountRecord, AccountSwitcherService, CodexActiveStore, DoctorReport } from "./index.mjs";',
    'export const moduleNamespace: typeof api = api;',
    'export type ExportedTypes = readonly [AccountRecord, AccountSwitcherService, CodexActiveStore, DoctorReport];',
    '',
  ].join('\n');

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    skipDefaultLibCheck: true,
    types: ['node'],
  };

  const host = ts.createCompilerHost(compilerOptions, true);
  const origGetSourceFile = host.getSourceFile.bind(host);
  const origFileExists = host.fileExists.bind(host);
  const origReadFile = host.readFile.bind(host);

  host.fileExists = (fileName: string): boolean => path.resolve(fileName) === consumerPath || origFileExists(fileName);
  host.readFile = (fileName: string): string | undefined =>
    path.resolve(fileName) === consumerPath ? consumerSource : origReadFile(fileName);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) =>
    path.resolve(fileName) === consumerPath
      ? ts.createSourceFile(fileName, consumerSource, languageVersion, true)
      : origGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);

  const program = ts.createProgram([consumerPath, indexDts, typesDts], compilerOptions, host);
  const diagnostics: ts.Diagnostic[] = [...program.getOptionsDiagnostics()];
  for (const targetFile of [consumerPath, indexDts, typesDts]) {
    const sf = program.getSourceFile(targetFile);
    if (sf !== undefined) {
      diagnostics.push(...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf));
    }
  }

  return diagnostics.map((diag) => {
    const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
    return `dist declaration error: ${msg}`;
  });
}

function checkExecutableBits(rootDir: string, platform: NodeJS.Platform = process.platform): string[] {
  const errors: string[] = [];
  for (const rel of EXECUTABLE_REPO_PATHS) {
    const abs = path.join(rootDir, rel);
    if (!existsSync(abs)) {
      errors.push(`Missing executable artifact: ${rel}`);
      continue;
    }
    if (platform !== 'win32') {
      const mode = statSync(abs).mode & 0o777;
      if ((mode & 0o111) === 0) {
        errors.push(`${rel} lacks POSIX execute bits (mode 0o${mode.toString(8)})`);
      }
    }
  }
  return errors;
}

function checkGitTrackedClean(rootDir: string): string[] {
  if (!existsSync(path.join(rootDir, '.git'))) return [];
  const res = spawnSync('git', ['status', '--porcelain', '--', 'dist/', FORMULA_POSIX_PATH], {
    cwd: rootDir,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (res.error || res.status !== 0) {
    return [`git status failed while checking dist/ and Formula/: ${res.stderr.trim() || String(res.status)}`];
  }
  const dirty = res.stdout.trim();
  if (dirty.length > 0) {
    return [`dist/ or ${FORMULA_POSIX_PATH} has uncommitted changes:\n${dirty}`];
  }
  return [];
}

function checkDistRuntimeSecurity(rootDir: string): string[] {
  return EXPECTED_DIST_FILES.filter((rel) => rel.endsWith('.mjs'))
    .filter((rel) => existsSync(path.join(rootDir, 'dist', rel)))
    .flatMap((rel) =>
      validateRuntimeBundle(`dist/${rel}`, readFileSync(path.join(rootDir, 'dist', rel), 'utf8')).map(
        (issue) => `${issue.file}: ${issue.reason}`,
      ),
    );
}

function checkVersionParity(rootDir: string): string[] {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown };
  if (typeof pkg.version !== 'string' || pkg.version !== APP_VERSION) {
    return [
      `Version mismatch between package.json (${String(pkg.version)}) and src/core/constants.ts (${APP_VERSION})`,
    ];
  }
  return [];
}

export async function runDistCheck(
  rootDir: string = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  options: { readonly requireGitClean?: boolean } = {},
): Promise<string[]> {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-dist-check-'));
  const freshDist = path.join(tempRoot, 'dist');
  try {
    await runBuild({ rootDir, outDir: freshDist, logLevel: 'silent' });
    return [
      ...checkVersionParity(rootDir),
      ...compareDistTrees(path.join(rootDir, 'dist'), freshDist),
      ...checkDistRuntimeSecurity(rootDir),
      ...verifyDistDeclarations(freshDist),
      ...checkExecutableBits(rootDir),
      ...checkHomebrewFormula(rootDir),
      ...(options.requireGitClean === true ? checkGitTrackedClean(rootDir) : []),
    ];
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

if (isMainEntry(import.meta.url)) {
  const requireGitClean = process.argv.includes('--git-clean');
  void runDistCheck(undefined, { requireGitClean }).then(
    (errors) => {
      if (errors.length > 0) {
        for (const err of errors) process.stderr.write(`[FAIL] ${err}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`[OK] dist:check passed (${EXPECTED_DIST_FILES.length} files + Formula verified)\n`);
    },
    (err: unknown) => {
      process.stderr.write(`[FAIL] dist:check error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
