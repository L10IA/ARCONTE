import assert from 'node:assert/strict';
import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, win32 } from 'node:path';
import { performance } from 'node:perf_hooks';
import { PassThrough, Writable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import {
  rejectUnsafeVisualStudioIpcInput,
  sanitizeVisualStudioIpcError,
} from '../../apps/desktop/src/main/governance/visual-studio-validation.ts';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';
import { generateImageWithCodexSubscription, runCodexAppServer } from '../../packages/agents/src/codex-app-server.ts';
import { VisualStudioError } from '../../packages/contracts/src/visual-studio.ts';
import { ApiConnectionService, type SecretCipher } from '../../packages/core/src/api-connection-service.ts';
import { CodexProjectService, readCodexProjectHistory } from '../../packages/core/src/codex-project-service.ts';
import { VisualStudioService } from '../../packages/core/src/visual-studio-service.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { createSolidPngBuffer } from '../fixtures/solid-png.ts';

type IpcHandler = (event: unknown, method: unknown, input?: unknown) => Promise<unknown>;

const ipcHandlers = new Map<string, IpcHandler>();
(globalThis as Record<string, unknown>).ola1VisualElectronMock = {
  ipcMain: {
    handle(channel: string, handler: IpcHandler) {
      ipcHandlers.set(channel, handler);
    },
  },
  nativeImage: {
    createFromBuffer() {
      return { isEmpty: () => true };
    },
  },
};

const electronHook = registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'electron') {
      return {
        url:
          'data:text/javascript,' +
          encodeURIComponent('export const { ipcMain, nativeImage } = globalThis.ola1VisualElectronMock;'),
        shortCircuit: true,
      };
    }
    return next(spec, ctx);
  },
});
test.after(() => electronHook.deregister());

const TEST_API_KEY = ['test', 'ola1-', 'visual-', 'centinela-', '9876543210'].join('');
const sha256 = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

function fakeCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: plain => Buffer.from('enc:' + Buffer.from(plain, 'utf8').toString('base64')),
    decrypt: blob => Buffer.from(blob.toString('utf8').slice('enc:'.length), 'base64').toString('utf8'),
  };
}

function setupEnv(t: TestContext) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-ola1-vis-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'project');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  return { base, dataRoot, projectRoot };
}

const sensitiveDirectories = ['git', 'claude', 'codex', 'ssh', 'aws', 'gnupg', 'vscode', 'arconte']
  .map(name => ['.', name].join(''));
const sensitiveImagePaths = [
  ...sensitiveDirectories.flatMap(name => [`${name}/leak.png`, `nested/${name}/leak.png`]),
  ['.', 'env', '.png'].join(''),
  ['nested/', '.', 'env', '.local.png'].join(''),
  `${sensitiveDirectories[0]!.toUpperCase()}/leak.png`,
];
const reservedWindowsNames = ['CON', 'NUL', 'COM1', 'LPT9', 'CONIN$', 'CONOUT$', 'COM¹', 'COM²', 'COM³', 'LPT¹', 'LPT²', 'LPT³'];
const readOperations = ['registerImageVersion', 'getAssetThumbnail', 'addAnnotation', 'runVisualA11yAudit', 'refreshAllStaleFlags'] as const;
const isUnsafeSource = (error: unknown) => error instanceof VisualStudioError && error.code === 'unsafe-source';
const pagePathFor = (imagePath: string) => imagePath.replace(/\.png$/, '.html');
const annotationInput = (targetKind: 'image' | 'page', targetRef: string) => ({
  projectId: 'proj-reads', targetKind, targetRef, xPct: 20, yPct: 30,
  author: 'Revisor', comment: 'Prueba de frontera de lectura', severity: 'info' as const,
});

