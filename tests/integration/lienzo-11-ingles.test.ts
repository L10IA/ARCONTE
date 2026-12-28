import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
// @ts-expect-error Herramientas de compilación sin tipos.
import { loadCatalog } from '../../build/i18n/catalog.mjs';
// @ts-expect-error Herramientas de compilación sin tipos.
import { localizationPlugin } from '../../build/i18n/plugin.mjs';
import * as spanish from '../../packages/core/src/lienzo-11-document.ts';
import * as chat from '../../packages/core/src/lienzo-11-chat.ts';
import * as free from '../../packages/core/src/lienzo-11-free.ts';
import { withDetail } from '../../packages/core/src/lienzo-11-design.ts';
import { exampleIn, exampleTexts } from '../../packages/core/src/lienzo-11-example.ts';
import type { Flow11 } from '../../packages/core/src/lienzo-11-flow.ts';
import { bruma } from '../../apps/desktop/src/main/lienzo-11/bruma.ts';

// Los mismos módulos del producto, compilados como los recibe quien usa ARCONTE en inglés.
const folder = await mkdtemp(join(tmpdir(), 'arconte-lienzo-11-ingles-'));
after(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));
const runtime = join(folder, 'language.mjs');
await writeFile(runtime, "export const language = 'en'; export const english = true;");
const modules = ['document', 'chat', 'free', 'free-export', 'example', 'flow', 'design', 'direct', 'options'];
await build({
  stdin: { contents: modules.map(name => `export * from './packages/core/src/lienzo-11-${name}.ts';`).join('\n')
    + "\nexport { bruma } from './apps/desktop/src/main/lienzo-11/bruma.ts';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', outfile: join(folder, 'english.mjs'), logLevel: 'silent',
  plugins: [localizationPlugin({ catalog: await loadCatalog(), runtime })],
});
const english = await import(pathToFileURL(join(folder, 'english.mjs')).href);

const spanishSource = { template: bruma.prototypes[0]!, brand: bruma.brand, assets: {} };
const englishSource = { ...spanishSource, template: english.exampleIn(english.bruma.prototypes[0], english.exampleTexts(english.contentLanguage)) };
const accents = /[áéíóúñ¿¡«»]/i;
const flow: Flow11 = { state: 'ready', booking: 'bosque', rules: [] };

function setup(text = 'Start') {
  const doc = free.blankFree();
  const page = doc.pages[0]!;
  const layer = { ...free.freeLayer('button', page, doc), x: 16, y: 100, text };
  page.layers.push(layer);
  doc.pages.push({ id: 'next', name: 'My trips', bg: '#ffffff', layers: [] });
  return { doc, page, layer };
}

test('Inglés · el ejemplo nuevo nace en inglés y la hoja en blanco se reconoce en los dos idiomas', () => {
  assert.equal(english.contentLanguage, 'en');
  const work = english.brumaWork({ prototype: englishSource.template, groups: {}, locks: [], flow }, englishSource);
  const visible = [work.doc.name, ...work.doc.pages.flatMap((p: any) => [p.name, ...p.layers.flatMap((l: any) => [l.name, l.text])])];
  for (const text of visible) assert.doesNotMatch(text, accents, text);
  assert.ok(visible.some(text => text.includes('Forest lodge')));
  assert.equal(english.blankFree().pages[0].name, 'Start');
  for (const blank of [english.blankFree(), free.blankFree()]) {
    const added = english.addBruma({ doc: blank, meta: english.emptyContext() }, englishSource);
    assert.deepEqual(added.doc.pages.map((p: any) => p.name), ['Access', 'My trips']);
  }
});

test('Inglés · un documento se abre y se conserva igual en cualquiera de los dos idiomas', () => {
  for (const language of ['es', 'en'] as const) {
    const base = exampleIn(bruma.prototypes[0]!, exampleTexts(language));
    for (const prototype of [base, withDetail(base)]) {
      const data = { prototype, groups: {}, locks: [], flow };
      const raw = spanish.writeUnited(spanish.brumaWork(data, spanishSource), spanishSource);
      assert.equal(english.writeUnited(english.parseUnited(raw, englishSource), englishSource), raw);
      assert.equal(spanish.writeUnited(spanish.parseUnited(raw, spanishSource), spanishSource), raw);
      assert.ok(raw.includes(exampleTexts(language).bookings.bosque));
    }
  }
});

test('Inglés · los textos de cada idioma cubren las mismas piezas', () => {
  const shape = (value: unknown): unknown => value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)])) : typeof value;
  assert.deepEqual(shape(exampleTexts('en')), shape(exampleTexts('es')));
  const template = bruma.prototypes[0]!;
  assert.deepEqual(exampleIn(exampleIn(template, exampleTexts('en')), exampleTexts('es')), template);
});

