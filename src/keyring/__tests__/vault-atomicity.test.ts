import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CHUNK_MANIFEST_V2_PREFIX,
  MAX_SINGLE_KEYRING_ITEM_BYTES,
  MAX_VAULT_CHUNKS,
  VAULT_KEYRING_SERVICE as VAULT,
} from '../../core/constants.ts';
import type { KeyringBackend } from '../../types.ts';
import { readVaultSecret, writeVaultSecret } from '../chunked.ts';
import { createMemoryKeyring } from '../memory.ts';

const PROFILE = 'vault-atomicity';
const BYTES_PER_CHUNK = (MAX_SINGLE_KEYRING_ITEM_BYTES / 4) * 3;
const SHAPES = ['inline', 2, 3, MAX_VAULT_CHUNKS] as const;
type Shape = (typeof SHAPES)[number];
type Initial = { kind: 'empty' | 'inline' } | { kind: 'chunked'; generation: 0 | 1; chunks: Exclude<Shape, 'inline'> };
type Fault = { step: number; timing: 'before' | 'after'; blockReadback: boolean };

function* initialStates(): Generator<Initial> {
  yield { kind: 'empty' };
  yield { kind: 'inline' };
  for (const chunks of SHAPES) {
    if (chunks === 'inline') continue;
    yield { kind: 'chunked', generation: 0, chunks };
    yield { kind: 'chunked', generation: 1, chunks };
  }
}

function payload(shape: Shape, character: string): string {
  if (shape === 'inline') return character.repeat(MAX_SINGLE_KEYRING_ITEM_BYTES);
  return Array.from({ length: shape }, (_, index) => String(index).padEnd(BYTES_PER_CHUNK, character)).join('');
}

async function seed(base: KeyringBackend, initial: Initial): Promise<string | null> {
  if (initial.kind === 'empty') return null;
  const previous = payload(initial.kind === 'chunked' ? initial.chunks : 'inline', 'A');
  if (initial.kind === 'chunked' && initial.generation === 1) {
    await writeVaultSecret(base, VAULT, PROFILE, payload(initial.chunks, 'C'));
  }
  await writeVaultSecret(base, VAULT, PROFILE, previous);
  if (initial.kind === 'chunked') {
    const prefix = `${CHUNK_MANIFEST_V2_PREFIX}${initial.generation}:${initial.chunks}:`;
    assert.ok((await base.get(VAULT, PROFILE))?.startsWith(prefix), 'Unexpected initial vault layout');
  }
  return previous;
}

async function checkTrace(initial: Initial, shape: Shape, fault: Fault | null): Promise<string[]> {
  const base = createMemoryKeyring();
  const previous = await seed(base, initial);
  const next = payload(shape, 'B');
  const writes: string[] = [];
  const timeout = new Error('Injected set timeout');
  let published = false;
  let timedOut = false;
  let violation: string | undefined;

  async function observe(operation: string): Promise<void> {
    // Cleanup may swallow backend exceptions. Keep the first counterexample outside the writer.
    const visible = await readVaultSecret(base, VAULT, PROFILE).catch(() => undefined);
    if (visible === (published ? next : previous)) return;
    const result = visible === undefined ? 'unreadable' : 'unexpected value';
    violation ??= `${operation} left ${result}, expected ${published ? 'new' : 'previous'} value`;
  }

  const backend: KeyringBackend = {
    ...base,
    get(service, account) {
      if (timedOut && fault?.blockReadback) return Promise.reject(new Error('Readback unavailable'));
      return base.get(service, account);
    },
    async set(service, account, value) {
      const timing = fault?.step === writes.length ? fault.timing : null;
      writes.push(account);
      if (timing !== 'before') {
        await base.set(service, account, value);
        if (account === PROFILE) published = true;
        await observe(`set ${account}`);
      }
      if (timing !== null) {
        timedOut = true;
        throw timeout;
      }
    },
    async delete(service, account) {
      const deleted = await base.delete(service, account);
      if (deleted) await observe(`delete ${account}`);
      return deleted;
    },
  };

  await observe('seed');
  const write = writeVaultSecret(backend, VAULT, PROFILE, next);
  if (fault === null) {
    await write;
    assert.ok(published, 'Write completed without publishing the primary item');
  } else {
    await assert.rejects(write, (error: unknown) => error === timeout);
  }
  await observe('exit');
  if (violation !== undefined) {
    assert.fail(`${JSON.stringify({ initial, shape, fault, writes })} ${violation}`);
  }
  return writes;
}

function* faults(writes: readonly string[]): Generator<Fault> {
  for (const [step, account] of writes.entries()) {
    for (const timing of ['before', 'after'] as const) {
      yield { step, timing, blockReadback: false };
      if (account === PROFILE && writes.length > 1) yield { step, timing, blockReadback: true };
    }
  }
}

void test('vault reads switch from the previous value to the complete new value at publication', async (context) => {
  let traces = 0;
  for (const initial of initialStates()) {
    for (const shape of SHAPES) {
      const writes = await checkTrace(initial, shape, null);
      traces += 1;
      for (const fault of faults(writes)) {
        await checkTrace(initial, shape, fault);
        traces += 1;
      }
    }
  }
  context.diagnostic(`Checked ${traces} vault write traces`);
});
