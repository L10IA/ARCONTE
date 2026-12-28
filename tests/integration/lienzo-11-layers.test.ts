import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProtoElement, ProtoScreen } from '../../packages/contracts/src/lienzo-prototype.ts';
import { changeLayers, validateGroups, type LayerGroups } from '../../packages/core/src/lienzo-11-layers.ts';

const scene = (): ProtoScreen => ({
  id: 'inicio', name: 'Acceso', kind: 'login',
  sourceDocumentId: 'proyecto', sourceFrameId: 'portada', sourceRevision: 4,
  elements: [
    { id: 'a', kind: 'heading', text: 'Bruma', sourceNodeId: 'titulo' },
    { id: 'b', kind: 'button', text: 'Entrar', targetId: 'viajes', sourceNodeId: 'accion', fill: '#21594C' },
    { id: 'c', kind: 'image', text: 'Refugio', imagePath: 'recursos/lago.webp', imageSha256: 'f'.repeat(64), sourceNodeId: 'foto' },
    { id: 'd', kind: 'text', text: 'Llegada a las 15:00', sourceNodeId: 'nota' },
    { id: 'e', kind: 'text', text: 'Estancia', x: 10, y: 5, width: 80, height: 25 },
    { id: 'f', kind: 'button', text: 'Entrar', targetId: 'viajes' },
  ],
});
const ids = (s: ProtoScreen) => s.elements.map(e => e.id);
const none = new Set<string>();

test('agrupar y desagrupar desde la segunda capa conserva orden, identidad y vínculos', () => {
  const source = scene();
  const grouped = changeLayers(source, {}, none, 'b', 'group-next');
  assert.deepEqual(grouped.screen, source);
  assert.deepEqual(Object.values(grouped.groups), [['b','c']]);
  assert.equal(grouped.selected, 'b');
  validateGroups(grouped.screen, grouped.groups);
  const free = changeLayers(grouped.screen, grouped.groups, none, 'c', 'ungroup');
  assert.deepEqual(free, { screen: source, groups: {}, selected: 'c' });
  assert.deepEqual(source, scene());
});

test('mover intercambia bloques completos de distinta longitud y conserva la selección', () => {
  const source = scene();
  const groups = { uno: ['a','b','c'], dos: ['d','e'] };
  const moved = changeLayers(source, groups, none, 'b', 'down');
  assert.deepEqual(ids(moved.screen), ['d','e','a','b','c','f']);
  assert.equal(moved.selected, 'b');
  assert.deepEqual(moved.groups, groups);
  validateGroups(moved.screen, moved.groups);
  const restored = changeLayers(moved.screen, moved.groups, none, 'c', 'up');
  assert.deepEqual(restored.screen, source);
  const single = changeLayers(source, groups, none, 'f', 'up');
  assert.deepEqual(ids(single.screen), ['a','b','c','f','d','e']);
  assert.deepEqual(single.groups, groups);
  moved.screen.elements[0]!.text = 'Cambio en la copia';
  moved.groups.uno!.reverse();
  assert.deepEqual(groups.uno, ['a','b','c']);
  assert.deepEqual(source, scene());
});

test('duplicar desde una hija conserva contenido, destino, posición e imagen, sin atribuir origen', () => {
  const source = scene();
  source.elements[0]!.id = 'copia-1';
  source.elements[5]!.id = 'grupo-1';
  const groups = { 'copia-2': ['b','c','d','e'] };
  const before = structuredClone({ source, groups });
  const result = changeLayers(source, groups, none, 'c', 'duplicate');
  assert.deepEqual({ source, groups }, before);
  assert.deepEqual(result, changeLayers(source, groups, none, 'c', 'duplicate'));
  validateGroups(result.screen, result.groups);
  const all = [...ids(result.screen), ...Object.keys(result.groups)];
  assert.equal(new Set(all).size, all.length);
  const copies = result.screen.elements.slice(5,9);
  assert.equal(result.selected, copies[1]!.id);
  assert.deepEqual(Object.values(result.groups), [groups['copia-2'], copies.map(e => e.id)]);
  for (const [i, item] of copies.entries()) {
    const { sourceNodeId: _origin, ...fields } = source.elements[1 + i]!;
    assert.deepEqual(item, { ...fields, id: item.id });
    assert.equal(Object.hasOwn(item, 'sourceNodeId'), false);
  }
  copies[0]!.text = 'Cambio independiente';
  assert.equal(result.screen.elements[1]!.text, 'Entrar');
  assert.deepEqual({ source, groups }, before);
});

