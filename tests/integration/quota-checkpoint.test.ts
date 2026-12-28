import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import { QuotaCheckpointCoordinator } from '../../packages/core/src/quota-checkpoint.ts';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';

type Options = ConstructorParameters<typeof QuotaCheckpointCoordinator>[1];
const reading = (remainingPercent: number) => ({ cycleId: 'semana-1', remainingPercent });
function setup(t: TestContext, overrides: Partial<Options> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-cuota-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const backups = new ContinuityBackupService(root);
  const opts: Options = { canOffer: () => true, readEvidence: async () => reading(2),
    ask: async () => 'accept', work: { collect: async () => [], stop: async () => [] },
    waitForIdle: async () => {}, backups, ...overrides };
  return { root, opts, backups, open: () => new QuotaCheckpointCoordinator(root, opts) };
}

for (const amount of [0, 2, 2.01, null]) {
  test('Umbral global sin redondear, saldo ' + String(amount), async t => {
    let offers = 0;
    const f = setup(t, { readEvidence: async () => amount === null ? null : reading(amount),
      ask: async () => { offers++; return 'accept'; } });
    const c = f.open();
    await c.poll();
    const low = amount !== null && amount <= 2;
    assert.equal(offers, low ? 1 : 0);
    assert.equal(c.snapshot.phase, low ? 'paused' : 'idle');
    assert.equal((await f.backups.getSnapshot()).backups.length, low ? 1 : 0);
  });
}

test('Cancelar sobrevive al reinicio y no envía una orden de parada; un saldo recuperado rearma la alerta', async t => {
  let offers = 0, balance = 2;
  const f = setup(t, { readEvidence: async () => reading(balance), ask: async () => { offers++; return 'cancel'; },
    work: { collect: async () => assert.fail(), stop: async () => assert.fail() } });
  await f.open().poll();
  const reopened = f.open();
  await reopened.poll();
  assert.equal(offers, 1);
  assert.doesNotThrow(reopened.admission());
  balance = 20; await reopened.poll();
  balance = 1; await reopened.poll();
  assert.equal(offers, 2);
  assert.equal((await f.backups.getSnapshot()).backups.length, 0);
});

test('Una oferta en pantalla es única y al aceptar se revalida la cuota y el ciclo', async t => {
  const entered = Promise.withResolvers<void>(), dialog = Promise.withResolvers<'accept'>();
  let value = reading(2), offers = 0;
  const f = setup(t, { readEvidence: async () => value, ask: async () => { offers++; entered.resolve(); return dialog.promise; } });
  const c = f.open(), first = c.poll();
  await entered.promise;
  await Promise.all([c.poll(), c.poll()]);
  value = { ...reading(1), cycleId: 'otra-cuenta' };
  dialog.resolve('accept');
  await first;
  assert.equal(offers, 1);
  assert.equal(c.snapshot.phase, 'idle');
});

test('La pausa invalida una autorización anterior, también tras volver a habilitar el trabajo', async t => {
  const f = setup(t);
  const c = f.open(), oldPermit = c.admission();
  await c.poll();
  assert.throws(oldPermit, /pausa/);
  assert.equal(f.open().snapshot.phase, 'paused');
  c.resume();
  assert.throws(oldPermit, /pausa/);
  assert.doesNotThrow(c.admission());
  assert.equal(f.open().snapshot.phase, 'idle');
});

test('Un respaldo con omisiones conserva el identificador y queda parcial', async t => {
  const f = setup(t);
  f.opts.backups = { createBackup: input => f.backups.createBackup(input), verifyBackup: async id => ({
    ...(await f.backups.verifyBackup(id)), status: 'verified-with-omissions', detail: 'Falta la evidencia del flujo.',
  }) };
  const c = f.open();
  await c.poll();
  assert.equal(c.snapshot.phase, 'partial');
  assert.ok(c.snapshot.backupId);
  assert.match(c.snapshot.detail, /Falta la evidencia/);
});

