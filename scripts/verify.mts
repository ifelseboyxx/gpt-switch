import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainEntry } from '../src/core/fs-utils.ts';
import { resolvePnpmSpawnSpec } from './lib/pnpm-spawn.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_STEP_TIMEOUT_MS = 60_000;
const TEST_STEP_TIMEOUT_MS = 120_000;
const TERM_GRACE_MS = 2_000;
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

const activeStepTerminators = new Set<() => void>();

export interface RunStepOptions {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly graceMs?: number;
}

export function runStepProcess(options: RunStepOptions): Promise<StepOutcome> {
  const { name, command, args } = options;
  const cwd = options.cwd ?? root;
  const timeoutMs = options.timeoutMs ?? (name === 'test' ? TEST_STEP_TIMEOUT_MS : DEFAULT_STEP_TIMEOUT_MS);
  const graceMs = options.graceMs ?? TERM_GRACE_MS;
  const detached = process.platform !== 'win32';
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached,
    });
    const outChunks: string[] = [];
    const errChunks: string[] = [];
    let settled = false;
    let timedOut = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const terminateProcessGroup = (): void => {
      if (detached && typeof child.pid === 'number') {
        try {
          process.kill(-child.pid, 'SIGTERM');
          return;
        } catch {
          // Process group may already have exited; fall back to direct child signal.
        }
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // Child may already have exited.
      }
    };

    const detachChild = (): void => {
      child.stdout.removeAllListeners();
      child.stderr.removeAllListeners();
      child.stdout.on('error', () => undefined);
      child.stderr.on('error', () => undefined);
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
    };

    activeStepTerminators.add(terminateProcessGroup);

    const finish = (outcome: StepOutcome): void => {
      if (settled) return;
      settled = true;
      activeStepTerminators.delete(terminateProcessGroup);
      clearTimeout(stepTimer);
      if (graceTimer !== null) clearTimeout(graceTimer);
      resolve(outcome);
    };

    const timeoutNote = (): string => `step "${name}" timed out after ${timeoutMs}ms`;

    const stepTimer = setTimeout(() => {
      timedOut = true;
      terminateProcessGroup();
      graceTimer = setTimeout(() => {
        detachChild();
        const stderr = `${errChunks.join('')}\n${timeoutNote()}`.trim();
        finish({
          name,
          code: 1,
          durationMs: Date.now() - start,
          stdout: outChunks.join(''),
          stderr,
          warningReason: null,
        });
      }, graceMs);
      graceTimer.unref();
    }, timeoutMs);

    child.stdout.on('data', (d: Buffer) => outChunks.push(d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => errChunks.push(d.toString('utf8')));
    child.on('error', (err) => {
      finish({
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
      const rawStderr = errChunks.join('');
      const stderr = timedOut ? `${rawStderr}\n${timeoutNote()}`.trim() : rawStderr;
      const exitCode = timedOut ? 1 : (code ?? 1);
      finish({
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

function runPnpmStep(
  name: string,
  args: readonly string[],
  timeoutMs: number = name === 'test' ? TEST_STEP_TIMEOUT_MS : DEFAULT_STEP_TIMEOUT_MS,
): Promise<StepOutcome> {
  const spec = resolvePnpmSpawnSpec(args);
  return runStepProcess({ name, command: spec.command, args: spec.args, timeoutMs });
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
  const stopAll = (): void => {
    for (const terminate of activeStepTerminators) terminate();
  };
  process.once('SIGINT', () => {
    stopAll();
    process.exitCode = 130;
  });
  process.once('SIGTERM', () => {
    stopAll();
    process.exitCode = 143;
  });
  const skipBuild = process.argv.includes('--skip-build');
  void runVerify({ skipBuild }).then((code) => {
    if (code !== 0) process.exitCode = code;
  });
}
