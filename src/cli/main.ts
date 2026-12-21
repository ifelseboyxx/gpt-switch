import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import { createPlatformKeyring } from '../keyring/index.ts';
import { runDoctor } from '../service/doctor.ts';
import { resolveSavedAccount, resolveSwitchTarget } from '../service/guards.ts';
import { createAccountSwitcherService } from '../service/switcher.ts';
import type { CliLocale, CliRuntimeDeps, RefreshQuotaResult, SwitchGuardPrompt } from '../types.ts';
import { parseCliArgs } from './args.ts';
import { formatDiagnostic } from './diagnostics.ts';
import {
  formatAccountList,
  formatCurrentStatus,
  formatDoctorReport,
  formatHelpText,
  formatLogoutResult,
  formatRemoveResult,
  formatRenameResult,
  formatSaveResult,
  formatSwitchResult,
} from './format.ts';
import { runCliGuidedAdd } from './guided-add.ts';
import { getCliMessages } from './i18n-cli.ts';
import {
  formatProcessDetails,
  formatProcessSummary,
  formatSwitchPhaseText,
  getTuiMessages,
  resolveCliLocale,
} from './i18n.ts';
import { detectTerminalLogoMode } from './logo.ts';
import { createInlineSpinner, isReducedMotion } from './motion.ts';
import { askYesNo } from './prompts.ts';
import { formatQuotaDetailLine, formatQuotaReport } from './quota-format.ts';
import { runInteractiveTui } from './tui.ts';
import { GLYPH, danger, formatIdentity, formatSessionIdentity, muted, warning } from './ui-tokens.ts';

const DEFAULT_REPORT_WIDTH = 80;

function writeJson(stream: NodeJS.WritableStream, payload: unknown): void {
  stream.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function shouldUseColor(noColorFlag: boolean, isTTY: boolean, env: NodeJS.ProcessEnv): boolean {
  if (noColorFlag) return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR.length > 0) return false;
  return isTTY;
}

