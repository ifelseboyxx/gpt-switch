import { chooseDefaultAlias, isSameCredential } from '../service/guards.ts';
import type {
  AccountSwitcherService,
  CliLocale,
  DecodedCodexCredential,
  PreparedAddSession,
  SwitchGuardPrompt,
} from '../types.ts';
import { formatDiagnostic } from './diagnostics.ts';
import { formatSaveResult } from './format.ts';
import { getCliMessages, type CliMessages } from './i18n-cli.ts';
import { MOTION_TIMING, createInlineSpinner } from './motion.ts';
import { askText, askYesNo } from './prompts.ts';
import { GLYPH, accent, formatSessionIdentity, muted, success, warning } from './ui-tokens.ts';

function waitForNewSignIn(
  service: AccountSwitcherService,
  previousSummary: DecodedCodexCredential | null,
  stdin: NodeJS.ReadableStream,
  stdout: NodeJS.WritableStream,
  options: { readonly color: boolean; readonly reducedMotion: boolean; readonly messages: CliMessages },
): Promise<DecodedCodexCredential | null> {
  return new Promise((resolve, reject) => {
    const spinner = createInlineSpinner(stdout, {
      color: options.color,
      reducedMotion: options.reducedMotion,
      isTTY: true,
    });
    const ttyIn = stdin as NodeJS.ReadStream;
    const canRaw = Boolean(ttyIn.isTTY) && typeof ttyIn.setRawMode === 'function';
    const wasRaw = ttyIn.isRaw === true;
    let finished = false;
    let inFlight = false;
    let lastSameWarning = false;

    const done = (cred: DecodedCodexCredential | null, error?: Error): void => {
      if (finished) return;
      finished = true;
      clearInterval(pollTimer);
      process.removeListener('SIGINT', onSigint);
      if (canRaw) {
        stdin.removeListener('data', onData);
        if (!wasRaw) {
          ttyIn.setRawMode(false);
        }
        stdin.pause();
      }
      spinner.stop();
      if (error !== undefined) reject(error);
      else resolve(cred);
    };

    const onSigint = (): void => {
      done(null);
    };

    const onData = (buf: Buffer): void => {
      const key = buf.toString('utf8');
      if (key === '\u001b' || key === '\u0003') {
        done(null);
      }
    };

    process.once('SIGINT', onSigint);
    if (canRaw) {
      ttyIn.setRawMode(true);
      stdin.resume();
      stdin.on('data', onData);
    }
    spinner.update(options.messages.addWaitingSpinner);

    const pollTimer = setInterval(() => {
      if (finished || inFlight) return;
      inFlight = true;
      void service
        .probeActiveCredential()
        .then((cred) => {
          inFlight = false;
          if (finished || cred === null) return;
          if (isSameCredential(previousSummary, cred)) {
            if (!lastSameWarning) {
              lastSameWarning = true;
              spinner.update(
                options.messages.addSameAccountSpinner(formatSessionIdentity(cred, options.messages.unknownAccount)),
              );
            }
            return;
          }
          done(cred);
        })
        .catch((err: unknown) => done(null, err instanceof Error ? err : new Error(String(err))));
    }, MOTION_TIMING.addPollMs);
  });
}

