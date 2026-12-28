import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftVaultLimits } from '../../packages/contracts/src/draft-vault.ts';
import { emptyChat, keepChat, keepTurns, readChat, readTurns, setAside, type ChatDraft, type Run } from '../../apps/desktop/src/renderer/chat-session-model.ts';

const saved = new Map<string, string>();
Object.assign(globalThis, { window: { arconte: { drafts: {
  load: async () => ({ entries: [...saved], kept: true }),
  save: async (changes: Array<[string, string | null]>) => {
    for (const [key, value] of changes) if (value === null) saved.delete(key); else saved.set(key, value);
    return { kept: true };
  },
} } } });
const sent = () => new Promise(done => setTimeout(done, 0));
const onDisk = (key: string) => saved.has(key) ? JSON.parse(saved.get(key)!) as unknown : undefined;
const { agyDrafts, agyThreads, changeClient, chatKey, chats, clientAt, freeDrafts, lastPlace, moveAgyDraft, unfinishedPlace, unsentAt, workDrafts, writeChat } =
  await import('../../apps/desktop/src/renderer/chat-drafts.ts');

const disk = (value: unknown) => value === undefined ? undefined : JSON.parse(JSON.stringify(value)) as unknown;
const run = (id: string, output = 'Respuesta') => ({ id, projectId: 'p', prompt: 'Pregunta', file: '', output, status: 'completed',
  startedAt: '2026-12-21T10:00:00Z', model: 'modelo', message: null }) as unknown as Run;

test('Un borrador vuelve completo del disco, sin avisos ni errores del intento anterior', () => {
  const draft: ChatDraft = { prompt: 'A medio escribir', file: 'README.md', model: 'gpt', save: true, history: 'r1',
    saved: { new: { prompt: 'Otro', file: '' } },
    pending: { harnessRunId: 'desktop:1', prior: ['r0'], body: 'b', typed: 't', file: '', stamp: 's' },
    questions: { r1: { answers: { f: { values: { a: 'x', b: true, c: ['y'] }, comment: '' } }, deferred: true, prepared: 'z' } },
    messages: { r1: { typed: 'Pregunta', stamp: 's', applied: true, run: run('r1') } } };
  assert.deepEqual({ ...readChat(disk(keepChat({ ...draft, notice: 'n', error: 'e' })))!, messages: readTurns(disk(keepTurns(draft.messages))) }, draft);
});

test('Un chat sin nada propio no ocupa sitio, pero una conversación abierta sí se recuerda', () => {
  assert.equal(keepChat({ ...emptyChat, notice: 'Aviso', saved: {}, questions: {} }), undefined);
  assert.equal(keepTurns({}), undefined);
  assert.ok(readChat(disk(keepChat({ ...emptyChat, messages: { r1: { typed: 'x' } } }))));
  assert.equal(readChat(disk(keepChat({ ...emptyChat, history: 'r1' })))?.history, 'r1');
});

test('Lo dañado se descarta por partes y nunca llega a la vista con otra forma', () => {
  for (const value of [null, 7, 'x', [], {}, { prompt: 1, file: '' }, { prompt: 'x' }]) assert.equal(readChat(value), undefined);
  assert.deepEqual(readChat({ prompt: 'x', file: '', model: 7, save: 'sí', history: {}, extra: 1, saved: { new: { prompt: 'a', file: '' }, r1: 'roto' },
    pending: { prior: [1], body: 'b', typed: 't', file: '' }, questions: { r1: { answers: { f: { values: { a: 7 } } } }, r2: 3 } }),
  { prompt: 'x', file: '', messages: {}, saved: { new: { prompt: 'a', file: '' } }, questions: { r1: { answers: {} } } });
  assert.deepEqual(readTurns({ r1: { typed: 'x', run: { id: 'r1' } }, r2: { run: run('r2') }, r3: 'roto', r4: { typed: 'y', run: { ...run('r4'), status: 'running' } },
    r5: { typed: 'z', run: { ...run('r5'), model: { nombre: 'x' } } } }), { r1: { typed: 'x' }, r4: { typed: 'y' }, r5: { typed: 'z' } });
});

