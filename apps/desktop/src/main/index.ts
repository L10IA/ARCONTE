import { language } from '../i18n/runtime-main.ts';
import { LANGUAGE_ARGUMENT } from '../../../../packages/contracts/src/language.ts';
import { handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { registerQuotaCheckpoint } from './desktop-quota-checkpoint.ts';
import { createQuotaCheckpointWork } from './quota-checkpoint-work.ts';
import { registerChatWork, type ChatHost } from './governance/chat-work.ts';
import { registerExtensionReview } from './governance/extensions.ts';
import { registerLocalMcp } from './governance/local-mcp.ts';
import { registerChatInbox } from './governance/chat-inbox.ts';
import { registerLiveChat } from './governance/live-chat.ts';
import { readWorkSignal, startWorkSignal } from './work-signal.ts';
import { registerDrafts } from './governance/drafts.ts';
import { registerCodexPairing } from './governance/codex-pairing.ts';
import { CodexPairing } from '../../../../packages/core/src/codex-pairing.ts';
import { suggestChatContext } from './governance/chat-context.ts';
import type { AuthorizeProjectDispatch } from '../../../../packages/core/src/project-dispatch-broker.ts';
import { executablePathDirectories, isLocalAbsolutePath, resolveAgyExecutable, resolveCodexExecutable } from '../../../../packages/core/src/security-primitives.ts';
import { app, BrowserWindow, MessageChannelMain, dialog, globalShortcut, ipcMain, Menu, screen, session, type IpcMainInvokeEvent } from 'electron';
import { desktopMenuTemplate } from './application-menu.ts';
import { existsSync, mkdirSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { saveProjectDriftTask } from '../../../../packages/core/src/deliverables-service.ts';
import { ContinuityBackupService, DesktopRestoreGate } from '../../../../packages/core/src/continuity-backup-service.ts';
import { TaskService } from '../../../../packages/core/src/task-service.ts';
import { DurableProjectDispatch } from '../../../../packages/core/src/durable-project-dispatch.ts';
import { PolicyBrokerService } from '../../../../packages/core/src/policy-broker-service.ts';
import { markDefaultDataRoot } from '../../../../packages/storage/src/data-ownership.ts';
import type { CapabilityInspection } from '../../../../packages/contracts/src/capability.ts';
import type { GlobalShortcutStatus } from '../../../../packages/contracts/src/diagnostics-portable.ts';
import type { UpdateTaskInput } from '../../../../packages/contracts/src/task.ts';
import { desktopChannels, type DesktopSnapshot } from '../desktop-api.ts';
import { isLabSimulatorsEnabled } from './governance/lab-mode.ts';
import { reportStartupError } from './startup-error.ts';
import { diagnosticFailure } from '../../../../packages/core/src/diagnostic-metadata.ts';
import { showCopyPendingWindow } from './startup-error-window.ts';
import { registerAcpWorkspace } from './acp-workspace.ts';
import { registerCliAgentProjects } from './cli-agent-project.ts';
import { registerCodexProjects } from './codex-project.ts';
import { registerContextMemory } from './context-memory.ts';
import { registerForge } from './forge.ts';
import { getForgeVerifierTrustedKeys } from './forge-trust.ts';
import { registerGovernance } from './governance.ts';
import { resolveKnownProjects } from './governance/project-sources.ts';
import { attachDesktopGlobalErrorHooks } from './governance/support-bundle.ts';
import { createProjectDispatchApproval } from './governance/project-dispatch.ts';
import { SupportBundleService } from '../../../../packages/core/src/support-bundle-service.ts';
import { registerOrganization } from './organization.ts';
import { registerLocalExtensions } from './local-extensions.ts';
import { closeIsolatedPreviewWindow } from './isolated-preview.ts';
import { closePrototypePreview } from './governance/lienzo-prototype-preview.ts';
import { activeWorkNames, closeWithDeadline, describeShutdownProblems } from './app-shutdown.ts';
import { registerScreenControl } from './screen-control.ts';
import { registerSystemBar } from './system-bar.ts';
import { registerDesktopUpdater } from './desktop-updater.ts';
import { installWebSecurityPolicy } from './web-security-policy.ts';
import {
  createDesktopShutdownAdapter, createDesktopWorkInventory, isAutomatedLaunch, shutdownConfirmationDialog, type ActiveDesktopWorkEntry,
} from './desktop-shutdown-collectors.ts';
import { createElectronDesktopTray, type DesktopTrayController } from './electron-tray.ts';
import { readAcpWorkspaceSources, setHostDefaultAcpCipher } from '../../../../packages/storage/src/acp-workspace-store.ts';
import { electronSecretCipher } from './governance/api-workers.ts';
import { OrganizationService } from '../../../../packages/core/src/organization-service.ts';
import { OrganizationStore } from '../../../../packages/storage/src/organization-store.ts';

const workspaceId = 'local';
const rendererPath = join(__dirname, 'renderer', 'index.html');
const rendererUrl = pathToFileURL(rendererPath).href;
const dataOverride = process.env.ARCONTE_DATA_DIR;
const dataRoot = dataOverride ?? join(process.env.LOCALAPPDATA ?? app.getPath('appData'), 'ARCONTE', 'state');
if (!isAbsolute(dataRoot)) throw new Error('ARCONTE_DATA_DIR must be an absolute path');
const createdRoot = !existsSync(dataRoot);
mkdirSync(dataRoot, { recursive: true });
app.setPath('userData', dataRoot);
app.setAppUserModelId('com.arconte.desktop');
// One writer per data directory. Test instances use independent ARCONTE_DATA_DIRs.
// app.exit no detiene este módulo: sin process.exit, una segunda instancia seguía registrando el
// arranque y podía llegar a abrir la base de datos de la primera.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
  process.exit(0);
}

let window: BrowserWindow | null = null;
let tasks: TaskService | undefined;
// Set when the application could not start: from then on it ends with 1,
// and closing the window that says why must not end it with 0 first.
let startupFailed = false;
let acp: ReturnType<typeof registerAcpWorkspace> | undefined;
let codex: ReturnType<typeof registerCodexProjects> | undefined;
let cliAgent: ReturnType<typeof registerCliAgentProjects> | undefined;
let chatWork: ReturnType<typeof registerChatWork> | undefined;
let chatInbox: ReturnType<typeof registerChatInbox> | undefined;
let liveChat: ReturnType<typeof registerLiveChat> | undefined;
let contextMemory: ReturnType<typeof registerContextMemory> | undefined;
let forge: ReturnType<typeof registerForge> | undefined;
let governance: ReturnType<typeof registerGovernance> | undefined;
let organization: ReturnType<typeof registerOrganization> | undefined;
let screenControl: ReturnType<typeof registerScreenControl> | undefined;
let updater: ReturnType<typeof registerDesktopUpdater> | undefined;
let systemBar: ReturnType<typeof registerSystemBar> | undefined;
let durable: DurableProjectDispatch | undefined;
let drafts: ReturnType<typeof registerDrafts> | undefined;
/** Lo escrito y los encargos se agrupan antes de llegar al disco. */
const flushKept = () => { drafts?.flush(); chatWork?.flush(); liveChat?.flush(); };
let restore: DesktopRestoreGate | undefined;
let quotaCheckpoint: ReturnType<typeof registerQuotaCheckpoint> | undefined;
let trayController: DesktopTrayController | null = null;
let unsubscribeDrainTray: (() => void) | undefined;
let detachGlobalErrorHooks: (() => void) | undefined;
let relaunchAfterClose = false;
let quittingAgents = false;
let finishedQuittingAgents = false;
// La salida ya se confirmó (desde la bandeja): la ventana no vuelve a preguntar al cerrarse.
let quitConfirmed = false;
const GLOBAL_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+A';
let shortcutStatus: GlobalShortcutStatus = {
  accelerator: GLOBAL_SHORTCUT_ACCELERATOR,
  registered: false,
  detail: 'Atajo global pendiente de registro.',
};
// The standalone companion can ask for its normal private launch. No path,
// project, action or permission can be supplied from the command line.
let wantsBar = app.isPackaged && process.argv.includes('--connect-bar');
let startBar: ReturnType<typeof setTimeout>|undefined;
function offerBar() {
  if(!wantsBar || !window || !systemBar || startBar) return;
  wantsBar=false;
  startBar=setTimeout(()=>{
    startBar=undefined;
    if(!quittingAgents && !finishedQuittingAgents && window && !window.isDestroyed()) {
      void systemBar?.launch().catch(()=>{ /* Settings offers manual retry. */ });
    }
  },700);
}
app.on('second-instance', (_event,argv) => {
  if(app.isPackaged && argv.includes('--connect-bar')) {
    wantsBar=true;
    offerBar();
    return;
  }
  window?.restore(); window?.focus();
});
// Antes de crear cualquier ventana: permisos negados por defecto en toda sesión
// que use la aplicación y, en todo webContents, sin ventanas nuevas, sin
// <webview> y sin navegar fuera de la página propia. Solo la página propia de
// la ventana principal puede escribir texto en el portapapeles.
const webSecurity = installWebSecurityPolicy(app, {
  ownPageUrl: rendererUrl,
  isMainAppContents: contents => window !== null && !window.isDestroyed() && contents === window.webContents,
});

function assertLocalSender(event: IpcMainInvokeEvent): void {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame?.url !== rendererUrl) {
    throw new Error('untrusted IPC sender');
  }
  restore?.assertAccepting();
}

