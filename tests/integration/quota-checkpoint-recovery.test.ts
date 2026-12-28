import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { QuotaCheckpointCoordinator } from '../../packages/core/src/quota-checkpoint.ts';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';

test('Un registro de cuota ilegible deja abrir Desktop en pausa y una recuperación conserva los bytes originales', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-quota-damaged-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'quota-checkpoints');
  mkdirSync(directory);
  const original = Buffer.from('registro incompleto');
  writeFileSync(join(directory, 'current-v1.json'), original);
  const c = new QuotaCheckpointCoordinator(root, {
    canOffer: () => true, readEvidence: async () => null, ask: async () => assert.fail(),
    work: { collect: async () => [], stop: async () => [] }, waitForIdle: async () => {},
    backups: new ContinuityBackupService(root),
  });
  assert.equal(c.snapshot.phase, 'partial');
  assert.throws(() => c.admission(), /pausa/);
  assert.deepEqual(readFileSync(join(directory, 'current-v1.json')), original);
  await c.retry();
  assert.equal(c.snapshot.phase, 'paused');
  const archive = readdirSync(directory).find(file => file.endsWith('.original'));
  assert.ok(archive);
  assert.deepEqual(readFileSync(join(directory, archive)), original);
});

test('Mientras un ejecutor sigue cerrando, un timeout deja el checkpoint parcial y conserva la barrera', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-quota-stop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stopping = Promise.withResolvers<[]>();
  const c = new QuotaCheckpointCoordinator(root, {
    canOffer: () => true, readEvidence: async () => ({ cycleId: 'semana', remainingPercent: 1 }),
    ask: async () => 'accept', stopTimeoutMs: 5,
    work: { collect: async () => [], stop: () => stopping.promise }, waitForIdle: async () => {},
    backups: new ContinuityBackupService(root),
  });
  await c.poll();
  assert.equal(c.snapshot.phase, 'partial');
  assert.equal(c.snapshot.backupId, null);
  assert.throws(() => c.resume(), /no han terminado/);
  await assert.rejects(c.retry());
  stopping.resolve([]);
  await stopping.promise;
  await c.retry();
  assert.equal(c.snapshot.phase, 'paused');
  c.resume();
  assert.equal(c.snapshot.phase, 'idle');
});