async function createReadFixture(t: TestContext) {
  const env = setupEnv(t);
  const png = createSolidPngBuffer(8, 8, [10, 50, 90, 255]);
  const html = '<html lang="es"><body><h1>Prueba</h1></body></html>';
  const vs = new VisualStudioService(env.dataRoot, {
    getProjects: () => [{ id: 'proj-reads', name: 'Lecturas', root: env.projectRoot }],
  });
  for (const imagePath of ['assets/safe.png', ...sensitiveImagePaths]) {
    const abs = join(env.projectRoot, imagePath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, png);
    writeFileSync(join(env.projectRoot, pagePathFor(imagePath)), html);
  }
  const registered = await vs.registerImageVersion({
    projectId: 'proj-reads', relativePath: 'assets/safe.png', provenance: 'test:fixture',
  });
  await vs.addAnnotation(annotationInput('image', 'assets/safe.png'));
  await vs.addAnnotation(annotationInput('page', 'assets/safe.html'));
  assert.ok((await vs.getSnapshot('proj-reads')).annotations.every(ann => !ann.stale));
  const baseline = readFileSync(vs.statePath, 'utf8');

  // Simula metadatos persistidos por una versión anterior, sin pasar por las guardas nuevas.
  const useLegacyPaths = (imagePath: string) => {
    const state = JSON.parse(baseline) as {
      assets: Array<{ relativePath: string }>;
      annotations: Array<{ targetKind: string; targetRef: string }>;
    };
    state.assets[0]!.relativePath = imagePath;
    for (const ann of state.annotations) {
      ann.targetRef = ann.targetKind === 'image' ? imagePath : pagePathFor(imagePath);
    }
    writeFileSync(vs.statePath, JSON.stringify(state));
  };
  return { ...env, vs, assetId: registered.asset.id, useLegacyPaths };
}

async function assertReadBlocked(
  operation: typeof readOperations[number],
  fixture: Awaited<ReturnType<typeof createReadFixture>>,
  imagePath: string,
) {
  const { vs } = fixture;
  switch (operation) {
    case 'registerImageVersion':
      await assert.rejects(() => vs.registerImageVersion({
        projectId: 'proj-reads', relativePath: imagePath, provenance: 'test:unsafe-read',
      }), isUnsafeSource);
      break;
    case 'getAssetThumbnail':
      fixture.useLegacyPaths(imagePath);
      await assert.rejects(() => vs.getAssetThumbnail({ projectId: 'proj-reads', assetId: fixture.assetId }), isUnsafeSource);
      break;
    case 'addAnnotation':
      for (const kind of ['image', 'page'] as const) {
        await assert.rejects(() => vs.addAnnotation(annotationInput(kind, kind === 'image' ? imagePath : pagePathFor(imagePath))), isUnsafeSource);
      }
      break;
    case 'runVisualA11yAudit':
      await assert.rejects(() => vs.runVisualA11yAudit({
        projectId: 'proj-reads', relativePaths: [pagePathFor(imagePath)],
      }), isUnsafeSource);
      break;
    case 'refreshAllStaleFlags': {
      fixture.useLegacyPaths(imagePath);
      const snapshot = await vs.getSnapshot('proj-reads');
      assert.equal(snapshot.annotations.length, 2);
      assert.ok(snapshot.annotations.every(ann => ann.stale), 'Un objetivo sensible persistido debe quedar stale aunque conserve el SHA-256');
      break;
    }
  }
}

