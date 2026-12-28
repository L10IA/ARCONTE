import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { applyChange, blocks, clock, designStep, doing, drawn, initials, isOf, matching, mentionAt, mentioned, news, onTop, opening, patchLines, readers, renewal, rounds, spentIn, standing, stillThere, summary, tokens } from '../../apps/desktop/src/renderer/live-chat/live-model.ts';
import type { LiveAction, LiveAgentView, LiveItem, LiveJoin, LiveProvider, LiveSessionView } from '../../packages/contracts/src/live-chat.ts';
import { rendererLoader } from './renderer-loader.ts';

const names: Record<LiveProvider, string> = { 'claude-code': 'Claude', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };
const agent = (provider: LiveProvider, extra: Partial<LiveAgentView> = {}): LiveAgentView =>
  ({ id: names[provider].toLowerCase(), provider, name: names[provider], model: 'modelo', status: 'idle', pending: [], queued: 0, round: 0, ...extra });
const at = '2026-12-21T12:00:00.000Z';
const said = (id: number, round: number, to: string[] = []): LiveItem => ({ id, at, round, kind: 'person', text: 'Mensaje ' + id, to, waiting: [] });
const text = (id: number, round: number, who: string): LiveItem => ({ id, at, round, kind: 'text', agent: who, text: 'Texto ' + id });
const step = (id: number, round: number, who: string, action: LiveAction, title: string) => ({ id, at, round, kind: 'activity' as const, agent: who, action, title, state: 'done' as const });
const view = (items: LiveItem[], agents = [agent('codex'), agent('claude-code')]): LiveSessionView => ({ id: 's', projectId: 'p', title: '', agents, items, leftOut: [], check: null, seq: 4 });

test('la pantalla aplica cada aviso, conserva lo que no cambió y detecta los que se perdió', () => {
  const start = view([said(1, 1), text(2, 1, 'codex')]);
  const change = { id: 's', seq: 5, title: 'Título', agents: start.agents, items: [{ ...text(2, 1, 'codex'), text: 'Más' } as LiveItem, text(3, 1, 'claude')], check: 'npm test' };
  const next = applyChange(start, change)!;
  assert.deepEqual(next.items.map(item => item.id), [1, 2, 3]);
  assert.equal(next.items[0], start.items[0]);
  assert.equal(next.items[1]!.kind === 'text' && next.items[1]!.text, 'Más');
  assert.deepEqual([next.title, next.check, next.seq], ['Título', 'npm test', 5]);
  assert.equal(applyChange(next, change), next, 'Un aviso repetido no cambia nada.');
  assert.equal(applyChange(next, { ...change, id: 'otra', seq: 6 }), next);
  assert.equal(applyChange(next, { ...change, seq: 7 }), null);
});

test('cada agente tiene su carril en la ronda a la que responde, siempre en el orden del equipo', () => {
  const list = rounds(view([
    said(1, 1), { id: 2, at, round: 1, kind: 'split', agent: 'codex', parts: [{ agent: 'claude', task: 'Textos' }, { agent: 'codex', task: 'Calendario' }] },
    text(3, 1, 'codex'), said(4, 1, ['codex']), said(5, 5), text(6, 1, 'claude'), text(7, 5, 'codex'),
    { id: 8, at, round: 5, kind: 'notice', text: 'Aviso', tone: 'info' },
  ], [agent('codex', { round: 5 }), agent('claude-code', { round: 1 }), agent('opencode', { status: 'working', round: 5 })]));
  assert.deepEqual(list.map(({ id, person }) => [id, person?.id]), [[1, 1], [5, 5]]);
  assert.deepEqual(list[0]!.lanes.map(lane => [lane.agent, lane.task, lane.items.map(item => item.id)]), [['codex', 'Calendario', [3, 4]], ['claude', 'Textos', [6]]]);
  assert.deepEqual(list[1]!.lanes.map(lane => [lane.agent, lane.items.map(item => item.id)]), [['codex', [7]], ['opencode', []]]);
  assert.deepEqual(list[1]!.notes.map(item => item.id), [8]);
  const both = rounds(view([said(1, 1), { id: 2, at, round: 1, kind: 'split', agent: 'codex', parts: [{ agent: 'codex', task: 'Textos' }, { agent: 'codex', task: 'Calendario' }] }]));
  assert.equal(both[0]!.lanes[0]!.task, 'Textos\n\nCalendario', 'Hace también la parte de quien no pudo seguir.');
  const whole = rounds(view([said(1, 1), { id: 2, at, round: 1, kind: 'split', agent: 'codex', parts: [{ agent: 'codex', task: 'Mensaje 1' }] }]));
  assert.equal(whole[0]!.lanes[0]!.task, 'Se encarga de todo.', 'El mensaje ya se lee encima: no se repite.');
});

