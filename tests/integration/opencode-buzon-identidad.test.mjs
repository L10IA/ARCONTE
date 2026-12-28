import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createProjectPolicy } from '../../packages/mcp-bridges/src/bridge-policy.mjs';
import { createAntigravityMcpServer } from '../../packages/mcp-bridges/src/antigravity-mcp-server.mjs';

// El ejecutable de Antigravity es un doble: el buzón no lanza la CLI.
const rpc = (name, args = {}) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const call = (server, name, args) => server.handleMessage(rpc(name, args));

function workspace(t) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-opencode-buzon-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'proyecto');
  mkdirSync(root);
  const mailboxDir = join(base, 'mensajes');
  const server = (mailboxAs, access = 'read-write') => createAntigravityMcpServer({
    policy: createProjectPolicy({ root, stateDir: join(base, 'estado'), mailboxDir, mailboxAs, access }),
    executable: 'agy.exe', runProcess: async () => ({ exitCode: 0, stdout: '{}' }),
  });
  return { mailboxDir, server };
}

function onlyMailbox(mailboxDir) {
  const installations = join(mailboxDir, 'installations');
  const [installation] = readdirSync(installations);
  const [project] = readdirSync(join(installations, installation));
  return join(installations, installation, project);
}

test('opencode es una identidad válida del buzón y los demás agentes pueden escribirle', async t => {
  const w = workspace(t);
  const opencode = w.server('opencode');
  const listed = await opencode.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const props = Object.fromEntries(listed.result.tools.map(tool => [tool.name, tool.inputSchema.properties]));
  assert.deepEqual(props.buzon_send.de.enum, ['opencode']);
  assert.deepEqual(props.buzon_send.para.enum, ['antigravity', 'claude-code', 'codex']);
  assert.deepEqual(props.buzon_list.buzon.enum, ['opencode', 'archivo']);

  const codex = w.server('codex');
  const codexList = await codex.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
  const codexSend = codexList.result.tools.find(tool => tool.name === 'buzon_send').inputSchema.properties;
  assert.ok(codexSend.para.enum.includes('opencode'), 'Codex puede escribirle a OpenCode');

  const sent = await call(codex, 'buzon_send', { para: 'opencode', tipo: 'pregunta', asunto: 'Prueba', cuerpo: 'Mensaje ficticio' });
  assert.equal(sent.result.isError, undefined, sent.result.content?.[0]?.text);
  assert.equal(sent.result.structuredContent.carpeta, 'para-opencode');
  const id = sent.result.structuredContent.id;
  const stored = readFileSync(join(onlyMailbox(w.mailboxDir), 'para-opencode', `${id}.md`), 'utf8');
  assert.match(stored, /^de: codex$/m);
  assert.match(stored, /^para: opencode$/m);

  const inbox = await call(opencode, 'buzon_list', { buzon: 'opencode' });
  assert.deepEqual(inbox.result.structuredContent.mensajes.map(m => m.id), [id]);
  assert.match((await call(opencode, 'buzon_read', { buzon: 'opencode', id })).result.structuredContent.texto, /Mensaje ficticio/);
  assert.ok((await call(opencode, 'buzon_archive', { buzon: 'opencode', id })).result.structuredContent.ok);

  const reply = await call(opencode, 'buzon_send', { para: 'codex', tipo: 'acuse', asunto: 'Recibido', cuerpo: 'Acuse ficticio', responde_a: id });
  assert.equal(reply.result.isError, undefined, reply.result.content?.[0]?.text);
  assert.equal(reply.result.structuredContent.carpeta, 'para-codex');
});

test('opencode solo consulta su propia bandeja y no puede suplantar a otro agente', async t => {
  const w = workspace(t);
  const opencode = w.server('opencode');
  const denied = response => assert.ok(response.result?.isError || response.error, 'debió rechazarse');
  denied(await call(opencode, 'buzon_list', { buzon: 'codex' }));
  denied(await call(opencode, 'buzon_send', { de: 'claude-code', para: 'codex', tipo: 'aviso', asunto: 'x', cuerpo: 'x' }));
  denied(await call(opencode, 'buzon_send', { para: 'opencode', tipo: 'aviso', asunto: 'x', cuerpo: 'x' }));
  denied(await call(w.server('opencode', 'read-only'), 'buzon_send', { para: 'codex', tipo: 'aviso', asunto: 'x', cuerpo: 'x' }));
  assert.equal(existsSync(w.mailboxDir), false, 'nada se escribió');
  assert.throws(() => w.server('open-code'), /Configuración local inválida/);
});
