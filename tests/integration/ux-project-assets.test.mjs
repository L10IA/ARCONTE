import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterProjectAssets, loadProjectAssets } from '../../apps/desktop/src/renderer/production/project-assets.ts';

function registry(calls) {
  return {
    deliverables: {
      listProjectSummaries(projectId) {
        calls.push(['deliverables', projectId]);
        return [
          { projectId: 'A', id: '1', title: 'Informe de ejecución', currentVersion: 3, sourceStatus: 'missing' },
          { projectId: 'B', id: '2', title: 'Presupuesto privado', currentVersion: 1, sourceStatus: null },
        ];
      },
    },
    lienzo: {
      listDocuments(projectId) {
        calls.push(['documents', projectId]);
        return [
          { projectId: 'A', id: '1', name: 'Acceso', revision: 7, frameCount: 1 },
          { projectId: 'B', id: '2', name: 'Panel', revision: 1, frameCount: 3 },
        ];
      },
    },
    artifactRegistry: {
      countByProject(projectId) {
        calls.push(['registry', projectId]);
        return { projectId, count: projectId === 'C' ? 0 : 1 };
      },
    },
  };
}

test('Activos pide cada fuente para el proyecto fijo y descarta datos ajenos incluso si recibe una lista global', async () => {
  const calls = [];
  const result = await loadProjectAssets(registry(calls), 'A', new AbortController().signal);
  assert.deepEqual(calls, [['deliverables', 'A'], ['documents', 'A'], ['registry', 'A']]);
  assert.deepEqual(result.unavailable, []);
  assert.equal(result.registered, 1);
  assert.deepEqual(result.items.map(item => item.name), ['Acceso', 'Informe de ejecución']);
  assert.doesNotMatch(JSON.stringify(result), /interno|privado|Panel/);
  assert.deepEqual(filterProjectAssets(result.items, ' EJECUCION '), [result.items[1]]);
  assert.deepEqual(filterProjectAssets(result.items, 'fuente'), [result.items[1]]);
  assert.deepEqual(filterProjectAssets(result.items, 'revisión 7'), [result.items[0]]);
});

test('Activos evita peticiones sin destino y descarta la respuesta tardía de A después de cambiar a B', async () => {
  const calls = [];
  const api = registry(calls);
  const a = new AbortController();
  for (const id of ['', ' ', ' A']) assert.equal(await loadProjectAssets(api, id, a.signal), null);
  assert.deepEqual(calls, []);
  const pending = Promise.withResolvers();
  const delayed = loadProjectAssets({ ...api, lienzo: { listDocuments: () => pending.promise } }, 'A', a.signal);
  a.abort();
  const current = await loadProjectAssets(api, 'B', new AbortController().signal);
  pending.resolve([{ projectId: 'A', name: 'Acceso', id: '1', revision: 2, frameCount: 1 }]);
  assert.equal(await delayed, null);
  assert.deepEqual(current.items.map(item => item.name), ['Panel', 'Presupuesto privado']);
});

test('Activos conserva las fuentes disponibles y distingue fallo del registro de un recuento vacío', async () => {
  const api = registry([]);
  api.lienzo.listDocuments = async () => { throw new Error('detalle privado'); };
  api.artifactRegistry.countByProject = () => { throw new Error('sin acceso'); };
  const result = await loadProjectAssets(api, 'A', new AbortController().signal);
  assert.deepEqual(result.unavailable, ['LIENZO', 'Archivos registrados']);
  assert.equal(result.registered, null);
  assert.deepEqual(result.items.map(item => item.name), ['Informe de ejecución']);
  assert.doesNotMatch(JSON.stringify(result), /detalle privado|sin acceso/);
  const mismatched = registry([]);
  mismatched.artifactRegistry.countByProject = () => ({ projectId: 'B', count: 99 });
  const partial = await loadProjectAssets(mismatched, 'A', new AbortController().signal);
  assert.deepEqual(partial.unavailable, ['Archivos registrados']);
  assert.equal(partial.registered, null);
  const empty = await loadProjectAssets(registry([]), 'C', new AbortController().signal);
  assert.deepEqual(empty, { items: [], unavailable: [], registered: 0 });
});
