import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { testPolicy } from './mcp-test-policy.mjs';
import { createWorkersMcpServer } from '../../packages/mcp-bridges/src/workers-mcp-server.mjs';

// Proveedor HTTP falso en 127.0.0.1: ningún caso llama a una API real.
const KEY = ['llave', 'lote', 'ficticia', 'R8W'].join('-');
const PRIVATE = ['persona', 'ejemplo.invalid'].join('@');
const completion = content => JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] });
const call = async (server, name, args) =>
  (await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;

async function setup(t, respond) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-f6-lote-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'proyecto');
  mkdirSync(join(root, 'sub'), { recursive: true });
  mkdirSync(join(base, 'llaves'));
  const keyFile = join(base, 'llaves', 'clave.txt');
  writeFileSync(keyFile, KEY + '\n');
  const http = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(completion(respond(JSON.parse(body).messages[1].content)));
    });
  });
  await new Promise(done => http.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => http.close(done)));
  const server = createWorkersMcpServer({
    policy: testPolicy(root, { access: 'read-write' }),
    env: { ARCONTE_WORKER_BASE_URL: `http://127.0.0.1:${http.address().port}/v1`, ARCONTE_WORKER_API_KEY_FILE: keyFile },
    retryBaseMs: 0, sleep: async () => {},
  });
  return { root, server };
}

test('F6-LOTE: un resultado con datos privados se retiene solo, y se conservan los recibos de lo escrito', async t => {
  const s = await setup(t, prompt => prompt === 'privado' ? 'Escribe a ' + PRIVATE : 'respuesta ' + prompt);
  const answer = await call(s.server, 'worker_batch', { concurrency: 1, tasks: [
    { prompt: 'archivo', model: 'modelo-a', outputFile: 'sub/escrito.txt' },
    { prompt: 'privado', model: 'modelo-a' },
    { prompt: 'limpio', model: 'modelo-a' },
  ] });

  const wire = JSON.stringify(answer);
  assert.ok(!wire.includes(PRIVATE), 'el dato privado no sale del puente');
  assert.equal(answer.isError, undefined, answer.content[0].text);
  assert.equal(readFileSync(join(s.root, 'sub', 'escrito.txt'), 'utf8'), 'respuesta archivo');

  const [written, withheld, clean] = answer.structuredContent.results;
  assert.equal(written.ok, true);
  assert.equal(written.written, true, 'el recibo de la escritura llega al cliente');
  assert.equal(written.bytes, Buffer.byteLength('respuesta archivo'));

  assert.equal(withheld.ok, false);
  assert.equal(withheld.withheld, true, 'se marca qué resultado se retuvo');
  assert.equal(withheld.content, undefined);
  assert.match(withheld.error, /privacidad/);

  assert.equal(clean.ok, true);
  assert.equal(clean.content, 'respuesta limpio');
  assert.equal(answer.structuredContent.succeeded, 2);
  assert.equal(answer.structuredContent.failed, 1);
});

test('F6-LOTE: si todo se retiene, el lote es un error pero conserva qué se ejecutó', async t => {
  const s = await setup(t, () => 'Contacto ' + PRIVATE);
  const answer = await call(s.server, 'worker_batch', { tasks: [{ prompt: 'uno', model: 'modelo-a' }, { prompt: 'dos', model: 'modelo-a' }] });
  assert.ok(!JSON.stringify(answer).includes(PRIVATE));
  assert.equal(answer.isError, true);
  assert.equal(answer.structuredContent.total, 2);
  assert.ok(answer.structuredContent.results.every(result => result.withheld === true && result.content === undefined));
});
