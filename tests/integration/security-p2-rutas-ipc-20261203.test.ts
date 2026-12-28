import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { test } from 'node:test';
import { ArconteHubError } from '../../packages/contracts/src/arconte-hub.ts';
import { ProfilesSecurityError } from '../../packages/contracts/src/profiles-and-security.ts';
import { DiagnosticsPortableService } from '../../packages/core/src/diagnostics-portable-service.ts';
import { assertSafeForgePath, forgeRequestPaths } from '../../packages/core/src/forge-paths.ts';
import { PickedPathRegistry } from '../../packages/core/src/picked-path-registry.ts';
import { ProfilesAndSecurityService } from '../../packages/core/src/profiles-and-security-service.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';

type Handler = (event: unknown, method: unknown, input?: unknown) => Promise<unknown>;
interface Fixture {
  handlers: Map<string, Handler>;
  nextOpen: string[] | null;
  nextSave: string | null;
  dialogOptions: Array<{ filters?: Array<{ extensions: string[] }> }>;
  serviceCalls: Array<{ method: string; input: Record<string, unknown> }>;
}

// Un único Electron simulado para FORJA e arconte-hub; el diálogo devuelve lo que la prueba fije.
const fixture: Fixture = { handlers: new Map(), nextOpen: null, nextSave: null, dialogOptions: [], serviceCalls: [] };
(globalThis as Record<string, unknown>).p2RutasFixture = {
  fixture,
  electron: {
    app: { isPackaged: true, getPath: () => tmpdir(), getVersion: () => '0.0.0-test' },
    BrowserWindow: class {
      static fromWebContents() { return null; }
      isDestroyed() { return false; }
      loadURL() { return Promise.resolve(); }
      destroy() {}
      webContents = { executeJavaScript: async () => '' };
    },
    dialog: {
      async showOpenDialog(options: { filters?: Array<{ extensions: string[] }> }) {
        fixture.dialogOptions.push(options);
        const picked = fixture.nextOpen;
        fixture.nextOpen = null;
        return picked ? { canceled: false, filePaths: picked } : { canceled: true, filePaths: [] };
      },
      async showSaveDialog() {
        const picked = fixture.nextSave;
        fixture.nextSave = null;
        return picked ? { canceled: false, filePath: picked } : { canceled: true, filePath: undefined };
      },
    },
    ipcMain: { handle: (channel: string, handler: Handler) => fixture.handlers.set(channel, handler) },
  },
};
const mock = (source: string) => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
const hooks = registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'electron') {
      return mock('export const { app, BrowserWindow, dialog, ipcMain } = globalThis.p2RutasFixture.electron;');
    }
    if (spec.endsWith('/forge-service.ts')) {
      return mock(`export class ForgeService {
        constructor() {}
        record(method, input) { globalThis.p2RutasFixture.fixture.serviceCalls.push({ method, input }); return { ok: true }; }
        getSnapshot() { return {}; }
        inspectPdf(i) { return this.record('inspectPdf', i); }
        composePdf(i) { return this.record('composePdf', i); }
        inspectImage(i) { return this.record('inspectImage', i); }
        previewImage(i) { return this.record('previewImage', i); }
        optimizeImage(i) { return this.record('optimizeImage', i); }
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
test.after(() => hooks.deregister());

function tempRoot(t: { after(fn: () => void): void }, prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('P2-4/6 · PickedPathRegistry solo reconoce rutas elegidas por el mismo emisor', () => {
  const registry = new PickedPathRegistry(3);
  const a = join(tmpdir(), 'elegido', 'a.pdf');
  const senderA = { id: 1 };
  const senderB = { id: 2 };
  registry.remember(senderA, [a]);
  assert.equal(registry.has(senderA, a), true);
  assert.equal(registry.has(senderA, `  ${a}  `), true, 'los espacios del renderer no cambian la ruta');
  if (process.platform === 'win32') assert.equal(registry.has(senderA, a.toUpperCase()), true);
  assert.equal(registry.has(senderB, a), false, 'otro emisor no hereda la elección');
  assert.equal(registry.has(senderA, join(tmpdir(), 'elegido', 'b.pdf')), false);
  assert.equal(registry.has(senderA, `${a}\n`), false);
  assert.equal(registry.has(senderA, 42), false);
  assert.throws(() => registry.assertPicked(senderA, [a, 'C:/otro.pdf'], 'no elegido'), /no elegido/);

  registry.consume(senderA, a);
  assert.equal(registry.has(senderA, a), false, 'consumir la quita');

  registry.remember(senderA, ['C:/1.pdf', 'C:/2.pdf', 'C:/3.pdf', 'C:/4.pdf']);
  assert.equal(registry.has(senderA, 'C:/1.pdf'), false, 'el tope descarta la elección más antigua');
  assert.equal(registry.has(senderA, 'C:/4.pdf'), true);
  registry.forget(senderA);
  assert.equal(registry.has(senderA, 'C:/4.pdf'), false);
});

test('P2-6 · forgeRequestPaths cubre entradas y salidas de cada operación de FORJA', () => {
  assert.deepEqual(forgeRequestPaths('inspectPdf', { path: 'a.pdf' }), ['a.pdf']);
  assert.deepEqual(forgeRequestPaths('inspectImage', { path: 'a.png' }), ['a.png']);
  assert.deepEqual(forgeRequestPaths('composePdf', { inputPaths: ['a.pdf', 'b.pdf'], outputPath: 'o.pdf' }), ['a.pdf', 'b.pdf', 'o.pdf']);
  assert.deepEqual(forgeRequestPaths('composePdf', { inputPaths: 'a.pdf' }), ['a.pdf', undefined]);
  assert.deepEqual(forgeRequestPaths('optimizeImage', { inputPath: 'a.png', outputPath: 'o.webp' }), ['a.png', 'o.webp']);
  assert.deepEqual(forgeRequestPaths('optimizeImage', { inputPath: 'a.png', outputPath: '  ' }), ['a.png']);
  assert.deepEqual(forgeRequestPaths('previewImage', { inputPath: 'a.png' }), ['a.png']);
  assert.deepEqual(forgeRequestPaths('snapshot', {}), []);
});

function shortPathOf(target: string): string | null {
  if (process.platform !== 'win32') return null;
  const out = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${target}") do @echo %~sI"`], {
    encoding: 'utf8',
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
  const short = out.stdout.trim();
  return short && short.toLowerCase() !== target.toLowerCase() ? short : null;
}

test('P2-6 · un nombre corto 8.3 no esquiva los directorios protegidos sin proyecto', t => {
  const root = tempRoot(t, 'arconte-p2-83-');
  const protectedDir = join(root, '.ssh');
  mkdirSync(protectedDir);
  writeFileSync(join(protectedDir, 'llave.pdf'), '%PDF-1.4');
  const shortDir = shortPathOf(protectedDir);
  if (!shortDir || shortDir.toLowerCase().includes('\\.ssh')) {
    t.skip('el volumen no genera nombres cortos 8.3');
    return;
  }
  const options = { allowedExtensions: ['.pdf'] };
  assert.throws(
    () => assertSafeForgePath(join(protectedDir, 'llave.pdf'), { ...options, mustExist: true }),
    /directorios protegidos/,
    'control: la forma larga ya se bloqueaba',
  );
  assert.throws(
    () => assertSafeForgePath(join(shortDir, 'llave.pdf'), { ...options, mustExist: true }),
    /directorios protegidos/,
  );
  assert.throws(
    () => assertSafeForgePath(join(shortDir, 'nueva', 'salida.pdf'), { ...options, mustExist: false }),
    /directorios protegidos/,
    'una salida que aún no existe bajo el nombre corto también se bloquea',
  );
  const allowed = join(root, 'libre.pdf');
  writeFileSync(allowed, '%PDF-1.4');
  assert.equal(assertSafeForgePath(allowed, { ...options, mustExist: true }), allowed);
});

test('P2-6 · FORJA sin proyecto solo acepta rutas elegidas en el diálogo de la misma ventana', async t => {
  const root = tempRoot(t, 'arconte-p2-forja-');
  const projectRoot = join(root, 'proyecto');
  mkdirSync(projectRoot);
  const store = new AcpWorkspaceStore(root);
  store.state.projects.push({
    id: 'p1', name: 'Demo', root: projectRoot, createdAt: new Date().toISOString(),
    requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null,
  });
  store.save();

  const { registerForge } = await import('../../apps/desktop/src/main/forge.ts');
  const forge = registerForge(root, () => {});
  t.after(() => forge.close());
  const handler = fixture.handlers.get('arconte:forge')!;
  const senderA = { id: 'ventana-a' };
  const senderB = { id: 'ventana-b' };
  const invoke = (sender: object, method: string, input: unknown) => handler({ sender }, method, input);
  const pdfA = join(root, 'a.pdf');
  const pdfB = join(root, 'b.pdf');
  const out = join(root, 'salida.pdf');
  const png = join(root, 'foto.png');

  fixture.serviceCalls.length = 0;
  await assert.rejects(invoke(senderA, 'inspectPdf', { path: pdfA }), /solo usa archivos elegidos/);
  await assert.rejects(invoke(senderA, 'inspectImage', { path: png }), /solo usa archivos elegidos/);
  assert.equal(fixture.serviceCalls.length, 0, 'una ruta escrita a mano no llega al servicio');

  fixture.nextOpen = [pdfA, pdfB];
  assert.deepEqual(await invoke(senderA, 'pickPaths', { kind: 'pdf' }), [pdfA, pdfB]);
  await invoke(senderA, 'inspectPdf', { path: pdfA });
  assert.equal(fixture.serviceCalls.at(-1)?.method, 'inspectPdf');
  await assert.rejects(invoke(senderB, 'inspectPdf', { path: pdfA }), /solo usa archivos elegidos/, 'otra ventana no hereda la elección');

  await assert.rejects(
    invoke(senderA, 'composePdf', { operation: 'merge', inputPaths: [pdfA, pdfB], outputPath: out }),
    /solo usa archivos elegidos/,
    'la salida también debe salir del diálogo de guardar',
  );
  fixture.nextSave = out;
  assert.deepEqual(await invoke(senderA, 'pickPaths', { kind: 'save-pdf', defaultName: 'salida.pdf' }), [out]);
  await invoke(senderA, 'composePdf', { operation: 'merge', inputPaths: [pdfA, pdfB], outputPath: out });
  assert.equal(fixture.serviceCalls.at(-1)?.method, 'composePdf');
  await invoke(senderA, 'inspectPdf', { path: pdfA });
  assert.equal(fixture.serviceCalls.at(-1)?.method, 'inspectPdf', 'en FORJA la elección sirve para toda la sesión');

  fixture.nextOpen = [png];
  await invoke(senderA, 'pickPaths', { kind: 'image' });
  await invoke(senderA, 'optimizeImage', { inputPath: png, targetFormat: 'webp' });
  assert.equal(fixture.serviceCalls.at(-1)?.method, 'optimizeImage', 'sin salida explícita basta la entrada elegida');
  await assert.rejects(
    invoke(senderA, 'previewImage', { inputPath: png, outputPath: join(root, 'otra.webp') }),
    /solo usa archivos elegidos/,
  );

  const before = fixture.serviceCalls.length;
  await invoke(senderB, 'inspectPdf', { projectId: 'p1', path: 'dentro.pdf' });
  assert.equal(fixture.serviceCalls.length, before + 1, 'con proyecto registrado manda la raíz del proyecto');
  assert.equal(fixture.serviceCalls.at(-1)?.input.projectRoot, projectRoot);

  fixture.nextOpen = null;
  assert.deepEqual(await invoke(senderB, 'pickPaths', { kind: 'pdf' }), [], 'un diálogo cancelado no autoriza nada');
});

test('P2-4 · arconte-hub solo recibe un archivo elegido en el diálogo, y una sola vez', async t => {
  const { registerArconteHub } = await import('../../apps/desktop/src/main/governance/arconte-hub.ts');
  const calls: Array<Record<string, unknown>> = [];
  const fakeHub = {
    receiveFileTransfer: async (input: Record<string, unknown>) => {
      calls.push(input);
      return { deduplicated: false };
    },
  };
  registerArconteHub(() => {}, fakeHub as never);
  const handler = [...fixture.handlers.entries()].find(([channel]) => channel.toLowerCase().includes('hub'))?.[1];
  assert.ok(handler, 'arconte-hub registra su canal IPC');
  const senderA = { id: 'hub-a' };
  const senderB = { id: 'hub-b' };
  const root = tempRoot(t, 'arconte-p2-hub-');
  const picked = join(root, 'foto.png');
  const credential = join(homedir(), '.ssh', 'id_ed25519.json');
  const receive = (sender: object, sourcePath: unknown) =>
    handler({ sender }, 'receiveFileTransfer', { requestId: 'r-1', projectId: 'p1', mode: 'reference', sourcePath });

  const unsafe = (error: unknown) => error instanceof ArconteHubError && error.code === 'unsafe-source' && /Elegir archivo/.test(error.message);
  await assert.rejects(receive(senderA, credential), unsafe);
  await assert.rejects(receive(senderA, undefined), unsafe);
  assert.equal(calls.length, 0, 'una ruta libre no llega al servicio');

  fixture.dialogOptions.length = 0;
  fixture.nextOpen = [picked];
  assert.equal(await handler({ sender: senderA }, 'pickSourceFile'), picked);
  const extensions = fixture.dialogOptions[0]?.filters?.[0]?.extensions ?? [];
  assert.ok(extensions.includes('png') && extensions.includes('pdf') && !extensions.some(ext => ext.startsWith('.')));

  await assert.rejects(receive(senderB, picked), unsafe, 'otra ventana no hereda la elección');
  await receive(senderA, picked);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.sourcePath, picked);
  await assert.rejects(receive(senderA, picked), unsafe, 'la elección se consume al recibir');

  fixture.nextOpen = null;
  assert.equal(await handler({ sender: senderA }, 'pickSourceFile'), null);
});

