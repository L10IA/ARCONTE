import test from 'node:test';
import assert from 'node:assert/strict';
import { bruma } from '../fixtures/lienzo-11/bruma.ts';
import type { DesignWorld } from '../../packages/core/src/lienzo-11-agent.ts';
import { carry11, led11, restore11, serve11, weave11, type Shot11, type Story11 } from '../../packages/core/src/lienzo-11-desk.ts';
import { brumaWork, emptyContext, type Work11 } from '../../packages/core/src/lienzo-11-document.ts';
import { blankFree, freeLayer, removePage, type FreeDoc, type FreeLayer } from '../../packages/core/src/lienzo-11-free.ts';
import { DesignLog11, diff11, invert11, layer11 } from '../../packages/core/src/lienzo-11-live.ts';

const source = { template: bruma.prototypes[0]!, brand: bruma.brand, assets: {} };
const claude = { id: 'a1', name: 'Claude' }, codex = { id: 'a2', name: 'Codex' }, person = { id: 'persona', name: 'La persona' };

const patched = (doc: FreeDoc, id: string, values: Partial<FreeLayer>): FreeDoc => ({ ...doc, pages: doc.pages.map(page => page.layers.some(layer => layer.id === id)
  ? { ...page, layers: page.layers.map(layer => layer.id === id ? { ...layer, ...values } : layer) } : page) });

/** El estudio sin pantalla: la persona edita, deshace y rehace, y los agentes entran cuando quieren. */
function studio(more: Partial<DesignWorld> = {}) {
  const doc = blankFree(), page = doc.pages[0]!;
  const title: FreeLayer = { ...freeLayer('heading', page, doc), text: 'Hola' }, note: FreeLayer = { ...freeLayer('text', page, doc), text: 'Uno' };
  page.layers.push(title, note);
  const log = new DesignLog11(), world: DesignWorld = { source, log, ...more };
  const desk = {
    title, note, page: page.id, log, world,
    story: { shot: { doc, meta: emptyContext(), page: page.id, pick: title.id }, past: [], future: [] } as Story11,
    get doc() { return desk.story.shot.doc; },
    text: (id: string) => layer11(desk.doc, id)?.text,
    commit(next: FreeDoc, view: Partial<Shot11> = {}) {
      const { shot, past } = desk.story, now = { ...shot, doc: next, ...view };
      log.note(person, diff11(shot, now));
      desk.story = { shot: now, past: [shot, ...past], future: [] };
    },
    undo() { const { shot, past: [last, ...past], future } = desk.story; assert(last, 'hay algo que deshacer'); log.note(person, diff11(shot, last)); desk.story = { shot: last, past, future: [shot, ...future] }; },
    redo() { const { shot, past, future: [next, ...future] } = desk.story; assert(next, 'hay algo que rehacer'); log.note(person, diff11(shot, next)); desk.story = { shot: next, past: [shot, ...past], future }; },
    agent(who: typeof claude, tool: string, input: unknown = {}) {
      const served = serve11(desk.story, who, tool, input, world);
      if (served.story) desk.story = served.story;
      return served;
    },
    edit: (who: typeof claude, ...changes: object[]) => desk.agent(who, 'lienzo_edit', { changes }),
  };
  return desk;
}

test('LIENZO en vivo · deshacer y rehacer mueven solo lo de la persona, entre medias de los agentes', () => {
  const desk = studio(), { title, note } = desk;
  desk.agent(claude, 'lienzo_read');
  desk.commit(patched(desk.doc, title.id, { text: 'Hola a todos' }));
  desk.commit(patched(desk.doc, note.id, { x: 60 }));
  desk.edit(claude, { do: 'set', id: note.id, text: 'Dos' }, { do: 'add', as: 'b', page: desk.page, kind: 'button', name: 'Entrar' });
  const button = desk.doc.pages[0]!.layers.at(-1)!.id;
  const is = (text: string, x: number) => assert.deepEqual([desk.text(title.id), layer11(desk.doc, note.id)!.x, desk.text(note.id), !!layer11(desk.doc, button)], [text, x, 'Dos', true]);
  is('Hola a todos', 60);
  desk.undo();
  is('Hola a todos', note.x);
  desk.undo();
  is('Hola', note.x);
  desk.edit(claude, { do: 'set', id: button, text: 'Empezar' });
  desk.redo();
  desk.redo();
  is('Hola a todos', 60);
  assert.equal(desk.text(button), 'Empezar', 'rehacer tampoco devuelve lo que el agente cambió después');
});