test('Una conversación larga conserva los turnos recientes y cede las copias antiguas de las respuestas', () => {
  const messages = Object.fromEntries(Array.from({ length: 24 }, (_, i) => ['r' + i, { typed: 'Pregunta ' + i, stamp: 's', run: run('r' + i, 'x'.repeat(48_000)) }]));
  const kept = keepTurns(messages)!;
  assert.ok(JSON.stringify(kept).length <= draftVaultLimits.value);
  assert.deepEqual(Object.keys(kept), Object.keys(messages), 'todos los turnos, en orden');
  assert.ok(kept.r23?.run && kept.r21?.run && !kept.r0?.run);
  const huge = Object.fromEntries(Array.from({ length: 24 }, (_, i) => ['r' + i, { typed: 'y'.repeat(16_000) }]));
  assert.ok(JSON.stringify(keepTurns(huge)).length <= draftVaultLimits.value);
  assert.ok(Object.hasOwn(keepTurns(huge)!, 'r23') && !Object.hasOwn(keepTurns(huge)!, 'r0'));
});

test('Lo que se está escribiendo siempre cabe aunque haya muchos borradores apartados', () => {
  const saved = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['r' + i, { prompt: i + 'z'.repeat(16_000), file: '' }]));
  const kept = readChat(disk(keepChat({ ...emptyChat, prompt: 'Actual', saved })))!;
  assert.ok(JSON.stringify(kept).length <= draftVaultLimits.value);
  assert.equal(kept.prompt, 'Actual');
  assert.ok(kept.saved?.r29 && !kept.saved.r0);
});

test('Abrir otra conversación aparta lo escrito sin perder el borrador que ya esperaba', () => {
  assert.deepEqual(setAside({ ...emptyChat }), {});
  assert.deepEqual(setAside({ ...emptyChat, prompt: 'Uno', file: 'a.md' }), { new: { prompt: 'Uno', file: 'a.md' } });
  assert.deepEqual(setAside({ ...emptyChat, prompt: 'Dos', saved: { new: { prompt: 'Uno', file: 'a.md' }, r1: { prompt: 'Otro', file: '' } } }),
    { new: { prompt: 'Uno\n\nDos', file: 'a.md' }, r1: { prompt: 'Otro', file: '' } });
  assert.deepEqual(setAside({ ...emptyChat, saved: { new: { prompt: 'Uno', file: '' } } }), { new: { prompt: 'Uno', file: '' } });
  assert.deepEqual(setAside({ ...emptyChat, prompt: 'Dos', history: 'r1' }), { r1: { prompt: 'Dos', file: '' } });
  assert.deepEqual(setAside({ ...emptyChat, history: 'r1' }), {});
});

test('Al cambiar de cliente el texto y su adjunto acompañan a la persona', () => {
  const place = { projectId: 'viaje' };
  const read = (client: 'codex' | 'claude') => chats.get()[chatKey(place, client)] ?? emptyChat;
  assert.equal(clientAt(place), 'codex');
  writeChat(chatKey(place, 'codex'), { prompt: 'Revisa el acceso', file: 'README.md', history: 'r1', notice: 'Tu mensaje se conserva.' });
  assert.equal(unsentAt(place), true);
  assert.equal(changeClient(place, 'claude'), undefined);
  assert.equal(clientAt(place), 'claude');
  assert.deepEqual([read('claude').prompt, read('claude').file, read('claude').history], ['Revisa el acceso', 'README.md', undefined]);
  assert.deepEqual([read('codex').prompt, read('codex').file, read('codex').history, read('codex').notice], ['', '', 'r1', '']);
  changeClient(place, 'codex');
  assert.equal(read('codex').prompt, 'Revisa el acceso');
  assert.equal(read('claude').prompt, '');
});

test('Nunca pisa otro borrador ni se lleva un envío en curso', () => {
  const place = { projectId: 'conflicto' };
  const codex = chatKey(place, 'codex'), claude = chatKey(place, 'claude');
  writeChat(codex, { prompt: 'Nuevo' });
  writeChat(claude, { prompt: 'Anterior' });
  assert.equal(changeClient(place, 'claude'), 'stayed');
  assert.deepEqual([chats.get()[codex]?.prompt, chats.get()[claude]?.prompt], ['Nuevo', 'Anterior']);
  writeChat(claude, { pending: { prior: [], body: 'Anterior', typed: 'Anterior', file: '' } });
  assert.equal(unsentAt(place), true);
  assert.equal(changeClient(place, 'codex'), undefined, 'lo que ya se envió se queda con su cliente, sin aviso');
  assert.deepEqual([chats.get()[codex]?.prompt, chats.get()[claude]?.prompt], ['Nuevo', 'Anterior']);
  writeChat(claude, { prompt: '' });
  assert.equal(changeClient(place, 'claude'), 'stayed', 'un cliente ocupado no recibe texto');
  assert.equal(chats.get()[codex]?.prompt, 'Nuevo');
});

