import { testPolicy } from './mcp-test-policy.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import {
  collectProjectInstructions,
  createClaudeCodeMcpServer,
} from '../../packages/mcp-bridges/src/claude-code-mcp-server.mjs';

function workspace(t) {
  const base = mkdtempSync(join(resolve(tmpdir()), 'arconte-fase6-claude-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const root = join(base, 'repo');
  const sub = join(root, 'paquete', 'interno');
  mkdirSync(join(root, '.git'), { recursive: true });
  mkdirSync(sub, { recursive: true });
  // Por encima de la raíz autorizada: no pertenece al proyecto delegado.
  writeFileSync(join(base, 'CLAUDE.md'), 'MARCA-FUERA');
  writeFileSync(join(root, 'CLAUDE.md'), 'MARCA-RAIZ');
  writeFileSync(join(root, 'paquete', 'CLAUDE.md'), 'MARCA-PAQUETE');
  writeFileSync(join(sub, 'CLAUDE.md'), 'MARCA-INTERNO');
  return { base, root, sub };
}

const texts = result => result.sections.map(section => section.text);

test('Fase 6 · las instrucciones se recogen desde la raíz autorizada hasta el cwd, sin subir más', t => {
  const w = workspace(t);
  assert.deepEqual(texts(collectProjectInstructions(w.sub, { root: w.root })), ['MARCA-RAIZ', 'MARCA-PAQUETE', 'MARCA-INTERNO']);
  assert.deepEqual(texts(collectProjectInstructions(w.root, { root: w.root })), ['MARCA-RAIZ']);
  if (process.platform === 'win32') {
    // La comparación de la raíz no depende de mayúsculas en Windows.
    assert.deepEqual(texts(collectProjectInstructions(w.sub, { root: w.root.toUpperCase() })), ['MARCA-RAIZ', 'MARCA-PAQUETE', 'MARCA-INTERNO']);
  }
});

test('Fase 6 · sin raíz, o con una raíz que no contiene al cwd, solo se lee el propio cwd', t => {
  const w = workspace(t);
  assert.deepEqual(texts(collectProjectInstructions(w.sub)), ['MARCA-INTERNO']);
  assert.deepEqual(texts(collectProjectInstructions(w.sub, { root: join(w.base, 'otro') })), ['MARCA-INTERNO']);
  assert.deepEqual(texts(collectProjectInstructions(w.sub, { root: w.sub + '-vecino' })), ['MARCA-INTERNO']);
});

test('Fase 6 · claude_ask no envía al proveedor un CLAUDE.md de fuera del proyecto', async t => {
  const w = workspace(t);
  let seen = null;
  const server = createClaudeCodeMcpServer({
    policy: testPolicy(w.root),
    executable: 'claude.exe',
    runProcess: async ({ args }) => {
      if (args.includes('auth')) return { exitCode: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' };
      seen = readFileSync(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8');
      return { exitCode: 0, stdout: JSON.stringify({ type: 'result', session_id: '12345678-1111-4111-8111-123456789abc', result: 'listo' }), stderr: '', durationMs: 1 };
    },
  });
  const response = await server.handleMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'claude_ask', arguments: { cwd: w.sub, prompt: 'Resume' } },
  });
  assert.equal(response.result.structuredContent.ok, true);
  assert.ok(seen, 'Las instrucciones del proyecto se siguen pasando por archivo');
  const order = ['MARCA-RAIZ', 'MARCA-PAQUETE', 'MARCA-INTERNO'].map(mark => seen.indexOf(mark));
  assert.ok(order.every(index => index >= 0), seen);
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'De la raíz autorizada al cwd');
  assert.ok(!seen.includes('MARCA-FUERA'), 'No sube por encima de la raíz autorizada');
});
