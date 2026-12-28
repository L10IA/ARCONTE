import test from 'node:test';
import assert from 'node:assert/strict';
import { bruma } from '../fixtures/lienzo-11/bruma.ts';
import { answerDesign11, designTools, editDesign11, readDesign11, type DesignWorld } from '../../packages/core/src/lienzo-11-agent.ts';
import { applyBrandOperation, brumaData, brumaWork, emptyContext, layerBinding, writeUnited, type Work11 } from '../../packages/core/src/lienzo-11-document.ts';
import { clonePage, blankFree, freeLayer, parseFree, removePage, type FreeDoc, type FreeKind, type FreeLayer } from '../../packages/core/src/lienzo-11-free.ts';
import { freeHTML } from '../../packages/core/src/lienzo-11-free-export.ts';
import { DesignLog11, diff11, invert11, layer11, merge11, pagesOf11, tally11 } from '../../packages/core/src/lienzo-11-live.ts';

const source = { template: bruma.prototypes[0]!, brand: bruma.brand, assets: {} };
const claude = { id: 'a1', name: 'Claude' }, codex = { id: 'a2', name: 'Codex' }, person = { id: 'persona', name: 'La persona' };

function board() {
  const doc = blankFree(390, 780), page = doc.pages[0]!;
  const add = (kind: FreeKind, x: number, y: number, w: number, h: number, more: Partial<FreeLayer> = {}) => {
    const layer = { ...freeLayer(kind, page, doc), x, y, w, h, ...more };
    page.layers.push(layer);
    return layer;
  };
  const title = add('heading', 24, 24, 300, 50, { text: 'Refugio Norte' }), note = add('text', 24, 90, 300, 60), go = add('button', 24, 200, 300, 50, { text: 'Reservar una visita' });
  return { work: { doc, meta: emptyContext() } as Work11, page: page.id, title, note, go };
}
/** Un cambio hecho a mano: el documento nuevo comparte lo que no se tocó, como en el estudio. */
const patch = (work: Work11, id: string, values: Partial<FreeLayer>): Work11 => ({ ...work, doc: { ...work.doc, pages: work.doc.pages.map(page => page.layers.some(layer => layer.id === id)
  ? { ...page, layers: page.layers.map(layer => layer.id === id ? { ...layer, ...values } : layer) } : page) } });
const layersOf = (doc: FreeDoc, page = 0) => doc.pages[page]!.layers;

/** Una mesa con la persona y varios agentes sobre el mismo documento, como la lleva el estudio. */
function table(work: Work11) {
  const log = new DesignLog11(), world: DesignWorld = { source, log };
  const state = {
    work, log, world,
    read: (agent = claude) => { log.saw(agent.id); return readDesign11(state.work, { page: state.work.doc.start }, {}).text; },
    edit(agent: typeof claude, ...changes: object[]) {
      const result = editDesign11(state.work, agent, { changes }, world);
      state.work = result.work;
      return result;
    },
    hand(next: Work11) { const changes = diff11(state.work, next); log.note(person, changes); state.work = next; return changes; },
  };
  return state;
}

