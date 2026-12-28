import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { deflateSync } from 'node:zlib';
import { validateGenerateApiImageIpcInput } from '../../apps/desktop/src/main/governance/visual-studio-validation.ts';
import { VisualStudioError } from '../../packages/contracts/src/visual-studio.ts';
import { ApiConnectionService, type SecretCipher } from '../../packages/core/src/api-connection-service.ts';
import { VisualStudioService } from '../../packages/core/src/visual-studio-service.ts';

const TEST_KEY = ['test', 'img-', 'api-', 'centinela', '0123456789abcdef'].join('');
const ALT_KEY = ['test', 'img-', 'alt-', 'centinela', 'fedcba9876543210'].join('');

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

function createSolidPngBuffer(width: number, height: number, rgba: readonly [number, number, number, number]): Buffer {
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
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createMinimalJpegBuffer(width: number, height: number): Buffer {
  const sof0 = Buffer.alloc(11);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(9, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 3;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof0, Buffer.from([0xff, 0xd9])]);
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
  const base = mkdtempSync(join(root, 'arconte-api-img-'));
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

interface RecordedReq { url: string; method: string; auth: string | null; body: Record<string, unknown> | null }

async function startMockServer(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse, parsed: Record<string, unknown> | null, calls: RecordedReq[]) => void,
) {
  const calls: RecordedReq[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      calls.push({ url: req.url ?? '', method: req.method ?? '', auth: req.headers.authorization ?? null, body: parsed });
      handler(req, res, parsed, calls);
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => server.close(() => r())));
  const port = (server.address() as { port: number }).port;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, calls };
}

const sendJson = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
};