function hasAnyExistingFile(paths: string[]): boolean {
  return paths.some(candidate => {
    try {
      return isLocalAbsolutePath(candidate) && existsSync(candidate);
    } catch {
      return false;
    }
  });
}

function inspectTools(probeAuth = false): CapabilityInspection[] {
  const pathDirs = executablePathDirectories(process.env.PATH ?? '');
  const user = app.getPath('home');
  const appData = process.env.APPDATA ?? app.getPath('appData');
  const localAppData = process.env.LOCALAPPDATA ?? '';
  const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR?.trim();
  const codexHome = process.env.CODEX_HOME?.trim();
  return [
    {
      id: 'Codex',
      names: [],
      dirs: [],
      detected: !!resolveCodexExecutable({ homeDir: user, requireExisting: true }),
      authHints: [
        ...(codexHome ? [join(codexHome, 'auth.json'), join(codexHome, 'config.toml')] : []),
        join(user, '.codex', 'auth.json'),
        join(user, '.codex', 'config.toml'),
      ],
    },
    {
      id: 'Claude Code',
      names: ['claude.exe'],
      dirs: [join(user, '.local', 'bin')],
      authHints: [
        ...(claudeConfigDir ? [join(claudeConfigDir, '.credentials.json'), join(claudeConfigDir, 'settings.json')] : []),
        join(user, '.claude', '.credentials.json'),
        join(user, '.claude.json'),
      ],
    },
    {
      id: 'OpenCode (Kimi / DeepSeek)',
      names: ['opencode.exe', 'opencode.cmd'],
      dirs: isLocalAbsolutePath(appData) ? [join(appData, 'npm', 'node_modules', '@opencode', 'cli', 'bin'), join(appData, 'npm')] : [],
      authHints: [
        join(user, '.local', 'share', 'opencode', 'auth.json'),
        join(user, '.config', 'opencode', 'config.json'),
        ...(isLocalAbsolutePath(appData) ? [join(appData, 'opencode', 'auth.json')] : []),
      ],
    },
    {
      id: 'Gemini CLI',
      names: ['gemini.cmd', 'gemini.exe'],
      dirs: [],
      authHints: [
        join(user, '.gemini', 'oauth_creds.json'),
        join(user, '.gemini', 'settings.json'),
      ],
    },
    {
      id: 'Antigravity CLI',
      names: [],
      dirs: [],
      detected: !!resolveAgyExecutable({ appDataFallback: app.getPath('appData') }),
      authHints: [
        join(user, '.gemini', 'antigravity'),
        ...(isLocalAbsolutePath(localAppData) ? [join(localAppData, 'agy')] : []),
      ],
    },
  ].map(({ id, names, dirs, detected, authHints }) => {
    const found = detected ?? [...dirs, ...pathDirs].some((dir) => names.some((name) => existsSync(join(dir, name))));
    if (!found) {
      return {
        schemaVersion: 1,
        id,
        availability: 'unavailable' as const,
        detail: 'Ejecutable sin localizar',
      };
    }
    if (probeAuth) {
      const hasSession = hasAnyExistingFile(authHints);
      return {
        schemaVersion: 1,
        id,
        availability: hasSession ? ('verified' as const) : ('needs-user-login' as const),
        detail: hasSession
          ? 'Binario y perfil de sesión local detectados'
          : 'Binario detectado; inicia sesión desde este cliente CLI',
      };
    }
    return {
      schemaVersion: 1,
      id,
      availability: 'available-unverified' as const,
      detail: 'Binario detectado · comprobar sesión',
    };
  });
}

