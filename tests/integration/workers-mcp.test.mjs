import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { testEnv, testPolicy } from './mcp-test-policy.mjs';
import { PRIVACY_MESSAGE } from '../../packages/mcp-bridges/src/mcp-stdio.mjs';
import {
  createWorkersMcpServer,
  extractDraftForFile,
  stripOuterFence,
  stripReasoningBlocks,
} from '../../packages/mcp-bridges/src/workers-mcp-server.mjs';

const script = fileURLToPath(new URL('../../packages/mcp-bridges/src/workers-mcp-server.mjs', import.meta.url));
// Llave ficticia construida por partes para que los escáneres no la confundan con un secreto real.
const KEY = ['llave', 'centinela', 'ficticia', 'Q7Z'].join('-');
const PROFILES = JSON.stringify({ coder: ['modelo-a', 'modelo-b'] });
const rpc = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const call = async (server, name, args = {}) => (await server.handleMessage(rpc(1, name, args))).result;
const completion = content => JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 5 } });

async function provider(t, respond) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      const entry = { method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null };
      requests.push(entry);
      const answer = await respond(entry, requests.length);
      res.writeHead(answer.status ?? 200, { 'Content-Type': 'application/json', ...answer.headers });
      res.end(answer.body ?? '');
    });
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => server.close(done)));
  return { base: `http://127.0.0.1:${server.address().port}/v1`, origin: `http://127.0.0.1:${server.address().port}`, requests };
}

function workspace(t) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-workers-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'proyecto');
  const keys = join(base, 'llaves');
  mkdirSync(join(root, 'sub'), { recursive: true });
  mkdirSync(keys);
  const keyFile = join(keys, 'clave.txt');
  writeFileSync(keyFile, '# comentario\n\n' + KEY + '\n');
  writeFileSync(join(root, 'sub', 'entrada.txt'), 'const valor = 1;\n');
  return { base, root, keyFile };
}

async function setup(t, { access = 'read-write', env = {}, respond = () => ({ body: completion('hecho') }), sleep } = {}) {
  const w = workspace(t);
  const mock = await provider(t, respond);
  const waits = [];
  const server = createWorkersMcpServer({
    policy: testPolicy(w.root, { access }),
    env: { ARCONTE_WORKER_BASE_URL: mock.base, ARCONTE_WORKER_API_KEY_FILE: w.keyFile, ARCONTE_WORKER_PROFILES: PROFILES, ...env },
    retryBaseMs: 10,
    sleep: sleep ?? (async ms => { waits.push(ms); }),
  });
  return { ...w, mock, server, waits };
}

test('sin opciones de arranque el puente solo ofrece bridge_ping y rechaza opciones incompletas', t => {
  const w = workspace(t);
  const input = [rpc(1, 'bridge_ping'), { jsonrpc: '2.0', id: 2, method: 'tools/list' }, rpc(3, 'worker_ask', { prompt: 'hola', model: 'modelo-a' })]
    .map(row => JSON.stringify(row)).join('\n') + '\n';
  const env = { ...testEnv(w.base), ARCONTE_WORKER_BASE_URL: 'https://proveedor.invalid/v1', ARCONTE_WORKER_API_KEY: KEY };
  const ping = spawnSync(process.execPath, [script], { input, env, cwd: w.base, encoding: 'utf8', timeout: 8000, windowsHide: true });
  assert.equal(ping.status, 0, ping.stderr);
  assert.equal(ping.stderr, '');
  const [pong, list, ask] = ping.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(pong.result.structuredContent, { ok: true, mode: 'connection-only' });
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['bridge_ping']);
  assert.ok(ask.error);
  const rejected = spawnSync(process.execPath, [script, '--allow-project-data'], { input, env, cwd: w.base, encoding: 'utf8', timeout: 8000, windowsHide: true });
  assert.equal(rejected.status, 2);
  assert.match(rejected.stderr, /Configuración de delegación rechazada/);
  assert.ok(!rejected.stderr.includes(KEY));
});

