import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { screenFromFrame, wireframeOperations } from '../../apps/desktop/src/renderer/prototype-wireframe.ts';
import { lienzoSteps } from '../../apps/desktop/src/renderer/lienzo-guide.ts';
import { defaultBrand, type BrandKit } from '../../packages/contracts/src/lienzo-prototype.ts';
import { lienzoLimits, type LienzoDocument, type LienzoNode } from '../../packages/contracts/src/lienzo.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';

async function createStudy(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-prototype-brand-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const service = new LienzoService(root);
  const doc = await service.createDocument({ projectId: 'project', name: 'Prototipo local' });
  const apply = (current: LienzoDocument, kind: 'login' | 'dashboard') => service.applyOperations({
    projectId: doc.projectId, documentId: doc.id, expectedRevision: current.revision,
    operations: wireframeOperations(current, kind),
  });
  return { service, doc, apply };
}

test('La práctica de LIENZO comprueba el documento, el marco y el resultado de la prueba en el mismo proyecto', async t => {
  const { doc, apply, service } = await createStudy(t);
  const access = await apply(doc, 'login');
  const frameId = access.frames.at(-1)!.id;
  const noop = () => {};
  const practice = { projectId: doc.projectId, documentId: doc.id, frameId, mobile: true, checked: true, reopened: true, showMobile: noop, reopen: noop };
  const state = { doc: access, projectId: doc.projectId, frameId, busy: false, inPrototype: false,
    newDocument: noop, addLogin: noop, selectTitle: noop, openPrototype: noop };
  assert.deepEqual(lienzoSteps(state).map(s => s.done), [true, false, false, false]);
  const changed = await service.applyOperations({
    projectId: doc.projectId, documentId: doc.id, expectedRevision: access.revision,
    operations: [{ type: 'update-node', nodeId: access.nodes[0]!.id, patch: { text: 'Acceso del equipo' } }],
  });
  const completed = { ...state, doc: changed, inPrototype: true, practice };
  assert.deepEqual(lienzoSteps(completed).map(s => s.done), [true, true, true, true]);
  assert.deepEqual(lienzoSteps({ ...completed, practice: { ...practice, checked: false } }).map(s => s.done), [true, true, true, false]);
  assert.deepEqual(lienzoSteps({ ...completed, frameId: doc.frames[0]!.id }).map(s => s.done), [true, false, false, false]);
  assert.deepEqual(lienzoSteps({ ...completed, projectId: 'otro' }).map(s => s.done), [false, false, false, false]);
  assert.deepEqual(lienzoSteps({ ...completed, doc: { ...changed, id: 'otro' } }).map(s => s.done), [true, true, false, false]);
});

test('Plantillas de LIENZO en lotes editables, independientes y reversibles', async t => {
  const { service, doc, apply } = await createStudy(t);
  const access = await apply(doc, 'login');
  const frame = access.frames.at(-1)!;
  assert.equal(frame.name, 'Acceso');
  assert.ok(frame.x > doc.frames[0]!.x + doc.frames[0]!.width);
  assert.equal(access.revision, doc.revision + 1);
  assert.equal(access.nodes.length, 5);
  for (const node of access.nodes) {
    assert.equal(node.frameId, frame.id);
    assert.ok(!node.locked && !node.hidden);
    assert.ok(node.x >= frame.x && node.x + node.width <= frame.x + frame.width);
    assert.ok(node.y >= frame.y && node.y + node.height <= frame.y + frame.height);
  }
  const email = access.nodes.find(node => node.name === 'Campo de correo')!;
  const changed = await service.applyOperations({
    projectId: doc.projectId, documentId: doc.id, expectedRevision: access.revision,
    operations: [{ type: 'update-node', nodeId: email.id, patch: { text: 'Tu correo de trabajo' } }],
  });
  const login = screenFromFrame(changed, frame.id);
  assert.equal(login.kind, 'login');
  assert.equal(login.sourceRevision, changed.revision);
  assert.deepEqual(login.elements.map(item => item.kind), ['heading', 'text', 'email', 'password', 'button']);
  assert.equal(login.elements[2]?.sourceNodeId, email.id);
  assert.equal(login.elements[2]?.text, 'Tu correo de trabajo');
  assert.equal(login.elements[2]?.required, true);
  assert.equal(login.elements[3]?.required, true);
  assert.equal(login.elements[4]?.fill, undefined, 'la marca debe colorear el botón');
  const dashboard = await apply(changed, 'dashboard');
  const panel = screenFromFrame(dashboard, dashboard.frames.at(-1)!.id);
  assert.equal(panel.kind, 'dashboard');
  assert.deepEqual(panel.elements.map(item => item.kind), ['heading', 'text', 'card', 'card', 'card', 'button']);
  assert.ok(panel.elements.filter(item => item.kind === 'card').every(card => /^\d+\n/.test(card.text)));
  assert.equal(panel.elements.at(-1)?.text, 'Cerrar sesión');
  assert.ok(dashboard.frames.at(-1)!.x >= frame.x + frame.width);
  assert.equal(new Set(dashboard.nodes.map(node => node.id)).size, dashboard.nodes.length);
  const undone = await service.undo(doc.projectId, doc.id);
  assert.deepEqual(undone.nodes, changed.nodes);
  assert.deepEqual(undone.frames, changed.frames);
  const restored = await service.redo(doc.projectId, doc.id);
  assert.deepEqual(restored.nodes, dashboard.nodes);
  const repeated = await apply(restored, 'login');
  assert.equal(repeated.frames.at(-1)?.name, 'Acceso 2');
});