test('LIENZO en vivo · un paso que un agente dejó sin efecto se salta, y la persona no pulsa en vano', () => {
  const desk = studio(), { title, note } = desk;
  desk.commit(patched(desk.doc, title.id, { color: '#112233' }));
  desk.commit(patched(desk.doc, note.id, { text: 'Tres' }));
  desk.agent(claude, 'lienzo_read');
  desk.edit(claude, { do: 'set', id: note.id, text: 'Del agente' });
  assert.equal(desk.story.past.length, 1);
  desk.undo();
  assert.deepEqual([desk.text(note.id), layer11(desk.doc, title.id)!.color], ['Del agente', title.color]);
  // Un paso que solo cambia los datos vinculados sigue contando.
  const work = brumaWork({ prototype: source.template, locks: [], groups: {} }, source), shot: Shot11 = { ...work, page: work.doc.start };
  const next = { ...work, doc: patched(work.doc, work.doc.pages[0]!.layers[0]!.id, { radius: 3 }) };
  for (const [meta, left] of [[{ ...shot.meta, origin: undefined }, 1], [shot.meta, 0]] as const) {
    assert.equal(weave11({ shot, past: [{ ...shot, meta }], future: [] }, next, diff11(work, next)).past.length, left);
  }
});

test('LIENZO en vivo · si un agente quita la pantalla o la pieza que mira la persona, el estudio sigue en pie', () => {
  const desk = studio();
  desk.agent(claude, 'lienzo_read');
  const { reply } = desk.edit(claude, { do: 'add_page', as: 'p', name: 'Perfil' }, { do: 'add', page: 'p', kind: 'text', as: 't', text: 'Nombre' });
  const second = desk.doc.pages[1]!;
  assert.deepEqual(reply.pages, { [second.id]: 'Perfil' });
  desk.story = { ...desk.story, shot: { ...desk.story.shot, page: second.id, pick: second.layers[0]!.id } };
  desk.commit(patched(desk.doc, second.layers[0]!.id, { text: 'Tu nombre' }));
  // Ya lo leyó de nuevo, así que sabe lo que hizo la persona y decide que sobra.
  desk.agent(claude, 'lienzo_read');
  desk.edit(claude, { do: 'remove_page', id: second.id });
  assert.deepEqual([desk.story.shot.page, desk.story.shot.pick, desk.doc.pages.length], [desk.page, undefined, 1]);
  assert.equal(desk.story.past.length, 0, 'lo que hizo en esa pantalla se fue con ella');

  desk.story = { ...desk.story, shot: { ...desk.story.shot, pick: desk.title.id } };
  desk.agent(claude, 'lienzo_read');
  const served = desk.edit(claude, { do: 'remove', id: desk.title.id });
  assert.deepEqual([desk.story.shot.pick, served.page, served.layers], [undefined, desk.page, []]);
});

test('LIENZO en vivo · lo que la persona tiene entre manos no se mueve, y el resto de la petición sí', () => {
  const desk = studio({ held: (id, key) => id === desk.title.id && key === 'x' });
  desk.agent(claude, 'lienzo_read');
  const { reply, layers } = desk.edit(claude, { do: 'set', id: desk.title.id, x: 100, color: '#aa0000' });
  assert.deepEqual([layer11(desk.doc, desk.title.id)!.x, layer11(desk.doc, desk.title.id)!.color, layers], [desk.title.x, '#aa0000', [desk.title.id]]);
  assert.match(reply.text, /la persona está cambiando «x» ahora mismo/);
});

