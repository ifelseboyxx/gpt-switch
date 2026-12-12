import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainEntry } from '../src/core/fs-utils.ts';
import { isSupportedNodeVersion, NODE_RANGE_LABEL } from '../src/core/guards.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function checkRuntimeEnvironment(): string[] {
  const errors: string[] = [];
  if (!isSupportedNodeVersion(process.versions.node)) {
    errors.push(`Node ${process.versions.node} does not satisfy ${NODE_RANGE_LABEL}`);
  }

  const isGlobalInstall = process.env.npm_config_global === 'true';
  const isSourceCheckout = existsSync(path.join(REPO_ROOT, '.git'));
  const ua = process.env.npm_config_user_agent ?? '';
  if (!isGlobalInstall && isSourceCheckout && ua !== '' && !ua.startsWith('pnpm/')) {
    errors.push(`Local development requires pnpm (detected ${ua.split(' ')[0] ?? ua}); run pnpm install instead`);
  }
  return errors;
}

if (isMainEntry(import.meta.url)) {
  const errors = checkRuntimeEnvironment();
  if (errors.length > 0) {
    for (const err of errors) process.stderr.write(`[FAIL] ${err}\n`);
    process.exit(1);
  }
  process.stdout.write(`[OK] Environment check passed (Node ${process.versions.node})\n`);
}