function createFakeCodexSpawn(opts: {
  cwd: string;
  onThreadStart?: (params: Record<string, unknown>) => void;
  onTurnStart: (ctx: { event: (method: string, params: Record<string, unknown>) => void }) => void;
}) {
  const start = (args: string[]) => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    child.stdout = stdout;
    child.stderr = stderr;
    child.kill = () => {
      child.emit('exit', 0);
      return true;
    };
    const send = (message: Record<string, unknown>) => {
      stdout.write(JSON.stringify(message) + '\n');
    };
    const event = (method: string, params: Record<string, unknown>) => {
      send({ method, params: { threadId: 'thr_ola1_1', turnId: 'turn_ola1_1', ...params } });
    };

    child.stdin = new Writable({
      write(chunk, _enc, cb) {
        for (const raw of chunk.toString('utf8').split('\n')) {
          if (!raw.trim()) continue;
          const msg = JSON.parse(raw) as Record<string, unknown>;
          if (typeof msg.method !== 'string') continue;
          queueMicrotask(() => {
            const respond = (result: Record<string, unknown>) => send({ id: msg.id, result });
            const params = (msg.params ?? {}) as Record<string, unknown>;
            switch (msg.method) {
              case 'initialize':
                respond({ userAgent: 'arconte/0.171.0-alpha.13.2 (Windows 10.0.26300; x86_64)' });
                break;
              case 'config/read':
                respond({
                  config: {
                    features: Object.fromEntries(
                      args.flatMap((arg, i) =>
                        arg === '--disable' || arg === '--enable' ? [[args[i + 1], arg === '--enable']] : [],
                      ),
                    ),
                    model_provider: 'openai',
                    chatgpt_base_url: 'https://chatgpt.com/backend-api/',
                    web_search: 'disabled',
                    project_doc_max_bytes: 0,
                    history: { persistence: 'none' },
                    notify: [],
                    mcp_servers: {},
                  },
                });
                break;
              case 'account/read':
                respond({ account: { type: 'chatgpt' } });
                break;
              case 'modelProvider/capabilities/read':
                respond({ imageGeneration: true, webSearch: true });
                break;
              case 'model/list':
                respond({
                  data: [
                    {
                      id: 'gpt-6.2-astra',
                      model: 'gpt-6.2-astra',
                      displayName: 'gpt-6.2-astra',
                      isDefault: true,
                      supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
                      defaultReasoningEffort: 'high',
                    },
                  ],
                });
                break;
              case 'thread/start': {
                opts.onThreadStart?.(params);
                const isWrite = params.sandbox === 'workspace-write';
                respond({
                  cwd: opts.cwd,
                  model: typeof params.model === 'string' ? params.model : 'gpt-6.2-astra',
                  modelProvider: 'openai',
                  approvalPolicy: isWrite ? 'on-request' : 'never',
                  sandbox: isWrite
                    ? { type: 'workspaceWrite', writableRoots: [opts.cwd], excludeSlashTmp: true, excludeTmpdirEnvVar: true, networkAccess: false }
                    : { type: 'readOnly', networkAccess: false },
                  instructionSources: [],
                  thread: { id: 'thr_ola1_1', cwd: opts.cwd, ephemeral: Boolean(params.ephemeral) },
                });
                break;
              }
              case 'turn/start':
                respond({ turn: { id: 'turn_ola1_1' } });
                queueMicrotask(() => opts.onTurnStart({ event }));
                break;
            }
          });
        }
        cb();
      },
    });
    return child;
  };
  return { start };
}

