import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { APP_VERSION } from '../../core/constants.ts';
import type { AccountRecord, ListAccountsResult } from '../../types.ts';
import { detectTerminalLogoMode } from '../logo.ts';
import { createTerminalSurface, isReducedMotion } from '../motion.ts';
import { layoutTuiFrame, renderTuiFrame } from '../tui-view.ts';
import type { TuiViewState } from '../tui-view.ts';
import { stripAnsi, visibleLength } from '../ui-tokens.ts';

function makeAccount(
  alias: string,
  options: {
    readonly email?: string | null;
    readonly planType?: string | null;
    readonly authKind?: 'chatgpt' | 'apikey';
    readonly apiKeyHint?: string | null;
    readonly lastSwitchedAt?: string | null;
  } = {},
): AccountRecord {
  const authKind = options.authKind ?? 'chatgpt';
  const email = options.email === undefined ? `${alias}@example.com` : options.email;
  return {
    id: authKind === 'apikey' ? `apikey:${alias.padEnd(16, '0')}` : `chatgpt:${email ?? 'none'}/ws-${alias}`,
    alias,
    authKind,
    authMode: authKind,
    email,
    planType: options.planType ?? null,
    accountId: authKind === 'chatgpt' ? `ws-${alias}` : null,
    apiKeyHint: options.apiKeyHint ?? null,
    tokenFingerprint: 'a'.repeat(64),
    payloadFingerprint: 'b'.repeat(64),
    savedAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
    lastSwitchedAt: options.lastSwitchedAt ?? null,
  };
}

function makeBaseState(overrides: Partial<TuiViewState> = {}): TuiViewState {
  const work = makeAccount('work', {
    email: 'alice.work@company.com',
    planType: 'pro',
    lastSwitchedAt: '2026-12-08T09:42:00Z',
  });
  const ci = makeAccount('ci', {
    email: null,
    authKind: 'apikey',
    apiKeyHint: 'sk-...1234',
    lastSwitchedAt: '2026-12-07T18:15:00Z',
  });
  const list: ListAccountsResult = {
    accounts: [work, ci],
    previousAccountId: ci.id,
    status: {
      signedIn: true,
      storeMode: 'keyring',
      activeLocation: 'keyring',
      credential: {
        kind: 'chatgpt',
        authMode: 'chatgpt',
        email: work.email,
        planType: 'pro',
        accountId: work.accountId,
        userId: null,
        apiKeyHint: null,
        expiryMs: null,
        lastRefresh: null,
        hasRefreshToken: true,
        tokenFingerprint: work.tokenFingerprint,
        payloadFingerprint: work.payloadFingerprint,
      },
      matchedAccount: work,
      unsaved: false,
      tokenDrifted: false,
    },
  };
  return {
    list,
    runningProcesses: [],
    cursor: 1,
    mode: { kind: 'idle' },
    toast: null,
    spinnerFrame: 0,
    reducedMotion: false,
    settledAccountId: null,
    undoAlias: null,
    suggestedSaveAlias: null,
    nowMs: Date.parse('2026-12-08T09:46:00Z'),
    ...overrides,
  };
}