test('los pasos seguidos se resumen sin contar dos veces el mismo archivo', () => {
  const steps = [step(1, 1, 'codex', 'read', 'a.ts'), step(2, 1, 'codex', 'read', 'b.ts'), step(3, 1, 'codex', 'read', 'a.ts'), step(4, 1, 'codex', 'edit', 'a.ts'), step(5, 1, 'codex', 'command', 'npm test')];
  assert.equal(summary(steps), 'Leyó 2 archivos, cambió un archivo, ejecutó una orden');
  assert.deepEqual(blocks([...steps.slice(0, 2), text(6, 1, 'codex'), steps[2]!]).map(block => 'steps' in block ? block.steps.length : block.item.kind), [2, 'text', 1]);
});

test('una @ elige a quien nombra, sin confundir correos ni agentes repetidos', () => {
  const team = [agent('codex'), agent('claude-code'), agent('claude-code', { id: 'claude-2', name: 'Claude 2' })];
  assert.deepEqual(mentioned('@codex haz esto y @Claude 2 lo revisa', team), ['codex', 'claude-2']);
  assert.deepEqual(mentioned('(@Claude), mira', team), ['claude']);
  assert.deepEqual(mentioned('escribe a yo@codex.com o @Codexito o @nadie', team), []);
  assert.deepEqual(team.map(initials), ['CX', 'CL', 'CL2']);
});

test('al escribir @ o / se propone a quién o qué, sin confundir correos, rutas ni direcciones', () => {
  for (const [text, found] of [
    ['Hola @Clau', { sign: '@', start: 5, typed: 'clau' }], ['@claude 2', { sign: '@', start: 0, typed: 'claude 2' }],
    ['/', { sign: '/', start: 0, typed: '' }], ['Usa (/Rev-tex', { sign: '/', start: 5, typed: 'rev-tex' }], ['/revisión', { sign: '/', start: 0, typed: 'revisión' }],
    ['yo@codex', null], ['src/app', null], ['C:/', null], ['https://', null], ['./', null], ['//', null], ['/pdf ', null], ['1/2', null],
  ] as const) assert.deepEqual(mentionAt(text, text.length), found, text);
  assert.deepEqual(mentionAt('/pdf haz algo', 3), { sign: '/', start: 0, typed: 'pd' }, 'Cuenta hasta el cursor.');
  for (const before of ['', ' \n', '@Claude ', '@Claude 2, @Codex: ', '@Claude y @Codex ', '/pdf ', '@Claude /revision-de-textos y ']) assert.equal(opening(before), true, before);
  for (const before of ['Mira la ruta ', '@Claude mira ', 'Hola (', '1. ', '/pdf para el resumen y ', '/api/usuarios ', '/api/usuarios y ', 'Y ']) assert.equal(opening(before), false, before);
  const named = mentionAt('Mira /AVI', 9);
  assert.deepEqual(['Mira /AVI', 'Mira /avisos y sigue', '', 'Otra cosa distinta'].map(now => stillThere(named, now)), [named, named, null, null], 'Enviado el mensaje, no queda nada que elegir.');

  const skill = (command: string, name = command) => ({ command, name, about: '' });
  const skills = [skill('hacer-pdf'), skill('pdf'), skill('pdf-largo'), skill('revision', 'Revisión de textos')];
  assert.deepEqual(matching(skills, 'pdf').map(item => item.command), ['pdf', 'pdf-largo']);
  assert.deepEqual(matching(skills, 'textos').map(item => item.command), ['revision'], 'Si ninguna empieza así, vale por dentro.');
  assert.deepEqual(matching(skills, 'revisión').map(item => item.command), ['revision']);
  assert.deepEqual(matching(skills, 'nada'), []);
  assert.equal(matching(Array.from({ length: 379 }, (_, i) => skill('s' + i)), '').length, 8);
});