export async function runCliGuidedAdd(
  service: AccountSwitcherService,
  stdin: NodeJS.ReadableStream,
  stdout: NodeJS.WritableStream,
  options: {
    readonly alias?: string;
    readonly force: boolean;
    readonly discardUnsaved: boolean;
    readonly jsonOutput?: NodeJS.WritableStream;
    readonly color: boolean;
    readonly reducedMotion: boolean;
    readonly interactive: boolean;
    readonly locale?: CliLocale;
  },
): Promise<number> {
  const locale = options.locale ?? 'en';
  const c = getCliMessages(locale);
  if (!options.interactive) {
    throw new Error(c.errAddRequiresTty);
  }

  const confirmProceed = async (prompt: SwitchGuardPrompt): Promise<boolean> => {
    stdout.write(`${warning(GLYPH.warn, options.color)} ${c.guardPromptMessage(prompt)}\n`);
    return askYesNo({ input: stdin, output: stdout }, c.promptContinueAnyway, false);
  };

  let prepareCancelled = false;
  const onPrepareSigint = (): void => {
    prepareCancelled = true;
  };
  process.once('SIGINT', onPrepareSigint);
  let prepared: PreparedAddSession;
  try {
    prepared = await service.prepareAddAccount({
      force: options.force,
      discardUnsaved: options.discardUnsaved,
      autoSaveUnsaved: !options.discardUnsaved,
      confirmProceed,
    });
  } finally {
    process.removeListener('SIGINT', onPrepareSigint);
  }

  const cancel = async (): Promise<number> => {
    let message = c.addCancelled;
    try {
      const restored = await service.rollbackAddAccount(prepared);
      const { credential, unsaved } = await service.getCurrentStatus();
      const previous =
        credential !== null && credential.payloadFingerprint === prepared.previousSummary?.payloadFingerprint;
      if (restored && previous) message = c.addCancelledRestored;
      else if (credential !== null && !previous) message = unsaved ? c.addCancelledUnsaved : c.addCancelledKept;
      else if (restored) message = c.addRestoreUnconfirmed;
    } catch (err: unknown) {
      const detail = formatDiagnostic(err, '', locale);
      throw new Error(`${c.addRestoreUnconfirmed} ${detail}`.trim(), { cause: err });
    }
    stdout.write(`${prepareCancelled ? '\n' : ''}${muted(GLYPH.dot, options.color)} ${message}\n`);
    return 1;
  };

  if (prepareCancelled) return cancel();

  if (prepared.autoSavedAccount !== undefined && prepared.autoSavedAccount !== null) {
    stdout.write(`${success(GLYPH.ok, options.color)} ${c.addAutoSaved(prepared.autoSavedAccount.alias)}\n`);
  } else if (prepared.previousAccount !== null) {
    stdout.write(`${accent(GLYPH.dot, options.color)} ${c.addBackedUp(prepared.previousAccount.alias)}\n`);
  }

  stdout.write(
    [
      `${accent(`${GLYPH.brand} ${c.addTitle}`, options.color)} ${muted(c.addSubtitle, options.color)}`,
      c.addInstruction,
      '',
    ].join('\n'),
  );

  const detected = await waitForNewSignIn(service, prepared.previousSummary, stdin, stdout, {
    color: options.color,
    reducedMotion: options.reducedMotion,
    messages: c,
  }).catch(async (err: unknown) => {
    await cancel();
    throw err;
  });

  if (detected === null) return cancel();

  stdout.write(
    `${success(GLYPH.ok, options.color)} ${c.addDetected(formatSessionIdentity(detected, c.unknownAccount))}\n`,
  );

  let chosenAlias = options.alias;
  if (chosenAlias === undefined) {
    const list = await service.listAccounts();
    const suggested =
      list.status.credential?.payloadFingerprint === detected.payloadFingerprint && list.status.matchedAccount !== null
        ? list.status.matchedAccount.alias
        : chooseDefaultAlias(detected, list.accounts);
    const aliasReply = await askText({ input: stdin, output: stdout }, c.addAliasPrompt(suggested), {
      cancelOnEsc: true,
    });
    if (aliasReply === null) return cancel();
    const trimmed = aliasReply.trim();
    chosenAlias = trimmed.length > 0 ? trimmed : suggested;
  }

  const saved = await service.completeAddAccount(prepared, {
    alias: chosenAlias,
    expectedPayloadFingerprint: detected.payloadFingerprint,
  });
  if (options.jsonOutput !== undefined) {
    options.jsonOutput.write(`${JSON.stringify(saved, null, 2)}\n`);
  } else {
    stdout.write(formatSaveResult(saved, { color: options.color, locale }));
  }
  return 0;
}
