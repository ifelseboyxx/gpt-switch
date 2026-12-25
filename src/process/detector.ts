import path from 'node:path';

import { defaultCommandRunner } from '../core/command-runner.ts';
import { readRegularFileSync } from '../core/fs-utils.ts';
import { isRecord, sanitizeDiagnosticText, stripTerminalControlChars } from '../core/guards.ts';
import type { CodexProcessKind, ProcessDetectorOptions, RunningProcessInfo } from '../types.ts';

const MAX_DAEMON_PID_BYTES = 16 * 1024;
const MANAGED_DAEMON_PID_FILES = ['daemon.pid', 'app-server.pid'] as const;
const PROCESS_PROBE_TIMEOUT_MS = 4000;
const STAGING_DAEMON_RELEASE_EXE_RE = /\/app-server-daemon\/releases\/\.staging[^/\r\n]*\//;
const SELF_TOOL_BASENAMES: ReadonlySet<string> = new Set(['gpt-switch', 'gpt-switch.exe']);
const DESKTOP_APP_EXE_RE =
  /^"?(?:\/(?:(?!\s(?:-\S|\/|[^\s/]+=)|\/(?:usr\/)?s?bin\/[^\s/]+\s)[^\r\n])*?\/codex\.app\/contents\/macos\/codex|(?:[A-Za-z]:)?\\(?:(?!\s[A-Za-z]:\\)[^\r\n])*?\\codex\\codex\.exe)(?:"|\s|$)/i;
const CODEX_IDE_EXE_RE =
  /^(\/(?:(?!\s(?:-\S|\/|[^\s/]+=)|\/(?:usr\/)?s?bin\/[^\s/]+\s)[^\r\n])*?\/extensions\/openai\.chatgpt[^/\s\r\n]*\/(?:(?:(?!\s(?:-\S|\/|[^\s/]+=))[^\r\n])*?\/)?codex)(?=\s|$)/i;
const CODEX_APP_RESOURCE_EXE_RE =
  /^(\/(?:(?!\s(?:-\S|\/|[^\s/]+=)|\/(?:usr\/)?s?bin\/[^\s/]+\s)[^\r\n])*?\/codex\.app\/contents\/resources\/(?:(?:(?!\s(?:-\S|\/|[^\s/]+=))[^\r\n])*?\/)?codex)(?=\s|$)/i;
const CODEX_DAEMON_EXE_RE =
  /^(\/(?:(?!\s(?:-\S|\/|[^\s/]+=)|\/(?:usr\/)?s?bin\/[^\s/]+\s)[^\r\n])*?\/app-server-daemon\/(?:(?:(?!\s(?:-\S|\/|[^\s/]+=))[^\r\n])*?\/)?codex)(?=\s|$)/;
const CODEX_CLI_BIN_EXE_RE =
  /^(\/(?:(?!\s(?:-\S|\/|[^\s/]+=)|\/(?:usr\/)?s?bin\/[^\s/]+\s)[^\r\n])*?\/(?:bin|codex)\/(?:[^\s/]+\/)?codex)(?=\s|$)/;
const CODEX_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-c',
  '--config',
  '-C',
  '--cd',
  '-p',
  '--profile',
  '-m',
  '--model',
  '-a',
  '--ask-for-approval',
  '-s',
  '--sandbox',
  '-i',
  '--image',
  '--enable',
  '--disable',
  '--local-provider',
  '--add-dir',
]);

export interface InspectedProcessCommand {
  readonly kind: CodexProcessKind;
  readonly command: string;
  readonly host?: string;
}

function splitCommandLine(commandLine: string): { readonly exe: string; readonly rest: string } {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return { exe: '', rest: '' };
  if (trimmed.startsWith('"')) {
    const closeIdx = trimmed.indexOf('"', 1);
    if (closeIdx > 1) {
      return { exe: trimmed.slice(1, closeIdx), rest: trimmed.slice(closeIdx + 1).trim() };
    }
    return { exe: trimmed.slice(1), rest: '' };
  }
  for (const pattern of [CODEX_IDE_EXE_RE, CODEX_APP_RESOURCE_EXE_RE, CODEX_DAEMON_EXE_RE, CODEX_CLI_BIN_EXE_RE]) {
    const match = pattern.exec(trimmed);
    if (match !== null && match[1] !== undefined) {
      return { exe: match[1], rest: trimmed.slice(match[0].length).trim() };
    }
  }
  const firstSpace = trimmed.search(/\s/);
  if (firstSpace === -1) return { exe: trimmed, rest: '' };
  return { exe: trimmed.slice(0, firstSpace), rest: trimmed.slice(firstSpace).trim() };
}

function detectIdeHost(exePath: string): string | undefined {
  const normalized = exePath.replace(/\\/g, '/').toLowerCase();
  if (normalized.includes('/.cursor/extensions/')) return 'Cursor';
  if (
    normalized.includes('/.vscode/extensions/') ||
    normalized.includes('/.vscode-insiders/extensions/') ||
    normalized.includes('/.vscode-server/extensions/')
  ) {
    return 'VS Code';
  }
  if (normalized.includes('/.windsurf/extensions/')) return 'Windsurf';
  if (normalized.includes('/.antigravity/extensions/')) return 'Antigravity';
  return undefined;
}

function findCodexSubcommand(
  tokens: readonly string[],
): { readonly subcommand: string; readonly rest: readonly string[] } | null {
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === undefined || token.length === 0) {
      i += 1;
      continue;
    }
    if (token === '--') {
      const next = tokens[i + 1];
      return next !== undefined ? { subcommand: next, rest: tokens.slice(i + 2) } : null;
    }
    if (CODEX_VALUE_FLAGS.has(token)) {
      i += 2;
      continue;
    }
    if (token.startsWith('-')) {
      i += 1;
      continue;
    }
    return { subcommand: token, rest: tokens.slice(i + 1) };
  }
  return null;
}