test('sin URL o sin llave el puente se declara no configurado y no llama al proveedor', async t => {
  for (const env of [{ ARCONTE_WORKER_BASE_URL: '' }, { ARCONTE_WORKER_API_KEY_FILE: '' }]) {
    const s = await setup(t, { env });
    const status = await call(s.server, 'worker_status');
    assert.equal(status.structuredContent.configured, false);
    assert.match(status.structuredContent.problem, /no está configurado/);
    assert.ok(!JSON.stringify(status).includes(basename(s.base)));
    for (const [name, args] of [['worker_ask', { prompt: 'hola', model: 'modelo-a' }], ['worker_models', {}]]) {
      const answer = await call(s.server, name, args);
      assert.equal(answer.isError, true);
      assert.match(answer.content[0].text, /no está configurado/);
    }
    assert.equal(s.mock.requests.length, 0);
  }
});

test('las configuraciones inválidas se rechazan sin revelar rutas ni llaves', async t => {
  const w = workspace(t);
  const inside = join(w.root, 'clave-dentro.txt');
  writeFileSync(inside, KEY + '\n');
  const onlyComments = join(w.base, 'llaves', 'vacia.txt');
  writeFileSync(onlyComments, '# sin llave\n\n');
  const cases = [
    { ARCONTE_WORKER_BASE_URL: 'http://proveedor.invalid/v1' },
    { ARCONTE_WORKER_BASE_URL: 'ftp://127.0.0.1/v1' },
    { ARCONTE_WORKER_BASE_URL: 'https://usuario:clave@proveedor.invalid/v1' },
    { ARCONTE_WORKER_BASE_URL: 'https://proveedor.invalid/v1?destino=otro' },
    { ARCONTE_WORKER_BASE_URL: 'no es una url' },
    { ARCONTE_WORKER_PROFILES: '{"coder":' },
    { ARCONTE_WORKER_PROFILES: '{"coder":[]}' },
    { ARCONTE_WORKER_PROFILES: '{"coder":["modelo con espacios"]}' },
    { ARCONTE_WORKER_MAX_RETRIES: '9' },
    { ARCONTE_WORKER_TIMEOUT_SEC: '1' },
    { ARCONTE_WORKER_API_KEY: KEY },
    { ARCONTE_WORKER_API_KEY_FILE: 'llaves/clave.txt' },
    { ARCONTE_WORKER_API_KEY_FILE: inside },
    { ARCONTE_WORKER_API_KEY_FILE: onlyComments },
    { ARCONTE_WORKER_API_KEY_FILE: join(w.base, 'llaves', 'no-existe.txt') },
  ];
  const mock = await provider(t, () => ({ body: completion('no debería llegar') }));
  for (const override of cases) {
    const server = createWorkersMcpServer({
      policy: testPolicy(w.root),
      env: { ARCONTE_WORKER_BASE_URL: mock.base, ARCONTE_WORKER_API_KEY_FILE: w.keyFile, ARCONTE_WORKER_PROFILES: PROFILES, ...override },
      retryBaseMs: 0, sleep: async () => {},
    });
    const status = await call(server, 'worker_status');
    assert.equal(status.structuredContent.configured, false, JSON.stringify(override));
    const answer = await call(server, 'worker_ask', { prompt: 'hola', model: 'modelo-a' });
    assert.equal(answer.isError, true);
    for (const text of [JSON.stringify(status), JSON.stringify(answer)]) {
      assert.ok(!text.includes(KEY));
      assert.ok(!text.includes(basename(w.base)));
    }
  }
  assert.equal(mock.requests.length, 0);
});

test('worker_status informa la configuración sin llave ni ruta', async t => {
  const s = await setup(t);
  const status = await call(s.server, 'worker_status');
  assert.equal(status.structuredContent.configured, true);
  assert.equal(status.structuredContent.keySource, 'file');
  assert.equal(status.structuredContent.host, new URL(s.mock.base).host);
  assert.deepEqual(status.structuredContent.profiles, { coder: ['modelo-a', 'modelo-b'] });
  assert.ok(!JSON.stringify(status).includes(KEY));
  assert.ok(!JSON.stringify(status).includes(basename(s.base)));
  assert.equal(s.mock.requests.length, 0);
});

