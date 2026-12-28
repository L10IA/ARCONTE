import { resolveModelLogoDataUrl } from './model-logo.ts';
import { LANGUAGE_ARGUMENT, type LanguageCode } from '../../../../packages/contracts/src/language.ts';
import { handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { BrowserWindow, ipcMain, nativeTheme, screen, type IpcMainInvokeEvent } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScreenReviewController } from '../../../../packages/core/src/screen-review-controller.ts';
import { fitReviewBounds } from '../../../../packages/core/src/screen-review-bounds.ts';
import type { ScreenControlAction, ScreenReviewSource } from '../../../../packages/contracts/src/screen-control.ts';
import { listTaskOutputs } from '../../../../packages/storage/src/acp-outputs.ts';
import { readScreenReviewDocument } from '../../../../packages/storage/src/screen-review-document.ts';
import { readAcpWorkspaceSources } from '../../../../packages/storage/src/acp-workspace-store.ts';
import { desktopChannels } from '../desktop-api.ts';
import { reviewDocumentHtml, reviewOverlayHtml, reviewToolbarHtml, screenReviewSnapshot } from './screen-review-html.ts';

const htmlUrl = (html: string): string => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
const actions: ScreenControlAction[] = ['start', 'pause', 'takeControl', 'resume', 'cancel', 'close'];
// Fixed code, never interpolated from renderer, project, document or provider input.
const scrollStep = `(() => { const element=document.scrollingElement; if(!element)throw new Error('Documento no disponible'); const before=element.scrollTop; const maximum=Math.max(0,element.scrollHeight-element.clientHeight); window.scrollBy({top:Math.max(80,Math.floor(innerHeight*.6)),behavior:'instant'}); return {before,after:element.scrollTop,maximum}; })()`;

