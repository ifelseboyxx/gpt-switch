import { showTuiLogo, clearTuiLogo } from './logo.ts';
import { SPINNER_FRAMES, accent, muted } from './ui-tokens.ts';

export const MOTION_TIMING: {
  readonly spinnerMs: number;
  readonly settleHighlightMs: number;
  readonly toastFadeMs: number;
  readonly addPollMs: number;
} = {
  spinnerMs: 90,
  settleHighlightMs: 420,
  toastFadeMs: 4500,
  addPollMs: 750,
};

const ALT_SCREEN_ENTER = '\x1b[?1049h';
const ALT_SCREEN_LEAVE = '\x1b[?1049l';
const CURSOR_HIDE = '\x1b[?25l';
const CURSOR_SHOW = '\x1b[?25h';
const SYNC_START = '\x1b[?2026h';
const SYNC_END = '\x1b[?2026l';
const CURSOR_HOME = '\x1b[H';
const CLEAR_TO_EOL = '\x1b[K';
const CLEAR_BELOW = '\x1b[J';

export function isReducedMotion(env: NodeJS.ProcessEnv = process.env, color: boolean = true): boolean {
  if (!color) return true;
  if (env.REDUCED_MOTION === '1' || env.REDUCED_MOTION === 'true') return true;
  if (env.GPT_SWITCH_REDUCED_MOTION === '1' || env.GPT_SWITCH_REDUCED_MOTION === 'true') return true;
  if (env.CI === '1' || env.CI === 'true') return true;
  if (env.TERM === 'dumb') return true;
  return false;
}

export interface TerminalSurface {
  readonly entered: boolean;
  readonly lastFrameDurationMs: number;
  enter(): void;
  paint(lines: readonly string[], showLogo?: boolean): void;
  setCursorVisible(visible: boolean): void;
  leave(): void;
}

export interface TerminalSurfaceOptions {
  readonly useAltScreen?: boolean;
}

export function createTerminalSurface(
  stdout: NodeJS.WritableStream,
  options: TerminalSurfaceOptions = {},
): TerminalSurface {
  const useAltScreen = options.useAltScreen ?? true;
  let entered = false;
  let cursorVisible = true;
  let logoVisible = false;
  let lastBody = '';
  let lastFrameDurationMs = 0;

  return {
    get entered(): boolean {
      return entered;
    },

    get lastFrameDurationMs(): number {
      return lastFrameDurationMs;
    },

    enter(): void {
      if (entered) return;
      entered = true;
      cursorVisible = false;
      lastBody = '';
      stdout.write(`${useAltScreen ? ALT_SCREEN_ENTER : ''}${CURSOR_HIDE}`);
    },

    paint(lines: readonly string[], showLogo = false): void {
      if (!entered) return;
      const body = lines.map((line) => `${line}${CLEAR_TO_EOL}`).join('\n');
      if (body === lastBody && showLogo === logoVisible) return;
      const graphic = showLogo === logoVisible ? '' : showLogo ? showTuiLogo() : clearTuiLogo();

      const payload = `${SYNC_START}${CURSOR_HOME}${body}${CLEAR_BELOW}${graphic}${SYNC_END}`;
      const start = performance.now();
      stdout.write(payload);
      lastFrameDurationMs = performance.now() - start;
      lastBody = body;
      logoVisible = showLogo;
    },

    setCursorVisible(visible: boolean): void {
      if (!entered || cursorVisible === visible) return;
      cursorVisible = visible;
      stdout.write(visible ? CURSOR_SHOW : CURSOR_HIDE);
    },

    leave(): void {
      if (!entered) return;
      entered = false;
      lastBody = '';
      cursorVisible = true;
      if (logoVisible) stdout.write(clearTuiLogo());
      logoVisible = false;
      stdout.write(`${CURSOR_SHOW}${useAltScreen ? ALT_SCREEN_LEAVE : '\n'}`);
    },
  };
}

export interface InlineSpinner {
  update(label: string): void;
  stop(): void;
}

export function createInlineSpinner(
  stdout: NodeJS.WritableStream,
  options: { readonly color: boolean; readonly reducedMotion: boolean; readonly isTTY: boolean },
): InlineSpinner {
  if (!options.isTTY) {
    return {
      update: () => undefined,
      stop: () => undefined,
    };
  }

  let frameIdx = 0;
  let currentLabel = '';
  let timer: ReturnType<typeof setInterval> | null = null;
  let active = false;

  const draw = (): void => {
    const glyph = options.reducedMotion
      ? muted('·', options.color)
      : accent(SPINNER_FRAMES[frameIdx % SPINNER_FRAMES.length] ?? '◐', options.color);
    stdout.write(`\r\x1b[2K${glyph} ${currentLabel}`);
  };

  return {
    update(label: string): void {
      currentLabel = label;
      active = true;
      draw();
      if (!options.reducedMotion && timer === null) {
        timer = setInterval(() => {
          frameIdx = (frameIdx + 1) % SPINNER_FRAMES.length;
          draw();
        }, MOTION_TIMING.spinnerMs);
      }
    },

    stop(): void {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (active) {
        active = false;
        stdout.write('\r\x1b[2K');
      }
    },
  };
}
