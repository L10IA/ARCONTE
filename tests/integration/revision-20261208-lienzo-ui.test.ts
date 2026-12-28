import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { stripIpcErrorPrefix } from '../../apps/desktop/src/renderer/acp-feedback.ts';
import {
  clampElevenLabsSfxDuration,
  createLatestRequestGuard,
  createLienzoActionTurn,
  elevenLabsCostLabel,
  HIGGSFIELD_COST_LABEL,
  isSameLienzoDocument,
  resolveLienzoNumberField,
  resolveLienzoTextField,
} from '../../apps/desktop/src/renderer/lienzo-ui-helpers.ts';

const renderer = new URL('../../apps/desktop/src/renderer/', import.meta.url);
const lienzoSources = readdirSync(renderer)
  .filter(name => /^lienzo-.*\.tsx$/.test(name))
  .map(name => ({ name, text: readFileSync(new URL(name, renderer), 'utf8') }));

test('inspector: un campo numérico vacío o no válido restaura en vez de confirmar 0', () => {
  assert.deepEqual(resolveLienzoNumberField('', '120'), { kind: 'invalid' });
  assert.deepEqual(resolveLienzoNumberField('   ', '120'), { kind: 'invalid' });
  assert.deepEqual(resolveLienzoNumberField('abc', '120'), { kind: 'invalid' });
  assert.deepEqual(resolveLienzoNumberField('Infinity', '120'), { kind: 'invalid' });
});

test('inspector: un campo numérico solo se confirma si cambió', () => {
  assert.deepEqual(resolveLienzoNumberField('120', '120'), { kind: 'unchanged' });
  assert.deepEqual(resolveLienzoNumberField(' 120.0 ', '120'), { kind: 'unchanged' });
  assert.deepEqual(resolveLienzoNumberField('0', '120'), { kind: 'commit', value: 0 });
  assert.deepEqual(resolveLienzoNumberField('-35.5', '120'), { kind: 'commit', value: -35.5 });
});

test('inspector: ancho y alto respetan el mínimo sin generar una operación vacía', () => {
  assert.deepEqual(resolveLienzoNumberField('1', '40', 2), { kind: 'commit', value: 2 });
  assert.deepEqual(resolveLienzoNumberField('0', '2', 2), { kind: 'unchanged' });
  assert.deepEqual(resolveLienzoNumberField('', '2', 2), { kind: 'invalid' });
});

test('inspector: los campos de texto recortan, exigen valor cuando es obligatorio y detectan cambios', () => {
  assert.deepEqual(resolveLienzoTextField('  Botón  ', 'Botón'), { kind: 'unchanged' });
  assert.deepEqual(resolveLienzoTextField(' Portada ', 'Botón'), { kind: 'commit', value: 'Portada' });
  assert.deepEqual(resolveLienzoTextField('   ', 'Botón', { required: true }), { kind: 'invalid' });
  assert.deepEqual(
    resolveLienzoTextField('', 'Abrir', { required: true, requiredMessage: 'Falta el nombre.' }),
    { kind: 'invalid', message: 'Falta el nombre.' },
  );
  // Un destino opcional sí puede vaciarse.
  assert.deepEqual(resolveLienzoTextField('', '#seccion'), { kind: 'commit', value: '' });
  // El texto del nodo se conserva literal, con sus espacios y saltos.
  assert.deepEqual(resolveLienzoTextField(' hola\n', 'hola', { trim: false }), { kind: 'commit', value: ' hola\n' });
  assert.deepEqual(resolveLienzoTextField('hola', 'hola', { trim: false }), { kind: 'unchanged' });
});

test('conectores: el resultado solo se aplica al mismo documento del mismo proyecto', () => {
  const open = { projectId: 'p', id: 'd1' };
  assert.equal(isSameLienzoDocument(open, { projectId: 'p', id: 'd1' }), true);
  assert.equal(isSameLienzoDocument(open, { projectId: 'p', id: 'd2' }), false);
  assert.equal(isSameLienzoDocument(open, { projectId: 'q', id: 'd1' }), false);
  assert.equal(isSameLienzoDocument(null, open), false);
  assert.equal(isSameLienzoDocument(open, undefined), false);
});