test('Antigravity recibe el texto en la conversación abierta y el adjunto espera en su cliente', () => {
  const place = { projectId: 'agy' };
  const codex = chatKey(place, 'codex');
  changeClient(place, 'codex');
  writeChat(codex, { prompt: 'Planea la entrega', file: 'plan.md' });
  changeClient(place, 'gemini');
  assert.equal(agyDrafts.get()[JSON.stringify(['agy', ''])], 'Planea la entrega');
  assert.equal(agyThreads.get().agy, '', 'fija el chat nuevo para que otra tarea no oculte el texto');
  assert.deepEqual([chats.get()[codex]?.prompt, chats.get()[codex]?.file], ['', 'plan.md']);
  changeClient(place, 'antigravity');
  assert.equal(agyDrafts.get()[JSON.stringify(['agy', ''])], 'Planea la entrega', 'Gemini y Antigravity comparten conversación');
  changeClient(place, 'codex');
  assert.deepEqual([chats.get()[codex]?.prompt, chats.get()[codex]?.file], ['Planea la entrega', 'plan.md']);
  assert.equal(agyDrafts.get()[JSON.stringify(['agy', ''])], '');
  agyThreads.set(all => ({ ...all, agy: 'tarea' }));
  changeClient(place, 'antigravity');
  assert.equal(agyDrafts.get()[JSON.stringify(['agy', 'tarea'])], 'Planea la entrega');
});

test('Un adjunto que espera sin texto también es un borrador: ni recibe otro mensaje ni se sustituye', () => {
  for (const file of ['', 'nuevo.txt']) {
    const place = { projectId: 'adjunto ' + file };
    const codex = chatKey(place, 'codex'), claude = chatKey(place, 'claude');
    const both = () => [codex, claude].map(key => [chats.get()[key]?.prompt ?? '', chats.get()[key]?.file ?? '']);
    changeClient(place, 'claude');
    writeChat(claude, { file: 'anterior.txt' });
    assert.equal(changeClient(place, 'codex'), undefined, 'sin texto no hay nada que llevar');
    writeChat(codex, { prompt: 'Otra cosa', file });
    assert.equal(changeClient(place, 'claude'), 'stayed');
    assert.deepEqual(both(), [['Otra cosa', file], ['', 'anterior.txt']]);
    writeChat(claude, { file: '' });
    changeClient(place, 'codex');
    assert.equal(changeClient(place, 'claude'), undefined, 'sin nada esperando, el mensaje se traslada');
    assert.deepEqual(both(), [['', ''], ['Otra cosa', file]]);
  }
});

test('Lo escrito en Antigravity no se une a un adjunto ajeno, y lo que salió de su cliente vuelve con el suyo', () => {
  const place = { projectId: 'espera' };
  const codex = chatKey(place, 'codex'), claude = chatKey(place, 'claude'), agy = JSON.stringify(['espera', '']);
  const all = () => [...[codex, claude].map(key => [chats.get()[key]?.prompt ?? '', chats.get()[key]?.file ?? '']), agyDrafts.get()[agy] ?? ''];
  const type = (text: string) => agyDrafts.set(old => ({ ...old, [agy]: text }));
  changeClient(place, 'claude');
  writeChat(claude, { file: 'anterior.txt' });
  changeClient(place, 'antigravity');
  type('Otra cosa');
  assert.equal(changeClient(place, 'claude'), 'stayed');
  assert.deepEqual(all(), [['', ''], ['', 'anterior.txt'], 'Otra cosa']);
  type('');
  writeChat(claude, { prompt: 'Resume esto' });
  changeClient(place, 'antigravity');
  type('Resume esto en una página');
  assert.equal(changeClient(place, 'claude'), undefined, 'corregido allí sigue siendo el mismo mensaje');
  assert.deepEqual(all(), [['', ''], ['Resume esto en una página', 'anterior.txt'], '']);
  changeClient(place, 'gemini');
  assert.equal(changeClient(place, 'codex'), undefined);
  assert.deepEqual(all(), [['Resume esto en una página', 'anterior.txt'], ['', ''], ''], 'también si va a otro cliente que admite adjuntos');
  changeClient(place, 'antigravity');
  type('');
  type('Lo siguiente');
  assert.equal(changeClient(place, 'codex'), 'stayed', 'enviado o borrado aquel mensaje, el adjunto no es del siguiente');
  assert.deepEqual(all(), [['', 'anterior.txt'], ['', ''], 'Lo siguiente']);
});