test('Ola1 S-1: read-only normal bloquea imageGeneration y descarta imágenes; workspace-write y generateImageWithCodexSubscription funcionan', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const png = createSolidPngBuffer(8, 8, [40, 110, 220, 255]);

  // 1. runCodexAppServer en read-only sin allowImageGeneration -> instrucciones sin imageGeneration e interrupción
  let seenDevInstructions = '';
  const roServer = createFakeCodexSpawn({
    cwd: projectRoot,
    onThreadStart: params => {
      seenDevInstructions = String(params.developerInstructions ?? '');
    },
    onTurnStart: ({ event }) => {
      event('item/started', { item: { type: 'imageGeneration', id: 'img_ro', status: 'in_progress' } });
      event('item/completed', {
        item: { type: 'imageGeneration', id: 'img_ro', status: 'completed', result: png.toString('base64') },
      });
      event('turn/completed', { turn: { id: 'turn_ola1_1', status: 'completed' } });
    },
  });
  const roResult = await runCodexAppServer({
    executable: process.execPath,
    cwd: projectRoot,
    clientVersion: '0.1.17',
    file: '',
    content: '',
    prompt: 'Analiza este documento',
    signal: AbortSignal.timeout(10_000),
    onModel: () => {},
    start: roServer.start,
  });
  assert.equal(roResult.status, 'interrupted');
  assert.equal(roResult.generatedImages, undefined);
  assert.match(seenDevInstructions, /Do not invoke tools, shell commands, file writes, or image generation/);

  // 2. CodexProjectService en read-only jamás escribe imágenes aunque execute devuelva imagen
  const workspace = new AcpWorkspaceStore(dataRoot);
  workspace.state.projects.push({
    id: 'proj-s1',
    name: 'Proyecto S1',
    root: projectRoot,
    createdAt: new Date().toISOString(),
    requestedModel: null,
    confirmedModel: null,
    agentVersion: null,
    executablePath: null,
    preferences: {},
  });
  workspace.save();
  const vs = new VisualStudioService(dataRoot);

  const codexReadOnly = new CodexProjectService({
    dataRoot,
    executable: process.execPath,
    clientVersion: '0.1.17',
    visualStudio: vs,
    execute: async () => ({
      status: 'completed',
      output: 'Respuesta textual',
      message: null,
      threadId: 'thr_ro_1',
      turnId: 'turn_ro_1',
      generatedImages: [
        {
          id: 'sneaky_img',
          resultBase64: png.toString('base64'),
          revisedPrompt: null,
          generationId: null,
          transparentBackground: null,
        },
      ],
    }),
  });
  await codexReadOnly.run({ projectId: 'proj-s1', file: '', prompt: 'Solo texto' });
  while (codexReadOnly.snapshot('proj-s1').busy) await new Promise(r => setTimeout(r, 15));
  await codexReadOnly.close();

  const roHistory = readCodexProjectHistory(join(dataRoot, 'codex', 'project-runs-v1.json'));
  assert.equal(roHistory[0]!.status, 'completed');
  assert.equal(roHistory[0]!.generatedImages, undefined);
  assert.match(roHistory[0]!.message ?? '', /read-only/i);
  assert.equal(existsSync(join(projectRoot, 'assets')), false);

  // 3. workspace-write con aprobación guarda PNG real
  const codexWrite = new CodexProjectService({
    dataRoot,
    executable: process.execPath,
    clientVersion: '0.1.17',
    visualStudio: vs,
    onApprovalRequest: async () => 'accept' as const,
    execute: async opts => {
      opts.onModel('gpt-6.2-astra', '0.171.0');
      const fake = createFakeCodexSpawn({
        cwd: opts.cwd,
        onTurnStart: ({ event }) => {
          event('item/started', { item: { type: 'imageGeneration', id: 'img_ww', status: 'in_progress' } });
          event('item/completed', {
            item: { type: 'imageGeneration', id: 'img_ww', status: 'completed', result: png.toString('base64') },
          });
          event('item/completed', { item: { type: 'agentMessage', id: 'msg_ww', text: 'Imagen creada.' } });
          event('turn/completed', { turn: { id: 'turn_ola1_1', status: 'completed' } });
        },
      });
      return runCodexAppServer({ ...opts, start: fake.start });
    },
  });
  await codexWrite.run({
    projectId: 'proj-s1',
    file: '',
    prompt: 'Crea un recurso visual',
    sandboxMode: 'workspace-write',
  });
  while (codexWrite.snapshot('proj-s1').busy) await new Promise(r => setTimeout(r, 15));
  await codexWrite.close();

  const wwHistory = readCodexProjectHistory(join(dataRoot, 'codex', 'project-runs-v1.json'));
  assert.equal(wwHistory[0]!.status, 'completed');
  assert.equal(wwHistory[0]!.generatedImages?.length, 1);
  assert.deepEqual(readFileSync(join(projectRoot, wwHistory[0]!.generatedImages![0]!.relativePath)), png);

  // 4. generateImageWithCodexSubscription (allowImageGeneration: true) sigue funcionando
  const subFake = createFakeCodexSpawn({
    cwd: projectRoot,
    onTurnStart: ({ event }) => {
      event('item/started', { item: { type: 'imageGeneration', id: 'img_sub', status: 'in_progress' } });
      event('item/completed', {
        item: { type: 'imageGeneration', id: 'img_sub', status: 'completed', result: png.toString('base64') },
      });
      event('turn/completed', { turn: { id: 'turn_ola1_1', status: 'completed' } });
    },
  });
  const subImg = await generateImageWithCodexSubscription({
    executable: process.execPath,
    cwd: projectRoot,
    clientVersion: '0.1.17',
    prompt: 'Logo de suscripción',
    signal: AbortSignal.timeout(10_000),
    start: subFake.start,
  });
  assert.equal(subImg.sha256, sha256(png));
  assert.equal(subImg.format, 'png');
});

