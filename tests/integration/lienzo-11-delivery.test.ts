import {hardLinks11} from '../fixtures/lienzo-11/hard-links.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, truncateSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { prototypeCode } from '../../apps/desktop/src/renderer/prototype-code.ts';
import { defaultBrand, type PrototypeStudio } from '../../packages/contracts/src/lienzo-prototype.ts';
import { createDefaultNodeImageProcessor, createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';
import {
  deliverLienzo11, type Lienzo11DeliveryHost, type Lienzo11DeliveryRequest,
} from '../../packages/core/src/lienzo-11-delivery.ts';

const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

function setup(t: TestContext) {
  const base = realpathSync(tmpdir());
  const isolated = mkdtempSync(join(base, 'lienzo11-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(isolated)), base);
    assert.match(basename(isolated), /^lienzo11-/);
    rmSync(isolated, { recursive: true });
  });
  const root = join(isolated, 'proyecto');
  const out = join(isolated, 'entrega local');
  mkdirSync(root);
  mkdirSync(out);
  const target = join(out, 'Mi diseño.html');
  const original = createSolidPngBuffer(12, 10, [25, 112, 127, 255]);
  const path = 'lago.png';
  const image = join(root, path);
  const expected = hash(original);
  writeFileSync(image, original);
  const studio: PrototypeStudio = {
    projectId: 'uno', revision: 3, canUndo: true, canRedo: false,
    brand: { ...defaultBrand, logoPath: path, logoSha256: expected },
    prototypes: [{
      id: 'bruma', name: 'Mi diseño', startId: 'acceso', screens: [
        { id: 'acceso', name: 'Acceso', kind: 'login', sourceDocumentId: 'd', sourceFrameId: 'a', sourceRevision: 1,
          elements: [
            { id: 'foto', kind: 'image', text: 'Bosque', imagePath: path, imageSha256: expected },
            { id: 'entrar', kind: 'button', text: 'Entrar <script>', targetId: 'panel' },
          ] },
        { id: 'panel', name: 'Viajes', kind: 'dashboard', sourceDocumentId: 'd', sourceFrameId: 'b', sourceRevision: 1,
          elements: [{ id: 'salir', kind: 'button', text: 'Volver', targetId: 'acceso' }] },
      ],
    }],
  };
  const request: Lienzo11DeliveryRequest = {
    projectId: 'uno', expectedRevision: 3, prototypeId: 'bruma', mode: 'originals',
  };
  const host: Lienzo11DeliveryHost = {
    root: () => root,
    readStudio: async () => studio,
    gallery: async () => [{ projectId: 'uno', relativePath: path, currentSha256: expected }],
    decode: async (inputBuffer, info) => {
      await createDefaultNodeImageProcessor().transform({
        inputBuffer, inputFormat: info.format, sourceWidth: info.width, sourceHeight: info.height,
        targetFormat: 'png', targetWidth: 1, targetHeight: 1, quality: 85,
        backgroundHex: '#FFFFFF', hasAlpha: info.hasAlpha,
      });
      return true;
    },
    prototypeCode, isCurrent: () => true, chooseDestination: async () => target,
  };
  return { request, host, studio, original, out, target, root, image, expected, path };
}

test('D1.1 y D1.2 crean HTML con el motor de 1.0, originales completos y comprobación de la copia', async t => {
  const { request, host, original, target, out, studio, root } = setup(t);
  const snapshot = structuredClone(studio);
  const saved = await deliverLienzo11(request, host);
  assert.equal(saved.status, 'saved');
  assert.equal(saved.replaced, false);
  const contents = readFileSync(target, 'utf8');
  assert.equal(saved.file.sha256, hash(contents));
  assert.equal(saved.file.bytes, Buffer.byteLength(contents));
  assert.equal(saved.report.screens, 2);
  assert.deepEqual(saved.report.resources, [
    { slot: 'logo', uses: 3, bytes: original.length, state: 'included', sha256: hash(original) },
  ]);
  assert.equal(contents.split('data:image/png;base64,' + original.toString('base64')).length - 1, 3);
  assert.match(contents, /Content-Security-Policy/);
  assert.match(contents, /connect-src 'none'/);
  assert.match(contents, /Entrar &lt;script&gt;/);
  assert.ok(!contents.includes(root) && !contents.includes('lago.png'));
  assert.ok(!JSON.stringify(saved).includes('data:image'));
  assert.deepEqual(readdirSync(out), [basename(target)]);
  assert.deepEqual(studio, snapshot);
});

test('faltan originales o el contenido cambió. Solo una elección expresa genera la versión ligera', async t => {
  const { host, request, image, target } = setup(t);
  writeFileSync(image, createSolidPngBuffer(12, 10, [0, 0, 0, 255]));
  const wrong = await deliverLienzo11(request, host);
  assert.equal(wrong.status, 'resources');
  assert.equal(wrong.report?.resources[0]?.state, 'changed');
  rmSync(image);
  const absent = await deliverLienzo11(request, host);
  assert.equal(absent.status, 'resources');
  assert.equal(absent.report?.resources[0]?.state, 'missing');
  assert.equal(existsSync(target), false);
  const light = await deliverLienzo11({ ...request, mode: 'without-images' }, host);
  assert.equal(light.status, 'saved');
  assert.equal(light.report.resources[0]?.state, 'omitted');
  const html = readFileSync(target, 'utf8');
  assert.ok(!html.includes('data:image/'));
  assert.match(html, /pt-image-missing/);
});

test('rechaza otra galería, una imagen ilegible o dos huellas de la misma ruta antes de elegir destino', async t => {
  const { host, request, studio, expected, path, out } = setup(t);
  let choices = 0;
  host.chooseDestination = async () => { choices++; return null; };
  const other = { ...host, gallery: async () => [{ projectId: 'otro', relativePath: path, currentSha256: expected }] };
  assert.equal((await deliverLienzo11(request, other)).status, 'resources');
  assert.equal((await deliverLienzo11(request, { ...host, decode: () => false })).status, 'resources');
  studio.brand.logoSha256 = 'a'.repeat(64);
  assert.equal((await deliverLienzo11(request, host)).report?.resources[0]?.state, 'conflict');
  assert.equal(choices, 0);
  assert.deepEqual(readdirSync(out), []);
});

test('presupuesto ponderado por uso antes de decodificar o producir el HTML', async t => {
  const { request, host, studio, path, image } = setup(t);
  const large = Buffer.concat([readFileSync(image), Buffer.alloc(130_000)]);
  writeFileSync(image, large);
  const sha = hash(large);
  studio.brand.logoSha256 = sha;
  studio.prototypes[0]!.screens[0]!.elements = Array.from({ length: 300 }, (_, i) => ({
    id: 'foto-' + i, kind: 'image', text: 'Lago', imagePath: path, imageSha256: sha,
  }));
  host.gallery = async () => [{ projectId: 'uno', relativePath: path, currentSha256: sha }];
  let attempted = false;
  host.decode = () => { attempted = true; return true; };
  const denied = await deliverLienzo11(request, host);
  assert.equal(denied.status, 'resources');
  assert.equal(denied.report?.resources[0]?.state, 'limit');
  assert.equal(attempted, false);
});

test('cancelar, retirar el permiso o cambiar la fuente durante los diálogos conserva el directorio vacío', async t => {
  const { request, host, out, target, studio, image } = setup(t);
  assert.equal((await deliverLienzo11(request, { ...host, chooseDestination: async () => null })).status, 'cancelled');
  let valid = true;
  const revoked = { ...host, isCurrent: () => valid, chooseDestination: async () => { valid = false; return target; } };
  assert.equal((await deliverLienzo11(request, revoked)).status, 'source-changed');
  host.chooseDestination = async () => { studio.revision++; return target; };
  assert.equal((await deliverLienzo11(request, host)).status, 'source-changed');
  studio.revision--;
  host.chooseDestination = async () => { studio.prototypes[0]!.name = 'Humano'; return target; };
  assert.equal((await deliverLienzo11(request, host)).status, 'source-changed');
  host.chooseDestination = async () => { writeFileSync(image, 'cambio'); return target; };
  assert.equal((await deliverLienzo11(request, host)).status, 'source-changed');
  assert.deepEqual(readdirSync(out), []);
});

test('crear sin reemplazar, confirmar el archivo exacto y exigir una carpeta exclusiva para sustituir', async t => {
  const { request, host, out, target } = setup(t);
  writeFileSync(target, 'anterior');
  assert.equal((await deliverLienzo11(request, host)).status, 'new-copy');
  host.confirmReplace = async () => true;
  assert.equal((await deliverLienzo11(request, host)).status, 'new-copy');
  let releases = 0;
  // Carpeta de prueba exclusiva. El anfitrión real deberá acreditar esta condición.
  host.acquireExclusive = () => ({ valid: () => true, release: () => { releases++; } });
  host.confirmReplace = async () => false;
  assert.equal((await deliverLienzo11(request, host)).status, 'cancelled');
  assert.equal(readFileSync(target, 'utf8'), 'anterior');
  host.confirmReplace = async () => { writeFileSync(target, 'edición humana'); return true; };
  assert.equal((await deliverLienzo11(request, host)).status, 'new-copy');
  assert.equal(readFileSync(target, 'utf8'), 'edición humana');
  host.confirmReplace = async (before, after) => before.sha256 === hash('edición humana') && after.bytes > 0;
  const saved = await deliverLienzo11(request, host);
  assert.equal(saved.status, 'saved');
  assert.equal(saved.replaced, true);
  assert.equal(saved.file.sha256, hash(readFileSync(target)));
  assert.equal(releases, 2);
  assert.deepEqual(readdirSync(out), [basename(target)]);
});

test('no permite rutas privadas, nombres incompatibles ni ocultar pérdidas en el generador', async t => {
  const { request, host, out } = setup(t);
  for (const path of ['mi.txt', 'a:b.html', 'CON.html', '.env.html', 'NUL .HTML']) {
    assert.equal((await deliverLienzo11(request, { ...host, chooseDestination: async () => join(out, path) })).status, 'new-copy');
  }
  assert.equal((await deliverLienzo11(request, { ...host, prototypeCode: () => '<html></html>' })).status, 'invalid');
});

test('LIENZO 1.1 · protege el destino y las imágenes con enlaces físicos', async t => {
  if (!hardLinks11(t)) return;
  const { request, host, out, target, image, original } = setup(t);
  writeFileSync(target, 'no sustituir');
  const alias = join(out, 'alias.html');
  linkSync(target, alias);
  assert.equal((await deliverLienzo11(request, host)).status, 'new-copy');
  assert.equal(readFileSync(alias, 'utf8'), 'no sustituir');
  linkSync(image, join(out, 'enlace.png'));
  assert.equal((await deliverLienzo11(request, host)).status, 'resources');
  assert.deepEqual(readFileSync(image), original);
});

test('rechaza más de 8 MiB o 12 megapíxeles antes de pasar bytes al decodificador', async t => {
  const { host, request, image, path, studio, original } = setup(t);
  let called = false;
  host.decode = () => { called = true; return true; };
  truncateSync(image, 8 * 1024 * 1024 + 1);
  assert.equal((await deliverLienzo11(request, host)).report?.resources[0]?.state, 'limit');
  const header = Buffer.from(original);
  header.writeUInt32BE(5000, 16);
  header.writeUInt32BE(3000, 20);
  writeFileSync(image, header);
  const sha = hash(header);
  host.gallery = async () => [{ projectId: 'uno', relativePath: path, currentSha256: sha }];
  studio.brand.logoSha256 = sha;
  studio.prototypes[0]!.screens[0]!.elements[0]!.imageSha256 = sha;
  assert.equal((await deliverLienzo11(request, host)).report?.resources[0]?.state, 'limit');
  assert.equal(called, false);
});

test('un archivo recién creado o una exclusividad retirada detienen el reemplazo sin temporales', async t => {
  const { host, request, target, studio, out } = setup(t);
  let reads = 0;
  host.readStudio = async () => {
    if (++reads === 2) writeFileSync(target, 'Creación concurrente');
    return studio;
  };
  assert.equal((await deliverLienzo11(request, host)).status, 'new-copy');
  let checks = 0;
  let released = false;
  host.confirmReplace = async () => true;
  host.acquireExclusive = () => ({ valid: () => ++checks === 1, release: () => { released = true; } });
  assert.equal((await deliverLienzo11(request, host)).status, 'new-copy');
  assert.equal(released, true);
  assert.equal(checks, 2);
  assert.equal(readFileSync(target, 'utf8'), 'Creación concurrente');
  assert.deepEqual(readdirSync(out), [basename(target)]);
});
