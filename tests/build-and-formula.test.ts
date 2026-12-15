import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { runDistCheck } from '../scripts/dist-check.mts';
import { checkHomebrewFormula, renderHomebrewFormula } from '../scripts/sync-formula.mts';
import { validateRuntimeBundle, validateSecurityAndArchitecture } from '../scripts/validate-security.mts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

void describe('build artifacts, Formula parity, and security guardrails', () => {
  void it('passes dist:check and Formula/gpt-switch.rb parity', async () => {
    const distErrors = await runDistCheck(ROOT_DIR);
    assert.deepEqual(distErrors, []);
    const formulaErrors = checkHomebrewFormula(ROOT_DIR);
    assert.deepEqual(formulaErrors, []);
  });

  void it('matches homebrew-tap Formula invariants (https, 64-hex sha256, no redundant version, formula_opt_bin)', () => {
    const formulaPath = path.join(ROOT_DIR, 'Formula', 'gpt-switch.rb');
    const content = fs.readFileSync(formulaPath, 'utf8');
    assert.match(content, /^class GptSwitch < Formula$/m);
    assert.match(content, /homepage "https:\/\/github\.com\/ifelseboyxx\/gpt-switch"/);
    assert.match(
      content,
      /url "https:\/\/github\.com\/ifelseboyxx\/gpt-switch\/releases\/download\/v\d+\.\d+\.\d+\/gpt-switch\.mjs",/,
    );
    assert.match(content, /using: :nounzip/);
    assert.match(content, /sha256 "[0-9a-f]{64}"/);
    assert.doesNotMatch(content, /^\s*version\s+"/m);
    assert.match(content, /formula_opt_bin\("node"\)/);
    assert.match(content, /test do[\s\S]*shell_output\("#\{bin\}\/gpt-switch --version"\)/);
    assert.equal(content.includes('\r'), false);
  });

  void it('rejects malformed sha256 when rendering Formula', () => {
    assert.throws(() => renderHomebrewFormula('0.1.0', 'not-a-sha'), /64 lowercase hex/i);
  });

  void it('passes network API and layer checks on real src/ and rejects violations in isolated fixtures', () => {
    assert.deepEqual(validateSecurityAndArchitecture(ROOT_DIR), []);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-sec-'));
    try {
      fs.writeFileSync(
        path.join(tmpRoot, 'package.json'),
        JSON.stringify({ name: 'tmp', dependencies: { axios: '1' } }),
      );
      fs.mkdirSync(path.join(tmpRoot, 'src', 'core'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'src', 'service'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'src', 'core', 'bad.ts'),
        [
          "import https from 'node:https';",
          "import vm from 'node:vm';",
          "import { helper } from '../service/other.ts';",
          'export const x = [https, vm, helper, fetch("https://chatgpt.com/backend-api/wham/usage")];',
          'export const ws = new WebSocket("wss://example.invalid");',
          '',
        ].join('\n'),
      );
      const issues = validateSecurityAndArchitecture(tmpRoot);
      assert.ok(issues.some((i) => i.reason.includes('runtime dependency') || i.reason.includes('dependencies')));
      assert.ok(issues.some((i) => i.reason.includes('module not in runtime allowlist: node:https')));
      assert.ok(issues.some((i) => i.reason.includes('module not in runtime allowlist: node:vm')));
      assert.ok(issues.some((i) => i.reason.includes('global network client')));
      assert.ok(issues.some((i) => i.reason.includes('layer violation: core cannot import service')));
      assert.ok(issues.some((i) => i.reason.includes('network fetch()')));
      assert.ok(issues.some((i) => i.reason.includes('ChatGPT backend API endpoint')));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('applies the runtime security checks to the shipped dist bundle', () => {
    const cli = fs.readFileSync(path.join(ROOT_DIR, 'dist', 'cli.mjs'), 'utf8');
    assert.deepEqual(validateRuntimeBundle('dist/cli.mjs', cli), []);
    const tampered = `${cli}\nawait fetch("https://example.invalid");\n`;
    const reasons = validateRuntimeBundle('dist/cli.mjs', tampered).map((i) => i.reason);
    assert.ok(reasons.some((r) => r.includes('network fetch()')));
  });
});
