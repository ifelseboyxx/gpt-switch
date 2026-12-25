import readline from 'node:readline';

export interface PromptIo {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
}

const ESCAPE_TIMEOUT_MS = 50;

export function askText(io: PromptIo, prompt: string): Promise<string | null> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: io.input,
      output: io.output,
      escapeCodeTimeout: ESCAPE_TIMEOUT_MS,
    });
    let settled = false;

    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      rl.removeListener('SIGINT', onSigint);
      rl.removeListener('close', onClose);
      io.input.removeListener('keypress', onKeypress);
      rl.close();
      resolve(value);
    };

    const onSigint = (): void => {
      io.output.write('\n');
      finish(null);
    };
    const onClose = (): void => {
      finish(null);
    };
    const onKeypress = (_str: string, key?: { readonly name?: string }): void => {
      if (key?.name === 'escape') {
        io.output.write('\n');
        finish(null);
      }
    };

    readline.emitKeypressEvents(io.input, rl);
    io.input.on('keypress', onKeypress);
    rl.once('SIGINT', onSigint);
    rl.once('close', onClose);
    rl.question(prompt, (answer) => {
      finish(answer);
    });
  });
}

export async function askYesNo(io: PromptIo, question: string, defaultYes: boolean): Promise<boolean> {
  const hint = defaultYes ? '[Y/n]' : '[y/N]';
  const answer = await askText(io, `${question} ${hint} `);
  if (answer === null) return false;
  const normalized = answer.trim().toLowerCase();
  if (normalized.length === 0) return defaultYes;
  return normalized === 'y' || normalized === 'yes';
}

export type UnsavedSessionChoice = 'save' | 'discard' | 'cancel';

export async function askUnsavedAction(io: PromptIo, question: string, hint: string): Promise<UnsavedSessionChoice> {
  const answer = await askText(io, `${question} ${hint} `);
  if (answer === null) return 'cancel';
  const normalized = answer.trim().toLowerCase();
  if (
    normalized.length === 0 ||
    normalized === 's' ||
    normalized === 'save' ||
    normalized === 'y' ||
    normalized === 'yes'
  ) {
    return 'save';
  }
  if (normalized === 'd' || normalized === 'discard') {
    return 'discard';
  }
  return 'cancel';
}
