import path from 'node:path';

import { defaultCommandRunner } from '../core/command-runner.ts';
import { sanitizeDiagnosticText, stripTerminalControlChars } from '../core/guards.ts';
import type { CodexProcessKind, ProcessDetectorOptions, RunningProcessInfo } from '../types.ts';

const PROCESS_PROBE_TIMEOUT_MS = 4000;
const SELF_TOOL_BASENAMES: ReadonlySet<string> = new Set(['gpt-switch', 'gpt-switch.exe']);
const DESKTOP_APP_EXE_RE =
  /^"?(?:\/(?:(?!\s\/)[^\r\n])*?\/codex\.app\/contents\/macos\/codex|(?:[A-Za-z]:)?\\(?:(?!\s[A-Za-z]:\\)[^\r\n])*?\\codex\\codex\.exe)(?:"|\s|$)/i;

function extractExecutableToken(commandLine: string): string {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.startsWith('"')) {
    const closeIdx = trimmed.indexOf('"', 1);
    return closeIdx > 1 ? trimmed.slice(1, closeIdx) : trimmed.slice(1);
  }
  const firstSpace = trimmed.search(/\s/);
  return firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
}

export function classifyProcessCommand(commandLine: string): CodexProcessKind | null {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return null;

  const exeToken = extractExecutableToken(trimmed);
  const rawBaseName = path.basename(exeToken.replace(/\\/g, '/'));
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
    return 'codex-cli';
  }
  return null;
}

function extractCommandIdentity(commandLine: string): string {
  const trimmed = commandLine.trim();
  const desktopMatch = DESKTOP_APP_EXE_RE.exec(trimmed);
  if (desktopMatch !== null) {
    return stripTerminalControlChars(desktopMatch[0].trim().replace(/^"|"$/g, ''));
  }
  return stripTerminalControlChars(extractExecutableToken(trimmed));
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
  return parsePosixPsOutput(res.stdout, selfPid);
}
