import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { transformSync } from 'esbuild';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { reconcileSubmittedDraft, workspaceError } from '../../apps/desktop/src/renderer/acp-feedback.ts';
import { describeDelegation } from '../../packages/contracts/src/delegation-view.ts';

test('reconcileSubmittedDraft conserva el borrador al denegar o cancelar y solo limpia al completar sin cambios', () => {
  const draft = { prompt: 'Analiza este archivo', file: 'README.md' };
  const tracked = { draft, previousRunId: 'run-prev' };

  assert.deepEqual(
    reconcileSubmittedDraft([{ id: 'run-prev', status: 'completed', prompt: 'Anterior' }], tracked, draft),
    { status: 'pending', clearDraft: false },
  );

  assert.deepEqual(
    reconcileSubmittedDraft(
      [{ id: 'run-new', status: 'running', prompt: 'Analiza este archivo' }],
      tracked,
      draft,
    ),
    { status: 'pending', runId: 'run-new', clearDraft: false },
  );

  const denied = reconcileSubmittedDraft(
    [{ id: 'run-new', status: 'cancelled', prompt: 'Analiza este archivo' }],
    { ...tracked, runId: 'run-new' },
    draft,
  );
  assert.equal(denied.status, 'cancelled');
  assert.equal(denied.clearDraft, false);
  assert.match(denied.notice ?? '', /borrador se conservó/);

  const failed = reconcileSubmittedDraft(
    [{ id: 'run-new', status: 'failed', prompt: 'Analiza este archivo' }],
    { ...tracked, runId: 'run-new' },
    draft,
  );
  assert.equal(failed.status, 'failed');
  assert.equal(failed.clearDraft, false);
  assert.match(failed.notice ?? '', /borrador se conservó/);

  assert.deepEqual(
    reconcileSubmittedDraft(
      [{ id: 'run-new', status: 'completed', prompt: 'Analiza este archivo' }],
      { ...tracked, runId: 'run-new' },
      draft,
    ),
    { status: 'completed', runId: 'run-new', clearDraft: true },
  );

  assert.deepEqual(
    reconcileSubmittedDraft(
      [{ id: 'run-new', status: 'completed', prompt: 'Analiza este archivo' }],
      { ...tracked, runId: 'run-new' },
      { ...draft, prompt: 'Borrador nuevo del usuario' },
    ),
    { status: 'completed', runId: 'run-new', clearDraft: false },
  );
});

test('workspaceError conserva avisos accionables en español y mantiene ocultos fallos opacos de transporte', () => {
  assert.equal(
    workspaceError(new Error('Se denegó el permiso de delegación para Antigravity.')).message,
    'Se denegó el permiso de delegación para Antigravity.',
  );
  assert.equal(
    workspaceError(new Error("Error invoking remote method 'arconte:acp': Error: No encontramos esa conversación en el proyecto. Actualiza la vista e inténtalo de nuevo.")).message,
    'No encontramos esa conversación en el proyecto. Actualiza la vista e inténtalo de nuevo.',
  );
  assert.equal(
    workspaceError(new Error('No se reconoce esa operación en Encuadre.')).message,
    'No se reconoce esa operación en Encuadre.',
  );
  assert.equal(
    workspaceError(new Error('Transport closed unexpectedly')).message,
    'No se pudo completar la operación. Vuelve a intentarlo.',
  );
});

test('describeDelegation evita acrónimos internos en etapas de revisión y conserva el alcance', () => {
  const view = describeDelegation(
    {
      agentId: 'codex',
      projectId: 'p1',
      projectRoot: 'C:/proyectos/demo',
      targetPath: '',
      accountKey: 'a'.repeat(64),
      operation: 'egm-stage',
      model: 'gpt-6.2-astra',
      bundle: { label: 'Borrador', sha256: 'a'.repeat(64), bytes: 512 },
    },
    'usuario@arconte.invalid',
  );
  assert.doesNotMatch(view.detail, /\bEGM\b/);
  assert.match(view.detail, /etapa de revisión/);
  assert.match(view.detail, /Archivo de contexto: Borrador/);
});

