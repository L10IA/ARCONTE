import assert from 'node:assert/strict';
import { constants, copyFileSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { lienzoNodeAccessibleName } from '../../packages/contracts/src/lienzo.ts';
import type { VisualImageAsset } from '../../packages/contracts/src/visual-studio.ts';

// Regresiones de la revisión L1b v2: el rótulo visible forma parte del nombre,
// el selector es exclusivo y la publicación por copia nunca reemplaza archivos.
type Selection = { canceled: boolean; filePaths: string[] };
const canceled: Selection = { canceled: true, filePaths: [] };
const fixture = {
  calls: 0,
  selection: () => Promise.resolve(canceled),
  linkError: undefined as string | undefined,
  copies: [] as number[],
};
const globals = globalThis as Record<string, unknown>;
globals.lienzoL1bElectron = {
  BrowserWindow: { fromWebContents: () => ({}) },
  dialog: { showOpenDialog: () => { fixture.calls++; return fixture.selection(); } },
  linkSync: (...args: Parameters<typeof linkSync>) => {
    if (fixture.linkError) throw Object.assign(new Error(fixture.linkError), { code: fixture.linkError });
    return linkSync(...args);
  },
  copyFileSync: (...args: Parameters<typeof copyFileSync>) => {
    fixture.copies.push(args[2] ?? 0);
    return copyFileSync(...args);
  },
};
const pickerUrl = new URL('../../apps/desktop/src/main/governance/lienzo-image.ts', import.meta.url);
// La publicación sin reemplazo vive ahora en un módulo compartido con los conectores de LIENZO.
const assetsUrl = new URL('../../apps/desktop/src/main/governance/lienzo-connector-assets.ts', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== pickerUrl.href && context.parentURL !== assetsUrl.href) return next(specifier, context);
    const source = specifier === 'electron'
      ? 'export const { BrowserWindow, dialog } = globalThis.lienzoL1bElectron;'
      : specifier === 'node:fs'
        ? "export * from 'node:fs'; export const { linkSync, copyFileSync } = globalThis.lienzoL1bElectron;"
        : null;
    return source ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true } : next(specifier, context);
  },
});
test.after(() => { hooks.deregister(); delete globals.lienzoL1bElectron; });
const { createLienzoImagePicker } = await import('../../apps/desktop/src/main/governance/lienzo-image.ts');
const event = { sender: { id: 1 } } as Parameters<ReturnType<typeof createLienzoImagePicker>>[0];
const visual = { registerImageVersion: async () => { throw new Error('No debe registrar una selección cancelada.'); } };

test('L1b: Texto y botones contienen su texto visible en el nombre accesible', () => {
  for (const kind of ['text', 'button'] as const) {
    assert.equal(lienzoNodeAccessibleName({ kind, name: 'Capa', text: 'Acción' }), 'Capa: Acción');
    assert.equal(lienzoNodeAccessibleName({ kind, name: 'Capa', text: 'Acción', accessibleName: 'Abrir menú' }), 'Abrir menú: Acción');
    assert.equal(lienzoNodeAccessibleName({ kind, name: 'Capa', text: 'Acción', accessibleName: 'Acción del menú' }), 'Acción del menú');
    assert.equal(lienzoNodeAccessibleName({ kind, name: 'Acción' }), 'Acción');
    assert.equal(lienzoNodeAccessibleName({ kind, name: 'Capa', text: '' }), 'Capa');
  }
  assert.equal(lienzoNodeAccessibleName({ kind: 'image', name: 'Foto', text: 'Ignorado', accessibleName: 'Paisaje' }), 'Paisaje');
  assert.equal(lienzoNodeAccessibleName({ kind: 'rect', name: 'Caja' }), 'Caja');
});

test('L1b: pickImage rechaza un segundo diálogo y libera la exclusión al cancelar', async () => {
  const pending = Promise.withResolvers<Selection>();
  fixture.selection = () => pending.promise;
  fixture.calls = 0;
  const pick = createLienzoImagePicker(() => [{ id: 'p', root: tmpdir() }], visual);
  const first = pick(event, 'p');
  const second = pick(event, 'p');
  // Resolver siempre el diálogo, también cuando falla la aserción de regresión.
  pending.resolve(canceled);
  assert.equal(await first, null);
  await assert.rejects(second, /Ya hay un selector de imágenes abierto/);
  assert.equal(fixture.calls, 1);
  fixture.selection = () => Promise.resolve(canceled);
  assert.equal(await pick(event, 'p'), null);
  assert.equal(fixture.calls, 2);
});

test('L1b: pickImage libera la exclusión si el diálogo falla', async () => {
  const pending = Promise.withResolvers<Selection>();
  fixture.selection = () => pending.promise;
  const pick = createLienzoImagePicker(() => [{ id: 'p', root: tmpdir() }], visual);
  const first = pick(event, 'p');
  const second = pick(event, 'p');
  const failed = assert.rejects(first, /Fallo simulado/);
  pending.reject(new Error('Fallo simulado del diálogo'));
  await failed;
  await assert.rejects(second, /Ya hay un selector de imágenes abierto/);
  fixture.selection = () => Promise.resolve(canceled);
  assert.equal(await pick(event, 'p'), null);
});

for (const code of ['EISDIR', 'EIO']) {
  test(`L1b: fallo ${code} del enlace duro publica una copia exclusiva`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'arconte-lienzo-l1b-'));
    t.after(() => { fixture.linkError = undefined; rmSync(root, { recursive: true, force: true }); });
    const source = join(root, 'imagen.png');
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XcAAAAASUVORK5CYII=', 'base64');
    writeFileSync(source, bytes);
    fixture.selection = () => Promise.resolve({ canceled: false, filePaths: [source] });
    fixture.linkError = code;
    fixture.copies = [];
    const pick = createLienzoImagePicker(() => [{ id: 'p', root }], {
      registerImageVersion: async input => ({ asset: { id: 'asset', projectId: 'p', relativePath: input.relativePath } as VisualImageAsset, version: {} as never, snapshot: {} as never, deduplicated: false }),
    });
    const result = await pick(event, 'p');
    assert.ok(result);
    assert.deepEqual(readFileSync(join(root, result.asset.relativePath)), bytes);
    assert.deepEqual(fixture.copies, [constants.COPYFILE_EXCL]);
    assert.equal(readdirSync(join(root, 'assets/lienzo')).some(name => name.endsWith('.tmp')), false);
    // Una selección repetida reutiliza el contenido; COPYFILE_EXCL no lo sobrescribe.
    assert.equal((await pick(event, 'p'))?.asset.relativePath, result.asset.relativePath);
    assert.deepEqual(readFileSync(join(root, result.asset.relativePath)), bytes);
    fixture.linkError = 'EEXIST';
    fixture.copies = [];
    assert.equal((await pick(event, 'p'))?.asset.relativePath, result.asset.relativePath);
    assert.deepEqual(fixture.copies, [], 'EEXIST conserva el destino sin intentar copiar');
  });
}
