import path from 'node:path';

import { defaultCommandRunner } from '../core/command-runner.ts';
import { readRegularFileSync } from '../core/fs-utils.ts';
import { isRecord, sanitizeDiagnosticText, stripTerminalControlChars } from '../core/guards.ts';
import type { CodexProcessKind, ProcessDetectorOptions, RunningProcessInfo } from '../types.ts';

const MAX_DAEMON_PID_BYTES = 16 * 1024;
const PROCESS_PROBE_TIMEOUT_MS = 4000;
const SELF_TOOL_BASENAMES: ReadonlySet<string> = new Set(['gpt-switch', 'gpt-switch.exe']);
const DESKTOP_APP_EXE_RE =
  /^"?(?:\/(?:(?!\s\/)[^\r\n])*?\/codex\.app\/contents\/macos\/codex|(?:[A-Za-z]:)?\\(?:(?!\s[A-Za-z]:\\)[^\r\n])*?\\codex\\codex\.exe)(?:"|\s|$)/i;
const CODEX_DAEMON_EXE_RE =
  /^(\/(?:(?!\s(?:-|\/)|\S+=)[^\r\n])*?\/app-server-daemon\/[^\s\r\n]*\/codex)(?=\s+app-server(?:\s|$))/;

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
  const daemonMatch = CODEX_DAEMON_EXE_RE.exec(trimmed);
  if (daemonMatch !== null && daemonMatch[1] !== undefined) {
    return { exe: daemonMatch[1], rest: trimmed.slice(daemonMatch[0].length).trim() };
  }
  const firstSpace = trimmed.search(/\s/);
  if (firstSpace === -1) return { exe: trimmed, rest: '' };
  return { exe: trimmed.slice(0, firstSpace), rest: trimmed.slice(firstSpace).trim() };
}

function readManagedDaemonPid(codexHome: string): number | null {
  const raw = readRegularFileSync(path.join(codexHome, 'app-server-daemon', 'daemon.pid'), MAX_DAEMON_PID_BYTES);
  if (raw === null) return null;
  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch {
    throw new Error('Invalid Codex daemon.pid JSON.');
  }
  const pid = isRecord(record) ? record.pid : null;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error('Invalid PID in Codex daemon.pid.');
  }
  return pid;
}

export function classifyProcessCommand(commandLine: string): CodexProcessKind | null {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return null;

  const { exe, rest } = splitCommandLine(trimmed);
  const rawBaseName = path.basename(exe.replace(/\\/g, '/'));
  const baseNameLower = rawBaseName.toLowerCase();
  if (SELF_TOOL_BASENAMES.has(baseNameLower)) {
    return null;
  }

  if (DESKTOP_APP_EXE_RE.test(trimmed)) {
    return 'codex-app';
  }

  if (rawBaseName === 'Codex.exe') {
    return 'codex-app';
  }
  if (rawBaseName === 'codex' || rawBaseName === 'codex.exe') {
    const args = rest.split(/\s+/);
    if (args[0] !== 'app-server') return 'codex-cli';
    if (args[1] === 'daemon') return null;
    return args.includes('--managed-daemon') ? 'codex-daemon' : 'codex-cli';
  }
  return null;
}

function extractCommandIdentity(commandLine: string): string {
  const trimmed = commandLine.trim();
  const desktopMatch = DESKTOP_APP_EXE_RE.exec(trimmed);
  if (desktopMatch !== null) {
    return stripTerminalControlChars(desktopMatch[0].trim().replace(/^"|"$/g, ''));
  }
  return stripTerminalControlChars(splitCommandLine(trimmed).exe);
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
    const kind = classifyProcessCommand(rawCommand);
    if (kind !== null) {
      results.push({
        pid,
        kind,
        command: extractCommandIdentity(rawCommand),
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
  const pid = readManagedDaemonPid(options.codexHome);
  return processes.filter((p) => p.kind !== 'codex-daemon' || p.pid === pid);
}
