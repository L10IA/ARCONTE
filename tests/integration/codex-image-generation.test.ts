import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { deflateSync } from 'node:zlib';
import { validateGenerateCodexImageIpcInput } from '../../apps/desktop/src/main/governance/visual-studio-validation.ts';
import { generateImageWithCodexSubscription, runCodexAppServer } from '../../packages/agents/src/codex-app-server.ts';
import { quotaCheckpointPause } from '../../packages/core/src/quota-work.ts';
import { VisualStudioError } from '../../packages/contracts/src/visual-studio.ts';
import { CodexProjectService, readCodexProjectHistory } from '../../packages/core/src/codex-project-service.ts';
import { VisualStudioService } from '../../packages/core/src/visual-studio-service.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';

const sha256 = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const body = Buffer.concat([tag, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function createSolidPngBuffer(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
  extraTextBytes = 0,
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const px = row + 1 + x * 4;
      raw[px] = rgba[0];
      raw[px + 1] = rgba[1];
      raw[px + 2] = rgba[2];
      raw[px + 3] = rgba[3];
    }
  }
  const chunks = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
  ];
  if (extraTextBytes > 0) {
    const label = Buffer.from('Comment\0', 'ascii');
    const pad = Buffer.alloc(extraTextBytes, 0x41);
    chunks.push(pngChunk('tEXt', Buffer.concat([label, pad])));
  }
  chunks.push(pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function setupEnv(t: TestContext) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-codex-img-'));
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

interface FakeCodexOptions {
  cwd: string;
  capabilities?: { imageGeneration: boolean };
  modelList?: Array<{ id: string; isDefault?: boolean }>;
  onTurnStart: (ctx: {
    send: (msg: Record<string, unknown>) => void;
    event: (method: string, params: Record<string, unknown>) => void;
    threadId: string;
    turnId: string;
  }) => void;
}

function createFakeCodexSpawn(opts: FakeCodexOptions) {
  const methodsSeen: string[] = [];
  const threadIds = { threadId: 'thr_img_1', turnId: 'turn_img_1' };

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
      send({ method, params: { threadId: threadIds.threadId, turnId: threadIds.turnId, ...params } });
    };

    child.stdin = new Writable({
      write(chunk, _enc, cb) {
        for (const raw of chunk.toString('utf8').split('\n')) {
          if (!raw.trim()) continue;
          const msg = JSON.parse(raw) as Record<string, unknown>;
          if (typeof msg.method !== 'string') continue;
          methodsSeen.push(msg.method);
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
                respond(opts.capabilities ?? { imageGeneration: true, webSearch: true });
                break;
              case 'model/list':
                respond({
                  data: (opts.modelList ?? [{ id: 'gpt-6.2-astra', isDefault: true }]).map(m => ({
                    id: m.id,
                    model: m.id,
                    displayName: m.id,
                    isDefault: Boolean(m.isDefault),
                    supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
                    defaultReasoningEffort: 'high',
                  })),
                });
                break;
              case 'thread/start': {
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
                  thread: { id: threadIds.threadId, cwd: opts.cwd, ephemeral: Boolean(params.ephemeral) },
                });
                break;
              }
              case 'turn/start':
                respond({ turn: { id: threadIds.turnId } });
                queueMicrotask(() =>
                  opts.onTurnStart({
                    send,
                    event,
                    threadId: threadIds.threadId,
                    turnId: threadIds.turnId,
                  }),
                );
                break;
            }
          });
        }
        cb();
      },
    });

    return child;
  };

  return { start, methodsSeen };
}

