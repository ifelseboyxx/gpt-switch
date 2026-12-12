import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  classifyProcessCommand,
  detectRunningCodexProcesses,
  parsePosixPsOutput,
  parseWindowsTasklistOutput,
} from '../detector.ts';
import { restartDesktopAppGracefully } from '../restart.ts';

void describe('process detector', () => {
  void it('classifies codex CLI and Codex desktop app while excluding gpt-switch and unrelated tools', () => {
    assert.equal(classifyProcessCommand('/opt/homebrew/bin/codex --model o3'), 'codex-cli');
    assert.equal(classifyProcessCommand('codex'), 'codex-cli');
    assert.equal(classifyProcessCommand('codex.exe'), 'codex-cli');
    assert.equal(classifyProcessCommand('/Applications/Codex.app/Contents/MacOS/Codex'), 'codex-app');
    assert.equal(classifyProcessCommand('Codex.exe'), 'codex-app');
    assert.equal(classifyProcessCommand('C:\\Program Files\\Codex\\Codex.exe'), 'codex-app');

    // Do not exclude codex when CLI arguments mention gpt-switch.
    assert.equal(classifyProcessCommand('/opt/homebrew/bin/codex --cwd /Users/dev/gpt-switch'), 'codex-cli');

    // Exclude gpt-switch and wrappers.
    assert.equal(classifyProcessCommand('/usr/local/bin/gpt-switch use work'), null);
    assert.equal(classifyProcessCommand('gpt-switch.exe'), null);
    assert.equal(classifyProcessCommand('node /Users/dev/gpt-switch/dist/cli.mjs list'), null);
    assert.equal(classifyProcessCommand('node /Applications/Codex.app/Contents/MacOS/Codex'), null);
    assert.equal(classifyProcessCommand('/Applications/CodexSwitcher.app/Contents/MacOS/applet'), null);
    assert.equal(classifyProcessCommand('codex-mcp-server'), null);
  });

  void it('parses POSIX ps output with lstart, strips CLI args, and excludes self PID', async () => {
    let observedArgs: readonly string[] = [];
    let observedEnv: NodeJS.ProcessEnv | undefined;

    const procs = await detectRunningCodexProcesses({
      platform: 'darwin',
      selfPid: 400,
      runCommand: (_cmd, args, opts) => {
        observedArgs = args;
        observedEnv = opts?.env;
        return Promise.resolve({
          code: 0,
          stdout: [
            '  100 Tue Dec  8 10:15:22 2026 /opt/homebrew/bin/codex --secret-arg=123',
            '  200 Tue Dec  8 10:16:00 2026 /Applications/Codex.app/Contents/MacOS/Codex',
            '  300 Tue Dec  8 10:16:10 2026 node /tmp/gpt-switch/dist/cli.mjs use work',
            '  400 Tue Dec  8 10:16:12 2026 codex',
          ].join('\n'),
          stderr: '',
        });
      },
    });

    assert.deepEqual(observedArgs, ['-axo', 'pid=,lstart=,command=']);
    assert.equal(observedEnv?.LC_ALL, 'C');
    assert.deepEqual(
      procs.map((p) => [p.pid, p.kind, p.startedAt]),
      [
        [100, 'codex-cli', 'Tue Dec 8 10:15:22 2026'],
        [200, 'codex-app', 'Tue Dec 8 10:16:00 2026'],
      ],
    );
    assert.equal(procs[0]?.command.includes('--secret-arg'), false);
    assert.equal(parsePosixPsOutput('  500 /usr/bin/codex\n', 500).length, 0);
  });

  void it('parses Windows tasklist CSV distinguishing codex.exe vs Codex.exe', () => {
    const sample = [
      '"codex.exe","1024","Console","1","45,000 K"',
      '"Codex.exe","2048","Console","1","120,000 K"',
      '"gpt-switch.exe","3072","Console","1","22,000 K"',
    ].join('\r\n');

    const procs = parseWindowsTasklistOutput(sample, 9999);
    assert.deepEqual(
      procs.map((p) => [p.pid, p.kind]),
      [
        [1024, 'codex-cli'],
        [2048, 'codex-app'],
      ],
    );
  });

  void it('restarts Codex gracefully on macOS via osascript and open -a Codex', async () => {
    const commands: Array<{ cmd: string; args: readonly string[] }> = [];
    const res = await restartDesktopAppGracefully(
      [{ pid: 200, kind: 'codex-app', command: '/Applications/Codex.app/Contents/MacOS/Codex' }],
      {
        platform: 'darwin',
        waitMs: 200,
        detectProcesses: () => Promise.resolve([]),
        runCommand: (cmd, args) => {
          commands.push({ cmd, args });
          return Promise.resolve({ code: 0, stdout: '', stderr: '' });
        },
      },
    );

    assert.equal(res.restarted, true);
    assert.deepEqual(commands, [
      { cmd: 'osascript', args: ['-e', 'tell application "Codex" to quit'] },
      { cmd: 'open', args: ['-a', 'Codex'] },
    ]);
  });

  void it('uses CloseMainWindow on Windows for verified PIDs only and skips reused PIDs', async () => {
    const psCommands: string[] = [];
    const runCommand = (cmd: string, args: readonly string[]) => {
      if (cmd === 'powershell.exe') {
        psCommands.push(args.join(' '));
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    let checks = 0;
    const okRes = await restartDesktopAppGracefully(
      [{ pid: 2048, kind: 'codex-app', command: 'Codex.exe', startedAt: '2026-12-08T10:00:00Z' }],
      {
        platform: 'win32',
        waitMs: 120,
        runCommand,
        detectProcesses: () => {
          checks += 1;
          if (checks === 1) {
            return Promise.resolve([
              { pid: 2048, kind: 'codex-app', command: 'Codex.exe', startedAt: '2026-12-08T10:00:00Z' },
            ]);
          }
          return Promise.resolve([]);
        },
      },
    );
    assert.equal(okRes.restarted, false);
    assert.equal(psCommands.length, 1);
    assert.equal(psCommands[0]?.includes('CloseMainWindow()'), true);
    assert.equal(psCommands[0]?.includes('-Id 2048'), true);

    // Reused PID with mismatched startedAt must not be signalled.
    psCommands.length = 0;
    let mismatchChecks = 0;
    await restartDesktopAppGracefully(
      [{ pid: 2048, kind: 'codex-app', command: 'Codex.exe', startedAt: '2026-12-08T10:00:00Z' }],
      {
        platform: 'win32',
        waitMs: 120,
        runCommand,
        detectProcesses: () => {
          mismatchChecks += 1;
          if (mismatchChecks === 1) {
            return Promise.resolve([
              { pid: 2048, kind: 'codex-app', command: 'Codex.exe', startedAt: '2026-12-08T11:30:00Z' },
            ]);
          }
          return Promise.resolve([]);
        },
      },
    );
    assert.deepEqual(psCommands, []);
  });

  void it('skips restart when only codex-cli processes are running', async () => {
    const res = await restartDesktopAppGracefully([{ pid: 100, kind: 'codex-cli', command: '/usr/bin/codex' }], {
      platform: 'darwin',
    });
    assert.equal(res.restarted, false);
    assert.match(res.reason, /not running/i);
  });
});
