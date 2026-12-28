import { bindExtensionPolicy } from '../../packages/core/src/extension-review.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LocalMcpService } from '../../packages/core/src/local-mcp.ts';

const cipher = {
  isAvailable: () => true,
  encrypt: s => Buffer.from(s).map(n => 255 - n),
  decrypt: b => b.map(n => 255 - n).toString(),
};
const sample = { name: 'resumen', description: 'Saludo breve', template: 'Hola {{texto}}.' };
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-mcp-author-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const folder = join(root, 'state');
  bindExtensionPolicy(folder, {approved:()=>true, require:()=>{}});
  mkdirSync(folder);
  return { root, folder, store: join(folder, 'local-mcp-v1.json'), service: new LocalMcpService(folder, cipher) };
}

test('MCP local · instalación cifrada, revisión vigente, desactivación y eliminación', t => {
  const { folder, service, store } = setup(t);
  assert.deepEqual(service.list(), []);
  const a = service.install(sample);
  assert.equal(a.enabled, true);
  assert.match(a.revision, /^[\da-f]{64}$/);
  assert.equal(service.call(a.id, a.revision, '$&'), 'Hola $&.');
  assert.deepEqual(new LocalMcpService(folder, cipher).list(), [a]);
  assert.equal(JSON.parse(readFileSync(store, 'utf8')).encoding, 'enc:v1');
  assert.ok(!readFileSync(store, 'utf8').includes(sample.name));
  const b = service.enable(a.id, a.revision, false);
  assert.throws(() => service.call(b.id, b.revision, ''), /Activa/);
  assert.throws(() => service.install({ ...sample, id: a.id, revision: a.revision }), /cambió/);
  const c = service.enable(b.id, b.revision, true);
  assert.notEqual(c.revision, a.revision);
  assert.throws(() => service.remove(a.id, a.revision));
  const edit = service.install({ ...sample, id: a.id, revision: c.revision, template: 'Confirmado' });
  assert.equal(edit.enabled,false);
  const d = service.enable(edit.id, edit.revision,true);
  assert.equal(d.id, a.id);
  assert.equal(service.call(d.id, d.revision, ''), 'Confirmado');
  assert.throws(() => service.call(d.id, d.revision, 'extra'));
  const e = service.enable(d.id, d.revision, false);
  const f = service.install({ ...sample, id: e.id, revision: e.revision });
  assert.equal(f.enabled, false);
  service.remove(f.id, f.revision);
  assert.deepEqual(new LocalMcpService(folder, cipher).list(), []);
});

test('MCP local · sin datos privados, campos o marcadores ocultos ni comandos', t => {
  const { service } = setup(t);
  for (const extra of [
    { template: '' }, { name: '../nombre' }, { name: 'Abc' }, { name: 'a'.repeat(49) },
    { description: 'dos\nlíneas' }, { description: 'a'.repeat(241) }, { description: 'test@example.org' },
    { template: '{{path}}' }, { template: '{{texto}}{{texto}}' }, { template: 'x'.repeat(4001) },
    { template: 'separador\u202e' }, { template: 'x\ud800' }, { command: 'denied' }, { env: {} },
    { id: '1' }, { revision: '2' }, { id: undefined, revision: undefined }, { enabled: true },
  ]) assert.throws(() => service.install({ ...sample, ...extra }));
  assert.deepEqual(service.list(), []);
  const a = service.install(sample);
  assert.throws(() => service.install(sample));
  for (const text of [1, {}, false, null, 'x'.repeat(4001), 'test@example.org', 'texto\u0000']) {
    assert.throws(() => service.call(a.id, a.revision, text));
  }
  const b = service.install({ ...sample, name: 'cita', template: 'test@{{texto}}' });
  assert.throws(() => service.call(b.id, b.revision, 'example.org'), /privados/);
});

