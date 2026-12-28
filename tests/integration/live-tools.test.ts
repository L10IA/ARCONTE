import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { McpRelayLaunch } from '../../packages/agents/src/forge-agent-launch.ts';
import { serveLiveTools, type LiveToolReply } from '../../packages/agents/src/live-tools.ts';
import { designTools } from '../../packages/core/src/lienzo-11-agent.ts';

const relay = fileURLToPath(new URL('./mcp-relay-node.mjs', import.meta.url));

/** Un cliente MCP mínimo que llega por el relevo, como los cuatro clientes. */
function client(t: { after(fn: () => unknown): void }, launch: McpRelayLaunch) {
  const child = spawn(process.execPath, [launch.command], { stdio: 'pipe', windowsHide: true, env: { SystemRoot: process.env.SystemRoot, ...launch.env } as NodeJS.ProcessEnv });
  child.stdin.on('error', () => {});
  t.after(() => child.kill());
  const waiting = new Map<number, (value: Record<string, any>) => void>();
  createInterface({ input: child.stdout }).on('line', line => { const reply = JSON.parse(line); waiting.get(reply.id)?.(reply); });
  let last = 0;
  return {
    exited: once(child, 'exit').then(([code]) => code as number | null),
    ask: (method: string, params: object = {}) => new Promise<Record<string, any>>(done => {
      waiting.set(++last, done);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: last, method, params }) + '\n');
    }),
  };
}

test('herramientas en vivo · cada agente tiene su servidor, con textos, imágenes y errores', { timeout: 30_000 }, async t => {
  const stop = new AbortController(), calls: unknown[] = [];
  t.after(() => stop.abort());
  const answers: Record<string, () => Promise<LiveToolReply>> = {
    lienzo_read: async () => ({ text: 'Escribe a hola@refugionorte.test' }),
    lienzo_look: async () => ({ text: '«Inicio»', image: { data: 'iVBORw0KGgo=', mimeType: 'image/png' } }),
    lienzo_edit: async () => { throw new Error('C:\\Users\\alguien\\secreto'); },
  };
  const open = () => serveLiveTools({ relay, tools: designTools, signal: stop.signal, call: async (tool, input) => { calls.push([tool, input]); return answers[tool]!(); } });
  const [one, two] = [await open(), await open()];
  assert.notEqual(one.env.ARCONTE_MCP_TOKEN, two.env.ARCONTE_MCP_TOKEN);
  assert.deepEqual([one.name, one.command, one.args], ['arconte_live', relay, []]);

  const { ask, exited } = client(t, one);
  assert.equal((await ask('initialize', { protocolVersion: '2025-03-26' })).result.serverInfo.name, 'arconte');
  const { tools } = (await ask('tools/list')).result;
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), ['lienzo_read', 'lienzo_look', 'lienzo_new', 'lienzo_edit']);
  assert.match(tools[3].description, /Cambia el diseño de LIENZO 1\.1 al instante/);

  // El diseño de la persona puede llevar correos y rutas: aquí no hay otro agente al que se le escapen.
  const read = (await ask('tools/call', { name: 'lienzo_read', arguments: { page: 'contacto@refugionorte.test' } })).result;
  assert.deepEqual([read.content, read.isError], [[{ type: 'text', text: 'Escribe a hola@refugionorte.test' }], undefined]);
  assert.deepEqual(calls, [['lienzo_read', { page: 'contacto@refugionorte.test' }]]);
  const look = (await ask('tools/call', { name: 'lienzo_look' })).result;
  assert.deepEqual(look.content[1], { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' });
  const edit = (await ask('tools/call', { name: 'lienzo_edit', arguments: { changes: [] } })).result;
  assert.equal(edit.isError, true);
  assert.doesNotMatch(JSON.stringify(edit), /Users|secreto/, 'un fallo interno no cuenta detalles');

  // Al cerrar el cliente del agente, su llave deja de valer.
  stop.abort();
  assert.notEqual(await exited, null);
  assert.equal(await client(t, one).exited, 1);
  await assert.rejects(open(), { name: 'AbortError' });
});