test('Codex App Server (sin API): genera PNG real (>2 MB en línea JSON), guarda atómicamente y versiona v1 -> v2', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  // PNG > 1.7 MB -> base64 + JSON supera los 2 MB del límite de texto normal (prueba maxImageLine=24 MB)
  const png1 = createSolidPngBuffer(16, 16, [0, 0, 255, 255], 1_750_000);
  const png2 = createSolidPngBuffer(20, 20, [255, 40, 40, 255]);
  assert.ok(png1.toString('base64').length > 2 * 1024 * 1024);
  let callIndex = 0;

  const methodsByRun: string[][] = [];
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Codex', root: projectRoot }],
    now: () => new Date('2026-12-03T13:10:00.000Z'),
    generateCodexImage: async ({ projectRoot: cwd, prompt, model }) => {
      callIndex += 1;
      const img = callIndex === 1 ? png1 : png2;
      const fake = createFakeCodexSpawn({
        cwd,
        onTurnStart: ({ event }) => {
          event('item/started', {
            item: { type: 'imageGeneration', id: `img_${callIndex}`, status: 'in_progress' },
          });
          event('item/completed', {
            item: {
              type: 'imageGeneration',
              id: `img_${callIndex}`,
              status: 'completed',
              result: img.toString('base64'),
              revisedPrompt: `Prompt revisado v${callIndex}`,
              generationId: `gen-${callIndex}`,
              savedPath: 'C:\\ruta-externa-no-leida\\ignorar.png',
              transparentBackground: false,
            },
          });
          event('item/completed', {
            item: { type: 'agentMessage', id: `msg_${callIndex}`, text: 'Imagen generada.' },
          });
          event('turn/completed', { turn: { id: 'turn_img_1', status: 'completed' } });
        },
      });
      methodsByRun.push(fake.methodsSeen);
      const res = await generateImageWithCodexSubscription({
        executable: process.execPath,
        cwd,
        clientVersion: '0.1.17',
        prompt,
        requestedModel: model,
        signal: AbortSignal.timeout(15_000),
        start: fake.start,
      });
      return res;
    },
  });

  const r1 = await vs.generateImageViaCodex({
    projectId: 'proj-1',
    prompt: 'Genera un diagrama azul',
    model: 'gpt-6.2-astra',
    relativePath: 'assets/codex-diagrama.png',
  });
  assert.equal(r1.usesBilledApi, false);
  assert.equal(r1.status, 'created');
  assert.equal(r1.model, 'gpt-6.2-astra');
  assert.equal(r1.cliVersion, '0.171.0-alpha.13.2');
  assert.equal(r1.generationId, 'gen-1');
  assert.equal(r1.revisedPrompt, 'Prompt revisado v1');
  assert.equal(r1.version.sha256, sha256(png1));
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'codex-diagrama.png')), png1);
  assert.ok(methodsByRun[0]!.includes('modelProvider/capabilities/read'));

  const r2 = await vs.generateImageViaCodex({
    projectId: 'proj-1',
    prompt: 'Actualiza el diagrama a rojo',
    relativePath: 'assets/codex-diagrama.png',
  });
  assert.equal(r2.status, 'new-version');
  assert.equal(r2.version.version, 2);
  assert.equal(r2.version.parentVersion, 1);
  assert.equal(r2.version.parentSha256, sha256(png1));
  assert.equal(r2.version.sha256, sha256(png2));
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'codex-diagrama.png')), png2);
});

