import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkRuntimeEnvironment } from './check-env.mts';
import { findEmojiViolations } from './validate-no-emoji.mts';
import { validateSecurityAndArchitecture } from './validate-security.mts';
import { validateSourceMaintainability } from './validate-source-maintainability.mts';
import { findMisplacedTests } from './validate-test-layout.mts';
import {
  findIdeOrphanedTypedSourceFiles,
  findUncoveredTypedSourceFiles,
  TYPECHECK_PROJECTS,
} from './validate-tsconfig-coverage.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = false;

const envErrors = checkRuntimeEnvironment();
if (envErrors.length > 0) {
  for (const err of envErrors) console.error(`[FAIL] check-env: ${err}`);
  failed = true;
}

const misplaced = findMisplacedTests(root);
if (misplaced.length > 0) {
  for (const file of misplaced) {
    console.error(`[FAIL] ${file}: test files must live under tests/ or a sibling __tests__/ directory`);
  }
  failed = true;
}

const tsCache = new Map<string, Set<string>>();
const orphans = findUncoveredTypedSourceFiles(root, TYPECHECK_PROJECTS, tsCache);
const ideOrphans = findIdeOrphanedTypedSourceFiles(root, tsCache);
if (orphans.length > 0 || ideOrphans.length > 0) {
  for (const f of orphans) console.error(`[FAIL] ${f}: not included in CLI typecheck tsconfig`);
  for (const item of ideOrphans) {
    console.error(`[FAIL] ${item.file}: excluded by nearest ancestor tsconfig (${item.nearestConfig ?? 'none'})`);
  }
  failed = true;
}

const maintIssues = validateSourceMaintainability(root);
if (maintIssues.length > 0) {
  for (const issue of maintIssues) console.error(`[FAIL] ${issue.file}: ${issue.reason}`);
  failed = true;
}

const emojiViolations = findEmojiViolations(root);
if (emojiViolations.length > 0) {
  for (const v of emojiViolations) {
    console.error(`[FAIL] ${v.file}:${v.line}: pictographic emoji is forbidden (${v.codePoint})`);
  }
  failed = true;
}

const securityIssues = validateSecurityAndArchitecture(root);
if (securityIssues.length > 0) {
  for (const issue of securityIssues) {
    console.error(`[FAIL] ${issue.file}: ${issue.reason}`);
  }
  failed = true;
}

if (failed) {
  process.exit(1);
}
console.log('[OK] All structural and security guardrails passed');
