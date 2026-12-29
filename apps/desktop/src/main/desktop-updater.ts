import { spawn } from 'node:child_process';
import { statfsSync } from 'node:fs';
import { dirname } from 'node:path';
import { app, ipcMain, net, session, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type { ContinuityBackupService } from '../../../../packages/core/src/continuity-backup-service.ts';
import type { PreferencesService } from '../../../../packages/core/src/preferences-service.ts';
import {
  DOWNLOAD_PAGE_URL, UPDATE_NEEDS_INSTALLED_APP, UPDATE_NOTICE_KEYS, updateNotesUrl,
} from '../../../../packages/core/src/update-channel.ts';
import { UpdateService } from '../../../../packages/core/src/update-service.ts';
import { desktopChannels } from '../desktop-api.ts';
import { language } from '../i18n/runtime-main.ts';
import { sanitizeIpcError } from './governance/ipc-input.ts';
import { handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { openUpdate } from './update-request.ts';

const FIRST_CHECK_MS = 10_000;

function openInstaller(path: string): boolean {
  // Visible y con sus propios avisos. Solo omite lo que ya se respondió al instalar, también el idioma.
  const child = spawn(path, ['--updated', '--arconte-language=' + language], { cwd: dirname(path), detached: true, stdio: 'ignore' });
  child.on('error', () => { /* Sin `pid` se informa como fallido. */ });
  child.unref();
  return child.pid !== undefined;
}

/** La interfaz elige qué hacer, pero nunca envía direcciones, rutas ni versiones. */
export function registerDesktopUpdater(options: {
  dataRoot: string;
  preferences: PreferencesService;
  backups: ContinuityBackupService;
  assertSender: (event: IpcMainInvokeEvent) => void;
  getWindow: () => BrowserWindow | null;
  busy: () => string[];
  quit: () => boolean;
}) {
  const service = new UpdateService({
    dataRoot: options.dataRoot,
    currentVersion: app.getVersion(),
    // Una copia abierta desde el código fuente no se reemplaza a sí misma con un instalador.
    keys: app.isPackaged || !UPDATE_NEEDS_INSTALLED_APP ? UPDATE_NOTICE_KEYS : [],
    choice: {
      get: () => { try { return options.preferences.get().updateChecks; } catch { return 'off'; } },
      set: updateChecks => { options.preferences.update({ updateChecks }); },
    },
    open: (url, signal) => openUpdate(net, session.fromPartition('arconte-updates', { cache: false }), url, signal),
    freeBytes: () => { const disk = statfsSync(options.dataRoot); return disk.bavail * disk.bsize; },
    busy: options.busy,
    backup: async label => { await options.backups.createBackup({ label }); },
    quit: options.quit,
    launch: openInstaller,
    changed: state => {
      const contents = options.getWindow()?.webContents;
      if (contents && !contents.isDestroyed()) contents.send(desktopChannels.desktopUpdateChanged, state);
    },
  });

  // La descarga no retiene la llamada: el avance llega por `desktopUpdateChanged`.
  const actions: Record<string, (input?: unknown) => unknown> = {
    get: () => {},
    choose: input => {
      if (input !== 'on' && input !== 'off') throw new Error('Respuesta no válida.');
      void service.choose(input);
    },
    check: () => { void service.check(); },
    update: () => { void service.update(); },
    cancel: () => service.cancel(),
    later: () => service.later(),
    dismiss: () => service.dismiss(),
    openNotes: () => service.version && shell.openExternal(updateNotesUrl(service.version)),
    openDownloads: () => shell.openExternal(DOWNLOAD_PAGE_URL),
  };
  handleDesktopIpc(ipcMain, desktopChannels.desktopUpdate, options.assertSender, async (_event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !Object.hasOwn(actions, method)) throw new Error('Operación de actualización desconocida.');
      await actions[method]!(input);
      return service.state();
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de actualización.');
    }
  });

  service.start();
  const first = setTimeout(() => { void service.tick(); }, FIRST_CHECK_MS);
  first.unref();
  return {
    disarm: () => service.disarm(),
    /** Al salir, con todo cerrado. Si el instalador no abre, ARCONTE vuelve y lo explica. */
    launchOnExit(): void {
      clearTimeout(first);
      service.dispose();
      if (service.launchPending() === 'failed') app.relaunch();
    },
  };
}