test('en solo lectura outputFile se rechaza antes de llamar al proveedor', async t => {
  const s = await setup(t, { access: 'read-only' });
  const single = await call(s.server, 'worker_ask', { prompt: 'Escribe', model: 'modelo-a', outputFile: 'sub/salida.txt' });
  assert.equal(single.isError, true);
  assert.match(single.content[0].text, /solo permite lectura/);
  const batch = await call(s.server, 'worker_batch', { tasks: [{ prompt: 'A', model: 'modelo-a' }, { prompt: 'B', model: 'modelo-a', outputFile: 'b.txt' }] });
  assert.equal(batch.isError, true);
  assert.match(batch.content[0].text, /solo permite lectura/);
  assert.equal(s.mock.requests.length, 0);
  const plain = await call(s.server, 'worker_ask', { prompt: 'Resume', model: 'modelo-a', inputFiles: ['sub/entrada.txt'] });
  assert.equal(plain.content[0].text, 'hecho');
  assert.equal(plain.structuredContent.origin, 'obrero');
  assert.match(s.mock.requests[0].body.messages[1].content, /const valor = 1;/);
  assert.deepEqual(readdirSync(join(s.root, 'sub')), ['entrada.txt']);
});

test('las rutas que salen del cwd, absolutas, UNC o con enlaces duros se rechazan antes de la red', async t => {
  const s = await setup(t);
  writeFileSync(join(s.base, 'fuera.txt'), 'externo\n');
  linkSync(join(s.root, 'sub', 'entrada.txt'), join(s.root, 'sub', 'duro.txt'));
  const absolute = process.platform === 'win32' ? 'C:/fuera.txt' : '/fuera.txt';
  const paths = ['../fuera.txt', 'sub/../../fuera.txt', 'sub/./entrada.txt', absolute, 'C:fuera.txt', '\\\\servidor\\recurso\\x.txt',
    '//servidor/recurso/x.txt', 'sub//entrada.txt', 'sub', 'sub/duro.txt', 'no-existe/x.txt', 'sub/no-existe.txt'];
  for (const path of paths) {
    const input = await call(s.server, 'worker_ask', { prompt: 'Lee', model: 'modelo-a', inputFiles: [path] });
    assert.equal(input.isError, true, path);
    assert.ok(!input.content[0].text.includes(basename(s.base)));
  }
  for (const path of ['../fuera.txt', absolute, 'sub', 'no-existe/salida.txt', 'sub/duro.txt']) {
    const output = await call(s.server, 'worker_ask', { prompt: 'Escribe', model: 'modelo-a', outputFile: path });
    assert.equal(output.isError, true, path);
  }
  const many = await call(s.server, 'worker_ask', { prompt: 'Lee', model: 'modelo-a', inputFiles: Array(9).fill('sub/entrada.txt') });
  assert.equal(many.isError, true);
  writeFileSync(join(s.root, 'grande.txt'), 'a'.repeat(256 * 1024 + 1));
  assert.equal((await call(s.server, 'worker_ask', { prompt: 'Lee', model: 'modelo-a', inputFiles: ['grande.txt'] })).isError, true);
  writeFileSync(join(s.root, 'binario.bin'), Buffer.from([0xff, 0xfe, 0x00, 0x81]));
  assert.equal((await call(s.server, 'worker_ask', { prompt: 'Lee', model: 'modelo-a', inputFiles: ['binario.bin'] })).isError, true);
  assert.equal(readFileSync(join(s.base, 'fuera.txt'), 'utf8'), 'externo\n');
  assert.equal(s.mock.requests.length, 0);
});

