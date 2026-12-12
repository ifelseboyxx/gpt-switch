#!/usr/bin/env node
import { runCli } from './cli/main.ts';
import { APP_NAME } from './core/constants.ts';
import { isSupportedNodeVersion, NODE_RANGE_LABEL, sanitizeDiagnosticText } from './core/guards.ts';

if (!isSupportedNodeVersion(process.versions.node)) {
  process.stderr.write(`✗ ${APP_NAME} requires Node.js ${NODE_RANGE_LABEL} (current: v${process.versions.node}).\n`);
  process.exitCode = 1;
} else {
  void runCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err: unknown) => {
      const detail = sanitizeDiagnosticText(
        err instanceof Error ? err.message : String(err),
        'Unexpected CLI failure.',
      );
      process.stderr.write(`✗ ${detail}\n`);
      process.exitCode = 1;
    });
}
