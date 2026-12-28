import type { MessageBoxOptions } from 'electron';
import type { ShutdownDrainMode, WorkInventorySource } from '../../../../packages/contracts/src/power-e9.ts';
import type { Run, WorkScope } from '../../../../packages/contracts/src/task.ts';
import type { WorkQueueItem } from '../../../../packages/contracts/src/work-queue.ts';
import { WindowsShutdownAdapter } from '../../../../packages/core/src/power-adapters.ts';
import {
  CompositeWorkInventory,
  createTaskRunsCollector,
  createWorkQueueCollector,
} from '../../../../packages/core/src/shutdown-coordinator.ts';

export interface ActiveDesktopWorkEntry {
  id: string;
  source: WorkInventorySource;
  title: string;
  state: string;
}

export interface DesktopShutdownSources {
  tasks?: { listPendingWork(scope: WorkScope): Run[] };
  workQueue?: { getSnapshot(projectId?: string): Promise<{ items: WorkQueueItem[] }> };
  getActiveDesktopWork: () => ActiveDesktopWorkEntry[];
}

/**
 * Construye el inventario compuesto de trabajo activo de ARCONTE Desktop para E9-4.
 * Reutiliza los colectores reales de tareas y cola y agrega los ejecutores vivos de ventana.
 */
export function createDesktopWorkInventory(sources: DesktopShutdownSources): CompositeWorkInventory {
  const inventory = new CompositeWorkInventory();
  if (sources.tasks) {
    inventory.register(createTaskRunsCollector(sources.tasks));
  }
  if (sources.workQueue) {
    inventory.register(createWorkQueueCollector(sources.workQueue));
  }
  inventory.register({
    id: 'desktop-executors',
    async collect() {
      const entries = sources.getActiveDesktopWork();
      return {
        items: entries.map(entry => ({
          id: entry.id,
          source: entry.source,
          title: entry.title,
          state: entry.state,
          blocking: true,
        })),
      };
    },
  });
  return inventory;
}

/** Interruptores con los que se lanza una aplicación para depurarla o automatizarla. */
const AUTOMATION_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk', 'enable-automation'];

export function isAutomatedLaunch(hasSwitch: (name: string) => boolean): boolean {
  return AUTOMATION_SWITCHES.some(hasSwitch);
}

export interface DesktopShutdownHost {
  packaged: boolean;
  automated: boolean;
  env?: NodeJS.ProcessEnv;
  /** Solo para pruebas: sustituye a shutdown.exe. */
  execRunner?: (exe: string, args: string[]) => Promise<{ exitCode: number | null; detail: string }>;
}

/**
 * Solo la aplicación empaquetada y sin depurar puede apagar el equipo: ni el desarrollo ni las
 * pruebas automatizadas, aunque lancen el ejecutable instalado. `ARCONTE_ALLOW_PHYSICAL_SHUTDOWN=0`
 * lo impide siempre. Además, cada apagado exige la confirmación nativa de quien usa el equipo.
 */
export function createDesktopShutdownAdapter(
  host: DesktopShutdownHost = { packaged: false, automated: true },
): WindowsShutdownAdapter {
  const env = host.env ?? process.env;
  const enabled = host.packaged === true && host.automated === false && env.ARCONTE_ALLOW_PHYSICAL_SHUTDOWN !== '0';
  return new WindowsShutdownAdapter({
    allowRealSystemShutdown: enabled,
    serverAuthorized: enabled,
    env: { ARCONTE_ALLOW_PHYSICAL_SHUTDOWN: enabled ? '1' : '0' },
    systemRoot: env.SystemRoot,
    execRunner: host.execRunner,
  });
}

export interface ShutdownConfirmationRequest {
  mode: ShutdownDrainMode;
  countdownSeconds: number;
}

/** Diálogo nativo que autoriza armar el apagado. Cancelar es siempre la respuesta por omisión. */
export function shutdownConfirmationDialog(request: ShutdownConfirmationRequest): MessageBoxOptions {
  const others = request.mode === 'forced'
    ? 'Windows cerrará a la fuerza los demás programas y se perderá lo que no hayas guardado en ellos.'
    : 'Un programa con cambios sin guardar podrá impedir el apagado.';
  return {
    type: 'warning',
    title: 'Apagado automático',
    message: '¿Apagar el equipo cuando ARCONTE termine?',
    detail:
      `ARCONTE esperará a que termine su propio trabajo, mostrará una cuenta regresiva de ${request.countdownSeconds} segundos y apagará el equipo.\n\n` +
      `${others} ARCONTE no ve ni espera el trabajo de otras aplicaciones.\n\n` +
      'Puedes cancelarlo en Configuración o desde el icono de ARCONTE junto al reloj.',
    buttons: ['Cancelar', 'Armar apagado'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}
