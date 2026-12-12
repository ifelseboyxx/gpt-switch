import readline from 'node:readline';

export interface PromptIo {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
}

export interface AskTextOptions {
  readonly cancelOnEsc?: boolean;
}

export function askText(io: PromptIo, prompt: string, options: AskTextOptions = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const cancelOnEsc = options.cancelOnEsc === true;
    const rl = readline.createInterface({
      input: io.input,
      output: io.output,
      ...(cancelOnEsc ? { escapeCodeTimeout: 50 } : {}),
    });
    let settled = false;

    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      rl.removeListener('SIGINT', onSigint);
      rl.removeListener('close', onClose);
      if (cancelOnEsc) {
        io.input.removeListener('keypress', onKeypress);
      }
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

    if (cancelOnEsc) {
      readline.emitKeypressEvents(io.input, rl);
      io.input.on('keypress', onKeypress);
    }
    rl.once('SIGINT', onSigint);
    rl.once('close', onClose);
    rl.question(prompt, (answer) => {
      finish(answer);
    });
  });
}

export async function askYesNo(io: PromptIo, question: string, defaultYes: boolean = false): Promise<boolean> {
  const hint = defaultYes ? '[Y/n]' : '[y/N]';
  const answer = await askText(io, `${question} ${hint} `);
  if (answer === null) return false;
  const normalized = answer.trim().toLowerCase();
  if (normalized.length === 0) return defaultYes;
  return normalized === 'y' || normalized === 'yes';
}