test('Ola1 S-4: VisualStudioService rechaza rutas peligrosas o reservadas antes de llamar al proveedor', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  let providerCalls = 0;
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-paths', name: 'Proyecto Paths', root: projectRoot }],
    generateCodexImage: async () => {
      providerCalls += 1;
      throw new Error('No debía invocarse el proveedor con ruta insegura');
    },
  });

  const rejectedPaths = [
    [['.', 'git'].join(''), 'x.png'].join('/'),
    ['.', 'env', '.png'].join(''),
    'CON.png',
    'nul.png',
    'foto .png',
    'assets/com1.png',
    'assets/lpt9.webp',
    'assets/dir./img.png',
    'assets/bad:name.png',
    'assets/bad*name.png',
    'assets/bad?name.png',
  ];

  for (const relativePath of rejectedPaths) {
    await assert.rejects(
      () =>
        vs.generateImageViaCodex({
          projectId: 'proj-paths',
          prompt: 'Prueba de ruta segura',
          relativePath,
        }),
      (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
      `Se esperaba rechazo unsafe-source para ${relativePath}`,
    );
  }
  assert.equal(providerCalls, 0);
});

for (const operation of readOperations) {
  test(`Ola1 S-4: ${operation} bloquea rutas sensibles, incluidas las persistidas`, async t => {
    const fixture = await createReadFixture(t);
    for (const imagePath of sensitiveImagePaths) {
      await t.test(imagePath, () => assertReadBlocked(operation, fixture, imagePath));
    }
  });
}

test('Ola1 S-4: las lecturas rechazan alias 8.3 reales de un segmento sensible', async t => {
  if (process.platform !== 'win32') {
    t.skip('Los alias 8.3 requieren Windows.');
    return;
  }
  const fixture = await createReadFixture(t);
  const entry = sensitiveDirectories[0]!;
  const listing = execFileSync('cmd.exe', ['/d', '/c', 'dir', '/x', '/a', fixture.projectRoot], {
    encoding: 'utf8', windowsHide: true, timeout: 5_000,
  });
  const columns = listing.split(/\r?\n/).map(line => line.trim().split(/\s+/));
  const alias = columns.find(cols => cols.at(-1) === entry && /~\d/.test(cols.at(-2) ?? ''))?.at(-2);
  if (!alias) {
    t.skip('El volumen no genera nombres cortos 8.3.');
    return;
  }
  const imagePath = `${alias}/leak.png`;
  assert.deepEqual(readFileSync(join(fixture.projectRoot, imagePath)), readFileSync(join(fixture.projectRoot, entry, 'leak.png')));
  for (const operation of readOperations) {
    await t.test(operation, () => assertReadBlocked(operation, fixture, imagePath));
  }
});