void describe('TUI account selection, contextual actions, and responsive clipping', () => {
  void it('keeps storage and full email out of the picker and labels switch times', () => {
    const lines = renderTuiFrame(makeBaseState(), { columns: 96, rows: 24, color: false });
    const text = lines.join('\n');
    assert.ok(text.includes(`◆ gpt-switch v${APP_VERSION}`));
    assert.match(text, /2 saved accounts/);
    assert.match(text, /Last switch/);
    assert.match(text, /al\*\*\*@company.com \[pro\]/);
    assert.doesNotMatch(text, /alice.work|keyring/i);
    assert.equal(text.includes('API key (sk-...1234)'), true);
    assert.match(text, /\[i\] Details/);
    assert.equal(text.includes('Notice'), false);
    assert.equal(text.includes('[s] Save'), false);
    assert.equal(text.includes('[u]'), false);
    assert.equal(text.includes('[Enter] Switch'), true);
  });

  void it('reveals only the focused identity and storage details on request', () => {
    const viewport = { columns: 80, rows: 24, color: false };
    const details = (cursor: number) => renderTuiFrame(makeBaseState({ cursor, details: true }), viewport).join('\n');
    assert.match(details(0), /alice.work@company.com/);
    assert.match(details(0), /ws-work/);
    assert.match(details(0), /Codex keyring/);
    assert.match(details(0), /\[i\/Esc\] Hide/);
    assert.doesNotMatch(details(1), /alice.work|ws-work/);
  });

  void it('keeps both quota windows and their owner visible before decoration in a small terminal', () => {
    const base = makeBaseState({ runningProcesses: [{ pid: 1, kind: 'codex-cli', command: 'codex' }] });
    const lastQuota = {
      capturedAt: new Date().toISOString(),
      windows: [
        { minutes: 300, remainingPercent: 70, resetsAtMs: null },
        { minutes: 10080, remainingPercent: 0, resetsAtMs: null },
      ],
    };
    const work = { ...base.list.status.matchedAccount!, lastQuota };
    const state = makeBaseState({
      runningProcesses: base.runningProcesses,
      list: {
        ...base.list,
        accounts: [work, ...base.list.accounts.slice(1)],
        status: { ...base.list.status, matchedAccount: work },
      },
    });
    const viewport = { columns: 36, rows: 7, color: false };
    const lines = renderTuiFrame(state, viewport);
    assert.ok(lines.length <= viewport.rows);
    const text = lines.join('\n');
    assert.match(text, /Active +● work/);
    assert.match(text, /Quota +5h 70% · 7d 0%/);
    assert.match(text, /›.*ci/);
    assert.doesNotMatch(text, /gpt-switch/);
    const smaller = renderTuiFrame(state, { ...viewport, rows: 6 });
    assert.ok(smaller.length <= 6);
    assert.match(smaller.join('\n'), /Active +● work\n.*Quota +5h 70%/);

    const wide = renderTuiFrame(state, { columns: 100, rows: 24, color: false }).join('\n');
    assert.match(wide, /● work[^\n]*5h 70% · 7d 0%/);
  });

  void it('shows inline validation errors with the current alias input', () => {
    const state = makeBaseState({
      mode: {
        kind: 'input',
        purpose: 'rename',
        title: 'Rename',
        prompt: 'Alias',
        value: 'work',
        placeholder: 'ci',
        targetId: 'ci',
        error: 'This alias is already taken.',
      },
    });
    const text = renderTuiFrame(state, { columns: 40, rows: 12, color: false }).join('\n');
    assert.match(text, /work_/);
    assert.match(text, /already taken/);
  });

  void it('shows switch back, foreground exit notices, and refresh only when relevant', () => {
    const base = makeBaseState();
    const state = makeBaseState({
      cursor: 0,
      undoAlias: 'ci',
      settledAccountId: base.list.accounts[0]?.id ?? null,
      runningProcesses: [{ pid: 99, kind: 'codex-cli', command: 'codex' }],
    });
    const text = renderTuiFrame(state, { columns: 96, rows: 24, color: false }).join('\n');
    assert.match(text, /Exit Codex CLI before switching\./);
    assert.match(text, /\[u\] Switch back to ci/);
    assert.match(text, /\[Enter\] Refresh/);
    assert.equal(text.includes('✓ active'), true);
    assert.equal(text.includes('[Enter] Switch'), false);

    const ideText = renderTuiFrame(
      makeBaseState({
        runningProcesses: [{ pid: 123, kind: 'codex-ide', host: 'Cursor', command: 'codex' }],
      }),
      { columns: 96, rows: 24, color: false },
    ).join('\n');
    assert.match(ideText, /Exit Cursor Codex before switching\./);

    const appText = renderTuiFrame(
      makeBaseState({
        runningProcesses: [{ pid: 124, kind: 'codex-app', command: 'Codex' }],
      }),
      { columns: 96, rows: 24, color: false, locale: 'zh' },
    ).join('\n');
    assert.match(appText, /Codex\.app 运行中，按 Enter 可先关闭再切换。/);
    assert.doesNotMatch(appText, /切换前请先退出 Codex\.app/);

    const appTextEn = renderTuiFrame(
      makeBaseState({
        runningProcesses: [{ pid: 124, kind: 'codex-app', command: 'Codex' }],
      }),
      { columns: 96, rows: 24, color: false, locale: 'en' },
    ).join('\n');
    assert.match(appTextEn, /Codex\.app running\. Press Enter to close & switch\./);

    const daemonOnlyText = renderTuiFrame(
      makeBaseState({
        runningProcesses: [{ pid: 125, kind: 'codex-daemon', command: 'codex' }],
      }),
      { columns: 96, rows: 24, color: false },
    ).join('\n');
    assert.doesNotMatch(daemonOnlyText, /Exit .* before switching/);
  });

  void it('renders destructive remove drawer requiring [y] rather than Enter', () => {
    const target = makeAccount('personal', { email: 'alice.dev@gmail.com' });
    const enText = renderTuiFrame(makeBaseState({ mode: { kind: 'confirm-remove', target, isActive: false } }), {
      columns: 88,
      rows: 24,
      color: false,
    }).join('\n');
    assert.equal(enText.includes('[y] Remove'), true);
    assert.equal(enText.includes('[x]'), false);
    assert.equal(enText.includes('[n / Esc] Keep'), true);
    assert.equal(enText.includes('[Enter]'), false);

    const enActiveText = renderTuiFrame(makeBaseState({ mode: { kind: 'confirm-remove', target, isActive: true } }), {
      columns: 88,
      rows: 24,
      color: false,
    }).join('\n');
    assert.equal(enActiveText.includes('[y] Remove backup'), true);
    assert.equal(enActiveText.includes('[x] Remove & sign out'), true);
    assert.equal(enActiveText.includes('[n / Esc] Keep'), true);

    const zhText = renderTuiFrame(makeBaseState({ mode: { kind: 'confirm-remove', target, isActive: false } }), {
      columns: 88,
      rows: 24,
      color: false,
      locale: 'zh',
    }).join('\n');
    assert.equal(zhText.includes('[y] 删除'), true);
    assert.equal(zhText.includes('[x]'), false);
    assert.equal(zhText.includes('[n / Esc] 保留'), true);
    assert.equal(zhText.includes('[Enter]'), false);

    const zhActiveText = renderTuiFrame(makeBaseState({ mode: { kind: 'confirm-remove', target, isActive: true } }), {
      columns: 88,
      rows: 24,
      color: false,
      locale: 'zh',
    }).join('\n');
    assert.equal(zhActiveText.includes('[y] 仅删备份'), true);
    assert.equal(zhActiveText.includes('[x] 删除并登出'), true);
    assert.equal(zhActiveText.includes('[n / Esc] 保留'), true);
  });

  void it('enforces narrow-terminal guard and clips all ANSI/CJK lines within viewport width', () => {
    const tinyEn = layoutTuiFrame(makeBaseState(), { columns: 30, rows: 10, color: false, locale: 'en' });
    assert.equal(tinyEn.interactive, false);
    assert.equal(tinyEn.lines[0], 'Enlarge terminal');

    const tinyZh = layoutTuiFrame(makeBaseState(), { columns: 50, rows: 4, color: false, locale: 'zh' });
    assert.equal(tinyZh.interactive, false);
    assert.equal(tinyZh.lines[0], '请放大终端');

    const ciTarget = makeAccount('ci', { email: null, authKind: 'apikey', apiKeyHint: 'sk-...1234' });
    const modalCases = [
      {
        mode: {
          kind: 'confirm-switch-running' as const,
          expectedActiveFingerprint: null,
          target: ciTarget,
          processes: [{ pid: 99, kind: 'codex-app' as const, command: 'Codex' }],
          unsavedPolicy: 'none' as const,
        },
        en: [/Codex\.app \(pid 99\)/, /\[Enter\] Close App & switch/, /\[r\] Re-check/, /\[f\] Force switch/],
        zh: [/Codex\.app \(pid 99\)/, /\[Enter\] 关闭 App 并切换/, /\[r\] 重新检测/, /\[f\] 强行切换/],
      },
      {
        mode: {
          kind: 'confirm-switch-running' as const,
          expectedActiveFingerprint: null,
          target: ciTarget,
          processes: [
            { pid: 123, kind: 'codex-ide' as const, host: 'Cursor', command: 'codex' },
            { pid: 456, kind: 'codex-cli' as const, command: 'codex' },
          ],
          unsavedPolicy: 'none' as const,
        },
        en: [/Cursor Codex \(pid 123\)/, /Codex CLI \(pid 456\)/, /\[Enter\] Re-check/, /\[f\] Force switch/],
        zh: [/Cursor Codex 插件 \(pid 123\)/, /Codex CLI \(pid 456\)/, /\[Enter\] 重新检测/, /\[f\] 强行切换/],
      },
      {
        mode: {
          kind: 'confirm-switch-running' as const,
          expectedActiveFingerprint: null,
          target: ciTarget,
          processes: [],
          probeFailed: true,
          unsavedPolicy: 'none' as const,
        },
        en: [/process status unknown/, /\[Enter\] Re-check/, /\[f\] Force switch/],
        zh: [/无法确认 Codex 进程状态/, /\[Enter\] 重新检测/, /\[f\] 强行切换/],
      },
      {
        mode: {
          kind: 'confirm-add-running' as const,
          unsavedPolicy: 'none' as const,
          expectedActiveFingerprint: null,
          processes: [{ pid: 789, kind: 'codex-ide' as const, host: 'VS Code', command: 'codex' }],
        },
        en: [/VS Code Codex \(pid 789\)/, /\[Enter\] Re-check/, /\[f\] Continue anyway/],
        zh: [/VS Code Codex 插件 \(pid 789\)/, /\[Enter\] 重新检测/, /\[f\] 仍要继续/],
      },
    ];
    for (const item of modalCases) {
      for (const locale of ['en', 'zh'] as const) {
        const lines = renderTuiFrame(makeBaseState({ mode: item.mode }), {
          columns: 44,
          rows: 24,
          color: true,
          locale,
        });
        const prompt = stripAnsi(lines.join('\n')).replace(/\n│\s+/g, ' ');
        for (const pattern of item[locale]) {
          assert.match(prompt, pattern);
        }
        for (const line of lines) {
          assert.ok(
            visibleLength(line) <= 44,
            `Expected <= 44 cols (${locale}), got ${visibleLength(line)}: ${stripAnsi(line)}`,
          );
        }
      }
    }
  });
});

