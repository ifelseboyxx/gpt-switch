import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { makeTestChatGptSecret } from '../src/cli/__tests__/tty.ts';
import { getTuiMessages } from '../src/cli/i18n.ts';
import { runInteractiveTui } from '../src/cli/tui.ts';
import { createAccountSwitcherService, createCodexActiveStore, createMemoryKeyring } from '../src/index.ts';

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
  });
  for (const [alias, planType] of [
    ['work', 'team'],
    ['personal', 'plus'],
  ] as const) {
    await activeStore.write(makeTestChatGptSecret(`${alias}@example.com`, { planType }));
    await service.saveCurrentAccount({ alias });
  }

  process.exitCode = await runInteractiveTui(service, {
    stdin: process.stdin,
    stdout: process.stdout,
    color: !process.env.NO_COLOR,
    locale: 'zh',
    messages: {
      ...getTuiMessages('zh'),
      headerBadgeWide: () => '· 本地演示 · 模拟账号 · 内存密钥库',
      headerBadgeNarrow: () => '· 本地演示',
      guidedAddInstructions: '演示中无需登录。按 Esc 取消，检查原账号是否恢复。',
      emptySignIn: '按 q 退出，再运行 pnpm demo 重置演示。',
      footerWorking: '正在更新演示数据...',
      confirmRemoveTitle: (label) => `确认删除模拟账号 "${label}"？`,
      workingRemoving: (alias) => `正在删除模拟账号 "${alias}"...`,
      toastRemoved: (alias) => `已删除模拟账号 "${alias}"。`,
      emptySignedInReady: (identity) => `可将 ${identity} 保存为模拟账号。`,
      workingSaving: '正在保存模拟账号...',
    },
  });
} finally {
  rmSync(home, { recursive: true, force: true });
}
