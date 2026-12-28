import assert from 'node:assert/strict';
import test from 'node:test';
import { searchTools } from '../../apps/desktop/src/renderer/studios/forge/forge-search.ts';
import type { ForgeTool } from '../../apps/desktop/src/renderer/studios/forge/use-forge-inventory.ts';

const included: ForgeTool[] = [
  { id: 'external', kind: 'included', name: 'Adaptar una herramienta', description: 'Prepara una ficha o revisa adaptadores.', state: 'Revisión' },
  { id: 'pdf', kind: 'included', name: 'PDF composer', description: 'Reorder pages.', state: 'Local' },
  { id: 'image', kind: 'included', name: 'Optimizador de imágenes', description: 'Cambia el formato.', state: 'Local' },
  { id: 'visual', kind: 'included', name: 'Visual studio', description: 'Review the queue.', state: 'Assets' },
  { id: 'workflows', kind: 'included', name: 'Flujos', description: 'Compara alternativas.', state: 'Plantillas' },
];

test('FORJA ordena por intención y reconoce ambos idiomas con independencia del texto visible', () => {
  for (const [query, expected] of Object.entries({
    'Reducir el peso de una foto': 'image',
    'Reduce a photo’s file size': 'image',
    'REDIMENSIONAR una fotografía': 'image',
    'anotar una imagen': 'visual',
    'Annotate an image': 'visual',
    'Anotar una foto': 'visual',
    'cola de producción': 'visual',
    'Unir varios PDF': 'pdf',
    'Merge PDF files': 'pdf',
    'comparar plantillas': 'workflows',
    'CSV': 'external',
    'Convert CSV to JSON': 'external',
  })) {
    assert.equal(searchTools(included, query)[0]?.id, expected, query);
  }
  assert.deepEqual(searchTools(included, '   '), included);
  for (const query of ['Necesito una calculadora', 'I need a calculator', 'por favor una', 'la', '!?']) {
    assert.deepEqual(searchTools(included, query), [], query);
  }
});

test('FORJA distingue etiquetas, comandos con signos y nombres sin acento sin sugerir comandos inactivos', () => {
  const plugin: ForgeTool = { id: 'plugin:demo', kind: 'plugin', name: 'Álbum', description: 'Clasifica notas', state: 'Disponible',
    command: { id: 'plugin:demo', kind: 'plugin', name: 'Álbum', command: 'ordenar-2', revision: 'r1', description: 'Clasifica notas' } };
  const remote: ForgeTool = { id: 'image', kind: 'remote', name: 'Clima', description: 'Pronóstico', state: 'Revisión pendiente' };
  const tools = [...included, plugin, remote];
  for (const query of ['album', 'PLUGINS', 'ordenar-2', '/ordenar-2', '/ordenar-', '/']) {
    assert.deepEqual(searchTools(tools, query), [plugin], query);
  }
  for (const query of ['servidor MCP remoto', 'remote server', 'pronostico']) {
    assert.deepEqual(searchTools(tools, query), [remote], query);
  }
  assert.deepEqual(searchTools(tools, '/clima'), []);
  assert.deepEqual(searchTools(tools, '/ordenar.2'), []);
  assert.deepEqual(searchTools([remote], 'comprimir fotos'), []);
  assert.equal(searchTools(tools, 'ordenar')[0], plugin);
});