test('LIENZO en vivo · cualquier cambio se repite y se deshace dato a dato', () => {
  let seed = 7;
  const random = (n: number) => (seed = seed * 48271 % 2147483647) % n;
  for (let round = 0; round < 60; round++) {
    let before = board().work;
    for (let i = 0; i < 6; i++) before = { ...before, doc: { ...before.doc, pages: before.doc.pages.map(page => ({ ...page, layers: [...page.layers, freeLayer('rect', page, before.doc)] })) } };
    before = { ...before, doc: clonePage(before.doc, before.doc.start) };
    let after = before;
    for (let step = 0; step < 8; step++) {
      const { doc } = after, page = doc.pages[random(doc.pages.length)]!, layers = page.layers, any = layers[random(Math.max(1, layers.length))];
      const put = (next: FreeLayer[]) => ({ ...after, doc: { ...doc, pages: doc.pages.map(item => item === page ? { ...page, layers: next } : item) } });
      switch (random(8)) {
        case 0: if (any) after = patch(after, any.id, { x: random(40), color: '#' + String(100000 + random(800000)) }); break;
        case 1: if (any) after = put(layers.filter(layer => layer !== any)); break;
        case 2: after = put([...layers.slice(0, random(3)), freeLayer('text', page, doc), ...layers.slice(random(3) + 3)]); break;
        case 3: if (any) after = put([...layers.filter(layer => layer !== any), any]); break;
        case 4: if (doc.pages.length < 6) after = { ...after, doc: clonePage(doc, page.id) }; break;
        case 5: if (doc.pages.length > 1) after = { ...after, doc: removePage(doc, page.id) }; break;
        // Adaptar a otro tamaño mueve y encoge lo que no cabría.
        case 6: {
          const w = 390 + random(3) * 200, h = 780 + random(3) * 200;
          const fit = (layer: FreeLayer) => { const wide = Math.min(layer.w, w), tall = Math.min(layer.h, h); return { ...layer, w: wide, h: tall, x: Math.min(layer.x + random(200), w - wide), y: Math.min(layer.y, h - tall) }; };
          after = { ...after, doc: { ...doc, w, h, pages: doc.pages.map(item => ({ ...item, layers: item.layers.map(fit) })) } };
          break;
        }
        default: after = { ...after, doc: { ...doc, name: 'Versión ' + step, start: page.id } };
      }
    }
    const changes = diff11(before, after), forward = merge11(before, changes), back = merge11(after, invert11(changes));
    assert.deepEqual([forward.skipped, back.skipped], [[], []]);
    assert.deepEqual(forward.work.doc, after.doc);
    assert.deepEqual(back.work.doc, before.doc);
    parseFree(JSON.stringify(forward.work.doc));
    assert.equal(merge11(after, changes).applied.length, 0, 'repetir lo que ya está no cambia nada');
  }
});

test('LIENZO en vivo · quitar lo de un agente conserva lo de la persona y lo de los demás', () => {
  const { work, page, title, go } = board(), desk = table(work);
  desk.read(claude);
  desk.read(codex);
  const one = desk.edit(claude, { do: 'set', id: title.id, text: 'Tu refugio', size: 34 }, { do: 'add', page, kind: 'card', name: 'Precio', text: '80 € la noche', x: 24, y: 300, w: 300, h: 90 });
  const two = desk.edit(codex, { do: 'set', id: go.id, fill: '#9c4530' });
  desk.hand(patch(desk.work, title.id, { size: 40 }));
  assert.deepEqual([tally11(one.changes), pagesOf11(one.changes, desk.work.doc)], [{ added: 1, changed: 1, removed: 0 }, { [page]: 'Inicio' }]);
  assert.deepEqual(tally11([...one.changes, ...invert11(one.changes)]), { added: 0, changed: 1, removed: 0 }, 'lo añadido y quitado no cuenta');

  const undone = merge11(desk.work, invert11(one.changes));
  assert.equal(layer11(undone.work.doc, title.id)!.text, 'Refugio Norte');
  assert.equal(layer11(undone.work.doc, title.id)!.size, 40, 'el tamaño lo eligió después la persona');
  assert.equal(layer11(undone.work.doc, go.id)!.fill, '#9c4530');
  assert.equal(layersOf(undone.work.doc).length, 3);
  assert.deepEqual(undone.skipped.map(change => change.on === 'layer' && change.key), ['size']);
  // Volver a poner lo quitado también respeta lo de los demás.
  const again = merge11(undone.work, invert11(undone.applied));
  assert.deepEqual(again.work.doc, desk.work.doc);
  assert.equal(two.refused, 0);
});

test('LIENZO en vivo · Ctrl + Z de la persona no quita lo que hizo un agente', () => {
  const { work, title, note } = board(), desk = table(work);
  const past: Work11[] = [];
  desk.read();
  past.push(desk.work);
  desk.hand(patch(desk.work, title.id, { x: 60 }));
  past.push(desk.work);
  desk.hand(patch(desk.work, title.id, { text: 'Escápate' }));
  const { changes } = editDesign11(desk.work, claude, { changes: [{ do: 'set', id: note.id, text: 'Dos noches junto al lago.' }, { do: 'add', kind: 'rect', x: 0, y: 700, w: 390, h: 80 }] }, desk.world);
  const history = past.map(shot => merge11(shot, changes, true).work);
  assert.deepEqual(history.map(shot => [layer11(shot.doc, title.id)!.x, layer11(shot.doc, title.id)!.text, layer11(shot.doc, note.id)!.text, layersOf(shot.doc).length]),
    [[24, 'Refugio Norte', 'Dos noches junto al lago.', 4], [60, 'Refugio Norte', 'Dos noches junto al lago.', 4]]);
  // Un agente quitó una capa que la persona aún no había creado en esa versión.
  const extra = freeLayer('text', work.doc.pages[0]!, work.doc);
  assert.equal(merge11(work, [{ on: 'layer-', page: work.doc.start, layer: extra, under: null }], true).work, work);
});

