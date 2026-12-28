import type { ShutdownDrainSnapshot } from '../../../../packages/contracts/src/power-e9.ts';

const CANCELLABLE_STATES = new Set(['armed', 'draining', 'finalizing', 'countdown']);

export interface TrayMenuEntry {
  id?: string;
  label?: string;
  type?: 'normal' | 'separator';
  enabled?: boolean;
  click?: () => void;
}

export interface TrayLike {
  setToolTip(tooltip: string): void;
  setMenu(entries: TrayMenuEntry[]): void;
  onClick(listener: () => void): void;
  destroy(): void;
}

export interface TrayControllerOptions {
  tray: TrayLike;
  onShowWindow: () => void;
  onCancelShutdown: () => Promise<void> | void;
  onQuit: () => void;
}

function formatShutdownSummary(snapshot: ShutdownDrainSnapshot | null): {
  statusLabel: string;
  tooltip: string;
  cancellable: boolean;
} {
  if (!snapshot || !snapshot.intent) {
    if (snapshot?.state === 'blocked') {
      return {
        statusLabel: 'Apagado automático: bloqueado',
        tooltip: 'ARCONTE — Apagado automático: bloqueado',
        cancellable: false,
      };
    }
    if (snapshot?.state === 'failed') {
      return {
        statusLabel: 'Apagado automático: fallido',
        tooltip: 'ARCONTE — Apagado automático: fallido',
        cancellable: false,
      };
    }
    return {
      statusLabel: 'Apagado automático: inactivo',
      tooltip: 'ARCONTE — En ejecución',
      cancellable: false,
    };
  }
  const { state, forcedModeActive, intent, inventory } = snapshot;
  const cancellable = CANCELLABLE_STATES.has(state);
  const modeTag = intent.mode === 'forced' || forcedModeActive ? 'MODO FORZADO' : 'normal';
  const activeCount = inventory?.activeWorkCount ?? 0;

  let detail: string;
  switch (state) {
    case 'armed':
    case 'draining':
      detail = `drenando (${activeCount} activos)`;
      break;
    case 'finalizing':
      detail = 'finalizando cierre';
      break;
    case 'countdown':
      detail = `cuenta regresiva (${intent.countdownRemainingSeconds} s)`;
      break;
    case 'executing':
      detail = 'ejecutando apagado';
      break;
    case 'cancelled':
      detail = 'cancelado';
      break;
    case 'blocked':
      detail = 'bloqueado';
      break;
    case 'failed':
      detail = 'fallido';
      break;
    case 'executed':
      detail = 'completado';
      break;
    default:
      detail = 'inactivo';
  }

  return {
    statusLabel: `Apagado ${modeTag}: ${detail}`,
    tooltip: `ARCONTE — Apagado ${modeTag}: ${detail}`,
    cancellable,
  };
}

/**
 * Controlador de bandeja del sistema (E1-2 + E9-4) desacoplado de Electron para
 * permitir pruebas deterministas y cancelación segura de apagado desde bandeja.
 */
export class DesktopTrayController {
  private readonly tray: TrayLike;
  private readonly onShowWindow: () => void;
  private readonly onCancelShutdown: () => Promise<void> | void;
  private readonly onQuit: () => void;
  private latestSnapshot: ShutdownDrainSnapshot | null = null;
  private destroyed = false;

  constructor(options: TrayControllerOptions) {
    this.tray = options.tray;
    this.onShowWindow = options.onShowWindow;
    this.onCancelShutdown = options.onCancelShutdown;
    this.onQuit = options.onQuit;
    this.tray.onClick(() => {
      if (!this.destroyed) this.onShowWindow();
    });
    this.render();
  }

  getLatestSnapshot(): ShutdownDrainSnapshot | null {
    return this.latestSnapshot;
  }

  updateShutdown(snapshot: ShutdownDrainSnapshot | null): void {
    if (this.destroyed) return;
    this.latestSnapshot = snapshot;
    this.render();
  }

  private render(): void {
    const { statusLabel, tooltip, cancellable } = formatShutdownSummary(this.latestSnapshot);
    const entries: TrayMenuEntry[] = [
      {
        id: 'show-window',
        label: 'Abrir ARCONTE',
        type: 'normal',
        enabled: true,
        click: () => {
          if (!this.destroyed) this.onShowWindow();
        },
      },
      {
        id: 'shutdown-status',
        label: statusLabel,
        type: 'normal',
        enabled: false,
      },
    ];

    if (cancellable) {
      entries.push({
        id: 'cancel-shutdown',
        label: 'Desarmar / cancelar apagado',
        type: 'normal',
        enabled: true,
        click: () => {
          if (this.destroyed) return;
          try {
            void Promise.resolve(this.onCancelShutdown()).catch(() => {
              /* El estado del coordinador reflejará cualquier transición fallida sin lanzar en UI. */
            });
          } catch {
            /* Ignorar excepción síncrona de cancelación en UI de bandeja. */
          }
        },
      });
    }

    entries.push(
      { type: 'separator' },
      {
        id: 'quit',
        label: 'Salir',
        type: 'normal',
        enabled: true,
        click: () => {
          if (!this.destroyed) this.onQuit();
        },
      },
    );

    this.tray.setToolTip(tooltip);
    this.tray.setMenu(entries);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    try {
      this.tray.destroy();
    } catch {
      /* Ignorar fallos al destruir bandeja durante cierre. */
    }
  }
}
