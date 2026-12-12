import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { APP_NAME } from '../src/core/constants.ts';
import { resolvePnpmSpawnSpec } from './lib/pnpm-spawn.mts';
import { FORMULA_ASSET_NAME, readExpectedFormula, sha256File } from './sync-formula.mts';

const root = path.resolve(import.meta.dirname, '..');
const { version, sha256 } = readExpectedFormula(root);
const out = path.join(root, 'release', `v${version}`);
const tarball = `${APP_NAME}-${version}.tgz`;
mkdirSync(out, { recursive: true });
const pack = resolvePnpmSpawnSpec(['pack', '--pack-destination', out]);
execFileSync(pack.command, pack.args, { cwd: root, stdio: 'inherit' });

const cli = path.join(out, FORMULA_ASSET_NAME);
copyFileSync(path.join(root, 'dist', 'cli.mjs'), cli);
if (sha256File(cli) !== sha256) throw new Error('Release artifact differs from the verified CLI.');
const sums = `${sha256}  ${FORMULA_ASSET_NAME}\n${sha256File(path.join(out, tarball))}  ${tarball}\n`;
writeFileSync(path.join(out, 'SHA256SUMS.txt'), sums);
process.stdout.write(`[OK] Prepared ${out}\n${sums}`);