test('Guardias fail-closed en Codex: capability false, usageLimitExceeded, fileChange bloqueado, turno sin imagen y URL SSRF', async t => {
  const { projectRoot } = setupEnv(t);

  // 1. capabilities.imageGeneration: false -> falla antes de thread/start
  const capDisabled = createFakeCodexSpawn({
    cwd: projectRoot,
    capabilities: { imageGeneration: false },
    onTurnStart: () => {
      throw new Error('No debía llegar a turn/start');
    },
  });
  await assert.rejects(
    () =>
      generateImageWithCodexSubscription({
        executable: process.execPath,
        cwd: projectRoot,
        clientVersion: '0.1.17',
        prompt: 'Bloqueado por capability',
        signal: AbortSignal.timeout(10_000),
        start: capDisabled.start,
      }),
    /no tiene habilitada la generación de imágenes/i,
  );
  assert.ok(!capDisabled.methodsSeen.includes('thread/start'));

  // 2. item.failure usageLimitExceeded
  const quotaFail = createFakeCodexSpawn({
    cwd: projectRoot,
    onTurnStart: ({ event }) => {
      event('item/started', { item: { type: 'imageGeneration', id: 'img_q', status: 'in_progress' } });
      event('item/completed', {
        item: {
          type: 'imageGeneration',
          id: 'img_q',
          status: 'failed',
          failure: { type: 'usageLimitExceeded', limitId: 'image_gen' },
        },
      });
      event('turn/completed', { turn: { id: 'turn_img_1', status: 'completed' } });
    },
  });
  await assert.rejects(
    () =>
      generateImageWithCodexSubscription({
        executable: process.execPath,
        cwd: projectRoot,
        clientVersion: '0.1.17',
        prompt: 'Cuota agotada',
        signal: AbortSignal.timeout(10_000),
        start: quotaFail.start,
      }),
    /Límite de cuota de generación de imágenes/i,
  );

  // 3. Intento de fileChange en turno de imagen -> interrumpido inmediatamente
  const fileChangeAttempt = createFakeCodexSpawn({
    cwd: projectRoot,
    onTurnStart: ({ event }) => {
      event('item/started', {
        item: {
          type: 'fileChange',
          id: 'fc_1',
          changes: [{ path: 'hack.txt', kind: { type: 'add' } }],
        },
      });
    },
  });
  await assert.rejects(
    () =>
      generateImageWithCodexSubscription({
        executable: process.execPath,
        cwd: projectRoot,
        clientVersion: '0.1.17',
        prompt: 'Intento de escritura',
        signal: AbortSignal.timeout(10_000),
        start: fileChangeAttempt.start,
      }),
    /fuera del modo de lectura/i,
  );

  // 4. Turno completado solo con texto sin imageGeneration -> no simula imagen
  const noImage = createFakeCodexSpawn({
    cwd: projectRoot,
    onTurnStart: ({ event }) => {
      event('item/completed', {
        item: { type: 'agentMessage', id: 'm1', text: 'Aquí tienes una descripción.' },
      });
      event('turn/completed', { turn: { id: 'turn_img_1', status: 'completed' } });
    },
  });
  await assert.rejects(
    () =>
      generateImageWithCodexSubscription({
        executable: process.execPath,
        cwd: projectRoot,
        clientVersion: '0.1.17',
        prompt: 'Sin imagen',
        signal: AbortSignal.timeout(10_000),
        start: noImage.start,
      }),
    /sin generar ninguna imagen/i,
  );

  // 5. Proveedor devuelve URL externa en vez de base64 -> bloqueo anti-SSRF
  const ssrfUrl = createFakeCodexSpawn({
    cwd: projectRoot,
    onTurnStart: ({ event }) => {
      event('item/started', { item: { type: 'imageGeneration', id: 'img_u', status: 'in_progress' } });
      event('item/completed', {
        item: {
          type: 'imageGeneration',
          id: 'img_u',
          status: 'completed',
          result: 'https://example.com/evil.png',
        },
      });
      event('turn/completed', { turn: { id: 'turn_img_1', status: 'completed' } });
    },
  });
  await assert.rejects(
    () =>
      generateImageWithCodexSubscription({
        executable: process.execPath,
        cwd: projectRoot,
        clientVersion: '0.1.17',
        prompt: 'URL externa',
        signal: AbortSignal.timeout(10_000),
        start: ssrfUrl.start,
      }),
    /no descarga URLs externas/i,
  );
});