export function registerScreenControl(dataRoot: string, assertMainSender: (event: IpcMainInvokeEvent) => void, getMainWindow: () => BrowserWindow | null, language: LanguageCode = 'es'): { close(): void } {
  let viewer: BrowserWindow | null = null;
  let overlay: BrowserWindow | null = null;
  let bar: BrowserWindow | null = null;
  let barUrl = '';
  let source: ScreenReviewSource | null = null;
  let opening = false;
  let closed = false;
  let adjustingBar = false;
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  const controller = new ScreenReviewController(() => updateOverlay());

  function sources(): ScreenReviewSource[] {
    const workspace = readAcpWorkspaceSources(dataRoot);
    return workspace.tasks.flatMap(task => {
      const project = workspace.projects.find(item => item.id === task.projectId);
      return project ? listTaskOutputs(project.root, task).map(output => ({ projectId: project.id, projectName: project.name,
        taskId: task.id, taskTitle: task.title, relativePath: output.relativePath })) : [];
    });
  }
  function snapshot() { return screenReviewSnapshot(controller.snapshot(), source ? { ...source } : null); }
  function ownedFocus(): boolean { return Boolean(viewer?.isFocused() || bar?.isFocused()); }
  function updateOverlay(): void {
    if (!overlay || overlay.isDestroyed()) return;
    if (controller.snapshot().phase === 'acting' && viewer && !viewer.isDestroyed() && !viewer.isMinimized() && ownedFocus()) {
      overlay.setBounds(viewer.getContentBounds());
      overlay.showInactive();
    } else overlay.hide();
  }
  function checkFocus(): void {
    if (focusTimer) clearTimeout(focusTimer);
    // Only defers focus reconciliation; pause confirmation still waits for native ACK.
    focusTimer = setTimeout(() => {
      focusTimer = undefined;
      if (!ownedFocus() && controller.snapshot().phase === 'acting') void controller.pause().catch(() => {});
      updateOverlay();
    }, 0);
  }
  function clampBar(): void {
    if (!bar || bar.isDestroyed() || adjustingBar) return;
    const bounds = bar.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const { x, y, width, height } = fitReviewBounds(bounds, area);
    if (x !== bounds.x || y !== bounds.y || width !== bounds.width || height !== bounds.height) {
      adjustingBar = true;
      try { bar.setBounds({ x, y, width, height }); } finally { adjustingBar = false; }
    }
  }
  function disposeWindows(): void {
    if (focusTimer) clearTimeout(focusTimer);
    focusTimer = undefined;
    const windows = [overlay, bar, viewer];
    overlay = bar = viewer = null;
    barUrl = '';
    const errors: unknown[] = [];
    for (const window of windows) if (window && !window.isDestroyed()) { try { window.destroy(); } catch (error) { errors.push(error); } }
    if (errors.length) throw new AggregateError(errors, 'No se pudieron cerrar todas las ventanas de revisión.');
  }
  function secure(window: BrowserWindow): void {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('will-redirect', event => event.preventDefault());
    window.webContents.on('will-frame-navigate', event => event.preventDefault());
    window.webContents.on('will-attach-webview', event => event.preventDefault());
  }
  async function open(taskId: unknown, relativePath: unknown, requestedTheme: unknown): Promise<void> {
    if (closed || opening) throw new Error('Ya hay otra revisión abriéndose en este momento. Espera un segundo e inténtalo de nuevo.');
    if (typeof taskId !== 'string' || typeof relativePath !== 'string' || !relativePath || relativePath.length > 4096) throw new Error('Elige primero un resultado del proyecto para abrirlo en Encuadre.');
    if (requestedTheme !== undefined && requestedTheme !== 'light' && requestedTheme !== 'dark') throw new Error('El aspecto elegido para el visor no es válido. Usa tema claro u oscuro.');
    const theme = requestedTheme ?? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
    opening = true;
    try {
      const selected = sources().find(item => item.taskId === taskId && item.relativePath === relativePath);
      const workspace = readAcpWorkspaceSources(dataRoot);
      const project = workspace.projects.find(item => item.id === selected?.projectId);
      const task = workspace.tasks.find(item => item.id === taskId);
      if (!selected || !project) throw new Error('El resultado ya no está disponible en la carpeta del proyecto. Actualiza la lista de resultados.');
      const activeModel = task?.confirmedModel ?? task?.requestedModel ?? project.confirmedModel ?? project.requestedModel ?? null;
      const modelName = activeModel === task?.confirmedModel ? task.confirmedModelName
        : activeModel === project.confirmedModel ? project.confirmedModelName : undefined;
      const modelLogo = resolveModelLogoDataUrl(activeModel, modelName);
      const text = readScreenReviewDocument(project.root, relativePath);
      controller.close();
      source = selected;
      const parent = getMainWindow();
      const area = screen.getDisplayMatching(parent?.getBounds() ?? screen.getPrimaryDisplay().workArea).workArea;
      const width = Math.min(920, area.width), height = Math.min(740, area.height);
      const doc = new BrowserWindow({ x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2), width, height,
        minWidth: Math.min(400, width), minHeight: Math.min(300, height), show: false, title: `${selected.projectName} · ${relativePath} · Revisión local`,
        backgroundColor: theme === 'dark' ? '#20221f' : '#eeece5', icon: join(__dirname, 'arconte.ico'), autoHideMenuBar: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false } });
      viewer = doc; secure(doc);
      const frame = new BrowserWindow({ ...doc.getContentBounds(), show: false, frame: false, transparent: true, hasShadow: false, focusable: false,
        resizable: false, skipTaskbar: true, alwaysOnTop: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
      overlay = frame; secure(frame); frame.setIgnoreMouseEvents(true);
      const toolbar = new BrowserWindow({ x: area.x + 20, y: area.y + 20, width: Math.min(540, area.width), height: Math.min(210, area.height),
        show: false, frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
        skipTaskbar: true, alwaysOnTop: true, title: 'Control de revisión local · ARCONTE',
        webPreferences: { preload: join(__dirname, 'preload-toolbar.cjs'), additionalArguments: [LANGUAGE_ARGUMENT + language], contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false } });
      bar = toolbar; secure(toolbar);
      const logo = `data:image/svg+xml;base64,${readFileSync(join(__dirname, 'renderer', 'arconte.svg')).toString('base64')}`;
      barUrl = htmlUrl(reviewToolbarHtml(logo, theme));
      const handleEscape = (inputEvent: Electron.Event, input: Electron.Input) => {
        if (input.type === 'keyDown' && input.key === 'Escape' && !input.control && !input.alt && !input.meta) {
          const phase = controller.snapshot().phase;
          if (phase === 'acting' || phase === 'pausing' || phase === 'paused') {
            inputEvent.preventDefault();
            void controller.takeControl().then(() => { viewer?.focus(); }).catch(() => {});
          }
        }
      };
      doc.webContents.on('before-input-event', handleEscape);
      toolbar.webContents.on('before-input-event', handleEscape);
      doc.on('move', updateOverlay); doc.on('resize', updateOverlay);
      doc.on('minimize', checkFocus); doc.on('blur', checkFocus); toolbar.on('blur', checkFocus);
      doc.on('focus', updateOverlay); toolbar.on('focus', updateOverlay); toolbar.on('moved', clampBar);
      doc.on('closed', () => { if (viewer === doc) controller.cancel(); });
      toolbar.on('closed', () => { if (bar === toolbar) controller.cancel(); });
      frame.on('closed', () => { if (overlay === frame) controller.fail(new Error('El indicador Encuadre se cerró; la revisión se detuvo.')); });
      doc.on('unresponsive', () => { if (viewer === doc) controller.fail(new Error('El visor dejó de responder; la revisión se detuvo.')); });
      for (const window of [doc, toolbar, frame]) window.webContents.on('render-process-gone', () => {
        if ([viewer, bar, overlay].includes(window)) controller.fail(new Error('Una ventana de la revisión dejó de responder.'));
      });
      await Promise.all([doc.loadURL(htmlUrl(reviewDocumentHtml(relativePath, text, theme))), frame.loadURL(htmlUrl(reviewOverlayHtml(selected.projectName, theme, modelLogo))), toolbar.loadURL(barUrl)]);
      if (closed || doc.isDestroyed()) throw new Error('La revisión se cerró antes de abrirse.');
      controller.open({ isAlive: () => !doc.isDestroyed(), close: disposeWindows,
        step: async () => {
          if (doc.isDestroyed() || doc.isMinimized() || !ownedFocus()) throw new Error('El visor perdió el foco; la revisión se detuvo.');
          return await doc.webContents.executeJavaScript(scrollStep) as { before: number; after: number; maximum: number };
        } });
      doc.show(); toolbar.showInactive(); clampBar();
    } catch (error) { controller.fail(error); disposeWindows(); throw error; }
    finally { opening = false; }
  }
  async function act(action: unknown): Promise<void> {
    if (typeof action !== 'string' || !actions.includes(action as ScreenControlAction)) throw new Error('No se reconoce esa acción en Encuadre. Usa los botones del control de revisión.');
    if (opening) throw new Error('Espera a que el visor termine de abrirse antes de enviar otra acción.');
    switch (action as ScreenControlAction) {
      case 'start': case 'resume': viewer?.show(); viewer?.focus(); controller.start(); break;
      case 'pause': await controller.pause(); break;
      case 'takeControl': await controller.takeControl(); viewer?.focus(); break;
      case 'cancel': controller.cancel(); break;
      case 'close': controller.close(); source = null; break;
    }
  }
  function isBarSender(event: IpcMainInvokeEvent): boolean {
    return !!bar && !bar.isDestroyed() && barUrl !== '' && event.sender === bar.webContents &&
      event.senderFrame === bar.webContents.mainFrame && event.senderFrame?.url === barUrl;
  }
  function assertScreenSender(event: IpcMainInvokeEvent): void {
    if (!isBarSender(event)) assertMainSender(event);
  }
  handleDesktopIpc(ipcMain, desktopChannels.screenControl, assertScreenSender, async (event, method: unknown, ...args: unknown[]) => {
    if (closed) throw new Error('El control de revisión está cerrado.');
    if (method === 'snapshot') return snapshot();
    if (method === 'act') return act(args[0]);
    if (method === 'moveBar') {
      const [dx, dy] = args;
      if (typeof dx !== 'number' || typeof dy !== 'number' || !Number.isInteger(dx) || !Number.isInteger(dy) || Math.abs(dx) > 32 || Math.abs(dy) > 32) throw new Error('El desplazamiento de la barra de Encuadre debe ser un paso corto válido.');
      if (bar && !bar.isDestroyed()) { const bounds = bar.getBounds(); bar.setPosition(bounds.x + dx, bounds.y + dy); clampBar(); }
      return;
    }
    if (isBarSender(event)) throw new Error('Elige el resultado desde el proyecto en ARCONTE.');
    if (method === 'sources') return sources();
    if (method === 'open') return open(args[0], args[1], args[2]);
    throw new Error('No se reconoce esa operación en Encuadre.');
  });
  const displayChanged = (): void => {
    if (viewer && !viewer.isDestroyed()) {
      const bounds = viewer.getBounds();
      const area = screen.getDisplayMatching(bounds).workArea;
      viewer.setMinimumSize(Math.min(400, area.width), Math.min(300, area.height));
      viewer.setBounds(fitReviewBounds(bounds, area));
    }
    clampBar(); updateOverlay();
  };
  screen.on('display-metrics-changed', displayChanged); screen.on('display-removed', displayChanged);
  return { close() {
    closed = true; controller.close(); disposeWindows();
    ipcMain.removeHandler(desktopChannels.screenControl);
    screen.removeListener('display-metrics-changed', displayChanged); screen.removeListener('display-removed', displayChanged);
  } };
}