test('Una tarea original sin acuse después de reiniciar conserva su identidad y el checkpoint parcial', async t => {
  const f = setup(t);
  const c = f.open();
  await c.poll();
  const path = join(f.root, 'quota-checkpoints', 'current-v1.json');
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  saved.checkpoint.phase = 'saving';
  saved.checkpoint.before = [{ source: 'acp', id: 'turno-7', state: 'running', outcome: 'pending' }];
  saved.checkpoint.receipts = [];
  writeFileSync(path, JSON.stringify(saved));
  const reopened = f.open();
  assert.equal(reopened.snapshot.phase, 'partial');
  await reopened.retry();
  assert.equal(reopened.snapshot.phase, 'partial');
  assert.match(reopened.snapshot.detail, /acp\/turno-7/);
});

test('La recuperación de un inventario transitorio permite completar el siguiente intento', async t => {
  let fails = true;
  const f = setup(t, { work: { collect: async () => [], stop: async () => fails ?
    [{ source: 'team', id: 'inventory', state: 'unavailable', outcome: 'unconfirmed' }] : [] } });
  const c = f.open(); await c.poll();
  assert.equal(c.snapshot.phase, 'partial');
  fails = false;
  await c.retry();
  assert.equal(c.snapshot.phase, 'paused');
});

test('Si la primera escritura falla, se ordena la parada y el proceso conserva el bloqueo hasta poder guardar', async t => {
  let stops = 0;
  const f = setup(t, { work: { collect: async () => [], stop: async () => { stops++; return []; } } });
  const c = f.open(), oldPermit = c.admission();
  const directory = join(f.root, 'quota-checkpoints');
  writeFileSync(directory, 'ruta no disponible');
  await c.poll();
  assert.equal(stops, 1);
  assert.equal(c.snapshot.phase, 'partial');
  assert.throws(oldPermit, /pausa/);
  assert.throws(() => c.admission(), /pausa/);
  rmSync(directory);
  await c.retry();
  assert.equal(c.snapshot.phase, 'paused');
  assert.equal(f.open().snapshot.phase, 'paused');
});

test('Un acuse posterior al timeout se conserva en los dos registros durante el cierre y permite recuperar tras reabrir', async t => {
  const receipt = { source: 'team', id: 'prueba', state: 'stopped', outcome: 'saved' as const };
  const stop = Promise.withResolvers<typeof receipt[]>(), entered = Promise.withResolvers<void>(), drained = Promise.withResolvers<void>();
  let first = true;
  const f = setup(t, { stopTimeoutMs: 5, work: {
    collect: async () => {
      if (!first) return [];
      first = false;
      return [{ ...receipt, state: 'running', outcome: 'pending' }];
    },
    stop: () => stop.promise,
  }, waitForIdle: () => { entered.resolve(); return drained.promise; } });
  const c = f.open(), save = c.poll();
  await entered.promise;
  stop.resolve([receipt]);
  await stop.promise;
  drained.resolve();
  await save;
  assert.equal(c.snapshot.phase, 'partial');
  const directory = join(f.root, 'quota-checkpoints');
  const cut = JSON.parse(readFileSync(join(directory, 'current-v1.json'), 'utf8')).checkpoint;
  assert.deepEqual(cut.receipts, [receipt]);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, cut.id + '.json'), 'utf8')).receipts, [receipt]);
  f.opts.work = { collect: async () => [], stop: async () => [] };
  const reopened = f.open();
  await reopened.retry();
  assert.equal(reopened.snapshot.phase, 'paused');
});

test('Si se arma un apagado mientras se muestra el aviso, aceptar no detiene tareas', async t => {
  let available = true;
  const f = setup(t, { canOffer: () => available, ask: async () => { available = false; return 'accept'; },
    work: { collect: async () => assert.fail(), stop: async () => assert.fail() } });
  const c = f.open();
  await c.poll();
  assert.equal(c.snapshot.phase, 'idle');
});
