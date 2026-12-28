// Pendientes de la Fase 4 del plan de la revisión del 8-9 de diciembre de 2026 que seguían
// abiertos en b022391: almacenamiento local sin protección, miniaturas que se piden sin fin,
// el umbral de cuota que se guardaba a medio escribir y las ediciones de video sin revisión.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isLienzoRevisionConflict } from '../../apps/desktop/src/renderer/lienzo-ui-helpers.ts';
import { createPreviewAttempts } from '../../apps/desktop/src/renderer/preview-attempts.ts';
import { parseQuotaThresholdDraft } from '../../apps/desktop/src/renderer/settings/quota-threshold-draft.ts';
import { readStoredValue, writeStoredValue } from '../../apps/desktop/src/renderer/ui/safe-storage.ts';

const renderer = new URL('../../apps/desktop/src/renderer/', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, renderer), 'utf8').replace(/\r\n/g, '\n');

test('4.6(g): leer o escribir preferencias locales no lanza si el almacenamiento falla', () => {
  const denied = () => { throw new DOMException('denegado', 'SecurityError'); };
  assert.equal(readStoredValue('clave', denied), null);
  assert.equal(writeStoredValue('clave', 'valor', denied), false);

  const broken = () => ({
    getItem() { throw new Error('dañado'); },
    setItem() { throw new DOMException('lleno', 'QuotaExceededError'); },
  });
  assert.equal(readStoredValue('clave', broken), null);
  assert.equal(writeStoredValue('clave', 'valor', broken), false);

  const memory = new Map<string, string>();
  const working = () => ({ getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); } });
  assert.equal(readStoredValue('clave', working), null);
  assert.equal(writeStoredValue('clave', 'valor', working), true);
  assert.equal(readStoredValue('clave', working), 'valor');
});

test('4.6(g): la vista de Proyectos ya no toca localStorage directamente', () => {
  const workspace = source('acp-workspace.tsx');
  assert.doesNotMatch(workspace, /localStorage\./, 'un fallo del almacenamiento durante el render tumbaba toda la ventana');
  assert.match(workspace, /readStoredValue\('arconte\.projectAgent'\)/);
  assert.match(workspace, /writeStoredValue\('arconte\.projectAgent', selected\)/);
});

test('4.6(c): una miniatura que falla deja de pedirse tras un número acotado de intentos', () => {
  const attempts = createPreviewAttempts({ maxFailures: 2 });
  assert.equal(attempts.shouldRequest('a'), true);
  attempts.start('a');
  assert.equal(attempts.shouldRequest('a'), false, 'no se duplica una petición en curso');
  attempts.fail('a');
  assert.equal(attempts.shouldRequest('a'), true, 'un fallo aislado admite un reintento');
  attempts.start('a');
  attempts.fail('a');
  assert.equal(attempts.shouldRequest('a'), false, 'tras el tope no se vuelve a pedir');
  assert.equal(attempts.shouldRequest('b'), true, 'el tope es por miniatura');
});

test('4.6(c): el éxito limpia el historial y el registro de fallos tiene tope', () => {
  const attempts = createPreviewAttempts({ maxFailures: 2, maxTracked: 3 });
  attempts.start('a');
  attempts.fail('a');
  attempts.start('a');
  attempts.succeed('a');
  attempts.start('a');
  attempts.fail('a');
  assert.equal(attempts.shouldRequest('a'), true, 'tras un éxito el contador vuelve a cero');

  for (const key of ['k1', 'k2', 'k3', 'k4']) {
    attempts.start(key);
    attempts.fail(key);
    attempts.start(key);
    attempts.fail(key);
  }
  assert.equal(attempts.trackedFailures(), 3, 'el registro no crece sin límite');
  assert.equal(attempts.shouldRequest('k4'), false);
});