test('MCP local · ni degradación a texto claro ni sobrescritura de estados alterados', t => {
  const { folder, store, service } = setup(t);
  const disabled = new LocalMcpService(folder, { ...cipher, isAvailable: () => false });
  assert.throws(() => disabled.install(sample));
  assert.equal(existsSync(store), false);
  const a = service.install(sample);
  const original = readFileSync(store);
  const envelope = JSON.parse(original);
  const obj = JSON.parse(cipher.decrypt(Buffer.from(envelope.ciphertext, 'base64')));
  obj.servers[0].template = 'Otra plantilla';
  envelope.ciphertext = cipher.encrypt(JSON.stringify(obj)).toString('base64');
  for (const invalid of [JSON.stringify(obj), JSON.stringify(envelope), '{']) {
    writeFileSync(store, invalid);
    assert.throws(() => service.call(a.id, a.revision, 'dato'));
    assert.throws(() => service.install({ ...sample, name: 'segundo' }));
    assert.equal(readFileSync(store, 'utf8'), invalid);
  }
  writeFileSync(store, original);
  linkSync(store, join(folder, 'enlace.json'));
  assert.throws(() => service.list());
});

test('MCP local · la exportación liga servidor, estado, carpeta y archivo exclusivo', t => {
  const { root, folder, service } = setup(t);
  const a = service.install(sample);
  for (const path of [join(folder, 'copia.mjs'), join(root, 'otro.js'), 'relativo.mjs', join(root, 'otro:datos.mjs')]) {
    assert.throws(() => service.prepareExport(a.id, a.revision, path));
  }
  const path = join(root, 'nuevo.mjs');
  const write = service.prepareExport(a.id, a.revision, path);
  const b = service.enable(a.id, a.revision, false);
  assert.throws(() => write());
  assert.throws(() => service.prepareExport(b.id, b.revision, path));
  assert.equal(existsSync(path), false);
  const current = service.enable(b.id, b.revision, true);
  const race = service.prepareExport(a.id, current.revision, path);
  writeFileSync(path, 'conservar', { flag: 'wx' });
  assert.throws(() => race());
  assert.equal(readFileSync(path, 'utf8'), 'conservar');
});

test('MCP local · servidor portable real por stdio, identidad, límites y argumento literal', t => {
  const { root, service } = setup(t);
  const path = join(root, 'portable.mjs');
  const literal = '"\n' + String.fromCharCode(96) + '$' + '{process.exit(14)}';
  const a = service.install({ ...sample, template: literal + ' {{texto}}' });
  service.prepareExport(a.id, a.revision, path)();
  assert.throws(() => service.prepareExport(a.id, a.revision, path));
  const req = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
  const input = [
    req(0, 'tools/list'),
    req(1, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'pruebas', version: '1' }, capabilities: {} }),
    req(2, 'tools/list'),
    req(undefined, 'notifications/initialized'),
    req(3, 'tools/list'),
    req(4, 'tools/call', { name: a.name, arguments: { texto: 'é\n$&' } }),
    req(5, 'tools/call', { name: 'otra', arguments: {} }),
    req(6, 'tools/call', { name: a.name, arguments: { path: 'x' } }),
    req(7, 'tools/call', { name: a.name, arguments: { texto: 'test@example.org' } }),
    req(8, 'resources/read', {}),
    'x'.repeat(65537),
    req(9, 'tools/call', { name: a.name }),
  ].join('\n') + '\n';
  const run = spawnSync(process.execPath, ['--max-old-space-size=64', path], {
    cwd: root, input, encoding: 'utf8', windowsHide: true, timeout: 8_000, maxBuffer: 65536,
    env: { SYSTEMROOT: process.env.SYSTEMROOT, TEMP: root, TMP: root },
  });
  assert.equal(run.status, 0, run.stderr);
  const replies = run.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length, 11);
  assert.equal(replies[0].error.code, -32002);
  assert.equal(replies[1].result.protocolVersion, '2025-06-18');
  assert.deepEqual(replies[1].result.serverInfo, { name: a.name, version: '1.0.0+' + a.revision });
  assert.equal(replies[2].error.code, -32002);
  assert.equal(replies[3].result.tools.length, 1);
  const [tool] = replies[3].result.tools;
  assert.equal(tool.name, a.name);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['texto']);
  assert.equal(replies[4].result.content[0].text, service.call(a.id, a.revision, 'é\n$&'));
  for (const reply of replies.slice(5, 8)) assert.equal(reply.error.code, -32602);
  assert.equal(replies[8].error.code, -32601);
  assert.equal(replies[9].error.code, -32700);
  assert.equal(replies[10].result.content[0].text, literal + ' ');
  assert.ok(!run.stdout.includes('test@example.org'));
});

