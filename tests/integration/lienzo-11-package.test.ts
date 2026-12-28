import assert from 'node:assert/strict';
import test from 'node:test';
import {
  manifestLienzo11, packLienzo11, unpackLienzo11, validateFolder11,
} from '../../packages/core/src/lienzo-11-package.ts';

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (data: Uint8Array) => new TextDecoder().decode(data);
const basic = () => ({ 'index.html': bytes('123456789'), 'lienzo.json': bytes('{}') });
const extra = () => ({
  ...basic(), 'estilos.css': bytes('/* diseño */'), 'recursos/marca.webp': Uint8Array.of(0, 255),
  'recursos/lago.webp': Uint8Array.of(9, 13), 'Notas/Guía de uso.txt': bytes('México'),
  'adjunto.bin': Uint8Array.of(0, 2, 127, 254, 255), 'vacío.dat': new Uint8Array(0),
});

test('D2 intercambia los mismos bytes por ZIP y carpeta. Mantiene extras y excluye el manifiesto', async () => {
  const files = extra();
  const zip = await packLienzo11(files);
  const folder = { ...files, 'manifiesto.json': await manifestLienzo11(files) };
  assert.deepEqual(await validateFolder11(folder), files);
  assert.deepEqual(await unpackLienzo11(zip), files);
  assert.deepEqual(await packLienzo11(await unpackLienzo11(zip)), zip);
  assert.deepEqual(await packLienzo11(Object.fromEntries(Object.entries(files).reverse())), zip);
  const framed = new Uint8Array(zip.length + 15);
  framed.set(zip, 8);
  assert.deepEqual(await unpackLienzo11(framed.subarray(8, 8 + zip.length)), files);
});

test('D2 escribe ZIP STORE UTF-8 con CRC-32 y manifiesto SHA-256 de valores conocidos', async () => {
  const files = basic();
  const zip = await packLienzo11(files);
  const view = new DataView(zip.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(6, true), 0x800);
  assert.equal(view.getUint16(8, true), 0);
  assert.equal(view.getUint32(14, true), 0xcbf43926);
  assert.equal(view.getUint32(18, true), 9);
  assert.equal(view.getUint32(22, true), 9);
  assert.equal(text(zip.slice(30, 40)), 'index.html');
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zip.length - 12, true), 3);
  const data = JSON.parse(text(await manifestLienzo11(files)));
  assert.equal(data.version, 1);
  assert.deepEqual(data.files[0], {
    path: 'index.html', size: 9, sha256: '15e2b0d3c33891ebb0f1ef609ec419420c20e320ce94c65fbc8c3312448eb225',
  });
});

test('D2 detecta archivos añadidos, omitidos, cambios del mismo tamaño y manifiestos incompatibles', async () => {
  const files = extra();
  const content = await manifestLienzo11(files);
  const folder = { ...files, 'manifiesto.json': content };
  await assert.rejects(validateFolder11(files));
  await assert.rejects(validateFolder11({ ...basic(), 'manifiesto.json': content }));
  await assert.rejects(validateFolder11({ ...folder, 'nuevo.txt': bytes('nuevo') }));
  await assert.rejects(validateFolder11({ ...folder, 'index.html': bytes('987654321') }));
  await assert.rejects(packLienzo11(folder));
  for (const replacement of ['{}', '"version":2', '"version":1,"version":1']) {
    await assert.rejects(validateFolder11({
      ...folder, 'manifiesto.json': bytes(text(content).replace('"version":1', replacement)),
    }));
  }
});