test('lo gastado en cada respuesta va en su carril, y se lee de un vistazo', () => {
  const usage = { input: 233_746, cached: 152_292, output: 269 };
  const [round] = rounds(view([{ ...said(1, 1), spent: { codex: usage, fuera: usage } } as LiveItem, text(2, 1, 'codex'), text(3, 1, 'claude')]));
  assert.deepEqual(round!.lanes.map(lane => [lane.agent, lane.usage]), [['codex', usage], ['claude', undefined]]);
  assert.deepEqual([spentIn(usage), spentIn(undefined)], [234_015, 0]);
  assert.deepEqual([254, 9_812, 234_015, 1_234_567].map(count => tokens(count).replace(/\s/g, ' ')), ['250', '9.8 k', '230 k', '1.2 M']);
});

test('cada carril lleva el logo del modelo con que se respondió: no cambia al terminar ni al elegir otro', async t => {
  const hook = registerHooks({ load: rendererLoader(new URL('../../apps/desktop/src/renderer/', import.meta.url)) });
  t.after(() => hook.deregister());
  const { createElement } = await import('react'), { renderToStaticMarkup } = await import('react-dom/server');
  const { RoundView } = await import('../../apps/desktop/src/renderer/live-chat/live-lane.tsx');
  const kimi = 'moonshotai/kimi-k3.1-pro';
  const brand = (extra: Partial<LiveAgentView>, models?: Record<string, string>) => {
    const who = agent('opencode', { round: 1, ...extra });
    const [round] = rounds(view([{ ...said(1, 1), ...(models && { models }) } as LiveItem, text(2, 1, 'opencode')], [who]));
    const drawn = renderToStaticMarkup(createElement(RoundView, { round: round!, agents: [who], asking: new Set<string>(), latest: new Map<string, number>() }));
    return /<header>.*?data-brand="([^"]+)"/.exec(drawn)?.[1];
  };
  assert.deepEqual([
    brand({ status: 'working', model: kimi }, { opencode: kimi }), brand({ model: kimi }, { opencode: kimi }), brand({ model: 'deepseek/deepseek-v4' }, { opencode: kimi }),
  ], ['kimi', 'kimi', 'kimi']);
  assert.equal(brand({ model: kimi }), 'opencode', 'De una ronda antigua no se sabe el modelo: lleva el de su cliente.');
});

