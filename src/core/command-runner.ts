import { spawn } from 'node:child_process';
import path from 'node:path';

import type { CommandResult, CommandRunOptions, CommandRunner } from '../types.ts';
import { COMMAND_TERMINATION_GRACE_MS, KEYRING_COMMAND_TIMEOUT_MS, MAX_COMMAND_OUTPUT_BYTES } from './constants.ts';
import { resolveTrustedCommand } from './executable.ts';

type TerminationReason = 'aborted' | 'timed-out' | 'output-overflow';

export const defaultCommandRunner: CommandRunner = (
  command: string,
  args: readonly string[],
  options: CommandRunOptions = {},
): Promise<CommandResult> => {
  const timeoutMs = options.timeoutMs ?? KEYRING_COMMAND_TIMEOUT_MS;
  if (options.signal?.aborted) {
    return Promise.reject(new Error(`Command aborted: ${command}`));
  }
  const env = options.env ?? process.env;
  const executable = path.isAbsolute(command) ? command : resolveTrustedCommand(command, env, process.platform);
  if (executable === null) {
    const notFound: NodeJS.ErrnoException = new Error(`Command not found in trusted locations: ${command}`);
    notFound.code = 'ENOENT';
    return Promise.reject(notFound);
  }

  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env,
      ...(options.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    let terminationReason: TerminationReason | null = null;
    let graceTimer: NodeJS.Timeout | null = null;

    const buildTerminationError = (reason: TerminationReason): Error => {
      if (reason === 'aborted') return new Error(`Command aborted: ${command}`);
      if (reason === 'output-overflow') {
        return new Error(`Command output exceeded ${MAX_COMMAND_OUTPUT_BYTES} byte limit: ${command}`);
      }
      return new Error(`Command timed out after ${timeoutMs}ms: ${command}`);
    };

    const cleanupListeners = (): void => {
      clearTimeout(timer);
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (options.signal !== undefined) {
        options.signal.removeEventListener('abort', onAbort);
      }
    };

    const detachChild = (): void => {
      child.stdout.removeAllListeners();
      child.stderr.removeAllListeners();
      child.stdin.removeAllListeners();
      child.stdout.on('error', () => undefined);
      child.stderr.on('error', () => undefined);
      child.stdin.on('error', () => undefined);
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
      child.unref();
    };

    const settleReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      reject(err);
    };

    const settleResolve = (result: CommandResult): void => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      resolve(result);
    };

    const requestTermination = (reason: TerminationReason): void => {
      if (settled || terminationReason !== null) return;
      terminationReason = reason;
      try {
        child.kill('SIGTERM');
      } catch {
        // Child may already have exited.
      }
      graceTimer = setTimeout(() => {
        detachChild();
        settleReject(buildTerminationError(reason));
      }, COMMAND_TERMINATION_GRACE_MS);
      graceTimer.unref();
    };

    const onAbort = (): void => {
      requestTermination('aborted');
    };

    if (options.signal !== undefined) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      requestTermination('timed-out');
    }, timeoutMs);

    const onOutputChunk = (target: Buffer[], chunk: Buffer): void => {
      if (settled || terminationReason !== null) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_COMMAND_OUTPUT_BYTES) {
        requestTermination('output-overflow');
        return;
      }
      target.push(chunk);
    };

    child.stdout.on('data', (chunk: Buffer) => onOutputChunk(outChunks, chunk));
    child.stderr.on('data', (chunk: Buffer) => onOutputChunk(errChunks, chunk));
    child.stdin.on('error', () => undefined);

    child.on('error', (err) => {
      settleReject(err);
    });

    child.on('close', (code) => {
      if (terminationReason !== null) {
        settleReject(buildTerminationError(terminationReason));
        return;
      }
      settleResolve({
        code: code ?? 1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      });
    });

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin, 'utf8');
    }
    child.stdin.end();
  });
};
