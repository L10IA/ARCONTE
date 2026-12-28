import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { QuotaCheckpointCoordinator } from '../../../../packages/core/src/quota-checkpoint.ts';
import type { ContinuityBackupApi } from '../../../../packages/contracts/src/continuity-backup.ts';
import type { QuotaCheckpointSnapshot } from '../../../../packages/contracts/src/quota-checkpoint.ts';
import { desktopChannels } from '../desktop-api.ts';
import { readGlobalQuotaEvidence, readQuotaCoverage, setQuotaCoverage } from './global-quota-source.ts';
import { desktopCheckpointAdmission } from './quota-checkpoint-admission.ts';
import { diagnosticFailure } from '../../../../packages/core/src/diagnostic-metadata.ts';
import type { createQuotaCheckpointWork } from './quota-checkpoint-work.ts';

export function registerQuotaCheckpoint(options: {
  dataRoot: string;
  getWindow: () => BrowserWindow | null;
  canOffer: () => boolean;
  work: ReturnType<typeof createQuotaCheckpointWork>;
  backups: ContinuityBackupApi;
  assertSender: (event: IpcMainInvokeEvent) => void;
}) {
  const { dataRoot } = options;
  const lifetime = new AbortController();
  const coordinator = new QuotaCheckpointCoordinator(dataRoot, {
    work: options.work, backups: options.backups, canOffer: options.canOffer,
    waitForIdle: () => desktopCheckpointAdmission.waitForIdle(),
    readEvidence: async () => readGlobalQuotaEvidence(dataRoot, () => options.work.activeQuotaProviders()),
    canRelease: () => desktopCheckpointAdmission.isIdle,
    async ask() {
      const owner = options.getWindow();
      if (!owner || owner.isDestroyed()) return 'defer';
      const result = await dialog.showMessageBox(owner, {
        type: 'warning', title: 'Cuota de modelos por agotarse',
        message: 'Queda un 2 % o menos de tu cuota conjunta para todos los modelos.',
        detail: 'Puedes guardar un checkpoint ahora. ARCONTE pedirá a todas tus tareas que se detengan, guardará su estado en este equipo y te indicará si alguna sigue pendiente. Si cancelas, las tareas continuarán.',
        buttons: ['Cancelar', 'Detener tareas y guardar checkpoint'], defaultId: 0, cancelId: 0,
        signal: lifetime.signal,
      });
      return lifetime.signal.aborted ? 'defer' : result.response === 1 ? 'accept' : 'cancel';
    },
  });
  desktopCheckpointAdmission.bind(() => coordinator.paused);
  const snapshot = (): QuotaCheckpointSnapshot => ({ ...coordinator.snapshot, coverage: readQuotaCoverage(dataRoot) });
  const poll = () => {
    void coordinator.poll().catch(error => console.error('Error al comprobar el checkpoint de cuota:', diagnosticFailure(error)));
  };
  // This channel remains accessible to the trusted main window during a pause.
  ipcMain.handle(desktopChannels.quotaCheckpoint, async (event, method: unknown, value: unknown) => {
    options.assertSender(event);
    switch (method) {
      case 'getSnapshot': break;
      case 'setCoverage':
        if (coordinator.paused) throw new Error('Habilita el trabajo antes de cambiar las cuentas de cuota.');
        setQuotaCoverage(dataRoot, value);
        coordinator.invalidateReading();
        poll();
        break;
      case 'retry': await coordinator.retry(); break;
      case 'resume': coordinator.resume(); break;
      default: throw new Error('Operación de checkpoint de cuota desconocida.');
    }
    return snapshot();
  });
  const timer = setInterval(poll, 15_000);
  timer.unref();
  return {
    coordinator, poll,
    close() {
      clearInterval(timer);
      coordinator.close();
      lifetime.abort();
    },
  };
}
