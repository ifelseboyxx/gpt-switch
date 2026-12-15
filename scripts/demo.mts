import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { makeTestChatGptSecret } from '../src/cli/__tests__/tty.ts';
import { getTuiMessages } from '../src/cli/i18n.ts';
import { runInteractiveTui } from '../src/cli/tui.ts';
import { createAccountSwitcherService, createCodexActiveStore, createMemoryKeyring } from '../src/index.ts';
import type { QuotaWindow } from '../src/index.ts';

const HOUR_MS = 3_600_000;
const DEMO_QUOTA_LATENCY_MS = 900;
// Fixed sample windows keep the demo offline and the screenshots reproducible.
const DEMO_QUOTA: Readonly<Record<string, readonly [number, number, number, number]>> = {
  'work@example.com': [62, 3, 40, 52],
  'personal@example.com': [91, 1, 78, 120],
};
const locale = process.argv.includes('en') ? 'en' : 'zh';

function demoWindows(email: string | null): QuotaWindow[] {
  const [fiveHour, fiveHourReset, weekly, weeklyReset] = DEMO_QUOTA[email ?? ''] ?? [100, 5, 100, 168];
  const now = Date.now();
  return [
    { minutes: 300, remainingPercent: fiveHour, resetsAtMs: now + fiveHourReset * HOUR_MS },
    { minutes: 10080, remainingPercent: weekly, resetsAtMs: now + weeklyReset * HOUR_MS },
  ];
}

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  process.stderr.write('请在交互式终端运行 pnpm demo。\n');
  process.exit(1);
}

const home = mkdtempSync(path.join(tmpdir(), 'gpt-switch-demo-'));
try {
  const keyring = createMemoryKeyring();
  const activeStore = createCodexActiveStore({ codexHome: home, keyring, mode: 'file' });
  const service = createAccountSwitcherService({
    keyring,
    activeStore,
    switchHome: path.join(home, 'gpt-switch'),
    detectProcesses: () => Promise.resolve([]),
    readQuota: async (credential, _codexHome, _env, signal) => {
      await delay(DEMO_QUOTA_LATENCY_MS, undefined, { signal });
      return demoWindows(credential.email);
    },
  });
  for (const [alias, planType] of [
    ['work', 'team'],
    ['personal', 'plus'],
  ] as const) {
    await activeStore.write(makeTestChatGptSecret(`${alias}@example.com`, { planType }));
    await service.saveCurrentAccount({ alias });
  }
  // Seed the inactive account's snapshot so the list column shows a saved result before any refresh.
  await service.refreshActiveQuota();
  await service.switchAccount('work', { force: true });

  process.exitCode = await runInteractiveTui(service, {
    stdin: process.stdin,
    stdout: process.stdout,
    color: !process.env.NO_COLOR,
    locale,
    messages:
      locale === 'en'
        ? getTuiMessages('en')
        : {
            ...getTuiMessages('zh'),
            vaultSummary: (count) => `本地演示 · ${count} 个模拟账号`,
            guidedAddInstructions: '演示中无需登录。按 Esc 取消，检查原账号是否恢复。',
            emptySignIn: '按 q 退出，再运行 pnpm demo 重置演示。',
            footerWorking: '正在更新演示数据...',
            confirmRemoveTitle: (label) => `确认删除模拟账号 "${label}"？`,
            workingRemoving: (alias) => `正在删除模拟账号 "${alias}"...`,
            toastRemoved: (alias) => `已删除模拟账号 "${alias}"。`,
            workingSaving: '正在保存模拟账号...',
          },
  });
} finally {
  rmSync(home, { recursive: true, force: true });
}