/** Avisos en vivo: solo a la ventana principal con la página propia cargada. */
function sendToMainWindow(channel: string, event: unknown): boolean {
  if (!window || window.isDestroyed()) return false;
  const contents = window.webContents;
  if (contents.isDestroyed() || contents.getURL() !== rendererUrl) return false;
  contents.send(channel, event);
  return true;
}

function activeWork(): string[] {
  return activeWorkNames([
    { name: 'Antigravity ACP', active: Boolean(acp?.hasActiveWork) },
    { name: 'Codex', active: Boolean(codex?.hasActiveWork) },
    { name: 'agente CLI', active: Boolean(cliAgent?.hasActiveWork) },
    { name: 'despacho durable', active: Boolean(durable?.hasActiveWork) },
    { name: 'encargos del chat', active: Boolean(chatWork?.stopsOnClose) },
    { name: 'conversaciones', active: Boolean(chatInbox?.hasActiveWork) },
    { name: 'chat en vivo', active: Boolean(liveChat?.working) },
    { name: 'FORJA', active: Boolean(forge?.hasActiveWork) },
    { name: 'Estudio de flujos', active: Boolean(governance?.workflowStudio.hasActiveWork) },
    { name: 'ejecución en equipo', active: Boolean(governance?.teamExecution.hasActiveWork) },
    { name: 'LIENZO 1.1', active: Boolean(governance?.lienzo11.hasActiveWork) },
  ]);
}

/**
 * Confirma la salida si hay trabajo en curso y el usuario no desactivó el aviso. Sirve para cerrar
 * la ventana y para «Salir» desde la bandeja: antes, la bandeja cerraba sin preguntar porque el
 * cierre de agentes marcaba la salida como en curso antes de que la ventana llegara a confirmar.
 */
function confirmQuitWithActiveWork(parent: BrowserWindow | null): boolean {
  const running = activeWork();
  if (running.length === 0) return true;
  let shouldConfirm = true;
  try {
    shouldConfirm = governance?.preferences.get().confirmCloseWithActiveTasks ?? true;
  } catch {
    shouldConfirm = true;
  }
  if (!shouldConfirm) return true;
  const options = {
    type: 'warning' as const,
    title: 'Cerrar ARCONTE',
    message: 'Hay procesos activos en curso.',
    detail: `Si cierras ARCONTE ahora se detendrán: ${running.join(', ')}. Puedes cambiar este aviso en Configuración.`,
    buttons: ['Seguir trabajando', 'Cerrar de todos modos'],
    defaultId: 0,
    cancelId: 0,
  };
  const choice = parent && !parent.isDestroyed() ? dialog.showMessageBoxSync(parent, options) : dialog.showMessageBoxSync(options);
  return choice === 1;
}