test('P2-5 · runSupplyChainAudit rechaza la raíz del disco y el perfil, y no recorre sin tope', async t => {
  const root = tempRoot(t, 'arconte-p2-audit-');
  const dataRoot = join(root, 'data');
  mkdirSync(dataRoot);
  const service = new ProfilesAndSecurityService(dataRoot);
  const invalid = (error: unknown) => error instanceof ProfilesSecurityError && error.code === 'invalid-input';

  const started = Date.now();
  await assert.rejects(service.runSupplyChainAudit({ repoRoot: parse(process.cwd()).root }), invalid);
  assert.ok(Date.now() - started < 5000, 'la raíz del disco se rechaza sin recorrerla');
  await assert.rejects(service.runSupplyChainAudit({ repoRoot: homedir() }), invalid);
  const noManifest = join(root, 'sin-manifiesto');
  mkdirSync(noManifest);
  await assert.rejects(service.runSupplyChainAudit({ repoRoot: noManifest }), (error: unknown) => invalid(error) && /package\.json/.test(String(error)));

  const repo = join(root, 'repo');
  mkdirSync(repo);
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }));
  let deep = repo;
  for (let i = 0; i < 4; i++) deep = join(deep, `n${i}`);
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, 'nota.txt'), 'sin secretos');

  const shallow = await new ProfilesAndSecurityService(dataRoot, { secretScanLimits: { maxDepth: 2 } }).runSupplyChainAudit({ repoRoot: repo });
  assert.equal(shallow.secrets.truncated, true);
  assert.equal(shallow.secrets.clean, false, 'un recorrido incompleto no se declara limpio');
  assert.equal(shallow.passed, false);
  assert.ok(shallow.nsisReadiness.blockers.some(b => /tope/.test(b)));
  assert.ok(!shallow.nsisReadiness.blockers.some(b => /detectó posibles secretos/.test(b)));

  for (let i = 0; i < 6; i++) writeFileSync(join(repo, `f${i}.txt`), 'texto');
  const few = await new ProfilesAndSecurityService(dataRoot, { secretScanLimits: { maxEntries: 5 } }).runSupplyChainAudit({ repoRoot: repo });
  assert.equal(few.secrets.truncated, true);
  assert.ok(few.secrets.filesScanned <= 5);

  const full = await service.runSupplyChainAudit({ repoRoot: repo });
  assert.equal(full.secrets.truncated, undefined);
  assert.equal(full.secrets.clean, true, 'con los topes por omisión el repositorio pequeño se recorre entero');
});