test('un enlace simbólico a un archivo externo se rechaza antes de la red', async t => {
  const s = await setup(t);
  writeFileSync(join(s.base, 'fuera.txt'), 'externo\n');
  if (!createTestSymlink(t, join(s.base, 'fuera.txt'), join(s.root, 'enlace.txt'), 'file')) return;
  const answer = await call(s.server, 'worker_ask', { prompt: 'Lee', model: 'modelo-a', inputFiles: ['enlace.txt'] });
  assert.equal(answer.isError, true);
  const output = await call(s.server, 'worker_ask', { prompt: 'Escribe', model: 'modelo-a', outputFile: 'enlace.txt' });
  assert.equal(output.isError, true);
  assert.equal(readFileSync(join(s.base, 'fuera.txt'), 'utf8'), 'externo\n');
  assert.equal(s.mock.requests.length, 0);
});

test('una junction o enlace de carpeta dentro del proyecto se rechaza antes de la red', async t => {
  const s = await setup(t);
  const outside = join(s.base, 'externa');
  mkdirSync(outside);
  writeFileSync(join(outside, 'x.txt'), 'externo\n');
  if (!createTestSymlink(t, outside, join(s.root, 'enlace'), process.platform === 'win32' ? 'junction' : 'dir')) return;
  for (const args of [{ inputFiles: ['enlace/x.txt'] }, { outputFile: 'enlace/y.txt' }]) {
    const answer = await call(s.server, 'worker_ask', { prompt: 'Lee', model: 'modelo-a', ...args });
    assert.equal(answer.isError, true);
  }
  const viaCwd = await call(s.server, 'worker_ask', { prompt: 'Lee', model: 'modelo-a', cwd: join(s.root, 'enlace'), inputFiles: ['x.txt'] });
  assert.equal(viaCwd.isError, true);
  assert.deepEqual(readdirSync(outside), ['x.txt']);
  assert.equal(s.mock.requests.length, 0);
});

test('un archivo de contexto con datos privados no sale del equipo', async t => {
  const s = await setup(t);
  const samples = ['contacto: persona@example.invalid\n', 'Authorization: Bearer ' + 'tokenFicticio123\n', ['-----BEGIN ', 'PRIVATE KEY-----'].join('') + '\n'];
  for (const [index, sample] of samples.entries()) {
    writeFileSync(join(s.root, `privado-${index}.txt`), sample);
    const answer = await call(s.server, 'worker_ask', { prompt: 'Resume', model: 'modelo-a', inputFiles: ['sub/entrada.txt', `privado-${index}.txt`] });
    assert.equal(answer.isError, true);
    assert.equal(answer.content[0].text, PRIVACY_MESSAGE);
  }
  const batch = await call(s.server, 'worker_batch', { tasks: [{ prompt: 'A', model: 'modelo-a' }, { prompt: 'B', model: 'modelo-a', inputFiles: ['privado-0.txt'] }] });
  assert.equal(batch.isError, true);
  assert.equal(s.mock.requests.length, 0);
});

test('un cwd dentro de una carpeta de credenciales no autoriza leer ni escribir sus archivos', async t => {
  const s = await setup(t);
  for (const directory of ['.azure', '.docker', '.kube', '.terraform']) {
    const cwd = join(s.root, directory);
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'sample.txt'), 'dato de prueba');
    for (const args of [{ inputFiles: [`${directory}/sample.txt`] }, { cwd, outputFile: 'draft.txt' }]) {
      const answer = await call(s.server, 'worker_ask', { prompt: 'Procesa', model: 'modelo-a', ...args });
      assert.equal(answer.isError, true);
      assert.match(answer.content[0].text, /ruta sensible protegida/);
    }
  }
  assert.equal(s.mock.requests.length, 0);
});

test('una redirección a otro origen se rechaza sin seguirla', async t => {
  const other = await provider(t, () => ({ body: completion('otro origen') }));
  const s = await setup(t, { respond: () => ({ status: 302, headers: { Location: other.base + '/chat/completions' } }) });
  const answer = await call(s.server, 'worker_ask', { prompt: 'Hola', profile: 'coder' });
  assert.equal(answer.isError, true);
  assert.match(answer.content[0].text, /redirección/);
  const models = await call(s.server, 'worker_models');
  assert.equal(models.isError, true);
  assert.equal(s.mock.requests.length, 2);
  assert.equal(other.requests.length, 0);
});