test('LIENZO en vivo · un agente diseña con alias, medidas que caben y estilo del documento', () => {
  const { work, page, title } = board(), desk = table(work);
  const first = editDesign11(work, claude, { changes: [{ do: 'rename', name: 'X' }] }, desk.world);
  assert.match(first.text, /Lee antes el diseño/);
  assert.match(desk.read(), /«Mi prototipo» · 390 × 780 px · una pantalla/);
  const result = desk.edit(claude,
    { do: 'add_page', as: 'gracias', name: 'Confirmación', bg: '#FFF' },
    { do: 'add', as: 'volver', page: 'gracias', kind: 'button', text: 'Volver al inicio', x: 300, y: 760, w: 200, h: 50, target: page.slice(0, 8), fx: { shadow: { x: 0, y: 6, blur: 18, color: '#142d32', alpha: 20 } } },
    { do: 'set', id: 'volver', radius: 24.4, motion: 'rise' },
    { do: 'add', page: 'gracias', kind: 'heading', text: '¡Nos vemos en el lago!', x: 24, y: 40, w: 342, h: 44, size: 26, color: '#142D32', required: true },
    { do: 'set', id: title.id.slice(0, 8), align: 'center', w: 600 },
    { do: 'order', id: title.id, to: 'front' },
    { do: 'rename', name: 'Refugio Norte' });
  assert.equal(result.refused, 0, result.text);
  const { doc } = desk.work, [back, heading] = layersOf(doc, 1);
  assert.deepEqual([doc.name, doc.pages[1]!.name, doc.pages[1]!.bg], ['Refugio Norte', 'Confirmación', '#ffffff']);
  assert.deepEqual([back!.x, back!.y, back!.w, back!.h, back!.target, back!.radius, back!.motion?.on], [190, 730, 200, 50, page, 24, 'enter']);
  assert.equal(heading!.required, undefined);
  assert.deepEqual([layersOf(doc).at(-1)!.id, layersOf(doc).at(-1)!.w, layersOf(doc).at(-1)!.align], [title.id, 366, 'center']);
  assert.match(result.text, /add volver → [0-9a-f]{8} \(para caber quedó en x=190, w=200; para caber quedó en y=730, h=50\)/);
  assert.match(result.text, /required no se aplica a heading/);
  assert.deepEqual([result.page, result.done], [page, 7]);
  writeUnited(desk.work, source);
  // Una pantalla también se cita por su nombre, si no se repite.
  assert.equal(desk.edit(claude, { do: 'set', id: back!.id, target: '' }, { do: 'set', id: back!.id, target: 'confirmación' }, { do: 'add', page: 'Confirmación', kind: 'text' }).refused, 0);
  assert.equal(layer11(desk.work.doc, back!.id)!.target, doc.pages[1]!.id);
  assert.match(desk.edit(claude, { do: 'add_page', name: 'Confirmación' }, { do: 'set', id: back!.id, target: 'Confirmación' }).text, /Hay 2 pantallas «Confirmación»: di cuál por su id/);
  desk.edit(claude, { do: 'remove', id: desk.work.doc.pages[2]!.id });
  // Con el id de una pantalla, «set» y «rename» la cambian a ella y «remove» la quita.
  const other = doc.pages[1]!.id;
  assert.equal(desk.edit(claude, { do: 'set', id: page.slice(0, 8), name: 'Portada', bg: '#EEE' }, { do: 'rename', id: other, name: 'Fin' }).refused, 0);
  assert.deepEqual([desk.work.doc.name, ...desk.work.doc.pages.map(item => item.name + item.bg)], ['Refugio Norte', 'Portada#eeeeee', 'Fin#ffffff']);
  assert.equal(desk.edit(claude, { do: 'remove', id: other }).refused, 0);
  assert.deepEqual(desk.work.doc.pages.map(item => item.id), [page]);
  // El texto grande en una caja baja se avisa para que lo corrija él mismo.
  assert.match(desk.edit(claude, { do: 'set', id: title.id, size: 90 }).text, /Por revisar en lo que tocaste:\n- «Título».*necesita unos \d+ px de alto/);
});

