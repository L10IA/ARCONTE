import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLiveDesign, DesignError, type LiveDesignCall, type LiveDesignDeps } from '../../apps/desktop/src/main/lienzo-11/live.ts';
import type { Lienzo11Ask, Lienzo11Reply } from '../../packages/contracts/src/lienzo-11.ts';
import { blankFree } from '../../packages/core/src/lienzo-11-free.ts';
import type { Change11 } from '../../packages/core/src/lienzo-11-live.ts';

const agent = { id: 'a1', name: 'Claude', provider: 'claude-code' as const };
const change: Change11 = { on: 'layer', id: 'titulo', key: 'text', from: 'Hola', to: 'Buenas' };
const waits = { open: 40, reply: 40, quiet: 10_000 };
const turn = () => new Promise(resolve => setTimeout(resolve, 5));

/** Una ventana que contesta lo que se le diga. */
function setup(t: TestContext, options: Partial<LiveDesignDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lienzo-11-vivo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'copia');
  mkdirSync(folder);
  const asks: Lienzo11Ask[] = [], notes: unknown[] = [];
  const window = { open: true, answer: (_ask: Lienzo11Ask): Lienzo11Reply | undefined => ({ text: 'Hecho.' }) };
  const live = createLiveDesign({
    ask(request) {
      if (!window.open) return false;
      asks.push(request);
      if (request.kind !== 'open') {
        const reply = window.answer(request);
        if (reply) queueMicrotask(() => live.reply(request.session, request.id, JSON.stringify(reply)));
      }
      return true;
    },
    capture: async (html, width) => ({ image: Buffer.from(html).toString('base64'), width, height: 10, boxes: [] }),
    shrink: png => ({ data: 'reducida:' + png.length, mimeType: 'image/jpeg' }),
    relay: () => null, waits, ...options,
  });
  const call = (tool: string, input: unknown = {}, extra: Partial<LiveDesignCall> = {}) =>
    live.call({ projectId: 'uno', agent, folder, signal: new AbortController().signal, note: edit => notes.push(edit), ...extra }, tool, input);
  return { live, call, asks, notes, window, folder, root };
}

test('LIENZO en vivo · la petición llega al estudio abierto de ese proyecto y vuelve su respuesta', async t => {
  const { live, call, asks, notes, window } = setup(t);
  live.attach('s1', 'uno');
  assert.deepEqual(await call('lienzo_read', { page: 'inicio' }), { text: 'Hecho.' });
  const [ask] = asks;
  assert(ask?.kind === 'tool');
  assert.deepEqual([ask.session, ask.agent, ask.tool, ask.input, ask.photos], ['s1', agent, 'lienzo_read', { page: 'inicio' }, []]);
  assert.deepEqual(notes, [], 'leer no deja constancia');

  window.answer = () => ({ text: 'Cambié el título.', changes: [change], pages: { p1: 'Inicio' } });
  assert.deepEqual(await call('lienzo_edit', { changes: [] }), { text: 'Cambié el título.' });
  assert.deepEqual(notes, [{ changes: [change], pages: { p1: 'Inicio' } }]);

  window.answer = () => ({ text: 'Esa pieza no existe.', isError: true });
  assert.deepEqual(await call('lienzo_edit'), { text: 'Esa pieza no existe.', isError: true });
});

test('LIENZO en vivo · sin estudio abierto se pide a la ventana y varias peticiones comparten la espera', async t => {
  const { live, call, asks } = setup(t);
  const both = Promise.all([call('lienzo_read'), call('lienzo_read')]);
  await turn();
  assert.deepEqual(asks, [{ kind: 'open', projectId: 'uno' }], 'una sola petición de apertura');
  live.attach('s1', 'uno');
  assert.deepEqual(await both, [{ text: 'Hecho.' }, { text: 'Hecho.' }]);
  assert.equal(asks.length, 3);
});