test('los bloqueos cubren integrantes, vecinos intercambiados y todo índice desplazado', () => {
  const source = scene();
  const groups = { uno: ['a','b'], dos: ['c','d'] };
  for (const protectedId of ['a','b','c','d','e','f']) {
    const locked = new Set([protectedId]);
    const tryChange = (id: string, action: Parameters<typeof changeLayers>[4]) =>
      () => changeLayers(source, groups, locked, id, action);
    assert.throws(tryChange('b','duplicate'), /protegida/);
    if (['a','b','c','d'].includes(protectedId)) {
      assert.throws(tryChange('b','down'), /protegida/);
      assert.throws(tryChange('c','up'), /protegida/);
    } else {
      assert.throws(tryChange('e','group-next'), /protegida/);
    }
    if (['a','b'].includes(protectedId)) assert.throws(tryChange('a','ungroup'), /protegida/);
  }
  const protect = new Set(['b']);
  const copied = changeLayers(source, groups, protect, 'e','duplicate');
  assert.equal(copied.screen.elements[1]!.id, 'b');
  assert.equal(copied.selected, copied.screen.elements[5]!.id);
  assert.deepEqual(copied.groups, groups);
  assert.deepEqual(source, scene());
  assert.deepEqual([...protect], ['b']);
});

test('los campos de formulario no se duplican, tampoco dentro de un grupo', () => {
  for (const kind of ['email','password','input'] as const) {
    const source = scene();
    source.elements[2] = { id:'c', kind, text:'Obligatorio', required:true };
    const before = structuredClone(source);
    assert.throws(() => changeLayers(source, {}, none, 'c','duplicate'), /formulario/);
    assert.throws(() => changeLayers(source, { bloque:['b','c'] }, none, 'b','duplicate'), /formulario/);
    assert.deepEqual(source, before);
  }
});

test('rechaza bordes, selección obsoleta y combinaciones no disponibles', () => {
  const source = scene();
  const groups = { bloque:['b','c'] };
  assert.throws(() => changeLayers(source, groups, none, 'a','up'), /principio/);
  assert.throws(() => changeLayers(source, groups, none, 'f','down'), /final/);
  assert.throws(() => changeLayers(source, groups, none, 'otra','duplicate'), /Selecciona/);
  assert.throws(() => changeLayers(source, groups, none, 'd','ungroup'), /grupo/);
  for (const id of ['a','b','c','f']) {
    assert.throws(() => changeLayers(source, groups, none, id,'group-next'), /sin grupo/);
  }
  assert.throws(() => changeLayers(source, groups, none, 'b', 'otro' as never), /acción/);
  assert.deepEqual(source, scene());
});

test('validación estricta de pertenencia, orden, huecos, identidades y datos propios', () => {
  const source = scene();
  let getterCalled = false;
  const getter = () => { getterCalled = true; return ['a','b']; };
  const bad: unknown[] = [
    null, [], { g:[] }, { g:['a'] }, { g:['a','c'] }, { g:['c','b'] }, { g:['a','a'] },
    { g:['a','b'], h:['b','c'] }, { g:['a','b'], h:['g','c'] }, { g:['a','otra'] },
    { a:['a','b'] }, { '':['a','b'] }, { constructor:['a','b'] }, JSON.parse('{"__proto__":["a","b"]}'),
    { g: ['a', , 'c'] }, { g: ['a',17] }, { g: 'ab' }, { [Symbol()]:['a','b'] },
    Object.create({ g:['a','b'] }),
    Object.defineProperty({},'g',{get:getter, enumerable:true}),
    { g:Object.defineProperty(['a','b'],1,{get:getter,enumerable:true}) },
  ];
  for (const value of bad) {
    assert.throws(() => validateGroups(source, value as LayerGroups));
    assert.throws(() => changeLayers(source, value as LayerGroups, none, 'e','duplicate'));
  }
  assert.equal(getterCalled, false);
  const duplicate = scene();
  duplicate.elements[0]!.id = 'b';
  assert.throws(() => validateGroups(duplicate, {}), /únicos/);
  validateGroups(source, Object.assign(Object.create(null), { dos:['b','c'] }));
});

test('64 capas caben, el primer exceso se rechaza sin fragmentar el grupo', () => {
  const source = scene();
  source.elements = Array.from({length:62}, (_,i): ProtoElement => ({ id:'id'+i, kind:'text', text:'Texto' }));
  const groups = { g:['id1','id2'] };
  const full = changeLayers(source,groups,none,'id1','duplicate');
  assert.equal(full.screen.elements.length,64);
  validateGroups(full.screen,full.groups);
  assert.throws(() => changeLayers(full.screen,full.groups,none,'id0','duplicate'), /64/);
  source.elements.push({ id:'id62',kind:'text',text:'Otra' });
  assert.throws(() => changeLayers(source,groups,none,'id1','duplicate'), /64/);
  assert.equal(source.elements.length,63);
  full.screen.elements.push({ id:'tooMany',kind:'text',text:'Extra' });
  assert.throws(() => validateGroups(full.screen,full.groups), /64/);
});