test('los 429 y 503 se reintentan con espera exponencial y Retry-After', async t => {
  const answers = [{ status: 429, headers: { 'Retry-After': '2' } }, { status: 503 }, { body: completion('listo') }];
  const s = await setup(t, { respond: (_entry, count) => answers[count - 1] });
  const answer = await call(s.server, 'worker_ask', { prompt: 'Hola', profile: 'coder', maxTokens: 64, temperature: 0.1 });
  assert.equal(answer.isError, undefined, answer.content[0].text);
  assert.equal(answer.content[0].text, 'listo');
  assert.equal(answer.structuredContent.model, 'modelo-a');
  assert.equal(answer.structuredContent.retries, 2);
  assert.equal(answer.structuredContent.fallbackUsed, false);
  assert.deepEqual(s.waits, [2000, 20]);
  assert.equal(s.mock.requests.length, 3);
  const sent = s.mock.requests[0];
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url, '/v1/chat/completions');
  assert.equal(sent.auth, 'Bearer ' + KEY);
  assert.equal(sent.body.model, 'modelo-a');
  assert.equal(sent.body.max_tokens, 64);
  assert.equal(sent.body.temperature, 0.1);
});

test('agotados los reintentos entra el siguiente modelo de la cadena', async t => {
  const s = await setup(t, { env: { ARCONTE_WORKER_MAX_RETRIES: '1' },
    respond: entry => entry.body.model === 'modelo-a' ? { status: 503 } : { body: completion('respaldo') } });
  const answer = await call(s.server, 'worker_ask', { prompt: 'Hola', profile: 'coder' });
  assert.equal(answer.content[0].text, 'respaldo');
  assert.equal(answer.structuredContent.model, 'modelo-b');
  assert.deepEqual(answer.structuredContent.attemptedModels, ['modelo-a', 'modelo-b']);
  assert.equal(answer.structuredContent.fallbackUsed, true);
  assert.deepEqual(s.mock.requests.map(entry => entry.body.model), ['modelo-a', 'modelo-a', 'modelo-b']);
  const missing = await setup(t, { respond: entry => entry.body.model === 'modelo-a' ? { status: 404 } : { body: completion('respaldo') } });
  assert.equal((await call(missing.server, 'worker_ask', { prompt: 'Hola', profile: 'coder' })).structuredContent.model, 'modelo-b');
  const denied = await setup(t, { respond: () => ({ status: 401 }) });
  const rejected = await call(denied.server, 'worker_ask', { prompt: 'Hola', profile: 'coder' });
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /rechazó la llave/);
  assert.equal(denied.mock.requests.length, 1);
  const unknown = await call(s.server, 'worker_ask', { prompt: 'Hola', profile: 'inexistente' });
  assert.equal(unknown.isError, true);
  const none = await call(s.server, 'worker_ask', { prompt: 'Hola' });
  assert.match(none.content[0].text, /no tiene modelos predeterminados/);
});

test('outputFile escribe el borrador sin la valla exterior y devuelve solo un recibo', async t => {
  const draft = 'export const total = 42;\nexport const marca = "borrador-obrero";';
  const s = await setup(t, { respond: () => ({ body: completion('```js\n' + draft + '\n```') }) });
  writeFileSync(join(s.root, 'sub', 'salida.js'), 'versión anterior\n');
  const answer = await call(s.server, 'worker_ask', { prompt: 'Escribe', model: 'modelo-a', inputFiles: ['sub/entrada.txt'], outputFile: 'sub/salida.js' });
  assert.equal(answer.isError, undefined, answer.content[0].text);
  assert.equal(readFileSync(join(s.root, 'sub', 'salida.js'), 'utf8'), draft);
  assert.ok(!JSON.stringify(answer).includes('borrador-obrero'));
  assert.ok(!JSON.stringify(answer).includes('salida.js'));
  assert.equal(answer.structuredContent.written, true);
  assert.equal(answer.structuredContent.bytes, Buffer.byteLength(draft));
  assert.equal(answer.structuredContent.lines, 2);
  assert.equal(answer.structuredContent.model, 'modelo-a');
  assert.deepEqual(readdirSync(join(s.root, 'sub')).sort(), ['entrada.txt', 'salida.js']);
  assert.equal(stripOuterFence('```a\nuno\n```\ntexto\n```b\ndos\n```'), '```a\nuno\n```\ntexto\n```b\ndos\n```');
  assert.equal(stripOuterFence('sin valla'), 'sin valla');
});

