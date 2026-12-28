import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  createDefaultNodeImageProcessor,
  createSolidPngBuffer,
  inspectImageFile,
  optimizeImageFile,
  previewImageTransform,
} from '../../packages/core/src/image-capability.ts';
import { composePdfFiles, createSimplePdfBuffer, inspectPdfFile } from '../../packages/core/src/pdf-capability.ts';

const MIB = 1024 * 1024;

function makeProject(t: TestContext): string {
  const sysTmp = resolve(tmpdir());
  const base = mkdtempSync(join(sysTmp, 'arconte-rev1208-limites-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), sysTmp);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const projectRoot = join(base, 'project');
  mkdirSync(projectRoot, { recursive: true });
  return projectRoot;
}

// Archivo del tamaño pedido sin escribir su contenido: basta con extender el fin de archivo.
function createFileOfSize(path: string, head: Buffer, sizeBytes: number): void {
  writeFileSync(path, head);
  const fd = openSync(path, 'r+');
  try {
    ftruncateSync(fd, sizeBytes);
  } finally {
    closeSync(fd);
  }
}

const sha256 = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');

test('revisión 20261208 · una imagen por encima del límite se rechaza con el mismo mensaje en inspección, vista previa y optimización', async t => {
  const projectRoot = makeProject(t);
  const big = join(projectRoot, 'enorme.png');
  createFileOfSize(big, createSolidPngBuffer(8, 8, [10, 20, 30, 255]), 41 * MIB);
  const processor = createDefaultNodeImageProcessor();
  const expected = /La imagen supera el limite seguro de 40 MB\./;

  assert.throws(() => inspectImageFile({ path: big, projectRoot }), expected);
  await assert.rejects(previewImageTransform({ inputPath: big, targetFormat: 'png', projectRoot }, processor), expected);
  await assert.rejects(
    optimizeImageFile({ inputPath: big, outputPath: join(projectRoot, 'salida.png'), targetFormat: 'png', projectRoot }, processor),
    expected,
  );
});

test('revisión 20261208 · un PDF por encima del límite se rechaza con el mismo mensaje en inspección y composición', t => {
  const projectRoot = makeProject(t);
  const big = join(projectRoot, 'enorme.pdf');
  createFileOfSize(big, createSimplePdfBuffer([{ text: 'pagina' }]), 51 * MIB);
  const small = join(projectRoot, 'normal.pdf');
  writeFileSync(small, createSimplePdfBuffer([{ text: 'pagina' }]));
  const expected = /El PDF supera el limite seguro de 50 MB\./;

  assert.throws(() => inspectPdfFile({ path: big, projectRoot }), expected);
  assert.throws(
    () =>
      composePdfFiles({
        operation: 'merge',
        inputPaths: [small, big],
        outputPath: join(projectRoot, 'salida.pdf'),
        projectRoot,
      }),
    expected,
  );
});

test('revisión 20261208 · los archivos dentro del límite se siguen leyendo y sus huellas previas coinciden con el disco', async t => {
  const projectRoot = makeProject(t);
  const png = join(projectRoot, 'normal.png');
  const pngBytes = createSolidPngBuffer(32, 16, [200, 100, 50, 255]);
  writeFileSync(png, pngBytes);
  const inspected = inspectImageFile({ path: png, projectRoot });
  assert.equal(inspected.width, 32);
  assert.equal(inspected.height, 16);
  assert.equal(inspected.sizeBytes, pngBytes.length);

  const optimized = await optimizeImageFile(
    { inputPath: png, outputPath: join(projectRoot, 'normal-opt.png'), targetFormat: 'png', projectRoot },
    createDefaultNodeImageProcessor(),
  );
  assert.equal(optimized.inputSha256Before, sha256(pngBytes));
  assert.equal(optimized.inputSha256After, sha256(pngBytes));
  assert.equal(optimized.inputUnchanged, true);
  assert.deepEqual(readFileSync(png), pngBytes);

  const pdfA = join(projectRoot, 'a.pdf');
  const pdfB = join(projectRoot, 'b.pdf');
  const bytesA = createSimplePdfBuffer([{ text: 'uno' }]);
  const bytesB = createSimplePdfBuffer([{ text: 'dos' }, { text: 'tres' }]);
  writeFileSync(pdfA, bytesA);
  writeFileSync(pdfB, bytesB);
  assert.equal(inspectPdfFile({ path: pdfB, projectRoot }).pageCount, 2);
  const composed = composePdfFiles({
    operation: 'merge',
    inputPaths: [pdfA, pdfB],
    outputPath: join(projectRoot, 'unido.pdf'),
    projectRoot,
  });
  assert.deepEqual(
    composed.inputReceipts.map(item => [item.sha256Before, item.unchanged, item.pageCount]),
    [
      [sha256(bytesA), true, 1],
      [sha256(bytesB), true, 2],
    ],
  );
});

test('revisión 20261208 · las capacidades de imagen y PDF no cargan archivos del disco sin medirlos antes', () => {
  // Comprobación estática: la lectura directa cargaba el archivo entero antes de aplicar el límite.
  for (const file of ['image-capability.ts', 'pdf-capability.ts']) {
    const source = readFileSync(join(import.meta.dirname, '..', '..', 'packages', 'core', 'src', file), 'utf8');
    assert.doesNotMatch(source, /\breadFileSync\b/, `${file} no debe usar readFileSync`);
    const firstHash = source.search(/\bsha256File\(/);
    const boundedRead = source.search(/\bread(?:Image|Pdf)FileBounded\(safe/);
    assert.ok(boundedRead >= 0, `${file} debe leer con el lector acotado`);
    assert.ok(firstHash < 0 || firstHash > boundedRead, `${file} no debe calcular huellas desde el disco antes de medir`);
  }
});
