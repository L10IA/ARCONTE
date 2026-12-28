import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import type { ImageFormat } from '../../packages/contracts/src/forge.ts';
import {
  assertImageTargetFormat,
  createDefaultNodeImageProcessor,
  createSolidPngBuffer,
  defaultOutputPathForImage,
  optimizeImageFile,
  previewImageTransform,
  type ImageProcessor,
} from '../../packages/core/src/image-capability.ts';

// P1 de la revisión independiente de Ola 0: `targetFormat` llegaba del renderer sin validar y la
// salida por defecto (`<entrada>.forja.<formato>`) podía caer en cualquier carpeta no protegida,
// en un paso (`webp\..\..\<dir>\x.webp`) o en dos (crear `foto.forja.webp\x` y atravesarla).

function workspace(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-forja-formato-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fotos = join(root, 'fotos');
  const victima = join(root, 'victima');
  mkdirSync(fotos);
  mkdirSync(victima);
  const input = join(fotos, 'foto.png');
  writeFileSync(input, createSolidPngBuffer(8, 6, [200, 40, 40, 255]));
  return { root, fotos, victima, input };
}

const hostileFormats = (victima: string): unknown[] => [
  `webp${sep}..${sep}..${sep}victima${sep}x.webp`,
  'webp/../../victima/x.webp',
  `webp${sep}x${sep}seed.webp`,
  `png${sep}..${sep}..${sep}..${sep}..${sep}x.png`,
  join(victima, 'x.webp'),
  'jpg', 'PNG', 'Jpeg', ' png', 'png ', 'png\0', 'gif', 'svg', '',
  undefined, null, 7, ['png'], { toString: () => 'png' },
];

function spyProcessor(): { processor: ImageProcessor; calls: number } {
  const state = { calls: 0 } as { processor: ImageProcessor; calls: number };
  state.processor = {
    async transform() {
      state.calls++;
      return { outputBuffer: Buffer.from('no-debe-escribirse') };
    },
  };
  return state;
}

test('assertImageTargetFormat solo admite png, jpeg y webp, tal cual', t => {
  const w = workspace(t);
  for (const format of ['png', 'jpeg', 'webp']) assert.equal(assertImageTargetFormat(format), format);
  for (const bad of hostileFormats(w.victima)) {
    assert.throws(() => assertImageTargetFormat(bad), /Formato de salida no admitido/, String(bad));
  }
});

test('la salida por defecto queda junto a la entrada y no admite un formato que cambie de carpeta', t => {
  const w = workspace(t);
  assert.equal(defaultOutputPathForImage(w.input, 'png'), join(w.fotos, 'foto.forja.png'));
  assert.equal(defaultOutputPathForImage(w.input, 'jpeg'), join(w.fotos, 'foto.forja.jpg'));
  assert.equal(defaultOutputPathForImage(w.input, 'webp'), join(w.fotos, 'foto.forja.webp'));
  assert.equal(defaultOutputPathForImage(join(w.fotos, 'sin-extension'), 'png'), join(w.fotos, 'sin-extension.forja.png'));
  for (const bad of hostileFormats(w.victima)) {
    assert.throws(() => defaultOutputPathForImage(w.input, bad as ImageFormat), /Formato de salida no admitido/, String(bad));
  }
});

test('optimizeImageFile sin proyecto ni salida elegida no escribe fuera con un formato hostil, ni en uno ni en dos pasos', async t => {
  const w = workspace(t);
  for (const projectRoot of [undefined, w.root]) {
    for (const bad of hostileFormats(w.victima)) {
      const spy = spyProcessor();
      await assert.rejects(
        optimizeImageFile({ inputPath: w.input, outputPath: '', targetFormat: bad as ImageFormat, projectRoot }, spy.processor),
        /Formato de salida no admitido/,
        String(bad),
      );
      assert.equal(spy.calls, 0, 'Se rechaza antes de procesar nada');
    }
  }
  // Con una salida elegida válida, el formato hostil tampoco llega al procesador (el de Electron
  // lo usa para elegir el tipo MIME) ni a la respuesta.
  for (const bad of hostileFormats(w.victima)) {
    const spy = spyProcessor();
    await assert.rejects(
      optimizeImageFile({ inputPath: w.input, outputPath: join(w.fotos, 'elegida.webp'), targetFormat: bad as ImageFormat }, spy.processor),
      /Formato de salida no admitido/,
      String(bad),
    );
    assert.equal(spy.calls, 0);
  }
  assert.deepEqual(readdirSync(w.victima), [], 'Nada llegó a la carpeta víctima');
  assert.deepEqual(readdirSync(w.fotos), ['foto.png'], 'Ni siquiera se creó la carpeta del paso intermedio');
});

test('previewImageTransform rechaza el formato hostil antes de leer o procesar la imagen', async t => {
  const w = workspace(t);
  for (const bad of hostileFormats(w.victima)) {
    const spy = spyProcessor();
    await assert.rejects(
      previewImageTransform({ inputPath: w.input, targetFormat: bad as ImageFormat }, spy.processor),
      /Formato de salida no admitido/,
      String(bad),
    );
    assert.equal(spy.calls, 0);
  }
});

test('los tres formatos válidos siguen funcionando sin salida elegida, junto a la entrada', async t => {
  const w = workspace(t);
  const processor = createDefaultNodeImageProcessor();
  const expected: Record<ImageFormat, string> = { png: 'foto.forja.png', jpeg: 'foto.forja.jpg', webp: 'foto.forja.webp' };
  for (const format of ['png', 'jpeg', 'webp'] as ImageFormat[]) {
    const preview = await previewImageTransform({ inputPath: w.input, targetFormat: format }, processor);
    assert.equal(preview.targetFormat, format);
    const result = await optimizeImageFile({ inputPath: w.input, targetFormat: format }, processor);
    assert.equal(result.outputPath, join(w.fotos, expected[format]));
    assert.equal(result.format, format);
    assert.equal(existsSync(result.outputPath), true);
    assert.equal(result.inputUnchanged, true);
  }
  assert.deepEqual(readdirSync(w.victima), []);
});
