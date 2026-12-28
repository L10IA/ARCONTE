import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLienzoHandler } from '../../apps/desktop/src/main/governance/lienzo-handler.ts';
import {
  resolvePrototype, verifyNewPrototypeAssets, type PrototypeMedia,
} from '../../apps/desktop/src/main/governance/lienzo-prototype-assets.ts';
import { defaultBrand, type PrototypeContent, type PrototypeStudio } from '../../packages/contracts/src/lienzo-prototype.ts';
import { createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';

const path = 'logo.png';
const image = (red: number) => createSolidPngBuffer(4, 4, [red, 25, 112, 255]);
const sha = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');
const encoded = (bytes: Buffer) => 'data:image/png;base64,' + bytes.toString('base64');

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-proto-assets-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projects = ['norte', 'sur'].map(id => ({ id, name: 'Informe', root: join(root, id) }));
  const service = new LienzoService(root);
  const handle = createLienzoHandler(service, () => projects.map(item => item.id));
  const read = (id: string) => handle('getPrototypeStudio', id) as Promise<PrototypeStudio>;
  const catalog: Array<{ projectId: string; relativePath: string; currentSha256: string }> = [];
  const media: PrototypeMedia = {
    root: id => projects.find(project => project.id === id)?.root ?? null,
    gallery: async () => catalog, // Incluso si se devuelven ambos proyectos, la resolución se acota por identidad.
    thumbnail: bytes => bytes,
  };
  const save = async (projectId: string, expectedRevision: number, content: PrototypeContent) => {
    const input = { projectId, expectedRevision, content };
    await verifyNewPrototypeAssets(input, read, media);
    return service.savePrototypeStudio(input);
  };
  for (const project of projects) {
    mkdirSync(project.root);
    const bytes = image(project.id === 'norte' ? 10 : 80);
    writeFileSync(join(project.root, path), bytes);
    catalog.push({ projectId: project.id, relativePath: path, currentSha256: sha(bytes) });
    const doc = await service.createDocument({ projectId: project.id, name: 'Acceso' });
    await save(project.id, 0, {
      brand: { ...defaultBrand, logoPath: path, logoSha256: sha(bytes) },
      prototypes: [{ id: 'sitio', name: 'Acceso', startId: 'uno', screens: [{
        id: 'uno', kind: 'login', name: 'Acceso', sourceDocumentId: doc.id,
        sourceFrameId: doc.frames[0]!.id, sourceRevision: doc.revision, elements: [],
      }] }],
    });
  }
  const query = { projectId: 'norte', expectedRevision: 1, prototypeId: 'sitio' };
  return { root, read, save, media, query, catalog, service };
}

test('LIENZO · misma imagen relativa en proyectos homónimos y vista externa solo por revisión guardada', async t => {
  const { media, read, query, catalog } = await setup(t);
  const north = await resolvePrototype(query, false, read, media);
  const south = await resolvePrototype({ ...query, projectId: 'sur', width: 390 }, true, read, media);
  assert.equal(north.assets[path], encoded(image(10)));
  assert.equal(south.assets[path], encoded(image(80)));
  assert.equal(south.width, 390);
  assert.equal((await resolvePrototype({ ...query, width: 1120 }, true, read, media)).width, 1120);
  for (const patch of [{ width: 400 }, { html: '<p>falso</p>' }, { assets: {} }, { script: 'falso' },
    { expectedRevision: 0 }, { prototypeId: 'ajeno' }, { projectId: 'otro' }]) {
    await assert.rejects(resolvePrototype({ ...query, width: 390, ...patch }, true, read, media));
  }
  catalog[0]!.projectId = 'sur';
  assert.equal((await resolvePrototype(query, false, read, media)).assets[path], undefined);
});

test('LIENZO · sustituir bytes en la misma ruta no altera la imagen al reabrir ni al deshacer', async t => {
  const { root, read, save, media, query, service, catalog } = await setup(t);
  const { brand, prototypes } = await read(query.projectId);
  const file = join(root, query.projectId, path);
  const other = image(125);
  writeFileSync(file, other);
  const reopen = (id: string) => new LienzoService(root).getPrototypeStudio(id);
  const changed = await resolvePrototype(query, false, reopen, media);
  assert.equal(changed.assets[path], undefined);
  assert.equal(changed.brand.logoSha256, sha(image(10)));
  const content = { brand: { ...brand, logoSha256: sha(other) }, prototypes };
  await assert.rejects(save(query.projectId, 1, content), /verificar/);
  catalog[0]!.currentSha256 = sha(other);
  await save(query.projectId, 1, content);
  assert.equal((await resolvePrototype({ ...query, expectedRevision: 2 }, false, read, media)).assets[path], encoded(other));
  const restored = await service.undoPrototypeStudio({ projectId: query.projectId, expectedRevision: 2 });
  assert.deepEqual(restored.brand, brand);
  assert.equal((await resolvePrototype({ ...query, expectedRevision: 3, width: 390 }, true, reopen, media)).assets[path], undefined);
  unlinkSync(file);
  const revised = await save(query.projectId, 3, { brand: { ...brand, name: 'Nueva marca' }, prototypes });
  assert.equal(revised.brand.logoSha256, brand.logoSha256);
  await assert.rejects(save(query.projectId, 4, content), /verificar/);
  assert.equal((await reopen(query.projectId)).revision, 4);
});

test('LIENZO · omite rutas con huellas ambiguas, miniaturas no raster y resultados de otra versión', async t => {
  const { query, media, read } = await setup(t);
  const screenImage = { id: 'foto', kind: 'image' as const, text: 'Foto', imagePath: path, imageSha256: sha(image(80)) };
  const studio = await read(query.projectId);
  studio.prototypes[0]!.screens[0]!.elements.push(screenImage);
  assert.equal((await resolvePrototype(query, false, async () => studio, media)).assets[path], undefined);
  for (const bytes of [Buffer.from('<svg/>'), Buffer.alloc(256 * 1024 + 1)]) {
    const omitted = await resolvePrototype(query, false, read, { ...media, thumbnail: () => bytes });
    assert.equal(omitted.assets[path], undefined);
  }
  let revision = 1;
  await assert.rejects(resolvePrototype(query, false, async id => ({ ...await read(id), revision: revision++ }), media), /otra versión/);
});