for (const operation of ['lectura', 'generación'] as const) {
  test(`Ola1 S-4: ${operation} rechaza nombres reservados de Windows, consolas y dígitos superíndices`, async t => {
    const { dataRoot, projectRoot } = setupEnv(t);
    let providerCalls = 0;
    const vs = new VisualStudioService(dataRoot, {
      getProjects: () => [{ id: 'proj-reserved', name: 'Reservados', root: projectRoot }],
      generateCodexImage: async () => {
        providerCalls += 1;
        throw new Error('El nombre reservado llegó al proveedor');
      },
    });
    for (const name of reservedWindowsNames) {
      for (const relativePath of [`${name.toLowerCase()}.png`, `assets/${name}/leak.png`]) {
        await t.test(relativePath, async () => {
          await assert.rejects(() => operation === 'lectura'
            ? vs.registerImageVersion({ projectId: 'proj-reserved', relativePath, provenance: 'test:reserved' })
            : vs.generateImageViaCodex({ projectId: 'proj-reserved', relativePath, prompt: 'Prueba de nombre reservado' }),
          isUnsafeSource);
        });
      }
    }
    assert.equal(providerCalls, 0);
  });
}

test('Ola1 S-4: escaneo y auditoría automáticos saltan segmentos y archivos sensibles', async t => {
  const fixture = await createReadFixture(t);
  const scan = await fixture.vs.scanProjectImages({ projectId: 'proj-reads', maxFiles: 1 });
  assert.equal(scan.scannedFiles, 1);
  assert.deepEqual(scan.assets.map(asset => asset.relativePath), ['assets/safe.png']);
  assert.deepEqual(scan.skippedFiles, [], 'Los objetivos sensibles no consumen la cota ni se publican como omitidos');
  const audit = await fixture.vs.runVisualA11yAudit({ projectId: 'proj-reads' });
  assert.equal(audit.filesAnalyzed, 1);
  assert.ok(audit.findings.every(finding => finding.file === 'assets/safe.html'));
});

test('Ola1 P2: el recorrido poda carpetas con nombres inválidos e informa imágenes omitidas por nombre', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const png = createSolidPngBuffer(8, 8, [10, 50, 90, 255]);
  const invalidImages = ['assets/foto .png', 'assets/foto..png', 'assets/ leading.png'];
  const prunedImages = [' leading-dir/leak.png', 'folder .assets/leak.png'];
  for (const imagePath of ['assets/safe.png', ...invalidImages, ...prunedImages]) {
    const abs = join(projectRoot, imagePath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, png);
    writeFileSync(join(projectRoot, pagePathFor(imagePath)), '<html lang="es"><body><h1>Prueba</h1></body></html>');
  }
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-names', name: 'Nombres', root: projectRoot }],
  });

  const scan = await vs.scanProjectImages({ projectId: 'proj-names', maxFiles: 1 });
  assert.equal(scan.scannedFiles, 1);
  assert.deepEqual(scan.assets.map(asset => asset.relativePath), ['assets/safe.png']);
  assert.deepEqual(scan.skippedFiles.map(file => file.relativePath).sort(), [...invalidImages].sort());
  assert.ok(scan.skippedFiles.every(file => /Nombre de archivo no permitido/.test(file.reason)));
  const audit = await vs.runVisualA11yAudit({ projectId: 'proj-names' });
  assert.equal(audit.filesAnalyzed, 1);
  assert.ok(audit.findings.every(finding => finding.file === 'assets/safe.html'));
});

test('el filtro de extensiones recorre carpetas con sufijo de archivo y conserva el límite de imágenes', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const dir = join(projectRoot, 'galeria.txt');
  mkdirSync(dir, { recursive: true });
  const png = createSolidPngBuffer(8, 8, [10, 50, 90, 255]);
  writeFileSync(join(dir, 'a.txt'), 'ignorado');
  writeFileSync(join(dir, 'b.PNG'), png);
  writeFileSync(join(dir, 'c.png'), png);
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-filter', name: 'Filtro', root: projectRoot }],
  });
  const scan = await vs.scanProjectImages({ projectId: 'proj-filter', maxFiles: 1 });
  assert.deepEqual(scan.assets.map(asset => asset.relativePath), ['galeria.txt/b.PNG']);
  assert.equal(scan.skippedFiles.length, 1);
  assert.match(scan.skippedFiles[0]!.reason, /límite de escaneo/);
});

