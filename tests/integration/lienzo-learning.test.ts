import assert from 'node:assert/strict';
import test from 'node:test';
import { checkpoint, currentMilestone, freshRecord, initialPractice, progress, readLesson } from '../../apps/desktop/src/renderer/lienzo-learning.ts';

const label = 'Mi escapada';
const edit = progress(initialPractice, {type:'edit',label});
const click = {type:'navigate',label,from:'acceso',button:'entrar',to:'viajes'} as const;
const tested = progress(edit,click);
const event = {type:'download',label,format:'html',start:'acceso'} as const;

test('el paso inicial requiere un texto nuevo y no vacío', () => {
  for (const text of ['','  ',initialPractice.label,' Iniciar sesión ']) {
    assert.equal(currentMilestone(progress(initialPractice,{type:'edit',label:text})), 'edit');
  }
  assert.equal(currentMilestone(edit),'try');
  assert.equal(currentMilestone(progress(edit,event)),'try');
});

test('solo el botón correcto, el texto probado y la ruta de práctica acreditan el acceso', () => {
  for (const key of ['label','button','from','to']) {
    assert.equal(progress(edit,{...click,[key]:'otro'}),edit);
  }
  assert.equal(currentMilestone(tested),'export');
  assert.equal(currentMilestone(progress(tested,{type:'edit',label:'Otro nombre'})),'try');
});

test('solo la solicitud de HTML de la versión probada completa el recorrido', () => {
  for (const key of ['label','format','start']) assert.equal(progress(tested,{...event,[key]:'otro'}),tested);
  const finished = progress(tested,event);
  assert.deepEqual(checkpoint(finished),{state:'done',step:'finish'});
  assert.deepEqual(progress(finished,{type:'reset'}),initialPractice);
  assert.equal(progress(finished,{type:'edit',label:'Cambió'}).tested,false);
});

test('el progreso excluye el texto de práctica y no se fía de datos inválidos', () => {
  const record = checkpoint(tested);
  assert.deepEqual(record,{state:'paused',step:'export'});
  assert.deepEqual(readLesson(JSON.stringify({...record,label})),record);
  for (const value of [null,'{}','[','null','{"state":"done","step":"try"}','{"state":"paused","step":"otro"}']) {
    assert.deepEqual(readLesson(value),freshRecord);
  }
  assert.equal(readLesson('{"state":"skipped"}').state,'skipped');
  assert.equal(currentMilestone(initialPractice),'edit');
});