test('P2-7 · verifyPortableBundle no devuelve el contenido de un archivo que no es JSON', async t => {
  const root = tempRoot(t, 'arconte-p2-portable-');
  const dataRoot = join(root, 'data');
  mkdirSync(dataRoot);
  const canary = ['CANARIO', 'PRIVADO', String(Date.now())].join('-');
  const notJson = join(root, 'secreto.json');
  writeFileSync(notJson, `${canary} esto no es JSON`);
  const result = await new DiagnosticsPortableService(dataRoot).verifyPortableBundle(notJson);
  assert.equal(result.valid, false);
  assert.ok(result.errors.length > 0);
  assert.equal(JSON.stringify(result).includes(canary), false);
  assert.equal(JSON.stringify(result).includes('CANARIO'), false);
  assert.match(result.detail, /no es un paquete portable válido/);
});

test('P2 auditoría: TTL en PickedPathRegistry, consumo atómico en arconte-hub y forge, alias 8.3 de perfil, .git en FORJA y JSON ajeno sin secretHits', async t => {
  // 1) PickedPathRegistry expira entradas por TTL y consume atómicamente.
  let nowMs = 1_000;
  const ttlReg = new PickedPathRegistry(16, 5_000, () => nowMs);
  const owner = { id: 'w1' };
  ttlReg.remember(owner, ['C:/tmp/a.pdf', 'C:/tmp/b.pdf']);
  assert.equal(ttlReg.consumeIfPresent(owner, 'C:/tmp/a.pdf'), true);
  assert.equal(ttlReg.consumeIfPresent(owner, 'C:/tmp/a.pdf'), false, 'segundo consumo inmediato falla');
  nowMs += 5_001;
  assert.equal(ttlReg.has(owner, 'C:/tmp/b.pdf'), false, 'expira pasado el TTL');
  assert.equal(ttlReg.consumeIfPresent(owner, 'C:/tmp/b.pdf'), false);

  // 2) Carrera concurrente en arconte-hub: solo una llamada concurrente consume sourcePath.
  const { registerArconteHub } = await import('../../apps/desktop/src/main/governance/arconte-hub.ts');
  let hubCalls = 0;
  registerArconteHub(() => {}, {
    receiveFileTransfer: async () => {
      hubCalls++;
      await new Promise(r => setTimeout(r, 30));
      return { deduplicated: false };
    },
  } as never);
  const hubHandler = [...fixture.handlers.entries()].find(([channel]) => channel.toLowerCase().includes('hub'))?.[1]!;
  const root = tempRoot(t, 'arconte-p2-cierre-');
  const hubFile = join(root, 'concurrente.png');
  fixture.nextOpen = [hubFile];
  const senderHub = { id: 'hub-race' };
  await hubHandler({ sender: senderHub }, 'pickSourceFile');
  const [r1, r2] = await Promise.allSettled([
    hubHandler({ sender: senderHub }, 'receiveFileTransfer', { requestId: 'c1', projectId: 'p1', mode: 'reference', sourcePath: hubFile }),
    hubHandler({ sender: senderHub }, 'receiveFileTransfer', { requestId: 'c2', projectId: 'p1', mode: 'reference', sourcePath: hubFile }),
  ]);
  assert.equal([r1, r2].filter(r => r.status === 'fulfilled').length, 1, 'solo una invocación concurrente debe consumir');
  assert.equal([r1, r2].filter(r => r.status === 'rejected').length, 1);
  assert.equal(hubCalls, 1);

  // 3) FORJA sin proyecto consume outputPath explícito tras un solo uso (entradas reutilizables dentro del TTL).
  const { registerForge } = await import('../../apps/desktop/src/main/forge.ts');
  const dataForge = join(root, 'data-forge');
  mkdirSync(dataForge);
  const forge = registerForge(dataForge, () => {});
  t.after(() => forge.close());
  const forgeHandler = fixture.handlers.get('arconte:forge')!;
  const senderF = { id: 'forja-out-once' };
  const inPdf = join(root, 'in.pdf');
  const outPdf = join(root, 'out-once.pdf');
  fixture.nextOpen = [inPdf];
  await forgeHandler({ sender: senderF }, 'pickPaths', { kind: 'pdf' });
  fixture.nextSave = outPdf;
  await forgeHandler({ sender: senderF }, 'pickPaths', { kind: 'save-pdf', defaultName: 'out-once.pdf' });
  await forgeHandler({ sender: senderF }, 'composePdf', { operation: 'merge', inputPaths: [inPdf], outputPath: outPdf });
  await assert.rejects(
    forgeHandler({ sender: senderF }, 'composePdf', { operation: 'merge', inputPaths: [inPdf], outputPath: outPdf }),
    /solo usa archivos elegidos/,
    'outputPath explícito sin proyecto no se reutiliza sin nueva selección',
  );

  // 4) assertSafeForgePath bloquea archivos sensibles dentro de proyecto (.git/config).
  const projRoot = join(root, 'proj-git');
  mkdirSync(join(projRoot, '.git'), { recursive: true });
  writeFileSync(join(projRoot, '.git', 'config.png'), 'x');
  assert.throws(
    () => assertSafeForgePath(join(projRoot, '.git', 'config.png'), {
      mustExist: true,
      projectRoot: projRoot,
      allowedExtensions: ['.png'],
    }),
    /carpetas reservadas/,
  );

  // 5) runSupplyChainAudit rechaza rutas UNC y alias 8.3 de homedir().
  const svcData = join(root, 'svc-data');
  mkdirSync(svcData);
  const secSvc = new ProfilesAndSecurityService(svcData);
  await assert.rejects(secSvc.runSupplyChainAudit({ repoRoot: '\\\\servidor\\compartido' }), ProfilesSecurityError);
  const homeShort = shortPathOf(homedir());
  if (homeShort) {
    await assert.rejects(
      secSvc.runSupplyChainAudit({ repoRoot: homeShort }),
      (e: unknown) => e instanceof ProfilesSecurityError && e.code === 'invalid-input',
    );
  }

  // 6) verifyPortableBundle con JSON ajeno al esquema devuelve secretHits vacío (no filtra claves).
  const alienJson = join(root, 'ajeno.json');
  writeFileSync(alienJson, JSON.stringify({ campoInternoPrivado: 'algo', [['api', 'Key'].join('')]: ['canario', 'prueba', '123456'].join('-') }));
  const alienRes = await new DiagnosticsPortableService(svcData).verifyPortableBundle(alienJson);
  assert.equal(alienRes.schemaValid, false);
  assert.deepEqual(alienRes.secretHits, []);
});
