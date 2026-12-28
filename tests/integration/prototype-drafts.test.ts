import assert from 'node:assert/strict';
import test from 'node:test';
import { edited, rebase, type Values } from '../../apps/desktop/src/renderer/prototype-drafts.ts';

function recover(base: Values, patch: Values, saved: Values) {
  return rebase({ ...base, ...saved }, { revision: 1, base, changes: edited(base, { ...base, ...patch }) });
}

test('LIENZO conserva el enlace nuevo al recuperar solo el texto de un botón', () => {
  const result = recover({ kind:'button', text:'Entrar' }, { text:'Acceder' }, { targetId:'panel' });
  assert.deepEqual(result, { values:{ kind:'button', text:'Acceder', targetId:'panel' }, conflicts:[] });
});

test('LIENZO respeta la nueva pantalla inicial y el nombre del prototipo al renombrar una pantalla', () => {
  const base = { title:'Acceso', label:'Prueba', startId:'login' };
  const result = recover(base, { title:'Ingreso' }, { label:'Equipo', startId:'panel' });
  assert.deepEqual(result, { values:{ title:'Ingreso', label:'Equipo', startId:'panel' }, conflicts:[] });
});

test('LIENZO pide decidir solo cuando el mismo campo se modificó con valores distintos', () => {
  const base = { text:'Entrar', color:'#aaaaaa' };
  const result = recover(base, { text:'Ingresar', color:'#bbbbbb' }, { text:'Acceder', color:'#bbbbbb' });
  assert.deepEqual(result.conflicts, ['text']);
  assert.equal(result.values.text, 'Ingresar');
  assert.deepEqual(edited({ text:'Acceder', color:'#bbbbbb' },result.values), { text:'Ingresar' });
  assert.deepEqual(recover(base, { text:'Ingresar' }, { text:'Ingresar' }).conflicts, []);
});

test('LIENZO distingue quitar un estilo de conservar el estilo de otra revisión', () => {
  const result = recover({ fontSize:20 }, { fontSize:undefined }, { fontSize:25, fill:'#ababab' });
  assert.deepEqual(result.conflicts, ['fontSize']);
  assert.deepEqual(result.values, { fontSize:undefined, fill:'#ababab' });
});

test('LIENZO advierte si cambiar la función del botón eliminaría un enlace reciente', () => {
  const result = recover({ kind:'button' }, { kind:'text' }, { targetId:'panel' });
  assert.deepEqual(result.conflicts, ['targetId']);
});

test('LIENZO pide decidir la función al deshacer mientras hay un destino pendiente', () => {
  const draft = recover({ kind:'button', text:'Ir' }, { text:'Abrir', targetId:'panel' }, { kind:'text' });
  assert.deepEqual(draft.conflicts, ['kind']);
  assert.deepEqual(draft.values, { kind:'button', text:'Abrir', targetId:'panel' });
});

test('LIENZO recupera la validación tras deshacer y respeta cambios entre campos compatibles', () => {
  const draft = recover({ kind:'email' }, { required:true }, { kind:'text' });
  assert.deepEqual(draft.conflicts, ['kind']);
  assert.deepEqual(draft.values, { kind:'email', required:true });
  const compatible = recover({ kind:'email' }, { required:true }, { kind:'input' });
  assert.deepEqual(compatible, { values:{ kind:'input', required:true }, conflicts:[] });
});