test('D2 rechaza recorridos, dispositivos, nombres ambiguos, enlaces activos y rutas duplicadas', async () => {
  for (const path of [
    '../a.txt', '/a.txt', 'a/./b.txt', 'a//b.txt', 'a\\b.txt', 'a.txt:datos.txt', 'C:/a.txt', '__proto__/a.txt',
    '.git/config.txt', 'con.txt', 'AUX /x.txt', 'LPT¹.json', 'a./b.png', 'a\u202eb.json', 'a~1.txt', 'e\u0301.txt',
    'script.js', 'otro.html', 'archivo.svg', 'a.zip', 'MANIFIESTO.json', 'manifiesto.json/n.txt',
    'n/'.repeat(8) + 'x.txt', 'á'.repeat(120) + '.txt',
  ]) await assert.rejects(packLienzo11({ ...basic(), [path]: bytes('x') }), path);
  for (const [first, second] of [['A.txt', 'a.txt'], ['a.bin', 'a.bin/c.txt'], ['A/b.txt', 'a/c.txt']] as const) {
    await assert.rejects(packLienzo11({ ...basic(), [first]: bytes('1'), [second]: bytes('2') }));
  }
  const zip = await packLienzo11({ ...basic(), 'a.txt': bytes('a'), 'b.txt': bytes('b') });
  const view = new DataView(zip.buffer);
  const dir = view.getUint32(zip.length - 6, true);
  const local2 = 30 + 5 + 1;
  const central2 = dir + 46 + 5;
  zip[local2 + 30] = zip[central2 + 46] = 'a'.charCodeAt(0);
  await assert.rejects(unpackLienzo11(zip), /repetida/);
});

test('D2 rechaza daños de cabeceras, CRC, compresión, índices, tamaños falsos y datos sobrantes', async () => {
  const zip = await packLienzo11(basic());
  const view = new DataView(zip.buffer);
  const dir = view.getUint32(zip.length - 6, true);
  for (const i of [0, 6, 8, 14, 22, 26, 28, 30, 40, dir, dir + 10, dir + 38, dir + 42, dir + 46,
    zip.length - 22, zip.length - 12, zip.length - 6, zip.length - 1]) {
    const bad = zip.slice();
    bad[i] = bad[i]! ^ 255;
    await assert.rejects(unpackLienzo11(bad));
  }
  const forged = zip.slice();
  new DataView(forged.buffer).setUint32(22, 0xffffffff, true);
  await assert.rejects(unpackLienzo11(forged));
  await assert.rejects(unpackLienzo11(zip.slice(1)));
  await assert.rejects(unpackLienzo11(zip.slice(0, -1)));
  await assert.rejects(unpackLienzo11(Uint8Array.from([...zip, 0])));
});

test('D2 comprueba el manifiesto incluso si el CRC coincide con el contenido alterado', async () => {
  const first = await packLienzo11(basic());
  const other = await packLienzo11({ ...basic(), 'index.html': bytes('987654321') });
  const dir = new DataView(first.buffer).getUint32(first.length - 6, true);
  first.set(other.subarray(0, 49), 0);
  first.set(other.subarray(dir, dir + 56), dir);
  await assert.rejects(unpackLienzo11(first), /manifiesto/);
});

test('D2 acota cantidad, tamaño por archivo, total, manifiesto y contenido obligatorio', async () => {
  await assert.rejects(packLienzo11({ 'index.html': bytes('x') }));
  await assert.rejects(packLienzo11({ 'lienzo.json': bytes('{}') }));
  await assert.rejects(packLienzo11({ ...basic(), 'index.html': new Uint8Array() }));
  const many = Object.fromEntries(Array.from({ length: 63 }, (_, i) => [i + '.txt', bytes('x')]));
  await assert.rejects(packLienzo11({ ...basic(), ...many }));
  const large = new Uint8Array(16 * 1024 ** 2 + 1);
  await assert.rejects(packLienzo11({ ...basic(), 'a.bin': large }));
  await assert.rejects(packLienzo11({ ...basic(), 'a.bin': large.subarray(1), 'b.bin': large.subarray(1) }));
  await assert.rejects(validateFolder11({ ...basic(), 'manifiesto.json': large.subarray(0, 65537) }));
});

test('D2 conserva la instantánea inicial aunque el origen cambie durante la lectura asíncrona', async () => {
  const files = extra();
  const packed = packLienzo11(files);
  files['lienzo.json'].fill(0);
  const zip = await packed;
  const opened = unpackLienzo11(zip);
  zip.fill(0);
  assert.deepEqual(await opened, extra());
  const untouched = extra();
  const folder = { ...untouched, 'manifiesto.json': await manifestLienzo11(untouched) };
  const validated = validateFolder11(folder);
  folder['adjunto.bin'].fill(0);
  folder['manifiesto.json'].fill(0);
  assert.deepEqual(await validated, extra());
});
