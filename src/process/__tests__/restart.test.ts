import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { CodexProcessKind, RunningProcessInfo } from '../../types.ts';
import { classifyProcessCommand, inspectProcessCommand } from '../detector.ts';
import { analyzeRunningProcesses } from '../policy.ts';
import { stopCodexDaemon } from '../restart.ts';

void describe('spaced path detection, exhaustive policy, and daemon stop exit polling', () => {
  void it('detects POSIX codex binaries in spaced directories and paths with hyphens or equals signs', () => {
    assert.deepEqual(inspectProcessCommand('/Users/Jane Doe/.local/bin/codex'), {
      kind: 'codex-cli',
      command: '/Users/Jane Doe/.local/bin/codex',
    });
    assert.deepEqual(inspectProcessCommand('/Users/Jane Doe/.local/bin/codex --yolo'), {
      kind: 'codex-cli',
      command: '/Users/Jane Doe/.local/bin/codex',
    });
    assert.deepEqual(inspectProcessCommand('/Users/Jane Doe/Library/Application Support/Codex/bin/codex'), {
      kind: 'codex-cli',
      command: '/Users/Jane Doe/Library/Application Support/Codex/bin/codex',
    });
    assert.deepEqual(
      inspectProcessCommand('/Users/Jane Doe/.nvm/versions/node/v22.20.0/bin/codex -c a=b app-server --managed-daemon'),
      {
        kind: 'codex-daemon',
        command: '/Users/Jane Doe/.nvm/versions/node/v22.20.0/bin/codex',
      },
    );
    assert.deepEqual(
      inspectProcessCommand(
        '/Users/Jane - Doe/.cursor/extensions/openai.chatgpt-26.908-darwin-arm64/bin/macos-aarch64/codex app-server',
      ),
      {
        kind: 'codex-ide',
        host: 'Cursor',
        command: '/Users/Jane - Doe/.cursor/extensions/openai.chatgpt-26.908-darwin-arm64/bin/macos-aarch64/codex',
      },
    );
    assert.deepEqual(
      inspectProcessCommand(
        '/Users/a=b/.cursor/extensions/openai.chatgpt-26.908-darwin-arm64/bin/macos-aarch64/codex app-server',
      ),
      {
        kind: 'codex-ide',
        host: 'Cursor',
        command: '/Users/a=b/.cursor/extensions/openai.chatgpt-26.908-darwin-arm64/bin/macos-aarch64/codex',
      },
    );
    assert.equal(classifyProcessCommand('/Applications/My - Folder/Codex.app/Contents/MacOS/Codex'), 'codex-app');

    assert.equal(classifyProcessCommand('/usr/bin/git log src/codex'), null);
    assert.equal(classifyProcessCommand('/usr/bin/cat /Users/Jane Doe/.local/bin/codex'), null);
    assert.equal(classifyProcessCommand('/opt/homebrew/bin/rg pattern bar/bin/codex'), null);
    assert.equal(classifyProcessCommand('/bin/zsh -c /Users/Jane Doe/.local/bin/codex'), null);
    assert.equal(classifyProcessCommand('/usr/bin/env CODEX_BIN=/Users/Jane Doe/.local/bin/codex'), null);
  });

  void it('fails closed to blocked-sessions if an unexpected runtime process kind appears', () => {
    const unknownProc: RunningProcessInfo = {
      pid: 901,
      kind: 'codex-future' as CodexProcessKind,
      command: 'codex',
    };
    const guard = analyzeRunningProcesses([unknownProc]);
    assert.equal(guard.kind, 'blocked-sessions');
  });

  void it('polls after codex app-server daemon stop until the managed daemon PID exits or times out', async () => {
    const daemon: RunningProcessInfo = {
      pid: 300,
      kind: 'codex-daemon',
      command: '/Users/dev/.codex/packages/app-server-daemon/bin/codex',
      startedAt: 'Sun Dec 13 01:00:00 2026',
    };

    let polls = 0;
    const okAfterPoll = await stopCodexDaemon([daemon], {
      codexHome: '/tmp/home-a',
      platform: 'darwin',
      waitMs: 1000,
      runCommand: () => Promise.resolve({ code: 0, stdout: '', stderr: '' }),
      detectProcesses: () => {
        polls += 1;
        return Promise.resolve(polls === 1 ? [daemon] : []);
      },
    });
    assert.equal(okAfterPoll.stopped, true);
    assert.equal(polls, 2);

    const timedOut = await stopCodexDaemon([daemon], {
      codexHome: '/tmp/home-a',
      platform: 'darwin',
      waitMs: 50,
      runCommand: () => Promise.resolve({ code: 0, stdout: '', stderr: '' }),
      detectProcesses: () => Promise.resolve([daemon]),
    });
    assert.equal(timedOut.stopped, false);
    assert.match(timedOut.reason ?? '', /did not exit/i);

    let capturedTimeoutMs = 0;
    const defaultTimeoutRes = await stopCodexDaemon([daemon], {
      codexHome: '/tmp/home-a',
      platform: 'darwin',
      waitMs: 0,
      runCommand: (_cmd, _args, opts) => {
        capturedTimeoutMs = opts?.timeoutMs ?? 0;
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
    });
    assert.equal(defaultTimeoutRes.stopped, true);
    assert.ok(capturedTimeoutMs >= 20_000, `expected daemon stop default timeout >= 20000ms, got ${capturedTimeoutMs}`);
  });
});