test('Ola1 P2: escanear 2.000 archivos tarda menos de 1.500 ms', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const png = createSolidPngBuffer(8, 8, [10, 50, 90, 255]);
  for (let group = 0; group < 20; group++) {
    const dir = join(projectRoot, 'src', 'fixtures', `group-${group}`);
    mkdirSync(dir, { recursive: true });
    for (let index = 0; index < 99; index++) {
      writeFileSync(join(dir, `file-${index}.txt`), 'fixture');
    }
    writeFileSync(join(dir, 'image.png'), png);
  }
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-perf', name: 'Rendimiento', root: projectRoot }],
  });

  // Excluye la creación de la carpeta temporal y de los archivos del tiempo medido.
  const started = performance.now();
  const scan = await vs.scanProjectImages({ projectId: 'proj-perf' });
  const elapsedMs = performance.now() - started;
  t.diagnostic(`Escaneo de 2.000 archivos: ${elapsedMs.toFixed(1)} ms`);
  assert.equal(scan.scannedFiles, 20);
  assert.equal(scan.newAssets, 20);
  assert.deepEqual(scan.skippedFiles, []);
  assert.ok(elapsedMs < 1_500, `El escaneo tardó ${elapsedMs.toFixed(1)} ms (límite: 1.500 ms)`);
});

test('Ola1 S-4: getSnapshot() responde inmediatamente mientras generateImageViaApi sigue pendiente', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const png = createSolidPngBuffer(6, 6, [15, 160, 90, 255]);

  let apiStarted!: () => void;
  const apiStartedPromise = new Promise<void>(resolveStart => {
    apiStarted = resolveStart;
  });
  let releaseApi!: () => void;
  const apiGate = new Promise<void>(resolveGate => {
    releaseApi = resolveGate;
  });

  const mockFetch: typeof fetch = async () => {
    apiStarted();
    await apiGate;
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'OK', images: [png.toString('base64')] } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const apiConnections = new ApiConnectionService(dataRoot, {
    cipher: fakeCipher(),
    fetchImpl: mockFetch,
    retryBaseMs: 0,
  });
  const created = await apiConnections.create({
    label: 'OpenRouter HTTPS',
    preset: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
  });
  const connId = created.connections[0]!.id;
  await apiConnections.setKey({ id: connId, apiKey: TEST_API_KEY });
  await apiConnections.setEnabledModels({ id: connId, models: ['google/gemini-2.5-flash-image'] });

  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-conc', name: 'Concurrencia', root: projectRoot }],
    apiConnections,
  });

  const generationPromise = vs.generateImageViaApi({
    projectId: 'proj-conc',
    connectionId: connId,
    model: 'google/gemini-2.5-flash-image',
    prompt: 'Banner concurrente',
    relativePath: 'assets/concurrente.png',
    acknowledgeExternalBilling: true,
  });

  await apiStartedPromise;

  const snapRace = await Promise.race([
    vs.getSnapshot('proj-conc').then(snap => ({ kind: 'snapshot' as const, snap })),
    new Promise<{ kind: 'timeout' }>(resolveTimeout =>
      setTimeout(() => resolveTimeout({ kind: 'timeout' }), 150),
    ),
  ]);
  assert.equal(snapRace.kind, 'snapshot', 'getSnapshot no debe quedar bloqueado durante la llamada API lenta');

  releaseApi();
  const generated = await generationPromise;
  assert.equal(generated.status, 'created');
  assert.equal(generated.version.sha256, sha256(png));
});