test('LIENZO en vivo · lo que no procede se explica y no frena lo demás', () => {
  const { work, title, note, go } = board(), desk = table(patch(work, note.id, { locked: true }));
  desk.read();
  const result = desk.edit(claude, { do: 'set', id: note.id, text: 'Otro' }, { do: 'set', id: 'zzzzzzzz', x: 1 }, { do: 'set', id: go.id, color: 'rojo' }, { do: 'set', id: go.id, target: 'nada-nada' },
    { do: 'pintar' }, { do: 'set', id: go.id, fx: { blur: 5 } }, { do: 'set', id: title.id, text: 'Hola' }, { do: 'set', id: title.id, text: 'Hola' }, { do: 'arrange', ids: [title.id, go.id], how: 'row' });
  assert.deepEqual([result.done, result.refused], [2, 7]);
  for (const reason of [/tiene candado/, /No existe la capa zzzzzzzz/, /Usa un color como #1d4ed8, no "rojo"/, /No existe la pantalla nada-nada/, /do debe ser uno de/, /máscara y el desenfoque/, /al menos tres piezas/]) assert.match(result.text, reason);
  assert.equal(layer11(desk.work.doc, title.id)!.text, 'Hola');
  assert.equal(diff11(work, desk.work).length, 2, 'el candado de partida y un texto');
  // Lo que viene de los datos de Bruma se cambia en Bruma. El resto de esa capa sigue siendo editable.
  const plain = brumaWork({ prototype: source.template, locks: [], groups: {} }, source);
  const linked = table(applyBrandOperation(plain, { ...brumaData(plain, source), flow: { state: 'ready', booking: 'bosque', rules: [] } }, source));
  const bound = linked.work.doc.pages.flatMap(page => page.layers).find(layer => layerBinding(linked.work.meta, layer.id) === 'text')!;
  assert.match(linked.read(), /"linked":"text"/);
  const kept = linked.edit(claude, { do: 'set', id: bound.id, text: 'Otra cabaña', color: '#123456' });
  assert.match(kept.text, /«text» viene de los datos de Bruma y se cambia allí/);
  assert.deepEqual([layer11(linked.work.doc, bound.id)!.text, layer11(linked.work.doc, bound.id)!.color], [bound.text, '#123456']);
  assert.match(editDesign11(work, claude, { changes: [] }, desk.world).text, /entre 1 y 80/);
  assert.match(editDesign11(work, claude, null, desk.world).text, /entre 1 y 80/);
});

test('LIENZO en vivo · lo que la persona acaba de cambiar gana, y el agente se entera', () => {
  const { work, title, note } = board(), desk = table(work);
  desk.read();
  desk.hand(patch(desk.work, title.id, { text: 'E' }));
  desk.hand(patch(desk.work, title.id, { text: 'Es' }));
  desk.hand(patch(desk.work, title.id, { text: 'Escápate' }));
  desk.hand(patch(desk.work, note.id, { y: 120 }));
  const late = desk.edit(claude, { do: 'set', id: title.id, text: 'Bienvenida', color: '#1d4ed8' }, { do: 'remove', id: note.id });
  assert.deepEqual([layer11(desk.work.doc, title.id)!.text, layer11(desk.work.doc, title.id)!.color], ['Escápate', '#1d4ed8']);
  assert.match(late.text, /La persona cambió «text» a "Escápate" después de tu lectura/);
  assert.match(late.text, /La persona cambió «Texto» después de tu lectura. Decide de nuevo si sobra/);
  assert.match(late.text, /Mientras tanto:\nLa persona cambió «Título» \([0-9a-f]{8}\): text="Escápate"\.\nLa persona cambió «Texto» \([0-9a-f]{8}\): y=120\./);
  // Ya lo sabe: si insiste, es una decisión informada.
  assert.equal(desk.edit(claude, { do: 'set', id: title.id, text: 'Bienvenida' }).refused, 0);
  assert.doesNotMatch(desk.edit(claude, { do: 'set', id: title.id, x: 30 }).text, /Mientras tanto/, 'lo suyo no se le cuenta');
  // Lo que tiene en la mano no se mueve.
  desk.world.held = (id, key) => id === note.id && key === 'x';
  assert.match(desk.edit(claude, { do: 'set', id: note.id, x: 90 }).text, /la persona está cambiando «x» ahora mismo/);
  assert.match(desk.edit(claude, { do: 'arrange', ids: [note.id], how: 'center' }).text, /La persona está moviendo/);
  desk.log.reset();
  assert.match(desk.edit(claude, { do: 'set', id: note.id, y: 90 }).text, /Lee antes el diseño/);
});

test('LIENZO en vivo · alinear, poner título y elegir la pantalla inicial tampoco pisan lo que la persona acaba de cambiar', () => {
  const { work, title, note, go } = board(), desk = table({ ...work, doc: clonePage(work.doc, work.doc.start) }), other = desk.work.doc.pages[1]!.id;
  const x = () => [title, note, go].map(({ id }) => layer11(desk.work.doc, id)!.x), ids = [title.id, note.id, go.id];
  desk.read();
  desk.hand(patch(desk.work, note.id, { x: 60 }));
  desk.hand({ ...desk.work, doc: { ...desk.work.doc, name: 'El de la persona', start: other } });
  const late = desk.edit(claude, { do: 'arrange', ids, how: 'left' }, { do: 'rename', name: 'El del agente' }, { do: 'set_page', id: work.doc.start, start: true }, { do: 'remove_page', id: other });
  assert.deepEqual([x(), desk.work.doc.name, desk.work.doc.start, desk.work.doc.pages.length, late.done, late.refused], [[24, 60, 24], 'El de la persona', other, 2, 0, 4]);
  assert.match(late.text, /La persona movió «Texto» después de tu lectura/);
  assert.match(late.text, /La persona llamó «El de la persona» al diseño después de tu lectura/);
  assert.match(late.text, /La persona cambió la pantalla inicial después de tu lectura/);
  // Ya lo sabe: ahora es una decisión informada.
  assert.equal(desk.edit(claude, { do: 'arrange', ids, how: 'left' }, { do: 'rename', name: 'El acordado' }, { do: 'set_page', id: work.doc.start, start: true }).refused, 0);
  assert.deepEqual([x(), desk.work.doc.name, desk.work.doc.start], [[24, 24, 24], 'El acordado', work.doc.start]);
  // Alinear en un eje no pisa lo que se movió en el otro.
  desk.hand(patch(desk.work, note.id, { y: 110 }));
  assert.equal(desk.edit(claude, { do: 'arrange', ids, how: 'right' }).refused, 0);
  // Quien adapta el tamaño también lo cuenta.
  desk.hand({ ...desk.work, doc: { ...desk.work.doc, w: 768, h: 1024 } });
  assert.match(desk.edit(claude, { do: 'set', id: go.id, x: 400 }).text, /La persona cambió el tamaño del diseño: ahora mide 768 × 1024 px\./);
});

test('LIENZO en vivo · veinte cambios cruzados sobre las mismas capas no pierden ninguno', () => {
  const { work, title, go, note } = board(), desk = table(work), wanted = new Map<string, unknown>();
  desk.read(claude);
  desk.read(codex);
  const fields: [string, (i: number) => object][] = [
    [title.id, i => ({ size: 20 + i })], [title.id, i => ({ color: '#1111' + String(10 + i) })], [go.id, i => ({ radius: i })], [note.id, i => ({ text: 'Línea ' + i })],
  ];
  for (let i = 0; i < 20; i++) {
    const [id, value] = fields[i % 4]!, values = value(i), who = [claude, codex][i % 2]!;
    // Cada uno trabaja en datos distintos de las mismas capas, y la persona mueve una mientras tanto.
    assert.equal(desk.edit(who, { do: 'set', id, ...values }).refused, 0);
    wanted.set(id + Object.keys(values)[0], Object.values(values)[0]);
    if (i % 5 === 0) { desk.hand(patch(desk.work, go.id, { x: 24 + i })); wanted.set(go.id + 'x', 24 + i); }
  }
  for (const [key, value] of wanted) assert.equal(layer11(desk.work.doc, key.slice(0, 36))![key.slice(36) as 'x'], value);
});

test('LIENZO en vivo · la lectura es breve, sin imágenes incrustadas, y las herramientas usan un esquema sencillo', () => {
  const { work, title, page } = board(), photo = 'data:image/png;base64,' + Buffer.from('\x89PNG\r\n\x1a\n' + 'x'.repeat(4000), 'latin1').toString('base64');
  const doc = work.doc, image = { ...freeLayer('image', doc.pages[0]!, doc), src: photo, text: 'Un lago' };
  const { text } = readDesign11({ ...work, doc: { ...doc, pages: [{ ...doc.pages[0]!, layers: [...layersOf(doc), image] }] } }, { page, pick: title.id }, {});
  assert.ok(text.length < 1600, String(text.length));
  assert.doesNotMatch(text, /base64|"locked"|"hidden"|transparent/);
  assert.match(text, new RegExp(`tiene elegida «Título» \\(${title.id.slice(0, 8)}\\)`));
  assert.throws(() => readDesign11(work, { page }, { page: 'nope' }), /No existe la pantalla nope/);
  const big = { ...work, doc: { ...doc, pages: Array.from({ length: 4 }, (_, i) => ({ ...doc.pages[0]!, id: i ? crypto.randomUUID() : page, name: 'P' + i, layers: Array.from({ length: 100 }, () => ({ ...title, id: crypto.randomUUID() })) })) } };
  assert.match(readDesign11(big, { page }, {}).text, /«P1», fondo #ffffff, 100 capas\. Léela por separado/);
  assert.match(readDesign11(big, { page }, { page: big.doc.pages[1]!.id.slice(0, 8) }).text, /«P1»[\s\S]+"kind":"heading"/);
  // Los clientes traducen el esquema a su proveedor: sin alternativas ni tipos múltiples.
  assert.doesNotMatch(JSON.stringify(designTools), /oneOf|anyOf|allOf|"type":\[/);
});

test('LIENZO en vivo · una capa con candado conserva su sitio y su pantalla', () => {
  const { work, page, title, note, go } = board(), desk = table(patch(work, title.id, { locked: true }));
  desk.read();
  const back = desk.edit(claude, { do: 'order', id: go.id, to: 'back' });
  assert.deepEqual(layersOf(desk.work.doc).map(layer => layer.id), [title.id, go.id, note.id]);
  assert.match(back.text, /quedó junto a «Título», que tiene candado/);
  assert.match(desk.edit(claude, { do: 'order', id: go.id, to: 'backward' }).text, /«Botón» no puede pasar de «Título», que tiene candado/);
  assert.equal(desk.edit(claude, { do: 'order', id: go.id, to: 'front' }).refused, 0);
  desk.edit(claude, { do: 'add_page', name: 'Otra' });
  assert.match(desk.edit(claude, { do: 'remove_page', id: page }).text, /«Inicio» tiene capas con candado, como «Título»/);
  desk.work = patch(desk.work, title.id, { locked: false });
  desk.world.held = (id, key) => id === note.id && key === 'text';
  assert.match(desk.edit(claude, { do: 'remove_page', id: page }).text, /La persona está trabajando en «Inicio»/);
});

test('LIENZO en vivo · la imagen sale de un archivo del agente, nunca de un texto suyo', () => {
  const { work } = board(), desk = table(work), src = 'data:image/webp;base64,' + Buffer.from('RIFF\0\0\0\0WEBPVP8 ' + 'x'.repeat(40), 'latin1').toString('base64');
  desk.world.photo = file => { if (file !== 'fotos/lago.png') throw new Error('No existe ' + file + ' en tu copia.'); return src; };
  desk.read();
  const photo = desk.edit(claude, { do: 'add', kind: 'image', text: 'Un lago', file: 'fotos/lago.png', x: 0, y: 300, w: 390, h: 200 });
  const id = photo.layers[0]!;
  assert.equal(layer11(desk.work.doc, id)!.src, src);
  assert.match(desk.edit(claude, { do: 'set', id, file: 'otra.png' }).text, /No existe otra\.png en tu copia/);
  assert.match(desk.edit(claude, { do: 'set', id, src: 'data:image/png;base64,AAAA' }).text, /«src» no existe/);
  assert.equal(layer11(desk.work.doc, id)!.src, src);
  desk.edit(claude, { do: 'set', id, file: '' });
  assert.equal(layer11(desk.work.doc, id)!.src, undefined);
});

test('LIENZO en vivo · leer una pantalla no da por vistas las demás', () => {
  const { work, page, title } = board(), two = { ...work, doc: clonePage(work.doc, page) }, other = two.doc.pages[1]!, desk = table(two);
  const ask = (tool: string, input: object = {}, agent = claude) => answerDesign11(desk.work, { page, pick: title.id }, agent, tool, input, desk.world);
  // La primera lectura vale aunque sea parcial: de lo demás todavía no conoce ni los identificadores.
  assert.match(ask('lienzo_read', { page: page.slice(0, 8) }).text, /La persona mira «Inicio» y tiene elegida «Título»/);
  assert.equal(ask('lienzo_edit', { changes: [{ do: 'set', id: title.id, x: 30 }] }).isError, undefined);
  desk.hand(patch(desk.work, other.layers[0]!.id, { text: 'Lo cambió la persona' }));
  ask('lienzo_read', { page });
  assert.match(ask('lienzo_edit', { changes: [{ do: 'set', id: other.layers[0]!.id, text: 'Otro' }] }).text, /La persona cambió «text»/);
  desk.hand(patch(desk.work, title.id, { text: 'Hola' }));
  ask('lienzo_read', { page });
  assert.equal(ask('lienzo_edit', { changes: [{ do: 'set', id: title.id, text: 'Adiós' }] }).isError, undefined, 'esa pantalla sí la acaba de leer');

  const moving = { ...title, id: crypto.randomUUID(), kind: 'button' as const, target: other.id, motion: { on: 'enter' as const, kind: 'rise' as const, duration: 300, delay: 0 } };
  desk.work = { ...desk.work, doc: { ...desk.work.doc, pages: desk.work.doc.pages.map(item => item.id === page ? { ...item, enter: { kind: 'fade' as const, duration: 300 }, layers: [...item.layers, moving as unknown as FreeLayer] } : item) } };
  const { look, text } = ask('lienzo_look');
  assert.match(text, /«Inicio», 390 × 780 px/);
  assert.deepEqual([look!.pages.length, look!.pages[0]!.enter, look!.pages[0]!.layers.at(-1)!.motion, look!.pages[0]!.layers.at(-1)!.target], [1, undefined, undefined, page]);
  assert.match(freeHTML(look!), /Refugio|Adiós/);
  assert.deepEqual([ask('lienzo_look', { page: 'zzzzzzzz' }).isError, ask('borrar_todo').isError], [true, true]);
});

test('LIENZO en vivo · una pantalla se nombra igual al leer, al mirar y al dibujar', () => {
  const { work, page } = board(), desk = table({ ...work, doc: clonePage(work.doc, page) }), other = desk.work.doc.pages[1]!;
  const ask = (tool: string, input: object) => answerDesign11(desk.work, { page }, claude, tool, input, desk.world);
  desk.work = { ...desk.work, doc: { ...desk.work.doc, pages: desk.work.doc.pages.map(item => item === other ? { ...item, name: 'Nueva cita' } : item) } };
  assert.match(ask('lienzo_look', { page: ' nueva cita' }).text, /^«Nueva cita», /);
  assert.match(ask('lienzo_read', { page: 'Nueva cita' }).text, /Pantalla \S+ «Nueva cita»/);
  // Si dos se llaman igual no se elige por su cuenta, ni se dice que no hay ninguna.
  desk.work = { ...desk.work, doc: { ...desk.work.doc, pages: desk.work.doc.pages.map(item => ({ ...item, name: 'Nueva cita' })) } };
  for (const reply of [ask('lienzo_look', { page: 'Nueva cita' }), ask('lienzo_edit', { changes: [{ do: 'add', page: 'Nueva cita', kind: 'card' }] })]) {
    assert.equal(reply.isError, true);
    assert.match(reply.text, /Hay 2 pantallas «Nueva cita»: di cuál por su id\./);
  }
});
