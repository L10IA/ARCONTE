import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { coverName, permissionKeys } from '../../packages/core/src/live-permissions.ts';
import { LiveRememberedStore } from '../../packages/core/src/live-remembered.ts';

const cipher = (on = true) => ({
  isAvailable: () => on,
  encrypt: (plain: string) => Buffer.from(Buffer.from(plain).map(byte => byte ^ 0x5a)),
  decrypt: (blob: Buffer) => Buffer.from(blob.map(byte => byte ^ 0x5a)).toString('utf8'),
});

test('un permiso «siempre» vale para su carpeta y su cuenta, sobrevive al cierre y se retira', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-siempre-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'Casa'), other = join(root, 'Otra');
  mkdirSync(home); mkdirSync(other);
  const place = { id: 'p', root: home }, claude = { provider: 'claude-code' as const, client: 'Claude Code', account: 'a@example.invalid' };
  new LiveRememberedStore(root, cipher()).allow(place, [claude], 'npm test');
  const store = new LiveRememberedStore(root, cipher());
  store.allowActions(place, ['tool npm run build'], key => coverName(key.slice(5)));
  assert.ok(store.allowsAgent({ id: 'p', root: process.platform === 'win32' ? home.toLowerCase() : home }, claude));
  assert.ok(store.allowsCheck(place, 'npm test') && store.allowsAction(place, 'tool npm run build'));
  assert.deepEqual([
    store.allowsAgent(place, { ...claude, account: 'otra@example.invalid' }), store.allowsAgent(place, { ...claude, provider: 'codex' }), store.allowsAgent({ ...place, root: other }, claude),
    store.allowsAgent({ ...place, id: 'q' }, claude), store.allowsCheck(place, 'npm run todo'), store.allowsAction(place, 'tool git push'),
  ], Array(6).fill(false));
  assert.deepEqual(store.list('p').map(({ kind, label }) => [kind, label]), [['agent', 'Claude Code · a@example.invalid'], ['check', 'npm test'], ['action', 'npm run build']]);
  assert.ok(!readFileSync(join(root, 'permisos.json'), 'utf8').includes('example.invalid'));

  store.allow(place, [claude], 'npm test');
  assert.equal(store.list('p').length, 3, 'Lo ya permitido no se repite.');
  // Otra carpeta en la misma ruta no hereda nada, y sin carpeta no hay permiso.
  renameSync(home, join(root, 'Movida'));
  assert.equal(store.allowsCheck(place, 'npm test'), false);
  mkdirSync(home);
  assert.deepEqual([store.allowsAgent(place, claude), store.allowsCheck(place, 'npm test'), store.allowsAction(place, 'tool npm run build')], [false, false, false]);
  rmSync(home, { recursive: true });
  renameSync(join(root, 'Movida'), home);
  assert.ok(store.allowsAgent(place, claude));

  for (const { id } of store.list('p')) store.forget(id);
  assert.equal(new LiveRememberedStore(root, cipher()).allowsAgent(place, claude), false);
});

test('un cliente que no dice su cuenta se recuerda por el proveedor del modelo', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-siempre-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // En una instalación nueva todavía no existe la carpeta de datos.
  const store = new LiveRememberedStore(join(root, 'vivo'), cipher()), place = { id: 'p', root };
  const agent = { provider: 'opencode' as const, client: 'OpenCode', account: null, route: 'deepseek' };
  store.allow(place, [agent], null);
  assert.deepEqual([store.allowsAgent(place, agent), store.allowsAgent(place, { ...agent, route: 'otro' }), store.allowsAgent(place, { ...agent, route: undefined }), store.allowsAgent(place, { ...agent, account: '["deepseek"]' + 'x' })], [true, false, false, false]);
  assert.deepEqual(store.list('p').map(({ label }) => label), ['OpenCode · deepseek']);
});

test('sin cifrado no se guarda, y un archivo alterado no concede nada', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-siempre-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const place = { id: 'p', root };
  assert.throws(() => new LiveRememberedStore(root, cipher(false)).allow(place, [], 'npm test'), /cifrado/);
  writeFileSync(join(root, 'permisos.json'), '{"version":1,"entries":[{"kind":"check"}]}');
  assert.deepEqual(new LiveRememberedStore(root, cipher()).list('p'), []);
  // Bien escrito pero sin cifrar: lo puso otro programa.
  const good = { id: 'a', projectId: 'p', root: 'x', kind: 'check', key: 'npm test', label: 'npm test', at: 'x' };
  writeFileSync(join(root, 'permisos.json'), JSON.stringify({ version: 1, entries: [good] }));
  assert.deepEqual(new LiveRememberedStore(root, cipher()).list('p'), []);
});

test('buscar en internet se permite de una vez; abrir páginas, sitio por sitio', () => {
  const keys = (title: string) => permissionKeys('web', title, 'C:\\copia');
  assert.deepEqual(keys('«arquitectura maya»'), keys('«otra cosa»'));
  assert.deepEqual(keys('https://docs.example.com/a?b=1'), ['tool web docs.example.com']);
  assert.deepEqual(keys('docs.example.com'), keys('https://DOCS.example.com/otra'));
  assert.notDeepEqual(keys('https://example.com/a'), keys('https://docs.example.com/a'));
  assert.deepEqual(keys('algo raro'), ['web: algo raro']);
  assert.deepEqual(['web search', 'web docs.example.com', 'npm test'].map(coverName), ['buscar en internet', 'consultar docs.example.com', 'npm test']);
});
