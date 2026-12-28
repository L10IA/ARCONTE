import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createLienzoHandler } from '../../apps/desktop/src/main/governance/lienzo-handler.ts';
import { defaultBrand, type PrototypeContent, type ProtoScreen } from '../../packages/contracts/src/lienzo-prototype.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';

const projectId = 'norte';
const sha = 'a'.repeat(64);

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-lienzo-proto-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const service = new LienzoService(root);
  const handle = createLienzoHandler(service, () => [projectId, 'sur']);
  const doc = await service.createDocument({ projectId, name: 'Acceso' });
  const dashboard = await service.createDocument({ projectId, name: 'Panel' });
  const login = await service.applyOperations({ projectId, documentId: doc.id, actor: 'user',
    operations: [{ type: 'add-node', node: { id: 'entrar', frameId: doc.frames[0]!.id, kind: 'button',
      name: 'Entrar', x: 0, y: 0, width: 140, height: 44 } }] });
  const screen = (source: typeof doc, kind: ProtoScreen['kind']): ProtoScreen => ({
    id: kind, kind, name: source.name, sourceDocumentId: source.id, sourceFrameId: source.frames[0]!.id,
    sourceRevision: source.revision, elements: [],
  });
  const access = screen(login, 'login');
  access.elements = [
    { id: 'email', kind: 'email', text: 'Correo', required: true },
    { id: 'clave', kind: 'password', text: 'Contraseña', required: true },
    { id: 'go', kind: 'button', text: 'Entrar', sourceNodeId: 'entrar', targetId: 'dashboard', x: 0, y: 80.5, width: 100, height: 10 },
  ];
  const panel = screen(dashboard, 'dashboard');
  panel.elements = [
    { id: 'header', kind: 'heading', text: 'Tu panel', fontSize: 24, color: '#123456' },
    { id: 'img', kind: 'image', text: 'Foto', imagePath: 'assets/foto.png', imageSha256: sha },
  ];
  const content: PrototypeContent = {
    brand: { ...defaultBrand, name: 'Marca Norte', logoPath: 'assets/logo.png', logoSha256: sha },
    prototypes: [{ id: 'sitio', name: 'Acceso y panel', startId: 'login', screens: [access, panel] }],
  };
  return { root, service, handle, content, login, access, panel };
}

test('LIENZO · marca, pantallas y enlaces persisten por proyecto con revisión y deshacer/rehacer tras reabrir', async t => {
  const { root, handle, content } = await setup(t);
  const initial = { projectId, revision: 0, canUndo: false, canRedo: false, brand: defaultBrand, prototypes: [] };
  assert.deepEqual(await handle('getPrototypeStudio', projectId), initial);
  const saved = await handle('savePrototypeStudio', { projectId, expectedRevision: 0, content });
  assert.deepEqual(saved, { ...initial, ...content, revision: 1, canUndo: true });
  assert.deepEqual(await handle('getPrototypeStudio', 'sur'), { ...initial, projectId: 'sur' });
  const reopened = new LienzoService(root);
  assert.deepEqual(await reopened.getPrototypeStudio(projectId), saved);
  const undone = await handle('undoPrototypeStudio', { projectId, expectedRevision: 1 });
  assert.deepEqual(undone, { ...initial, revision: 2, canRedo: true });
  assert.deepEqual(await new LienzoService(root).getPrototypeStudio(projectId), undone);
  await assert.rejects(handle('redoPrototypeStudio', { projectId, expectedRevision: 1 }), /otra versión/);
  assert.deepEqual(await handle('redoPrototypeStudio', { projectId, expectedRevision: 2 }),
    { ...initial, ...content, revision: 3, canUndo: true });
  await reopened.undoPrototypeStudio({ projectId, expectedRevision: 3 });
  content.brand.name = 'Otra versión';
  const changed = await reopened.savePrototypeStudio({ projectId, expectedRevision: 4, content });
  assert.equal(changed.canRedo, false);
  await assert.rejects(reopened.redoPrototypeStudio({ projectId, expectedRevision: 5 }), /No quedan cambios/);
  assert.deepEqual(await reopened.savePrototypeStudio({ projectId, expectedRevision: 5, content }), changed);
});

test('LIENZO · dos ediciones simultáneas no se pisan ni mezclan su historial', async t => {
  const { root, service, content } = await setup(t);
  const first = service.savePrototypeStudio({ projectId, expectedRevision: 0, content });
  const second = service.savePrototypeStudio({ projectId, expectedRevision: 0, content: { brand: defaultBrand, prototypes: [] } });
  await assert.rejects(second, { code: 'conflict' });
  assert.deepEqual(await new LienzoService(root).getPrototypeStudio(projectId), await first);
  await assert.rejects(service.undoPrototypeStudio({ projectId, expectedRevision: 0 }), { code: 'conflict' });
});