test('LIENZO en vivo · quitar desde el chat lo de un agente no ensucia el historial de la persona', () => {
  const desk = studio();
  desk.agent(claude, 'lienzo_read');
  desk.agent(codex, 'lienzo_read');
  const { reply } = desk.edit(claude, { do: 'set', id: desk.title.id, text: 'Del agente' }, { do: 'set', id: desk.note.id, text: 'También' });
  desk.commit(patched(desk.doc, desk.note.id, { text: 'Mío' }));
  desk.commit(patched(desk.doc, desk.title.id, { color: '#00aa00' }));
  const gone = restore11(desk.story, invert11(reply.changes!), source);
  assert.deepEqual([gone.reply.isError, gone.reply.changes!.length, gone.reply.skipped], [undefined, 1, 1]);
  desk.story = gone.story!;
  assert.deepEqual([desk.text(desk.title.id), desk.text(desk.note.id)], ['Hola', 'Mío']);
  desk.undo();
  desk.undo();
  assert.deepEqual([desk.text(desk.title.id), desk.text(desk.note.id), layer11(desk.doc, desk.title.id)!.color], ['Hola', 'También', desk.title.color]);

  const nothing = restore11(desk.story, invert11(reply.changes!).map(change => ({ ...change, id: 'otra' }) as typeof change), source);
  assert.deepEqual([nothing.story, nothing.reply.changes, nothing.reply.skipped], [undefined, [], 1]);
});

test('LIENZO en vivo · quitar la pantalla que hizo un agente conserva lo que otros pusieron en ella', () => {
  /** Claude añade «Hoy» con dos piezas en una sola petición y, después, pasa algo. */
  const made = (then: (desk: ReturnType<typeof studio>, today: string) => void) => {
    const desk = studio();
    desk.agent(claude, 'lienzo_read');
    const { changes } = desk.edit(claude, { do: 'add_page', as: 'h', name: 'Hoy' }, { do: 'add', page: 'h', kind: 'heading', name: 'Título', text: 'Hoy' }, { do: 'add', page: 'h', kind: 'button', name: 'Botón', text: 'Añadir' }).reply;
    const today = desk.doc.pages[1]!.id;
    then(desk, today);
    const was = desk.doc, gone = restore11(desk.story, invert11(changes!), source);
    if (gone.story) desk.story = gone.story;
    const left = desk.doc.pages.find(page => page.id === today)?.layers.map(layer => layer.name), { applied, skipped } = { applied: gone.reply.changes!, skipped: gone.reply.skipped };
    const back = restore11(desk.story, invert11(applied), source);
    assert.deepEqual(back.story!.shot.doc.pages, was.pages, 'Volver a poner lo deja como estaba.');
    return [left, skipped];
  };
  const onPage = (desk: ReturnType<typeof studio>, today: string, change: (layers: FreeLayer[]) => FreeLayer[]) =>
    desk.commit({ ...desk.doc, pages: desk.doc.pages.map(page => page.id === today ? { ...page, layers: change(page.layers) } : page) });
  assert.deepEqual(made(() => {}), [undefined, 0]);
  assert.deepEqual(made((desk, today) => onPage(desk, today, layers => [layers[0]!, { ...freeLayer('rect', desk.doc.pages[1]!, desk.doc), name: 'Forma' }, layers[1]!])), [['Forma'], 1]);
  assert.deepEqual(made((desk, today) => onPage(desk, today, ([title, button]) => [{ ...title!, text: 'Hoy, lunes' }, button!])), [['Título'], 2]);
  assert.deepEqual(made((desk, today) => {
    desk.agent(codex, 'lienzo_read');
    assert(!desk.edit(codex, { do: 'add', page: desk.page, kind: 'button', text: 'Ir', target: today }).reply.isError);
  }), [[], 1], 'Un botón de otro lleva a ella.');
});

test('LIENZO en vivo · dos pantallas enlazadas se quitan, se reponen y pasan por el historial con sus enlaces', () => {
  const desk = studio();
  desk.agent(claude, 'lienzo_read');
  desk.commit(patched(desk.doc, desk.title.id, { text: 'Hola a todos' }));
  const { changes } = desk.edit(claude, { do: 'add_page', as: 'h', name: 'Hoy' }, { do: 'add_page', as: 'n', name: 'Nueva cita' },
    { do: 'add', page: 'h', kind: 'button', text: 'Añadir', target: 'n' }, { do: 'add', page: 'n', kind: 'button', text: 'Volver', target: 'h' },
    { do: 'add', page: desk.page, kind: 'button', text: 'Entrar', target: 'h' }).reply;
  const links = () => desk.doc.pages.flatMap(page => page.layers.filter(layer => layer.kind === 'button').map(layer => desk.doc.pages.find(({ id }) => id === layer.target)?.name)), all = links();
  assert.deepEqual(all, ['Hoy', 'Nueva cita', 'Hoy']);
  desk.undo();
  assert.deepEqual([desk.text(desk.title.id), links()], ['Hola', all], 'Ctrl + Z de la persona no suelta los botones del agente.');
  desk.redo();

  const now = desk.doc, gone = restore11(desk.story, invert11(changes!), source);
  assert.deepEqual([gone.story!.shot.doc.pages.map(page => page.name), gone.reply.skipped], [[blankFree().pages[0]!.name], 0]);
  assert.deepEqual(restore11(gone.story!, invert11(gone.reply.changes!), source).story!.shot.doc, now);
});

