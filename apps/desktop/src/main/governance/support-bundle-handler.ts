import {
  SupportBundleError,
  type ExportSupportBundleInput,
  type PreviewSupportBundleInput,
  type SupportRetentionPolicy,
} from '../../../../../packages/contracts/src/support-bundle.ts';
import type { SupportBundleService } from '../../../../../packages/core/src/support-bundle-service.ts';
import {
  assertSafeIpcLocalPath,
  checkedIpcRecord,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const onInvalidInput = (msg: string) => new SupportBundleError('invalid-input', msg);

const RETENTION_FIELDS = ['maxLogFiles', 'maxLogBytes', 'maxTraceAgeDays', 'maxArtifactBytes', 'maxTotalBytes', 'maxEntryBytes'] as const;

const SUPPORT_BUNDLE_METHODS = new Set([
  'applyRetention',
  'previewSupportBundle',
  'exportSupportBundle',
]);

export interface GlobalErrorHookTarget {
  on(event: 'uncaughtExceptionMonitor', listener: (error: Error) => void): unknown;
  off(event: 'uncaughtExceptionMonitor', listener: (error: Error) => void): unknown;
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
  off(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
}

/** Construye el despachador IPC de retención, previsualización y exportación revisada de soporte (X-13). */
export function createSupportBundleHandler(
  supportBundle: SupportBundleService,
): (method: unknown, input: unknown) => Promise<unknown> {
  return async (method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !SUPPORT_BUNDLE_METHODS.has(method)) {
        throw new Error(`Operación de paquete de soporte desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input, [], { onError: onInvalidInput });
      switch (method) {
        case 'applyRetention': {
          const parsed = input === undefined ? undefined : checkedIpcRecord(input, RETENTION_FIELDS, { onError: onInvalidInput });
          return await supportBundle.applyRetention(parsed as Partial<SupportRetentionPolicy> | undefined);
        }
        case 'previewSupportBundle': {
          const record = checkedIpcRecord(input, ['outputPath', 'includeSections', 'retentionPolicy', 'notes'], { onError: onInvalidInput });
          assertSafeIpcLocalPath(record.outputPath, 'outputPath', onInvalidInput);
          if (record.retentionPolicy !== undefined) {
            checkedIpcRecord(record.retentionPolicy, RETENTION_FIELDS, { onError: onInvalidInput });
          }
          return await supportBundle.previewSupportBundle(record as unknown as PreviewSupportBundleInput);
        }
        case 'exportSupportBundle': {
          const record = checkedIpcRecord(input, ['previewId', 'previewSha256', 'userReviewedAndApproved', 'destinationPath'], { onError: onInvalidInput });
          if (record.userReviewedAndApproved !== true) {
            throw new SupportBundleError('review-required', 'La exportación requiere revisión y aprobación explícitas.');
          }
          if (record.destinationPath !== undefined) {
            assertSafeIpcLocalPath(record.destinationPath, 'destinationPath', onInvalidInput);
          }
          return await supportBundle.exportSupportBundle(record as unknown as ExportSupportBundleInput);
        }
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de paquete de soporte.');
    }
  };
}

/**
 * Conecta ganchos globales de error en el proceso principal usando `uncaughtExceptionMonitor`
 * (observa y redacta excepciones no capturadas sin silenciar ni secuestrar la terminación)
 * y `unhandledRejection`. Devuelve función de limpieza para `will-quit`.
 */
export function attachDesktopGlobalErrorHooks(
  supportBundle: SupportBundleService,
  targetProcess: GlobalErrorHookTarget = process,
): () => void {
  const onUncaughtMonitor = (error: Error) => {
    try {
      void supportBundle.captureUnhandledError('uncaughtException', error).catch(() => {});
    } catch {
      /* Nunca impedir la propagación original del fallo fatal. */
    }
  };
  const onUnhandledRejection = (reason: unknown) => {
    try {
      void supportBundle.captureUnhandledError('unhandledRejection', reason).catch(() => {});
    } catch {
      /* Ignorar fallo secundario al persistir traza de soporte. */
    }
  };

  targetProcess.on('uncaughtExceptionMonitor', onUncaughtMonitor);
  targetProcess.on('unhandledRejection', onUnhandledRejection);

  return () => {
    targetProcess.off('uncaughtExceptionMonitor', onUncaughtMonitor);
    targetProcess.off('unhandledRejection', onUnhandledRejection);
  };
}
