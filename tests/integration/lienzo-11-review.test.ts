import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prototype } from '../../packages/contracts/src/lienzo-prototype.ts';
import {
  applyLienzo11Copy, previewLienzo11, type Lienzo11Permit, type Lienzo11Proposal,
  type Lienzo11Selection, type Lienzo11Source, type Lienzo11Result,
} from '../../packages/core/src/lienzo-11-review.ts';

function example() {
  const prototype: Prototype = {
    id: 'viajes', name: 'Bruma', startId: 'acceso',
    screens: [
      { id: 'acceso', name: 'Acceso', kind: 'login',
        sourceDocumentId: 'origen', sourceFrameId: 'portada', sourceRevision: 9,
        elements: [
          { id: 'accion', sourceNodeId: 'principal', kind: 'button', text: 'Entrar', targetId: 'panel',
            fill: '#254352', x: 8, y: 10, width: 35, height: 15 },
          { id: 'vecina', kind: 'card', text: 'Destino', x: 52, y: 10, width: 35, height: 15 },
          { id: 'dato', kind: 'email', text: 'Correo', required: true, x: 0, y: 45, width: 32, height: 10 },
        ] },
      { id: 'panel', name: 'Mis viajes', kind: 'dashboard',
        sourceDocumentId: 'origen', sourceFrameId: 'interior', sourceRevision: 8,
        elements: [
          { id: 'accion', sourceNodeId: 'principal', kind: 'button', text: 'Volver', targetId: 'acceso' },
          { id: 'foto', kind: 'image', text: 'Lago', imagePath: 'fotos/lago.png', imageSha256: 'f'.repeat(64) },
        ] },
    ],
  };
  const source = { kind: 'prototype', projectId: 'norte', revision: 12, prototype } satisfies Lienzo11Source;
  const selection: Lienzo11Selection = {
    projectId: 'norte', revision: 12, prototypeId: 'viajes', screenId: 'acceso', elementId: 'accion',
  };
  const permit: Lienzo11Permit = {
    selection: { ...selection }, version: 2, active: true, locked: false, canPreview: true, canApplyCopy: true,
    allowed: ['text', 'color', 'fontSize', 'fill', 'x', 'y', 'width', 'height'],
    // Mediciones sintéticas del adaptador de prueba. No acreditan geometría de un navegador.
    measure: proto => proto.screens.flatMap(screen => screen.elements.map(el => ({
      screenId: screen.id, elementId: el.id, x: el.x ?? 0, y: el.y ?? 0,
      width: el.width ?? 30, height: el.id === 'vecina' ? 134 : el.height ?? 30,
    }))),
  };
  const proposal: Lienzo11Proposal = { selection, changes: { text: 'Acceder' } };
  return { source, permit, proposal };
}

function denied(result: Lienzo11Result, code: string) {
  assert.equal(result.ok, false);
  assert.equal(result.code, code);
  assert.ok(result.message.length > 0);
  assert.ok(!('copy' in result));
}

test('C0.1 conserva la fuente, procedencia, navegación, imagen y segunda instancia del mismo componente', async () => {
  const { source, permit, proposal } = example();
  const before = structuredClone(source);
  const result = await previewLienzo11(source, permit, proposal);
  assert.equal(result.ok, true);
  assert.match(result.digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(result.origin, { ...proposal.selection, sourceDocumentId: 'origen', sourceFrameId: 'portada',
    sourceRevision: 9, sourceNodeId: 'principal' });
  const expected = structuredClone(before.prototype);
  expected.screens[0]!.elements[0]!.text = 'Acceder';
  assert.deepEqual(result.copy, expected);
  // El contenido mostrado deja de ser una fuente de confianza en cuanto se entrega a la interfaz.
  result.copy.screens[0]!.elements[0]!.targetId = 'acceso';
  result.copy.screens[1]!.elements.length = 0;
  const applied = await applyLienzo11Copy(source, permit, proposal, { approve: true, digest: result.digest });
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.copy, expected);
  applied.copy.screens[0]!.elements[1]!.text = 'Edición local';
  assert.deepEqual(source, before);
});

test('una pieza no puede cubrir una zona nueva de otra aunque la vecina conserve su caja', async () => {
  const { source, permit, proposal } = example();
  source.prototype.screens[0]!.kind = 'custom';
  const move = (x: number) => previewLienzo11(source, permit, { ...proposal, changes: { x } });
  assert.equal((await move(17)).ok, true); // borde común
  denied(await move(18), 'overlap');
  denied(await move(52), 'overlap');
});

