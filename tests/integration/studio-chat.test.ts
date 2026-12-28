import test from 'node:test';
import assert from 'node:assert/strict';
import { forgeTarget, lienzoTarget, type LienzoChatArgs } from '../../apps/desktop/src/renderer/studio-chat-targets.ts';
import { toolProduct } from '../../apps/desktop/src/renderer/ui/product-origin.ts';
import { nativeThread, reconcileChat, visibleRuns, type ChatDraft, type Run } from '../../apps/desktop/src/renderer/chat-session-model.ts';

test('Los productos se identifican por servidor y herramienta, nunca por el texto de una conversación', () => {
  const toolCallId = 'turn-3';
  for (const tool of ['list_documents', 'get_document', 'apply_ops', 'undo', 'compile_preview']) {
    assert.equal(toolProduct({ toolCallId, server: 'arconte-lienzo-live', name: 'lienzo_' + tool }), 'LIENZO');
    assert.equal(toolProduct({ toolCallId, name: 'mcp__arconte-lienzo-live__lienzo_' + tool }), 'LIENZO');
  }
  assert.equal(toolProduct({ toolCallId, serverName: 'forja_123456abcdef', tool: 'crc32' }), 'FORJA');
  assert.equal(toolProduct({ toolCallId, name: 'mcp__forja_123456abcdef__crc32' }), 'FORJA');
  assert.equal(toolProduct({ toolCallId, text: 'FORJA', title: 'LIENZO', name: 'read_file' }), undefined);
  assert.equal(toolProduct({ toolCallId, server: 'otro', name: 'mcp__arconte-lienzo-live__lienzo_undo' }), undefined);
  assert.equal(toolProduct({ toolCallId, server: 'forja_123456abcdef', tool: 'lienzo_undo' }), undefined);
  assert.equal(toolProduct({ server: 'arconte-lienzo-live', tool: 'lienzo_undo' }), undefined);
});

function selection(locked = false): LienzoChatArgs {
  return {
    busy: false, frameId: 'frame', selectedNodeId: 'text',
    doc: {
      id: 'doc', projectId: 'project', revision: 9,
      frames: [{ id: 'frame', name: 'Portada', width: 800, height: 600, x: 32, y: 24, background: '#FFFFFF' }],
      nodes: [
        { id: 'text', frameId: 'frame', kind: 'text', name: 'Título', text: 'Jueves', x: 0, y: 0, width: 100, height: 56,
          locked, style: { fontSize: 20, fill: '#FFFFAA' } },
        { id: 'photo', kind: 'image', name: 'Capa confidencial', imageRelativePath: 'privado.png' },
      ],
    } as LienzoChatArgs['doc'],
    apply: async () => { assert.fail('No debe aplicar la propuesta sin confirmación'); },
  };
}

test('LIENZO comparte la selección editable y conserva los estilos al aplicar en su versión', async () => {
  const applied: unknown[] = [];
  const target = lienzoTarget({ ...selection(), apply: async (...args) => { applied.push(args); } })!;
  assert.doesNotMatch(target.context, /privado|confidencial|imageRelativePath|projectId|frameId/);
  const proposal = target.propose('{"changes":{"fuente":28,"texto":"Viernes"}}');
  assert.deepEqual(proposal.changes, [['fuente','20','28'],['texto','Jueves','Viernes']]);
  assert.equal(applied.length, 0);
  await proposal.apply();
  assert.deepEqual(applied, [[[{
    type: 'update-node', nodeId: 'text', patch: { text: 'Viernes', style: { fontSize: 28, fill: '#FFFFAA' } },
  }],9]]);
});

test('LIENZO rechaza capas bloqueadas, campos ajenos, colores CSS arbitrarios y medidas incompatibles', () => {
  assert.equal(lienzoTarget(selection(true)), null);
  assert.equal(lienzoTarget({ ...selection(), selectedNodeId: 'missing' }), null);
  const target = lienzoTarget(selection())!;
  for (const changes of [{}, { alto: -8 }, { ancho: '250' }, { x: 1.5 }, { fuente: 0 }, { nombre: '  ' },
    { relleno: 'url(image)' }, { fondo: '#ffffff' }, { texto: 'Jueves' }, { texto: 'ok', locked: false }]) {
    assert.throws(() => target.propose(JSON.stringify({changes})));
  }
});

test('LIENZO agrupa el título y el fondo en una sola operación reversible', async () => {
  const batches: unknown[] = [];
  const target = lienzoTarget({ ...selection(), selectedNodeId: null, apply: async ops => { batches.push(ops.map(op => op.type)); } })!;
  await target.propose('{"changes":{"añadir título":"Invierno","fondo":"#243FAD"}}').apply();
  assert.deepEqual(batches, [['update-frame','add-node']]);
});

test('FORJA no acepta claves de ejecución, propiedades heredadas, caracteres de control ni tipos incorrectos', async () => {
  const updates: unknown[] = [];
  const target = forgeTarget({ projectId: 'p', title: 'Ficha', fields: { Objetivo:'Antes' }, apply: patch => updates.push(patch) });
  for (const reply of ['{"changes":{"__proto__":"x"}}','{"changes":{"Objetivo":1}}','{"changes":{"Objetivo":"ok"},"run":true}',
    '{"changes":{"Objetivo":"ok","comando":"x"}}',JSON.stringify({changes:{Objetivo:'oculto\u202e'}})]) {
    assert.throws(() => target.propose(reply));
  }
  const change = target.propose('{"changes":{"Objetivo":"Después"}}');
  assert.deepEqual(updates, []);
  await change.apply();
  assert.deepEqual(updates, [{ Objetivo: 'Después' }]);
});

test('El turno se vincula con su despacho y una cancelación conserva el último hilo y el borrador', () => {
  const draft: ChatDraft = { prompt:'Hola', file:'', history:'prev', messages:{},
    pending:{ prior:['prev'], body:'Hola', typed:'Hola', file:'', harnessRunId:'desktop:own' } };
  const prior = { id:'prev', profileId:'desktop:codex', threadId:'thread', dispatchAccountKey:'account', status:'completed', ephemeral:false } as Run;
  assert.equal(nativeThread(prior), 'thread');
  assert.equal(nativeThread({ ...prior, dispatchAccountKey: null }), null);
  const other = { id:'other', prompt:'Hola', file:'', status:'completed', harnessRunId:'desktop:other' } as Run;
  assert.equal(reconcileChat(draft, [other, prior]), draft);
  const cancelled = { ...other, id:'own', status:'cancelled', harnessRunId:'desktop:own' } as Run;
  const retried = reconcileChat({ ...draft, pending: { ...draft.pending!, prior: ['own', 'other', 'prev'] } },
    [other, { ...cancelled, status: 'completed' }, prior]);
  assert.equal(retried.history, 'own');
  assert.equal(retried.pending, undefined);
  const next = reconcileChat(draft,[other,cancelled,prior]);
  assert.equal(next.history, 'prev');
  assert.equal(next.prompt, 'Hola');
  assert.deepEqual(visibleRuns(next,[other,cancelled,prior],false).map(row => row.id), ['prev','own']);
});
