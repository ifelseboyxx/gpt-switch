import { MACOS_KEYCHAIN_ENV } from '../core/constants.ts';
import { nonEmptyStr } from '../core/guards.ts';
import type { KeyringBackend, PlatformKeyringOptions } from '../types.ts';
import { createLinuxKeyring } from './linux.ts';
import { createMacosKeyring } from './macos.ts';
import { createWindowsKeyring } from './windows.ts';

export function createPlatformKeyring(options: PlatformKeyringOptions = {}): KeyringBackend {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (platform === 'darwin') {
    return createMacosKeyring({
      runCommand: options.runCommand,
      keychainPath: nonEmptyStr(env[MACOS_KEYCHAIN_ENV]),
    });
  }
  if (platform === 'linux') {
    return createLinuxKeyring({ runCommand: options.runCommand });
  }
  if (platform === 'win32') {
    return createWindowsKeyring({ runCommand: options.runCommand });
  }
  throw new Error(`Unsupported operating system platform for keyring access: ${platform}`);
}

export { defaultCommandRunner } from '../core/command-runner.ts';
export { deleteVaultSecret, readVaultSecret, writeVaultSecret } from './chunked.ts';
export { createLinuxKeyring } from './linux.ts';
export { createMacosKeyring, MACOS_INTERACTIVE_MAX_LINE_BYTES, MacosKeychainLimitError } from './macos.ts';
export { createMemoryKeyring } from './memory.ts';
export { createWindowsKeyring } from './windows.ts';