test('maqueta y aplicación conservan su propia autoridad, incluso con un permiso de prototipo', async () => {
  const { source, permit, proposal } = example();
  for (const kind of ['mockup', 'application'] as const) {
    const original: Lienzo11Source = { projectId: source.projectId, revision: source.revision, kind };
    denied(await previewLienzo11(original, permit, proposal), 'read-only');
    denied(await applyLienzo11Copy(original, permit, proposal, { approve: true, digest: 'a'.repeat(64) }), 'read-only');
  }
});

test('la selección vincula proyecto, prototipo, pantalla, instancia y revisión del anfitrión', async () => {
  const { source, permit, proposal } = example();
  for (const altered of [{ projectId: 'sur' }, { prototypeId: 'copia' }, { screenId: 'panel' }, { elementId: 'vecina' }]) {
    const selection = { ...proposal.selection, ...altered };
    denied(await previewLienzo11(source, permit, { ...proposal, selection }), 'scope');
    denied(await previewLienzo11(source, { ...permit, selection }, proposal), 'scope');
  }
  denied(await previewLienzo11({ ...source, projectId: 'sur' }, permit, proposal), 'scope');
  denied(await previewLienzo11({ ...source, revision: 13 }, permit, proposal), 'revision');
  denied(await previewLienzo11(source, permit, { ...proposal, selection: { ...proposal.selection, revision: 13 } }), 'revision');
  const screens = source.prototype.screens;
  screens.push(structuredClone(screens[0]!));
  denied(await previewLienzo11(source, permit, proposal), 'scope');
  screens.pop();
  const elements = screens[0]!.elements;
  elements.push(structuredClone(elements[0]!));
  denied(await previewLienzo11(source, permit, proposal), 'scope');
  elements.splice(0, elements.length);
  denied(await previewLienzo11(source, permit, proposal), 'scope');
});

test('una colección compartida por dos pantallas no convierte el cambio local en un cambio común', async () => {
  const { source, permit, proposal } = example();
  source.prototype.screens[1]!.elements = source.prototype.screens[0]!.elements;
  const result = await previewLienzo11(source, permit, proposal);
  assert.equal(result.ok, true);
  assert.equal(result.copy.screens[1]!.elements[0]!.text, 'Entrar');
});

test('rechaza permisos afirmados por el solicitante, propiedades extra, descriptores y valores inválidos', async () => {
  const { source, permit, proposal } = example();
  const before = structuredClone(source);
  let used = false;
  for (const extra of [{ permit }, { approve: true }, { origin: {} }, { measure: permit.measure }, { locked: false }]) {
    denied(await previewLienzo11(source, permit, { ...proposal, ...extra }), 'invalid');
  }
  const inherited = Object.create({ fill: '#ffffff' });
  inherited.text = 'Acceder';
  for (const changes of [
    null, [], {}, inherited, { text: '   ' }, { text: 'x'.repeat(2001) }, { text: '\uD800' }, { text: 'A\0B' },
    { text: 'Acceder', targetId: 'acceso' }, { required: false }, { sourceNodeId: 'otro' }, { imagePath: 'a' },
    { text: 'Acceder', [Symbol()]: true }, { color: ['#123456'] }, { fill: 'url(x)' },
    { fontSize: NaN }, { fontSize: 9 }, { fontSize: 11 }, { fontSize: 121 }, { x: Infinity }, { width: '2' },
    { get text() { used = true; return 'Acceder'; } },
    Object.defineProperty({ text: 'Acceder' }, 'hidden', { value: true }),
    JSON.parse('{"text":"Bien","__proto__":{"active":true}}'),
  ]) denied(await previewLienzo11(source, permit, { ...proposal, changes }), 'invalid');
  assert.equal(used, false);
  assert.deepEqual(source, before);
  denied(await previewLienzo11(source, permit, { ...proposal, changes: { text: 'Entrar' } }), 'unchanged');
});

test('solo permite ajustar geometría completa dentro de la pantalla y las propiedades autorizadas', async () => {
  const { source, permit, proposal } = example();
  const changes = { x: 12, y: 20, width: 24, height: 15, fill: '#355A31', color: '#FFFFFF', fontSize: 18 };
  denied(await previewLienzo11(source, { ...permit, allowed: ['x', 'y'] }, { ...proposal, changes }), 'property');
  const result = await previewLienzo11(source, permit, { ...proposal, changes });
  assert.equal(result.ok, true);
  assert.deepEqual(result.copy.screens[0]!.elements[0], { ...source.prototype.screens[0]!.elements[0], ...changes });
  for (const bad of [{ x: -1 }, { y: 100 }, { width: 0 }, { height: 0.5 }, { height: 91 }, { x: 80, width: 25 }]) {
    denied(await previewLienzo11(source, permit, { ...proposal, changes: bad }), 'bounds');
  }
  delete source.prototype.screens[0]!.elements[0]!.x;
  denied(await previewLienzo11(source, permit, { ...proposal, changes }), 'bounds');
});

