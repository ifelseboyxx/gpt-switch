import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainEntry } from '../src/core/fs-utils.ts';
import { resolvePnpmSpawnSpec } from './lib/pnpm-spawn.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NON_ZERO_WARNING_COUNT_RE = /\b([1-9]\d*)\s+warnings?\b/i;
const STDOUT_WARNING_LINE_RE = /^\s*(?:warn(?:ing)?(?:\s*[:[\](]|\s+)|\(!\)\s)/im;
const NODE_RUNTIME_WARNING_RE =
  /^\s*(?:\(node:\d+\)\s+(?:\[[^\]]+\]\s+)?[A-Za-z]*Warning:|\(Use `node --trace-warnings\b)/im;

export interface StepOutcome {
  readonly name: string;
  readonly code: number;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly warningReason: string | null;
}

export function detectStepWarning(name: string, stdout: string, stderr: string): string | null {
  if (stderr.trim().length > 0) return 'stderr warning/diagnostic';
  if (NODE_RUNTIME_WARNING_RE.test(stdout)) return 'stdout runtime warning';
  if (name !== 'test' && (NON_ZERO_WARNING_COUNT_RE.test(stdout) || STDOUT_WARNING_LINE_RE.test(stdout))) {
    return 'stdout warning diagnostic';
  }
  return null;
}

function isStepFailure(outcome: StepOutcome): boolean {
  return outcome.code !== 0 || outcome.warningReason !== null;
}

function runPnpmStep(name: string, args: readonly string[]): Promise<StepOutcome> {
  const start = Date.now();
  const spec = resolvePnpmSpawnSpec(args);
  return new Promise((resolve) => {
    const child = spawn(spec.command, spec.args, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const outChunks: string[] = [];
    const errChunks: string[] = [];
    child.stdout.on('data', (d: Buffer) => outChunks.push(d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => errChunks.push(d.toString('utf8')));
    child.on('error', (err) => {
      resolve({
        name,
        code: 1,
        durationMs: Date.now() - start,
        stdout: outChunks.join(''),
        stderr: err.message,
        warningReason: null,
      });
    });
    child.on('close', (code) => {
      const stdout = outChunks.join('');
      const stderr = errChunks.join('');
      const exitCode = code ?? 1;
      resolve({
        name,
        code: exitCode,
        durationMs: Date.now() - start,
        stdout,
        stderr,
        warningReason: exitCode === 0 ? detectStepWarning(name, stdout, stderr) : null,
      });
    });
  });
}

export async function runVerify(options: { readonly skipBuild?: boolean } = {}): Promise<number> {
  const totalStart = Date.now();
  const staticSteps = Promise.all([
    runPnpmStep('lint', ['run', 'lint']),
    runPnpmStep('format:check', ['run', 'format:check']),
    runPnpmStep('typecheck', ['run', 'typecheck']),
    runPnpmStep('validate', ['run', 'validate']),
  ]);
  const buildAndTest =
    options.skipBuild === true
      ? Promise.all([runPnpmStep('formula:check', ['run', 'formula:check']), runPnpmStep('test', ['run', 'test'])])
      : runPnpmStep('build', ['run', 'build']).then(async (buildRes) => {
          if (isStepFailure(buildRes)) return [buildRes];
          const [formulaRes, testRes] = await Promise.all([
            runPnpmStep('formula:check', ['run', 'formula:check']),
            runPnpmStep('test', ['run', 'test']),
          ]);
          return [buildRes, formulaRes, testRes];
        });

  const [staticOutcomes, pipelineOutcomes] = await Promise.all([staticSteps, buildAndTest]);
  const all = [...staticOutcomes, ...pipelineOutcomes];
  const failed = all.filter(isStepFailure);

  for (const item of all) {
    const tag = isStepFailure(item) ? 'FAIL' : 'PASS';
    const note = item.warningReason !== null ? ` [${item.warningReason}]` : '';
    process.stdout.write(`[${tag}] ${item.name} (${item.durationMs}ms)${note}\n`);
  }

  if (failed.length > 0) {
    for (const item of failed) {
      process.stderr.write(`\n--- ${item.name} output ---\n`);
      if (item.stderr.trim().length > 0) process.stderr.write(`[stderr]\n${item.stderr.trim()}\n`);
      if (item.stdout.trim().length > 0) process.stderr.write(`[stdout]\n${item.stdout.trim()}\n`);
    }
    return 1;
  }

  process.stdout.write(`[OK] verify passed in ${Date.now() - totalStart}ms\n`);
  return 0;
}

if (isMainEntry(import.meta.url)) {
  const skipBuild = process.argv.includes('--skip-build');
  void runVerify({ skipBuild }).then((code) => {
    if (code !== 0) process.exitCode = code;
  });
}
