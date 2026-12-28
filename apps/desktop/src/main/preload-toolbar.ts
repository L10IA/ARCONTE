import { language } from '../i18n/runtime-preload.ts';
import { contextBridge, ipcRenderer } from 'electron';
import type { ScreenControlAction } from '../../../../packages/contracts/src/screen-control.ts';
import { desktopChannels } from '../desktop-api.ts';

/** Preload mínimo y dedicado para la barra flotante de Encuadre (`screenControl` únicamente). */
contextBridge.exposeInMainWorld('arconteLanguage', language);
contextBridge.exposeInMainWorld('arconte', {
  screenControl: {
    snapshot: () => ipcRenderer.invoke(desktopChannels.screenControl, 'snapshot'),
    act: (action: ScreenControlAction) => ipcRenderer.invoke(desktopChannels.screenControl, 'act', action),
    moveBar: (dx: number, dy: number) => ipcRenderer.invoke(desktopChannels.screenControl, 'moveBar', dx, dy),
  },
});
