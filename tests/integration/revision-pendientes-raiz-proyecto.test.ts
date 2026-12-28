import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { AcpWorkspaceService } from '../../packages/core/src/acp-workspace-service.ts';

function service(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-pend-raiz-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new AcpWorkspaceStore(root);
  const created = new AcpWorkspaceService(store, () => 'fixture.exe', () => { throw new Error('sin agente'); }, async () => () => {});
  return { root, service: created };
}

test('M2: no se registra como proyecto la carpeta personal ni una carpeta que la contenga', t => {
  const { service: s } = service(t);
  const home = homedir();
  assert.throws(() => s.createProject('Perfil', home), /carpeta personal|protegid/i);
  const parent = dirname(home);
  if (parent !== home && dirname(parent) !== parent) {
    assert.throws(() => s.createProject('Usuarios', parent), /carpeta personal|protegid/i);
  }
});

test('M2: no se registran carpetas de credenciales ni los datos de ARCONTE', t => {
  const { root, service: s } = service(t);
  for (const name of ['.ssh', '.aws', '.codex', '.claude', '.gnupg']) {
    const folder = join(root, 'perfil', name);
    mkdirSync(folder, { recursive: true });
    assert.throws(() => s.createProject(name, folder), /protegid/i, name);
  }
  const arconte = join(root, 'AppData', 'Local', 'ARCONTE', 'state');
  mkdirSync(arconte, { recursive: true });
  assert.throws(() => s.createProject('Datos', arconte), /protegid/i);
  assert.throws(() => s.createProject('Estado', root), /datos de ARCONTE|protegid/i);
  assert.throws(() => s.createProject('Padre', dirname(root)), /datos de ARCONTE|carpeta personal|protegid/i);
});

test('M2: una carpeta de proyecto normal se sigue aceptando, también escrita a mano', t => {
  const { root, service: s } = service(t);
  const folder = join(root, 'proyectos', 'mi-proyecto');
  mkdirSync(folder, { recursive: true });
  // Una subcarpeta de la carpeta de datos se acepta: el acceso queda acotado a ella.
  const project = s.createProject('Mi proyecto', folder);
  assert.equal(project.root, folder);
});

test('P1-6: admite checkouts de Claude y Codex sin abrir sus directorios de metadatos', t => {
  const { root, service: s } = service(t);
  for (const [agent, parts] of [['.claude', ['tema']], ['.codex', ['identificador', 'repositorio']]] as const) {
    const metadata = join(root, 'perfil', agent);
    const folder = join(metadata, 'worktrees', ...parts);
    mkdirSync(folder, { recursive: true });
    assert.throws(() => s.createProject(agent, folder), /protegid/i);
    writeFileSync(join(folder, '.git'), 'no es un marcador de worktree\n');
    assert.throws(() => s.createProject(agent, folder), /protegid/i);
    writeFileSync(join(folder, '.git'), 'gitdir: ../git-de-prueba\n');
    assert.equal(s.createProject(agent, folder).root, folder);
    assert.throws(() => s.createProject(agent, join(metadata, 'worktrees')), /protegid/i);
    const protectedFolder = join(folder, '.ssh');
    mkdirSync(protectedFolder);
    assert.throws(() => s.createProject(agent, protectedFolder), /protegid/i);
  }
  for (const component of ['.config', '.docker']) {
    const folder = join(root, 'proyectos', component, 'repo');
    mkdirSync(folder, { recursive: true });
    assert.equal(s.createProject(component, folder).root, folder);
  }
});