test('de lo que se conservó en una unión se dice qué pasó y dónde está', async t => {
  const hook = registerHooks({ load: rendererLoader(new URL('../../apps/desktop/src/renderer/', import.meta.url)) });
  t.after(() => hook.deregister());
  const { createElement } = await import('react'), { renderToStaticMarkup } = await import('react-dom/server');
  const { RoundView } = await import('../../apps/desktop/src/renderer/live-chat/live-lane.tsx'), { LiveContext } = await import('../../apps/desktop/src/renderer/live-chat/use-live.ts');
  const who = agent('claude-code', { id: 'claude', name: 'Claude', round: 1 }), nothing = () => {};
  const tools = { id: 's', act: async () => true, undo: async () => {}, show: nothing, confirm: nothing };
  const join: LiveJoin = {
    id: 'u1', at, kind: 'join', author: 'claude', commit: '', parent: '', files: [],
    kept: [
      { path: 'foto.png', reason: 'binary', beside: 'foto (Claude).png' }, { path: 'notas.md', reason: 'edited' },
      { path: 'utils.py', reason: 'edited', beside: 'utils (Claude).py' },
    ],
  };
  const [round] = rounds(view([said(1, 1), { id: 2, at, round: 1, kind: 'join', agent: 'claude', files: 0, join } as LiveItem], [who]));
  const shown = createElement(RoundView, { round: round!, agents: [who], asking: new Set<string>(), latest: new Map<string, number>() });
  const drawn = renderToStaticMarkup(createElement(LiveContext.Provider, { value: tools }, shown));
  assert.deepEqual([...drawn.matchAll(/<p class="lc-note">(.*?)<\/p>/g)].map(([, text]) => text), [
    'Se guardaron las dos versiones de foto.png. La de Claude es foto (Claude).png.', 'notas.md se conserva: uno lo había borrado o movido y otro lo cambió.',
    'utils.py quedó como utils (Claude).py, porque en su sitio hay otra cosa.',
  ]);
});

test('se dice cuándo leerá cada uno el mensaje', () => {
  const codex = agent('codex', { status: 'working' }), open = agent('opencode', { status: 'joining' }), claude = agent('claude-code');
  assert.equal(readers([codex, open], []), 'Codex lo lee en su siguiente paso. OpenCode lo lee al terminar lo que hace.');
  assert.equal(readers([codex, claude], []), 'Lo toma Claude, que está libre.');
  assert.equal(readers([claude, agent('codex')], []), 'Claude lo reparte entre quienes están libres.');
  assert.equal(readers([claude], []), '');
  const paused = agent('codex', { status: 'paused', pause: { reason: 'quota', message: '' } });
  assert.equal(readers([paused, claude], ['codex']), 'Codex está en pausa y lo leerá al volver.');
  assert.equal(readers([{ ...paused, pause: { reason: 'clash', message: '' } }], []), '', 'Escribir a quien espera por un choque lo pone a trabajar.');
});

test('lo que hace un agente se dice en pocas palabras', () => {
  assert.equal(doing(agent('codex', { status: 'working', doing: { action: 'edit', title: 'src/ui/calendario.tsx' } })), 'Edita calendario.tsx');
  assert.equal(doing(agent('codex', { status: 'working', doing: { action: 'command', title: 'npm test' } }), 'asking'), 'Espera tu permiso');
  assert.equal(doing(agent('codex', { status: 'working' }), 'writing'), 'Escribe su respuesta');
  assert.equal(doing(agent('codex', { status: 'working', splitting: true, doing: { action: 'read', title: 'src/a.ts' } })), 'Reparte el trabajo');
  assert.equal(doing(agent('codex', { pending: [{ path: 'a', status: 'added', added: 1, removed: 0 }] })), 'Tiene cambios sin unir');
  assert.equal(doing(agent('codex', { waits: ['Claude', 'OpenCode'], pending: [{ path: 'a', status: 'added', added: 1, removed: 0 }] })), 'Espera a Claude y OpenCode');
  assert.deepEqual([clock(-5), clock(61_000), clock(3_723_000)], ['0:00', '1:01', '1:02:03']);
});

test('se dice cuándo vuelve la cuota con su fecha, y si ya volvió', () => {
  const at = '2026-12-24T20:01:00.000Z';
  assert.match(renewal(at, Date.parse('2026-12-22T20:00:00.000Z')), /^Se renueva: \S+ 2\d de dic, \d+:01/);
  assert.match(renewal(at, Date.parse('2026-12-26T20:00:00.000Z')), /^Se renovó: \S+ 2\d de dic, \d+:01/);
});

