import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { extractReleaseNotes, isHighestStableTag, parseReleaseTag, remoteTagCommit } from '../scripts/release-meta.mts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

void describe('release workflow metadata', () => {
  void it('accepts single-segment semver tags and rejects malformed ones', () => {
    assert.equal(parseReleaseTag('v0.2.2').prerelease, false);
    assert.equal(parseReleaseTag('v1.0.0-rc.1').prerelease, true);
    for (const bad of ['0.2.2', 'v0.2', 'v01.2.3', 'v1.0.0-alpha.1', 'v1.0.0-rc.1.2']) {
      assert.throws(() => parseReleaseTag(bad), /Invalid release tag/);
    }
  });

  void it('extracts the CHANGELOG section for the current package version', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as { version: string };
    const changelog = fs.readFileSync(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf8');
    const notes = extractReleaseNotes(changelog, `v${pkg.version}`);
    assert.ok(notes.startsWith('- '));
    assert.doesNotMatch(notes, /^## /m);
    assert.throws(() => extractReleaseNotes(changelog, 'v9.9.9'), /no "## gpt-switch v9\.9\.9" section/);
    assert.throws(() => extractReleaseNotes('## gpt-switch v1.0.0\n\n## gpt-switch v0.9.0\n- x\n', 'v1.0.0'), /empty/);
  });

  void it('resolves lightweight and annotated remote tags to their commit', () => {
    const out = ['aaa\trefs/tags/v0.2.1', 'bbb\trefs/tags/v0.2.2', 'ccc\trefs/tags/v0.2.2^{}'].join('\n');
    assert.equal(remoteTagCommit(out, 'v0.2.1'), 'aaa');
    assert.equal(remoteTagCommit(out, 'v0.2.2'), 'ccc');
    assert.equal(remoteTagCommit(out, 'v0.3.0'), null);
  });

  void it('marks only the highest stable tag as latest', () => {
    const tags = ['v0.1.0', 'v0.2.1', 'v0.10.0-rc.1', 'v0.2.10'];
    assert.equal(isHighestStableTag('v0.2.10', tags), true);
    assert.equal(isHighestStableTag('v0.2.2', tags), false);
    assert.equal(isHighestStableTag('v0.10.0-rc.1', tags), false);
  });
});