test('VisualStudioService.generateImageViaCodex e IPC: privacidad saliente, ruta segura y validación fail-closed', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  let called = 0;
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Codex', root: projectRoot }],
    generateCodexImage: async () => {
      called += 1;
      throw new Error('No debía invocarse');
    },
  });

  await assert.rejects(
    () =>
      vs.generateImageViaCodex({
        projectId: 'proj-1',
        prompt: 'Incluye el correo privado persona@ejemplo.com en el banner',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source' && /outbound-private-data/.test(err.message),
  );
  assert.equal(called, 0);

  await assert.rejects(
    () =>
      vs.generateImageViaCodex({
        projectId: 'proj-1',
        prompt: 'Escapar del proyecto',
        relativePath: '../escape.png',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );
  assert.equal(called, 0);

  const valid = validateGenerateCodexImageIpcInput({
    projectId: 'proj-1',
    prompt: 'Logo minimalista',
    model: 'gpt-6.2-astra',
  });
  assert.equal(valid.projectId, 'proj-1');
  assert.equal(valid.model, 'gpt-6.2-astra');

  assert.throws(
    () => validateGenerateCodexImageIpcInput({ projectId: 'proj-1', prompt: 'x', projectRoot: 'C:\\tmp' }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );
  assert.throws(
    () => validateGenerateCodexImageIpcInput({ projectId: 'proj-1', prompt: 'x', apiKey: 'secret' }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );
  assert.throws(
    () => validateGenerateCodexImageIpcInput({ projectId: 'proj-1', prompt: 'x', extra: true }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );
  class CustomCodexInput { projectId = 'proj-1'; prompt = 'x'; }
  assert.throws(
    () => validateGenerateCodexImageIpcInput(new CustomCodexInput()),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );
});

test('La cuota conserva solo imágenes terminadas del turno de escritura autorizado', async t => {
  const { projectRoot } = setupEnv(t);
  const result = createSolidPngBuffer(8, 8, [100, 60, 10, 255]).toString('base64');
  for (const reason of [quotaCheckpointPause, new Error(quotaCheckpointPause.message)]) {
    const stop = new AbortController();
    const fake = createFakeCodexSpawn({ cwd: projectRoot, onTurnStart: ({ event }) => {
      const item = { type: 'imageGeneration', id: 'confirmed', status: 'completed', result };
      event('item/completed', { turnId: 'foreign', item: { ...item, id: 'foreign' } });
      event('item/started', { item: { type: 'imageGeneration', id: 'pending', status: 'in_progress' } });
      event('item/completed', { item });
      setImmediate(() => {
        stop.abort(reason);
        event('turn/completed', { turn: { id: 'turn_img_1', status: 'interrupted' } });
      });
    } });
    const response = await runCodexAppServer({ executable: process.execPath, cwd: projectRoot, clientVersion: '0.1.17',
      file: '', content: '', prompt: 'Ilustra', sandboxMode: 'workspace-write', ephemeral: false,
      onApprovalRequest: () => 'accept', signal: stop.signal, captureQuotaOutput: true, onModel() {}, start: fake.start });
    assert.equal(response.status, 'cancelled');
    assert.deepEqual(response.generatedImages?.map(image => image.id), reason === quotaCheckpointPause ? ['confirmed'] : undefined);
  }
});

test('Política fail-closed: turno normal read-only bloquea imageGeneration; workspace-write y allowImageGeneration siguen admitiéndolo', async t => {
  const { projectRoot } = setupEnv(t);
  const pngA = createSolidPngBuffer(8, 8, [10, 120, 220, 255]);
  const pngB = createSolidPngBuffer(10, 10, [220, 80, 10, 255]);

  // 1. Turno normal read-only SIN allowImageGeneration -> rechaza e interrumpe imageGeneration
  const normalReadOnly = createFakeCodexSpawn({
    cwd: projectRoot,
    onTurnStart: ({ event }) => {
      event('item/started', { item: { type: 'imageGeneration', id: 'img_ro', status: 'in_progress' } });
      event('item/completed', {
        item: {
          type: 'imageGeneration',
          id: 'img_ro',
          status: 'completed',
          result: pngA.toString('base64'),
          revisedPrompt: 'Ilustración de cabecera',
        },
      });
      event('turn/completed', { turn: { id: 'turn_img_1', status: 'completed' } });
    },
  });
  const resRo = await runCodexAppServer({
    executable: process.execPath,
    cwd: projectRoot,
    clientVersion: '0.1.17',
    file: '',
    content: '',
    prompt: 'Ilustra un diagrama',
    signal: AbortSignal.timeout(10_000),
    onModel: () => {},
    start: normalReadOnly.start,
  });
  assert.equal(resRo.status, 'interrupted');
  assert.match(resRo.message ?? '', /fuera del modo de lectura/i);
  assert.equal(resRo.generatedImages, undefined);
  assert.equal(resRo.generatedImage, undefined);
  assert.ok(!normalReadOnly.methodsSeen.includes('modelProvider/capabilities/read'));

  // 2. Turno workspace-write (front/código) emitiendo 2 imágenes + respuesta de texto en el mismo turno
  const writeFront = createFakeCodexSpawn({
    cwd: projectRoot,
    onTurnStart: ({ event }) => {
      event('item/started', { item: { type: 'imageGeneration', id: 'img_w1', status: 'in_progress' } });
      event('item/completed', {
        item: { type: 'imageGeneration', id: 'img_w1', status: 'completed', result: pngA.toString('base64'), generationId: 'g1' },
      });
      event('item/started', { item: { type: 'imageGeneration', id: 'img_w2', status: 'in_progress' } });
      event('item/completed', {
        item: { type: 'imageGeneration', id: 'img_w2', status: 'completed', result: pngB.toString('base64'), generationId: 'g2' },
      });
      event('item/completed', {
        item: { type: 'agentMessage', id: 'msg_w', text: 'Front e ilustraciones listos.' },
      });
      event('turn/completed', { turn: { id: 'turn_img_1', status: 'completed' } });
    },
  });
  const resWrite = await runCodexAppServer({
    executable: process.execPath,
    cwd: projectRoot,
    clientVersion: '0.1.17',
    file: '',
    content: '',
    prompt: 'Crea el hero e inserta dos ilustraciones',
    sandboxMode: 'workspace-write',
    ephemeral: false,
    onApprovalRequest: async () => 'accept' as const,
    signal: AbortSignal.timeout(10_000),
    onModel: () => {},
    start: writeFront.start,
  });
  assert.equal(resWrite.status, 'completed');
  assert.equal(resWrite.output, 'Front e ilustraciones listos.');
  assert.equal(resWrite.generatedImages?.length, 2);
  assert.equal(resWrite.generatedImages?.[0]?.generationId, 'g1');
  assert.equal(resWrite.generatedImages?.[1]?.generationId, 'g2');
});

test('CodexProjectService + VisualStudioService: read-only bloquea imágenes; workspace-write guarda PNG y rechaza URL externa', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const workspace = new AcpWorkspaceStore(dataRoot);
  workspace.state.projects.push({
    id: 'proj-chat',
    name: 'Proyecto Chat',
    root: projectRoot,
    createdAt: new Date().toISOString(),
    requestedModel: null,
    confirmedModel: null,
    agentVersion: null,
    executablePath: null,
    preferences: {},
  });
  workspace.save();

  const png = createSolidPngBuffer(14, 14, [30, 190, 120, 255]);
  const vs = new VisualStudioService(dataRoot);
  let mode: 'valid' | 'ssrf' = 'valid';

  const makeService = () =>
    new CodexProjectService({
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
            event('item/started', { item: { type: 'imageGeneration', id: 'img_chat', status: 'in_progress' } });
            event('item/completed', {
              item: {
                type: 'imageGeneration',
                id: 'img_chat',
                status: 'completed',
                result: mode === 'valid' ? png.toString('base64') : 'https://example.com/evil.png',
                revisedPrompt: 'Icono SVG/PNG de estudio',
                generationId: 'chat-gen-1',
              },
            });
            if (mode === 'valid') {
              event('item/completed', {
                item: { type: 'agentMessage', id: 'msg_chat', text: 'Aquí tienes la ilustración lista.' },
              });
            }
            event('turn/completed', { turn: { id: 'turn_img_1', status: 'completed' } });
          },
        });
        return runCodexAppServer({ ...opts, start: fake.start });
      },
    });

  // 1. Turno normal read-only -> interrumpido sin guardar archivos ni registrar activos
  const codexReadOnly = makeService();
  await codexReadOnly.run({ projectId: 'proj-chat', file: '', prompt: 'Intento de imagen en solo lectura' });
  while (codexReadOnly.snapshot('proj-chat').busy) {
    await new Promise(r => setTimeout(r, 15));
  }
  await codexReadOnly.close();

  const historyPath = join(dataRoot, 'codex', 'project-runs-v1.json');
  const readOnlyRuns = readCodexProjectHistory(historyPath);
  assert.equal(readOnlyRuns[0]!.status, 'interrupted');
  assert.equal(readOnlyRuns[0]!.generatedImages, undefined);
  assert.equal(existsSync(join(projectRoot, 'assets')), false);
  assert.equal((await vs.getSnapshot('proj-chat')).assets.length, 0);

  // 2. Turno workspace-write con aprobación -> guarda PNG en proyecto y registra SHA-256 sin base64 en historial
  const codexSvc = makeService();
  await codexSvc.run({
    projectId: 'proj-chat',
    file: '',
    prompt: 'Genera un icono para el front',
    sandboxMode: 'workspace-write',
  });
  while (codexSvc.snapshot('proj-chat').busy) {
    await new Promise(r => setTimeout(r, 15));
  }
  await codexSvc.close();

  const runs = readCodexProjectHistory(historyPath);
  assert.equal(runs.length, 2);
  const run = runs[0]!;
  assert.equal(run.status, 'completed');
  assert.equal(run.output, 'Aquí tienes la ilustración lista.');
  assert.equal(run.generatedImages?.length, 1);
  const savedImg = run.generatedImages![0]!;
  assert.equal(savedImg.sha256, sha256(png));
  assert.equal(savedImg.format, 'png');
  assert.equal(savedImg.width, 14);
  assert.equal(savedImg.height, 14);
  assert.ok(savedImg.visualAssetId);
  assert.deepEqual(readFileSync(join(projectRoot, savedImg.relativePath)), png);

  const historyRaw = readFileSync(historyPath, 'utf8');
  assert.ok(!historyRaw.includes(png.toString('base64')));

  const vsSnap = await vs.getSnapshot('proj-chat');
  assert.equal(vsSnap.assets.length, 1);
  assert.equal(vsSnap.assets[0]!.id, savedImg.visualAssetId);
  assert.equal(vsSnap.assets[0]!.currentSha256, sha256(png));

  // 3. Caso fail-closed en workspace-write: si Codex devuelve URL externa sin texto, falla sin descargar ni guardar
  mode = 'ssrf';
  const codexSvc2 = makeService();
  await codexSvc2.run({
    projectId: 'proj-chat',
    file: '',
    prompt: 'Intento SSRF',
    sandboxMode: 'workspace-write',
  });
  while (codexSvc2.snapshot('proj-chat').busy) {
    await new Promise(r => setTimeout(r, 15));
  }
  await codexSvc2.close();

  const runsAfter = readCodexProjectHistory(historyPath);
  assert.equal(runsAfter[0]!.status, 'failed');
  assert.match(runsAfter[0]!.message ?? '', /no descarga URLs externas/i);
  assert.equal(runsAfter[0]!.generatedImages, undefined);
});

