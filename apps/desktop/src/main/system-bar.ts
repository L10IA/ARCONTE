import { handleDesktopIpc } from './quota-checkpoint-admission.ts';
import { connectSystemBar } from './system-bar-session.ts';
import { BarCenter, panelSession } from './system-bar-center.ts';
import { DesktopPush } from './desktop-push.ts';
import { UPDATE_NOTICE_KEYS } from '../../../../packages/core/src/update-channel.ts';
import type { PreferencesService } from '../../../../packages/core/src/preferences-service.ts';
import { notificationDefaults, type NotificationPreferences } from '../../../../packages/contracts/src/preferences.ts';
import type { BarChatTarget } from '../../../../packages/contracts/src/system-bar.ts';
import type { AgentEvent } from '../../../../packages/contracts/src/event.ts';
import type { BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import type {
  SystemBarStatus,
  SystemBarTheme,
  SystemBarThemeSyncResult,
} from '../../../../packages/contracts/src/system-bar.ts';
import type { LanguageCode } from '../../../../packages/contracts/src/language.ts';
import {
  buildSystemBarLaunchEnv,
  resolveSystemBarExecutable,
  resolveSystemBarDataDir,
  writeSystemBarLanguageSync,
  writeSystemBarThemeSync,
} from '../../../../packages/core/src/system-bar-paths.ts';
import { desktopChannels } from '../desktop-api.ts';

const SYSTEM_BAR_METHODS = new Set(['getStatus', 'launch', 'stop', 'syncTheme','testNotification','updateNotice']);
const VALID_THEMES = new Set<SystemBarTheme>(['system', 'light', 'dark']);

function resolveRepoRoot(): string {
  const fromOut = resolve(__dirname, '..');
  if (existsSync(join(fromOut, 'package.json'))) return fromOut;
  return process.cwd();
}

export function registerSystemBar(options: {
  preferences:PreferencesService;
  version:string;
  dataRoot: string;
  language: LanguageCode;
  packaged: boolean;
  resourcesPath: string;
  assertSender: (event: IpcMainInvokeEvent) => void;
  getWindow: () => BrowserWindow | null;
  subscribe: (listener: (event: AgentEvent) => void) => () => void;
}): {
  getStatus(): SystemBarStatus;
  startNotifications():void;
  launch(): Promise<SystemBarStatus>;
  review(agent: string, signal: AbortSignal): Promise<'review' | 'deny'> | undefined;
  close(): void;
} {
  let connection: ReturnType<typeof connectSystemBar> | undefined;
  function focusDesktop() {
    const owner = options.getWindow();
    if (!owner || owner.isDestroyed()) return;
    if (owner.isMinimized()) owner.restore();
    if (!owner.isVisible()) owner.show();
    owner.focus();
    return owner;
  }

  function show(destination:'tasks'|'notification-settings') {
    const owner=focusDesktop();
    if(owner && !owner.webContents.isDestroyed()) owner.webContents.send(desktopChannels.systemBar,destination);
  }
  const center = new BarCenter(options.getWindow, alert=>connection?.session.attention(alert), ()=>{
    const contents=options.getWindow()?.webContents;
    if(contents && !contents.isDestroyed()) contents.send(desktopChannels.systemBar+':activity');
  }, row=>{
    const owner=focusDesktop();
    if (!owner || owner.webContents.isDestroyed()) return;
    const target:BarChatTarget|undefined = row && (row.agent!=='other' || row.workId) ? {
      projectId:row.projectId??'', client:row.agent==='claude-code'?'claude':row.agent==='antigravity'?'antigravity':'codex',
      threadId:row.threadId, mode:row.mode, workId:row.workId,
    } : undefined;
    owner.webContents.send(desktopChannels.systemBar,row && !target?'projects':'chat',target);
  }, options.language);
  const pushes=new DesktopPush(options.getWindow,options.language,options.dataRoot,options.version,panelSession,
    ()=>show('notification-settings'),()=>show('tasks'),ref=>center.open(ref),()=>center.lock(),
    ()=>connection?.session.managesPush??true);
  const configure=(settings:NotificationPreferences)=>{
    pushes.configurePrefs(settings);
    center.configure(pushes);
  };
  const stopObserving=options.preferences.onNotifications(configure);
  const unsubscribe=options.subscribe(event=>{
    connection?.session.event(event);
    try { pushes.event(event); } catch { /* Optional presentation never interrupts dispatch. */ }
  });
  const findExe = () =>
    resolveSystemBarExecutable({
      packaged: options.packaged,
      resourcesPath: options.resourcesPath,
      repoRoot: resolveRepoRoot(),
    });

  const barLocation = { dataRoot: options.dataRoot, dataDirOverride: process.env.ARCONTE_DATA_DIR, baseEnv: process.env };
  const shareLanguage = () => {
    // La Barra puede abrirse con el idioma de Windows: no poder publicarlo no impide usarla.
    try { writeSystemBarLanguageSync(options.dataRoot, options.language, barLocation); } catch { /* Se reintenta al abrirla. */ }
  };
  // Una Barra que ya se usó sigue el idioma elegido aunque se inicie por su cuenta.
  const barFolder = resolveSystemBarDataDir(barLocation);
  if (barFolder && existsSync(barFolder)) shareLanguage();

  const getStatus = (): SystemBarStatus => {
    const exe = findExe();
    if (!exe) {
      return {
        available: false,
        running: false,
        executablePath: null,
        detail: 'Para añadirla, cierra ARCONTE y vuelve a ejecutar el instalador. En «Accesos directos y barra», marca «Instalar la barra superior de ARCONTE para Windows».',
      };
    }
    const running = connection?.session.connected === true;
    return {
      available: true,
      running,
      executablePath: exe,
      detail: running ? 'Barra ARCONTE ejecutándose.' : 'Barra ARCONTE disponible.',
    };
  };

  const launch = async (): Promise<SystemBarStatus> => {
    const exe = findExe();
    if (!exe) {
      return getStatus();
    }
    if (!connection || connection.session.disconnected) {
      shareLanguage();
      const env = buildSystemBarLaunchEnv({
        baseEnv: process.env,
        dataRoot: options.dataRoot,
        dataDirOverride: process.env.ARCONTE_DATA_DIR,
      });
      const spawned = spawn(exe, ['--desktop'], {
        detached: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        env,
      });
      connection = connectSystemBar(spawned, destination => {
        const owner = focusDesktop();
        if (owner && !owner.webContents.isDestroyed()) owner.webContents.send(desktopChannels.systemBar, destination);
      }, focusDesktop);
      const current = connection;
      current.session.bindCenter({
        connect:()=>{if(current===connection) center.connect();},
        disconnect:()=>{if(current===connection) center.unlink();},
        open:ref=>{if(current===connection) center.open(ref);},
      });
      spawned.unref();
    }
    const attempt = connection;
    await attempt.startup;
    const status = getStatus();
    if (attempt === connection && status.available && !status.running) {
      status.detail = 'No se pudo conectar la Barra. Si ya está abierta, ciérrala desde sus Ajustes y vuelve a abrirla aquí.';
    }
    return status;
  };

  const stop = (): SystemBarStatus => {
    // A request before ready must not close an independent instance.
    if (connection?.session.connected) connection.session.close();
    return getStatus();
  };

  const syncTheme = async (theme: SystemBarTheme): Promise<SystemBarThemeSyncResult> => {
    if (!VALID_THEMES.has(theme)) {
      throw new Error(`Tema inválido para Barra ARCONTE: ${String(theme)}`);
    }
    const { path } = writeSystemBarThemeSync(options.dataRoot, theme, {
      dataDirOverride: process.env.ARCONTE_DATA_DIR,
      baseEnv: process.env,
      language: options.language,
    });
    connection?.session.syncTheme();
    center?.syncTheme(theme);
    return { synced: true, path, status: getStatus() };
  };

  const sanitizeSystemBarIpcError = (error: unknown): Error => {
    const raw = error instanceof Error ? error.message : String(error ?? '');
    const redacted = raw
      .replace(/(["'`])(?:[A-Za-z]:[\\/]|\\\\|\/)[^"'`\r\n]*\1/g, '[ruta oculta]')
      .replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\r\n,;"'`)]*/g, '[ruta oculta]')
      .replace(/(^|[\s('"=])\/(?!\/)[^\r\n,;"'`)]*/g, '$1[ruta oculta]');
    return new Error(redacted || 'No se pudo completar la operación de barra ARCONTE.');
  };

  handleDesktopIpc(ipcMain, desktopChannels.systemBar, options.assertSender, async (event, method: unknown, payload: unknown) => {
    if (typeof method !== 'string' || !SYSTEM_BAR_METHODS.has(method)) {
      throw new Error(`Operación de barra ARCONTE desconocida: ${String(method)}`);
    }
    try {
      switch (method) {
        case 'testNotification': return payload===undefined && pushes.test();
        case 'updateNotice': return {configured:UPDATE_NOTICE_KEYS.length>0,version:pushes.availableVersion};
        case 'getStatus':
          return getStatus();
        case 'launch':
          return await launch();
        case 'stop':
          return stop();
        case 'syncTheme': {
          const theme =
            typeof payload === 'string'
              ? payload
              : payload && typeof payload === 'object' && !Array.isArray(payload)
                ? (payload as { theme?: unknown }).theme
                : undefined;
          return await syncTheme(theme as SystemBarTheme);
        }
      }
    } catch (error) {
      throw sanitizeSystemBarIpcError(error);
    }
  });

  return {
    getStatus,
    startNotifications(){
      try { configure(options.preferences.get().notifications??notificationDefaults); }
      catch { configure(notificationDefaults); }
    },
    launch,
    review(agent, signal) {
      const owner = options.getWindow();
      const session = connection?.session;
      if (!session?.connected || !owner || owner.isDestroyed() || owner.isFocused()) return;
      return session.review(agent, signal, resume => {
        owner.once('focus', resume);
        return () => { owner.removeListener('focus', resume); };
      });
    },
    close() {
      stopObserving();
      pushes.dispose();
      unsubscribe();
      connection?.session.close();
      center.disconnect();
      connection = undefined;
    },
  };
}
