import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { runCliAgent } from '../../packages/agents/src/cli-agent-runner.ts';
import { MAX_DELEGATED_IMAGES_PER_TURN, openVisualImageBroker, parseVisualImageRequest, type VisualImageGenerateRequest } from '../../packages/agents/src/visual-image-broker.ts';
import type { CliGeneratedImage } from '../../packages/contracts/src/cli-agent-project.ts';
import { VisualStudioError } from '../../packages/contracts/src/visual-studio.ts';
import { ApiConnectionService, type SecretCipher } from '../../packages/core/src/api-connection-service.ts';
import { CliAgentService, readCliAgentProjectHistory } from '../../packages/core/src/cli-agent-service.ts';
import { VisualStudioService, type CodexGeneratedImagePayload } from '../../packages/core/src/visual-studio-service.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { createSolidPngBuffer } from '../fixtures/solid-png.ts';

// Credenciales sintéticas armadas en tiempo de ejecución (E11/Gitleaks): nunca literales completos.
const TEST_KEY = ['test', 'img-', 'deleg-', 'centinela', '0123456789abcdef'].join('');
const WRONG_BRIDGE_AUTH = ['x'.repeat(20), 'puente-', 'falso', '-'.repeat(16)].join('');

// Doble en Node del relevo nativo; mcp-relay.test.ts comprueba que los dos se comportan igual.
const relay = fileURLToPath(new URL('./mcp-relay-node.mjs', import.meta.url));
const sha256 = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

function codexPayload(png: Buffer, size: number, model = 'gpt-6.2-astra'): CodexGeneratedImagePayload {
  return {
    buffer: png,
    format: 'png',
    width: size,
    height: size,
    hasAlpha: true,
    sha256: sha256(png),
    sizeBytes: png.length,
    model,
    cliVersion: '0.171.0',
    revisedPrompt: null,
    generationId: null,
  };
}

function fakeCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: plain => Buffer.from('enc:' + Buffer.from(plain, 'utf8').toString('base64')),
    decrypt: blob => Buffer.from(blob.toString('utf8').slice('enc:'.length), 'base64').toString('utf8'),
  };
}

function setupEnv(t: TestContext) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-img-deleg-'));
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

const sendJson = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
};

