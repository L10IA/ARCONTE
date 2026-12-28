import electron, { type BrowserWindow as Preview, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import { computeTargetDimensions } from '../../../../../packages/core/src/image-capability.ts';
import { freeHTML, freePolicy } from '../../../../../packages/core/src/lienzo-11-free-export.ts';
import type { Shot11 } from '../../../../../packages/core/src/lienzo-11-code-book.ts';
import { markupPolicy11, viewMarkup11, type Markup11 } from '../../../../../packages/core/src/lienzo-11-markup.ts';
import type { FreeDoc } from '../../../../../packages/core/src/lienzo-11-free.ts';
import { prototypeCode, prototypePolicy } from '../../renderer/prototype-code.ts';
import { markSessionHardened } from '../web-security-policy.ts';
import type { PrototypeMedia, resolvePrototype } from './lienzo-prototype-assets.ts';

const { BrowserWindow, nativeImage, screen, session } = electron;
const scheme = 'arconte-prototipo';
let isolated: Session | undefined;
let preview: Preview | null = null;
let studioOwner: (() => boolean) | undefined;
let page: { url: string; html: string; policy: string } | undefined;
let generation = 0;

export const renderPrototypeThumbnail: PrototypeMedia['thumbnail'] = (buffer, info) => {
  const image = nativeImage.createFromBuffer(buffer);
  if (image.isEmpty()) return null;
  const target = computeTargetDimensions(info.width, info.height, 512, 512);
  return image.resize({ ...target, quality: 'good' }).toPNG();
};

function previewSession() {
  if (isolated) return isolated;
  const own = session.fromPartition('arconte-prototipo', { cache: false });
  own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  own.setPermissionCheckHandler(() => false);
  own.setDevicePermissionHandler(() => false);
  own.on('will-download', event => event.preventDefault());
  markSessionHardened(own);
  own.webRequest.onBeforeRequest((details, done) => {
    const document = details.resourceType === 'mainFrame' && details.url === page?.url;
    const image = details.resourceType === 'image' && /^data:image\/(?:png|jpeg|webp);base64,/.test(details.url.slice(0, 40));
    done({ cancel: !document && !image });
  });
  // El documento se entrega una vez, solo en esta sesión y sin escribir HTML en disco.
  own.protocol.handle(scheme, request => {
    if (!page || request.url !== page.url || request.method !== 'GET') return new Response(null, { status: 404 });
    const { html, policy } = page;
    page = undefined;
    return new Response(html, { headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': policy + "; frame-ancestors 'none'; worker-src 'none'; script-src-attr 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    } });
  });
  isolated = own;
  return own;
}

function createWindow(width: number, height: number) {
  const win = new BrowserWindow({
    width, height, useContentSize: true, show: false, autoHideMenuBar: true,
    webPreferences: {
      session: previewSession(), contextIsolation: true, nodeIntegration: false, sandbox: true,
      nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webviewTag: false,
      webSecurity: true, allowRunningInsecureContent: false, spellcheck: false, devTools: false,
    },
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-frame-navigate', event => event.preventDefault());
  win.webContents.on('will-redirect', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.on('page-title-updated', event => event.preventDefault());
  win.once('closed', () => {
    if (preview === win) {
      preview = null;
      studioOwner = undefined;
      page = undefined;
      generation++;
    }
  });
  return win;
}

export async function openPrototypePreview(load: ReturnType<typeof resolvePrototype>): Promise<void> {
  const ticket = ++generation;
  const { proto, brand, assets, width } = await load;
  if (ticket !== generation) return;
  await show(ticket, prototypeCode(proto, brand, assets), prototypePolicy, width, 'Vista previa de LIENZO · ' + proto.name);
}

/** Prueba interactiva de LIENZO 1.1. El HTML se genera aquí desde el documento ya validado. */
export async function openStudioPreview(doc: FreeDoc, width: number, alive: () => boolean): Promise<void> {
  if (!alive()) return;
  await show(++generation, freeHTML(doc), freePolicy, width, 'Vista previa de LIENZO · ' + doc.name, alive);
}

/** HTML ajeno abierto en copia. La política de la respuesta impide ejecutar sus programas. */
export async function openMarkupPreview(source: Markup11, picked: number | undefined, width: number, alive: () => boolean): Promise<void> {
  if (!alive()) return;
  await show(++generation, viewMarkup11(source, picked), markupPolicy11, width, 'HTML en copia · ' + (source.title || 'sin título'), alive);
}

let shooting: Promise<unknown> = Promise.resolve();
/** Imagen de una pantalla y posición de sus piezas. La ventana no se muestra, no ejecuta programas y se destruye al terminar. */
export function capturePage11(html: string, width: number, alive: () => boolean): Promise<Shot11> {
  const next = shooting.then(() => capture(html, width, alive));
  shooting = next.catch(() => {});
  return next;
}
const measure = `(() => { const list = [...document.querySelectorAll('[data-lienzo-piece]')].slice(0, 4000);
  return { height: Math.ceil(document.documentElement.scrollHeight), boxes: list.map(e => { const r = e.getBoundingClientRect();
    return { key: e.getAttribute('data-lienzo-piece'), x: r.x, y: r.y, w: r.width, h: r.height }; }) }; })()`;
async function capture(html: string, width: number, alive: () => boolean): Promise<Shot11> {
  const failed = 'No se pudo preparar la imagen de la pantalla. Vuelve a intentarlo.';
  if (!alive()) throw new Error(failed);
  if (Buffer.byteLength(html) > 8 * 1024 * 1024) throw new Error('La pantalla es demasiado grande para mostrarla.');
  const win = new BrowserWindow({ width, height: 800, useContentSize: true, show: false, frame: false, webPreferences: {
    session: previewSession(), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, webSecurity: true,
    spellcheck: false, devTools: false, offscreen: true } });
  const limit = setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 15_000);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect'] as const) win.webContents.on(name as 'will-navigate', event => event.preventDefault());
  const url = scheme + '://vista/' + randomUUID();
  const before = page;
  page = { url, html, policy: markupPolicy11 };
  try {
    await win.loadURL(url);
    const read = () => win.webContents.executeJavaScriptInIsolatedWorld(11, [{ code: measure }]) as Promise<{ height: number; boxes: Shot11['boxes'] }>;
    const height = Math.max(200, Math.min((await read()).height, 4000));
    win.setContentSize(width, height);
    const painted = new Promise<Electron.NativeImage>(done => win.webContents.on('paint', (_event, _area, image) => {
      const size = image.getSize();
      if (Math.abs(size.width / size.height - width / height) < 0.02) done(image);
    }));
    win.webContents.invalidate();
    const gone = new Promise<never>((_, reject) => win.once('closed', () => reject(new Error(failed))));
    let image = await Promise.race([painted, gone]);
    const { boxes } = await read();
    if (image.getSize().width !== width) image = image.resize({ width, height });
    return { image: image.toPNG().toString('base64'), width, height, boxes };
  } catch {
    throw new Error(failed);
  } finally {
    clearTimeout(limit);
    if (page?.url === url) page = before;
    if (!win.isDestroyed()) win.destroy();
  }
}

async function show(ticket: number, html: string, policy: string, width: number, title: string, alive?: () => boolean): Promise<void> {
  if (Buffer.byteLength(html) > 8 * 1024 * 1024) throw new Error('La vista previa supera los 8 MiB. Reduce la cantidad de pantallas o imágenes.');
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const height = Math.max(400, Math.min(width === 390 ? 844 : 760, area.height - 72));
  const win = preview && !preview.isDestroyed() ? preview : createWindow(width, height);
  preview = win;
  studioOwner = alive;
  if (win.isMinimized()) win.restore();
  if (win.isMaximized()) win.unmaximize();
  // On fractional Windows scale, centering after resize rounds the content width again.
  win.setContentSize(width, height);
  win.setTitle(title);
  const url = scheme + '://vista/' + randomUUID();
  page = { url, html, policy };
  try {
    await win.loadURL(url);
    if (generation !== ticket || win.isDestroyed()) return;
    if (alive && !alive()) return closePrototypePreview();
    win.webContents.navigationHistory.clear();
    win.webContents.setZoomFactor(1);
    win.show();
    win.focus();
  } catch {
    if (generation !== ticket) return;
    closePrototypePreview();
    throw new Error('No se pudo abrir la vista previa. Vuelve a intentarlo.');
  } finally {
    if (page?.url === url) page = undefined;
  }
}

// Una notificación tardía no debe cerrar una vista nueva ni una de LIENZO 1.0.
export function closeRetiredStudioPreview() {
  if (studioOwner && !studioOwner()) closePrototypePreview();
}

export function closePrototypePreview() {
  studioOwner = undefined;
  generation++;
  page = undefined;
  if (preview && !preview.isDestroyed()) preview.destroy();
  preview = null;
}