test('LIENZO en vivo · si no se puede abrir, el agente recibe una explicación y la persona otra', async t => {
  const { live, call, window } = setup(t);
  for (const [reason, said] of [['other', /otro proyecto/], ['classic', /LIENZO 1\.0/], ['unsaved', /a salvo/]] as const) {
    const waiting = call('lienzo_read');
    await turn();
    live.refuse('uno', 'cualquier cosa');
    live.refuse('dos', reason);
    live.refuse('uno', reason);
    const { text, isError } = await waiting;
    assert(isError);
    assert.match(text, said);
    assert.match(text, /persona/);
  }
  const asked = live.apply('uno', [change]);
  await turn();
  live.refuse('uno', 'classic');
  await assert.rejects(asked, error => error instanceof DesignError && error.obstacle === 'classic' && !/persona/.test(error.message));

  assert.match((await call('lienzo_read')).text, /tardó demasiado/, 'nadie contesta');
  window.open = false;
  assert.match((await call('lienzo_read')).text, /ventana de ARCONTE/);
});

test('LIENZO en vivo · dos equipos no se quitan el diseño uno al otro', async t => {
  const { live, call, asks } = setup(t, { waits: { ...waits, quiet: 30 } });
  live.attach('s1', 'uno');
  await call('lienzo_read');
  const other = await call('lienzo_read', {}, { projectId: 'dos' });
  assert(other.isError);
  assert.match(other.text, /Otro equipo/);
  assert(asks.every(ask => ask.kind !== 'open'));
  await new Promise(resolve => setTimeout(resolve, 40));
  const later = call('lienzo_read', {}, { projectId: 'dos' });
  await turn();
  assert.deepEqual(asks.at(-1), { kind: 'open', projectId: 'dos' });
  live.detach('s1');
  live.attach('s2', 'dos');
  assert.deepEqual(await later, { text: 'Hecho.' });
});

test('LIENZO en vivo · lo que cambió queda anotado aunque la respuesta llegue tarde', async t => {
  const { live, call, asks, notes, window } = setup(t);
  live.attach('s1', 'uno');
  window.answer = () => undefined;
  const late = await call('lienzo_edit');
  assert(late.isError);
  assert.match(late.text, /lee el diseño antes de repetirlo/);
  const ask = asks[0]!;
  assert(ask.kind === 'tool');
  const reply = JSON.stringify({ text: 'Hecho.', changes: [change], pages: { p1: 'Inicio' } });
  live.reply('otra', ask.id, reply);
  assert.deepEqual(notes, [], 'solo contesta el estudio al que se preguntó');
  live.reply('s1', ask.id, reply);
  live.reply('s1', ask.id, reply);
  assert.equal(notes.length, 1, 'y una sola vez');

  const waiting = call('lienzo_edit');
  await turn();
  live.detach('s1');
  assert.match((await waiting).text, /se cerró/);
  live.reply('s1', (asks.at(-1) as { id: string }).id, reply);
  assert.equal(notes.length, 1);
});

test('LIENZO en vivo · una respuesta dañada no se da por buena', async t => {
  const { live, call, asks, window, notes } = setup(t);
  live.attach('s1', 'uno');
  window.answer = () => undefined;
  for (const bad of ['', 'no es JSON', '{}', '{"text":1}', '{"text":"x","changes":{}}']) {
    const waiting = call('lienzo_edit');
    await turn();
    const { id } = asks.at(-1) as { id: string };
    assert.throws(() => live.reply('s1', id, bad));
    assert((await waiting).isError);
  }
  assert.deepEqual(notes, []);
});

test('LIENZO en vivo · la imagen de una pantalla se reduce antes de dársela al agente', async t => {
  const { live, call, window } = setup(t);
  live.attach('s1', 'uno');
  const look = blankFree();
  window.answer = () => ({ text: 'Inicio, 390 × 844.', look });
  const seen = await call('lienzo_look');
  assert.equal(seen.text, 'Inicio, 390 × 844.');
  assert.equal(seen.image?.mimeType, 'image/jpeg');
  assert.match(seen.image!.data, /^reducida:\d{3,}$/);
  window.answer = () => ({ text: 'x', look: { ...look, w: -1 } });
  await assert.rejects(call('lienzo_look'), 'un documento que no es válido no se dibuja');
});