function readManagedDaemonPids(codexHome: string): ReadonlySet<number> {
  const pids = new Set<number>();
  for (const fileName of MANAGED_DAEMON_PID_FILES) {
    const raw = readRegularFileSync(path.join(codexHome, 'app-server-daemon', fileName), MAX_DAEMON_PID_BYTES);
    if (raw === null) continue;
    let record: unknown;
    try {
      record = JSON.parse(raw);
    } catch {
      throw new Error(`Invalid Codex ${fileName} JSON.`);
    }
    const pid = isRecord(record) ? record.pid : null;
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
      throw new Error(`Invalid PID in Codex ${fileName}.`);
    }
    pids.add(pid);
  }
  return pids;
}

export function inspectProcessCommand(commandLine: string): InspectedProcessCommand | null {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return null;

  const desktopMatch = DESKTOP_APP_EXE_RE.exec(trimmed);
  if (desktopMatch !== null) {
    return {
      kind: 'codex-app',
      command: stripTerminalControlChars(desktopMatch[0].trim().replace(/^"|"$/g, '')),
    };
  }

  const { exe, rest } = splitCommandLine(trimmed);
  const rawBaseName = path.basename(exe.replace(/\\/g, '/'));
  const baseNameLower = rawBaseName.toLowerCase();
  if (SELF_TOOL_BASENAMES.has(baseNameLower)) {
    return null;
  }

  const command = stripTerminalControlChars(exe);
  if (CODEX_IDE_EXE_RE.test(exe)) {
    const host = detectIdeHost(exe);
    return { kind: 'codex-ide', command, ...(host !== undefined ? { host } : {}) };
  }

  if (CODEX_APP_RESOURCE_EXE_RE.test(exe) || rawBaseName === 'Codex.exe') {
    return { kind: 'codex-app', command };
  }

  if (rawBaseName === 'codex' || rawBaseName === 'codex.exe') {
    if (STAGING_DAEMON_RELEASE_EXE_RE.test(exe.replace(/\\/g, '/'))) {
      return null;
    }
    const tokens = rest.length > 0 ? rest.split(/\s+/) : [];
    const parsed = findCodexSubcommand(tokens);
    if (parsed !== null && parsed.subcommand === 'app-server') {
      if (parsed.rest[0] === 'daemon') return null;
      if (parsed.rest.includes('--managed-daemon')) {
        return { kind: 'codex-daemon', command };
      }
    }
    return { kind: 'codex-cli', command };
  }
  return null;
}

export function classifyProcessCommand(commandLine: string): CodexProcessKind | null {
  return inspectProcessCommand(commandLine)?.kind ?? null;
}

const POSIX_PS_WITH_LSTART_RE =
  /^(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/;

export function parsePosixPsOutput(stdout: string, selfPid: number = process.pid): RunningProcessInfo[] {
  const results: RunningProcessInfo[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const withStart = POSIX_PS_WITH_LSTART_RE.exec(line);
    const plain = withStart === null ? /^(\d+)\s+(.+)$/.exec(line) : null;
    const pid = Number(withStart?.[1] ?? plain?.[1]);
    const startedAt = withStart !== null ? (withStart[2]?.replace(/\s+/g, ' ').trim() ?? undefined) : undefined;
    const rawCommand = (withStart?.[3] ?? plain?.[2] ?? '').trim();
    if (!Number.isInteger(pid) || pid <= 0 || pid === selfPid || rawCommand.length === 0) continue;
    const inspected = inspectProcessCommand(rawCommand);
    if (inspected !== null) {
      results.push({
        pid,
        kind: inspected.kind,
        command: inspected.command,
        ...(inspected.host !== undefined ? { host: inspected.host } : {}),
        ...(startedAt !== undefined ? { startedAt } : {}),
      });
    }
  }
  return results;
}

export function parseWindowsTasklistOutput(stdout: string, selfPid: number = process.pid): RunningProcessInfo[] {
  const results: RunningProcessInfo[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('"')) continue;
    const cols = line.split('","').map((col) => col.replace(/^"|"$/g, ''));
    const imageName = cols[0] ?? '';
    const pid = Number(cols[1]);
    if (!Number.isInteger(pid) || pid <= 0 || pid === selfPid) continue;
    const kind = classifyProcessCommand(imageName);
    if (kind !== null) {
      results.push({ pid, kind, command: imageName });
    }
  }
  return results;
}

export async function detectRunningCodexProcesses(
  options: ProcessDetectorOptions = {},
): Promise<readonly RunningProcessInfo[]> {
  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const selfPid = options.selfPid ?? process.pid;
  const timeoutMs = Math.max(1, options.timeoutMs ?? PROCESS_PROBE_TIMEOUT_MS);

  if (platform === 'win32') {
    const res = await runCommand('tasklist', ['/FO', 'CSV', '/NH'], { timeoutMs });
    if (res.code !== 0) {
      const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
      throw new Error(`Windows process probe failed (tasklist): ${detail}`);
    }
    return parseWindowsTasklistOutput(res.stdout, selfPid);
  }

  const res = await runCommand('ps', ['-axo', 'pid=,lstart=,command='], {
    timeoutMs,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
  });
  if (res.code !== 0) {
    const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
    throw new Error(`POSIX process probe failed (ps): ${detail}`);
  }
  const processes = parsePosixPsOutput(res.stdout, selfPid);
  if (options.codexHome === undefined || !processes.some((p) => p.kind === 'codex-daemon')) return processes;
  const pids = readManagedDaemonPids(options.codexHome);
  return processes.filter((p) => p.kind !== 'codex-daemon' || pids.has(p.pid));
}
