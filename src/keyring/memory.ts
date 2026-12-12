import type { KeyringBackend, KeyringHealth } from '../types.ts';

export function createMemoryKeyring(
  initialEntries: ReadonlyArray<readonly [string, string, string]> = [],
): KeyringBackend {
  const map = new Map<string, string>();
  const toKey = (service: string, account: string): string => `${service}\0${account}`;

  for (const [service, account, secret] of initialEntries) {
    map.set(toKey(service, account), secret);
  }

  return {
    platform: 'memory',

    get(service: string, account: string): Promise<string | null> {
      return Promise.resolve(map.get(toKey(service, account)) ?? null);
    },

    set(service: string, account: string, secret: string): Promise<void> {
      map.set(toKey(service, account), secret);
      return Promise.resolve();
    },

    delete(service: string, account: string): Promise<boolean> {
      return Promise.resolve(map.delete(toKey(service, account)));
    },

    checkHealth(): Promise<KeyringHealth> {
      return Promise.resolve({
        ok: true,
        backend: 'In-memory keyring (test)',
        detail: `${map.size} stored entries`,
      });
    },
  };
}