/** Conexión API remota (dataLeavesDevice=true) con fetch simulado: cuenta cada salida de red. */
async function remoteApi(dataRoot: string, png: Buffer) {
  const counter = { calls: 0 };
  const fetchImpl: typeof fetch = async () => {
    counter.calls += 1;
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK', images: [png.toString('base64')] } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const apiConnections = new ApiConnectionService(dataRoot, { cipher: fakeCipher(), fetchImpl, retryBaseMs: 0 });
  const created = await apiConnections.create({ label: 'OpenRouter HTTPS', preset: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' });
  const connectionId = created.connections[0]!.id;
  await apiConnections.setKey({ id: connectionId, apiKey: TEST_KEY });
  await apiConnections.setEnabledModels({ id: connectionId, models: ['google/gemini-2.5-flash-image'] });
  return { apiConnections, connectionId, model: 'google/gemini-2.5-flash-image', counter };
}

/** Conexión API loopback (dataLeavesDevice=false) servida por un servidor HTTP local. */
async function loopbackApi(t: TestContext, dataRoot: string, reply: () => { status: number; body: unknown }) {
  const counter = { calls: 0 };
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      counter.calls += 1;
      const { status, body } = reply();
      sendJson(res, status, body);
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => server.close(() => r())));
  const port = (server.address() as { port: number }).port;
  const apiConnections = new ApiConnectionService(dataRoot, { cipher: fakeCipher(), retryBaseMs: 0 });
  const created = await apiConnections.create({ label: 'Local', preset: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1` });
  const connectionId = created.connections[0]!.id;
  await apiConnections.setKey({ id: connectionId, apiKey: TEST_KEY });
  await apiConnections.setEnabledModels({ id: connectionId, models: ['local-image-1'] });
  return { apiConnections, connectionId, model: 'local-image-1', counter };
}

/** Igual que el host de escritorio: traduce generateImageAuto a metadatos seguros para el broker. */
function brokerGenerate(vs: VisualStudioService, seen?: VisualImageGenerateRequest[]) {
  return async (request: VisualImageGenerateRequest, signal: AbortSignal): Promise<CliGeneratedImage> => {
    signal.throwIfAborted();
    seen?.push(request);
    const result = await vs.generateImageAuto({
      projectId: request.projectId,
      prompt: request.prompt,
      createOnly: true, // igual que el puente de Desktop (apps/desktop/src/main/cli-agent-project.ts)
      ...(request.relativePath !== undefined ? { relativePath: request.relativePath } : {}),
      ...(request.aspectRatio !== undefined ? { aspectRatio: request.aspectRatio } : {}),
      ...(request.size !== undefined ? { size: request.size } : {}),
    });
    return {
      assetId: result.asset.id,
      relativePath: result.relativePath,
      format: result.version.format,
      width: result.version.width,
      height: result.version.height,
      sizeBytes: result.version.sizeBytes,
      sha256: result.version.sha256,
      model: result.model,
      routeUsed: result.routeUsed,
      usesBilledApi: result.usesBilledApi,
    };
  };
}

const isVsError = (code: string, pattern?: RegExp) => (error: unknown) =>
  error instanceof VisualStudioError && error.code === code && (!pattern || pattern.test(error.message));

// ───────────────────────── a) VisualStudioService.generateImageAuto ─────────────────────────

test('generateImageAuto elige por defecto la suscripción de Codex (sin API facturada), guarda PNG real y lo versiona', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const png = createSolidPngBuffer(10, 10, [20, 120, 220, 255]);
  const remote = await remoteApi(dataRoot, createSolidPngBuffer(4, 4, [0, 0, 0, 255]));
  const codexCalls: Array<{ projectRoot: string; prompt: string }> = [];
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    apiConnections: remote.apiConnections,
    checkCodexAvailability: () => true,
    generateCodexImage: async input => { codexCalls.push(input); return codexPayload(png, 10); },
  });

  const result = await vs.generateImageAuto({
    projectId: 'proj-1',
    prompt: 'Portada abstracta en azul',
    relativePath: 'assets/portada.png',
    // Aunque exista una conexión remota con ambos consentimientos, Codex va primero.
    apiPreference: { connectionId: remote.connectionId, model: remote.model, acknowledgeExternalBilling: true },
    allowBilledApiFallback: true,
  });

  assert.equal(result.routeUsed, 'codex-subscription');
  assert.equal(result.usesBilledApi, false);
  assert.equal(result.model, 'gpt-6.2-astra');
  assert.equal(result.status, 'created');
  assert.equal(result.relativePath, 'assets/portada.png');
  assert.equal(result.version.version, 1);
  assert.equal(result.version.sha256, sha256(png));
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'portada.png')), png);
  assert.deepEqual(result.attempts, [{ route: 'codex-subscription', model: 'gpt-6.2-astra', status: 'succeeded', reason: null }]);
  assert.equal(codexCalls.length, 1);
  assert.equal(codexCalls[0]!.projectRoot, projectRoot);
  assert.equal(remote.counter.calls, 0);

  const snapshot = await vs.getSnapshot('proj-1');
  assert.ok(JSON.stringify(snapshot).includes(result.asset.id), 'el activo queda registrado en Estudio Visual');
  assert.ok(!JSON.stringify(result.attempts).includes(TEST_KEY));
});

test('generateImageAuto con createOnly no sobrescribe imágenes existentes y rechaza antes de generar', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const original = createSolidPngBuffer(6, 6, [10, 10, 10, 255]);
  mkdirSync(join(projectRoot, 'assets'), { recursive: true });
  writeFileSync(join(projectRoot, 'assets', 'logo.png'), original);
  writeFileSync(join(projectRoot, 'assets', 'icono.webp'), original);
  let codexCalls = 0;
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    checkCodexAvailability: () => true,
    generateCodexImage: async () => { codexCalls += 1; return codexPayload(createSolidPngBuffer(6, 6, [200, 0, 0, 255]), 6); },
  });
  // Misma ruta, misma base con otra extensión y sin extensión: todas tocarían un archivo existente.
  for (const relativePath of ['assets/logo.png', 'assets/logo.jpg', 'assets/icono', 'assets/icono.png']) {
    await assert.rejects(vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Logo nuevo', relativePath, createOnly: true }),
      isVsError('invalid-input', /Ya existe un archivo/), relativePath);
  }
  assert.equal(codexCalls, 0, 'no se gasta cuota de generación si el destino ya existe');
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'logo.png')), original);
  await assert.rejects(vs.generateImageAuto({ projectId: 'proj-1', prompt: 'x', createOnly: 'si' as never }), isVsError('invalid-input'));

  // Una ruta libre sí se crea; sin createOnly se conserva la semántica de versión del Estudio Visual.
  const created = await vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Logo nuevo', relativePath: 'assets/logo-2.png', createOnly: true });
  assert.equal(created.status, 'created');
  const versioned = await vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Logo nuevo', relativePath: 'assets/logo-2.png' });
  assert.equal(versioned.relativePath, 'assets/logo-2.png');
  assert.equal(codexCalls, 2);
});

test('generateImageAuto falla cerrado sin doble consentimiento para la API remota (cero facturación silenciosa)', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const remote = await remoteApi(dataRoot, createSolidPngBuffer(4, 4, [255, 100, 0, 255]));
  let codexAvailable = false;
  let codexCalls = 0;
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    apiConnections: remote.apiConnections,
    checkCodexAvailability: () => codexAvailable,
    generateCodexImage: async () => { codexCalls += 1; throw new Error('Codex sin sesión: Bearer ' + TEST_KEY); },
  });
  const pref = { connectionId: remote.connectionId, model: remote.model };

  // Codex no disponible y sin preferencia: no hay ruta (ni se elige sola la conexión remota).
  await assert.rejects(vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Diagrama simple' }), isVsError('not-configured'));
  // Solo uno de los dos consentimientos: sigue bloqueado.
  await assert.rejects(vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Diagrama simple',
    apiPreference: { ...pref, acknowledgeExternalBilling: true } }), isVsError('not-configured', /autorización explícita/));
  await assert.rejects(vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Diagrama simple',
    apiPreference: pref, allowBilledApiFallback: true }), isVsError('not-configured', /autorización explícita/));
  assert.equal(codexCalls, 0);

  // Codex disponible pero falla: provider-error, sin tocar la API y sin filtrar la credencial en el mensaje.
  codexAvailable = true;
  await assert.rejects(vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Diagrama simple',
    apiPreference: { ...pref, acknowledgeExternalBilling: true } }), (error: unknown) => {
    assert.ok(isVsError('provider-error')(error));
    assert.ok(!(error as Error).message.includes(TEST_KEY));
    return true;
  });
  assert.equal(codexCalls, 1);
  assert.equal(remote.counter.calls, 0, 'ninguna llamada de red facturable sin doble consentimiento');
  assert.equal(existsSync(join(projectRoot, 'assets')), false);
});

test('generateImageAuto hace respaldo a la API del usuario con ambos consentimientos o a una conexión loopback no facturable', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const apiPng = createSolidPngBuffer(6, 6, [200, 30, 40, 255]);
  const remote = await remoteApi(dataRoot, apiPng);
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    apiConnections: remote.apiConnections,
    checkCodexAvailability: () => true,
    generateCodexImage: async () => { throw new Error('Codex agotó su cuota.'); },
  });

  const billed = await vs.generateImageAuto({
    projectId: 'proj-1',
    prompt: 'Ilustración limpia de molécula',
    relativePath: 'assets/molecula.png',
    apiPreference: { connectionId: remote.connectionId, model: remote.model, acknowledgeExternalBilling: true },
    allowBilledApiFallback: true,
  });
  assert.equal(billed.routeUsed, 'user-api');
  assert.equal(billed.usesBilledApi, true);
  assert.equal(remote.counter.calls, 1);
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'molecula.png')), apiPng);
  assert.deepEqual(billed.attempts.map(a => [a.route, a.status]), [['codex-subscription', 'failed'], ['user-api', 'succeeded']]);

  // Loopback local: sin preferencia ni consentimiento de facturación, porque el tráfico no sale del equipo.
  const env2 = setupEnv(t);
  const localPng = createSolidPngBuffer(8, 8, [10, 200, 90, 255]);
  const local = await loopbackApi(t, env2.dataRoot, () => ({ status: 200, body: { data: [{ b64_json: localPng.toString('base64') }] } }));
  const vsLocal = new VisualStudioService(env2.dataRoot, {
    getProjects: () => [{ id: 'proj-2', name: 'Proyecto Dos', root: env2.projectRoot }],
    apiConnections: local.apiConnections,
    checkCodexAvailability: () => false,
    generateCodexImage: async () => { throw new Error('no debería invocarse'); },
  });
  const viaLocal = await vsLocal.generateImageAuto({ projectId: 'proj-2', prompt: 'Icono minimalista', relativePath: 'assets/icono.png' });
  assert.equal(viaLocal.routeUsed, 'user-api');
  assert.equal(viaLocal.usesBilledApi, false);
  assert.equal(viaLocal.model, local.model);
  assert.equal(local.counter.calls, 1);
  assert.deepEqual(readFileSync(join(env2.projectRoot, 'assets', 'icono.png')), localPng);
  assert.deepEqual(viaLocal.attempts.map(a => [a.route, a.status]), [['codex-subscription', 'skipped'], ['user-api', 'succeeded']]);
});

test('generateImageAuto respeta preferredRoute "user-api" y recurre a la suscripción de Codex si la API falla', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const codexPng = createSolidPngBuffer(9, 9, [90, 90, 250, 255]);
  const local = await loopbackApi(t, dataRoot, () => ({ status: 500, body: { error: { message: 'fallo interno' } } }));
  let codexCalls = 0;
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    apiConnections: local.apiConnections,
    checkCodexAvailability: () => true,
    generateCodexImage: async () => { codexCalls += 1; return codexPayload(codexPng, 9); },
  });

  const result = await vs.generateImageAuto({
    projectId: 'proj-1',
    prompt: 'Banner geométrico',
    relativePath: 'assets/banner.png',
    preferredRoute: 'user-api',
    apiPreference: { connectionId: local.connectionId, model: local.model },
  });
  assert.ok(local.counter.calls >= 1, 'se intentó primero la API elegida');
  assert.equal(codexCalls, 1);
  assert.equal(result.routeUsed, 'codex-subscription');
  assert.equal(result.usesBilledApi, false);
  assert.deepEqual(result.attempts.map(a => [a.route, a.status]), [['user-api', 'failed'], ['codex-subscription', 'succeeded']]);
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'banner.png')), codexPng);

  // preferredRoute "user-api" sin preferencia explícita no adivina la conexión.
  const fallback = await vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Banner geométrico dos', preferredRoute: 'user-api' });
  assert.equal(fallback.routeUsed, 'codex-subscription');
  assert.equal(fallback.attempts[0]!.status, 'skipped');
});

// ───────────────────────── b) Round-trip stdio MCP ↔ broker ─────────────────────────

function rawPost(port: number, headers: Record<string, string>, body: unknown) {
  return new Promise<{ status: number; json: any }>((resolvePost, rejectPost) => {
    const payload = JSON.stringify(body);
    const req = httpRequest({ host: '127.0.0.1', port, path: '/generate-image', method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)), ...headers } }, res => {
      let raw = '';
      res.setEncoding('utf8').on('data', chunk => { raw += chunk; }).on('end', () => {
        try { resolvePost({ status: res.statusCode ?? 0, json: JSON.parse(raw) }); } catch (error) { rejectPost(error); }
      });
    });
    req.once('error', rejectPost);
    req.end(payload);
  });
}

test('MCP stdio ↔ openVisualImageBroker: una sola herramienta, PNG real sin base64, rechazos y límite por turno', { timeout: 30_000 }, async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  let color = 0;
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-mcp', name: 'Proyecto MCP', root: projectRoot }],
    checkCodexAvailability: () => true,
    generateCodexImage: async () => {
      color += 40;
      return codexPayload(createSolidPngBuffer(12, 12, [color, 60, 180, 255]), 12);
    },
  });
  const seen: VisualImageGenerateRequest[] = [];
  const broker = await openVisualImageBroker({ projectId: 'proj-mcp', signal: new AbortController().signal, generate: brokerGenerate(vs, seen) });
  t.after(() => broker.close());
  const port = Number(broker.env.ARCONTE_MCP_PORT);
  assert.match(broker.env.ARCONTE_MCP_TOKEN, /^[A-Za-z0-9_-]{43}$/);

  const child = spawn(process.execPath, [relay], { stdio: 'pipe', env: { ...process.env, ...broker.env }, windowsHide: true });
  const exited = once(child, 'exit');
  const pending = new Map<number, (value: any) => void>();
  let id = 0;
  createInterface({ input: child.stdout }).on('line', line => {
    const value = JSON.parse(line);
    pending.get(value.id)?.(value);
    pending.delete(value.id);
  });
  const send = (method: string, params?: object) => new Promise<any>(resolveSend => {
    pending.set(++id, resolveSend);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (args: object) => (await send('tools/call', { name: 'generate_image', arguments: args })).result;

  try {
    const hello = await send('initialize', { protocolVersion: '2025-03-26' });
    assert.equal(hello.result.serverInfo.name, 'arconte-visual-image');
    const tools = (await send('tools/list')).result.tools;
    assert.deepEqual(tools.map((tool: { name: string }) => tool.name), ['generate_image']);
    assert.deepEqual(tools[0].inputSchema.required, ['prompt']);

    // 1.ª imagen: se guarda en el proyecto y vuelve solo con metadatos verificados.
    const first = await call({ prompt: 'Logotipo minimalista', relativePath: 'assets/logo.png', aspectRatio: '1:1' });
    assert.notEqual(first.isError, true, JSON.stringify(first));
    const image = first.structuredContent;
    assert.deepEqual(Object.keys(image).sort(),
      ['format', 'height', 'model', 'relativePath', 'routeUsed', 'sha256', 'sizeBytes', 'usesBilledApi', 'width']);
    const saved = readFileSync(join(projectRoot, 'assets', 'logo.png'));
    assert.equal(image.relativePath, 'assets/logo.png');
    assert.equal(image.format, 'png');
    assert.equal(image.width, 12);
    assert.equal(image.height, 12);
    assert.equal(image.sizeBytes, saved.length);
    assert.equal(image.sha256, sha256(saved));
    assert.equal(image.routeUsed, 'codex-subscription');
    assert.equal(image.usesBilledApi, false);
    const wire = JSON.stringify(first);
    assert.doesNotMatch(wire, /base64|data:image/i);
    assert.ok(!wire.includes(saved.toString('base64').slice(0, 32)));
    assert.deepEqual(seen[0], { projectId: 'proj-mcp', prompt: 'Logotipo minimalista', relativePath: 'assets/logo.png', aspectRatio: '1:1' });

    // HTTP directo: credencial incorrecta u Origin de navegador → 403 sin generar.
    const wrongAuth = await rawPost(port, { Authorization: 'Bearer ' + WRONG_BRIDGE_AUTH }, { prompt: 'Intruso' });
    assert.equal(wrongAuth.status, 403);
    assert.equal(wrongAuth.json.ok, false);
    const withOrigin = await rawPost(port, { Authorization: 'Bearer ' + broker.env.ARCONTE_MCP_TOKEN, Origin: 'http://evil.example' },
      { prompt: 'Desde navegador' });
    assert.equal(withOrigin.status, 403);
    assert.equal(seen.length, 1);

    // Traversal: rechazado antes de generar y sin consumir cupo.
    const traversal = await call({ prompt: 'Escapar', relativePath: '../fuera.png' });
    assert.equal(traversal.isError, true);
    assert.match(traversal.content[0].text, /relativePath/);
    assert.equal(seen.length, 1);
    assert.equal(existsSync(join(projectRoot, '..', 'fuera.png')), false);

    // Carpetas ocultas o reservadas, nombres cortos 8.3 y flujos alternos: rechazados antes de generar.
    for (const relativePath of ['.git/hooks/pre-commit.png', 'docs/.env.png', 'GIT~1/x.png', 'assets/a.png:flujo', './assets/b.png']) {
      const reserved = await rawPost(port, { Authorization: 'Bearer ' + broker.env.ARCONTE_MCP_TOKEN },
        { prompt: 'Ruta reservada', relativePath });
      assert.equal(reserved.status, 400, relativePath);
    }
    assert.equal(seen.length, 1);
    assert.equal(existsSync(join(projectRoot, '.git', 'hooks', 'pre-commit.png')), false);

    // Hasta 4 imágenes por turno; la 5.ª se rechaza.
    for (let i = 2; i <= MAX_DELEGATED_IMAGES_PER_TURN; i++) {
      const ok = await call({ prompt: `Variación ${i}` });
      assert.notEqual(ok.isError, true, JSON.stringify(ok));
      assert.match(ok.structuredContent.relativePath, /^assets\/generated\/.+\.png$/);
    }
    const fifth = await call({ prompt: 'Variación 5' });
    assert.equal(fifth.isError, true);
    assert.match(fifth.content[0].text, new RegExp(`límite de ${MAX_DELEGATED_IMAGES_PER_TURN} imágenes`));
    assert.equal(seen.length, MAX_DELEGATED_IMAGES_PER_TURN);
    assert.equal(MAX_DELEGATED_IMAGES_PER_TURN, 4);

    const images = broker.generatedImages();
    assert.equal(images.length, 4);
    assert.doesNotMatch(JSON.stringify(images), /base64|data:image/i);
  } finally {
    child.stdin.end();
    await exited;
  }
});

// ───────────────────────── c) CliAgentService + runCliAgent (claude stream-json) ─────────────────────────

test('CliAgentService + runCliAgent: handshake MCP de Claude Code, generate_image durante el turno y generatedImages persistidas sin base64', { timeout: 30_000 }, async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const store = new AcpWorkspaceStore(dataRoot);
  store.state.projects.push({ id: 'proj-cli', name: 'Proyecto CLI', root: projectRoot, createdAt: new Date().toISOString(),
    requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} });
  store.save();

  const png = createSolidPngBuffer(16, 16, [250, 180, 20, 255]);
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-cli', name: 'Proyecto CLI', root: projectRoot }],
    checkCodexAvailability: () => true,
    generateCodexImage: async () => codexPayload(png, 16),
  });

  const bridgeName = 'arconte_images_test01';
  let brokerEnv: { ARCONTE_MCP_PORT: string; ARCONTE_MCP_TOKEN: string } | undefined;
  let bridgeClosed = false;
  const visualImageBridge = async ({ projectId, signal }: { projectId: string; signal: AbortSignal }) => {
    const broker = await openVisualImageBroker({ projectId, signal, generate: brokerGenerate(vs) });
    brokerEnv = { ...broker.env };
    return {
      launch: { name: bridgeName, command: process.execPath, args: [] as [], env: broker.env, check: () => broker.check() },
      generatedImages: () => broker.generatedImages(),
      close: async () => { bridgeClosed = true; await broker.close(); },
    };
  };

  const trace: string[] = [];
  let spawnArgs: string[] = [];
  let setServers: any;
  let userContent = '';
  let toolReply: any;
  const fakeClaude = (_command: string, args: string[]): ChildProcessWithoutNullStreams => {
    spawnArgs = args;
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    const stdout = new PassThrough();
    child.stdout = stdout;
    child.stderr = new PassThrough();
    child.kill = () => { child.emit('close', null); return true; };
    const emit = (value: object) => stdout.write(JSON.stringify(value) + '\n');
    let mcpEnv: Record<string, string> = {};
    let buffered = '';
    const onLine = (msg: any) => {
      if (msg.type === 'control_request') {
        const subtype = msg.request.subtype as string;
        trace.push(subtype);
        let response: object = {};
        if (subtype === 'initialize') response = { commands: [] };
        if (subtype === 'mcp_set_servers') {
          setServers = msg.request.servers;
          mcpEnv = setServers[bridgeName].env;
          response = { added: [bridgeName], removed: [] };
        }
        if (subtype === 'mcp_status') {
          response = { mcpServers: [{ name: bridgeName, status: 'connected', tools: [{ name: 'generate_image' }] }] };
        }
        queueMicrotask(() => emit({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } }));
        return;
      }
      if (msg.type === 'user') {
        trace.push('user');
        userContent = msg.message.content;
        void (async () => {
          // Claude Code invoca generate_image: su servidor MCP hijo llama a /generate-image con la llave del entorno.
          const port = Number(mcpEnv.ARCONTE_MCP_PORT);
          toolReply = await rawPost(port, { Authorization: 'Bearer ' + mcpEnv.ARCONTE_MCP_TOKEN },
            { prompt: 'Mascota del proyecto', relativePath: 'assets/mascota.png', size: '1024x1024' });
          trace.push('generate_image');
          emit({ type: 'system', subtype: 'init', session_id: 'sess-img-1', model: 'claude-opus-5-5' });
          emit({ type: 'assistant', session_id: 'sess-img-1', message: { role: 'assistant', content: [{ type: 'text', text: 'Listo.' }] } });
          stdout.end(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-img-1',
            result: `Imagen guardada en ${toolReply.json.image.relativePath}` }) + '\n');
          await once(stdout, 'end');
          child.emit('close', 0);
        })().catch(error => { trace.push('error:' + (error as Error).message); child.emit('close', 1); });
      }
    };
    child.stdin = new Writable({
      write(chunk, _enc, cb) {
        buffered += chunk.toString('utf8');
        let newline: number;
        while ((newline = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          if (line.trim()) onLine(JSON.parse(line));
        }
        cb();
      },
    });
    return child;
  };

  const service = new CliAgentService({
    dataRoot,
    executableFor: () => process.execPath,
    execute: options => runCliAgent({ ...options, spawnProcess: fakeClaude }),
    visualImageBridge,
  });
  service.run({ projectId: 'proj-cli', provider: 'claude', model: 'claude-opus-5-5', file: '', prompt: 'Diseña la mascota del proyecto' });
  const deadline = Date.now() + 20_000;
  while (['running', 'cancelling'].includes(service.snapshot('proj-cli', 'claude').runs[0]?.status ?? 'running')) {
    if (Date.now() > deadline) assert.fail('el turno no terminó: ' + trace.join(' > '));
    await delay(20);
  }

  // Handshake de control en orden y antes del mensaje del usuario.
  assert.deepEqual(trace, ['initialize', 'mcp_set_servers', 'mcp_status', 'user', 'generate_image']);
  assert.ok(spawnArgs.includes('--input-format') && spawnArgs.includes('--strict-mcp-config'));
  assert.ok(spawnArgs[spawnArgs.indexOf('--allowedTools') + 1]!.split(',').includes(`mcp__${bridgeName}__generate_image`));
  assert.deepEqual(Object.keys(setServers), [bridgeName]);
  assert.equal(setServers[bridgeName].type, 'stdio');
  assert.equal(setServers[bridgeName].command, process.execPath);
  assert.deepEqual(setServers[bridgeName].args, []);
  assert.deepEqual(setServers[bridgeName].env, brokerEnv);
  assert.match(userContent, /Diseña la mascota del proyecto/);
  assert.match(userContent, /generate_image/);
  // La llave del turno solo viaja por entorno: nunca en argumentos ni en el prompt.
  assert.ok(!spawnArgs.join(' ').includes(brokerEnv!.ARCONTE_MCP_TOKEN));
  assert.ok(!userContent.includes(brokerEnv!.ARCONTE_MCP_TOKEN));
  assert.equal(toolReply.status, 200);
  assert.equal(bridgeClosed, true);

  const saved = readFileSync(join(projectRoot, 'assets', 'mascota.png'));
  assert.deepEqual(saved, png);

  const run = service.snapshot('proj-cli', 'claude').runs[0]!;
  assert.equal(run.status, 'completed');
  assert.equal(run.output, 'Imagen guardada en assets/mascota.png');
  assert.equal(run.sessionId, 'sess-img-1');

  const persisted = readCliAgentProjectHistory(join(dataRoot, 'cli-agents', 'project-runs-v1.json'));
  const stored = persisted.find(row => row.id === run.id)!;
  assert.equal(stored.generatedImages?.length, 1);
  const [image] = stored.generatedImages!;
  assert.equal(image!.relativePath, 'assets/mascota.png');
  assert.equal(image!.format, 'png');
  assert.equal(image!.width, 16);
  assert.equal(image!.height, 16);
  assert.equal(image!.sizeBytes, saved.length);
  assert.equal(image!.sha256, sha256(saved));
  assert.equal(image!.routeUsed, 'codex-subscription');
  assert.equal(image!.usesBilledApi, false);
  const rawHistory = readFileSync(join(dataRoot, 'cli-agents', 'project-runs-v1.json'), 'utf8');
  assert.doesNotMatch(rawHistory, /base64|data:image/i);
  assert.ok(!rawHistory.includes(png.toString('base64').slice(0, 32)));
  assert.ok(!rawHistory.includes(brokerEnv!.ARCONTE_MCP_TOKEN));

  await service.close();
});

// Revisión de Codex (gpt-6.1-sol, 3 dic 2026) sobre 7bf53d4: P1 ×2 y P2 ×4.
test('Codex P1 · createOnly no reemplaza por carrera: dos peticiones simultáneas y un archivo creado durante la generación', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const rojo = createSolidPngBuffer(6, 6, [200, 0, 0, 255]);
  const azul = createSolidPngBuffer(6, 6, [0, 0, 200, 255]);
  let calls = 0;
  let onGenerate: (() => void) | undefined;
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    checkCodexAvailability: () => true,
    generateCodexImage: async () => {
      calls += 1;
      await delay(40);
      onGenerate?.();
      return codexPayload(calls === 1 ? rojo : azul, 6);
    },
  });
  // Ambas pasan la comprobación temprana antes de que la primera persista.
  const results = await Promise.allSettled([
    vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Logo A', relativePath: 'assets/carrera.png', createOnly: true }),
    vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Logo B', relativePath: 'assets/carrera.png', createOnly: true }),
  ]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected']);
  assert.match(String((results[1] as PromiseRejectedResult).reason?.message), /Ya existe un archivo/);
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'carrera.png')), rojo, 'la primera imagen no se reemplaza');

  // El usuario crea el archivo mientras el proveedor genera: se conserva el suyo.
  const delUsuario = Buffer.from('contenido del usuario');
  onGenerate = () => writeFileSync(join(projectRoot, 'assets', 'usuario.png'), delUsuario);
  await assert.rejects(
    vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Logo C', relativePath: 'assets/usuario.png', createOnly: true }),
    (error: unknown) => /Ya existe un archivo/.test(String((error as Error).message)));
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'usuario.png')), delUsuario);
});

test('Codex P1 · cancelar detiene la generación en curso y la que espera turno, sin escribir nada', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const seen: Array<AbortSignal | undefined> = [];
  let started!: () => void;
  const firstStarted = new Promise<void>(done => (started = done));
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    checkCodexAvailability: () => true,
    generateCodexImage: async ({ signal }) => {
      seen.push(signal);
      started();
      // Como el proveedor real: el aborto mata la generación.
      await new Promise<void>((_, reject) => {
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return codexPayload(createSolidPngBuffer(6, 6, [1, 2, 3, 255]), 6);
    },
  });
  const controller = new AbortController();
  const first = vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Uno', relativePath: 'assets/uno.png', createOnly: true },
    { signal: controller.signal });
  const queued = vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Dos', relativePath: 'assets/dos.png', createOnly: true },
    { signal: controller.signal });
  await firstStarted;
  controller.abort(new Error('turno cancelado'));
  const settled = await Promise.allSettled([first, queued]);
  assert.deepEqual(settled.map(r => r.status), ['rejected', 'rejected']);
  assert.equal(seen.length, 1, 'la solicitud en cola no llega al proveedor');
  assert.ok(seen[0], 'el proveedor recibe la señal de cancelación');
  assert.equal(existsSync(join(projectRoot, 'assets', 'uno.png')), false);
  assert.equal(existsSync(join(projectRoot, 'assets', 'dos.png')), false);
});

test('Codex P2 · rutas con espacios al borde o punto final no eluden el bloqueo de carpetas ocultas', async t => {
  for (const relativePath of [' .github/imagen.png', '.github /imagen.png', 'assets/ .env/x.png', 'assets./x.png', 'assets/x.png.', 'a/ b.png']) {
    assert.throws(() => parseVisualImageRequest({ prompt: 'x', relativePath }), /relativePath/, JSON.stringify(relativePath));
  }
  assert.equal(parseVisualImageRequest({ prompt: 'x', relativePath: '  assets/ok.png  ' }).relativePath, 'assets/ok.png');

  const { dataRoot, projectRoot } = setupEnv(t);
  let calls = 0;
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    checkCodexAvailability: () => true,
    generateCodexImage: async () => { calls += 1; return codexPayload(createSolidPngBuffer(6, 6, [9, 9, 9, 255]), 6); },
  });
  // La misma prohibición en el servicio, antes de generar y antes de persistir.
  for (const relativePath of [' .github/imagen.png', '.github/workflows/x.png', 'GIT~1/x.png', 'assets/x./y.png']) {
    await assert.rejects(vs.generateImageAuto({ projectId: 'proj-1', prompt: 'x', relativePath, createOnly: true }),
      isVsError('unsafe-source'), relativePath);
  }
  assert.equal(calls, 0);
  assert.equal(existsSync(join(projectRoot, '.github')), false);
});

test('Codex P2 · la ruta de Codex recibe la proporción y el tamaño pedidos', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const prompts: string[] = [];
  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    checkCodexAvailability: () => true,
    generateCodexImage: async ({ prompt }) => { prompts.push(prompt); return codexPayload(createSolidPngBuffer(6, 6, [5, 5, 5, 255]), 6); },
  });
  await vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Cartel vertical', aspectRatio: '9:16', size: '1024x1536', createOnly: true });
  assert.match(prompts[0]!, /Cartel vertical/);
  assert.match(prompts[0]!, /relación de aspecto 9:16/);
  assert.match(prompts[0]!, /1024x1536/);
  await vs.generateImageAuto({ projectId: 'proj-1', prompt: 'Sin formato', createOnly: true });
  assert.equal(prompts[1], 'Sin formato');
});

test('Codex P2 · las imágenes que terminan durante el cierre del puente quedan en el historial del turno', { timeout: 20_000 }, async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const store = new AcpWorkspaceStore(dataRoot);
  store.state.projects.push({ id: 'proj-cli', name: 'Proyecto CLI', root: projectRoot, createdAt: new Date().toISOString(),
    requestedModel: null, confirmedModel: null, agentVersion: null, executablePath: null, preferences: {} });
  store.save();
  const late: CliGeneratedImage = { assetId: 'asset-tarde', relativePath: 'assets/tarde.png', format: 'png', width: 8, height: 8,
    sizeBytes: 120, sha256: 'c'.repeat(64), model: 'simulado', routeUsed: 'codex-subscription', usesBilledApi: false };
  const images: CliGeneratedImage[] = [];
  const service = new CliAgentService({
    dataRoot,
    executableFor: () => process.execPath,
    execute: async () => ({ status: 'completed', output: 'ok', message: 'ok', sessionId: null }),
    visualImageBridge: async () => ({
      launch: { name: 'arconte_images_tarde1', command: process.execPath, args: [] as [], env: {}, check: async () => {} },
      generatedImages: () => images.map(image => ({ ...image })),
      // La generación pendiente termina mientras se cierra el puente.
      close: async () => { await delay(30); images.push(late); },
    }) as never,
  });
  service.run({ projectId: 'proj-cli', provider: 'claude', model: 'claude-opus-5-5', file: '', prompt: 'Haz una imagen' });
  const deadline = Date.now() + 15_000;
  while (['running', 'cancelling'].includes(service.snapshot('proj-cli', 'claude').runs[0]?.status ?? 'running')) {
    if (Date.now() > deadline) assert.fail('el turno no terminó');
    await delay(20);
  }
  const run = service.snapshot('proj-cli', 'claude').runs[0]!;
  assert.deepEqual(run.generatedImages?.map(image => image.relativePath), ['assets/tarde.png']);

  // En el Chat directo y los estudios Claude solo puede enviar texto, incluso con el puente instalado.
  service.run({ projectId: 'proj-cli', provider: 'claude', model: 'claude-opus-5-5', file: '', prompt: 'Solo texto',
    readOnly: true, textOnly: true, continueSession: false });
  while (service.hasActiveWork) {
    if (Date.now() > deadline) assert.fail('el turno de texto no terminó');
    await delay(20);
  }
  const reply = service.snapshot('proj-cli', 'claude').runs[0]!;
  assert.equal(reply.prompt, 'Solo texto');
  assert.equal(reply.status, 'completed');
  assert.equal(images.length, 1);
  assert.equal(reply.generatedImages?.length ?? 0, 0);
});

test('Codex P2 · si el MCP de imágenes falla antes del envío, el turno sigue como texto; si cambia la cuenta, falla cerrado', { timeout: 20_000 }, async t => {
  const { projectRoot } = setupEnv(t);
  const launch = { name: 'arconte_images_caido1', command: process.execPath, args: [] as [],
    env: { ARCONTE_MCP_PORT: '1', ARCONTE_MCP_TOKEN: 'x' }, check: async () => {} };
  const fakeClaude = (log: Array<{ args: string[]; stdin: string }>, mcpConnects = false) => (_command: string, args: string[]): ChildProcessWithoutNullStreams => {
    const entry = { args, stdin: '' };
    log.push(entry);
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    const stdout = new PassThrough();
    child.stdout = stdout;
    child.stderr = new PassThrough();
    child.kill = () => { queueMicrotask(() => child.emit('close', null)); return true; };
    const streaming = args.includes('--input-format');
    let buffered = '';
    child.stdin = new Writable({
      write(chunk, _enc, cb) {
        buffered += chunk.toString('utf8');
        entry.stdin += chunk.toString('utf8');
        let newline: number;
        while (streaming && (newline = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          const msg = JSON.parse(line);
          if (msg.type !== 'control_request') continue;
          const subtype = msg.request.subtype as string;
          // Por defecto el servidor MCP no llega a conectarse.
          const response = subtype === 'mcp_status'
            ? { mcpServers: [mcpConnects ? { name: launch.name, status: 'connected', tools: [{ name: 'generate_image' }] }
              : { name: launch.name, status: 'failed', tools: [] }] }
            : {};
          queueMicrotask(() => stdout.write(JSON.stringify({ type: 'control_response',
            response: { subtype: 'success', request_id: msg.request_id, response } }) + '\n'));
        }
        cb();
      },
      final(cb) {
        if (!streaming) {
          stdout.end(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-texto-1', result: 'Respuesta de texto' }));
          void once(stdout, 'end').then(() => child.emit('close', 0));
        }
        cb();
      },
    });
    return child;
  };

  const log: Array<{ args: string[]; stdin: string }> = [];
  const result = await runCliAgent({ provider: 'claude', executable: process.execPath, cwd: projectRoot, model: 'claude-opus-5-5',
    prompt: 'Pregunta sin imágenes', readOnly: true, sessionId: null, visualImageMcp: launch, spawnProcess: fakeClaude(log),
    signal: new AbortController().signal });
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.output, 'Respuesta de texto');
  assert.equal(log.length, 2, 'un intento con MCP y un respaldo de texto');
  assert.ok(log[0]!.args.includes('--input-format'));
  assert.ok(!log[1]!.args.includes('--input-format'));
  assert.ok(!log[1]!.args.join(',').includes(launch.name), 'el respaldo no autoriza la herramienta de imágenes');
  assert.match(log[1]!.stdin, /Pregunta sin imágenes/);
  assert.doesNotMatch(log[1]!.stdin, /generate_image/);

  // Cambio de cuenta entre la autorización y el envío: sin respaldo.
  const accountLog: Array<{ args: string[]; stdin: string }> = [];
  let verifications = 0;
  const changed = await runCliAgent({ provider: 'claude', executable: process.execPath, cwd: projectRoot, model: 'claude-opus-5-5',
    prompt: 'Pregunta', readOnly: true, sessionId: null, visualImageMcp: launch, spawnProcess: fakeClaude(accountLog, true),
    verifyClaudeAuth: async () => ({ key: (verifications++ < 2 ? 'cuenta-a' : 'cuenta-b') }) as never,
    authorizeDispatch: async () => () => {},
    signal: new AbortController().signal });
  assert.equal(changed.status, 'failed');
  assert.equal(accountLog.length, 1, 'un cambio de cuenta no se reintenta');

  // El verificador falla tras la autorización (sesión cerrada, llave de API, tiempo agotado): tampoco hay respaldo.
  const verifierLog: Array<{ args: string[]; stdin: string }> = [];
  let checks = 0;
  const verifierFailed = await runCliAgent({ provider: 'claude', executable: process.execPath, cwd: projectRoot, model: 'claude-opus-5-5',
    prompt: 'Pregunta', readOnly: true, sessionId: null, visualImageMcp: launch, spawnProcess: fakeClaude(verifierLog, true),
    verifyClaudeAuth: async () => { if (checks++ >= 2) throw new Error('auth status agotado'); return { key: 'cuenta-a' } as never; },
    authorizeDispatch: async () => () => {},
    signal: new AbortController().signal });
  assert.equal(verifierFailed.status, 'failed');
  assert.equal(verifierLog.length, 1, 'un verificador que falla no cae al respaldo de texto');

  // El permiso falla en la comprobación previa al envío visual: falla cerrado sin segundo proceso,
  // aunque una comprobación posterior lo diera por bueno (no se depende de la del camino de texto).
  const permitLog: Array<{ args: string[]; stdin: string }> = [];
  const permitFailed = await runCliAgent({ provider: 'claude', executable: process.execPath, cwd: projectRoot, model: 'claude-opus-5-5',
    prompt: 'Pregunta', readOnly: true, sessionId: null, visualImageMcp: launch, spawnProcess: fakeClaude(permitLog, true),
    verifyClaudeAuth: async () => ({ key: 'cuenta-a' }) as never,
    authorizeDispatch: async () => {
      let calls = 0;
      return () => { if (++calls === 2) throw new Error('permiso vencido'); };
    },
    signal: new AbortController().signal });
  assert.equal(permitFailed.status, 'failed');
  assert.equal(permitLog.length, 1, 'un permiso vencido no cae al respaldo de texto');
  assert.ok(!permitLog[0]!.stdin.includes('Pregunta'), 'nada se envió con el permiso vencido');
});