void describe('Terminal logo', () => {
  void it('avoids graphics in plain output, CI, and multiplexers', () => {
    const env = { TERM_PROGRAM: 'ghostty' };
    assert.equal(detectTerminalLogoMode(true, env), 'kitty');
    assert.equal(detectTerminalLogoMode(false, env), 'none');
    assert.equal(detectTerminalLogoMode(true, { ...env, CI: 'true' }), 'none');
    assert.equal(detectTerminalLogoMode(true, { ...env, TERM: 'dumb' }), 'none');
    assert.equal(detectTerminalLogoMode(true, { ...env, TMUX: 'session' }), 'halfblock');
    assert.equal(detectTerminalLogoMode(true, { COLORTERM: '24bit' }), 'halfblock');
    assert.equal(detectTerminalLogoMode(true, {}), 'none');
  });

  void it('keeps the account list and controls visible when the graphical header cannot fit', () => {
    const state = makeBaseState();
    const viewport = { columns: 96, rows: 24, color: true, logoMode: 'kitty' } as const;
    const wide = layoutTuiFrame(state, viewport);
    assert.ok(wide.showKittyLogo);
    assert.match(stripAnsi(wide.lines.join('\n')), /2 saved accounts/);
    const blocks = layoutTuiFrame(state, { ...viewport, logoMode: 'iterm2', locale: 'zh' });
    assert.equal(blocks.showKittyLogo, false);
    assert.match(blocks.lines.join('\n'), /▀/);
    assert.match(blocks.lines.join('\n'), /已保存 2 个账号/);
    for (const overrides of [{ columns: 52 }, { rows: 10 }, { color: false }]) {
      const small = layoutTuiFrame(state, { ...viewport, ...overrides });
      assert.equal(small.showKittyLogo, false);
      const text = stripAnsi(small.lines.join('\n'));
      assert.match(text, /work/);
      assert.match(text, /ci /);
      assert.match(text, /Enter/);
      assert.doesNotMatch(text, /▀/);
    }
    const accounts = Array.from({ length: 18 }, (_, i) => makeAccount('acct' + i));
    const crowded = layoutTuiFrame({ ...state, list: { ...state.list, accounts } }, viewport);
    assert.equal(crowded.showKittyLogo, false);
    assert.match(stripAnsi(crowded.lines.join('\n')), /acct17/);
  });

  void it('uploads the PNG once across repaints and clears it on resize and exit', () => {
    const stream = new PassThrough();
    const writes: string[] = [];
    stream.on('data', (chunk: Buffer) => writes.push(chunk.toString('utf8')));
    const surface = createTerminalSurface(stream);
    surface.enter();
    surface.paint(['work'], true);
    surface.paint(['personal'], true);
    surface.paint(['personal'], false);
    surface.paint(['work'], true);
    surface.leave();
    assert.ok(writes[1]?.includes('iVBORw0KGgo'));
    assert.ok(writes[1]?.includes('a=p,'));
    assert.equal(writes[2]?.includes('\x1b_G'), false);
    assert.ok(writes[3]?.includes('a=d,d=I,'));
    assert.ok(writes[4]?.includes('a=p,'));
    assert.ok(writes[5]?.includes('a=d,d=I,'));
  });
});

