import { MAX_ALIAS_LENGTH } from '../core/constants.ts';
import { AliasValidationError } from '../core/guards.ts';
import { analyzeRunningProcesses, DEFAULT_DAEMON_RESTART_POLICY } from '../process/policy.ts';
import type { CliLocale } from '../types.ts';
import { formatDiagnostic } from './diagnostics.ts';
import type { TuiActions } from './tui-actions.ts';
import { unsavedPolicyToServiceOptions, type TuiMode, type UnsavedDecision, type UnsavedPolicy } from './tui-view.ts';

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
  if (
    escape ||
    lower === 'n' ||
    (mode.kind === 'confirm-remove' && lower === 'd') ||
    (mode.kind === 'confirm-unsaved' && lower === 'c')
  ) {
    update({ kind: 'idle' });
    return;
  }
  if (mode.kind === 'confirm-remove') {
    if (lower === 'y') await actions.executeRemove(mode.target);
    else if (lower === 'x' && mode.isActive) {
      await actions.executeRemove(mode.target, {
        logout: true,
        expectedActiveFingerprint: mode.expectedActiveFingerprint,
      });
    }
    return;
  }
  if (mode.kind === 'confirm-unsaved') {
    const policy: UnsavedPolicy | null = enter || lower === 's' ? 'save' : lower === 'd' ? 'discard' : null;
    if (policy === null) return;
    const decision: UnsavedDecision = {
      unsavedPolicy: policy,
      expectedActiveFingerprint: mode.expectedActiveFingerprint,
    };
    if (mode.action.kind === 'switch') {
      await actions.confirmSwitchUnsaved(mode.action.target, decision);
    } else {
      await actions.startGuidedAdd(decision);
    }
    return;
  }
  if (mode.kind === 'confirm-add-running') {
    const decision: UnsavedDecision = {
      unsavedPolicy: mode.unsavedPolicy,
      expectedActiveFingerprint: mode.expectedActiveFingerprint,
    };
    if (enter || lower === 'r') await actions.startGuidedAdd(decision);
    else if (lower === 'f') await actions.startGuidedAdd({ ...decision, force: true });
    return;
  }
  const { target, expectedActiveFingerprint, unsavedPolicy } = mode;
  const unsavedOpts = unsavedPolicyToServiceOptions(unsavedPolicy);
  const guard = analyzeRunningProcesses(mode.processes, mode.probeFailed === true);
  if (guard.kind === 'restartable-only') {
    if (enter) {
      await actions.executeSwitch(target, {
        ...unsavedOpts,
        expectedActiveFingerprint,
        restartApp: guard.hasApp,
        restartDaemon: DEFAULT_DAEMON_RESTART_POLICY,
        ignoreMissingRestartTargets: true,
        confirmProceed: (prompt) => {
          if (prompt.reason !== 'running-processes' || prompt.processes === undefined) {
            return Promise.resolve(false);
          }
          const live = analyzeRunningProcesses(prompt.processes);
          if (live.kind === 'daemon-only') {
            return Promise.resolve(true);
          }
          return Promise.resolve(live.kind === 'restartable-only' && (!live.hasApp || guard.hasApp));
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
        restartDaemon: DEFAULT_DAEMON_RESTART_POLICY,
        ...unsavedOpts,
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
      restartDaemon: DEFAULT_DAEMON_RESTART_POLICY,
      ...unsavedOpts,
      expectedActiveFingerprint,
    });
  }
}