test('registerForge solo acepta actor=agent en modo laboratorio y vincula ventana propietaria en pickPaths', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-forge-d3-'));
  const projectRoot = join(root, 'proyecto');
  mkdirSync(projectRoot);
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const serviceCalls: Array<{ method: string; actor: string }> = [];
  const dialogOwners: unknown[] = [];
  const dialogOptions: Array<{ title?: string; filters?: Array<{ name: string }> }> = [];
  const mainWin = { id: 1, isDestroyed: () => false };

  const electronMock = {
    app: { isPackaged: true, getPath: () => root, getVersion: () => '0.1.17' },
    BrowserWindow: class {
      static fromWebContents(sender: unknown) {
        return sender === 'renderer-sender' ? mainWin : null;
      }
      isDestroyed() { return false; }
      loadURL() { return Promise.resolve(); }
      destroy() {}
      webContents = { executeJavaScript: async () => '' };
    },
    dialog: {
      async showOpenDialog(parentOrOpts: unknown, maybeOpts?: unknown) {
        dialogOwners.push(maybeOpts ? parentOrOpts : null);
        dialogOptions.push((maybeOpts ?? parentOrOpts) as { title?: string; filters?: Array<{ name: string }> });
        return { canceled: true, filePaths: [] };
      },
      async showSaveDialog(parentOrOpts: unknown, maybeOpts?: unknown) {
        dialogOwners.push(maybeOpts ? parentOrOpts : null);
        dialogOptions.push((maybeOpts ?? parentOrOpts) as { title?: string; filters?: Array<{ name: string }> });
        return { canceled: true, filePath: undefined };
      },
    },
    ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler) },
  };
  (globalThis as Record<string, unknown>).forgeD3Fixture = { electron: electronMock, serviceCalls };

  const mock = (source: string) => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      if (spec === 'electron') {
        return mock('export const { app, BrowserWindow, dialog, ipcMain } = globalThis.forgeD3Fixture.electron;');
      }
      if (spec.endsWith('/forge-service.ts')) {
        return mock(`export class ForgeService {
          constructor() {}
          getSnapshot() { return {}; }
          inspectPdf(i) { globalThis.forgeD3Fixture.serviceCalls.push({ method: 'inspectPdf', actor: i.actor }); return i; }
          composePdf(i) { globalThis.forgeD3Fixture.serviceCalls.push({ method: 'composePdf', actor: i.actor }); return i; }
          inspectImage(i) { globalThis.forgeD3Fixture.serviceCalls.push({ method: 'inspectImage', actor: i.actor }); return i; }
          previewImage(i) { globalThis.forgeD3Fixture.serviceCalls.push({ method: 'previewImage', actor: i.actor }); return i; }
          optimizeImage(i) { globalThis.forgeD3Fixture.serviceCalls.push({ method: 'optimizeImage', actor: i.actor }); return i; }
        }`);
      }
      if (spec.endsWith('/forge-isolation.ts')) {
        return mock('export const createForgeIsolation = () => ({ hasActiveWork: false, run: async () => null, cancel: () => false, close: async () => {} });');
      }
      if (spec.endsWith('/forge-external.ts')) {
        return mock('export const externalMethods = new Set(); export const createForgeExternal = () => ({ handle: async () => null, close: async () => {} });');
      }
      return next(spec, ctx);
    },
  });
  t.after(() => {
    hooks.deregister();
    delete (globalThis as Record<string, unknown>).forgeD3Fixture;
    rmSync(root, { recursive: true, force: true });
  });

  const store = new AcpWorkspaceStore(root);
  store.state.projects.push({
    id: 'p1', name: 'Demo', root: projectRoot, createdAt: new Date().toISOString(),
    requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null,
  });
  store.save();

  const { registerForge } = await import('../../apps/desktop/src/main/forge.ts');
  const forge = registerForge(root, () => {});
  const invoke = (method: string, input: unknown) => handlers.get('arconte:forge')!({ sender: 'renderer-sender' }, method, input);

  for (const method of ['inspectPdf', 'composePdf', 'inspectImage', 'previewImage', 'optimizeImage']) {
    await invoke(method, { projectId: 'p1', actor: 'agent', path: 'a.pdf' });
  }
  assert.deepEqual(
    serviceCalls.map(c => c.actor),
    ['user', 'user', 'user', 'user', 'user'],
  );

  electronMock.app.isPackaged = false;
  const previousLab = process.env.ARCONTE_FORGE_AGENT_LAB;
  try {
    delete process.env.ARCONTE_FORGE_AGENT_LAB;
    await invoke('inspectPdf', { projectId: 'p1', actor: 'agent', path: 'a.pdf' });
    assert.equal(serviceCalls.at(-1)?.actor, 'user', 'sin laboratorio, desarrollo tampoco acepta actor=agent');

    process.env.ARCONTE_FORGE_AGENT_LAB = '1';
    await invoke('inspectPdf', { projectId: 'p1', actor: 'agent', path: 'a.pdf' });
    assert.equal(serviceCalls.at(-1)?.actor, 'agent');

    electronMock.app.isPackaged = true;
    await invoke('inspectPdf', { projectId: 'p1', actor: 'agent', path: 'a.pdf' });
    assert.equal(serviceCalls.at(-1)?.actor, 'user', 'empaquetado ignora el laboratorio');
  } finally {
    electronMock.app.isPackaged = false;
    if (previousLab === undefined) delete process.env.ARCONTE_FORGE_AGENT_LAB;
    else process.env.ARCONTE_FORGE_AGENT_LAB = previousLab;
  }

  await invoke('pickPaths', { kind: 'image' });
  await invoke('pickPaths', { kind: 'save-image', defaultName: 'out.webp' });
  assert.deepEqual(dialogOwners, [mainWin, mainWin]);
  assert.equal(dialogOptions[0]?.filters?.[0]?.name, 'Imágenes soportadas');
  assert.equal(dialogOptions[1]?.filters?.[0]?.name, 'Imágenes');
  await assert.rejects(invoke('unknownOp', {}), /No se reconoce esa operación en FORJA/);
  await forge.close();
});

