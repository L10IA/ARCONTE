import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SecretCipher } from '../../packages/core/src/api-connection-service.ts';
import { LienzoConnectorVault } from '../../packages/core/src/lienzo-connectors-vault.ts';
import { importFigmaFrame } from '../../packages/core/src/lienzo-import-connectors.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';
import { lienzoLimits, type LienzoDocument } from '../../packages/contracts/src/lienzo.ts';
import { createLienzoHandler } from '../../apps/desktop/src/main/governance/lienzo-handler.ts';
import { saveProjectAssetByContent } from '../../apps/desktop/src/main/governance/lienzo-connector-assets.ts';

const credential = ['synthetic', 'credential', 'example'].join('-');
const transform = (value: Buffer): Buffer => Buffer.from(value.map(b => b ^ 0xa5));
const cipher: SecretCipher = { isAvailable: () => true, encrypt: value => transform(Buffer.from(value, 'utf8')), decrypt: blob => transform(blob).toString('utf8') };
const consent = { confirmed: true as const, estimatedCostLabel: 'Hasta 2 créditos', userConfirmedAt: '2026-12-07T12:00:00Z' };
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const audio = Buffer.from('audio sintético de prueba');
const alignment = {
  characters: ['H', 'o', 'l', 'a', ' ', 'm', 'u', 'n', 'd', 'o'],
  character_start_times_seconds: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9],
  character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
};

/** Sustituye la red global durante la prueba y cuenta las llamadas al proveedor. */
async function withProviderStub<T>(run: (calls: () => number) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  let count = 0;
  globalThis.fetch = (async (url: Parameters<typeof fetch>[0]) => {
    count++;
    if (String(url).includes('with-timestamps')) return Response.json({ audio_base64: audio.toString('base64'), alignment });
    return new Response(audio, { headers: { 'content-type': 'audio/mpeg' } });
  }) as typeof fetch;
  try {
    return await run(() => count);
  } finally {
    globalThis.fetch = original;
  }
}

function setup(options: { projectRoot?: string | null } = {}) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-rev-lienzo-'));
  const projectRoot = options.projectRoot === undefined ? mkdtempSync(join(tmpdir(), 'arconte-rev-proyecto-')) : options.projectRoot;
  const service = new LienzoService(dataRoot);
  const vault = new LienzoConnectorVault(dataRoot, cipher);
  vault.setSecret({ provider: 'elevenlabs', authMode: 'api-key', secret: credential });
  const handle = createLienzoHandler(service, () => ['proj-1'], vault, { getProjectRoot: id => (id === 'proj-1' ? projectRoot : null) });
  const cleanup = () => {
    rmSync(dataRoot, { recursive: true, force: true });
    if (projectRoot) rmSync(projectRoot, { recursive: true, force: true });
  };
  return { service, handle, projectRoot, cleanup };
}

test('revisión LIENZO: el audio de ElevenLabs queda guardado en el proyecto y el clip apunta al archivo', async () => {
  const { service, handle, projectRoot, cleanup } = setup();
  try {
    const doc = await service.createDocument({ projectId: 'proj-1', name: 'Voz' });
    await withProviderStub(async calls => {
      const result = (await handle('synthesizeElevenLabsSpeech', {
        projectId: 'proj-1', documentId: doc.id, voiceId: 'voice1', text: 'Hola mundo', consent,
      })) as { document: LienzoDocument; sha256: string; assetRelativePath: string; subtitleCount: number };
      assert.equal(calls(), 1);
      assert.equal(result.sha256, sha(audio));
      assert.equal(result.assetRelativePath, `assets/lienzo/audio/${sha(audio)}.mp3`);
      assert.equal(result.subtitleCount, 2);
      assert.deepEqual(readFileSync(join(projectRoot!, result.assetRelativePath)), audio);
      const clip = result.document.clips.find(item => item.assetSha256 === sha(audio));
      assert.equal(clip?.assetRelativePath, result.assetRelativePath);

      // Un efecto con el mismo contenido reutiliza el archivo en vez de fallar o duplicarlo.
      const sfx = (await handle('generateElevenLabsSfx', {
        projectId: 'proj-1', documentId: doc.id, text: 'Viento suave', durationSec: 3, consent,
      })) as { document: LienzoDocument; assetRelativePath: string };
      assert.equal(sfx.assetRelativePath, result.assetRelativePath);
      assert.equal(sfx.document.clips.filter(item => item.assetRelativePath === result.assetRelativePath).length, 2);
    });
  } finally {
    cleanup();
  }
});