test('LIENZO en vivo · si un agente quitó la única pantalla que habría al deshacer, vuelve entera', () => {
  const desk = studio(), extra = blankFree().pages[0]!;
  desk.commit({ ...desk.doc, pages: [...desk.doc.pages, extra], start: extra.id }, { page: extra.id });
  desk.agent(claude, 'lienzo_read');
  assert(!desk.edit(claude, { do: 'remove_page', id: desk.page }).reply.isError);
  assert.deepEqual(desk.doc.pages.map(page => page.id), [extra.id]);
  desk.undo();
  assert.deepEqual(desk.doc.pages.map(page => [page.id, page.layers.length]), [[desk.page, 2]]);
});

test('LIENZO en vivo · un agente empieza un diseño solo donde no hay trabajo de nadie', () => {
  const desk = studio({ unused: 'example' });
  assert.match(desk.agent(claude, 'lienzo_read').reply.text, /Este es el ejemplo de LIENZO, sin tocar/);
  const { blank, reply, story } = desk.agent(claude, 'lienzo_new', { name: 'Portada', w: 1440, h: 900 });
  assert.deepEqual([blank?.name, blank?.w, blank?.h, blank?.pages.length, blank?.pages[0]!.layers.length, story], ['Portada', 1440, 900, 1, 0, undefined]);
  assert.match(reply.text, /^«Portada» · 1440 × 900 px/);
  assert(desk.agent(claude, 'lienzo_new', { w: 1440, h: 900 }).reply.isError, 'sin nombre');
  delete desk.world.unused;
  const refused = desk.agent(claude, 'lienzo_new', { name: 'Otro', w: 390, h: 780 });
  assert.deepEqual([refused.reply.isError, refused.blank], [true, undefined]);
  assert.match(refused.reply.text, /ya hay trabajo/);
  assert.doesNotMatch(desk.agent(claude, 'lienzo_read').reply.text, /lienzo_new/);
});

test('LIENZO en vivo · quien empieza un diseño le pone nombre a su pantalla, y los demás se suman a él', () => {
  const desk = studio({ unused: 'example' });
  const { blank } = desk.agent(claude, 'lienzo_new', { name: 'Agenda', w: 390, h: 780, page: 'Hoy' });
  assert.deepEqual(blank!.pages.map(page => page.name), ['Hoy']);
  assert.equal(desk.agent(claude, 'lienzo_new', { name: 'Agenda', w: 390, h: 780 }).blank!.pages[0]!.name, blankFree().pages[0]!.name);

  // Codex llega antes de que Claude dibuje nada: no le quita el diseño ni su pantalla.
  desk.story = { shot: { doc: blank!, meta: emptyContext(), page: blank!.start }, past: [], future: [] };
  Object.assign(desk.world, { unused: 'empty', begun: 'Claude' });
  const late = desk.agent(codex, 'lienzo_new', { name: 'Otra agenda', w: 768, h: 1024, page: 'Nueva cita' });
  assert.deepEqual([late.blank, late.reply.isError], [undefined, undefined]);
  assert.match(late.reply.text, /^Claude acaba de empezar este diseño y está con «Hoy»[\s\S]*«Agenda» · 390 × 780 px/);
  assert.match(desk.agent(codex, 'lienzo_read').reply.text, /Claude acaba de empezar este diseño/);
  desk.edit(codex, { do: 'add_page', as: 'c', name: 'Nueva cita' }, { do: 'add', page: 'c', kind: 'heading', text: 'Nueva cita' });
  assert.deepEqual(desk.doc.pages.map(page => [page.name, page.layers.length]), [['Hoy', 0], ['Nueva cita', 1]]);

  // La persona mira la pantalla vacía donde empezó el diseño: se le enseña lo primero que hay. Después ya no se la mueve.
  const [today, visit] = desk.doc.pages.map(page => page.id), at = (page: string, to?: string) => led11({ ...desk.story.shot, page }, to).page;
  assert.deepEqual([at(today!, visit), at(today!), at(today!, today), at(visit!, today), at(today!, 'ninguna')], [visit, today, today, visit, today]);
});

