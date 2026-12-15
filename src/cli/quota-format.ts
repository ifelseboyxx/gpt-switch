import type { AccountQuotaSnapshot, AccountRecord, CliLocale, QuotaWindow } from '../types.ts';
import {
  GLYPH,
  accent,
  danger,
  formatIdentity,
  formatRelativeTime,
  muted,
  padEndVisible,
  strong,
  success,
  visibleLength,
  warning,
  wrapText,
} from './ui-tokens.ts';

const HOUR_MINUTES = 60;
const DAY_MINUTES = 24 * HOUR_MINUTES;
const BAR_WIDTH = 14;
const LOW_REMAINING_PERCENT = 20;

export function windowLabel(minutes: number): string {
  if (minutes % DAY_MINUTES === 0) return `${minutes / DAY_MINUTES}d`;
  if (minutes % HOUR_MINUTES === 0) return `${minutes / HOUR_MINUTES}h`;
  return `${minutes}m`;
}

// A window whose reset time has passed is full again, even though the snapshot predates the reset.
function effectivePercent(window: QuotaWindow, nowMs: number): number {
  return window.resetsAtMs !== null && window.resetsAtMs <= nowMs ? 100 : window.remainingPercent;
}

function paintPercent(percent: number, text: string, color: boolean): string {
  if (percent === 0) return danger(text, color);
  return percent <= LOW_REMAINING_PERCENT ? warning(text, color) : success(text, color);
}

function percentText(percent: number): string {
  return `${Number(percent.toFixed(percent >= 10 ? 0 : 1))}%`;
}

function clock(ms: number): string {
  return new Date(ms).toTimeString().slice(0, 5);
}

function resetText(resetsAtMs: number, referenceMs: number): string {
  const date = new Date(resetsAtMs);
  const sameDay = date.toDateString() === new Date(referenceMs).toDateString();
  return `${sameDay ? '' : `${date.getMonth() + 1}/${date.getDate()} `}${clock(resetsAtMs)}`;
}

export function formatQuotaBadge(
  snapshot: AccountQuotaSnapshot | null | undefined,
  color: boolean,
  nowMs: number,
  compact: boolean,
): string {
  if (snapshot === null || snapshot === undefined) return '';
  const parts = snapshot.windows.map((window) => {
    const percent = effectivePercent(window, nowMs);
    const value = paintPercent(percent, percentText(percent), color);
    return compact ? value : `${muted(windowLabel(window.minutes), color)} ${value}`;
  });
  return parts.join(muted(compact ? '/' : ` ${GLYPH.dot} `, color));
}

export function formatQuotaDetailLine(
  snapshot: AccountQuotaSnapshot | null | undefined,
  color: boolean,
  nowMs: number,
  locale: CliLocale,
): string {
  if (snapshot === null || snapshot === undefined) return '';
  const zh = locale === 'zh';
  const segments = snapshot.windows.map((window) => {
    const percent = effectivePercent(window, nowMs);
    const head = `${muted(windowLabel(window.minutes), color)} ${paintPercent(percent, percentText(percent), color)}`;
    if (window.resetsAtMs === null || window.resetsAtMs <= nowMs) return head;
    return `${head} ${muted(`${zh ? '重置' : 'resets'} ${resetText(window.resetsAtMs, nowMs)}`, color)}`;
  });
  const age = formatRelativeTime(snapshot.capturedAt, nowMs, locale);
  return `${segments.join(muted(` ${GLYPH.dot} `, color))}  ${muted(`${GLYPH.dot} ${age}`, color)}`;
}

export function quotaRows(
  snapshot: AccountQuotaSnapshot,
  color: boolean,
  nowMs: number,
  width: number,
  locale: CliLocale,
): string[] {
  const zh = locale === 'zh';
  const rows: string[] = [];
  for (const window of snapshot.windows) {
    const percent = effectivePercent(window, nowMs);
    const label = padEndVisible(windowLabel(window.minutes), 4);
    const left = percentText(percent) + (zh ? '' : ' left');
    const pending = window.resetsAtMs !== null && window.resetsAtMs > nowMs;
    const reset =
      pending && window.resetsAtMs !== null
        ? `${zh ? ' · 重置 ' : ' · resets '}${resetText(window.resetsAtMs, nowMs)}`
        : '';
    const prefix = `${label}  `;
    const text = padEndVisible(left, zh ? 4 : 9) + reset;
    if (visibleLength(prefix + text) + BAR_WIDTH + 2 <= width) {
      const filled = Math.round((percent * BAR_WIDTH) / 100);
      const bar = paintPercent(percent, '█'.repeat(filled), color) + muted('░'.repeat(BAR_WIDTH - filled), color);
      rows.push(`${prefix}${bar}  ${paintPercent(percent, left, color)}${muted(text.slice(left.length), color)}`);
    } else {
      rows.push(...wrapText(prefix + left + reset, width));
    }
  }
  return rows;
}

export function formatQuotaReport(
  params: {
    readonly account: AccountRecord | null;
    readonly email: string | null;
    readonly quota: AccountQuotaSnapshot;
  },
  color: boolean,
  nowMs: number,
  locale: CliLocale,
  width: number,
): string {
  const zh = locale === 'zh';
  const identity =
    params.account !== null ? formatIdentity(params.account) : (params.email ?? (zh ? '当前会话' : 'Active session'));
  const age = formatRelativeTime(params.quota.capturedAt, nowMs, locale);
  const source = zh ? 'Codex 实时额度' : 'Codex live quota';
  const lines = [
    `${accent(GLYPH.brand, color)} ${strong(identity, color)}  ${muted(`${source} ${GLYPH.dot} ${age}`, color)}`,
  ];
  lines.push(...quotaRows(params.quota, color, nowMs, width - 2, locale).map((row) => `  ${row}`));
  return `${lines.join('\n')}\n`;
}