test('LIENZO · el origen debe pertenecer al proyecto y se puede refrescar sin perder la identidad de pantalla', async t => {
  const { service, content, login, access } = await setup(t);
  await assert.rejects(service.savePrototypeStudio({ projectId: 'sur', expectedRevision: 0, content }), { code: 'conflict' });
  const save = (expectedRevision: number) => service.savePrototypeStudio({ projectId, expectedRevision, content });
  await save(0);
  const updated = await service.applyOperations({ projectId, documentId: login.id, actor: 'user',
    operations: [{ type: 'update-node', nodeId: 'entrar', patch: { text: 'Continuar' } }] });
  access.sourceRevision = updated.revision + 1;
  await assert.rejects(save(1), { code: 'conflict' });
  access.sourceRevision = updated.revision;
  access.elements[2]!.text = 'Continuar';
  const refreshed = await save(1);
  assert.deepEqual(refreshed.prototypes[0]!.screens[0], access);
  await service.deleteDocument(projectId, login.id);
  access.name = 'Acceso manual';
  assert.equal((await save(2)).prototypes[0]!.screens[0]!.name, 'Acceso manual');
  assert.deepEqual((await service.undoPrototypeStudio({ projectId, expectedRevision: 3 })).prototypes, refreshed.prototypes);
});

test('LIENZO · la frontera IPC valida registro, forma, referencias, estilos y rutas sin publicar cambios parciales', async t => {
  const { handle, service, content } = await setup(t);
  await assert.rejects(createLienzoHandler(service, () => [])('getPrototypeStudio', projectId), /no está registrado/);
  await assert.rejects(handle('getPrototypeStudio', 'desconocido'), /no está registrado/);
  await assert.rejects(handle('savePrototypeStudio', { projectId, expectedRevision: 0, content, revision: 98 }), /campo/);
  await assert.rejects(handle('undoPrototypeStudio', { projectId, expectedRevision: 0, content }), /campo/);
  await assert.rejects(handle('savePrototypeStudio', { projectId, expectedRevision: NaN, content }), /versión/);
  await assert.rejects(handle('savePrototypeStudio', { get projectId() { throw new Error('getter ejecutado'); } }), /propiedad no permitida/);
  const current = await handle('savePrototypeStudio', { projectId, expectedRevision: 0, content });
  for (const patch of [
    { logoPath: '../otra.png' }, { logoPath: 'C:\\otro.png' }, { logoPath: 'https://sitio/foto' },
    { logoPath: '/foto.png' }, { logoPath: 'assets/..\\foto' }, { logoSha256: undefined },
    { font: 'Arial; color:red' }, { radius: 0.5 }, { radius: 33 }, { ink: 'blue' }, { name: 'a'.repeat(121) },
  ]) {
    await assert.rejects(handle('savePrototypeStudio', { projectId, expectedRevision: 1, content: {
      ...content, brand: { ...content.brand, ...patch },
    } }));
  }
  for (const patch of [
    { id: 'clave' }, { targetId: 'fuera' }, { kind: 'text' }, { sourceNodeId: 'desconocido' },
    { text: 'a'.repeat(2001) }, { x: NaN }, { width: 101 }, { fontSize: 9 }, { onClick: 'no' }, { imagePath: 'x.png' },
  ]) {
    const bad = structuredClone(content);
    Object.assign(bad.prototypes[0]!.screens[0]!.elements[2]!, patch);
    await assert.rejects(handle('savePrototypeStudio', { projectId, expectedRevision: 1, content: bad }));
  }
  const proto = content.prototypes[0]!;
  proto.startId = 'fuera';
  await assert.rejects(handle('savePrototypeStudio', { projectId, expectedRevision: 1, content }), /inicial/);
  assert.deepEqual(await handle('getPrototypeStudio', projectId), current);
});

test('LIENZO · acota el historial y rechaza versiones demasiado grandes sin desplazar la última edición', async t => {
  const { root, service, content, access, panel } = await setup(t);
  for (let expectedRevision = 0; expectedRevision < 52; expectedRevision++) {
    await service.savePrototypeStudio({ projectId, expectedRevision,
      content: { brand: { ...defaultBrand, name: 'Marca ' + expectedRevision }, prototypes: [] } });
  }
  const folder = join(root, 'lienzo', 'prototypes-v1');
  const file = join(folder, readdirSync(folder)[0]!);
  const before = readFileSync(file, 'utf8');
  const history = JSON.parse(before);
  assert.equal(history.versions.length, 51);
  assert.equal(history.cursor, 50);
  assert.equal(history.versions[0].brand.name, 'Marca 1');
  access.elements = panel.elements = Array.from({ length: 600 }, (_, i) => ({
    id: 'texto-' + i, kind: 'text', text: 'a'.repeat(2000),
  }));
  await assert.rejects(service.savePrototypeStudio({ projectId, expectedRevision: 52, content }), { code: 'limit-exceeded' });
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('LIENZO · un historial ajeno o dañado se rechaza completo y el archivo queda intacto', async t => {
  const { root, service, content } = await setup(t);
  await service.savePrototypeStudio({ projectId, expectedRevision: 0, content });
  const folder = join(root, 'lienzo', 'prototypes-v1');
  const file = join(folder, readdirSync(folder)[0]!);
  const good = JSON.parse(readFileSync(file, 'utf8'));
  for (const broken of ['{', JSON.stringify({ ...good, projectId: 'sur' }),
    JSON.stringify({ ...good, versions: [null, content] }), JSON.stringify({ ...good, cursor: 3 })]) {
    writeFileSync(file, broken);
    await assert.rejects(service.getPrototypeStudio(projectId), { code: 'incompatible-store' });
    await assert.rejects(service.savePrototypeStudio({ projectId, expectedRevision: 1, content }), { code: 'incompatible-store' });
    assert.equal(readFileSync(file, 'utf8'), broken);
  }
});
