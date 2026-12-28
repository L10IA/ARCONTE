import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openForgeAgentBroker } from '../../packages/agents/src/forge-agent-broker.ts';
import { hostMcpRelay, MCP_RELAY_MAX_SESSIONS, type McpRelaySession } from '../../packages/agents/src/mcp-relay-host.ts';

const root = resolve(import.meta.dirname, '../..');
const nodeRelay = fileURLToPath(new URL('./mcp-relay-node.mjs', import.meta.url));
const nativeRelay = join(root, 'packages', 'arconte-mcp', 'bin', 'ArconteMcp.exe');
// Los dos relevos cumplen el mismo contrato. El nativo solo existe tras compilarlo en Windows.
const relays = [
  { name: 'doble en Node', command: process.execPath, args: [nodeRelay], skip: false as string | false },
  { name: 'ArconteMcp.exe', command: nativeRelay, args: [] as string[],
    skip: !existsSync(nativeRelay) && 'Compílalo antes con npm run build:mcp:win.' },
];
const token = 'T'.repeat(43);
const path = '/mcp';

type Serve = (io: { input: Readable; output: Writable }, session: McpRelaySession) => Promise<void>;

/** Anfitrión mínimo: solo el canal, sin MCP, para probar el transporte. */
async function host(t: { after(fn: () => unknown): void }, serve: Serve, signal = new AbortController().signal) {
  const server = createServer((_request, response) => { response.writeHead(403); response.end(); });
  hostMcpRelay(server, { token, signal, open: session => ({
    start: io => serve(io, session),
  }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { server, port: address.port };
}

const echo: Serve = async ({ input, output }) => { for await (const chunk of input) output.write(chunk); };

function greet(port: number, headers: Record<string, string>, line = `GET ${path} HTTP/1.1`): Promise<string> {
  return new Promise((done, fail) => {
    const socket = connect(port, '127.0.0.1');
    let reply = '';
    socket.setEncoding('latin1').on('data', chunk => {
      reply += chunk;
      if (reply.startsWith('HTTP/1.1 101')) socket.destroy();
    });
    socket.once('error', fail);
    socket.once('close', () => done(reply.split('\r\n')[0] ?? ''));
    socket.write(`${line}\r\n${Object.entries(headers).map(([key, value]) => `${key}: ${value}\r\n`).join('')}\r\n`);
  });
}

test('el canal solo admite el saludo exacto, con la llave del turno, desde el propio equipo y sin página de origen', async t => {
  const controller = new AbortController();
  const { port } = await host(t, echo, controller.signal);
  const valid = { Host: `127.0.0.1:${port}`, Connection: 'Upgrade', Upgrade: 'arconte-mcp', Authorization: `Bearer ${token}` };
  assert.match(await greet(port, valid), /^HTTP\/1\.1 101 /);
  for (const [label, headers, line] of [
    ['sin llave', { ...valid, Authorization: '' }],
    ['otra llave', { ...valid, Authorization: `Bearer ${'X'.repeat(43)}` }],
    ['otro anfitrión', { ...valid, Host: `localhost:${port}` }],
    ['desde una página', { ...valid, Origin: 'http://127.0.0.1' }],
    ['otro protocolo', { ...valid, Upgrade: 'websocket' }],
    ['otra ruta', valid, 'GET /otra HTTP/1.1'],
    ['otro método', valid, `POST ${path} HTTP/1.1`],
  ] as Array<[string, Record<string, string>, string?]>) {
    assert.match(await greet(port, headers, line), /^HTTP\/1\.1 403 /, label);
  }
  controller.abort();
  assert.match(await greet(port, valid), /^HTTP\/1\.1 403 /, 'después de cancelar');
});

test('un turno no acepta relevos sin límite', async t => {
  const { port } = await host(t, echo);
  const headers = `Host: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: arconte-mcp\r\nAuthorization: Bearer ${token}\r\n\r\n`;
  const open = async () => {
    const socket = connect(port, '127.0.0.1');
    t.after(() => socket.destroy());
    socket.on('error', () => {});
    socket.write(`GET ${path} HTTP/1.1\r\n${headers}`);
    const [chunk] = await once(socket, 'data');
    return { socket, status: String(chunk).split(' ')[1] };
  };
  const opened = [];
  for (let i = 0; i < MCP_RELAY_MAX_SESSIONS; i++) opened.push(await open());
  assert.ok(opened.every(item => item.status === '101'));
  assert.equal((await open()).status, '403');
  opened[0]!.socket.destroy();
  for (let i = 0; i < 100 && (await open()).status !== '101'; i++) await delay(20);
  assert.equal(opened.length, MCP_RELAY_MAX_SESSIONS, 'al liberar un lugar vuelve a admitir');
});

for (const relay of relays) {
  const run = (env: Record<string, string>, args = relay.args) => {
    const child = spawn(relay.command, args, { stdio: 'pipe', windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, ...env } as NodeJS.ProcessEnv });
    child.stdin.on('error', () => {});
    const exited = once(child, 'exit').then(([code]) => code as number | null);
    return { child, exited };
  };

  test(`${relay.name} · copia los bytes sin alterarlos en los dos sentidos`, { skip: relay.skip, timeout: 30_000 }, async t => {
    const { port } = await host(t, echo);
    const { child, exited } = run({ ARCONTE_MCP_PORT: String(port), ARCONTE_MCP_TOKEN: token });
    const payload = Buffer.alloc(3 * 1024 * 1024);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + (i >> 11)) & 0xff;
    const received: Buffer[] = [];
    child.stdout.on('data', chunk => received.push(chunk));
    child.stdin.end(payload);
    assert.equal(await exited, 0);
    assert.ok(Buffer.concat(received).equals(payload));
  });

  test(`${relay.name} · al cerrar el cliente su entrada recibe antes la respuesta pendiente`, { skip: relay.skip, timeout: 15_000 }, async t => {
    let ended = false;
    const { port } = await host(t, async ({ input, output }, session) => {
      session.ended.addEventListener('abort', () => { ended = true; });
      for await (const chunk of input) void chunk;
      await delay(150);
      output.write('respuesta tardía\n');
    });
    const { child, exited } = run({ ARCONTE_MCP_PORT: String(port), ARCONTE_MCP_TOKEN: token });
    let received = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { received += chunk; });
    child.stdin.end('hola\n');
    assert.equal(await exited, 0);
    assert.equal(received, 'respuesta tardía\n');
    assert.equal(ended, true);
  });

  test(`${relay.name} · termina cuando ARCONTE cancela el turno y avisa cuando muere el cliente`, { skip: relay.skip, timeout: 15_000 }, async t => {
    const controller = new AbortController();
    const states: McpRelaySession[] = [];
    const { port } = await host(t, async (io, session) => { states.push(session); await echo(io, session); }, controller.signal);
    const env = { ARCONTE_MCP_PORT: String(port), ARCONTE_MCP_TOKEN: token };

    const first = run(env);
    first.child.stdin.write('a');
    await once(first.child.stdout, 'data');
    first.child.kill();
    await first.exited;
    for (let i = 0; i < 100 && !states[0]!.closed.aborted; i++) await delay(20);
    assert.equal(states[0]!.ended.aborted, true);
    assert.equal(states[0]!.closed.aborted, true);

    const second = run(env);
    second.child.stdin.write('b');
    await once(second.child.stdout, 'data');
    controller.abort();
    await second.exited;
    assert.equal(states[1]!.closed.aborted, true);
  });

  test(`${relay.name} · se niega a arrancar sin una sesión válida de ARCONTE`, { skip: relay.skip, timeout: 60_000 }, async t => {
    const { port } = await host(t, echo);
    const good = { ARCONTE_MCP_PORT: String(port), ARCONTE_MCP_TOKEN: token };
    for (const [label, env, args] of [
      ['sin variables', {}],
      ['puerto inválido', { ...good, ARCONTE_MCP_PORT: '0' }],
      ['puerto fuera de rango', { ...good, ARCONTE_MCP_PORT: '65536' }],
      ['puerto con texto', { ...good, ARCONTE_MCP_PORT: '80\r\nX: 1' }],
      ['llave corta', { ...good, ARCONTE_MCP_TOKEN: 'corta' }],
      ['llave con salto de línea', { ...good, ARCONTE_MCP_TOKEN: 'T'.repeat(40) + '\r\nX' }],
      ['llave de otro turno', { ...good, ARCONTE_MCP_TOKEN: 'Z'.repeat(43) }],
      ['con argumentos', good, [...relay.args, 'http://127.0.0.1']],
    ] as Array<[string, Record<string, string>, string[]?]>) {
      const { child, exited } = run(env, args);
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      assert.notEqual(await exited, 0, label);
      assert.equal(output, '', label);
    }
  });

  test(`${relay.name} · un cliente MCP completa una sesión de FORJA contra el broker real`, { skip: relay.skip, timeout: 15_000 }, async () => {
    const broker = await openForgeAgentBroker({ projectId: 'project-1', provider: 'codex', text: '123456789',
      list: async () => 'A', invoke: async () => 'CBF43926', signal: new AbortController().signal });
    try {
      const { child, exited } = run(broker.env);
      const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const send = async (message: object) => {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
        return JSON.parse((await replies.next()).value as string);
      };
      const hello = await send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
      assert.equal(hello.result.serverInfo.name, 'arconte-forja');
      broker.permit();
      const reply = await send({ id: 2, method: 'tools/call', params: { name: 'crc32', arguments: { text: '123456789' } } });
      assert.equal(reply.result.content[0].text, 'CBF43926');
      child.stdin.end();
      assert.equal(await exited, 0);
      assert.equal(await broker.result(), 'CBF43926');
    } finally {
      await broker.close();
    }
  });
}

test('ninguna parte del producto depende de ejecutar ARCONTE.exe como Node', () => {
  const offenders: string[] = [];
  for (const folder of ['apps', 'packages']) {
    for (const entry of readdirSync(join(root, folder), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:[cm]?[jt]s|tsx)$/.test(entry.name)) continue;
      const file = join(entry.parentPath, entry.name);
      if (readFileSync(file, 'utf8').includes('ELECTRON_RUN_AS_NODE')) offenders.push(file);
    }
  }
  assert.deepEqual(offenders, []);
});

test('el paquete sale con runAsNode apagado y su verificación lo exige por separado', () => {
  assert.match(readFileSync(join(root, 'build', 'electron-builder.yml'), 'utf8'), /^ {2}runAsNode: false\r?$/m);
  assert.match(readFileSync(join(root, 'build', 'verify-electron.cjs'), 'utf8'), /\[FuseV1Options\.RunAsNode\]: false,/);
});
