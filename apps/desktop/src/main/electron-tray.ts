import { Menu, Tray, type MenuItemConstructorOptions } from 'electron';
import { existsSync } from 'node:fs';
import { DesktopTrayController, type TrayMenuEntry } from './tray-controller.ts';

export type { DesktopTrayController, TrayMenuEntry };

/** Inicializa la bandeja real de Electron sin bloquear el arranque si el entorno gráfico no la soporta. */
export function createElectronDesktopTray(options: {
  iconPath: string;
  onShowWindow: () => void;
  onCancelShutdown: () => Promise<void> | void;
  onQuit: () => void;
}): DesktopTrayController | null {
  try {
    if (!existsSync(options.iconPath)) return null;
    const electronTray = new Tray(options.iconPath);
    return new DesktopTrayController({
      tray: {
        setToolTip(tooltip: string) {
          electronTray.setToolTip(tooltip);
        },
        setMenu(entries: TrayMenuEntry[]) {
          const template: MenuItemConstructorOptions[] = entries.map(entry =>
            entry.type === 'separator'
              ? { ...(entry.id ? { id: entry.id } : {}), type: 'separator' }
              : {
                  ...(entry.id ? { id: entry.id } : {}),
                  label: entry.label ?? '',
                  enabled: entry.enabled !== false,
                  click: entry.click,
                },
          );
          electronTray.setContextMenu(Menu.buildFromTemplate(template));
        },
        onClick(listener: () => void) {
          electronTray.on('click', listener);
        },
        destroy() {
          electronTray.destroy();
        },
      },
      onShowWindow: options.onShowWindow,
      onCancelShutdown: options.onCancelShutdown,
      onQuit: options.onQuit,
    });
  } catch {
    return null;
  }
}