test('revisión LIENZO: lo que fallaría en local se rechaza antes de la llamada de pago', async () => {
  // Proyecto sin carpeta: no hay dónde guardar el audio.
  const noFolder = setup({ projectRoot: null });
  try {
    const doc = await noFolder.service.createDocument({ projectId: 'proj-1', name: 'Voz' });
    await withProviderStub(async calls => {
      await assert.rejects(
        noFolder.handle('synthesizeElevenLabsSpeech', { projectId: 'proj-1', documentId: doc.id, voiceId: 'voice1', text: 'Hola mundo', consent }),
        /carpeta local/,
      );
      assert.equal(calls(), 0);
    });
  } finally {
    noFolder.cleanup();
  }

  const full = setup();
  try {
    const doc = await full.service.createDocument({ projectId: 'proj-1', name: 'Lleno' });
    const room = lienzoLimits.maxTracksPerDocument - doc.tracks.length;
    await full.service.applyOperations({
      projectId: 'proj-1', documentId: doc.id, actor: 'user',
      operations: Array.from({ length: room }, (_, index) => ({ type: 'add-track' as const, track: { kind: 'audio' as const, name: `Pista ${index}` } })),
    });
    await withProviderStub(async calls => {
      // Documento sin espacio para más pistas.
      await assert.rejects(
        full.handle('generateElevenLabsSfx', { projectId: 'proj-1', documentId: doc.id, text: 'Viento suave', durationSec: 3, consent }),
        /máximo de pistas/,
      );
      // Documento que no existe.
      await assert.rejects(
        full.handle('generateElevenLabsSfx', { projectId: 'proj-1', documentId: 'no-existe', text: 'Viento suave', durationSec: 3, consent }),
      );
      // Carpeta de destino ocupada por un archivo: no se puede crear.
      mkdirSync(join(full.projectRoot!, 'assets'), { recursive: true });
      writeFileSync(join(full.projectRoot!, 'assets', 'lienzo'), 'ocupado');
      const other = await full.service.createDocument({ projectId: 'proj-1', name: 'Otro' });
      await assert.rejects(
        full.handle('generateElevenLabsSfx', { projectId: 'proj-1', documentId: other.id, text: 'Viento suave', durationSec: 3, consent }),
        /No se puede escribir/,
      );
      assert.equal(calls(), 0);
    });
  } finally {
    full.cleanup();
  }
});

