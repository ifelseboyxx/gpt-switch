import { chooseDefaultAlias, isSameCredential } from '../service/guards.ts';
import type {
  AccountSwitcherService,
  CliLocale,
  DecodedCodexCredential,
  PreparedAddSession,
  ProcessRestartPolicy,
  SaveAccountResult,
  SwitchAccountOptions,
} from '../types.ts';
import { formatDiagnostic, isAliasInputError } from './diagnostics.ts';
import { formatSaveResult } from './format.ts';
import { getCliMessages, type CliMessages } from './i18n-cli.ts';
import { formatDaemonRestartReason } from './i18n.ts';
import { MOTION_TIMING, createInlineSpinner } from './motion.ts';
import { askText, askUnsavedAction } from './prompts.ts';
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
    readonly restartDaemon: ProcessRestartPolicy;
    readonly jsonOutput?: NodeJS.WritableStream;
    readonly color: boolean;
    readonly reducedMotion: boolean;
    readonly confirmProceed: NonNullable<SwitchAccountOptions['confirmProceed']>;
    readonly locale?: CliLocale;
  },
): Promise<number> {
  const locale = options.locale ?? 'en';
  const c = getCliMessages(locale);

  let expectedActiveFingerprint: string | null | undefined;
  let autoSaveUnsaved = false;
  let discardUnsaved = options.discardUnsaved;
  if (!options.discardUnsaved) {
    const status = await service.getCurrentStatus();
    expectedActiveFingerprint = status.credential?.payloadFingerprint ?? null;
    if (status.signedIn && status.unsaved && status.credential !== null) {
      const identity = formatSessionIdentity(status.credential, c.currentSessionFallback);
      const choice = await askUnsavedAction(
        { input: stdin, output: stdout },
        c.promptSaveUnsavedAdd(identity),
        c.promptUnsavedHint,
      );
      if (choice === 'cancel') {
        stdout.write(`${muted(GLYPH.dot, options.color)} ${c.cancelled}\n`);
        return 1;
      }
      autoSaveUnsaved = choice === 'save';
      discardUnsaved = choice === 'discard';
    }
  }

  let prepareCancelled = false;
  const onPrepareSigint = (): void => {
    prepareCancelled = true;
  };
  process.once('SIGINT', onPrepareSigint);
  let prepared: PreparedAddSession;
  try {
    prepared = await service.prepareAddAccount({
      force: options.force,
      discardUnsaved,
      autoSaveUnsaved,
      expectedActiveFingerprint,
      restartDaemon: options.restartDaemon,
      confirmProceed: options.confirmProceed,
    });
  } finally {
    process.removeListener('SIGINT', onPrepareSigint);
  }

  const cancel = async (): Promise<number> => {
    let message = c.cancelled;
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
    if (prepared.daemonStopReason !== undefined) {
      stdout.write(
        `  ${warning(GLYPH.warn, options.color)} ${formatDaemonRestartReason(prepared.daemonStopReason, locale)}\n`,
      );
    }
    return 1;
  };

  if (prepareCancelled) return cancel();

  if (prepared.autoSavedAccount !== undefined && prepared.autoSavedAccount !== null) {
    stdout.write(`${success(GLYPH.ok, options.color)} ${c.addAutoSaved(prepared.autoSavedAccount.alias)}\n`);
  } else if (prepared.previousAccount !== null) {
    stdout.write(`${accent(GLYPH.dot, options.color)} ${c.addBackedUp(prepared.previousAccount.alias)}\n`);
  }

  stdout.write([accent(`${GLYPH.brand} ${c.addTitle}`, options.color), c.addInstruction, ''].join('\n'));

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

  const complete = (alias: string) =>
    service.completeAddAccount(prepared, {
      alias,
      expectedPayloadFingerprint: detected.payloadFingerprint,
    });
  let saved: SaveAccountResult;
  if (options.alias !== undefined) {
    saved = await complete(options.alias);
  } else {
    const list = await service.listAccounts();
    const suggested =
      list.status.credential?.payloadFingerprint === detected.payloadFingerprint && list.status.matchedAccount !== null
        ? list.status.matchedAccount.alias
        : chooseDefaultAlias(detected, list.accounts);
    for (;;) {
      const reply = await askText({ input: stdin, output: stdout }, c.addAliasPrompt(suggested));
      if (reply === null) return cancel();
      try {
        saved = await complete(reply.trim().length > 0 ? reply.trim() : suggested);
        break;
      } catch (err: unknown) {
        if (!isAliasInputError(err)) throw err;
        stdout.write(warning(formatDiagnostic(err, '', locale), options.color) + '\n');
      }
    }
  }
  if (options.jsonOutput !== undefined) {
    options.jsonOutput.write(`${JSON.stringify(saved, null, 2)}\n`);
  } else {
    stdout.write(formatSaveResult(saved, { color: options.color, locale }));
  }
  return 0;
}
