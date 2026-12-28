import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtifactQueryFilter, ArtifactRecord } from '../../packages/contracts/src/artifact.ts';
import {
  deleteReviewed, formatBytes, inventoryPage, listInventory,
} from '../../apps/desktop/src/renderer/studios/qa-queue/artifact-inventory.ts';

function example(index: number, projectId: string | null = 'A'): ArtifactRecord {
  return {
    id: 'id-' + index, projectId, originalName: 'Guía ' + index + '.pdf',
    sha256: index.toString(16).padStart(64, 'a'), kind: index % 2 ? 'document' : 'report',
    byteSize: 1024 * index, mimeType: 'application/pdf', createdAt: new Date(Date.UTC(2026, 11, index)).toISOString(),
    blobRelativePath: 'anexo', taskId: null, runId: null, sourceTag: null,
  };
}

test('Inventario · A y B solicitan solo su proyecto aunque el servicio devuelva filas de otro ámbito', async () => {
  const calls: Array<ArtifactQueryFilter | undefined> = [];
  const data = [example(1), example(2, 'B'), example(3, null)];
  const api = { listArtifacts: async (query?: ArtifactQueryFilter) => { calls.push(query); return data; } };
  assert.deepEqual(await listInventory(api, 'project', ''), []);
  assert.deepEqual(await listInventory(api, 'project', 'A'), [data[0]]);
  assert.deepEqual(await listInventory(api, 'project', 'B'), [data[1]]);
  assert.deepEqual(calls, [{ projectId: 'A' }, { projectId: 'B' }]);
  assert.deepEqual(await listInventory(api, 'unassigned', 'B'), [data[2]]);
  assert.deepEqual(await listInventory(api, 'global', 'B'), data);
  assert.deepEqual(calls.slice(2), [{ projectId: null }, undefined]);
});

test('Inventario · busca por nombre, tipo, MIME y SHA-256, ordena y ajusta la página sin mutar las filas', () => {
  const data = Array.from({ length: 23 }, (_, index) => example(index + 1));
  const first = inventoryPage(data, '', 'newest', 1);
  assert.equal(first.pages, 3);
  assert.equal(first.rows.length, 10);
  assert.equal(first.rows[0]?.id, 'id-23');
  assert.equal(inventoryPage(data, 'guia INFORME', 'name', 1).rows[0]?.id, 'id-2');
  assert.equal(inventoryPage(data, 'application/pdf', 'size', 3).rows.length, 3);
  assert.deepEqual(inventoryPage(data, data[10]!.sha256.toUpperCase(), 'kind', 3).rows, [data[10]]);
  assert.equal(inventoryPage(data, 'ausente', 'oldest', 2).count, 0);
  assert.equal(data[0]?.id, 'id-1');
  assert.equal(formatBytes(2 * 1024 * 1024), '2 MiB');
});

test('Inventario · el cambio A → B durante la revisión y un registro modificado invalidan la eliminación', async () => {
  const a = example(1);
  let scope = 'A';
  let reads = 0;
  const deleted: string[] = [];
  const api = {
    getArtifact: async () => { reads++; return a; },
    deleteArtifact: async (id: string) => {
      deleted.push(id);
      return { deletedId: id, removedBlob: false, remainingBlobRefs: 1 };
    },
  };
  const current = () => scope === 'A';
  const late = deleteReviewed(api, a, current);
  scope = 'B';
  await late;
  await deleteReviewed(api, a, current);
  assert.equal(reads, 1);
  scope = 'A';
  for (const patch of [{ projectId: 'B' }, { sha256: 'b'.repeat(64) }, { id: 'otro' }]) {
    await assert.rejects(deleteReviewed({ ...api, getArtifact: async () => ({ ...a, ...patch }) }, a, current), /cambió/);
  }
  assert.deepEqual(deleted, []);
  await deleteReviewed(api, a, current);
  assert.deepEqual(deleted, [a.id]);
});
