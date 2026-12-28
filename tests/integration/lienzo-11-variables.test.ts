import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultBrand } from '../../packages/contracts/src/lienzo-prototype.ts';
import { defaults, variables } from '../../packages/core/src/lienzo-11-design.ts';
import {
  combine11, example11, exportLibrary, inventory11, readVariables11, syncLibrary, validateLibrary,
} from '../../packages/core/src/lienzo-11-variables.ts';

const design = defaults(defaultBrand);

test('D4 abre el JSON exportado en la etapa anterior sin cambiar el original', async () => {
  const before = structuredClone(design);
  const first = await readVariables11(variables(defaultBrand), design);
  assert.equal(first.library.schema, 'lienzo-variables/1');
  assert.match(first.library.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(first.library.base, design);
  assert.deepEqual(first.library.aliases, {});
  assert.deepEqual(first.warnings, []);
  const imported = combine11(design, undefined, first);
  validateLibrary(imported.library, imported.design);
  assert.equal(imported.error, '');
  assert.deepEqual(design, before);
});

test('D4 conserva referencias dentro del modo y entre modos en dos ciclos de exportación', async () => {
  const raw = JSON.parse(example11());
  raw.mode = 'dark';
  raw.dark.primary = '{light.accent}';
  const first = await readVariables11(JSON.stringify(raw), design);
  const a = combine11(design, undefined, first);
  assert.equal(a.design.dark.accent, a.design.light.primary);
  assert.equal(a.design.mode, 'dark');
  const saved = exportLibrary(a.design, a.library);
  assert.deepEqual(JSON.parse(saved), raw);
  const b = combine11(a.design, a.library, await readVariables11(saved, a.design));
  assert.deepEqual(b.conflicts, []);
  assert.deepEqual(b.changes, []);
  assert.equal(exportLibrary(b.design, b.library), saved);
  assert.equal(Object.keys(b.library.aliases).length, 3);
});

test('D4 separa solo el alias incompatible con la edición manual y conserva su base', async () => {
  const incoming = await readVariables11(example11(), design);
  const { design: local, library } = combine11(design, undefined, incoming);
  local.light.primary = '#6F3AA1';
  assert.throws(() => validateLibrary(library, local), /alias/);
  const linked = syncLibrary(library, local);
  assert.deepEqual(linked.aliases, { 'dark.accent': 'dark.primary' });
  assert.equal(linked.baseAliases['light.accent'], 'light.primary');
  const data = JSON.parse(exportLibrary(local, linked));
  assert.equal(data.light.accent, '#275B91');
  assert.equal(data.dark.accent, '{dark.primary}');
  const again = combine11(local, linked, incoming);
  assert.deepEqual(again.design, local);
  assert.ok(again.retained.length);
  assert.equal(again.conflicts.length, 0);
});

test('D4 exige una decisión si cambian la misma variable y el archivo, conserva los cambios independientes', async () => {
  const a = combine11(design, undefined, await readVariables11(example11(), design));
  a.design.light.primary = '#9a2f55';
  a.design.headingFont = 'Verdana';
  const prior = syncLibrary(a.library, a.design);
  const next = await readVariables11(example11(true), a.design);
  const pending = combine11(a.design, prior, next);
  assert.ok(pending.conflicts.length && pending.error);
  const mine = combine11(a.design, prior, next, 'local');
  const theirs = combine11(a.design, prior, next, 'file');
  assert.equal(mine.error, '');
  assert.equal(theirs.error, '');
  assert.equal(mine.design.light.primary, '#9a2f55');
  assert.equal(theirs.design.light.primary, '#8B4E31');
  assert.equal(mine.design.radius, 16);
  assert.equal(theirs.design.headingFont, 'Verdana');
  assert.equal(mine.library.sha256, next.library.sha256);
  assert.equal(combine11(mine.design, mine.library, next).conflicts.length, 0);
  assert.equal(prior.base.radius, 12);
});

test('D4 señala unidades, fuentes no disponibles y propiedades descartadas sin guardar metadatos libres', async () => {
  const input = JSON.parse(example11());
  input.units = 'rem';
  input.compactMax = 820;
  input.origin = 'texto-que-debe-quedar-fuera';
  input.light.extra = input.origin;
  input.font = input.origin;
  const read = await readVariables11(JSON.stringify(input), design, []);
  assert.equal(read.library.base.radius, design.radius);
  assert.equal(read.library.base.font, design.font);
  assert.equal(read.library.base.headingFont, design.headingFont);
  assert.ok(read.warnings.length >= 5);
  assert.doesNotMatch(JSON.stringify(read), /texto-que-debe-quedar-fuera/);
});

test('D4 rechaza alias cíclicos, unidades mal formadas, referencias externas y contraste insuficiente', async () => {
  for (const value of ['{light.accent}', '{dark.unknown}', '{__proto__.x}', 'https://example.invalid', ['#121212']]) {
    const obj = JSON.parse(example11());
    obj.light.primary = value;
    await assert.rejects(readVariables11(JSON.stringify(obj), design));
  }
  for (const data of [
    '{}', '[]', '{', ' '.repeat(131073), example11().replace('/2', '/3'),
    example11().replace('#1A2944', '#F7FAFD'), example11().replace('"radius": 12', '"radius": -1'),
    example11().replace('"dark": {', '"__proto__": {}, "dark": {'),
  ]) await assert.rejects(readVariables11(data, design));
  const { library } = await readVariables11(example11(), design);
  for (const patch of [
    { aliases: { 'light.primary': 'light.primary' } }, { path: 'privado' }, { sha256: 'incorrecto' },
    { baseAliases: { desconocida: 'dark.primary' } }, { aliases: { 'light.ink': 'dark.accent' } },
  ]) assert.throws(() => validateLibrary({ ...library, ...patch }, library.base));
});

test('D4 inventaría la carpeta por metadatos sin leer archivos ni asumir que un SVG es seguro', () => {
  let used = false;
  const files = ['icono.svg', 'marca.png', 'imagen.webp', 'fuente.woff2', 'script.js'].map(name => ({
    name, size: 320, webkitRelativePath: 'local/' + name, arrayBuffer() { used = true; },
  }));
  const inventory = inventory11(files);
  assert.deepEqual(inventory.map(r => r.kind), ['Icono', 'Icono', 'Imagen', 'Fuente', 'Otro']);
  assert.equal(inventory.filter(r => r.visual).length, 3);
  assert.equal(used, false);
  assert.ok(!JSON.stringify(inventory).includes('local/'));
  assert.throws(() => inventory11([{name: '../ruta.svg', size: 3}]));
  assert.throws(() => inventory11(Array.from({ length: 257 }, () => files[0]!)));
});