test('la altura vecina pasa de 134 a 202 y bloquea incluso una propuesta aprobada con la medida anterior', async () => {
  const { source, permit, proposal } = example();
  const result = await previewLienzo11(source, permit, proposal);
  assert.equal(result.ok, true);
  const changed: Lienzo11Permit = {
    ...permit,
    measure: proto => permit.measure(proto).map(b => b.elementId === 'vecina' &&
      proto.screens[0]!.elements[0]!.text === 'Acceder' ? { ...b, height: 202 } : b),
  };
  denied(await previewLienzo11(source, changed, proposal), 'indirect');
  denied(await applyLienzo11Copy(source, changed, proposal, { approve: true, digest: result.digest }), 'indirect');
  assert.equal(source.prototype.screens[0]!.elements[0]!.text, 'Entrar');
});

test('no confunde medidas ausentes, ambiguas o inválidas con ausencia de efectos', async () => {
  const { source, permit, proposal } = example();
  const boxes = permit.measure(source.prototype);
  for (const measure of [
    () => boxes.slice(1), () => [boxes[1]!, ...boxes.slice(1)],
    () => boxes.map(b => ({ ...b, x: NaN })), () => boxes.map(b => ({ ...b, height: 0 })),
    () => boxes.map(b => ({ ...b, height: -3 })),
    () => { throw new Error('Sin medida'); },
  ]) denied(await previewLienzo11(source, { ...permit, measure }, proposal), 'measurement');
});

test('caducidad, bloqueo, retirada o cambio del permiso dejan sin efecto la confirmación', async () => {
  const { source, permit, proposal } = example();
  const result = await previewLienzo11(source, permit, proposal);
  assert.equal(result.ok, true);
  const decision = { approve: true, digest: result.digest };
  for (const change of [{ canPreview: false }, { canApplyCopy: false }, { active: false }]) {
    denied(await applyLienzo11Copy(source, { ...permit, ...change }, proposal, decision), 'permission');
  }
  denied(await applyLienzo11Copy(source, { ...permit, locked: true }, proposal, decision), 'locked');
  denied(await applyLienzo11Copy(source, { ...permit, allowed: ['fill'] }, proposal, decision), 'property');
  denied(await applyLienzo11Copy(source, { ...permit, version: 3 }, proposal, decision), 'approval');
  denied(await applyLienzo11Copy({ ...source, revision: 13 }, permit, proposal, decision), 'revision');
});

test('cambiar cualquier parte de la propuesta o de la base obliga a revisar otra vez', async () => {
  const { source, permit, proposal } = example();
  const result = await previewLienzo11(source, permit, proposal);
  assert.equal(result.ok, true);
  const decision = { approve: true, digest: result.digest };
  denied(await applyLienzo11Copy(source, permit, proposal, { ...decision, approve: false }), 'approval');
  denied(await applyLienzo11Copy(source, permit, proposal, { ...decision, digest: '' }), 'approval');
  denied(await applyLienzo11Copy(source, permit, { ...proposal, changes: { text: 'Otro' } }, decision), 'approval');
  source.prototype.screens[1]!.elements[1]!.text = 'Cambio humano pendiente';
  denied(await applyLienzo11Copy(source, permit, proposal, decision), 'approval');
  assert.equal(source.prototype.screens[1]!.elements[1]!.text, 'Cambio humano pendiente');
});

test('la huella y la copia se calculan con una sola instantánea antes de esperar a Web Crypto', async () => {
  const { source, permit, proposal } = example();
  const result = await previewLienzo11(source, permit, proposal);
  assert.equal(result.ok, true);
  const decision = { approve: false, digest: result.digest };
  const pending = applyLienzo11Copy(source, permit, proposal, decision);
  decision.approve = true;
  denied(await pending, 'approval');
  const approved = applyLienzo11Copy(source, permit, proposal, decision);
  source.prototype.name = 'Cambio tardío';
  proposal.changes.text = 'Propuesta tardía';
  const snapshot = await approved;
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.copy.name, 'Bruma');
  assert.equal(snapshot.copy.screens[0]!.elements[0]!.text, 'Acceder');
});
