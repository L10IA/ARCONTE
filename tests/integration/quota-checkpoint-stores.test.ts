import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';
import { defaultBrand, type PrototypeContent } from '../../packages/contracts/src/lienzo-prototype.ts';

const prototypeFile = (projectId: string) =>
  'lienzo/prototypes-v1/' + createHash('sha256').update(projectId).digest('hex') + '.json';

test('El checkpoint guarda los últimos estados de chat y lienzo; restaurar un archivo anterior conserva ambos', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-cuota-almacenes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const backup = new ContinuityBackupService(root);
  const old = (await backup.createBackup({ label: 'Anterior' })).manifest;
  const paths = ['governance/side-chat-v1.json', 'lienzo/state-v1.json', 'research-experiments-v1.json',
    'qa/evaluation-v1.json', 'project-editor/history-v1.json', prototypeFile('posterior')];
  const content = JSON.stringify({ cursor: 'evento-4', pending: 'revisión' });
  for (const rel of paths) {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  const current = (await backup.createBackup({ label: 'Checkpoint de cuota' })).manifest;
  assert.equal((await backup.verifyBackup(current.backupId)).status, 'verified');
  for (const rel of paths) {
    assert.ok(current.files.some(entry => entry.relativePath === rel));
    assert.equal(readFileSync(join(backup.backupsRoot, current.backupId, 'files', rel), 'utf8'), content);
  }
  await backup.restoreBackup(old.backupId);
  for (const rel of paths) assert.equal(readFileSync(join(root, rel), 'utf8'), content);
});

test('El respaldo restaura marca, enlaces e historial de dos proyectos en un perfil nuevo', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-respaldo-prototipos-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const original = join(root, 'original');
  const restored = join(root, 'nuevo');
  mkdirSync(original);
  mkdirSync(restored);
  const source = new ContinuityBackupService(original);
  const target = new ContinuityBackupService(restored);
  const projects = ['norte', 'sur'];
  const paths = projects.map(prototypeFile);
  const studio = new LienzoService(original);
  for (const projectId of projects) {
    const login = await studio.createDocument({ projectId, name: 'Acceso' });
    const panel = await studio.createDocument({ projectId, name: 'Panel' });
    const content: PrototypeContent = { brand: { ...defaultBrand, name: projectId },
      prototypes: [{ id: 'sitio', name: 'Sitio', startId: 'acceso', screens: [
        { id: 'acceso', name: login.name, kind: 'login', sourceDocumentId: login.id,
          sourceFrameId: login.frames[0]!.id, sourceRevision: login.revision,
          elements: [{ id: 'ir', kind: 'button', text: 'Entrar', targetId: 'panel' }] },
        { id: 'panel', name: panel.name, kind: 'dashboard', sourceDocumentId: panel.id,
          sourceFrameId: panel.frames[0]!.id, sourceRevision: panel.revision,
          elements: [{ id: 'volver', kind: 'button', text: 'Salir', targetId: 'acceso' }] },
      ] }] };
    await studio.savePrototypeStudio({ projectId, expectedRevision: 0, content });
    content.brand.name += ' editada';
    await studio.savePrototypeStudio({ projectId, expectedRevision: 1, content });
    await studio.undoPrototypeStudio({ projectId, expectedRevision: 2 });
  }
  const { manifest } = await source.createBackup();
  assert.deepEqual(manifest.files.map(f => f.relativePath).filter(path => paths.includes(path)).sort(), [...paths].sort());
  const id = manifest.backupId;
  cpSync(join(source.backupsRoot, id), join(target.backupsRoot, id), { recursive: true });
  assert.equal((await target.verifyBackup(id)).status, 'verified');
  await target.restoreBackup(id);
  for (const path of paths) assert.deepEqual(readFileSync(join(restored, path)), readFileSync(join(original, path)));
  const reopened = new LienzoService(restored);
  for (const projectId of projects) {
    const state = await reopened.getPrototypeStudio(projectId);
    assert.deepEqual(state, await studio.getPrototypeStudio(projectId));
    assert.equal(state.canRedo, true);
    assert.equal(state.brand.name, projectId);
    assert.deepEqual(await reopened.listDocuments(projectId), await studio.listDocuments(projectId));
  }
  const damaged = join(target.backupsRoot, id, 'files', paths[0]!);
  writeFileSync(damaged, '{}');
  assert.notEqual((await target.verifyBackup(id)).status, 'verified');
  await assert.rejects(target.restoreBackup(id));
  for (const path of paths) assert.deepEqual(readFileSync(join(restored, path)), readFileSync(join(original, path)));
  const redone = await reopened.redoPrototypeStudio({ projectId: 'sur', expectedRevision: 3 });
  assert.equal(redone.brand.name, 'sur editada');
  assert.deepEqual(redone.prototypes[0]!.screens.map(s => s.elements[0]!.targetId), ['panel', 'acceso']);
  assert.equal((await reopened.getPrototypeStudio('norte')).brand.name, 'norte');
});
