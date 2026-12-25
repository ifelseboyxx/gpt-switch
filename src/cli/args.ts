import { APP_NAME } from '../core/constants.ts';
import { normalizeAlias } from '../core/guards.ts';
import type { CliCommand, CliLocale, ParsedCliArgs } from '../types.ts';
import { normalizeCliLocale } from './i18n.ts';

function parseLangValue(raw: string): CliLocale {
  const locale = normalizeCliLocale(raw);
  if (locale === null) {
    throw new Error(`Unsupported language "${raw}". Supported values: en, zh.`);
  }
  return locale;
}

const COMMAND_ALIASES: Readonly<Record<string, CliCommand>> = {
  list: 'list',
  ls: 'list',
  current: 'current',
  whoami: 'current',
  status: 'current',
  save: 'save',
  add: 'add',
  use: 'use',
  switch: 'use',
  rename: 'rename',
  mv: 'rename',
  remove: 'remove',
  rm: 'remove',
  delete: 'remove',
  logout: 'logout',
  quota: 'quota',
  usage: 'quota',
  doctor: 'doctor',
  help: 'help',
  version: 'version',
};

function readValueFlag(
  argv: readonly string[],
  index: number,
  shortFlag: string,
  longFlag: string,
): { readonly value: string; readonly nextIndex: number } | null {
  const token = argv[index];
  if (token === undefined) return null;
  if (token === shortFlag || token === longFlag) {
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('-')) {
      throw new Error(`Flag "${token}" requires a value.`);
    }
    return { value: next, nextIndex: index + 1 };
  }
  const eqPrefix = `${longFlag}=`;
  if (token.startsWith(eqPrefix)) {
    const value = token.slice(eqPrefix.length);
    if (value.length === 0) throw new Error(`Flag "${eqPrefix}" requires a non-empty value.`);
    return { value, nextIndex: index };
  }
  return null;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let command: CliCommand | null = null;
  const positionals: string[] = [];
  let json = false;
  let force = false;
  let discardUnsaved = false;
  let restartApp = false;
  let restartDaemon = false;
  let noRestartDaemon = false;
  let logout = false;
  let quota = false;
  let noColor = false;
  let alias: string | undefined;
  let lang: CliLocale | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;

    if (token === '--') {
      for (let j = i + 1; j < argv.length; j += 1) {
        const rest = argv[j];
        if (rest !== undefined) positionals.push(rest);
      }
      break;
    }

    if (token === '-h' || token === '--help') {
      command = 'help';
      continue;
    }
    if (token === '-v' || token === '--version') {
      command = 'version';
      continue;
    }
    if (token === '--json') {
      json = true;
      continue;
    }
    if (token === '-f' || token === '--force') {
      force = true;
      continue;
    }
    if (token === '--discard-unsaved') {
      discardUnsaved = true;
      continue;
    }
    if (token === '--restart-app') {
      restartApp = true;
      continue;
    }
    if (token === '--restart-daemon') {
      restartDaemon = true;
      continue;
    }
    if (token === '--no-restart-daemon') {
      noRestartDaemon = true;
      continue;
    }
    if (token === '--logout') {
      logout = true;
      continue;
    }
    if (token === '--quota') {
      quota = true;
      continue;
    }
    if (token === '--no-color') {
      noColor = true;
      continue;
    }
    const aliasFlag = readValueFlag(argv, i, '-a', '--alias');
    if (aliasFlag !== null) {
      if (alias !== undefined) throw new Error('Specify the account alias only once.');
      alias = aliasFlag.value;
      i = aliasFlag.nextIndex;
      continue;
    }
    const langFlag = readValueFlag(argv, i, '-l', '--lang');
    if (langFlag !== null) {
      lang = parseLangValue(langFlag.value);
      i = langFlag.nextIndex;
      continue;
    }
    if (token === '-' && command === null) {
      command = 'use';
      positionals.push('-');
      continue;
    }
    if (token === '-' && command === 'use') {
      positionals.push('-');
      continue;
    }
    if (token.startsWith('-')) {
      throw new Error(`Unknown flag: ${token}. Run "${APP_NAME} --help" for usage.`);
    }

    if (command === null) {
      const key = token.toLowerCase();
      const resolved = Object.hasOwn(COMMAND_ALIASES, key) ? COMMAND_ALIASES[key] : undefined;
      if (resolved === undefined) {
        throw new Error(`Unknown command: ${token}. Run "${APP_NAME} --help" for usage.`);
      }
      command = resolved;
    } else {
      positionals.push(token);
    }
  }

  command ??= 'tui';
  if (command !== 'help' && command !== 'version') {
    if (restartDaemon && noRestartDaemon) {
      throw new Error('Cannot combine --restart-daemon and --no-restart-daemon.');
    }
    const acceptsAlias = command === 'save' || command === 'add';
    const acceptsSessionFlags = command === 'add' || command === 'use' || command === 'logout';
    const acceptsDaemonFlags = acceptsSessionFlags || (command === 'remove' && logout);
    const acceptsTarget = command === 'use' || command === 'remove' || (acceptsAlias && alias === undefined);
    const maxArgs = command === 'rename' ? 2 : acceptsTarget ? 1 : 0;
    if (positionals.length > maxArgs) {
      throw new Error(`Too many arguments for "${command}". Run "${APP_NAME} --help" for usage.`);
    }
    if (!acceptsAlias && alias !== undefined) throw new Error('--alias requires save or add.');
    if (command !== 'remove' && logout) throw new Error('--logout requires remove.');
    if (!acceptsSessionFlags && discardUnsaved) throw new Error('--discard-unsaved requires use, add or logout.');
    if (!acceptsSessionFlags && command !== 'remove' && force)
      throw new Error('--force requires use, add, logout or remove.');
    if (command !== 'use' && restartApp) throw new Error('--restart-app requires use.');
    if (!acceptsDaemonFlags && restartDaemon)
      throw new Error('--restart-daemon requires use, logout, add or remove --logout.');
    if (!acceptsDaemonFlags && noRestartDaemon)
      throw new Error('--no-restart-daemon requires use, logout, add or remove --logout.');
    if (command !== 'use' && command !== 'current' && quota) throw new Error('--quota requires current or use.');
    const addAlias = alias ?? positionals[0];
    if (command === 'add' && addAlias !== undefined) normalizeAlias(addAlias);
  }

  return {
    command,
    positionals,
    json,
    force,
    discardUnsaved,
    restartApp,
    restartDaemon,
    noRestartDaemon,
    logout,
    quota,
    noColor,
    alias,
    lang,
  };
}
