import { MAX_ALIAS_LENGTH } from '../core/constants.ts';
import { AliasValidationError } from '../core/guards.ts';
import { analyzeRunningProcesses } from '../process/policy.ts';
import type { CliLocale } from '../types.ts';
import { formatDiagnostic } from './diagnostics.ts';
import type { TuiActions } from './tui-actions.ts';
import type { TuiMode } from './tui-view.ts';

export async function handleModalKey(
  mode: Exclude<TuiMode, { kind: 'idle' }>,
  key: string,
  actions: TuiActions,
  update: (next: TuiMode) => void,
  locale: CliLocale,
): Promise<void> {
  const escape = key === '\u001b';
  const enter = key === '\r' || key === '\n';
  const lower = key.toLowerCase();

  if (mode.kind === 'guided-add') {
    if (escape || lower === 'q') await actions.cancelGuidedAdd();
    return;
  }
  if (mode.kind === 'input') {
    if (escape) {
      if (mode.purpose === 'add-alias') await actions.cancelGuidedAdd();
      else update({ kind: 'idle' });
    } else if (enter) {
      if (!mode.error) await actions.submitInput();
    } else if (key === '\u007f' || key === '\b') {
      update({ ...mode, value: mode.value.slice(0, -1), error: undefined });
    } else if (key === '\u0015') {
      update({ ...mode, value: '', error: undefined });
    } else if (/^[\x20-\x7e]+$/.test(key)) {
      const value = mode.value + key;
      if (value.length > MAX_ALIAS_LENGTH) {
        const issue = new AliasValidationError('length', `Use up to ${MAX_ALIAS_LENGTH} characters.`);
        update({ ...mode, error: formatDiagnostic(issue, '', locale) });
      } else update({ ...mode, value, error: undefined });
    } else if (!key.startsWith('\u001b')) {
      const issue = new AliasValidationError('characters', 'Use letters A-Z, numbers or . _ @ + -');
      update({ ...mode, error: formatDiagnostic(issue, '', locale) });
    }
    return;
  }
  if (mode.kind === 'working') return;
  if (escape || lower === 'n' || (mode.kind === 'confirm-remove' && lower === 'd')) {
    update({ kind: 'idle' });
    return;
  }
  if (mode.kind === 'confirm-remove') {
    if (lower === 'y') await actions.executeRemove(mode.target);
    return;
  }
  if (mode.kind === 'confirm-add-running') {
    if (enter || lower === 'r') await actions.startGuidedAdd();
    else if (lower === 'f') await actions.startGuidedAdd({ force: true });
    return;
  }
  const { target, expectedActiveFingerprint } = mode;
  if (mode.kind === 'confirm-switch-unsaved') {
    if (enter || lower === 's') {
      await actions.confirmSwitchUnsaved(target, { autoSaveUnsaved: true, expectedActiveFingerprint });
    }
    return;
  }
  const guard = analyzeRunningProcesses(mode.processes, mode.probeFailed === true);
  if (guard.kind === 'restartable-only') {
    if (enter) {
      await actions.executeSwitch(target, {
        autoSaveUnsaved: mode.autoSaveUnsaved,
        expectedActiveFingerprint,
        restartApp: guard.hasApp,
        restartDaemon: guard.hasDaemon,
        ignoreMissingRestartTargets: true,
        confirmProceed: (prompt) => {
          if (prompt.reason !== 'running-processes' || prompt.processes === undefined) {
            return Promise.resolve(false);
          }
          const live = analyzeRunningProcesses(prompt.processes);
          if (live.kind === 'daemon-only') {
            return Promise.resolve(guard.hasDaemon);
          }
          return Promise.resolve(
            live.kind === 'restartable-only' && (!live.hasApp || guard.hasApp) && (!live.hasDaemon || guard.hasDaemon),
          );
        },
      });
      return;
    }
    if (lower === 'r') {
      await actions.recheckSwitchRunning(mode);
      return;
    }
    if (lower === 'f') {
      await actions.executeSwitch(target, {
        force: true,
        autoSaveUnsaved: mode.autoSaveUnsaved,
        expectedActiveFingerprint,
      });
    }
    return;
  }
  if (enter || lower === 'r') {
    await actions.recheckSwitchRunning(mode);
    return;
  }
  if (lower === 'f') {
    await actions.executeSwitch(target, {
      force: true,
      autoSaveUnsaved: mode.autoSaveUnsaved,
      expectedActiveFingerprint,
    });
  }
}
