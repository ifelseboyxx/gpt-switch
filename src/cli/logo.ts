import { LOGO_HALFBLOCK_ROWS, LOGO_PNG_BASE64 } from './logo-data.ts';

export type TerminalLogoMode = 'kitty' | 'iterm2' | 'halfblock' | 'none';

const PIXEL_COLS = 8;
const PIXEL_ROWS = 4;
const KITTY_CHUNK_SIZE = 4096;
const KITTY_IMAGE_ID = process.pid;

export function detectTerminalLogoMode(color: boolean, env: NodeJS.ProcessEnv): TerminalLogoMode {
  const term = env.TERM?.toLowerCase() ?? '';
  if (!color || term === 'dumb' || env.CI === '1' || env.CI === 'true') return 'none';

  const program = env.TERM_PROGRAM?.toLowerCase() ?? '';
  const kitty = Boolean(env.KITTY_WINDOW_ID) || /kitty|ghostty/.test(term) || ['ghostty', 'wezterm'].includes(program);
  const iterm = program === 'iterm.app' || Boolean(env.ITERM_SESSION_ID);
  if (!env.TMUX && !env.STY) {
    if (kitty) return 'kitty';
    if (iterm) return 'iterm2';
  }
  const trueColor =
    /^(truecolor|24bit)$/i.test(env.COLORTERM ?? '') ||
    env.WT_SESSION ||
    ['vscode', 'warpterminal', 'hyper', 'alacritty'].includes(program);
  return kitty || iterm || trueColor ? 'halfblock' : 'none';
}

export function tuiLogoRows(mode: TerminalLogoMode, cols: number, rows: number): readonly string[] {
  if (mode === 'none' || cols < 58) return [];
  if (mode === 'kitty') return rows >= 18 ? Array<string>(PIXEL_ROWS).fill(' '.repeat(PIXEL_COLS)) : [];
  // iTerm inline images scroll with output and cannot be reliably cleared on a live redraw.
  return rows >= 20 ? LOGO_HALFBLOCK_ROWS : [];
}

function kittyUpload(params: string): string {
  const chunks: string[] = [];
  for (let start = 0; start < LOGO_PNG_BASE64.length; start += KITTY_CHUNK_SIZE) {
    const end = start + KITTY_CHUNK_SIZE;
    const header = start === 0 ? `${params},f=100,t=d,q=2,` : '';
    chunks.push(`\x1b_G${header}m=${end < LOGO_PNG_BASE64.length ? 1 : 0};${LOGO_PNG_BASE64.slice(start, end)}\x1b\\`);
  }
  return chunks.join('');
}

const KITTY_SIZE = `c=${PIXEL_COLS},r=${PIXEL_ROWS},C=1`;

export function showTuiLogo(): string {
  const upload = kittyUpload(`a=t,i=${KITTY_IMAGE_ID}`);
  return `${upload}\x1b[1;4H\x1b_Ga=p,i=${KITTY_IMAGE_ID},${KITTY_SIZE},q=2\x1b\\`;
}

export function clearTuiLogo(): string {
  return `\x1b_Ga=d,d=I,i=${KITTY_IMAGE_ID},q=2\x1b\\`;
}

export function doctorHeader(mode: TerminalLogoMode, title: string, subtitle: string): string[] {
  if (mode === 'none') return [title, subtitle];
  if (mode === 'halfblock') {
    return LOGO_HALFBLOCK_ROWS.map(
      (row, index) => `  ${row}${index === 2 ? '  ' + title : index === 3 ? subtitle : ''}`,
    );
  }
  const graphic =
    mode === 'kitty'
      ? kittyUpload(`a=T,${KITTY_SIZE}`)
      : `\x1b]1337;File=inline=1;width=${PIXEL_COLS};height=${PIXEL_ROWS};preserveAspectRatio=1:${LOGO_PNG_BASE64}\x07\x1b[${PIXEL_ROWS - 1}A`;
  const reserve = '\n'.repeat(PIXEL_ROWS);
  const move = `\x1b[${PIXEL_COLS + 3}G`;
  return [`${reserve}\x1b[${PIXEL_ROWS}A  ${graphic}`, `${move}  ${title}`, `${move}${subtitle}`, ''];
}
