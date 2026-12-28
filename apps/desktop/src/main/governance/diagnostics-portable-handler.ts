import {
  authorizedRepairActionIds,
  DiagnosticsPortableError,
  type ExecuteAuthorizedRepairActionInput,
  type ExportEncryptedPortableBundleInput,
  type ExportPortableBundleInput,
  type ImportPortableBundleInput,
  type PortableInspectionOptions,
  type RunIntegrationDiagnosticsInput,
} from '../../../../../packages/contracts/src/diagnostics-portable.ts';
import type { DiagnosticsPortableService } from '../../../../../packages/core/src/diagnostics-portable-service.ts';
import {
  assertSafeIpcLocalPath,
  checkedIpcRecord,
  maskIpcPath,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const onInvalidInput = (msg: string) => new DiagnosticsPortableError('invalid-input', msg);

const DIAGNOSTICS_PORTABLE_METHODS = new Set([
  'getSnapshot',
  'runIntegrationDiagnostics',
  'exportPortableBundle',
  'exportEncryptedPortableBundle',
  'verifyPortableBundle',
  'previewPortableImport',
  'importPortableBundle',
  'executeAuthorizedRepairAction',
]);

function resolveBundleInspectArgs(input: unknown): {
  bundlePath: string;
  options: PortableInspectionOptions | undefined;
} {
  if (typeof input === 'string') {
    return {
      bundlePath: assertSafeIpcLocalPath(input, 'bundlePath', onInvalidInput),
      options: undefined,
    };
  }
  const rec = checkedIpcRecord(input, ['bundlePath', 'options'], { onError: onInvalidInput });
  const bundlePath = assertSafeIpcLocalPath(rec.bundlePath, 'bundlePath', onInvalidInput);
  let options: PortableInspectionOptions | undefined;
  if (rec.options !== undefined) {
    const parsedOptions = checkedIpcRecord(rec.options, ['passphrase', 'targetDataRoot'], { onError: onInvalidInput });
    if (parsedOptions.targetDataRoot !== undefined) {
      assertSafeIpcLocalPath(parsedOptions.targetDataRoot, 'targetDataRoot', onInvalidInput);
    }
    options = parsedOptions as PortableInspectionOptions;
  }
  return { bundlePath, options };
}

/** Construye el despachador IPC de diagnóstico, reparación autorizada (E8-1) y portabilidad cifrada/importación (E8-2). */
export function createDiagnosticsPortableHandler(
  diagnosticsPortable: DiagnosticsPortableService,
): (method: unknown, input: unknown) => Promise<unknown> {
  return async (method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !DIAGNOSTICS_PORTABLE_METHODS.has(method)) {
        throw new Error(`Operación de diagnóstico portable desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input, [], { onError: onInvalidInput });
      switch (method) {
        case 'getSnapshot': {
          if (input !== undefined && input !== null) {
            checkedIpcRecord(input, [], { onError: onInvalidInput });
          }
          const snap = await diagnosticsPortable.getSnapshot();
          return { ...snap, statePath: maskIpcPath(snap.statePath) };
        }
        case 'runIntegrationDiagnostics': {
          let parsed: RunIntegrationDiagnosticsInput | undefined;
          if (input !== undefined && input !== null) {
            const rec = checkedIpcRecord(input, ['repoRoot'], { onError: onInvalidInput });
            if (rec.repoRoot !== undefined) {
              assertSafeIpcLocalPath(rec.repoRoot, 'repoRoot', onInvalidInput);
            }
            parsed = rec as RunIntegrationDiagnosticsInput;
          }
          return await diagnosticsPortable.runIntegrationDiagnostics(parsed);
        }
        case 'exportPortableBundle': {
          const rec = checkedIpcRecord(input, ['projectId', 'projectName', 'outputPath'], { onError: onInvalidInput });
          assertSafeIpcLocalPath(rec.outputPath, 'outputPath', onInvalidInput);
          return await diagnosticsPortable.exportPortableBundle(rec as unknown as ExportPortableBundleInput);
        }
        case 'exportEncryptedPortableBundle': {
          const rec = checkedIpcRecord(input, ['projectId', 'projectName', 'outputPath', 'passphrase'], { onError: onInvalidInput });
          assertSafeIpcLocalPath(rec.outputPath, 'outputPath', onInvalidInput);
          return await diagnosticsPortable.exportEncryptedPortableBundle(rec as unknown as ExportEncryptedPortableBundleInput);
        }
        case 'verifyPortableBundle': {
          const { bundlePath, options } = resolveBundleInspectArgs(input);
          return await diagnosticsPortable.verifyPortableBundle(bundlePath, options);
        }
        case 'previewPortableImport': {
          const { bundlePath, options } = resolveBundleInspectArgs(input);
          return await diagnosticsPortable.previewPortableImport(bundlePath, options);
        }
        case 'importPortableBundle': {
          const rec = checkedIpcRecord(input, ['bundlePath', 'targetDataRoot', 'passphrase', 'confirmImport'], { onError: onInvalidInput });
          if (rec.confirmImport !== true) {
            throw new DiagnosticsPortableError('security-violation', 'La importación requiere confirmación explícita.');
          }
          assertSafeIpcLocalPath(rec.bundlePath, 'bundlePath', onInvalidInput);
          assertSafeIpcLocalPath(rec.targetDataRoot, 'targetDataRoot', onInvalidInput);
          return await diagnosticsPortable.importPortableBundle(rec as unknown as ImportPortableBundleInput);
        }
        case 'executeAuthorizedRepairAction': {
          const repairInput = checkedIpcRecord(input, ['actionId', 'authorized', 'targetStoreId'], { onError: onInvalidInput }) as unknown as ExecuteAuthorizedRepairActionInput;
          if (repairInput.authorized !== true) {
            throw new DiagnosticsPortableError('security-violation', 'La reparación requiere autorización explícita.');
          }
          if (repairInput.targetStoreId !== undefined) {
            throw new DiagnosticsPortableError('invalid-input', 'La reparación de caché no admite otro almacén.');
          }
          if (
            typeof repairInput.actionId !== 'string' ||
            !(authorizedRepairActionIds as readonly string[]).includes(repairInput.actionId)
          ) {
            throw new DiagnosticsPortableError('invalid-input', 'Acción de reparación desconocida.');
          }
          return await diagnosticsPortable.executeAuthorizedRepairAction(repairInput);
        }
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de diagnóstico portable.');
    }
  };
}
