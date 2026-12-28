import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';

function put(root: string, rel: string, content: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

test('revisión respaldo: restaurar una copia anterior no retira almacenes que esa copia nunca conoció', async t => {
  const data = mkdtempSync(join(tmpdir(), 'arconte-rev-respaldo-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  put(data, 'qa/qa-factory-v1.json', '{"antes":true}');
  const service = new ContinuityBackupService(data);
  const { manifest } = await service.createBackup({ label: 'Copia anterior' });
  assert.equal(manifest.schemaVersion, 2);

  // Datos creados después de la copia, en almacenes y árboles añadidos tras el primer formato v2.
  const newer = [
    'collaboration/collaboration-v1.json',
    'team-templates/templates-v1.json',
    'governance/power-and-alerts-v1.json',
    'forge/acquisitions/acquisitions-v1.json',
    'governance/repair-receipts/recibo-1.json',
    'imported/memoria-1.json',
    'lienzo/state-v1.json',
  ];
  for (const rel of newer) put(data, rel, '{"despues":true}');
  // Un almacén que la copia sí inventariaba y que entonces no existía: debe volver a no existir.
  put(data, 'visual-studio/visual-studio-v1.json', '{"despues":true}');
  put(data, 'qa/qa-factory-v1.json', '{"despues":true}');

  const { result } = await service.restoreBackup(manifest.backupId);
  assert.equal(readFileSync(join(data, 'qa/qa-factory-v1.json'), 'utf8'), '{"antes":true}');
  for (const rel of newer) assert.equal(readFileSync(join(data, rel), 'utf8'), '{"despues":true}', rel);
  assert.equal(existsSync(join(data, 'visual-studio/visual-studio-v1.json')), false);
  assert.ok(existsSync(join(result.reservePath, 'originals', 'visual-studio/visual-studio-v1.json')));
});

test('revisión respaldo: un almacén posterior presente en la copia sí se restaura', async t => {
  const data = mkdtempSync(join(tmpdir(), 'arconte-rev-respaldo-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  put(data, 'collaboration/collaboration-v1.json', '{"antes":true}');
  put(data, 'imported/memoria-1.json', '{"antes":true}');
  const service = new ContinuityBackupService(data);
  const { manifest } = await service.createBackup();
  put(data, 'collaboration/collaboration-v1.json', '{"despues":true}');
  put(data, 'imported/memoria-2.json', '{"despues":true}');
  const { result } = await service.restoreBackup(manifest.backupId);
  assert.equal(readFileSync(join(data, 'collaboration/collaboration-v1.json'), 'utf8'), '{"antes":true}');
  assert.equal(readFileSync(join(data, 'imported/memoria-1.json'), 'utf8'), '{"antes":true}');
  // El árbol venía en la copia: se sustituye entero y lo sobrante queda en la reserva.
  assert.equal(existsSync(join(data, 'imported/memoria-2.json')), false);
  assert.ok(existsSync(join(result.reservePath, 'originals', 'imported', 'memoria-2.json')));
});