void describe('TerminalSurface DEC 2026 rendering and reduced motion', () => {
  void it('uses alternate screen, DEC 2026 synchronized output, and skips duplicate frames', () => {
    const stream = new PassThrough();
    const writes: string[] = [];
    stream.on('data', (chunk: Buffer) => writes.push(chunk.toString('utf8')));

    const surface = createTerminalSurface(stream, { useAltScreen: true });
    surface.enter();
    surface.paint(['line 1', 'line 2']);
    surface.paint(['line 1', 'line 2']);
    surface.leave();

    assert.equal(writes.length, 3);
    assert.equal(writes[0]?.includes('\x1b[?1049h'), true);
    assert.equal(writes[1]?.includes('\x1b[?2026h'), true);
    assert.equal(writes[1]?.includes('\x1b[?2026l'), true);
    assert.equal(writes[1]?.includes('\x1b[2J'), false);
    assert.equal(writes[2]?.includes('\x1b[?1049l'), true);
    assert.equal(writes[2]?.includes('\x1b[?25h'), true);
  });

  void it('respects REDUCED_MOTION, GPT_SWITCH_REDUCED_MOTION, CI, TERM=dumb, and --no-color', () => {
    assert.equal(isReducedMotion({ REDUCED_MOTION: '1' }, true), true);
    assert.equal(isReducedMotion({ GPT_SWITCH_REDUCED_MOTION: '1' }, true), true);
    assert.equal(isReducedMotion({ CI: 'true' }, true), true);
    assert.equal(isReducedMotion({ TERM: 'dumb' }, true), true);
    assert.equal(isReducedMotion({}, false), true);
    assert.equal(isReducedMotion({}, true), false);
  });
});
