import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { OrganizationService } from '../../packages/core/src/organization-service.ts';
import { OrganizationStore } from '../../packages/storage/src/organization-store.ts';
import { OrganizationError, type OrganizationEntity, type OrganizationSnapshot, type OrganizationSources } from '../../packages/contracts/src/organization.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';

const timestamp = '2026-11-17T20:00:00.000Z';
const empty = (): OrganizationSources => ({ tasks: [], acpProjects: [], acpTasks: [] });
function fixture(t: TestContext) {
  const base = resolve(tmpdir()); const directory = mkdtempSync(join(base, 'arconte-organization-test-'));
  const store = new OrganizationStore(directory); const service = new OrganizationService(store);
  t.after(() => { service.close(); assert.equal(dirname(resolve(directory)), base); rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { directory, store, service };
}
const digest = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
const find = (state: OrganizationSnapshot, entityName: string): OrganizationEntity => {
  const entity = state.entities.find(entity => entity.name === entityName); assert.ok(entity); return entity;
};
function expectCode(action: () => unknown, code: OrganizationError['code']): void {
  assert.throws(action, (error: unknown) => error instanceof OrganizationError && error.code === code);
}
const entity = (service: OrganizationService, identifier: string): OrganizationEntity => service.snapshot().entities.find(row => row.id === identifier)!;
function relationInput(service: OrganizationService, parent: OrganizationEntity, child: OrganizationEntity) {
  return { parentId: parent.id, childId: child.id, parentRevision: entity(service, parent.id).revision, childRevision: entity(service, child.id).revision };
}

test('organization creates separate identities, references locations without touching them, and survives reopen', t => {
  const { directory, service } = fixture(t);
  const missing = join(directory, 'must-not-be-created', 'workspace');
  service.create({ kind: 'product', name: 'Producto' });
  service.create({ kind: 'project', name: 'Duplicado' });
  service.create({ kind: 'project', name: 'Duplicado' });
  service.create({ kind: 'workspace', name: 'Carpeta', location: { kind: 'local-path', value: missing } });
  const before = service.snapshot();
  assert.equal(before.entities.length, 4);
  assert.equal(new Set(before.entities.map(row => row.id)).size, 4);
  assert.deepEqual(readdirSync(directory), ['organization.sqlite']);
  service.close();
  const reopened = new OrganizationService(new OrganizationStore(directory));
  try { assert.deepEqual(reopened.snapshot(), before); } finally { reopened.close(); }
});

test('organizations group projects independently of products and preserve membership across renames and archive', t => {
  const { service } = fixture(t);
  const team = find(service.create({ kind: 'organization', name: 'Estudio' }), 'Estudio');
  const product = find(service.create({ kind: 'product', name: 'Edición' }), 'Edición');
  const project = find(service.create({ kind: 'project', name: 'Guías' }), 'Guías');
  const teamLink = () => relationInput(service, team, project);
  expectCode(() => service.relate(relationInput(service, team, product)), 'incompatible-kinds');
  service.relate(teamLink());
  service.relate(relationInput(service, product, project));
  service.update({ id: team.id, expectedRevision: entity(service, team.id).revision, name: 'Estudio norte' });
  service.setArchived({ id: team.id, expectedRevision: entity(service, team.id).revision, archived: true });
  assert.deepEqual(service.snapshot().relations.map(row => row.parentId).sort(), [team.id, product.id].sort());
  assert.equal(entity(service, project.id).archivedAt, null);
  service.setArchived({ id: team.id, expectedRevision: entity(service, team.id).revision, archived: false });
  service.unrelate(teamLink());
  assert.deepEqual(service.snapshot().relations.map(row => row.parentId), [product.id]);
  assert.equal(entity(service, team.id).name, 'Estudio norte');
});

test('relations allow shared repositories; archive preserves links and another active project', t => {
  const { service } = fixture(t);
  const product = find(service.create({ kind: 'product', name: 'Producto' }), 'Producto');
  const p1 = find(service.create({ kind: 'project', name: 'P1' }), 'P1');
  const p2 = find(service.create({ kind: 'project', name: 'P2' }), 'P2');
  const repository = find(service.create({ kind: 'repository', name: 'Compartido' }), 'Compartido');
  service.relate(relationInput(service, product, p1));
  service.relate(relationInput(service, p1, repository));
  service.relate(relationInput(service, p2, repository));
  service.setArchived({ id: p1.id, expectedRevision: entity(service, p1.id).revision, archived: true });
  const state = service.snapshot();
  assert.equal(state.relations.length, 3);
  assert.equal(entity(service, repository.id).archivedAt, null);
  assert.equal(entity(service, p2.id).archivedAt, null);
  assert.ok(state.relations.some(row => row.parentId === p2.id && row.childId === repository.id));
  expectCode(() => service.update({ id: p1.id, expectedRevision: entity(service, p1.id).revision, name: 'No' }), 'archived');
  service.unrelate(relationInput(service, p1, repository));
  assert.equal(service.snapshot().relations.length, 2);
  service.setArchived({ id: p1.id, expectedRevision: entity(service, p1.id).revision, archived: false });
  assert.equal(entity(service, p1.id).archivedAt, null);
});

test('optimistic revisions, incompatible relationships and invalid inputs never leave partial writes', t => {
  const { service } = fixture(t);
  const p = find(service.create({ kind: 'project', name: 'Proyecto' }), 'Proyecto');
  const r = find(service.create({ kind: 'repository', name: 'Repo' }), 'Repo');
  const old = relationInput(service, p, r);
  service.update({ id: p.id, expectedRevision: p.revision, name: 'Renombrado' });
  const before = service.snapshot();
  expectCode(() => service.relate(old), 'stale-revision');
  expectCode(() => service.update({ id: p.id, expectedRevision: p.revision, name: 'Obsoleto' }), 'stale-revision');
  expectCode(() => service.relate(relationInput(service, r, p)), 'incompatible-kinds');
  for (const bad of ['', ' \t', 'a\nb', 'a'.repeat(181)]) expectCode(() => service.create({ kind: 'project', name: bad }), 'invalid-input');
  expectCode(() => service.create({ kind: 'project', name: 'Ruta', location: { kind: 'local-path', value: 'C:\\data' } }), 'invalid-input');
  expectCode(() => service.create({ kind: 'workspace', name: 'Ruta', location: { kind: 'local-path', value: 'relative/path' } }), 'invalid-input');
  expectCode(() => service.create({ kind: 'repository', name: 'Secreto', location: { kind: 'remote-url', value: 'https://user:secret@example.test/repo' } }), 'invalid-input');
  expectCode(() => service.update({ id: 'local\nlegacy', expectedRevision: 0, name: 'No' }), 'invalid-input');
  expectCode(() => service.update({ id: p.id, expectedRevision: 0.5, name: 'No' }), 'invalid-input');
  assert.deepEqual(service.snapshot(), before);
  service.relate(relationInput(service, p, r));
  const related = service.snapshot();
  expectCode(() => service.relate(relationInput(service, p, r)), 'already-related');
  assert.deepEqual(service.snapshot(), related);
});

test('foreign keys and transactional rollback enforce storage integrity even if a write fails midway', t => {
  const { service, store } = fixture(t);
  const p = find(service.create({ kind: 'project', name: 'Proyecto' }), 'Proyecto');
  const r = find(service.create({ kind: 'repository', name: 'Repo' }), 'Repo');
  const before = service.snapshot();
  assert.throws(() => store.transaction(() => store.database.prepare('INSERT INTO relations VALUES(?,?,?)').run(p.id, 'missing', timestamp)));
  assert.throws(() => store.transaction(() => store.database.prepare('INSERT INTO relations VALUES(?,?,?)').run(r.id, p.id, timestamp)));
  // Deliberate test-only database trigger forces failure after the entity update, before audit append.
  store.database.exec("CREATE TEMP TRIGGER refuse_change BEFORE INSERT ON changes BEGIN SELECT RAISE(ABORT,'injected audit failure'); END;");
  assert.throws(() => service.update({ id: p.id, expectedRevision: p.revision, name: 'Must rollback' }), /injected audit failure/);
  store.database.exec('DROP TRIGGER refuse_change');
  assert.deepEqual(service.snapshot(), before);
  service.update({ id: p.id, expectedRevision: p.revision, name: 'Works after rollback' });
  assert.equal(entity(service, p.id).name, 'Works after rollback');
});

test('repository URLs accept only descriptive credential-free HTTPS and never persist rejected input', t => {
  const { service, store } = fixture(t);
  const rejected = [
    'http://example.test/repo', 'ssh://example.test/repo', 'git@example.test:repo',
    'https://USER-SENTINEL@example.test/repo', 'https://user:PASSWORD-SENTINEL@example.test/repo',
    'https://example.test/repo?token=QUERY-SENTINEL', 'https://example.test/repo#FRAGMENT-SENTINEL',
    'https://example.test/repo?', 'https://example.test/repo#', 'https://example.test/%0Aunsafe',
    'https://example.test/repo\nunsafe', 'https://example.test\\repo',
  ];
  const before = service.snapshot();
  for (const value of rejected) expectCode(() => service.create({ kind: 'repository', name: 'Rejected', location: { kind: 'remote-url', value } }), 'invalid-input');
  expectCode(() => service.create({ kind: 'workspace', name: 'Rejected', location: { kind: 'remote-url', value: 'https://example.test/repo' } }), 'invalid-input');
  assert.deepEqual(service.snapshot(), before);
  const bytes = readFileSync(store.path);
  for (const marker of ['USER-SENTINEL', 'PASSWORD-SENTINEL', 'QUERY-SENTINEL', 'FRAGMENT-SENTINEL']) assert.equal(bytes.includes(Buffer.from(marker)), false);
  const valid = find(service.create({ kind: 'repository', name: 'Referencia', location: { kind: 'remote-url', value: 'https://example.test/repo.git' } }), 'Referencia');
  assert.deepEqual(valid.location, { kind: 'remote-url', value: 'https://example.test/repo.git' });
});

test('source bridge preserves opaque newline/tab IDs, separates source tuples and is idempotent', t => {
  const { directory, service, store } = fixture(t);
  const sources: OrganizationSources = {
    tasks: [
      { id: 'shared:id', workspaceId: 'equipo\nheredado', title: 'Local uno', createdAt: timestamp },
      { id: 'id\t2', workspaceId: 'equipo\theredado', title: 'Local dos', createdAt: timestamp },
    ],
    acpProjects: [{ id: 'shared:id', name: 'ACP', root: directory, createdAt: timestamp }],
    acpTasks: [{ id: 'shared:id', projectId: 'shared:id', title: 'Conversación', createdAt: timestamp }],
  };
  const first = service.syncSources(sources); const bytes = digest(store.path);
  assert.equal(first.taskReferences.length, 3);
  assert.equal(new Set(first.taskReferences.map(ref => ref.id)).size, 3);
  const newline = first.entities.find(row => row.source?.nativeId === 'equipo\nheredado')!;
  const tab = first.entities.find(row => row.source?.nativeId === 'equipo\theredado')!;
  assert.ok(newline); assert.ok(tab); assert.notEqual(newline.id, tab.id);
  assert.equal(first.taskReferences.find(ref => ref.source.nativeId === 'id\t2')?.contextId, tab.id);
  service.update({ id: newline.id, expectedRevision: newline.revision, name: 'Nombre corregido' });
  const corrected = service.snapshot(); const correctedBytes = digest(store.path);
  assert.deepEqual(service.syncSources(sources), corrected);
  assert.equal(digest(store.path), correctedBytes);
  assert.notEqual(bytes, correctedBytes);
  assert.equal(entity(service, newline.id).source?.nativeId, 'equipo\nheredado');
});

test('source sync preserves corrections, archived state and manually removed default associations', t => {
  const { directory, service } = fixture(t);
  const sources: OrganizationSources = { ...empty(), acpProjects: [{ id: 'p', name: 'Fuente', root: directory, createdAt: timestamp }] };
  const first = service.syncSources(sources);
  const project = first.entities.find(row => row.source?.provider === 'acp-v1' && row.kind === 'project')!;
  const workspace = first.entities.find(row => row.source?.provider === 'acp-v1' && row.kind === 'workspace')!;
  service.update({ id: workspace.id, expectedRevision: workspace.revision, name: 'Carpeta corregida', location: { kind: 'local-path', value: join(directory, 'reference-only') } });
  service.unrelate(relationInput(service, project, workspace));
  service.setArchived({ id: project.id, expectedRevision: entity(service, project.id).revision, archived: true });
  const before = service.snapshot();
  assert.deepEqual(service.syncSources(sources), before);
});

test('removing an agent project archives it with its folder, and adding it back restores both', t => {
  const { directory, service } = fixture(t);
  const project = (id: string) => ({ id, name: id, root: join(directory, id), createdAt: timestamp });
  const both: OrganizationSources = { ...empty(), acpProjects: [project('quitado'), project('otro')] };
  service.syncSources(both);
  const archived = () => service.snapshot().entities.filter(row => row.archivedAt !== null).map(row => [row.source?.nativeId, row.kind]).sort();

  service.setSourceProjectArchived('quitado', true);
  const before = service.syncSources({ ...both, acpProjects: [project('otro')] });
  assert.deepEqual(archived(), [['quitado', 'project'], ['quitado', 'workspace']]);
  service.setSourceProjectArchived('quitado', true);
  service.setSourceProjectArchived('desconocido', true);
  assert.deepEqual(service.snapshot(), before);

  service.setSourceProjectArchived('quitado', false);
  service.syncSources(both);
  assert.deepEqual(archived(), []);
});

test('invalid or incomplete source snapshots cannot clear current projections or partially import records', t => {
  const { service } = fixture(t);
  const sources: OrganizationSources = { ...empty(), tasks: [{ id: 'task', workspaceId: 'legacy', title: 'Keep me', createdAt: timestamp }] };
  const before = service.syncSources(sources);
  expectCode(() => service.syncSources({ ...sources, acpTasks: [{ id: 'orphan', projectId: 'absent', title: 'Invalid', createdAt: timestamp }] }), 'invalid-input');
  expectCode(() => service.syncSources({ ...sources, tasks: [...sources.tasks, ...sources.tasks] }), 'invalid-input');
  expectCode(() => service.syncSources({ ...sources, acpProjects: [{ id: 'new', name: 'Invalid path', root: 'relative', createdAt: timestamp }] }), 'invalid-input');
  assert.deepEqual(service.snapshot(), before);
});

test('failure midway through source synchronization rolls back the catalog and preserves its old task projection', t => {
  const { service, store } = fixture(t);
  const existing = { id: 'old-task', workspaceId: 'old', title: 'Existing', createdAt: timestamp };
  const before = service.syncSources({ ...empty(), tasks: [existing] });
  store.database.exec("CREATE TEMP TRIGGER fail_second_source BEFORE INSERT ON entities WHEN NEW.nativeId='fail-here' BEGIN SELECT RAISE(ABORT,'injected source write failure'); END;");
  assert.throws(() => service.syncSources({ ...empty(), tasks: [
    existing,
    { id: 'first-new', workspaceId: 'first-space', title: 'Not committed', createdAt: timestamp },
    { id: 'second-new', workspaceId: 'fail-here', title: 'Failed', createdAt: timestamp },
  ] }), /injected source write failure/);
  store.database.exec('DROP TRIGGER fail_second_source');
  assert.deepEqual(service.snapshot(), before);
});

test('removing only Tasks retains organization and ACP but no task titles or IDs persist in organization', t => {
  const { directory, service, store } = fixture(t);
  const taskPath = join(directory, 'arconte.sqlite');
  const taskService = new TaskService(taskPath);
  const sentinel = 'UNIQUE-PRIVATE-TASK-TEXT-417d0867-DO-NOT-PERSIST';
  const project = find(service.create({ kind: 'project', name: 'Proyecto para conservar' }), 'Proyecto para conservar');
  const request = { projectId: project.id, expectedRevision: project.revision, title: sentinel };
  const save = (input: Parameters<TaskService['createTask']>[0]) => taskService.createTask(input);
  try {
    expectCode(() => service.createProjectTask({ ...request, title: 'mal formado \ud800' }, save), 'invalid-task-title');
    assert.equal(taskService.listAllTasks().length, 0);
    const state = service.createProjectTask(request, save);
    assert.equal(state.taskReferences[0]?.contextId, project.id);
    service.setArchived({ id: project.id, expectedRevision: project.revision, archived: true });
    expectCode(() => service.createProjectTask(request, save), 'stale-revision');
    expectCode(() => service.createProjectTask({ ...request, expectedRevision: project.revision + 1 }, save), 'archived');
    assert.equal(taskService.listAllTasks().length, 1);
  } finally {
    taskService.close();
  }
  mkdirSync(join(directory, 'acp'));
  const acpPath = join(directory, 'acp', 'workspace-v1.json');
  writeFileSync(acpPath, JSON.stringify({ unrelated: 'retention sentinel' }));
  const sourceDigest = digest(taskPath); const acpDigest = digest(acpPath);
  const readonlyTasks = new TaskService(taskPath);
  let sources: OrganizationSources;
  try { sources = { ...empty(), tasks: readonlyTasks.listAllTasks() }; }
  finally { readonlyTasks.close(); }
  const task = sources.tasks[0]!;
  const populated = service.syncSources(sources);
  assert.equal(populated.taskReferences[0]?.title, sentinel);
  assert.equal(populated.taskReferences[0]?.contextId, project.id);
  assert.equal(digest(taskPath), sourceDigest); assert.equal(digest(acpPath), acpDigest);
  service.close();
  const bytes = readFileSync(store.path);
  assert.equal(bytes.includes(Buffer.from(sentinel)), false);
  assert.equal(bytes.includes(Buffer.from(task.id)), false);
  unlinkSync(taskPath); // Explicit synthetic test: the same single-file removal boundary as Tasks deletion.
  const reopened = new OrganizationService(new OrganizationStore(directory));
  try {
    assert.equal(reopened.snapshot().taskReferences.length, 0);
    const after = reopened.syncSources(empty());
    assert.deepEqual(after.entities, populated.entities);
    assert.equal(after.taskReferences.length, 0);
    assert.equal(digest(acpPath), acpDigest);
  } finally { reopened.close(); }
});

test('closed service rejects operations; returning snapshots cannot mutate stored or projected state', t => {
  const { service } = fixture(t);
  const state = service.syncSources({ ...empty(), tasks: [{ id: 'task', workspaceId: 'local', title: 'Original', createdAt: timestamp }] });
  state.entities[0]!.name = 'Injected'; state.taskReferences[0]!.title = 'Injected';
  assert.equal(service.snapshot().entities[0]?.name, 'Espacio local');
  assert.equal(service.snapshot().taskReferences[0]?.title, 'Original');
  service.close();
  expectCode(() => service.snapshot(), 'closed');
  expectCode(() => service.create({ kind: 'project', name: 'No' }), 'closed');
});

test('unpaired UTF-16 surrogates in source identifiers and paths are rejected before any mutation', t => {
  const { directory, service, store } = fixture(t);
  const original = { id: 'existing-task', workspaceId: 'existing-space', title: 'Keep this projection', createdAt: timestamp };
  const before = service.syncSources({ ...empty(), tasks: [original] }); const bytes = digest(store.path);
  for (const malformed of ['first\ud800', 'first\ud801']) {
    const variants: OrganizationSources[] = [
      { ...empty(), tasks: [original, { id: 'new-task', workspaceId: malformed, title: 'Not stored', createdAt: timestamp }] },
      { ...empty(), tasks: [{ ...original, id: malformed }] },
      { ...empty(), acpProjects: [{ id: malformed, name: 'Not stored', root: directory, createdAt: timestamp }] },
      { ...empty(), acpProjects: [{ id: 'new-project', name: 'Not stored', root: join(directory, malformed), createdAt: timestamp }] },
    ];
    for (const source of variants) {
      expectCode(() => service.syncSources(source), 'invalid-input');
      assert.deepEqual(service.snapshot(), before); assert.equal(digest(store.path), bytes);
    }
  }
});

test('legacy display text can be projected without changing its source or merging identities', t => {
  const { directory, service } = fixture(t);
  const input: OrganizationSources = {
    acpProjects: ['\ud800', '\udfff'].map((suffix, i) => ({
      id: 'project-' + i, name: 'Origen ' + suffix, root: directory, createdAt: timestamp,
    })),
    acpTasks: [{ id: 'chat', projectId: 'project-1', title: '💬\udfff', createdAt: timestamp }],
    tasks: [{ id: 'long', workspaceId: 'local', title: 'a'.repeat(4095) + '😀', createdAt: timestamp }],
  };
  const before = structuredClone(input);
  const snapshot = service.syncSources(input);
  const projects = snapshot.entities.filter(item => item.kind === 'project');
  assert.deepEqual(projects.map(p => p.name), ['Origen �', 'Origen �']);
  assert.equal(new Set(projects.map(p => p.id)).size, 2);
  const chat = snapshot.taskReferences.find(ref => ref.source.nativeId === 'chat')!;
  assert.equal(chat.title, '💬�');
  assert.equal(chat.contextId, projects.find(p => p.source?.nativeId === 'project-1')!.id);
  assert.equal(snapshot.taskReferences.find(ref => ref.source.nativeId === 'long')!.title, 'a'.repeat(4095));
  assert.deepEqual(service.syncSources(input), snapshot);
  assert.deepEqual(input, before);
});

test('well-formed native IDs preserve tabs, line breaks and NUL without colliding; display truncation keeps surrogate pairs valid', t => {
  const { service } = fixture(t);
  const identifiers = ['legacy\tspace', 'legacy\nspace', 'legacy\0A', 'legacy\0B', 'x'.repeat(179) + '😀'];
  const source: OrganizationSources = { ...empty(), tasks: identifiers.map((workspaceId, index) => ({
    id: `task\0${index}`, workspaceId, title: `Title ${index}`, createdAt: timestamp,
  })) };
  const snapshot = service.syncSources(source);
  for (const nativeId of identifiers) {
    const matches = snapshot.entities.filter(entity => entity.source?.provider === 'tasks-v1' && entity.source.nativeId === nativeId);
    assert.equal(matches.length, 1, JSON.stringify(nativeId));
    assert.equal(matches[0]!.name.isWellFormed(), true);
  }
  assert.equal(new Set(snapshot.taskReferences.map(reference => reference.contextId)).size, identifiers.length);
  assert.deepEqual(snapshot.taskReferences.map(reference => reference.source.nativeId).sort(), source.tasks.map(task => task.id).sort());
  assert.deepEqual(service.syncSources(source), snapshot);
});