test('El checkpoint conserva las imágenes ya recibidas por Codex en el historial del turno interrumpido', { timeout: 12_000 }, async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const store = new AcpWorkspaceStore(dataRoot);
  const projectId = 'codex-quota';
  store.state.projects.push({ id: projectId, name: 'Cuota', root: projectRoot, createdAt: new Date().toISOString(),
    requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} });
  store.save();
  const png = createSolidPngBuffer(14, 14, [30, 190, 120, 255]);
  const image = { id: 'acreditada', resultBase64: png.toString('base64'), generationId: 'g1',
    revisedPrompt: null, transparentBackground: false };
  const history = join(dataRoot, 'codex', 'project-runs-v1.json');
  for (const scenario of ['quota-read-only', 'manual-write', 'quota-write'] as const) {
    const started = Promise.withResolvers<void>();
    const service = new CodexProjectService({
      dataRoot, executable: process.execPath, clientVersion: '0.1.17', onApprovalRequest: () => 'accept',
      execute: async options => {
        started.resolve();
        assert.equal(options.captureQuotaOutput, true);
        await new Promise<void>(resolve => options.signal.addEventListener('abort', () => resolve(), { once: true }));
        assert.equal(options.signal.reason === quotaCheckpointPause, scenario !== 'manual-write');
        return { status: 'interrupted', output: 'Texto parcial.', message: 'Turno interrumpido.',
          generatedImages: [image, { ...image, id: 'invalida', resultBase64: 'contenido no válido' }] };
      },
    });
    await service.run({ projectId, prompt: 'Imagen', sandboxMode: scenario === 'quota-read-only' ? 'read-only' : 'workspace-write' });
    await started.promise;
    if (scenario === 'manual-write') service.cancel(projectId, service.snapshot(projectId).runs[0]!.id);
    else await service.stopQuotaWork();
    await service.close();
    const [run] = readCodexProjectHistory(history);
    assert.ok(run);
    assert.equal(run.status, 'interrupted');
    assert.equal(run.output, 'Texto parcial.');
    if (scenario === 'quota-write') {
      assert.equal(run.generatedImages?.length, 1);
      const saved = run.generatedImages?.[0];
      assert.ok(saved);
      assert.equal(saved.id, image.id);
      assert.equal(saved.sha256, sha256(png));
      assert.deepEqual(readFileSync(join(projectRoot, saved.relativePath)), png);
      assert.ok(!readFileSync(history, 'utf8').includes(image.resultBase64));
    } else {
      assert.equal(run.generatedImages, undefined);
      assert.equal(existsSync(join(projectRoot, 'assets')), false);
    }
  }
});
