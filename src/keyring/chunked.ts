import { createHash } from 'node:crypto';

import {
  CHUNK_MANIFEST_PREFIX,
  CHUNK_MANIFEST_V2_PREFIX,
  MAX_SINGLE_KEYRING_ITEM_BYTES,
  MAX_VAULT_CHUNKS,
} from '../core/constants.ts';
import type { KeyringBackend } from '../types.ts';
import { MacosKeychainLimitError } from './macos.ts';

type ChunkGeneration = 0 | 1;

interface LegacyChunkManifest {
  readonly version: 1;
  readonly count: number;
  readonly sha256: string;
}

interface GenerationalChunkManifest {
  readonly version: 2;
  readonly gen: ChunkGeneration;
  readonly count: number;
  readonly sha256: string;
}

type ChunkManifest = LegacyChunkManifest | GenerationalChunkManifest;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function legacyChunkKey(profileId: string, chunkIndex: number): string {
  return `${profileId}#chunk.${chunkIndex}`;
}

function genChunkKey(profileId: string, gen: ChunkGeneration, chunkIndex: number): string {
  return `${profileId}#g.${gen}.${chunkIndex}`;
}

function manifestChunkKey(profileId: string, manifest: ChunkManifest, chunkIndex: number): string {
  return manifest.version === 2
    ? genChunkKey(profileId, manifest.gen, chunkIndex)
    : legacyChunkKey(profileId, chunkIndex);
}

function isChunkManifestRaw(raw: string): boolean {
  return raw.startsWith(CHUNK_MANIFEST_V2_PREFIX) || raw.startsWith(CHUNK_MANIFEST_PREFIX);
}

function parseManifest(raw: string): ChunkManifest | null {
  if (raw.startsWith(CHUNK_MANIFEST_V2_PREFIX)) {
    const body = raw.slice(CHUNK_MANIFEST_V2_PREFIX.length);
    const parts = body.split(':');
    if (parts.length !== 3) {
      throw new Error('Corrupt chunked vault manifest.');
    }
    const gen = Number(parts[0]);
    const count = Number(parts[1]);
    const digest = parts[2] ?? '';
    if (
      (gen !== 0 && gen !== 1) ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > MAX_VAULT_CHUNKS ||
      !/^[a-f0-9]{64}$/.test(digest)
    ) {
      throw new Error('Invalid chunked vault manifest parameters.');
    }
    return { version: 2, gen, count, sha256: digest };
  }

  if (raw.startsWith(CHUNK_MANIFEST_PREFIX)) {
    const body = raw.slice(CHUNK_MANIFEST_PREFIX.length);
    const parts = body.split(':');
    if (parts.length !== 2) {
      throw new Error('Corrupt chunked vault manifest.');
    }
    const count = Number(parts[0]);
    const digest = parts[1] ?? '';
    if (!Number.isInteger(count) || count < 1 || count > MAX_VAULT_CHUNKS || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error('Invalid chunked vault manifest parameters.');
    }
    return { version: 1, count, sha256: digest };
  }

  return null;
}

function tryParseExistingManifest(raw: string | null): { manifest: ChunkManifest | null; corrupt: boolean } {
  if (raw === null || !isChunkManifestRaw(raw)) {
    return { manifest: null, corrupt: false };
  }
  try {
    return { manifest: parseManifest(raw), corrupt: false };
  } catch {
    return { manifest: null, corrupt: true };
  }
}

export async function readVaultSecret(
  backend: KeyringBackend,
  vaultService: string,
  profileId: string,
): Promise<string | null> {
  const primary = await backend.get(vaultService, profileId);
  if (primary === null) return null;

  const manifest = parseManifest(primary);
  if (manifest === null) return primary;

  const parts: string[] = [];
  for (let i = 0; i < manifest.count; i += 1) {
    const chunk = await backend.get(vaultService, manifestChunkKey(profileId, manifest, i));
    if (chunk === null) {
      throw new Error(`Missing vault chunk ${i}/${manifest.count} for profile "${profileId}".`);
    }
    parts.push(chunk);
  }

  const decoded = Buffer.from(parts.join(''), 'base64').toString('utf8');
  if (sha256Hex(decoded) !== manifest.sha256) {
    throw new Error(`Integrity check failed for chunked vault profile "${profileId}".`);
  }
  return decoded;
}