export async function runCli(argv: readonly string[], deps: CliRuntimeDeps = {}): Promise<number> {
  const stdin = deps.stdin ?? process.stdin;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const env = deps.env ?? process.env;
  let color = false;
  let locale: CliLocale = 'en';
  try {
    const parsed = parseCliArgs(argv);
    const interactiveOutput = parsed.command === 'add' && parsed.json ? stderr : stdout;
    const isTTY =
      deps.isTTY ??
      (Boolean((interactiveOutput as NodeJS.WriteStream).isTTY) && Boolean((stdin as NodeJS.ReadStream).isTTY));
    locale = resolveCliLocale(parsed.lang);
    const c = getCliMessages(locale);
    color = shouldUseColor(parsed.noColor, isTTY, env);
    const reducedMotion = isReducedMotion(env, color);
    const terminalWidth = (stdout as NodeJS.WriteStream).columns ?? DEFAULT_REPORT_WIDTH;

    if (parsed.command === 'help') {
      stdout.write(formatHelpText(locale));
      return 0;
    }
    if (parsed.command === 'version') {
      stdout.write(`${APP_NAME} ${APP_VERSION}\n`);
      return 0;
    }

    const keyring = deps.keyring ?? createPlatformKeyring({ env });
    const service =
      deps.service ??
      createAccountSwitcherService({
        keyring,
        activeStore: deps.activeStore,
        env,
      });
    const confirmProceed =
      isTTY && (!parsed.json || parsed.command === 'add')
        ? async (prompt: SwitchGuardPrompt): Promise<boolean> => {
            if (prompt.reason === 'unsaved-active') return false;
            const t = getTuiMessages(locale);
            let notice: string;
            let question = c.promptContinueAnyway;
            if (prompt.reason === 'process-probe-failed') {
              notice = t.confirmProbeFailedHint;
            } else {
              const procs = prompt.processes ?? [];
              const details = formatProcessDetails(procs, t);
              const managed =
                parsed.command === 'use'
                  ? procs.filter(
                      (p) =>
                        (parsed.restartApp && p.kind === 'codex-app') ||
                        (parsed.restartDaemon && p.kind === 'codex-daemon'),
                    )
                  : [];
              const unmanaged = procs.filter((p) => !managed.includes(p));
              if (managed.length > 0 && unmanaged.length === 0) {
                notice = c.runningManagedOnly(details, formatProcessSummary(managed, t));
                question = c.promptStopAndSwitch;
              } else if (managed.length > 0) {
                notice = c.runningManagedMixed(
                  details,
                  formatProcessSummary(managed, t),
                  formatProcessDetails(unmanaged, t),
                );
              } else {
                notice = c.runningSessions(details);
              }
            }
            interactiveOutput.write(`${warning(GLYPH.warn, color)} ${notice}\n`);
            return askYesNo({ input: stdin, output: interactiveOutput }, question, false);
          }
        : undefined;

    if (
      parsed.command === 'tui' &&
      isTTY &&
      !parsed.json &&
      typeof (stdin as NodeJS.ReadStream).setRawMode === 'function'
    ) {
      return await runInteractiveTui(service, {
        stdin: stdin as NodeJS.ReadStream,
        stdout: stdout as NodeJS.WriteStream,
        color,
        env,
        locale,
      });
    }

    if (parsed.command === 'list' || parsed.command === 'tui') {
      const list = await service.listAccounts();
      if (parsed.json) {
        writeJson(stdout, list);
      } else {
        stdout.write(formatAccountList(list.accounts, list.status, { color, locale }));
      }
      return 0;
    }

    const refreshQuota = async (): Promise<RefreshQuotaResult> => {
      const controller = new AbortController();
      const onSigint = (): void => controller.abort();
      process.once('SIGINT', onSigint);
      const spinner = createInlineSpinner(stdout, { color, reducedMotion, isTTY: isTTY && !parsed.json });
      spinner.update(c.spinnerFetchingQuota);
      try {
        return await service.refreshActiveQuota({ signal: controller.signal });
      } finally {
        spinner.stop();
        process.removeListener('SIGINT', onSigint);
      }
    };

    if (parsed.command === 'quota') {
      const result = await refreshQuota();
      if (parsed.json) writeJson(stdout, result);
      else stdout.write(formatQuotaReport(result, color, Date.now(), locale, terminalWidth));
      return 0;
    }

    if (parsed.command === 'current') {
      const refreshed = parsed.quota ? await refreshQuota() : null;
      const status = await service.getCurrentStatus();
      if (parsed.json) {
        writeJson(stdout, refreshed !== null ? { ...status, quota: refreshed.quota } : status);
      } else {
        stdout.write(formatCurrentStatus(status, { color, locale }));
        if (refreshed !== null && !refreshed.persisted) {
          const detail = formatQuotaDetailLine(refreshed.quota, color, Date.now(), locale);
          stdout.write(`  ${muted(c.labelQuota, color)}  ${detail}\n`);
        }
      }
      return 0;
    }

    if (parsed.command === 'save') {
      const alias = parsed.alias ?? parsed.positionals[0];
      const result = await service.saveCurrentAccount({ alias });
      if (parsed.json) {
        writeJson(stdout, result);
      } else {
        stdout.write(formatSaveResult(result, { color, locale }));
      }
      return 0;
    }

    if (parsed.command === 'add') {
      if (confirmProceed === undefined) throw new Error(c.errAddRequiresTty);
      return await runCliGuidedAdd(service, stdin, interactiveOutput, {
        alias: parsed.alias ?? parsed.positionals[0],
        force: parsed.force,
        discardUnsaved: parsed.discardUnsaved,
        jsonOutput: parsed.json ? stdout : undefined,
        color,
        reducedMotion,
        confirmProceed,
        locale,
      });
    }

    if (parsed.command === 'use' || parsed.command === 'logout') {
      let target = parsed.positionals[0] ?? '';
      if (parsed.command === 'use' && target.trim().length === 0) throw new Error(c.errMissingTargetUse);

      let expectedActiveFingerprint: string | null | undefined;
      let autoSaveUnsaved = false;
      if (isTTY && !parsed.json && !parsed.discardUnsaved) {
        const list = await service.listAccounts();
        const { status } = list;
        expectedActiveFingerprint = status.credential?.payloadFingerprint ?? null;
        if (status.unsaved && status.credential !== null) {
          const destination =
            parsed.command === 'use' ? resolveSwitchTarget(list, status.matchedAccount, target) : null;
          const identity = formatSessionIdentity(status.credential, c.currentSessionFallback);
          const prompt =
            destination === null
              ? c.promptSaveUnsavedLogout(identity)
              : c.promptSaveUnsavedSwitch(identity, destination.alias);
          if (!(await askYesNo({ input: stdin, output: stdout }, prompt, true))) {
            stdout.write(`${muted(GLYPH.dot, color)} ${c.cancelled}\n`);
            return 1;
          }
          if (destination !== null) target = destination.id;
          autoSaveUnsaved = true;
        }
      }

      const options = {
        force: parsed.force,
        discardUnsaved: parsed.discardUnsaved,
        autoSaveUnsaved,
        expectedActiveFingerprint,
      };
      if (parsed.command === 'logout') {
        const result = await service.logoutActiveAccount({ ...options, confirmProceed });
        if (parsed.json) writeJson(stdout, result);
        else stdout.write(formatLogoutResult(result, { color, locale }));
        return 0;
      }

      const spinner = createInlineSpinner(stdout, { color, reducedMotion, isTTY: isTTY && !parsed.json });
      try {
        const result = await service.switchAccount(target, {
          ...options,
          restartApp: parsed.restartApp,
          restartDaemon: parsed.restartDaemon,
          confirmProceed:
            confirmProceed !== undefined
              ? async (prompt) => {
                  spinner.stop();
                  return confirmProceed(prompt);
                }
              : undefined,
          onPhase: (phase, detail) => {
            spinner.update(formatSwitchPhaseText(phase, detail, locale));
          },
        });
        spinner.stop();
        let quotaError: string | null = null;
        let refreshed: RefreshQuotaResult | null = null;
        if (parsed.quota) {
          refreshed = await refreshQuota().catch((err: unknown) => {
            quotaError = formatDiagnostic(err, 'Quota refresh failed.', locale);
            return null;
          });
        }
        if (parsed.json) {
          const jsonPayload = {
            ...result,
            runningProcesses: result.runningProcesses.map(({ pid, kind, host }) => ({
              pid,
              kind,
              ...(host !== undefined ? { host } : {}),
            })),
            ...(parsed.quota ? { quota: refreshed?.quota ?? null } : {}),
          };
          writeJson(stdout, jsonPayload);
        } else {
          stdout.write(formatSwitchResult(result, { color, locale }));
          if (refreshed !== null) {
            const detail = formatQuotaDetailLine(refreshed.quota, color, Date.now(), locale);
            stdout.write(`  ${muted(c.labelQuota, color)}  ${detail}\n`);
          }
          if (quotaError !== null)
            stdout.write(`${warning(GLYPH.warn, color)} ${c.switchQuotaRefreshFailed(quotaError)}\n`);
        }
        return 0;
      } catch (err: unknown) {
        spinner.stop();
        throw err;
      }
    }

    if (parsed.command === 'rename') {
      const target = parsed.positionals[0];
      const nextAlias = parsed.positionals[1];
      if (target === undefined || nextAlias === undefined) {
        throw new Error(c.errUsageRename);
      }
      const result = await service.renameAccount(target, nextAlias);
      if (parsed.json) {
        writeJson(stdout, result);
      } else {
        stdout.write(formatRenameResult(result, { color, locale }));
      }
      return 0;
    }

    if (parsed.command === 'remove') {
      let target = parsed.positionals[0];
      if (target === undefined) {
        throw new Error(c.errUsageRemove);
      }
      if (isTTY && parsed.json && !parsed.force) {
        throw new Error(c.errRemoveJsonRequiresForce);
      }
      if (isTTY && !parsed.json && !parsed.force) {
        const list = await service.listAccounts();
        const found = resolveSavedAccount(list.accounts, target);
        const label = formatIdentity(found);
        target = found.id;
        const confirmed = await askYesNo({ input: stdin, output: stdout }, c.promptConfirmRemove(label), false);
        if (!confirmed) {
          stdout.write(`${muted(GLYPH.dot, color)} ${c.removalCancelled}\n`);
          return 1;
        }
      }
      const result = await service.removeAccount(target);
      if (parsed.json) {
        writeJson(stdout, result);
      } else {
        stdout.write(formatRemoveResult(result, { color, locale }));
      }
      return 0;
    }

    const report =
      deps.runDoctorFn !== undefined
        ? await deps.runDoctorFn()
        : await runDoctor({ keyring, activeStore: deps.activeStore, env });
    if (parsed.json) {
      writeJson(stdout, report);
    } else {
      const columns = (stdout as NodeJS.WriteStream).columns ?? 0;
      const logoMode = columns >= 70 ? detectTerminalLogoMode(color, env) : 'none';
      stdout.write(formatDoctorReport(report, { color, locale, logoMode }));
    }
    return report.ok ? 0 : 1;
  } catch (err: unknown) {
    const detail = formatDiagnostic(err, locale === 'zh' ? '命令执行失败。' : 'Command failed.', locale);
    stderr.write(`${danger(GLYPH.fail, color)} ${detail}\n`);
    return 1;
  }
}
