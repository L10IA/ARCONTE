import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { clearEditorDrafts, readEditorDraft, saveEditorDraft } from '../../apps/desktop/src/renderer/studios/project-editor/editor-drafts.ts';

const renderer = new URL('../../apps/desktop/src/renderer/', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, renderer), 'utf8');

test('M7: el borrador del editor sobrevive al desmontaje y se separa por proyecto', () => {
  clearEditorDrafts();
  const document = { relativePath: 'notas.md', content: 'original', sha256: 'a'.repeat(64), format: 'markdown' } as never;
  saveEditorDraft('p1', { path: 'notas.md', format: 'auto', document, content: 'editado sin guardar', summary: 'resumen' });
  saveEditorDraft('p2', { path: '', format: 'auto', document: null, content: '', summary: '' });
  assert.equal(readEditorDraft('p1')?.content, 'editado sin guardar');
  assert.equal(readEditorDraft('p1')?.summary, 'resumen');
  assert.equal(readEditorDraft('p2')?.document, null);
  assert.equal(readEditorDraft('otro'), undefined);
  for (let i = 0; i < 40; i++) saveEditorDraft(`x${i}`, { path: '', format: 'auto', document: null, content: '', summary: '' });
  assert.equal(readEditorDraft('p1'), undefined, 'los borradores tienen tope y salen los más antiguos');
  clearEditorDrafts();
});

test('M7: el panel del editor arranca con el borrador guardado y lo actualiza al editar', () => {
  const panel = source('studios/project-editor/ProjectEditorPanel.tsx');
  assert.match(panel, /readEditorDraft\(projectId\)/);
  assert.match(panel, /saveEditorDraft\(projectId, \{ path, format, document, content, summary \}\)/);
  assert.match(panel, /useState\(restored\?\.content \?\? ''\)/);
});

test('M13: QaQueuePanel no llama a un setState dentro del actualizador de otro', () => {
  const panel = source('qa-queue-panel.tsx');
  const updater = /setEvPlanId\(cur => \{[\s\S]*?\n\s{8}\}\);/.exec(panel)?.[0] ?? '';
  assert.equal(updater, '', 'setEvPlanId ya no usa un actualizador con efectos');
  assert.match(panel, /evPlanIdRef\.current/);
});

test('M9: el sondeo de Encuadre retira solo su propio aviso al leer con éxito', () => {
  const panel = source('screen-control-panel.tsx');
  assert.match(panel, /pollErrorRef\.current = message/);
  assert.match(panel, /setError\(current => \(current === stale \? '' : current\)\)/);
});
