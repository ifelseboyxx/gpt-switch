import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  classifyProcessCommand,
  detectRunningCodexProcesses,
  inspectProcessCommand,
  parsePosixPsOutput,
  parseWindowsTasklistOutput,
} from '../detector.ts';
import { analyzeRunningProcesses, formatProcessIdentifier } from '../policy.ts';
import {
  relaunchDesktopApp,
  restartCodexDaemon,
  restartDesktopAppGracefully,
  startCodexDaemon,
  stopCodexDaemon,
  stopDesktopAppGracefully,
} from '../restart.ts';

void describe('process detector', () => {
  void it('classifies codex CLI and Codex desktop app while excluding gpt-switch and unrelated tools', () => {
    assert.equal(classifyProcessCommand('/opt/homebrew/bin/codex --model o3'), 'codex-cli');
    assert.equal(classifyProcessCommand('codex'), 'codex-cli');
    assert.equal(classifyProcessCommand('codex.exe'), 'codex-cli');
    assert.equal(classifyProcessCommand('/Applications/Codex.app/Contents/MacOS/Codex'), 'codex-app');
    assert.equal(classifyProcessCommand('Codex.exe'), 'codex-app');
    assert.equal(classifyProcessCommand('C:\\Program Files\\Codex\\Codex.exe'), 'codex-app');

    assert.equal(classifyProcessCommand('/opt/homebrew/bin/codex --cwd /Users/dev/gpt-switch'), 'codex-cli');

    assert.equal(classifyProcessCommand('/usr/local/bin/gpt-switch use work'), null);
    assert.equal(classifyProcessCommand('gpt-switch.exe'), null);
    assert.equal(classifyProcessCommand('node /Users/dev/gpt-switch/dist/cli.mjs list'), null);
    assert.equal(classifyProcessCommand('node /Applications/Codex.app/Contents/MacOS/Codex'), null);
    assert.equal(classifyProcessCommand('/Applications/CodexSwitcher.app/Contents/MacOS/applet'), null);
    assert.equal(classifyProcessCommand('codex-mcp-server'), null);
  });

  void it('classifies Codex managed app-server daemon separately and ignores daemon updater helpers', () => {
    assert.equal(
      classifyProcessCommand(
        '/Users/dev/.codex/packages/app-server-daemon/releases/0.177.3-aarch64-apple-darwin/bin/codex app-server --listen unix:// --analytics-default-enabled --managed-daemon',
      ),
      'codex-daemon',
    );
    assert.equal(
      classifyProcessCommand(
        '/Users/Jane Doe/.codex/packages/app-server-daemon/releases/0.177.3-aarch64-apple-darwin/bin/codex app-server --listen unix:// --managed-daemon',
      ),
      'codex-daemon',
    );
    assert.equal(
      classifyProcessCommand('/opt/homebrew/bin/codex app-server --listen unix:// --managed-daemon'),
      'codex-daemon',
    );
    assert.equal(
      classifyProcessCommand(
        '/Users/dev/.codex/packages/app-server-daemon/releases/0.177.3-aarch64-apple-darwin/bin/codex app-server daemon pid-update-loop',
      ),
      null,
    );
    assert.equal(classifyProcessCommand('/opt/homebrew/bin/codex app-server daemon version'), null);
    assert.equal(classifyProcessCommand('/opt/homebrew/bin/codex app-server --listen stdio://'), 'codex-cli');
    assert.equal(
      classifyProcessCommand(
        '/Users/dev/.codex/packages/app-server-daemon/releases/0.177.3/bin/helper --target /tmp/codex',
      ),
      null,
    );
    assert.equal(
      classifyProcessCommand(
        '/usr/bin/env CODEX_BIN=/Users/dev/.codex/packages/app-server-daemon/releases/0.177.3/bin/codex app-server',
      ),
      null,
    );
    const cwdArgProc = parsePosixPsOutput(
      '  404 Sun Dec 13 00:20:00 2026 /opt/homebrew/bin/codex --cwd=/Users/dev/.codex/packages/app-server-daemon/x/codex\n',
      999,
    );
    assert.deepEqual(
      cwdArgProc.map((p) => [p.kind, p.command]),
      [['codex-cli', '/opt/homebrew/bin/codex']],
    );
  });

  void it('strips daemon CLI arguments and filters pid-update-loop in POSIX ps parsing', () => {
    const procs = parsePosixPsOutput(
      [
        '  101 Sat Dec 12 09:17:41 2026 /Users/dev/.codex/packages/app-server-daemon/releases/0.177.3/bin/codex app-server daemon pid-update-loop',
        '  202 Sat Dec 12 21:32:28 2026 /Users/dev/.codex/packages/app-server-daemon/releases/0.177.3/bin/codex app-server --listen unix:// --managed-daemon --token=secret',
        '  303 Sun Dec 13 00:18:38 2026 codex --yolo',
      ].join('\n'),
      999,
    );
    assert.deepEqual(
      procs.map((p) => [p.pid, p.kind, p.command]),
      [
        [202, 'codex-daemon', '/Users/dev/.codex/packages/app-server-daemon/releases/0.177.3/bin/codex'],
        [303, 'codex-cli', 'codex'],
      ],
    );
  });

  void it('scopes managed daemons to the active Codex home and keeps ordinary app servers guarded', async (t) => {
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-switch-ps-'));
    t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));
    const dir = path.join(codexHome, 'app-server-daemon');
    fs.mkdirSync(dir);
    const pidPath = path.join(dir, 'daemon.pid');
    const exe = '/tmp/Jane Doe/.codex/packages/app-server-daemon/releases/x/bin/codex';
    const stdout = [
      '101 codex app-server --managed-daemon',
      `202 ${exe} app-server --listen unix:// --managed-daemon`,
      `303 ${exe} app-server --listen stdio://`,
    ].join('\n');
    const probe = () =>
      detectRunningCodexProcesses({
        codexHome,
        platform: 'darwin',
        selfPid: 999,
        runCommand: () => Promise.resolve({ code: 0, stdout, stderr: '' }),
      });
    fs.writeFileSync(pidPath, JSON.stringify({ pid: 202 }));
    assert.deepEqual(await probe(), [
      { pid: 202, kind: 'codex-daemon', command: exe },
      { pid: 303, kind: 'codex-cli', command: exe },
    ]);
    fs.unlinkSync(pidPath);
    assert.deepEqual(await probe(), [{ pid: 303, kind: 'codex-cli', command: exe }]);
    fs.writeFileSync(pidPath, '{"pid":"202"}');
    await assert.rejects(probe(), /daemon.pid/);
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

  void it('restarts managed Codex daemon with scoped CODEX_HOME, scrubbed env, and sanitized failure reporting', async () => {
    let calls = 0;
    const skipped = await restartCodexDaemon([{ pid: 100, kind: 'codex-cli', command: 'codex' }], {
      codexHome: '/tmp/custom-codex',
      runCommand: () => {
        calls += 1;
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
    });
    assert.equal(skipped.restarted, false);
    assert.equal(calls, 0);

    let observedCmd = '';
    let observedArgs: readonly string[] = [];
    let observedEnv: NodeJS.ProcessEnv | undefined;
    const ok = await restartCodexDaemon([{ pid: 202, kind: 'codex-daemon', command: '/opt/codex/bin/codex' }], {
      codexHome: '/tmp/custom-codex',
      env: { PATH: '/opt/homebrew/bin:/usr/bin', HOME: '/Users/dev', OPENAI_API_KEY: 'sk-secret-value-1234567890' },
      runCommand: (cmd, args, opts) => {
        observedCmd = cmd;
        observedArgs = args;
        observedEnv = opts?.env;
        return Promise.resolve({ code: 0, stdout: 'restarted\n', stderr: '' });
      },
    });
    assert.equal(ok.restarted, true);
    assert.equal(observedCmd, 'codex');
    assert.deepEqual(observedArgs, ['app-server', 'daemon', 'restart']);
    assert.equal(observedEnv?.CODEX_HOME, '/tmp/custom-codex');
    assert.equal(observedEnv?.PATH, '/opt/homebrew/bin:/usr/bin');
    assert.equal(observedEnv?.OPENAI_API_KEY, undefined);

    const failed = await restartCodexDaemon([{ pid: 202, kind: 'codex-daemon', command: '/opt/codex/bin/codex' }], {
      codexHome: '/tmp/custom-codex',
      runCommand: () =>
        Promise.resolve({ code: 1, stdout: '', stderr: 'daemon error with rt_leak_canary_1234567890abcdef' }),
    });
    assert.equal(failed.restarted, false);
    assert.match(failed.reason, /daemon error/);
    assert.equal(failed.reason.includes('rt_leak_canary'), false);
  });

  void it('detects IDE extension codex binaries, host labels, bundled Codex.app helper, and leading global flags', () => {
    const cursorCmd =
      '/Users/Jane Doe/.cursor/extensions/openai.chatgpt-26.908.40401-darwin-arm64/bin/macos-aarch64/codex -c features.code_mode_host=true app-server --analytics-default-enabled';
    assert.deepEqual(inspectProcessCommand(cursorCmd), {
      kind: 'codex-ide',
      host: 'Cursor',
      command: '/Users/Jane Doe/.cursor/extensions/openai.chatgpt-26.908.40401-darwin-arm64/bin/macos-aarch64/codex',
    });
    assert.deepEqual(
      inspectProcessCommand(
        '/Users/dev/.vscode/extensions/openai.chatgpt-1.0.0-darwin-arm64/bin/macos-aarch64/codex app-server',
      ),
      {
        kind: 'codex-ide',
        host: 'VS Code',
        command: '/Users/dev/.vscode/extensions/openai.chatgpt-1.0.0-darwin-arm64/bin/macos-aarch64/codex',
      },
    );
    assert.equal(
      inspectProcessCommand('/home/dev/.vscode-server/extensions/openai.chatgpt-1.0/bin/codex app-server')?.host,
      'VS Code',
    );
    assert.equal(
      inspectProcessCommand('/Users/dev/.vscode-insiders/extensions/openai.chatgpt-1.0/bin/codex app-server')?.host,
      'VS Code',
    );
    assert.equal(
      inspectProcessCommand('/Users/dev/.windsurf/extensions/openai.chatgpt-1.0/bin/codex app-server')?.host,
      'Windsurf',
    );
    assert.equal(
      inspectProcessCommand('/Users/dev/.antigravity/extensions/openai.chatgpt-1.0/bin/codex app-server')?.host,
      'Antigravity',
    );
    const unknownIde = inspectProcessCommand('/Users/dev/.other/extensions/openai.chatgpt-1.0/bin/codex app-server');
    assert.deepEqual(unknownIde, {
      kind: 'codex-ide',
      command: '/Users/dev/.other/extensions/openai.chatgpt-1.0/bin/codex',
    });

    assert.equal(
      classifyProcessCommand('/Applications/Codex.app/Contents/Resources/codex app-server --analytics-default-enabled'),
      'codex-app',
    );
    assert.equal(
      classifyProcessCommand('/Users/Jane Doe/Applications/Codex.app/Contents/Resources/bin/codex -c a=b app-server'),
      'codex-app',
    );
    assert.equal(classifyProcessCommand('node /Applications/Codex.app/Contents/Resources/codex'), null);
    assert.equal(
      classifyProcessCommand('/usr/bin/node /Users/dev/.cursor/extensions/openai.chatgpt-1.0/bin/codex'),
      null,
    );
    assert.equal(
      classifyProcessCommand(
        '/usr/bin/env CODEX_BIN=/Users/dev/.cursor/extensions/openai.chatgpt-1.0/bin/codex app-server',
      ),
      null,
    );
    assert.equal(
      classifyProcessCommand(
        '/opt/homebrew/bin/codex --cwd=/Users/dev/.cursor/extensions/openai.chatgpt-1.0/bin/codex',
      ),
      'codex-cli',
    );

    assert.equal(
      classifyProcessCommand(
        '/opt/homebrew/bin/codex -c features.code_mode_host=true --profile work -m o3 app-server --managed-daemon',
      ),
      'codex-daemon',
    );
    assert.equal(
      classifyProcessCommand('/opt/homebrew/bin/codex --config=a=b -C /tmp app-server daemon pid-update-loop'),
      null,
    );
    assert.equal(classifyProcessCommand('/opt/homebrew/bin/codex --cd /tmp app-server daemon stop'), null);
    assert.equal(classifyProcessCommand('/opt/homebrew/bin/codex -p dev app-server daemon start'), null);
    assert.equal(classifyProcessCommand('/opt/homebrew/bin/codex -m o3 app-server daemon restart'), null);
    assert.equal(
      classifyProcessCommand('/opt/homebrew/bin/codex -c features.code_mode_host=true app-server --listen stdio://'),
      'codex-cli',
    );

    const parsed = parsePosixPsOutput(
      [
        `  501 Sun Dec 13 01:00:00 2026 ${cursorCmd}`,
        '  502 Sun Dec 13 01:00:05 2026 /Applications/Codex.app/Contents/Resources/codex app-server',
      ].join('\n'),
      999,
    );
    assert.deepEqual(
      parsed.map((p) => [p.pid, p.kind, p.host, formatProcessIdentifier(p)]),
      [
        [501, 'codex-ide', 'Cursor', 'codex-ide [Cursor] (pid 501)'],
        [502, 'codex-app', undefined, 'codex-app (pid 502)'],
      ],
    );
    assert.equal(analyzeRunningProcesses(parsed).kind, 'blocked-sessions');
    assert.equal(analyzeRunningProcesses([parsed[1]!]).kind, 'restartable-only');
    assert.equal(analyzeRunningProcesses([], true).kind, 'probe-failed');
    assert.equal(analyzeRunningProcesses([]).kind, 'clear');
  });

  void it('supports two-phase desktop stop/relaunch and daemon stop/start lifecycle helpers', async () => {
    const cmds: Array<{ cmd: string; args: readonly string[] }> = [];
    const stopped = await stopDesktopAppGracefully(
      [{ pid: 200, kind: 'codex-app', command: '/Applications/Codex.app/Contents/MacOS/Codex' }],
      {
        platform: 'darwin',
        waitMs: 120,
        detectProcesses: () => Promise.resolve([]),
        runCommand: (cmd, args) => {
          cmds.push({ cmd, args });
          return Promise.resolve({ code: 0, stdout: '', stderr: '' });
        },
      },
    );
    assert.equal(stopped.stopped, true);
    const relaunched = await relaunchDesktopApp({
      platform: 'darwin',
      runCommand: (cmd, args) => {
        cmds.push({ cmd, args });
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
    });
    assert.equal(relaunched.restarted, true);
    assert.deepEqual(cmds, [
      { cmd: 'osascript', args: ['-e', 'tell application "Codex" to quit'] },
      { cmd: 'open', args: ['-a', 'Codex'] },
    ]);

    const linuxReopen = await relaunchDesktopApp({ platform: 'linux' });
    assert.equal(linuxReopen.restarted, false);
    assert.match(linuxReopen.reason, /reopen/i);

    const daemonCalls: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv | undefined }> = [];
    const daemonRun = (_cmd: string, args: readonly string[], opts?: { readonly env?: NodeJS.ProcessEnv }) => {
      daemonCalls.push({ args, env: opts?.env });
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };
    const dStop = await stopCodexDaemon([{ pid: 300, kind: 'codex-daemon', command: 'codex' }], {
      codexHome: '/tmp/home-a',
      env: { PATH: '/usr/bin', OPENAI_API_KEY: 'sk-secret-value-1234567890' },
      runCommand: daemonRun,
      detectProcesses: () => Promise.resolve([]),
    });
    assert.equal(dStop.stopped, true);
    const dStart = await startCodexDaemon({
      codexHome: '/tmp/home-a',
      env: { PATH: '/usr/bin', OPENAI_API_KEY: 'sk-secret-value-1234567890' },
      runCommand: daemonRun,
    });
    assert.equal(dStart.restarted, true);
    assert.deepEqual(
      daemonCalls.map((c) => c.args),
      [
        ['app-server', 'daemon', 'stop'],
        ['app-server', 'daemon', 'start'],
      ],
    );
    assert.equal(daemonCalls[0]?.env?.CODEX_HOME, '/tmp/home-a');
    assert.equal(daemonCalls[0]?.env?.OPENAI_API_KEY, undefined);

    const dStopFail = await stopCodexDaemon([{ pid: 300, kind: 'codex-daemon', command: 'codex' }], {
      codexHome: '/tmp/home-a',
      runCommand: () => Promise.resolve({ code: 1, stdout: '', stderr: 'stop failed rt_canary_1234567890abcdef' }),
    });
    assert.equal(dStopFail.stopped, false);
    assert.match(dStopFail.reason ?? '', /Failed to stop Codex daemon/);
    assert.equal(dStopFail.reason?.includes('rt_canary'), false);
  });
});