test('LIENZO en vivo · añadir una pantalla que ya está, vacía, la aprovecha', () => {
  const desk = studio({ unused: 'example' }), { blank } = desk.agent(claude, 'lienzo_new', { name: 'Agenda', w: 390, h: 780, page: 'Hoy' });
  desk.story = { shot: { doc: blank!, meta: emptyContext(), page: blank!.start }, past: [], future: [] };
  desk.agent(claude, 'lienzo_read');
  const { reply } = desk.edit(claude, { do: 'add_page', as: 'h', name: 'Hoy', bg: '#f4f1ea' }, { do: 'add', page: 'h', kind: 'heading', text: 'Hoy' });
  assert.match(reply.text, /ya estaba, vacía/);
  assert.deepEqual(desk.doc.pages.map(page => [page.id, page.name, page.bg, page.layers.length]), [[blank!.start, 'Hoy', '#f4f1ea', 1]]);
  desk.edit(claude, { do: 'add_page', name: 'Hoy' });
  assert.equal(desk.doc.pages.length, 2, 'Con algo dentro ya no es la misma.');
});

test('LIENZO en vivo · una propuesta en revisión conserva lo que los agentes hicieron mientras tanto', () => {
  const desk = studio(), base = desk.story.shot as Work11, { title, note } = desk;
  const proposal: Work11 = { ...base, doc: patched(base.doc, title.id, { text: 'Propuesta' }) };
  desk.agent(claude, 'lienzo_read');
  desk.edit(claude, { do: 'set', id: note.id, text: 'Del agente' });
  const carried = carry11(base, proposal, desk.story.shot)!;
  assert.deepEqual([layer11(carried.doc, title.id)!.text, layer11(carried.doc, note.id)!.text], ['Propuesta', 'Del agente']);
  desk.edit(claude, { do: 'set', id: title.id, text: 'Otro título' });
  assert.equal(carry11(base, proposal, desk.story.shot), null, 'los dos tocaron lo mismo');
  assert.equal(carry11(base, { ...proposal, meta: { ...base.meta, paths: { x: [[0, 0]] } } }, base), null);
  const two = { ...base.doc, pages: [...base.doc.pages, { ...base.doc.pages[0]!, id: crypto.randomUUID(), layers: [] }] };
  assert.equal(carry11({ ...base, doc: two }, { ...base, doc: removePage(two, two.start) }, { ...base, doc: two })!.doc.pages.length, 1);
});

test('LIENZO en vivo · una propuesta que adapta el tamaño lo conserva, o se prepara otra si algo ya no cabe', () => {
  const desk = studio(), base = desk.story.shot as Work11, { title, note } = desk, small = 320;
  const resized: Work11 = { ...base, doc: { ...patched(patched(base.doc, title.id, { x: 10, w: 280 }), note.id, { x: 10, w: 280 }), w: small, h: 568 } };
  desk.agent(claude, 'lienzo_read');
  desk.edit(claude, { do: 'set', id: note.id, text: 'Del agente' });
  const carried = carry11(base, resized, desk.story.shot)!;
  assert.deepEqual([carried.doc.w, carried.doc.h, layer11(carried.doc, title.id)!.w, layer11(carried.doc, note.id)!.text], [small, 568, 280, 'Del agente']);
  // Y al revés: crecer va antes que mover lo que solo cabe en el tamaño nuevo.
  const wide: Work11 = { ...base, doc: { ...patched(base.doc, title.id, { x: 1000 }), w: 1440, h: 900 } };
  assert.deepEqual([carry11(base, wide, desk.story.shot)!.doc.w, layer11(carry11(base, wide, desk.story.shot)!.doc, title.id)!.x], [1440, 1000]);
  desk.edit(claude, { do: 'add', page: desk.page, kind: 'button', x: 300, y: 20, w: 60, h: 40 });
  assert.equal(carry11(base, resized, desk.story.shot), null, 'el botón nuevo queda fuera del tamaño nuevo');
});