test('LIENZO en vivo · si la imagen falla, el agente sigue con la lectura', async t => {
  const { live, call, window } = setup(t, { capture: async () => { throw new Error('La ventana se cerró en C:\\secreto.'); } });
  live.attach('s1', 'uno');
  window.answer = () => ({ text: 'Inicio.', look: blankFree() });
  const seen = await call('lienzo_look');
  assert(seen.isError && !seen.image);
  assert.match(seen.text, /^Inicio\.\n.*Trabaja con su lectura/);
  assert.doesNotMatch(seen.text, /secreto/);
});

test('LIENZO en vivo · cada agente recibe sus herramientas, o ninguna si falta el relé', async t => {
  const spec = { id: 'claude', provider: 'claude-code' as const, name: 'Claude', model: '' };
  const use = (signal: AbortSignal) => ({ projectId: 'uno', conversation: 'c1', agent: spec, folder: tmpdir(), signal, note() {}, more: [] });
  assert.deepEqual(await setup(t).live.tools(use(new AbortController().signal)), []);
  const closing = new AbortController(), { live } = setup(t, { relay: () => process.execPath });
  const [server] = await live.tools(use(closing.signal));
  assert.equal(server?.name, 'arconte_live');
  assert.equal(server.command, process.execPath);
  closing.abort();
});

test('LIENZO en vivo · las imágenes salen solo de la copia del agente', async t => {
  const { live, call, asks, folder, root } = setup(t);
  live.attach('s1', 'uno');
  writeFileSync(join(folder, 'foto.PNG'), 'imagen');
  mkdirSync(join(folder, 'carpeta.png'));
  writeFileSync(join(folder, 'grande.jpg'), Buffer.alloc(8 * 1024 * 1024 + 1));
  writeFileSync(join(folder, 'notas.txt'), 'texto');
  writeFileSync(join(root, 'ajena.png'), 'ajena');
  const files = ['foto.PNG', 'carpeta.png', 'grande.jpg', 'notas.txt', '../ajena.png', join(root, 'ajena.png'), 'falta.webp', '\\\\servidor.invalid\\recurso\\a.png'];
  await call('lienzo_edit', { changes: [...files, 'foto.PNG', '', 7].map(file => ({ file })) });
  const ask = asks[0]!;
  assert(ask.kind === 'tool');
  const photos = new Map(ask.photos);
  assert.deepEqual([...photos.keys()], files, 'cada archivo una vez');
  assert.deepEqual(photos.get('foto.PNG'), { data: Buffer.from('imagen'), type: 'image/png' });
  const problem = (file: string) => (photos.get(file) as { problem: string }).problem;
  assert.match(problem('carpeta.png'), /no es un archivo/);
  assert.match(problem('grande.jpg'), /8 MiB/);
  assert.match(problem('notas.txt'), /PNG, JPG o WebP/);
  assert.match(problem('../ajena.png'), /fuera de tu copia/);
  assert.match(problem(join(root, 'ajena.png')), /fuera de tu copia/);
  assert.match(problem('falta.webp'), /No existe/);
  assert.match(problem('\\\\servidor.invalid\\recurso\\a.png'), /fuera de tu copia/, 'una ruta de red no se abre');

  await call('lienzo_edit', { changes: Array.from({ length: 14 }, (_, i) => ({ file: `f${i}.png` })) });
  const many = new Map((asks[1] as { photos: [string, { problem: string }][] }).photos);
  assert.match(many.get('f11.png')!.problem, /No existe/);
  assert.match(many.get('f12.png')!.problem, /hasta 12/);
  await call('lienzo_edit', 'nada');
  await call('lienzo_edit', { changes: { file: 'foto.PNG' } });
});

test('LIENZO en vivo · deshacer lo de un agente cuenta lo que ya no procedía', async t => {
  const { live, asks, window } = setup(t);
  live.attach('s1', 'uno');
  window.answer = () => ({ text: '', changes: [change], skipped: 2 });
  assert.deepEqual(await live.apply('uno', [change, change, change]), { applied: [change], skipped: 2 });
  assert.equal(asks[0]!.kind, 'apply');
  window.answer = () => ({ text: '' });
  assert.deepEqual(await live.apply('uno', [change]), { applied: [], skipped: 0 });
  window.answer = () => ({ text: 'El diseño ya no admite ese cambio.', isError: true });
  await assert.rejects(live.apply('uno', [change]), /ya no admite/);
});