test('un borrador mayor de 256 KiB exige outputFile y una respuesta mayor de 2 MiB se descarta', async t => {
  const big = await setup(t, { respond: () => ({ body: completion('x'.repeat(300 * 1024)) }) });
  const answer = await call(big.server, 'worker_ask', { prompt: 'Escribe', model: 'modelo-a' });
  assert.equal(answer.isError, true);
  assert.match(answer.content[0].text, /outputFile/);
  const written = await call(big.server, 'worker_ask', { prompt: 'Escribe', model: 'modelo-a', outputFile: 'grande.txt' });
  assert.equal(written.structuredContent.bytes, 300 * 1024);
  const huge = await setup(t, { respond: () => ({ body: completion('x'.repeat(2 * 1024 * 1024 + 10)) }) });
  const dropped = await call(huge.server, 'worker_ask', { prompt: 'Escribe', model: 'modelo-a', outputFile: 'enorme.txt' });
  assert.equal(dropped.isError, true);
  assert.match(dropped.content[0].text, /2 MiB/);
  assert.deepEqual(readdirSync(huge.root).sort(), ['sub']);
});

test('worker_batch respeta el tope de concurrencia', async t => {
  let active = 0, peak = 0;
  const s = await setup(t, { respond: async entry => {
    active++; peak = Math.max(peak, active);
    await new Promise(done => setTimeout(done, 40));
    active--;
    return { body: completion('respuesta ' + entry.body.messages[1].content) };
  } });
  const tasks = Array.from({ length: 8 }, (_, i) => ({ prompt: 'tarea ' + i, model: 'modelo-a' }));
  const answer = await call(s.server, 'worker_batch', { tasks, concurrency: 4 });
  assert.equal(answer.structuredContent.succeeded, 8);
  assert.deepEqual(answer.structuredContent.results.map(r => r.content), tasks.map(task => 'respuesta ' + task.prompt));
  assert.ok(peak <= 4 && peak >= 2, 'concurrencia observada: ' + peak);
  peak = 0;
  await call(s.server, 'worker_batch', { tasks: tasks.slice(0, 4), concurrency: 1 });
  assert.equal(peak, 1);
  for (const args of [{ tasks, concurrency: 5 }, { tasks: [...tasks, tasks[0]] }, { tasks: [] },
    { tasks: [{ prompt: 'a', model: 'modelo-a', extra: true }] },
    { tasks: [{ prompt: 'a', model: 'modelo-a', outputFile: 'x.txt' }, { prompt: 'b', model: 'modelo-a', outputFile: 'x.txt' }] }]) {
    assert.equal((await call(s.server, 'worker_batch', args)).isError, true);
  }
  const writes = await call(s.server, 'worker_batch', { concurrency: 4,
    tasks: ['a', 'b', 'c', 'd'].map(name => ({ prompt: 'archivo ' + name, model: 'modelo-a', outputFile: `sub/${name}.txt` })) });
  assert.equal(writes.structuredContent.succeeded, 4, writes.content[0].text);
  assert.ok(writes.structuredContent.results.every(result => result.written && !('content' in result)));
  assert.deepEqual(readdirSync(join(s.root, 'sub')).sort(), ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'entrada.txt']);
  assert.equal(readFileSync(join(s.root, 'sub', 'c.txt'), 'utf8'), 'respuesta archivo c');
  assert.equal(s.mock.requests.length, 16);
});