test('conectores: la estimación mostrada coincide con lo que se envía', () => {
  assert.equal(elevenLabsCostLabel('speech', '  hola mundo  ', '3'), '~10 caracteres en tu cuenta ElevenLabs');
  assert.equal(elevenLabsCostLabel('sfx', 'trueno', '4.5'), 'SFX 4.5s en tu cuenta ElevenLabs');
  // La etiqueta usa la duración ya acotada, la misma que viaja en la solicitud.
  assert.equal(clampElevenLabsSfxDuration('100'), 22);
  assert.equal(clampElevenLabsSfxDuration('0.1'), 0.5);
  assert.equal(clampElevenLabsSfxDuration(''), 3);
  assert.equal(elevenLabsCostLabel('sfx', 'trueno', '100'), 'SFX 22s en tu cuenta ElevenLabs');
  assert.match(HIGGSFIELD_COST_LABEL, /Higgsfield/);
});

test('compilación: solo la solicitud más reciente sigue vigente', () => {
  const guard = createLatestRequestGuard();
  const first = guard.next();
  assert.equal(first(), true);
  const second = guard.next();
  assert.equal(first(), false, 'la compilación anterior ya no puede aplicar su resultado');
  assert.equal(second(), true);
});

test('acciones: sin cola se descarta la segunda; con cola espera su turno en orden', async () => {
  const turn = createLienzoActionTurn();
  const log: string[] = [];
  const gate = Promise.withResolvers<void>();

  const first = turn.run(async waited => {
    log.push(`a:${waited}`);
    await gate.promise;
    log.push('a:fin');
  });
  assert.equal(turn.busy, true);
  assert.equal(await turn.run(async () => { log.push('descartada'); }), false);

  const second = turn.runQueued(async waited => { log.push(`b:${waited}`); });
  const third = turn.runQueued(async waited => { log.push(`c:${waited}`); });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(log, ['a:false'], 'las acciones en cola no empiezan antes de tiempo');

  gate.resolve();
  assert.deepEqual(await Promise.all([first, second, third]), [true, true, true]);
  assert.deepEqual(log, ['a:false', 'a:fin', 'b:true', 'c:true']);
  assert.equal(turn.busy, false);

  // Con el turno libre, una acción en cola empieza de inmediato y sin espera.
  assert.equal(await turn.runQueued(async waited => { log.push(`d:${waited}`); }), true);
  assert.equal(log.at(-1), 'd:false');
});

test('acciones: un fallo libera el turno para la siguiente', async () => {
  const turn = createLienzoActionTurn();
  const failed = turn.run(async () => { throw new Error('fallo'); });
  const queued = turn.runQueued(async () => {});
  await assert.rejects(failed, /fallo/);
  assert.equal(await queued, true);
  assert.equal(turn.busy, false);
});

test('errores: LIENZO muestra el mensaje sin el prefijo del puente de Electron', () => {
  const raw = new Error("Error invoking remote method 'arconte:lienzo': Error: El marco de destino ya no existe.");
  assert.equal(stripIpcErrorPrefix(raw, 'Respaldo'), 'El marco de destino ya no existe.');
  assert.equal(stripIpcErrorPrefix('sin detalle', 'Respaldo'), 'Respaldo');
  assert.ok(lienzoSources.length >= 5);
  for (const { name, text } of lienzoSources) {
    assert.doesNotMatch(text, /instanceof Error \? \w+\.message/, `${name} muestra el mensaje del puente sin limpiar`);
  }
});

test('interfaz: los campos del inspector no se remontan con cada revisión y los avisos no prometen atajos inexistentes', () => {
  const workspace = lienzoSources.find(source => source.name === 'lienzo-workspace.tsx')!.text;
  assert.doesNotMatch(workspace, /key=\{`\$\{selectedNode\.id\}[^`]*\$\{doc\.revision\}`\}/);
  assert.doesNotMatch(workspace, /Ctrl\+Z/);
  assert.match(workspace, /<LienzoCodePanel\s+key=\{`\$\{doc\.projectId\}:\$\{doc\.id\}`\}/);
  assert.match(workspace, /<LienzoVideoPanel\s+key=\{`\$\{doc\.projectId\}:\$\{doc\.id\}`\}/);
});