test('Un mensaje que Antigravity no llega a recibir sigue en su conversación nueva y vuelve con su adjunto', () => {
  const place = { projectId: 'primer envío' }, codex = chatKey(place, 'codex'), claude = chatKey(place, 'claude');
  const [fresh, created] = ['', 'tarea'].map(id => JSON.stringify([place.projectId, id])) as [string, string];
  for (const sent of [false, true]) {
    writeChat(codex, { prompt: 'Resume esto', file: 'informe.txt' });
    changeClient(place, 'codex');
    changeClient(place, 'antigravity');
    moveAgyDraft(fresh, created, 'Resume esto');
    agyThreads.set(all => ({ ...all, [place.projectId]: 'tarea' }));
    if (sent) agyDrafts.set(all => ({ ...all, [created]: '' }));
    assert.equal(changeClient(place, 'claude'), undefined);
    assert.deepEqual([codex, claude].map(key => [chats.get()[key]?.prompt ?? '', chats.get()[key]?.file ?? '']),
      sent ? [['', 'informe.txt'], ['', '']] : [['', ''], ['Resume esto', 'informe.txt']]);
    writeChat(claude, { prompt: '', file: '' });
    agyThreads.set(all => ({ ...all, [place.projectId]: '' }));
  }
});

test('Cada proyecto recuerda su cliente, uno nuevo empieza con el último y los estudios van aparte', () => {
  const a = { projectId: 'A' }, b = { projectId: 'B' };
  const lienzo = { projectId: 'A', studio: { studio: 'LIENZO' as const, id: 'doc' } };
  changeClient(a, 'claude');
  assert.equal(clientAt(b), 'claude');
  changeClient(b, 'kimi');
  assert.deepEqual([clientAt(a), clientAt(b)], ['claude', 'kimi']);
  assert.equal(clientAt(lienzo), 'codex');
  changeClient(lienzo, 'claude');
  assert.equal(clientAt({ projectId: 'A', studio: { studio: 'LIENZO', id: 'otro' } }), 'claude');
  assert.equal(clientAt(b), 'kimi');
});

test('Un envío del chat libre que quedó en el aire pide comprobarse al volver', async () => {
  freeDrafts.set(all => ({ ...all, c1: { text: 'Hola', sending: 'd1', client: 'claude', model: 'opus', projectId: '', members: [{ client: 'codex', model: 'gpt' }] } }));
  await sent();
  assert.deepEqual(onDisk('free:c1'), { text: 'Hola', uncertain: 'd1', client: 'claude', model: 'opus', projectId: '', members: [{ client: 'codex', model: 'gpt' }] });
  freeDrafts.set(all => ({ ...all, c1: { text: '', client: 'claude', model: 'opus' } }));
  await sent();
  assert.equal(onDisk('free:c1'), undefined, 'un chat ya enviado no deja borrador');
});

test('ARCONTE vuelve al chat que quedó a medias, y solo si sigue disponible', () => {
  const atlas = { id: 'atlas', root: 'C:/atlas' };
  assert.equal(unfinishedPlace([atlas]), undefined);
  const free = { chat: 'c2', projectId: '', mode: 'direct' as const };
  lastPlace.set({ last: free });
  assert.equal(unfinishedPlace([atlas]), undefined, 'sin nada escrito se empieza en un chat nuevo');
  freeDrafts.set(all => ({ ...all, c2: { text: 'A medias' } }));
  assert.deepEqual(unfinishedPlace([]), free);
  const project = { chat: null, projectId: 'atlas', mode: 'direct' as const };
  lastPlace.set({ last: project });
  assert.equal(unfinishedPlace([atlas]), undefined);
  changeClient({ projectId: 'atlas' }, 'claude');
  writeChat(chatKey({ projectId: 'atlas' }, 'claude'), { prompt: 'Otra a medias' });
  assert.deepEqual(unfinishedPlace([atlas]), project);
  assert.equal(unfinishedPlace([]), undefined, 'un proyecto retirado no se reabre');
  const work = { ...project, mode: 'auto' as const };
  lastPlace.set({ last: work });
  assert.equal(unfinishedPlace([atlas]), undefined);
  workDrafts.set({ [JSON.stringify(['atlas', 'C:/atlas', 'auto'])]: { prompt: 'Reparte', files: '', agent: 'codex' } });
  assert.deepEqual(unfinishedPlace([atlas]), work);
});

test('Un encargo a medias conserva fuentes, modelos y el reparto que se estaba editando', async () => {
  const edit = { id: 'w', jobs: [{ agent: 'codex' as const, instruction: 'Revisa' }] };
  const draft = { prompt: 'Reparte', files: 'a.ts', agent: 'claude-code' as const, models: { codex: 'gpt' }, pendingEdit: edit };
  workDrafts.set({ w: draft, vacio: { prompt: '', files: '', agent: 'codex' } });
  await sent();
  assert.deepEqual(onDisk('work:w'), draft);
  assert.equal(onDisk('work:vacio'), undefined);
});