test('4.6(c): los dos paneles con miniaturas usan el registro de intentos y cuentan la respuesta no válida como fallo', () => {
  for (const file of ['cli-agent-project.tsx', 'codex-project.tsx']) {
    const panel = source(file);
    assert.match(panel, /createPreviewAttempts\(\)/, file);
    assert.match(panel, /previewAttempts\.shouldRequest\(/, file);
    assert.match(panel, /previewAttempts\.fail\(/, file);
    assert.match(panel, /previewAttempts\.succeed\(/, file);
    assert.doesNotMatch(panel, /new Set<string>\(\)\);\s*\n[^\n]*previewPending/, file);
    assert.doesNotMatch(panel, /previewPending(Ref)?\.current/, `${file}: el conjunto anterior no recordaba los fallos`);
  }
});

test('umbral de cuota: solo se acepta un entero completo entre 1 y 99', () => {
  assert.equal(parseQuotaThresholdDraft('50'), 50);
  assert.equal(parseQuotaThresholdDraft(' 85 '), 85);
  assert.equal(parseQuotaThresholdDraft('1'), 1);
  assert.equal(parseQuotaThresholdDraft('99'), 99);
  for (const bad of ['', ' ', '0', '100', '5.5', '5,5', '-5', '1e1', '0x10', 'abc', '５０', '050']) {
    assert.equal(parseQuotaThresholdDraft(bad), null, JSON.stringify(bad));
  }
});

test('umbral de cuota: escribir no guarda; se guarda al salir del campo o con Intro', () => {
  const settings = source('settings/SettingsWorkspace.tsx');
  const start = settings.indexOf('id="settings-quota-auto-reset-percent"');
  assert.ok(start > 0);
  const input = settings.slice(start, settings.indexOf('/>', start));
  assert.doesNotMatch(input, /savePreferences\(/, 'al escribir «50» se guardaba primero un umbral del 5 %');
  assert.match(input, /onChange=\{e => setQuotaPercentDraft\(e\.target\.value\)\}/);
  assert.match(input, /onBlur=\{commitQuotaPercentDraft\}/);
  assert.match(input, /e\.key === 'Enter'/);
  assert.match(settings, /parseQuotaThresholdDraft\(quotaPercentDraft\)/);
});

test('4.4: un conflicto de revisión de LIENZO se reconoce aunque llegue envuelto por IPC', () => {
  const service = readFileSync(new URL('../../packages/core/src/lienzo-service.ts', import.meta.url), 'utf8');
  assert.match(service, /El documento cambió \(revisión actual \$\{doc\.revision\}, esperada \$\{input\.expectedRevision\}\)\./,
    'si cambia el texto del servicio hay que actualizar isLienzoRevisionConflict');
  const raw = new Error('El documento cambió (revisión actual 8, esperada 7).');
  const wrapped = new Error("Error invoking remote method 'lienzo:apply-operations': Error: El documento cambió (revisión actual 8, esperada 7).");
  assert.equal(isLienzoRevisionConflict(raw), true);
  assert.equal(isLienzoRevisionConflict(wrapped), true);
  assert.equal(isLienzoRevisionConflict(new Error('El clip no existe.')), false);
  assert.equal(isLienzoRevisionConflict('El documento cambió (revisión actual 8, esperada 7).'), false);
  assert.equal(isLienzoRevisionConflict(null), false);
});

test('4.4: las tres ediciones de video envían la revisión esperada y recargan ante un conflicto', () => {
  const workspace = source('lienzo-workspace.tsx');
  const start = workspace.indexOf('<LienzoVideoPanel');
  const panel = workspace.slice(start, workspace.indexOf('/>', workspace.indexOf('onDeleteClip', start)));
  assert.equal((panel.match(/applyVideoOperations\(doc, /g) ?? []).length, 3, 'pista, clip y borrado pasan por la misma vía');
  assert.doesNotMatch(panel, /api\.applyOperations\(/, 'ninguna edición de video se envía sin revisión');

  const helperStart = workspace.indexOf('async function applyVideoOperations(');
  assert.ok(helperStart > 0);
  const helper = workspace.slice(helperStart, workspace.indexOf('\n  }\n', helperStart));
  assert.match(helper, /expectedRevision: current\.revision/);
  assert.match(helper, /isLienzoRevisionConflict\(cause\)/);
  assert.match(helper, /api\.getDocument\(\{ projectId: current\.projectId, documentId: current\.id \}\)/);
});