// Antes de que se retire la sesión de LIENZO, pedir la última copia a la ventana
// propietaria. La ventana sigue viva durante la escritura, también al salir por la bandeja.
let waitingForStudio = false;
/** La persona vuelve al trabajo: un cierre posterior no reinicia ARCONTE ni abre el instalador. */
function stayOpen(): void {
  quitConfirmed = false;
  relaunchAfterClose = false;
  updater?.disarm();
}
let studioReadyToClose = false;
function waitForStudio(parent: BrowserWindow | null): boolean {
  if (waitingForStudio) return true;
  if (studioReadyToClose || !governance?.lienzo11.isOpen || !parent || parent.isDestroyed() || parent.webContents.isDestroyed()) return false;
  if (!governance.lienzo11.prepareExit()) {
    stayOpen();
    if (restore?.pending) restore.service.cancelDesktopRestore('La persona canceló el cierre.');
    dialog.showMessageBoxSync(parent, {
      type: 'info', title: 'LIENZO',
      message: 'LIENZO está guardando archivos. Vuelve a cerrar ARCONTE cuando termine.'
    });
    return true;
  }
  waitingForStudio = true;
  const { port1, port2 } = new MessageChannelMain();
  const enabled = parent.isEnabled();
  if (enabled) parent.setEnabled(false);
  let done = false;
  const finish = (saved: boolean) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    port1.close();
    waitingForStudio = false;
    if (!saved && !parent.isDestroyed()) {
      const decision = dialog.showMessageBoxSync(parent, {
        type: 'warning', title: 'LIENZO',
        message: 'No se pudo confirmar la última copia de LIENZO.',
        detail: 'Vuelve al estudio para reintentar la copia o guardar una versión. Si sales ahora puedes perder los últimos cambios.',
        buttons: ['Volver al estudio', 'Salir sin guardar'], defaultId: 0, cancelId: 0
      });
      if (decision !== 1) {
        governance?.lienzo11.cancelExit();
        if (!parent.isDestroyed() && enabled) parent.setEnabled(true);
        stayOpen();
        if (restore?.pending) restore.service.cancelDesktopRestore('La persona canceló el cierre.');
        return;
      }
    }
    studioReadyToClose = true;
    quitConfirmed = true;
    app.quit();
  };
  const timer = setTimeout(() => finish(false), 15000);
  port1.once('message', event => finish(event.data === true));
  port1.start();
  try { parent.webContents.postMessage(desktopChannels.lienzo11, null, [port2]); }
  catch { finish(false); }
  return true;
}

function requestQuit(): void {
  if (quittingAgents || finishedQuittingAgents) return;
  if (!restore?.pending && !confirmQuitWithActiveWork(window)) return;
  quitConfirmed = true;
  app.quit();
}

/** Devuelve false si la persona cancela porque hay trabajo en curso. */
function requestRestart(): boolean {
  if (restore?.pending) return false;
  requestQuit();
  if (!quitConfirmed) return false;
  relaunchAfterClose = true;
  return true;
}

/** Trabajo que se perdería al cerrar para actualizar. Aquí no se ofrece cerrar de todos modos. */
function updateBlockers(): string[] {
  const names = activeWork();
  if (restore?.pending) names.push('restauración');
  if (quotaCheckpoint?.coordinator.snapshot.phase === 'saving') names.push('checkpoint de cuota');
  return names;
}

function quitToUpdate(): boolean {
  // La persona ya estaba saliendo: ese cierre no pidió instalar nada.
  if (quitConfirmed || waitingForStudio || quittingAgents || finishedQuittingAgents) return false;
  requestQuit();
  return quitConfirmed;
}

