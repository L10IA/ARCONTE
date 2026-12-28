import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MockShutdownAdapter } from '../../packages/core/src/power-adapters.ts';
import {
  CompositeWorkInventory,
  createWorkInventoryCollector,
  ShutdownCoordinator,
  type ShutdownScheduler,
} from '../../packages/core/src/shutdown-coordinator.ts';

function manualScheduler(): ShutdownScheduler & { pendingCount(): number; flushNext(): void } {
  let seq = 1;
  const tasks = new Map<number, () => void>();
  return {
    setTimeout(cb) { const id = seq++; tasks.set(id, cb); return id; },
    clearTimeout(handle) { tasks.delete(handle as number); },
    pendingCount() { return tasks.size; },
    flushNext() {
      const next = tasks.entries().next();
      if (next.done) return;
      tasks.delete(next.value[0]);
      next.value[1]();
    },
  };
}

// Solo se usa el adaptador simulado: esta prueba nunca pide un apagado real.
test('revisión 2026-12-08 · un armado que no se puede persistir no queda armado en memoria', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-shutdown-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataRoot = join(base, 'data');
  mkdirSync(dataRoot);
  const adapter = new MockShutdownAdapter();
  const scheduler = manualScheduler();
  const coordinator = new ShutdownCoordinator(dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]),
    policy: 'standard',
    scheduler,
    defaultCountdownSeconds: 0, allowShortCountdownForTests: true,
  });
  t.after(() => coordinator.dispose());
  const before = coordinator.getSnapshot();
  const notified: string[] = [];
  coordinator.subscribe(snapshot => { notified.push(snapshot.state); });

  // La carpeta de estado no se puede crear: guardar el armado falla.
  const governance = join(dataRoot, 'governance');
  rmSync(governance, { recursive: true, force: true });
  writeFileSync(governance, 'no es una carpeta', 'utf8');

  await assert.rejects(coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Prueba de armado sin disco' }));
  const after = coordinator.getSnapshot();
  assert.equal(after.state, before.state, 'el estado en memoria vuelve al anterior');
  assert.equal(after.admission, before.admission, 'la admisión no queda en drenaje');
  assert.equal(after.intent, null, 'no queda intención de apagado');
  assert.deepEqual(notified, [], 'no se anunció un armado que no existe');

  // Nada avanza después: ni al refrescar ni al vencer temporizadores.
  await coordinator.refresh();
  while (scheduler.pendingCount() > 0) scheduler.flushNext();
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, before.state);
  assert.equal(adapter.calls, 0, 'no se pidió ningún apagado');
  assert.equal(existsSync(coordinator.statePath), false);

  // Reparada la carpeta, el armado vuelve a funcionar con normalidad.
  rmSync(governance, { force: true });
  const armed = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Prueba de armado con disco' });
  assert.notEqual(armed.intent, null);
  assert.equal(existsSync(coordinator.statePath), true);
  await coordinator.cancel('Fin de la prueba');
  assert.equal(adapter.calls, 0);
});
