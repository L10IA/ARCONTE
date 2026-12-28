import { BrowserWindow, clipboard, nativeTheme, screen, session } from 'electron';
import { copyPendingActions, copyPendingAddress, copyPendingAnswer, copyPendingScheme, copyPendingTitle } from './startup-error.ts';
import { markSessionHardened } from './web-security-policy.ts';

// Shows, in a window of ARCONTE's own, where the private copy that could not
// be deleted is, so that the whole folder can be read, selected and copied.
// Resolves when the person has closed the window; rejects if the notice could
// not be shown in it, so that the caller can say it some other way.
//
// The window runs no script and loads nothing from disk or network: its page
// is made here and handed to it from memory, under a scheme that exists only
// in the window's own session. "Copiar ruta" and "Cerrar" are links that only
// change the address within the page; this process sees the change and copies
// the folder, as it received it, or closes the window. Nothing is opened,
// deleted or handed to another program.
export function showCopyPendingWindow(
  copyPath: string,
  options: { icon?: string; copy?: (text: string) => void } = {},
): Promise<void> {
  const copy = options.copy ?? ((text: string) => clipboard.writeText(text));
  // A session of its own, kept in memory: it shares nothing with the application's.
  const own = session.fromPartition('arconte-startup-error');
  // Nothing is granted to this page: no other program is asked to open anything for it.
  own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  own.setPermissionCheckHandler(() => false);
  own.setDevicePermissionHandler(() => false);
  markSessionHardened(own);
  if (own.protocol.isProtocolHandled(copyPendingScheme)) own.protocol.unhandle(copyPendingScheme);
  own.protocol.handle(copyPendingScheme, (request) => {
    const page = copyPendingAnswer(request.url, copyPath);
    return page === null
      ? new Response(null, { status: 404 })
      : new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  });
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(660, area.width);
  const height = Math.min(460, area.height);
  const window = new BrowserWindow({
    width,
    height,
    x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.floor((area.height - height) / 2),
    minWidth: Math.min(420, width),
    minHeight: Math.min(320, height),
    show: false,
    title: copyPendingTitle,
    icon: options.icon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#20221f' : '#eeece5',
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    webPreferences: {
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: false,
      session: own,
    },
  });
  window.removeMenu();
  const contents = window.webContents;
  return new Promise((resolve, reject) => {
    // Settled once. A page that does not load is a failure even though the
    // window is closed because of it; a load cut short by the person closing
    // the window is not.
    let closing = false;
    const fail = (error: unknown): void => {
      if (closing) return;
      closing = true;
      reject(error);
      // Not from inside whatever reported the failure: a window must not be destroyed while it is being notified.
      setImmediate(() => { if (!window.isDestroyed()) window.destroy(); });
    };
    const load = (address: string): void => { contents.loadURL(address).catch(fail); };
    window.once('close', () => { closing = true; });
    window.once('closed', () => {
      if (own.protocol.isProtocolHandled(copyPendingScheme)) own.protocol.unhandle(copyPendingScheme);
      resolve();
    });
    window.once('ready-to-show', () => window.show());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('did-navigate-in-page', (_event, url) => {
      const action = url.slice(url.lastIndexOf('#'));
      if (action === copyPendingActions.copy) {
        // The clipboard may refuse (another program has it): then the page
        // says so, and the folder can still be selected and copied by hand.
        let copied = true;
        try { copy(copyPath); } catch { copied = false; }
        // The page again, saying what happened; the link works again after it.
        load(copied ? copyPendingAddress.copied : copyPendingAddress.notCopied);
      } else if (action === copyPendingActions.close) {
        closing = true;
        window.close();
      }
    });
    load(copyPendingAddress.first);
  });
}