test('MCP local · IPC sin rutas del renderer, exige confirmar la copia en la ventana de origen', async t => {
  const { folder, root } = setup(t);
  const module = text => ({ url: 'data:text/javascript,' + encodeURIComponent(text), shortCircuit: true });
  const hooks = registerHooks({ resolve(id, ctx, next) {
    if (id === 'electron') return module('export const ipcMain = {}, dialog = globalThis.mcpFixture.dialog');
    if (ctx.parentURL?.includes('/governance/')) {
      if (id.endsWith('/desktop-api.ts')) return module('export const desktopChannels = { localMcp: "mcp" }');
      if (id.endsWith('/quota-checkpoint-admission.ts')) return module(
        'export const handleDesktopIpc=(ipc,key,guard,run)=>{globalThis.mcpFixture.invoke=async (...args)=>{const ev={sender:globalThis.mcpFixture.sender};guard(ev);return run(ev,...args)}}');
      if (id.endsWith('/chat-work.ts')) return module('export const chatAdmission=host=>host.admission()');
      if (id.endsWith('/api-workers.ts')) return module('export const electronSecretCipher=globalThis.mcpFixture.cipher');
    }
    return next(id, ctx);
  } });
  t.after(() => { hooks.deregister(); delete globalThis.mcpFixture; });
  const filePath = join(root, 'aprobado.mjs');
  const sender = {};
  let confirm = 0, guard = true, denyAfter = false, revoked = false;
  globalThis.mcpFixture = { sender, cipher, dialog: {
    showSaveDialog: () => ({ filePath, canceled: false }),
    showMessageBox: (_, options) => {
      assert.match(options.message, /aprobado\.mjs/);
      assert.equal(options.defaultId, options.cancelId);
      if (denyAfter) revoked = true;
      return { response: confirm };
    },
  } };
  const { registerLocalMcp } = await import('../../apps/desktop/src/main/governance/local-mcp.ts');
  registerLocalMcp({
    dataRoot: folder, parent: () => ({ webContents: sender }),
    assertSender: () => { if (!guard) throw new Error('denegado'); },
    admission: () => () => { if (revoked) throw new Error('revocado'); },
  }, {run: (fn, verify) => { verify(); return fn(); }});
  const { invoke } = globalThis.mcpFixture;
  guard = false;
  await assert.rejects(invoke('install', sample));
  guard = true;
  await assert.rejects(invoke('install', { ...sample, command: 'x' }));
  const a = await invoke('install', sample);
  const args = [a.id, a.revision];
  assert.equal(await invoke('call', ...args, 'texto'), 'Hola texto.');
  await assert.rejects(invoke('exportServer', ...args, filePath));
  assert.equal(await invoke('exportServer', ...args), false);
  assert.equal(existsSync(filePath), false);
  confirm = 1;
  denyAfter = true;
  await assert.rejects(invoke('exportServer', ...args));
  assert.equal(existsSync(filePath), false);
  denyAfter = revoked = false;
  assert.equal(await invoke('exportServer', ...args), true);
  assert.equal(existsSync(filePath), true);
  await assert.rejects(invoke('exportServer', ...args));
  await invoke('remove', ...args);
  assert.deepEqual(await invoke('list'), []);
});
