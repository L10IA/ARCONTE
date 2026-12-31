import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { projectSections } from '../../apps/desktop/src/renderer/project-choices.ts';
import { suggestFolders } from '../../apps/desktop/src/renderer/ui/project-origins.ts';
import { AcpWorkspaceService } from '../../packages/core/src/acp-workspace-service.ts';
import { isPersonalFolder, projectFolderOf } from '../../packages/core/src/automatic-project-folders.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';

function place(t: test.TestContext) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'arconte-orden-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const folder = (...names: string[]) => { const path = join(base, ...names); mkdirSync(path, { recursive: true }); return path; };
  return { base, folder };
}

test('se ocultan, se recuperan y se renombran sin tocar su carpeta', async t => {
  const { base, folder } = place(t), data = folder('datos'), one = folder('uno'), two = folder('dos');
  const open = () => new AcpWorkspaceService(new AcpWorkspaceStore(data), () => { throw new Error('sin uso'); }, () => { throw new Error('sin uso'); }, async () => null);
  const service = open(), first = service.createProject('Uno', one), second = service.createProject('Dos', two);
  service.renameProject(first.id, '  Primero ');
  assert.throws(() => service.renameProject(first.id, ' '), /nombre/);
  await service.removeProject(first.id);
  assert.throws(() => service.renameProject(first.id, 'Otro'), /desconocido/);
  rmSync(two, { recursive: true });
  const again = open();
  assert.deepEqual(again.records().map(({ id, name, hidden, missing }) => ({ id, name, hidden, missing })), [
    { id: first.id, name: 'Primero', hidden: true, missing: false }, { id: second.id, name: 'Dos', hidden: false, missing: true }]);
  assert.equal(again.restoreProject(first.id).name, 'Primero');
  assert.throws(() => again.restoreProject(first.id), /desconocido/);
  await again.removeProject(second.id);
  assert.throws(() => again.restoreProject(second.id), /ya no está/);
  assert.ok(base);
});

test('una subcarpeta propone su repositorio y nunca la carpeta personal', t => {
  const { folder } = place(t), repo = folder('app'), deep = folder('app', 'src', 'vista'), alone = folder('suelta', 'dentro');
  mkdirSync(join(repo, '.git'));
  assert.equal(projectFolderOf(deep), repo);
  assert.equal(projectFolderOf(alone), alone);
  const home = folder('casa');
  for (const path of [home, join(home, '..'), folder('casa', 'Documents'), folder('casa', 'OneDrive - Empresa', 'Documentos')]) assert.equal(isPersonalFolder(path, home), true, path);
  assert.equal(isPersonalFolder(folder('casa', 'Documents', 'app'), home), false);
  assert.equal(isPersonalFolder(homedir()), true);
  writeFileSync(join(alone, '.git'), 'gitdir: otro\n');
  assert.equal(projectFolderOf(alone), alone);
});

test('las conversaciones de una subcarpeta cuentan para la carpeta propuesta', () => {
  const conversation = (cwd: string) => ({ provider: 'codex', cwds: [cwd], classification: { projectId: null } });
  const history = { discoveredProjectRoots: ['C:\\trabajo\\app'], snapshot: { projects: [], conversations: ['C:\\trabajo\\app', 'C:\\trabajo\\app\\src', 'C:\\trabajo\\aparte'].map(conversation) } };
  assert.deepEqual(suggestFolders(history as never, []).map(({ root, count }) => [root, count]), [['C:\\trabajo\\app', 2]]);
});

test('el selector enseña fijados, recientes y el resto, cada uno una vez', () => {
  const projects = ['c', 'a', 'b', 'd'].map(id => ({ id, name: 'Proyecto ' + id, root: 'C:\\' + id }));
  const shape = (sections: ReturnType<typeof projectSections>) => sections.map(({ title, list }) => [title, list.map(({ id }) => id).join('')]);
  assert.deepEqual(shape(projectSections(projects, '', ['b', 'borrado'], ['b', 'd'])), [['Fijados', 'b'], ['Recientes', 'd'], ['Todos los demás', 'ac']]);
  assert.deepEqual(shape(projectSections(projects, '', [], [])), [['Proyectos', 'abcd']]);
  assert.deepEqual(shape(projectSections(projects, ' PROYECTO Á', ['b'], [])), [['Resultados', 'a']]);
});
