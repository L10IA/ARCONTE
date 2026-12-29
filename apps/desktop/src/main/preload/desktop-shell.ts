import { ipcRenderer } from 'electron';
import { desktopChannels } from '../../desktop-api.ts';
import type { DesktopShellApi } from '../../desktop-api/desktop-shell.ts';

export const systemBarApi = {
  systemBar: {
    testNotification:()=>ipcRenderer.invoke(desktopChannels.systemBar,'testNotification'),
    updateNotice:()=>ipcRenderer.invoke(desktopChannels.systemBar,'updateNotice'),
    onNavigate(callback) {
      const listener = (_event: Electron.IpcRendererEvent, ...args:Parameters<typeof callback>) => callback(...args);
      ipcRenderer.on(desktopChannels.systemBar, listener);
      return () => { ipcRenderer.removeListener(desktopChannels.systemBar, listener); };
    },
    onActivity(callback) {
      const listener=()=>callback();
      ipcRenderer.on(desktopChannels.systemBar + ':activity',listener);
      return ()=>{ipcRenderer.removeListener(desktopChannels.systemBar + ':activity',listener);};
    },
    getStatus: () => ipcRenderer.invoke(desktopChannels.systemBar, 'getStatus'),
    launch: () => ipcRenderer.invoke(desktopChannels.systemBar, 'launch'),
    stop: () => ipcRenderer.invoke(desktopChannels.systemBar, 'stop'),
    syncTheme: (theme) => ipcRenderer.invoke(desktopChannels.systemBar, 'syncTheme', theme),
  },
} satisfies Partial<DesktopShellApi>;

export const workSignalApi = {
  workSignal: {
    get: () => ipcRenderer.invoke(desktopChannels.workSignal),
    onChange(callback) {
      const listener = (_event: Electron.IpcRendererEvent, signal: Parameters<typeof callback>[0]) => callback(signal);
      ipcRenderer.on(desktopChannels.workSignalChanged, listener);
      return () => { ipcRenderer.removeListener(desktopChannels.workSignalChanged, listener); };
    },
  },
} satisfies Partial<DesktopShellApi>;

const update = (method: string, input?: unknown) => ipcRenderer.invoke(desktopChannels.desktopUpdate, method, input);
export const desktopUpdateApi = {
  desktopUpdate: {
    get: () => update('get'),
    choose: choice => update('choose', choice),
    check: () => update('check'),
    update: () => update('update'),
    cancel: () => update('cancel'),
    later: () => update('later'),
    dismiss: () => update('dismiss'),
    openNotes: () => update('openNotes'),
    openDownloads: () => update('openDownloads'),
    onChange(callback) {
      const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state);
      ipcRenderer.on(desktopChannels.desktopUpdateChanged, listener);
      return () => { ipcRenderer.removeListener(desktopChannels.desktopUpdateChanged, listener); };
    },
  },
} satisfies Partial<DesktopShellApi>;

export const shortcutApi = {
  globalShortcutStatus: () => ipcRenderer.invoke(desktopChannels.globalShortcutStatus),
} satisfies Partial<DesktopShellApi>;

export const desktopActionsApi = {
  inspect: (options) => ipcRenderer.invoke(desktopChannels.inspect, options),
  createTask: (title) => ipcRenderer.invoke(desktopChannels.createTask, title),
  updateTask: (taskId, patch) => ipcRenderer.invoke(desktopChannels.updateTask, taskId, patch),
  deleteTask: (taskId) => ipcRenderer.invoke(desktopChannels.deleteTask, taskId),
} satisfies Partial<DesktopShellApi>;
