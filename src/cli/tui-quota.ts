import type { QuotaWindow, readCodexQuota } from '../codex/quota.ts';
import type { AccountSwitcherService, CliLocale, DecodedCodexCredential } from '../types.ts';
import { danger, muted, padEndVisible, success, visibleLength, warning, wrapText } from './ui-tokens.ts';

export type QuotaView =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly request: AbortController }
  | { readonly kind: 'error' }
  | { readonly kind: 'result'; readonly windows: readonly QuotaWindow[]; readonly checkedAt: number };

const HOUR_MINUTES = 60;
const WEEK_MINUTES = 7 * 24 * HOUR_MINUTES;
const BAR_WIDTH = 14;
const LOW_REMAINING_PERCENT = 20;

export async function queryQuota(
  service: AccountSwitcherService,
  credential: DecodedCodexCredential,
  read: typeof readCodexQuota,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<Extract<QuotaView, { kind: 'result' }> | null> {
  const unchanged = async () =>
    (await service.probeActiveCredential())?.payloadFingerprint === credential.payloadFingerprint;
  if (!(await unchanged()) || signal.aborted) return null;
  const windows = await read(credential, service.codexHome, env, signal);
  if (signal.aborted || !(await unchanged())) return null;
  return { kind: 'result', windows, checkedAt: Date.now() };
}

export function quotaHint(view: QuotaView, locale: CliLocale): string {
  const zh = locale === 'zh';
  switch (view.kind) {
    case 'idle':
      return zh ? '[v] 查额度（Codex 联网）' : '[v] Quota (Codex online)';
    case 'loading':
      return zh ? '[v/Esc] 取消查询' : '[v/Esc] Cancel query';
    case 'result':
      return zh ? '[v/Esc] 收起额度' : '[v/Esc] Hide quota';
    case 'error':
      return zh ? '[v] 重试（Codex 联网）' : '[v] Retry (Codex online)';
  }
}

function clock(ms: number): string {
  return new Date(ms).toTimeString().slice(0, 5);
}

function windowLabel(minutes: number, zh: boolean): string {
  if (minutes === WEEK_MINUTES) return zh ? '周额度' : 'Weekly';
  if (minutes % HOUR_MINUTES === 0) return String(minutes / HOUR_MINUTES) + (zh ? ' 小时' : 'h');
  return String(minutes) + (zh ? ' 分钟' : 'm');
}

export function quotaLines(view: QuotaView | undefined, locale: CliLocale, width: number, color: boolean): string[] {
  const zh = locale === 'zh';
  if (!view || view.kind === 'idle') return [];
  if (view.kind === 'loading') return wrapText(zh ? '正在查询当前账号额度…' : 'Checking active account quota…', width);
  if (view.kind === 'error')
    return wrapText(
      zh ? '无法核实额度，请在新开的 Codex 中输入 /status。' : 'Quota unavailable. Try /status in a new Codex session.',
      width,
    );
  const rows = [zh ? `剩余额度 · ${clock(view.checkedAt)} 查询` : `Quota · checked ${clock(view.checkedAt)}`];
  for (const { minutes, remainingPercent, resetsAtMs } of view.windows) {
    const label = padEndVisible(windowLabel(minutes, zh), 6);
    const left = String(Number(remainingPercent.toFixed(2))) + '%' + (zh ? '' : ' left');
    let reset = '';
    if (resetsAtMs !== null) {
      const date = new Date(resetsAtMs);
      const day =
        date.toDateString() === new Date(view.checkedAt).toDateString()
          ? ''
          : String(date.getMonth() + 1) + '/' + String(date.getDate()) + ' ';
      reset = (zh ? ' · 重置 ' : ' · resets ') + day + clock(resetsAtMs);
    }
    const filled = Math.round((remainingPercent * BAR_WIDTH) / 100);
    const paint = remainingPercent === 0 ? danger : remainingPercent <= LOW_REMAINING_PERCENT ? warning : success;
    const prefix = label + '  ';
    const text = padEndVisible(left, zh ? 4 : 9) + reset;
    if (visibleLength(prefix + text) + BAR_WIDTH + 2 <= width) {
      const bar = paint('█'.repeat(filled), color) + muted('░'.repeat(BAR_WIDTH - filled), color);
      rows.push(prefix + bar + '  ' + paint(left, color) + muted(text.slice(left.length), color));
    } else {
      rows.push(...wrapText(prefix + left + reset, width));
    }
  }
  return rows;
}