async function deleteChunks(
  backend: KeyringBackend,
  vaultService: string,
  accounts: readonly string[],
  bestEffort: boolean,
): Promise<void> {
  if (backend.deleteMany !== undefined) {
    try {
      await backend.deleteMany(vaultService, accounts);
    } catch (err) {
      if (!bestEffort) throw err;
    }
    return;
  }
  for (const account of accounts) {
    try {
      await backend.delete(vaultService, account);
    } catch (err) {
      if (!bestEffort) throw err;
    }
  }
}

function orphanChunkKeys(profileId: string, activeGen: ChunkGeneration | null, activeCount: number): string[] {
  const keys: string[] = [];
  // Sparse orphans may exist beyond the manifest count or after a missing chunk.
  for (const gen of [0, 1] as const) {
    for (let i = activeGen === gen ? activeCount : 0; i < MAX_VAULT_CHUNKS; i += 1) {
      keys.push(genChunkKey(profileId, gen, i));
    }
  }
  for (let i = 0; i < MAX_VAULT_CHUNKS; i += 1) {
    keys.push(legacyChunkKey(profileId, i));
  }
  return keys;
}

export async function writeVaultSecret(
  backend: KeyringBackend,
  vaultService: string,
  profileId: string,
  secret: string,
): Promise<void> {
  const previous = await backend.get(vaultService, profileId);
  const { manifest: prevManifest, corrupt: prevCorrupt } = tryParseExistingManifest(previous);

  if (Buffer.byteLength(secret, 'utf8') <= MAX_SINGLE_KEYRING_ITEM_BYTES) {
    try {
      await backend.set(vaultService, profileId, secret);
      if (prevManifest !== null || prevCorrupt) {
        await deleteChunks(backend, vaultService, orphanChunkKeys(profileId, null, 0), true);
      }
      return;
    } catch (err: unknown) {
      // Non-ASCII or heavily escaped secrets can exceed macOS single-line stdin limits;
      // fall through to base64 chunking so each chunk stays pure printable ASCII.
      if (!(err instanceof MacosKeychainLimitError)) {
        throw err;
      }
    }
  }

  const encoded = Buffer.from(secret, 'utf8').toString('base64');
  const chunks: string[] = [];
  for (let offset = 0; offset < encoded.length; offset += MAX_SINGLE_KEYRING_ITEM_BYTES) {
    chunks.push(encoded.slice(offset, offset + MAX_SINGLE_KEYRING_ITEM_BYTES));
  }
  if (chunks.length > MAX_VAULT_CHUNKS) {
    throw new Error(`Credential payload exceeds maximum supported vault size (${MAX_VAULT_CHUNKS} chunks).`);
  }

  const nextGen: ChunkGeneration = prevManifest?.version === 2 && prevManifest.gen === 0 ? 1 : 0;
  const staged: string[] = [];
  let publishing = false;
  try {
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      if (chunk === undefined) continue;
      const key = genChunkKey(profileId, nextGen, i);
      staged.push(key);
      await backend.set(vaultService, key, chunk);
    }

    const manifestValue = `${CHUNK_MANIFEST_V2_PREFIX}${nextGen}:${chunks.length}:${sha256Hex(secret)}`;
    publishing = true;
    await backend.set(vaultService, profileId, manifestValue);
  } catch (err) {
    // A timeout may arrive after the manifest was committed. Only the old
    // manifest proves the staged generation is still safe to discard.
    if (publishing) {
      const observed = await backend.get(vaultService, profileId).catch(() => undefined);
      if (observed !== previous) throw err;
    }
    await deleteChunks(backend, vaultService, staged, true);
    throw err;
  }

  await deleteChunks(backend, vaultService, orphanChunkKeys(profileId, nextGen, chunks.length), true);
}

export async function deleteVaultSecret(
  backend: KeyringBackend,
  vaultService: string,
  profileId: string,
): Promise<boolean> {
  // A failed cleanup after shrinking to a single item can leave sparse chunks
  // in either generation without a manifest or a first chunk to probe.
  await deleteChunks(backend, vaultService, orphanChunkKeys(profileId, null, 0), false);
  return backend.delete(vaultService, profileId);
}
