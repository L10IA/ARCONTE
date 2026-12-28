import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  activeWorkNames,
  closeWithDeadline,
  describeShutdownProblems,
} from '../../apps/desktop/src/main/app-shutdown.ts';

const main = new URL('../../apps/desktop/src/main/', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, main), 'utf8');

test('M4: un servicio que no termina no deja colgada la salida', async () => {
  let fire: (() => void) | undefined;
  const pending = closeWithDeadline([
    { name: 'FORJA', close: () => new Promise(() => {}) },
    { name: 'Codex', close: async () => {} },
    { name: 'ACP', close: async () => { throw new Error('fallo'); } },
  ], 30_000, done => { fire = done; return { cancel() {} }; });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(fire, 'se programó el plazo');
  fire!();
  const outcomes = await pending;
  assert.deepEqual(outcomes.map(o => [o.name, o.status]), [['FORJA', 'timed-out'], ['Codex', 'closed'], ['ACP', 'failed']]);
  assert.equal(describeShutdownProblems(outcomes), 'Algunos servicios no terminaron a tiempo: FORJA; fallaron al cerrar: ACP.');
});

test('M4: sin problemas el plazo se cancela y no hay aviso', async () => {
  let cancelled = false;
  const outcomes = await closeWithDeadline([{ name: 'A', close: () => undefined }, { name: 'B', close: async () => 1 }], 10,
    () => ({ cancel() { cancelled = true; } }));
  assert.ok(cancelled);
  assert.ok(outcomes.every(o => o.status === 'closed'));
  assert.equal(describeShutdownProblems(outcomes), null);
});

test('M4: un close que lanza de forma síncrona cuenta como fallo, no rompe el cierre', async () => {
  const outcomes = await closeWithDeadline([{ name: 'X', close: () => { throw new Error('síncrono'); } }], 1_000);
  assert.equal(outcomes[0]!.status, 'failed');
});

test('M6: los nombres de trabajo activo salen en el orden dado', () => {
  assert.deepEqual(activeWorkNames([{ name: 'Codex', active: true }, { name: 'FORJA', active: false }, { name: 'Equipo', active: true }]), ['Codex', 'Equipo']);
});

test('M4/M5/M6/B12: index.ts cierra con plazo, incluye gobernanza, confirma la salida y no lanza en will-quit', () => {
  const index = source('index.ts');
  assert.match(index, /closeWithDeadline\(/, 'el cierre usa el plazo común');
  assert.match(index, /teamExecution/, 'la ejecución en equipo entra en el cierre');
  assert.match(index, /workflowStudio/, 'el Estudio de flujos entra en el cierre');
  assert.match(index, /durable/, 'el despacho durable entra en el cierre');
  assert.match(index, /confirmQuitWithActiveWork/, 'salir con tareas activas pide confirmación también desde la bandeja');
  const willQuit = /app\.on\('will-quit'[\s\S]*?\n\}\);/.exec(index)?.[0] ?? '';
  assert.ok(willQuit, 'existe el manejador will-quit');
  assert.doesNotMatch(willQuit, /throw /, 'will-quit no relanza errores');
  assert.match(index, /if \(!app\.requestSingleInstanceLock\(\)\) \{\s*app\.exit\(0\);\s*process\.exit\(0\);/, 'una segunda instancia no sigue arrancando');
});

test('M5: governance.close espera el cierre de las sesiones MCP en vivo y de OAuth', () => {
  const governance = source('governance.ts');
  assert.doesNotMatch(governance, /void lienzoLiveMcp\.closeAll\(\)/);
  assert.doesNotMatch(governance, /void lienzoOAuth\.cancelActive\(\)/);
  assert.match(governance, /async close\(\)/);
});

test('M4: los diálogos de aprobación de forge-isolation se cierran al abortar', () => {
  const isolation = source('forge-isolation.ts');
  assert.match(isolation, /showMessageBox\(owner, \{[\s\S]*?signal: controller\.signal/);
});