test('el trabajo en LIENZO se cuenta por piezas y pantallas', () => {
  const card = (extra: object = {}) => ({ id: 9, at, round: 1, kind: 'design' as const, agent: 'codex', added: 0, changed: 0, removed: 0, pages: {}, ...extra });
  assert.equal(drawn(card({ added: 3, changed: 1, pages: { a: 'Inicio' } })), '3 piezas nuevas y una pieza cambiada en «Inicio»');
  assert.equal(drawn(card({ removed: 2, pages: { a: 'Inicio', b: 'Pago' } })), '2 piezas quitadas en «Inicio» y «Pago»');
  assert.equal(drawn(card({ added: 9, pages: { a: 'A', b: 'B', c: 'C', d: 'D' } })), '9 piezas nuevas en 4 pantallas');
  assert.deepEqual([drawn(card()), drawn(card({ pages: { a: 'Inicio' } }))], ['cambios en todo el documento', 'cambios en «Inicio»']);

  const steps = ['read', 'look', 'edit'].map((title, i) => step(i + 1, 1, 'codex', 'design', title));
  assert.equal(summary([...steps, step(4, 1, 'codex', 'read', 'a.ts')]), 'Trabajó en LIENZO, leyó un archivo');
  assert.deepEqual([designStep('edit'), designStep('edit', true), designStep('otra')], ['Cambia el diseño', 'Cambió el diseño', 'otra']);
  const team = [agent('codex', { status: 'working', doing: { action: 'design', title: 'look' } })];
  assert.equal(doing(team[0]!), 'Mira el diseño');
  const said = (item: LiveItem) => news({ agents: team, items: [item] });
  assert.deepEqual(said(card()), { id: 9, text: 'Codex cambió el diseño.' });
  assert.equal(said(card({ undone: true }))?.text, 'Se retiró de LIENZO lo que hizo Codex.');
  assert.deepEqual(said({ id: 10, at, round: 1, kind: 'permission', agent: 'codex', action: 'design', title: 'edit', detail: '', state: 'waiting' }), { id: 10, text: 'Codex espera tu permiso: Cambia el diseño' });
  assert.equal(news({ agents: team, items: steps }), undefined, 'Los pasos de un agente se leen en su carril.');
});

test('para quitar un trabajo se sabe qué se unió encima', () => {
  const join = (id: string, author: string, paths: string[], extra: Partial<LiveJoin> = {}): LiveItem => ({
    id: Number(id.slice(1)), at, round: 1, kind: 'join', agent: author, files: paths.length,
    join: { id, at, kind: 'join', author, commit: '', parent: '', files: paths.map(path => ({ path, status: 'modified', added: 1, removed: 0 })), ...extra },
  });
  const items = [join('u1', 'codex', ['a', 'b']), join('u2', 'claude', ['b']), join('u3', 'claude', ['b'], { undoneBy: 'u5' }), join('u4', 'claude', ['c']), join('u5', 'arconte', ['b'], { kind: 'undo' })];
  assert.deepEqual(onTop(items, 'u1', ['b']).map(item => item.id), ['u2']);
  // Una base de datos son varios archivos: lo que se unió después puede ser solo lo que tiene al lado.
  const database = [join('u1', 'codex', ['app.db']), join('u2', 'codex', ['app.db-wal']), join('u3', 'codex', ['app.dbf', 'otra.db-wal'])];
  assert.deepEqual([onTop(database, 'u1', ['app.db']), onTop(database, 'u1', ['app.db-journal'])].map(found => found.map(item => item.id)), [['u2'], ['u2']]);
  assert.deepEqual(standing(items).map(item => item.join.id), ['u4', 'u2', 'u1']);
  assert.deepEqual(standing(items, 'codex').map(item => item.join.id), ['u1']);
  assert.equal(items.filter(isOf('join')).length, 5);
});

test('un cambio se lee por líneas, sin cabeceras y sin perder las que parecen una', () => {
  const patch = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n uno\n--- dos\n+tres\n\\ No newline at end of file\n@@ -9 +9 @@\n-a\n+b\n';
  assert.deepEqual(patchLines(patch).map(line => line.kind + ':' + line.text), ['same:uno', 'removed:-- dos', 'added:tres', 'gap:', 'removed:a', 'added:b']);
});
