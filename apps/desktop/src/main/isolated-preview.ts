import { BrowserWindow, session } from 'electron';
import {
  buildIsolatedPreviewDocument,
  getIsolatedPreviewWebPreferences,
  ISOLATED_PREVIEW_PARTITION,
  isAllowedIsolatedPreviewRequest,
  type BuildIsolatedPreviewInput,
} from '../../../../packages/core/src/isolated-preview-policy.ts';

let previewWindow: BrowserWindow | null = null;
let sessionHardened = false;

function hardenIsolatedPreviewSession(): void {
  if (sessionHardened) return;
  sessionHardened = true;
  const isolated = session.fromPartition(ISOLATED_PREVIEW_PARTITION, { cache: false });
  isolated.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  isolated.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedIsolatedPreviewRequest(details.url) });
  });
}

/**
 * Abre una ventana de vista previa aislada (E4-4) completamente separada del
 * renderer privilegiado: sin preload, sin nodeIntegration, con sandbox, sin red
 * y sin posibilidad de adjuntar webviews ni navegar a otros orígenes.
 */
export async function openIsolatedPreviewWindow(
  input: BuildIsolatedPreviewInput & { width?: number; height?: number },
): Promise<{ sha256: string; blockedPatterns: string[] }> {
  hardenIsolatedPreviewSession();
  const bundle = buildIsolatedPreviewDocument(input);
  const width = Math.max(360, Math.min(1600, Math.round(input.width ?? 1120)));
  const height = Math.max(420, Math.min(1000, Math.round(input.height ?? 760)));

  if (!previewWindow || previewWindow.isDestroyed()) {
    const prefs = getIsolatedPreviewWebPreferences();
    const win = new BrowserWindow({
      width,
      height,
      useContentSize: true,
      title: `Vista previa aislada · ${input.title.slice(0, 80)}`,
      backgroundColor: '#1b1815',
      autoHideMenuBar: true,
      webPreferences: {
        ...prefs,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: false,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedIsolatedPreviewRequest(url)) event.preventDefault();
    });
    win.webContents.on('will-redirect', event => event.preventDefault());
    win.webContents.on('will-attach-webview', event => event.preventDefault());
    win.once('closed', () => {
      if (previewWindow === win) previewWindow = null;
    });
    previewWindow = win;
  } else {
    previewWindow.setTitle(`Vista previa aislada · ${input.title.slice(0, 80)}`);
    if (previewWindow.isMinimized()) previewWindow.restore();
    if (previewWindow.isMaximized()) previewWindow.unmaximize();
    previewWindow.setContentSize(width, height);
    previewWindow.focus();
  }

  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(bundle.html)}`;
  await previewWindow.loadURL(dataUrl);
  return { sha256: bundle.sha256, blockedPatterns: bundle.blockedPatterns };
}

export function closeIsolatedPreviewWindow(): void {
  if (previewWindow && !previewWindow.isDestroyed()) {
    previewWindow.close();
  }
  previewWindow = null;
}