test('registerScreenControl permite Escape para tomar control y emite errores claros', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-screen-esc-'));
  const projectRoot = join(root, 'proyecto');
  mkdirSync(projectRoot);
  writeFileSync(join(projectRoot, 'reporte.md'), '# Reporte');
  const now = new Date().toISOString();
  const store = new AcpWorkspaceStore(root);
  store.state.projects.push({
    id: 'p1', name: 'Demo', root: projectRoot, createdAt: now,
    requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null,
  });
  store.state.tasks.push({
    id: 't1', projectId: 'p1', title: 'Tarea', createdAt: now, sessionId: null, state: 'completed',
    stopReason: 'end_turn', requestedModel: null, confirmedModel: null,
    history: [{ id: 'h1', kind: 'tool', at: now, turnId: 'turn1', text: 'edit', data: { kind: 'edit', status: 'completed', rawInput: { Path: join(projectRoot, 'reporte.md') } } }],
  });
  store.save();

  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const createdWindows: Array<{ listeners: Map<string, (...args: unknown[]) => void>; webListeners: Map<string, (...args: unknown[]) => void>; focused: boolean }> = [];
  const electronMock = {
    BrowserWindow: class {
      listeners = new Map<string, (...args: unknown[]) => void>();
      webListeners = new Map<string, (...args: unknown[]) => void>();
      focused = true;
      webContents = {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        on: (ev: string, fn: (...args: unknown[]) => void) => this.webListeners.set(ev, fn),
        executeJavaScript: async () => ({ before: 0, after: 100, maximum: 200 }),
      };
      constructor() { createdWindows.push(this); }
      on(ev: string, fn: (...args: unknown[]) => void) { this.listeners.set(ev, fn); }
      loadURL(url: string) { this.webContents.mainFrame.url = url; return Promise.resolve(); }
      getContentBounds() { return { x: 0, y: 0, width: 800, height: 600 }; }
      getBounds() { return { x: 0, y: 0, width: 800, height: 600 }; }
      setBounds() {}
      setMinimumSize() {}
      setPosition() {}
      setIgnoreMouseEvents() {}
      isDestroyed() { return false; }
      isMinimized() { return false; }
      isFocused() { return this.focused; }
      show() {}
      showInactive() {}
      hide() {}
      focus() {}
      destroy() {}
    },
    ipcMain: {
      handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    },
    nativeTheme: { shouldUseDarkColors: true },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }),
      on() {},
      removeListener() {},
    },
  };
  (globalThis as Record<string, unknown>).screenEscFixture = electronMock;
  const mock = (source: string) => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      if (spec === 'electron') {
        return mock('export const { BrowserWindow, ipcMain, nativeTheme, screen } = globalThis.screenEscFixture;');
      }
      return next(spec, ctx);
    },
  });
  t.after(() => {
    hooks.deregister();
    delete (globalThis as Record<string, unknown>).screenEscFixture;
    rmSync(root, { recursive: true, force: true });
  });

  const scPath = join(process.cwd(), 'apps', 'desktop', 'src', 'main', 'screen-control.ts');
  const req = createRequire(scPath);
  const { code } = transformSync(readFileSync(scPath, 'utf8'), { loader: 'ts', format: 'cjs' });
  const mod = { exports: {} as { registerScreenControl?: typeof import('../../apps/desktop/src/main/screen-control.ts').registerScreenControl } };
  const fakeDir = join(root, 'app-out');
  mkdirSync(join(fakeDir, 'renderer'), { recursive: true });
  writeFileSync(join(fakeDir, 'renderer', 'arconte.svg'), '<svg/>');
  new Function('module', 'exports', 'require', '__dirname', code)(
    mod,
    mod.exports,
    (id: string) => (id === 'electron' ? electronMock : req(id)),
    fakeDir,
  );
  const { desktopChannels } = await import('../../apps/desktop/src/desktop-api.ts');
  const sc = mod.exports.registerScreenControl!(root, () => {}, () => null);
  const invoke = (method: string, ...args: unknown[]) => handlers.get(desktopChannels.screenControl)!({ sender: {} }, method, ...args);

  await assert.rejects(invoke('open', '', '', 'dark'), /Elige primero un resultado/);
  await assert.rejects(invoke('unknown'), /No se reconoce esa operación en Encuadre/);

  await invoke('open', 't1', 'reporte.md', 'dark');
  await invoke('act', 'start');
  assert.equal((await invoke('snapshot') as { state: { phase: string } }).state.phase, 'acting');

  const docWin = createdWindows[0]!;
  const beforeInput = docWin.webListeners.get('before-input-event');
  assert.ok(beforeInput);
  let prevented = false;
  beforeInput({ preventDefault() { prevented = true; } }, { type: 'keyDown', key: 'Escape', control: false, alt: false, meta: false });
  assert.equal(prevented, true);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await invoke('snapshot') as { state: { phase: string } }).state.phase, 'human');
  sc.close();
});