for (const [name, interpreter] of [['español', chat.localChat], ['inglés', english.localChat]] as const) {
  test(`Chat local en ${name} · entiende instrucciones en inglés y en español`, () => {
    const { doc, page, layer } = setup();
    const run = (input: string) => interpreter(doc, page.id, layer.id, input).next.pages[0]!.layers[0]!;
    const same = (input: string, changes: object) => assert.deepEqual(run(input), { ...layer, ...changes }, input);
    same('Text "Book now", background #224488 and size 18', { text: 'Book now', fill: '#224488', size: 18 });
    same('Change the text to "Red and blue, always" and set the background to navy blue', { text: 'Red and blue, always', fill: '#142d52' });
    same('title: Bed and breakfast', { text: 'Bed and breakfast' });
    same('Background blue', { fill: '#2457b2' });
    same('Background transparent', { fill: 'transparent' });
    same('Text color black; radius 16', { color: '#000000', radius: 16 });
    same('Move 8 px to the right and move down 15 pixels', { x: layer.x + 8, y: layer.y + 15 });
    same('Move 8 px up, move 4 px left', { x: layer.x - 4, y: layer.y - 8 });
    same('Width 200, height 64', { w: 200, h: 64 });
    same('X 24 and Y 40', { x: 24, y: 40 });
    same('Set y 40', { y: 40 });
    same('Center horizontally, center vertically', { x: Math.round((doc.w - layer.w) / 2), y: Math.round((doc.h - layer.h) / 2) });
    same('Align left', { align: 'left' });
    same('Align the text to the right', { align: 'right' });
    same('Link to "My trips"', { target: 'next' });
    same('Connect with the My trips screen', { target: 'next' });
    same('Texto "Hola", fondo azul y tamaño 20', { text: 'Hola', fill: '#2457b2', size: 20 });
    same('Mueve 8 px a la derecha, alinea a la izquierda', { x: layer.x + 8, align: 'left' });
    for (const input of ['Delete every layer', 'Background red and delete the project', 'Background url(image)', 'Color #fff',
      'Text "open', 'Size 3cm', 'Link to "https://example.invalid"', 'Text "a", text "b"', 'Background toString']) assert.throws(() => run(input), input);
  });
}

test('Inglés · el encargo al agente, su respuesta y la comprobación de Main usan las mismas claves', () => {
  const { doc, page, layer } = setup();
  const brief = english.agentBrief(doc, page.id, layer.id, 'Shorten the label');
  assert.doesNotMatch(brief, accents);
  const input = { scope: crypto.randomUUID(), ticket: crypto.randomUUID(), purpose: 'chat', prompt: brief, consent: true };
  english.validateDispatch(input);
  assert.throws(() => english.validateDispatch({ ...input, prompt: brief.replace('Text 1', 'Texto 1') }));
  const keys = Object.keys(JSON.parse(brief.split('\n').at(-1)!).editables);
  assert.deepEqual(keys.sort(), ['Background 1', 'Color 1', 'Size 1', 'Text 1']);
  const reply = english.agentChat(doc, page.id, layer.id, JSON.stringify({ changes: { 'Text 1': 'Go', 'Background 1': '#112233', 'Size 1': 20 } }));
  assert.deepEqual(reply.next.pages[0].layers[0], { ...layer, text: 'Go', fill: '#112233', size: 20 });
  for (const detail of reply.details) assert.doesNotMatch(detail, accents);
});

test('Inglés · el HTML exportado conserva su huella y muestra los avisos traducidos', () => {
  const { doc } = setup();
  const html: string = english.freeHTML(doc);
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  assert.equal(createHash('sha256').update(script).digest('base64'), english.freeScriptHash);
  assert.ok(html.includes('data-required="Fill in the required field."'));
  assert.match(html, /<html lang="en">/);
  assert.doesNotMatch(html, accents);
});

test('Inglés · la alternativa nocturna sigue usando el tema oscuro', () => {
  const modes = english.options11(englishSource.brand, undefined).map((v: any) => [v.name, v.design.mode]);
  assert.equal(modes.filter(([, mode]: string[]) => mode === 'dark').length, 1);
  assert.equal(modes[2][1], 'dark');
});