test('Conversión libre conserva orden, posición relativa, estilos, imagen y campos visibles del marco', async t => {
  const { doc } = await createStudy(t);
  const frame = doc.frames[0]!;
  frame.width = 1000;
  frame.height = 500;
  const node: LienzoNode = {
    id: 'base', kind: 'rect', frameId: frame.id, name: 'Fondo', x: frame.x + 50, y: frame.y + 125, width: 200, height: 50,
  };
  doc.nodes = [
    { ...node, id: 'shape', style: { fill: '#13579B' } },
    { ...node, id: 'name', name: 'Campo de nombre opcional', kind: 'text', text: 'Nombre' },
    { ...node, id: 'logo', name: 'Logotipo', kind: 'image', imageRelativePath: 'assets/icon.png', imageSha256: 'a'.repeat(64) },
    { ...node, id: 'outside', frameId: null },
    { ...node, id: 'hidden', hidden: true },
    { ...node, id: 'invisible', style: { opacity: 0 } },
    { ...node, id: 'header', kind: 'text', text: 'Portada', style: { fontSize: 150 } },
    { ...node, id: 'action', kind: 'button', buttonVariant: 'icon-only', text: '→', accessibleName: 'Continuar', buttonHref: '/inicio' },
  ];
  const screen = screenFromFrame(doc, frame.id);
  assert.equal(screen.kind, 'custom');
  assert.equal(screen.sourceDocumentId, doc.id);
  assert.equal(screen.sourceFrameId, frame.id);
  assert.deepEqual(screen.elements.map(item => item.sourceNodeId), ['shape', 'name', 'logo', 'header', 'action']);
  assert.deepEqual(screen.elements.map(item => item.kind), ['shape', 'input', 'image', 'heading', 'button']);
  const [shape, field, image, title, button] = screen.elements;
  assert.deepEqual([shape!.x, shape!.y, shape!.width, shape!.height], [5, 25, 20, 10]);
  assert.equal(shape!.fill, '#13579B');
  assert.equal(field!.required, false);
  assert.equal(image!.imagePath, 'assets/icon.png');
  assert.equal(image!.imageSha256, 'a'.repeat(64));
  assert.equal(title!.fontSize, 120);
  assert.equal(button!.text, 'Continuar');
  assert.equal(button!.targetId, undefined);
});

test('La conversión informa de marcos vacíos, obsoletos y límites antes de insertar', async t => {
  const { doc } = await createStudy(t);
  assert.throws(() => screenFromFrame(doc, 'stale'), /ya no existe/);
  assert.throws(() => screenFromFrame(doc, doc.frames[0]!.id), /vacío/);
  const full = { ...doc, frames: Array.from({ length: lienzoLimits.maxFramesPerDocument }, () => doc.frames[0]!) };
  assert.throws(() => wireframeOperations(full, 'login'), /no admite todas las capas/);
  assert.equal(doc.nodes.length, 0);
});

test('Kit de marca presenta los controles, el contraste y una muestra sin formularios anidados', () => {
  const path = fileURLToPath(new URL('../../apps/desktop/src/renderer/prototype-brand.tsx', import.meta.url));
  const build = buildSync({
    entryPoints: [path], platform: 'node', bundle: true, format: 'cjs', jsx: 'automatic',
    loader: { '.css': 'empty' }, external: ['react', 'react/*'], write: false,
  });
  type Module = typeof import('../../apps/desktop/src/renderer/prototype-brand.tsx');
  const mod = { exports: {} as Module };
  new Function('module', 'exports', 'require', build.outputFiles[0]!.text)(mod, mod.exports, createRequire(path));
  const render = (brand: BrandKit) => renderToStaticMarkup(createElement(mod.exports.PrototypeBrand, {
    projectId: 'project', brand, busy: false, onSave: async () => {},
  }));
  const initial = render(defaultBrand);
  for (const name of ['name', 'primary', 'accent', 'background', 'ink', 'font', 'heading-font', 'button-style', 'radius', 'logo', 'pick-logo', 'preview', 'save']) {
    assert.ok(initial.includes('data-testid="prototype-brand-' + name + '"'), name);
  }
  assert.doesNotMatch(initial, /<form\b|prototype-brand-contrast-warning/);
  const pale = render({ ...defaultBrand, ink: '#FFFFFF', primary: '#FFFFFF', buttonStyle: 'outline', name: '<Demo>' });
  assert.match(pale, /prototype-brand-contrast-warning/);
  assert.match(pale, /prototype-brand-contrast-suggest/);
  assert.match(pale, /color:#000000/);
  assert.match(pale, /&lt;Demo&gt;/);
});
