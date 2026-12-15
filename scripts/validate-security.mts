import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSync } from 'oxc-parser';

import { isMainEntry } from '../src/core/fs-utils.ts';
import { isRecord } from '../src/core/guards.ts';
import { walkFiles } from './lib/walk-files.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Allowlist, not blocklist: any new builtin (node:vm, node:worker_threads, node:inspector, ...)
// must be added here deliberately, with a reason, before runtime code can use it.
const ALLOWED_BUILTIN_MODULES: ReadonlySet<string> = new Set([
  'node:child_process',
  'node:crypto',
  'node:fs',
  'node:os',
  'node:path',
  'node:readline',
  'node:url',
]);

const FORBIDDEN_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['network fetch()', /\bfetch\s*\(/],
  ['ChatGPT backend API endpoint', /chatgpt\.com\/backend-api/i],
  ['OpenAI OAuth endpoint', /auth\.openai\.com/i],
  ['OpenAI API v1 endpoint', /api\.openai\.com\/v1/i],
  ['SIGKILL force termination', /\bSIGKILL\b/],
  ['pkill -9 force termination', /pkill[^\n]*-9/],
  ['taskkill /F force termination', /taskkill[^\n]*\/F/i],
  ['createRequire dynamic module loader', /\bcreateRequire\b/],
  ['process.getBuiltinModule dynamic module loader', /\bgetBuiltinModule\b/],
  ['global network client', /\b(?:WebSocket|EventSource|XMLHttpRequest)\b/],
  ['eval() code execution', /\beval\s*\(/],
  ['Function constructor code execution', /\bFunction\s*\(/],
  ['native binding loader', /\bprocess\s*\.\s*(?:binding|_linkedBinding|dlopen)\b/],
];

const LAYER_ORDER: Readonly<Record<string, ReadonlySet<string>>> = {
  types: new Set([]),
  core: new Set(['types', 'core']),
  keyring: new Set(['types', 'core', 'keyring']),
  codex: new Set(['types', 'core', 'keyring', 'codex']),
  store: new Set(['types', 'core', 'store']),
  process: new Set(['types', 'core', 'process']),
  service: new Set(['types', 'core', 'keyring', 'codex', 'store', 'process', 'service']),
  cli: new Set(['types', 'core', 'keyring', 'codex', 'store', 'process', 'service', 'cli']),
  root: new Set(['types', 'core', 'keyring', 'codex', 'store', 'process', 'service', 'cli', 'root']),
};

export interface SecurityIssue {
  readonly file: string;
  readonly reason: string;
}

function resolveLayer(relPosix: string): string {
  if (relPosix === 'src/types.ts') return 'types';
  const parts = relPosix.split('/');
  const folder = parts[1];
  if (folder !== undefined && parts.length > 2 && folder in LAYER_ORDER) {
    return folder;
  }
  return 'root';
}

function extractStringLiteral(rawExpression: string): string | null {
  const trimmed = rawExpression.trim();
  const quoted = /^(['"])([^'"\\]+)\1$/.exec(trimmed);
  if (quoted?.[2] !== undefined) return quoted[2];
  const tpl = /^`([^`$\\]+)`$/.exec(trimmed);
  if (tpl?.[1] !== undefined) return tpl[1];
  return null;
}

type SpecifierCheck = (spec: string, issues: SecurityIssue[]) => void;

function checkExternalSpecifier(spec: string, rel: string, issues: SecurityIssue[]): void {
  if (!ALLOWED_BUILTIN_MODULES.has(spec)) {
    issues.push({ file: rel, reason: `module not in runtime allowlist: ${spec}` });
  }
}

function layerSpecifierCheck(rel: string): SpecifierCheck {
  const sourceLayer = resolveLayer(rel);
  const allowedTargets = LAYER_ORDER[sourceLayer] ?? new Set<string>();
  return (spec, issues) => {
    if (!spec.startsWith('./') && !spec.startsWith('../')) {
      checkExternalSpecifier(spec, rel, issues);
      return;
    }
    const targetPosix = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
    const targetLayer = resolveLayer(targetPosix);
    if (!allowedTargets.has(targetLayer)) {
      issues.push({
        file: rel,
        reason: `layer violation: ${sourceLayer} cannot import ${targetLayer} (${targetPosix})`,
      });
    }
  };
}

function inspectRuntimeSource(rel: string, source: string, checkSpec: SpecifierCheck, issues: SecurityIssue[]): void {
  for (const [label, pattern] of FORBIDDEN_PATTERNS) {
    if (pattern.test(source)) {
      issues.push({ file: rel, reason: `forbidden pattern detected: ${label}` });
    }
  }

  const parsed = parseSync(rel, source);
  if (parsed.errors.length > 0) {
    issues.push({
      file: rel,
      reason: `AST parse error prevents security inspection: ${parsed.errors.map((e) => e.message).join('; ')}`,
    });
    return;
  }
  for (const imp of parsed.module.staticImports) {
    checkSpec(imp.moduleRequest.value, issues);
  }
  for (const exp of parsed.module.staticExports) {
    for (const entry of exp.entries) {
      if (entry.moduleRequest !== null && entry.moduleRequest !== undefined) {
        checkSpec(entry.moduleRequest.value, issues);
      }
    }
  }
  for (const dyn of parsed.module.dynamicImports) {
    const expr = source.slice(dyn.moduleRequest.start, dyn.moduleRequest.end);
    const literal = extractStringLiteral(expr);
    if (literal === null) {
      issues.push({ file: rel, reason: `non-literal dynamic import() forbidden: ${expr.trim()}` });
    } else {
      checkSpec(literal, issues);
    }
  }
}

// The shipped bundle is what users run, so it gets the same pattern and builtin checks as src/.
export function validateRuntimeBundle(rel: string, source: string): SecurityIssue[] {
  const issues: SecurityIssue[] = [];
  inspectRuntimeSource(rel, source, (spec, out) => checkExternalSpecifier(spec, rel, out), issues);
  return issues;
}

function checkPackageRuntimeDependencies(resolvedRoot: string, issues: SecurityIssue[]): void {
  const pkgPath = path.join(resolvedRoot, 'package.json');
  if (!fs.existsSync(pkgPath)) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    issues.push({ file: 'package.json', reason: `invalid JSON: ${detail}` });
    return;
  }
  if (!isRecord(parsed)) {
    issues.push({ file: 'package.json', reason: 'expected top-level JSON object' });
    return;
  }
  const deps = parsed['dependencies'];
  if (deps === undefined) return;
  if (!isRecord(deps)) {
    issues.push({ file: 'package.json', reason: 'runtime "dependencies" field must be omitted or an empty object' });
    return;
  }
  const names = Object.keys(deps).sort();
  if (names.length > 0) {
    issues.push({
      file: 'package.json',
      reason: `runtime dependencies are forbidden (found: ${names.join(', ')})`,
    });
  }
}

export function validateSecurityAndArchitecture(projectRoot: string = root): SecurityIssue[] {
  const resolvedRoot = fs.realpathSync(projectRoot);
  const srcDir = path.join(resolvedRoot, 'src');
  const files = walkFiles(srcDir, resolvedRoot, {
    includeFile: (rel, name) => !rel.includes('/__tests__/') && (name.endsWith('.ts') || name.endsWith('.mts')),
  }).sort();

  const issues: SecurityIssue[] = [];
  checkPackageRuntimeDependencies(resolvedRoot, issues);

  for (const abs of files) {
    const rel = path.relative(resolvedRoot, abs).split(path.sep).join('/');
    inspectRuntimeSource(rel, fs.readFileSync(abs, 'utf8'), layerSpecifierCheck(rel), issues);
  }
  return issues;
}

if (isMainEntry(import.meta.url)) {
  const issues = validateSecurityAndArchitecture(root);
  if (issues.length > 0) {
    for (const issue of issues) {
      console.error(`[FAIL] ${issue.file}: ${issue.reason}`);
    }
    process.exit(1);
  }
  console.log('[OK] Direct network API and architecture checks passed');
}
