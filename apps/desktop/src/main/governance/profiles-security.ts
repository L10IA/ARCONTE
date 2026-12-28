import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { ipcMain } from 'electron';
import {
  ProfilesSecurityError,
  type AnalyzeEfficiencyInput,
  type AssignProfileInput,
  type RecordDemonstrationInput,
  type RunSupplyChainAuditInput,
} from '../../../../../packages/contracts/src/profiles-and-security.ts';
import type { ProfilesAndSecurityService } from '../../../../../packages/core/src/profiles-and-security-service.ts';
import { desktopChannels } from '../../desktop-api.ts';
import {
  type AssertSender,
  asRecord,
  assertSafeIpcLocalPath,
  checkedIpcRecord,
  maskSnapshotStatePath,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

export { resolveObservedRuns } from '../../../../../packages/core/src/observed-run-samples.ts';

const PROFILES_SECURITY_METHODS = new Set([
  'getSnapshot',
  'assignProfile',
  'recordDemonstration',
  'analyzeTokenEfficiency',
  'runSupplyChainAudit',
]);

export function registerProfilesSecurity(
  assertSender: AssertSender,
  profilesSecurity: ProfilesAndSecurityService,
): void {
  handleDesktopIpc(ipcMain, desktopChannels.profilesSecurity, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !PROFILES_SECURITY_METHODS.has(method)) {
        throw new Error(`Operación de perfiles y seguridad desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      switch (method) {
        case 'getSnapshot':
          return maskSnapshotStatePath(await profilesSecurity.getSnapshot());
        case 'assignProfile':
          return maskSnapshotStatePath(
            await profilesSecurity.assignProfile(asRecord(input) as unknown as AssignProfileInput),
          );
        case 'recordDemonstration':
          return maskSnapshotStatePath(
            await profilesSecurity.recordDemonstration(asRecord(input) as unknown as RecordDemonstrationInput),
          );
        case 'analyzeTokenEfficiency':
          return await profilesSecurity.analyzeTokenEfficiency(
            input && typeof input === 'object' && !Array.isArray(input)
              ? (input as AnalyzeEfficiencyInput)
              : undefined,
          );
        case 'runSupplyChainAudit': {
          let parsed: RunSupplyChainAuditInput | undefined;
          if (input !== undefined && input !== null) {
            const onAuditError = (msg: string) => new ProfilesSecurityError('invalid-input', msg);
            const rec = checkedIpcRecord(input, ['repoRoot'], { onError: onAuditError });
            if (rec.repoRoot !== undefined) {
              assertSafeIpcLocalPath(rec.repoRoot, 'repoRoot', onAuditError);
            }
            parsed = rec as RunSupplyChainAuditInput;
          }
          return await profilesSecurity.runSupplyChainAudit(parsed);
        }
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de perfiles y seguridad.');
    }
  });
}