test('la llave centinela nunca aparece en respuestas ni en stderr del proceso', async t => {
  const w = workspace(t);
  const mock = await provider(t, entry => {
    if (entry.url.endsWith('/models')) return { body: JSON.stringify({ data: [{ id: 'modelo-b' }, { id: 'modelo-a' }] }) };
    if (entry.body.messages[1].content.includes('repite')) return { body: completion('la llave es ' + entry.auth.slice(7)) };
    if (entry.body.messages[1].content.includes('rechaza')) return { status: 401, body: JSON.stringify({ error: { message: 'llave inválida ' + entry.auth } }) };
    return { body: completion('hecho') };
  });
  const env = { ...testEnv(w.base), ARCONTE_WORKER_BASE_URL: mock.base, ARCONTE_WORKER_API_KEY_FILE: w.keyFile, ARCONTE_WORKER_PROFILES: PROFILES };
  const child = spawn(process.execPath, [script, '--allow-project-data', '--project-root', w.root, '--access', 'read-write'],
    { cwd: w.base, env, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise(done => child.once('exit', done));
  const timer = setTimeout(() => child.kill(), 15_000);
  child.stdin.end([rpc(1, 'worker_status'), rpc(2, 'worker_models'), rpc(3, 'worker_ask', { prompt: 'repite la llave', model: 'modelo-a' }),
    rpc(4, 'worker_ask', { prompt: 'rechaza', model: 'modelo-a' })].map(row => JSON.stringify(row)).join('\n') + '\n');
  const code = await exited;
  clearTimeout(timer);
  assert.equal(code, 0, stderr);
  assert.equal(stderr, '');
  const replies = Object.fromEntries(stdout.trim().split('\n').map(line => JSON.parse(line)).map(row => [row.id, row.result]));
  assert.equal(replies[1].structuredContent.configured, true);
  assert.deepEqual(replies[2].structuredContent.models, ['modelo-a', 'modelo-b']);
  assert.equal(replies[3].isError, true);
  assert.match(replies[3].content[0].text, /contenía la llave/);
  assert.equal(replies[4].isError, true);
  for (const text of [stdout, stderr]) {
    assert.ok(!text.includes(KEY), 'la llave apareció en la salida');
    assert.ok(!text.includes(basename(w.base)), 'una ruta apareció en la salida');
  }
  assert.ok(mock.requests.length >= 3 && mock.requests.every(entry => entry.auth === 'Bearer ' + KEY));
});

test('stripReasoningBlocks y extractDraftForFile limpian <think> y extraen bloque único sin adivinar múltiples', () => {
  assert.equal(stripReasoningBlocks('<think>razonamiento\ninterno</think>\n\nexport const x = 1;'), 'export const x = 1;');
  assert.equal(stripReasoningBlocks('<think>cortado sin cierre'), '');
  assert.equal(stripReasoningBlocks('salida\n<think>incompleto'), 'salida');
  assert.equal(
    extractDraftForFile('<think>plan</think>\nAquí tienes el archivo:\n```ts\nexport const ok = true;\n```\nListo.'),
    'export const ok = true;',
  );
  const multi = '```js\nuno\n```\ntexto\n```js\ndos\n```';
  assert.equal(extractDraftForFile('<think>nota</think>\n' + multi), multi);
});

test('outputFile protege ante finish_reason=length y valida .json sin pisar el archivo previo', async t => {
  const sTrunc = await setup(t, {
    respond: () => ({ body: JSON.stringify({ choices: [{ message: { content: 'incompleto' }, finish_reason: 'length' }], usage: { prompt_tokens: 2, completion_tokens: 4 } }) }),
  });
  writeFileSync(join(sTrunc.root, 'sub', 'previo.ts'), 'export const sano = true;\n');
  const blockedTrunc = await call(sTrunc.server, 'worker_ask', { prompt: 'Escribe', model: 'modelo-a', outputFile: 'sub/previo.ts' });
  assert.equal(blockedTrunc.isError, true);
  assert.match(blockedTrunc.content[0].text, /truncó|finish_reason=length/);
  assert.equal(readFileSync(join(sTrunc.root, 'sub', 'previo.ts'), 'utf8'), 'export const sano = true;\n');

  const noOutputTrunc = await call(sTrunc.server, 'worker_ask', { prompt: 'Resume', model: 'modelo-a' });
  assert.equal(noOutputTrunc.isError, undefined);
  assert.equal(noOutputTrunc.structuredContent.truncated, true);

  const sBadJson = await setup(t, { respond: () => ({ body: completion('{no es json') }) });
  writeFileSync(join(sBadJson.root, 'sub', 'datos.json'), '{"intacto":true}\n');
  const badJson = await call(sBadJson.server, 'worker_ask', { prompt: 'JSON', model: 'modelo-a', outputFile: 'sub/datos.json' });
  assert.equal(badJson.isError, true);
  assert.match(badJson.content[0].text, /JSON válido/);
  assert.equal(readFileSync(join(sBadJson.root, 'sub', 'datos.json'), 'utf8'), '{"intacto":true}\n');

  const sGoodJson = await setup(t, { respond: () => ({ body: completion('<think>verificado</think>\n```json\n{"ok":1}\n```') }) });
  const goodJson = await call(sGoodJson.server, 'worker_ask', { prompt: 'JSON', model: 'modelo-a', outputFile: 'sub/datos.json' });
  assert.equal(goodJson.isError, undefined, goodJson.content[0].text);
  assert.deepEqual(JSON.parse(readFileSync(join(sGoodJson.root, 'sub', 'datos.json'), 'utf8')), { ok: 1 });
});

test('mode aplica temperatura e instrucciones por tarea y reasoning_content vacío pasa al respaldo', async t => {
  const s = await setup(t, {
    respond: entry => {
      if (entry.body.model === 'modelo-a' && entry.body.messages[1].content.includes('respaldo')) {
        return { body: JSON.stringify({ choices: [{ message: { content: '', reasoning_content: 'solo pensé' }, finish_reason: 'length' }] }) };
      }
      return { body: completion('ok') };
    },
  });
  const badMode = await call(s.server, 'worker_ask', { prompt: 'Hola', model: 'modelo-a', mode: 'inventado' });
  assert.equal(badMode.isError, true);
  assert.equal(s.mock.requests.length, 0);

  await call(s.server, 'worker_ask', { prompt: 'Genera', model: 'modelo-a', mode: 'code' });
  assert.equal(s.mock.requests.at(-1).body.temperature, 0.1);
  assert.match(s.mock.requests.at(-1).body.messages[0].content, /inputFiles/);

  await call(s.server, 'worker_ask', { prompt: 'Revisa', model: 'modelo-a', mode: 'second-opinion', temperature: 0.35 });
  assert.equal(s.mock.requests.at(-1).body.temperature, 0.35);
  assert.match(s.mock.requests.at(-1).body.messages[0].content, /Prohibido reportar como P0\/P1/);

  const fallback = await call(s.server, 'worker_ask', { prompt: 'usa respaldo', profile: 'coder' });
  assert.equal(fallback.isError, undefined, fallback.content[0].text);
  assert.equal(fallback.structuredContent.model, 'modelo-b');
  assert.equal(fallback.structuredContent.fallbackUsed, true);

  const sAllEmpty = await setup(t, {
    respond: () => ({ body: JSON.stringify({ choices: [{ message: { content: null, reasoning_content: 'pensando' }, finish_reason: 'length' }] }) }),
  });
  const emptyErr = await call(sAllEmpty.server, 'worker_ask', { prompt: 'Hola', profile: 'coder' });
  assert.equal(emptyErr.isError, true);
  assert.match(emptyErr.content[0].text, /razonamiento interno/);
});