test('revisión LIENZO: sin almacén de archivos no se gasta', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-rev-lienzo-'));
  try {
    const service = new LienzoService(dataRoot);
    const vault = new LienzoConnectorVault(dataRoot, cipher);
    vault.setSecret({ provider: 'elevenlabs', authMode: 'api-key', secret: credential });
    const handle = createLienzoHandler(service, () => ['proj-1'], vault);
    const doc = await service.createDocument({ projectId: 'proj-1', name: 'Voz' });
    await withProviderStub(async calls => {
      await assert.rejects(handle('generateElevenLabsSfx', { projectId: 'proj-1', documentId: doc.id, text: 'Viento suave', durationSec: 3, consent }), /carpeta local/);
      assert.equal(calls(), 0);
    });
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('revisión LIENZO: Figma acepta el identificador de la URL (12-34) y entrega la ruta donde guardar', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
  const asked: string[] = [];
  const fetchImpl = (async (url: Parameters<typeof fetch>[0]) => {
    asked.push(String(url));
    if (String(url).includes('/v1/files/')) return Response.json({ nodes: { '12:34': { document: { name: 'Portada', absoluteBoundingBox: { width: 400, height: 300 } } } } });
    return Response.json({ images: { '12:34': 'https://s3-alpha.figma.com/render-1.png' } });
  }) as typeof fetch;
  const result = await importFigmaFrame({
    fileKey: 'FILEKEY1', nodeId: '12-34', auth: { mode: 'pat', token: credential }, fetchImpl,
    lookupImpl: async () => [{ address: '52.218.204.10', family: 4 }],
    transferImpl: async () => ({ statusCode: 200, contentType: 'image/png', bytes: png }),
  });
  assert.equal(result.frameName, 'Portada');
  assert.equal(result.width, 400);
  assert.ok(asked.every(url => url.includes(encodeURIComponent('12:34'))));
  assert.equal(result.assetRelativePath, `assets/lienzo/connectors/figma/${result.asset.sha256}.png`);
  const node = result.operations.find(operation => operation.type === 'add-node');
  assert.equal(node?.type === 'add-node' ? node.node.imageRelativePath : null, result.assetRelativePath);
});

test('revisión LIENZO: el guardado por contenido no sobrescribe ni sale del proyecto', () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-rev-assets-'));
  try {
    const first = Buffer.from('uno');
    saveProjectAssetByContent(root, 'assets/lienzo/audio/a.mp3', first, sha(first));
    saveProjectAssetByContent(root, 'assets/lienzo/audio/a.mp3', first, sha(first));
    assert.deepEqual(readFileSync(join(root, 'assets/lienzo/audio/a.mp3')), first);
    const second = Buffer.from('dos');
    assert.throws(() => saveProjectAssetByContent(root, 'assets/lienzo/audio/a.mp3', second, sha(second)));
    assert.deepEqual(readFileSync(join(root, 'assets/lienzo/audio/a.mp3')), first);
    for (const bad of ['../fuera.mp3', 'assets/../../fuera.mp3', '/absoluta.mp3', 'C:/absoluta.mp3', 'assets//doble.mp3', 'assets\\barra.mp3']) {
      assert.throws(() => saveProjectAssetByContent(root, bad, first, sha(first)), /no admitida/);
    }
    assert.equal(existsSync(join(root, '..', 'fuera.mp3')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('revisión LIENZO: cancelar OAuth libera a quien esperaba el código', async () => {
  const { startOneShotOAuthLoopback } = await import('../../packages/core/src/lienzo-oauth-pkce.ts');
  const loopback = await startOneShotOAuthLoopback({ expectedState: 'estado-de-prueba', timeoutMs: 10_000 });
  const waiting = loopback.waitForCode();
  await loopback.close();
  await assert.rejects(waiting, /canceló/);
  // Cerrar dos veces o cerrar sin que nadie espere no produce errores sin atender.
  await loopback.close();
  const idle = await startOneShotOAuthLoopback({ expectedState: 'otro-estado', timeoutMs: 10_000 });
  await idle.close();
});

test('revisión LIENZO: dos aperturas simultáneas de MCP en vivo comparten una sola sesión', async () => {
  const { createLienzoLiveMcpManager } = await import('../../apps/desktop/src/main/governance/lienzo-mcp-session.ts');
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-rev-mcp-'));
  const manager = createLienzoLiveMcpManager(new LienzoService(dataRoot), () => 'puente-inexistente.mjs');
  try {
    const [first, second] = await Promise.all([
      manager.startSession({ projectId: 'proj-1', actor: 'codex' }),
      manager.startSession({ projectId: 'proj-1', actor: 'codex' }),
    ]);
    assert.equal(first.sessionId, second.sessionId);
    assert.equal(manager.listActiveSessions('proj-1').length, 1);
    const other = await manager.startSession({ projectId: 'proj-1', actor: 'claude-code' });
    assert.notEqual(other.sessionId, first.sessionId);
    assert.equal(manager.listActiveSessions().length, 2);
  } finally {
    await manager.closeAll();
    rmSync(dataRoot, { recursive: true, force: true });
  }
  assert.equal(manager.listActiveSessions().length, 0);
});

test('revisión LIENZO: el retoque acota las dimensiones del archivo antes de reservar memoria', async () => {
  const { createLienzoRetouchRunner } = await import('../../apps/desktop/src/main/governance/lienzo-retouch-ipc.ts');
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-rev-retoque-'));
  const projectRoot = mkdtempSync(join(tmpdir(), 'arconte-rev-retoque-proyecto-'));
  try {
    // Cabecera PNG que declara 60000 × 60000 píxeles (14 GB en RGBA) en un archivo de pocos bytes.
    const header = Buffer.alloc(33);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(header, 0);
    header.writeUInt32BE(13, 8); header.write('IHDR', 12, 'ascii');
    header.writeUInt32BE(60000, 16); header.writeUInt32BE(60000, 20);
    header[24] = 8; header[25] = 6;
    const huge = Buffer.concat([header, Buffer.alloc(32)]);
    mkdirSync(join(projectRoot, 'assets', 'lienzo'), { recursive: true });
    writeFileSync(join(projectRoot, 'assets', 'lienzo', 'enorme.png'), huge);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]);
    writeFileSync(join(projectRoot, 'assets', 'lienzo', 'foto.jpg'), jpeg);

    const service = new LienzoService(dataRoot);
    const doc = await service.createDocument({ projectId: 'proj-1', name: 'Retoque' });
    const withNodes = await service.applyOperations({
      projectId: 'proj-1', documentId: doc.id, actor: 'user',
      operations: [
        { type: 'add-node', node: { id: 'img-enorme', frameId: null, kind: 'image', x: 0, y: 0, width: 100, height: 100, name: 'Enorme', imageRelativePath: 'assets/lienzo/enorme.png', imageSha256: sha(huge) } },
        { type: 'add-node', node: { id: 'img-jpeg', frameId: null, kind: 'image', x: 0, y: 0, width: 100, height: 100, name: 'Foto', imageRelativePath: 'assets/lienzo/foto.jpg', imageSha256: sha(jpeg) } },
      ],
    });
    assert.equal(withNodes.nodes.filter(node => node.kind === 'image').length, 2);
    const retouch = createLienzoRetouchRunner(service, () => projectRoot);
    const mask = `${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(60)]).toString('base64')}`;
    const before = process.memoryUsage().arrayBuffers;
    await assert.rejects(
      retouch({ projectId: 'proj-1', documentId: doc.id, nodeId: 'img-enorme', maskPngBase64: mask, instruction: 'Rellenar' }),
      /demasiado grande/,
    );
    assert.ok(process.memoryUsage().arrayBuffers - before < 64 * 1024 * 1024);
    await assert.rejects(
      retouch({ projectId: 'proj-1', documentId: doc.id, nodeId: 'img-jpeg', maskPngBase64: mask, instruction: 'Rellenar' }),
      /solo admite imágenes PNG/,
    );
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
    rmSync(projectRoot, { recursive: true, force: true });
  }
});