async function openWindow(): Promise<void> {
  // Electron's workArea is in DIP. Fit the actual desktop even at 200% scaling
  // on a small display; changing CSS zoom would hide, not solve, clipped controls.
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(1080, area.width);
  const height = Math.min(720, area.height);
  const next = new BrowserWindow({
    width,
    height,
    x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.floor((area.height - height) / 2),
    minWidth: Math.min(720, width),
    minHeight: Math.min(560, height),
    show: false,
    backgroundColor: '#20221f',
    title: 'ARCONTE',
    icon: join(__dirname, 'arconte.ico'),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      additionalArguments: [LANGUAGE_ARGUMENT + language],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  window = next;
  next.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  next.webContents.on('will-navigate', (event) => event.preventDefault());
  next.webContents.on('will-attach-webview', (event) => event.preventDefault());
  next.once('ready-to-show', () => next.show());
  next.webContents.on('render-process-gone', () => { void chatWork?.suspend(); void chatInbox?.stopQuotaWork(); void liveChat?.suspend(); });
  next.webContents.on('did-start-navigation', (_event, _url, sameDocument, isMainFrame) => {
    if (isMainFrame && !sameDocument && chatWork?.hasActiveWork) void chatWork.suspend();
    if (isMainFrame && !sameDocument && chatInbox?.hasActiveWork) void chatInbox.stopQuotaWork();
    if (isMainFrame && !sameDocument) void liveChat?.suspend();
  });
  // Al apagar o reiniciar Windows no llegan before-quit ni will-quit.
  next.on('session-end', flushKept);
  next.on('close', event => {
    if (restore?.pending || quittingAgents || finishedQuittingAgents || quitConfirmed) return;
    if (waitingForStudio || !confirmQuitWithActiveWork(next) || waitForStudio(next)) event.preventDefault();
  });
  next.once('closed', () => {
    if (window !== next) return;
    screenControl?.close();
    window = null;
    // La ventana principal es la aplicación. `window-all-closed` no llega mientras
    // exista otra ventana (la vista previa aislada o la auxiliar oculta de FORJA),
    // y sin este cierre el proceso quedaba vivo, sin ventana y con los agentes
    // en marcha, reteniendo el candado de instancia única.
    closeIsolatedPreviewWindow();
    closePrototypePreview();
    if (!startupFailed) app.quit();
  });
  // La misma dirección que comprueba assertLocalSender: `loadFile` escribe de otra
  // forma «~», «[», «]» y «%», y con esas rutas ARCONTE rechazaba su propia página.
  await next.loadURL(rendererUrl);
}

void app.whenReady().then(async () => {
  webSecurity.secureSession(session.defaultSession);
  Menu.setApplicationMenu(Menu.buildFromTemplate(desktopMenuTemplate(process.platform, app.isPackaged)));
  setHostDefaultAcpCipher(electronSecretCipher);
  const supportBundle = new SupportBundleService(dataRoot);
  detachGlobalErrorHooks = attachDesktopGlobalErrorHooks(supportBundle);
  void supportBundle.applyRetention().catch(() => {});
  const continuity = new ContinuityBackupService(dataRoot, app.getVersion(), { cipher: electronSecretCipher });
  const restored = await continuity.resumeDesktopRestore();
  const service = new TaskService(join(app.getPath('userData'), 'arconte.sqlite'));
  tasks = service;
  if (dataOverride === undefined) markDefaultDataRoot(dataRoot, createdRoot ? 'created' : 'database');
  handleDesktopIpc(ipcMain, desktopChannels.inspect, assertLocalSender, (event, options?: unknown): DesktopSnapshot => {
    const probeAuth = Boolean(
      options && typeof options === 'object' && !Array.isArray(options) && (options as { probeAuth?: unknown }).probeAuth === true,
    );
    return {
      schemaVersion: 1,
      platform: `${platform()} ${release()} · ${arch()}`,
      dataRoot,
      labSimulatorsEnabled: isLabSimulatorsEnabled(app.isPackaged),
      tools: inspectTools(probeAuth),
      tasks: service.listTasks(workspaceId),
    };
  });
  handleDesktopIpc(ipcMain, desktopChannels.createTask, assertLocalSender, (event, title: unknown) => {
    if (typeof title !== 'string' || !title.trim() || title.length > 180) throw new Error('invalid task title');
    return service.createTask({ title, workspaceId });
  });
  handleDesktopIpc(ipcMain, desktopChannels.updateTask, assertLocalSender, (event, taskId: unknown, patch: unknown) => {
    if (typeof taskId !== 'string' || !taskId.trim()) throw new Error('invalid task id');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('invalid task update');
    const existing = service.getTask(taskId);
    if (!existing || existing.workspaceId !== workspaceId) throw new Error('unknown local task');
    return service.updateTask(taskId, patch as UpdateTaskInput);
  });
  handleDesktopIpc(ipcMain, desktopChannels.deleteTask, assertLocalSender, (event, taskId: unknown) => {
    if (typeof taskId !== 'string' || !taskId.trim()) throw new Error('invalid task id');
    const existing = service.getTask(taskId);
    if (!existing || existing.workspaceId !== workspaceId) throw new Error('unknown local task');
    return service.deleteTask(taskId);
  });
  contextMemory = registerContextMemory(dataRoot, assertLocalSender, () => {
    try {
      if (!existsSync(join(dataRoot, 'organization.sqlite'))) return [];
      const store = new OrganizationStore(dataRoot);
      try {
        const org = new OrganizationService(store);
        return org
          .snapshot()
          .entities.filter(e => e.kind === 'project' && !e.archivedAt && e.location?.kind === 'local-path')
          .map(e => ({
            id: e.source?.provider === 'acp-v1' ? e.source.nativeId : e.id,
            name: e.name,
            root: e.location!.value,
          }));
      } finally {
        store.close();
      }
    } catch {
      return [];
    }
  });
  try {
    const ok = globalShortcut.register(GLOBAL_SHORTCUT_ACCELERATOR, () => {
      if (!window || window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      if (!window.isVisible()) window.show();
      window.focus();
    });
    shortcutStatus = {
      accelerator: GLOBAL_SHORTCUT_ACCELERATOR,
      registered: ok,
      detail: ok
        ? `Atajo global ${GLOBAL_SHORTCUT_ACCELERATOR} activo para traer ARCONTE al frente.`
        : `El sistema no concedió el registro de ${GLOBAL_SHORTCUT_ACCELERATOR}; la aplicación continúa sin bloquearse.`,
    };
  } catch (err) {
    shortcutStatus = {
      accelerator: GLOBAL_SHORTCUT_ACCELERATOR,
      registered: false,
      detail: `No se pudo registrar ${GLOBAL_SHORTCUT_ACCELERATOR}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const pairing = new CodexPairing(dataRoot, electronSecretCipher);
  forge = registerForge(dataRoot, assertLocalSender, getForgeVerifierTrustedKeys, pairing);
  const policy = new PolicyBrokerService(dataRoot, {
    resolveProjectRoot: (projectId: string) =>
      resolveKnownProjects(dataRoot, { cipher: electronSecretCipher }).find(project => project.id === projectId)?.root ?? null,
  });
  const approve = createProjectDispatchApproval(policy, () => window, (agent, signal) => systemBar?.review(agent, signal));
  const authorizeDispatch: AuthorizeProjectDispatch = async request => {
    const assertAdmission = quotaCheckpoint?.coordinator.admission();
    const permit = await approve(request);
    if (!permit) return null;
    return () => { assertAdmission?.(); permit(); };
  };
  restore = new DesktopRestoreGate(continuity, () => {
    if (acp?.hasActiveWork) return 'Antigravity ACP';
    if (codex?.hasActiveWork) return 'Codex';
    if (cliAgent?.hasActiveWork) return 'agente CLI';
    if (durable?.hasActiveWork) return 'despacho durable';
    if (chatWork?.hasActiveWork) return 'encargos del chat';
    if (chatInbox?.hasActiveWork) return 'conversaciones';
    if (liveChat?.working) return 'chat en vivo';
    if (forge?.hasActiveWork) return 'FORJA';
    if (governance?.workflowStudio.hasActiveWork) return 'Estudio de flujos';
    if (governance?.teamExecution.hasActiveWork) return 'ejecución en equipo';
    if (governance?.lienzo11.hasActiveWork) return 'LIENZO 1.1';
  }, () => app.quit());
  const shutdownInventory = createDesktopWorkInventory({
    tasks: service,
    workQueue: {
      getSnapshot: () => governance?.workQueue.getSnapshot() ?? Promise.resolve({ items: [] }),
    },
    getActiveDesktopWork: () => {
      const active: ActiveDesktopWorkEntry[] = [];
      if (chatInbox?.hasActiveWork) {
        active.push({ id: 'desktop:chat-inbox', source: 'agent-run', title: 'Conversaciones', state: 'running' });
      }
      if (liveChat?.working) {
        active.push({ id: 'desktop:live-chat', source: 'agent-run', title: 'Chat en vivo', state: 'running' });
      }
      if (chatWork?.hasActiveWork) {
        active.push({ id: 'desktop:chat-work', source: 'agent-run', title: 'Encargos del chat', state: 'running' });
      }
      if (acp?.hasActiveWork) {
        active.push({ id: 'desktop:acp', source: 'external-session', title: 'Sesión Antigravity ACP', state: 'running' });
      }
      if (codex?.hasActiveWork) {
        active.push({ id: 'desktop:codex', source: 'agent-run', title: 'Proyecto Codex', state: 'running' });
      }
      if (cliAgent?.hasActiveWork) {
        active.push({ id: 'desktop:cli-agent', source: 'agent-run', title: 'Agente CLI', state: 'running' });
      }
      if (durable?.hasActiveWork) {
        active.push({ id: 'desktop:durable', source: 'work-queue', title: 'Despacho durable', state: 'running' });
      }
      if (forge?.hasActiveWork) {
        active.push({ id: 'desktop:forge', source: 'agent-run', title: 'Módulos FORJA', state: 'running' });
      }
      if (governance?.workflowStudio.hasActiveWork) {
        active.push({ id: 'desktop:workflow-studio', source: 'agent-run', title: 'Estudio de flujos', state: 'running' });
      }
      if (governance?.teamExecution.hasActiveWork) {
        active.push({ id: 'desktop:team-execution', source: 'agent-run', title: 'Ejecución en equipo', state: 'running' });
      }
      if (governance?.lienzo11.hasActiveWork) {
        active.push({ id: 'desktop:lienzo-11', source: 'agent-run', title: 'LIENZO 1.1', state: 'running' });
      }
      if (restore?.pending) {
        active.push({ id: 'desktop:restore', source: 'write', title: 'Restauración de continuidad', state: 'pending' });
      }
      if (quotaCheckpoint?.coordinator.snapshot.phase === 'saving') {
        active.push({ id: 'desktop:quota-checkpoint', source: 'write', title: 'Checkpoint de cuota', state: 'saving' });
      }
      return active;
    },
  });
  governance = registerGovernance(dataRoot, app.getVersion(), assertLocalSender, () => shortcutStatus, {
    getForgeVerifierTrustedKeys,
    policy, authorizeDispatch, restore, pairing,
    restart: requestRestart,
    taskService: service,
    createDraftTask: input => saveProjectDriftTask(dataRoot, input, service.listAllTasks()),
    shutdownInventory,
    shutdownAdapter: createDesktopShutdownAdapter({
      packaged: app.isPackaged,
      automated: isAutomatedLaunch(name => app.commandLine.hasSwitch(name)),
    }),
    authorizeShutdown: async request => {
      if (!window || window.isDestroyed()) return false;
      return (await dialog.showMessageBox(window, shutdownConfirmationDialog(request))).response === 1;
    },
    supportBundle,
    sendToMainWindow,
    authorizeRepair: async repairInput => {
      if (!window || window.isDestroyed()) return false;
      const result = await dialog.showMessageBox(window, {
        type: 'question',
        title: 'Reparación autorizada de diagnóstico',
        message: `¿Autorizar la acción "${repairInput.actionId}"?`,
        detail: 'ARCONTE creará un respaldo del archivo corrupto en la carpeta de diagnóstico antes de limpiarlo.',
        buttons: ['Cancelar', 'Autorizar reparación'],
        defaultId: 0,
        cancelId: 0,
      });
      return result.response === 1;
    },
  });
  durable = new DurableProjectDispatch(service, governance.workQueue);
  cliAgent = registerCliAgentProjects(dataRoot, assertLocalSender, () => window, authorizeDispatch, durable, governance.visualStudio);
  const chatHost: ChatHost = {
    savings: governance.authorizedSavings, memory: () => contextMemory!.service,
    dataRoot, policy, pairing, queue: governance.workQueue, assertSender: assertLocalSender, parent: () => window,
    project(id) {
      const project = resolveKnownProjects(dataRoot, { cipher: electronSecretCipher }).find(p => p.id === id);
      if (!project?.root) throw new Error('Elige un proyecto local disponible para delegar.');
      return { id, name: project.name, root: project.root };
    },
    admission() {
      const assert = quotaCheckpoint?.coordinator.admission();
      return () => {
        assert?.();
        restore?.assertAccepting();
        if (!assert || quittingAgents || finishedQuittingAgents) throw new Error('No se pueden iniciar encargos ahora.');
      };
    },
  };
  registerCodexPairing(chatHost, pairing);
  codex = registerCodexProjects(dataRoot, assertLocalSender, () => window, authorizeDispatch, durable, governance.visualStudio, pairing);
  chatWork = registerChatWork(chatHost);
  chatInbox = registerChatInbox(chatHost);
  liveChat = registerLiveChat(chatHost, change => sendToMainWindow(desktopChannels.liveChatChanged, change), governance.lienzo11.live);
  drafts = registerDrafts(dataRoot, assertLocalSender);
  const signalSources = {
    working: () => activeWork().length > 0,
    needs: () => Boolean(liveChat?.asking || acp?.asking),
    agents: () => [acp, codex, cliAgent, chatWork, chatInbox, liveChat, governance?.teamExecution].flatMap(source => source?.activeQuotaProviders() ?? []),
  };
  handleDesktopIpc(ipcMain, desktopChannels.workSignal, assertLocalSender, () => readWorkSignal(signalSources));
  app.once('will-quit', startWorkSignal(signalSources, signal => sendToMainWindow(desktopChannels.workSignalChanged, signal)));
  handleDesktopIpc(ipcMain, desktopChannels.chatContext, assertLocalSender, (_event, id, ...extra) => {
    if (typeof id !== 'string' || !id || id.length > 256 || extra.length) throw new Error('Selecciona un proyecto.');
    return suggestChatContext(chatHost.project(id).root);
  });
  const projectWork = createQuotaCheckpointWork(() => ({ tasks: service, acp, codex, cliAgent, durable, chatWork, chatInbox, liveChat, forge, governance }));
  acp = registerAcpWorkspace(dataRoot, assertLocalSender, () => window, authorizeDispatch, {
    isBusy: async projectId => (await projectWork.collect()).some(item => item.projectId === projectId),
    setArchived: (projectId, archived) => organization?.setProjectArchived(projectId, archived),
  });
  if (existsSync(join(dataRoot, 'harness-v1.sqlite'))) {
    const report = (error: unknown) => console.error('No se pudo reconciliar un despacho al iniciar:', diagnosticFailure(error));
    app.once('before-quit', durable.recoverOnStartup('desktop:codex', codex.reconcile, report));
    app.once('before-quit', durable.recoverOnStartup('desktop:claude', cliAgent.reconcile, report));
  }
  screenControl = registerScreenControl(dataRoot, assertLocalSender, () => window, language);
  systemBar = registerSystemBar({
    preferences:governance.preferences,version:app.getVersion(),
    language,
    dataRoot,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    assertSender: assertLocalSender,
    getWindow: () => window,
    subscribe: listener => service.subscribe(listener),
  });
  organization = registerOrganization(dataRoot, assertLocalSender, () => {
    const source = readAcpWorkspaceSources(dataRoot, { cipher: electronSecretCipher });
    return { tasks: service.listAllTasks(), acpProjects: source.projects, acpTasks: source.tasks };
  }, input => service.createTask(input));
  const review = registerExtensionReview(chatHost, chatInbox, organization.snapshot);
  registerLocalMcp(chatHost,review);
  registerLocalExtensions(chatHost,review, organization.snapshot,
    () => readAcpWorkspaceSources(dataRoot, { cipher: electronSecretCipher }).projects, () => window);
  quotaCheckpoint = registerQuotaCheckpoint({
    dataRoot, backups: continuity, getWindow: () => window, assertSender: assertLocalSender,
    canOffer: () => {
      const shutdown = governance?.power.getDrainCoordinator()?.getSnapshot().state;
      return !restore?.pending && !quittingAgents && Boolean(window && !window.isDestroyed()) &&
        (!shutdown || ['disabled', 'cancelled', 'failed', 'executed'].includes(shutdown));
    },
    work: projectWork,
  });
  updater = registerDesktopUpdater({
    dataRoot, preferences: governance.preferences, backups: continuity, assertSender: assertLocalSender,
    getWindow: () => window, busy: updateBlockers, quit: quitToUpdate,
  });
  await openWindow();
  systemBar.startNotifications();
  offerBar();
  quotaCheckpoint.poll();
  trayController = createElectronDesktopTray({
    iconPath: join(__dirname, 'arconte.ico'),
    onShowWindow: () => {
      if (!window || window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      if (!window.isVisible()) window.show();
      window.focus();
    },
    onCancelShutdown: async () => {
      await governance?.power.cancelDrainShutdown('Cancelado desde bandeja del sistema');
    },
    onQuit: requestQuit,
  });
  const drainCoordinator = governance.power.getDrainCoordinator();
  if (trayController && drainCoordinator) {
    trayController.updateShutdown(drainCoordinator.getSnapshot());
    unsubscribeDrainTray = drainCoordinator.subscribe(snap => trayController?.updateShutdown(snap));
  }
  if (restored?.status === 'failed' && window) {
    void dialog.showMessageBox(window, { type: 'warning',
      title: 'Restauración de continuidad', message: restored.detail, buttons: ['Cerrar'] });
  }
}).catch(async (error: unknown) => {
  // Cerrar la ventana interrumpe su carga: es una salida, no un arranque fallido.
  if (quittingAgents || finishedQuittingAgents) return;
  startupFailed = true;
  await reportStartupError(error, {
    window: (copyPath) => showCopyPendingWindow(copyPath, { icon: join(__dirname, 'arconte.ico') }),
    box: (message) => dialog.showErrorBox('ARCONTE', message),
    log: (message) => console.error(message),
  });
  app.exit(1);
});

app.on('window-all-closed', () => { if (!startupFailed) app.quit(); });
app.on('before-quit', event => {
  if (!quittingAgents && !finishedQuittingAgents && waitForStudio(window)) {
    event.preventDefault();
    return;
  }
  screenControl?.close();
  if ((!acp && !codex && !cliAgent && !forge && !governance && !durable && !chatWork && !chatInbox && !liveChat) || finishedQuittingAgents) return;
  event.preventDefault();
  if (quittingAgents) return;
  quittingAgents = true;
  // Todos los servicios con trabajo en curso se detienen en paralelo con un plazo común. La
  // ejecución en equipo, el Estudio de flujos y el despacho durable guardan su estado como en una
  // pausa por cuota; antes el proceso terminaba sin avisarles y quedaban marcados «en curso».
  const participants = [
    { name: 'encargos del chat', close: () => chatWork?.suspend() },
    { name: 'conversaciones', close: () => chatInbox?.stopQuotaWork() },
    { name: 'chat en vivo', close: () => liveChat?.close() },
    { name: 'Antigravity ACP', close: () => acp?.close() },
    { name: 'Codex', close: () => codex?.close() },
    { name: 'agente CLI', close: () => cliAgent?.close() },
    { name: 'FORJA', close: () => forge?.close() },
    { name: 'ejecución en equipo', close: () => governance?.teamExecution.stopQuotaWork() },
    { name: 'Estudio de flujos', close: () => governance?.workflowStudio.quotaWork.stopQuotaWork() },
    { name: 'despacho durable', close: () => durable?.stopQuotaWork() },
    { name: 'gobernanza', close: () => governance?.close() },
  ];
  void closeWithDeadline(participants).then(outcomes => {
    for (const outcome of outcomes) {
      if (outcome.status === 'failed') console.error(`Cierre de ${outcome.name}:`, diagnosticFailure(outcome.reason));
      else if (outcome.status === 'timed-out') console.error(`Cierre de ${outcome.name}: no terminó dentro del plazo.`);
    }
    const forgeShutdown = outcomes.find(outcome => outcome.name === 'FORJA');
    if (forgeShutdown?.status === 'failed') dialog.showErrorBox('Cierre de FORJA', String(forgeShutdown.reason));
    const problems = describeShutdownProblems(outcomes);
    if (restore?.pending) {
      if (problems) {
        const detail = 'Se canceló la restauración: ' + problems;
        restore.service.cancelDesktopRestore(detail);
        dialog.showErrorBox('Restauración de continuidad', detail);
      } else relaunchAfterClose = true;
    }
    finishedQuittingAgents = true;
    flushKept();
    // Si algo no terminó dentro del plazo, se sale de todos modos: quedarse vivo sin ventana
    // retendría el candado de instancia única e impediría volver a abrir ARCONTE.
    if (outcomes.some(outcome => outcome.status === 'timed-out')) {
      // Esta salida no pasa por `will-quit`, y el instalador no continúa con la Barra abierta.
      try { systemBar?.close(); } catch { /* Se sale de todos modos. */ }
      updater?.launchOnExit();
      app.exit(0);
    } else app.quit();
  });
});
app.on('will-quit', () => {
  try {
    globalShortcut.unregisterAll();
  } catch {
    /* Ignorar errores al liberar el atajo global en cierre */
  }
  try {
    // La ventana ya se cerró: aquí está lo último que se escribió, también lo de mientras se detenían los agentes.
    flushKept();
    quotaCheckpoint?.close();
    try { detachGlobalErrorHooks?.(); } catch { /* ignore */ }
    try {
      unsubscribeDrainTray?.();
      trayController?.destroy();
      systemBar?.close();
      contextMemory?.close();
      organization?.close();
    }
    finally { tasks?.close(); }
    if (relaunchAfterClose) app.relaunch();
  } catch (error) {
    // Relanzar aquí mostraba el diálogo «A JavaScript error occurred» al cerrar; se registra.
    if (!restore?.pending) {
      console.error('Cierre de ARCONTE:', diagnosticFailure(error));
      return;
    }
    const detail = 'Se canceló la restauración durante el cierre: ' + String(error);
    restore.service.cancelDesktopRestore(detail);
    dialog.showErrorBox('Restauración de continuidad', detail);
  } finally {
    // Un error al cerrar otro servicio no deja sin abrir el instalador que la persona pidió.
    if (!relaunchAfterClose) updater?.launchOnExit();
  }
});
