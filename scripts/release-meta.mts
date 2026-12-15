import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { APP_NAME } from '../src/core/constants.ts';
import { isMainEntry } from '../src/core/fs-utils.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = `ifelseboyxx/${APP_NAME}`;
const RELEASE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:rc|beta)\.(?:0|[1-9]\d*)))?$/;

export interface ReleaseTag {
  readonly tag: string;
  readonly version: string;
  readonly core: readonly [number, number, number];
  readonly prerelease: boolean;
}

export function parseReleaseTag(tag: string): ReleaseTag {
  const m = RELEASE_TAG_RE.exec(tag);
  if (m === null) throw new Error(`Invalid release tag (expected vX.Y.Z or vX.Y.Z-rc.N / -beta.N): ${tag}`);
  return {
    tag,
    version: tag.slice(1),
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    prerelease: m[4] !== undefined,
  };
}

export function extractReleaseNotes(changelog: string, tag: string): string {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const start = lines.indexOf(`## ${APP_NAME} ${tag}`);
  if (start === -1) throw new Error(`CHANGELOG.md has no "## ${APP_NAME} ${tag}" section.`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  const body = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
  if (body.length === 0) throw new Error(`CHANGELOG.md section for ${tag} is empty.`);
  return body;
}

export function remoteTagCommit(lsRemoteOutput: string, tag: string): string | null {
  const refs = new Map<string, string>();
  for (const line of lsRemoteOutput.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (sha !== undefined && ref !== undefined) refs.set(ref, sha);
  }
  // Annotated tags list the tag object first; the peeled ^{} entry is the commit.
  return refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`) ?? null;
}

export function isHighestStableTag(tag: string, remoteTags: readonly string[]): boolean {
  const target = parseReleaseTag(tag);
  if (target.prerelease) return false;
  return remoteTags.every((other) => {
    if (!RELEASE_TAG_RE.test(other)) return true;
    const parsed = parseReleaseTag(other);
    if (parsed.prerelease) return true;
    for (let i = 0; i < 3; i += 1) {
      if (parsed.core[i] !== target.core[i]) return (parsed.core[i] ?? 0) < (target.core[i] ?? 0);
    }
    return true;
  });
}

function installHeader(release: ReleaseTag): string {
  const { tag, version } = release;
  const raw = `https://raw.githubusercontent.com/${REPO}/main/scripts`;
  const tgz = `https://github.com/${REPO}/releases/download/${tag}/${APP_NAME}-${version}.tgz`;
  return [
    '## Install',
    '',
    '```sh',
    ...(release.prerelease ? [] : [`brew install ifelseboyxx/tap/${APP_NAME}`]),
    `curl -fsSL ${raw}/install.sh | sh -s -- --version ${tag}`,
    `npm install -g ${tgz}`,
    '```',
    '',
    '```powershell',
    `& ([scriptblock]::Create((irm ${raw}/install.ps1))) -Version ${tag}`,
    '```',
    '',
    `Assets: \`${APP_NAME}.mjs\` (standalone, zero runtime dependencies), \`${APP_NAME}-${version}.tgz\`, and \`SHA256SUMS.txt\`.`,
    '',
    "## What's changed",
    '',
    '',
  ].join('\n');
}

function gate(tag: string): string {
  const release = parseReleaseTag(tag);
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version?: unknown };
  if (pkg.version !== release.version) {
    throw new Error(`Tag ${tag} does not match package.json version ${String(pkg.version)}.`);
  }
  extractReleaseNotes(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), tag);
  return String(release.prerelease);
}

function notes(tag: string, outFile: string): string {
  const release = parseReleaseTag(tag);
  const body = extractReleaseNotes(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), tag);
  writeFileSync(outFile, `${installHeader(release)}${body}\n`);
  return outFile;
}

function verifyRef(tag: string, verifiedCommit: string): string {
  const release = parseReleaseTag(tag);
  const res = spawnSync('git', ['ls-remote', '--tags', 'origin'], { cwd: root, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ls-remote failed: ${res.stderr.trim()}`);
  const commit = remoteTagCommit(res.stdout, tag);
  if (commit !== verifiedCommit) {
    throw new Error(`Remote tag ${tag} points to ${commit ?? 'nothing'}, not gate-verified ${verifiedCommit}.`);
  }
  const tags = res.stdout
    .split('\n')
    .map((line) => /refs\/tags\/([^\s^]+)$/.exec(line.trim())?.[1])
    .filter((name): name is string => name !== undefined);
  return `${release.prerelease}|${isHighestStableTag(tag, tags)}`;
}

if (isMainEntry(import.meta.url)) {
  const [command, tag = '', arg = ''] = process.argv.slice(2);
  try {
    if (command === 'gate') process.stdout.write(gate(tag));
    else if (command === 'notes') notes(tag, arg);
    else if (command === 'verify-ref') process.stdout.write(verifyRef(tag, arg));
    else throw new Error('Usage: release-meta.mts gate <tag> | notes <tag> <out> | verify-ref <tag> <commit>');
  } catch (err: unknown) {
    process.stderr.write(`[FAIL] ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