test('OpenRouter multimodal (openrouter-chat): genera PNG real, guarda atómicamente y versiona v1 -> v2', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const png1 = createSolidPngBuffer(8, 8, [10, 20, 200, 255]);
  const png2 = createSolidPngBuffer(12, 12, [200, 30, 40, 255]);
  let step = 0;

  const mock = await startMockServer(t, (req, res, parsed) => {
    if (req.url?.endsWith('/chat/completions')) {
      step += 1;
      const img = step === 1 ? png1 : png2;
      assert.deepEqual(parsed?.modalities, ['image', 'text']);
      assert.deepEqual(parsed?.image_config, { aspect_ratio: '16:9' });
      sendJson(res, 200, {
        model: 'google/gemini-2.5-flash-image',
        choices: [
          {
            message: {
              role: 'assistant',
              content: `Imagen generada v${step}`,
              images: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${img.toString('base64')}` } }],
            },
          },
        ],
        usage: { prompt_tokens: 15, completion_tokens: 100, total_tokens: 115 },
      });
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  });

  const apiConnections = new ApiConnectionService(dataRoot, { cipher: fakeCipher(), retryBaseMs: 0 });
  const created = await apiConnections.create({ label: 'OpenRouter Local', preset: 'openrouter', baseUrl: mock.baseUrl });
  const connId = created.connections[0]!.id;
  await apiConnections.setKey({ id: connId, apiKey: TEST_KEY });
  await apiConnections.setEnabledModels({ id: connId, models: ['google/gemini-2.5-flash-image'] });

  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    apiConnections,
    now: () => new Date('2026-12-03T12:00:00.000Z'),
  });

  const r1 = await vs.generateImageViaApi({
    projectId: 'proj-1',
    connectionId: connId,
    model: 'google/gemini-2.5-flash-image',
    prompt: 'Diagrama limpio de arquitectura',
    relativePath: 'assets/portada.png',
    aspectRatio: '16:9',
  });
  assert.equal(r1.status, 'created');
  assert.equal(r1.protocolUsed, 'openrouter-chat');
  assert.equal(r1.relativePath, 'assets/portada.png');
  assert.equal(r1.version.version, 1);
  assert.equal(r1.version.sha256, sha256(png1));
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'portada.png')), png1);

  const r2 = await vs.generateImageViaApi({
    projectId: 'proj-1',
    connectionId: connId,
    model: 'google/gemini-2.5-flash-image',
    prompt: 'Diagrama actualizado v2',
    relativePath: 'assets/portada.png',
    aspectRatio: '16:9',
  });
  assert.equal(r2.status, 'new-version');
  assert.equal(r2.version.version, 2);
  assert.equal(r2.version.parentVersion, 1);
  assert.equal(r2.version.parentSha256, sha256(png1));
  assert.equal(r2.version.sha256, sha256(png2));
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'portada.png')), png2);
});

test('OpenAI-compatible (/images/generations): soporta response_format y reintento sin response_format ante 400', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const png = createSolidPngBuffer(6, 6, [40, 180, 90, 255]);
  const jpeg = createMinimalJpegBuffer(10, 14);
  let mode: 'direct' | 'retry-400' = 'direct';

  const mock = await startMockServer(t, (req, res, parsed) => {
    if (req.url?.endsWith('/images/generations')) {
      if (mode === 'direct') {
        assert.equal(parsed?.response_format, 'b64_json');
        assert.equal(parsed?.size, '1024x1024');
        sendJson(res, 200, {
          data: [{ b64_json: png.toString('base64'), revised_prompt: 'Refined prompt' }],
        });
        return;
      }
      if (parsed?.response_format !== undefined) {
        sendJson(res, 400, { error: { message: 'Unknown parameter: response_format' } });
        return;
      }
      sendJson(res, 200, {
        data: [{ b64_json: jpeg.toString('base64') }],
      });
      return;
    }
    sendJson(res, 404, {});
  });

  const apiConnections = new ApiConnectionService(dataRoot, { cipher: fakeCipher(), retryBaseMs: 0 });
  const created = await apiConnections.create({ label: 'OpenAI Compat', preset: 'openai-compatible', baseUrl: mock.baseUrl });
  const connId = created.connections[0]!.id;
  await apiConnections.setKey({ id: connId, apiKey: TEST_KEY });
  await apiConnections.setEnabledModels({ id: connId, models: ['gpt-image-1'] });

  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    apiConnections,
    now: () => new Date('2026-12-03T12:05:00.000Z'),
  });

  const res1 = await vs.generateImageViaApi({
    projectId: 'proj-1',
    connectionId: connId,
    model: 'gpt-image-1',
    prompt: 'Icono minimalista',
    size: '1024x1024',
  });
  assert.equal(res1.protocolUsed, 'openai-images');
  assert.equal(res1.asset.format, 'png');
  assert.equal(res1.revisedPrompt, 'Refined prompt');
  assert.ok(existsSync(join(projectRoot, res1.relativePath)));

  mode = 'retry-400';
  const res2 = await vs.generateImageViaApi({
    projectId: 'proj-1',
    connectionId: connId,
    model: 'gpt-image-1',
    prompt: 'Foto en JPEG aunque pedí .png',
    relativePath: 'assets/mismatch.png',
  });
  // Ajusta extensión al formato binario real (JPEG -> .jpg)
  assert.equal(res2.asset.format, 'jpeg');
  assert.equal(res2.relativePath, 'assets/mismatch.jpg');
  assert.deepEqual(readFileSync(join(projectRoot, 'assets', 'mismatch.jpg')), jpeg);
});

test('Seguridad fail-closed: anti-SSRF URL, bytes corruptos, rutas fuera del proyecto, modelo deshabilitado y cambio de llave', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  let replyMode: 'url' | 'corrupt' = 'url';

  const mock = await startMockServer(t, (_req, res) => {
    if (replyMode === 'url') {
      sendJson(res, 200, { data: [{ url: 'https://example.com/evil.png' }] });
    } else {
      sendJson(res, 200, { data: [{ b64_json: Buffer.from('esto no es un png', 'utf8').toString('base64') }] });
    }
  });

  const apiConnections = new ApiConnectionService(dataRoot, { cipher: fakeCipher(), retryBaseMs: 0 });
  const created = await apiConnections.create({ label: 'Local', preset: 'openai-compatible', baseUrl: mock.baseUrl });
  const connId = created.connections[0]!.id;
  await apiConnections.setKey({ id: connId, apiKey: TEST_KEY });
  await apiConnections.setEnabledModels({ id: connId, models: ['gpt-image-1'] });

  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    apiConnections,
  });

  await assert.rejects(
    () => vs.generateImageViaApi({ projectId: 'proj-1', connectionId: connId, model: 'gpt-image-1', prompt: 'URL' }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'provider-error' && /no descarga URLs externas/i.test(err.message),
  );

  replyMode = 'corrupt';
  await assert.rejects(
    () => vs.generateImageViaApi({ projectId: 'proj-1', connectionId: connId, model: 'gpt-image-1', prompt: 'Corrupt' }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'provider-error',
  );

  await assert.rejects(
    () =>
      vs.generateImageViaApi({
        projectId: 'proj-1',
        connectionId: connId,
        model: 'gpt-image-1',
        prompt: 'Escape',
        relativePath: '../escape.png',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );

  await assert.rejects(
    () =>
      vs.generateImageViaApi({
        projectId: 'proj-1',
        connectionId: connId,
        model: 'modelo-no-habilitado',
        prompt: 'Bloqueado',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );

  const seal = apiConnections.seal(connId)!;
  await apiConnections.setKey({ id: connId, apiKey: ALT_KEY });
  await assert.rejects(
    () =>
      apiConnections.generateImage({
        connectionId: connId,
        model: 'gpt-image-1',
        prompt: 'Sello inválido',
        expected: { host: seal.host, accountKey: seal.accountKey },
      }),
    /destination-changed/,
  );
});

test('Conexión remota (dataLeavesDevice=true): exige acknowledgeExternalBilling, filtra privacidad saliente y permite tras confirmar', async t => {
  const { dataRoot, projectRoot } = setupEnv(t);
  const png = createSolidPngBuffer(4, 4, [255, 100, 0, 255]);
  let fetchCalled = 0;

  const mockFetch: typeof fetch = async () => {
    fetchCalled += 1;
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
  await apiConnections.setKey({ id: connId, apiKey: TEST_KEY });
  await apiConnections.setEnabledModels({ id: connId, models: ['google/gemini-2.5-flash-image'] });

  const vs = new VisualStudioService(dataRoot, {
    getProjects: () => [{ id: 'proj-1', name: 'Proyecto Uno', root: projectRoot }],
    apiConnections,
  });

  // 1. Sin confirmación de facturación externa -> bloqueado antes de red
  await assert.rejects(
    () =>
      vs.generateImageViaApi({
        projectId: 'proj-1',
        connectionId: connId,
        model: 'google/gemini-2.5-flash-image',
        prompt: 'Ilustración científica',
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input' && /confirmar explícitamente/i.test(err.message),
  );
  assert.equal(fetchCalled, 0);

  // 2. Con correo/credencial en prompt -> bloqueado por outbound-privacy antes de red
  await assert.rejects(
    () =>
      vs.generateImageViaApi({
        projectId: 'proj-1',
        connectionId: connId,
        model: 'google/gemini-2.5-flash-image',
        prompt: 'Pon el correo privado persona@ejemplo.com en el dibujo',
        acknowledgeExternalBilling: true,
      }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source' && /outbound-private-data/.test(err.message),
  );
  assert.equal(fetchCalled, 0);

  // 3. Con confirmación y prompt limpio -> llama al proveedor y guarda
  const result = await vs.generateImageViaApi({
    projectId: 'proj-1',
    connectionId: connId,
    model: 'google/gemini-2.5-flash-image',
    prompt: 'Ilustración limpia de molécula',
    acknowledgeExternalBilling: true,
  });
  assert.equal(fetchCalled, 1);
  assert.equal(result.dataLeavesDevice, true);
  assert.equal(result.host, 'openrouter.ai');
  assert.equal(result.version.sha256, sha256(png));
});

test('Validación IPC fail-closed: rechaza projectRoot, apiKey, campos extra y prototipos no planos', () => {
  const valid = validateGenerateApiImageIpcInput({
    projectId: 'p1',
    connectionId: 'conn-0123456789ab',
    model: 'gpt-image-1',
    prompt: 'Un diagrama',
    acknowledgeExternalBilling: true,
  });
  assert.equal(valid.projectId, 'p1');

  assert.throws(
    () => validateGenerateApiImageIpcInput({ projectId: 'p1', connectionId: 'c1', model: 'm', prompt: 'x', projectRoot: 'C:\\tmp' }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );
  assert.throws(
    () => validateGenerateApiImageIpcInput({ projectId: 'p1', connectionId: 'c1', model: 'm', prompt: 'x', apiKey: 'secret' }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'unsafe-source',
  );
  assert.throws(
    () => validateGenerateApiImageIpcInput({ projectId: 'p1', connectionId: 'c1', model: 'm', prompt: 'x', extra: 1 }),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );
  class CustomPayload { projectId = 'p1'; connectionId = 'c1'; model = 'm'; prompt = 'x'; }
  assert.throws(
    () => validateGenerateApiImageIpcInput(new CustomPayload()),
    (err: unknown) => err instanceof VisualStudioError && err.code === 'invalid-input',
  );
});