test('Ola1 S-4: IPC Visual Studio aplica rejectUnsafeVisualStudioIpcInput, sanitizeVisualStudioIpcError y basename(statePath)', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const { registerVisualStudio } = await import('../../apps/desktop/src/main/governance/visual-studio.ts');

  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-ipc', name: 'Proyecto IPC', root: projectRoot }],
    generateCodexImage: async () => {
      throw new VisualStudioError('provider-error', `Fallo interno leyendo ${join(projectRoot, 'secreto.png')}`);
    },
  });

  ipcHandlers.clear();
  registerVisualStudio(() => {}, vs);
  const handler = ipcHandlers.get(desktopChannels.visualStudio);
  assert.ok(handler, 'Debe registrar el canal visualStudio');

  // 1. statePath acotado a basename en getSnapshot
  const snap = (await handler({}, 'getSnapshot', { projectId: 'proj-ipc' })) as { statePath: string };
  assert.equal(snap.statePath, basename(vs.statePath));
  assert.ok(!snap.statePath.includes('/') && !snap.statePath.includes('\\'));

  // 2. rejectUnsafeVisualStudioIpcInput rechaza prototipos anómalos y claves prohibidas directamente
  class CustomClassInput {
    projectId = 'proj-ipc';
  }
  assert.throws(
    () => rejectUnsafeVisualStudioIpcInput(new CustomClassInput()),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );
  for (const key of ['projectRoot', 'statePath', 'apiKey', '__proto__', 'constructor', 'prototype']) {
    const crafted = JSON.parse(`{"nested":{"${key}":"x"}}`);
    assert.throws(
      () => rejectUnsafeVisualStudioIpcInput(crafted),
      (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
      `Debe rechazar clave prohibida ${key}`,
    );
  }

  // 3. Todos los 10 métodos IPC pasan por rejectUnsafeVisualStudioIpcInput y sanitizeVisualStudioIpcError
  const allMethods = [
    'getSnapshot',
    'getAssetThumbnail',
    'scanProjectImages',
    'registerImageVersion',
    'generateImageViaApi',
    'generateImageViaCodex',
    'addAnnotation',
    'resolveAnnotation',
    'reopenAnnotation',
    'runVisualA11yAudit',
  ] as const;

  for (const method of allMethods) {
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');
    await assert.rejects(
      () => handler({}, method, protoPayload),
      (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
      `${method} debe rechazar __proto__`,
    );

    await assert.rejects(
      () => handler({}, method, new CustomClassInput()),
      (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
      `${method} debe rechazar prototipos anómalos`,
    );
  }

  // 4. sanitizeVisualStudioIpcError oculta rutas absolutas en errores de servicio y normaliza Error genéricos
  const privateWinPath = win32.join('C:\\', 'privado', 'archivo.png');
  const sanitizedWin = sanitizeVisualStudioIpcError(
    new VisualStudioError('not-found', `No existe ${privateWinPath}`),
  );
  assert.ok(sanitizedWin instanceof VisualStudioError);
  assert.ok(!sanitizedWin.message.includes(privateWinPath));
  assert.match(sanitizedWin.message, /\[ruta oculta\]/);

  const sanitizedPosix = sanitizeVisualStudioIpcError(
    new VisualStudioError('not-found', 'No existe /var/privado/archivo.png'),
  );
  assert.ok(!sanitizedPosix.message.includes('/var/privado/archivo.png'));
  assert.match(sanitizedPosix.message, /\[ruta oculta\]/);

  const sanitizedGeneric = sanitizeVisualStudioIpcError(new Error(`ENOENT ${privateWinPath}`));
  assert.equal(sanitizedGeneric.message, 'No se pudo completar la operación de Estudio Visual.');

  // Verificar por IPC real que generateImageViaCodex y getAssetThumbnail sanean rutas de error
  await assert.rejects(
    () => handler({}, 'generateImageViaCodex', { projectId: 'proj-ipc', prompt: 'Logo' }),
    (err: unknown) =>
      err instanceof VisualStudioError &&
      err.code === 'provider-error' &&
      !err.message.includes(projectRoot) &&
      err.message.includes('[ruta oculta]'),
  );

  await assert.rejects(
    () => handler({}, 'getAssetThumbnail', 'no-es-objeto'),
    (err: unknown) =>
      !(err instanceof VisualStudioError) &&
      err instanceof Error &&
      err.message === 'No se pudo completar la operación de Estudio Visual.',
  );
});
