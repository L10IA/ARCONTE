import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { AcpProject, AcpTask } from '../../packages/contracts/src/acp-workspace.ts';
import type { AgentEvent } from '../../packages/contracts/src/event.ts';
import { AcpWorkspaceService } from '../../packages/core/src/acp-workspace-service.ts';
import { OrganizationService } from '../../packages/core/src/organization-service.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { OrganizationStore } from '../../packages/storage/src/organization-store.ts';
import { openTaskDatabase } from '../../packages/storage/src/open-database.ts';

// dcf1f7e:packages/storage/src/migrations/index.ts (0.1.13).
// Keep the historical DDL independent of the current initialSchema.
const schema0113 = `
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    workspaceId TEXT NOT NULL,
    createdAt TEXT NOT NULL
  ) STRICT;
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    taskId TEXT NOT NULL REFERENCES tasks(id),
    profileId TEXT NOT NULL,
    nativeSessionId TEXT,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX runs_by_task ON runs(taskId);
  CREATE TABLE events (
    eventId TEXT PRIMARY KEY,
    runId TEXT NOT NULL REFERENCES runs(id),
    eventJson TEXT NOT NULL
  ) STRICT;
  PRAGMA user_version = 1;
`;

// C8 storage regression. Installed upgrade evidence is tracked under X-9 in requirements-traceability.md.
for (const applicationId of [0, 0x4152434f]) {
  test(`C8: preserves 0.1.13 tasks, runs and events across writes (application_id=0x${applicationId.toString(16)})`, (t) => {
    verifyTaskCompatibility(t, applicationId);
  });
}

function verifyTaskCompatibility(t: TestContext, applicationId: number): void {
  const root = mkdtempSync(join(realpathSync('.'), '.arconte-c8-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  const path = join(dataRoot, 'arconte.sqlite');
  const createdAt = '2026-11-17T12:00:00.000Z';
  const projectRoots = ['project-alpha', 'project-beta'].map((name) => join(root, name));
  for (const directory of [join(dataRoot, 'acp'), ...projectRoots]) mkdirSync(directory, { recursive: true });

  // 0.1.13 stored ACP projects, session IDs and transcripts in workspace-v1.json.
  const projects: AcpProject[] = projectRoots.map((projectRoot, index) => ({
    id: `project-${index + 1}`, name: `Proyecto sintético ${index + 1}`, root: projectRoot,
    createdAt, requestedModel: 'argon', confirmedModel: 'argon', agentVersion: 'fixture-1',
    executablePath: join(root, 'fixture-agent.exe'), preferences: { mode: 'default' },
  }));
  const conversations: AcpTask[] = projects.map((project, index) => ({
    id: `conversation-${index + 1}`, projectId: project.id, title: `Conversación ${index + 1}`,
    createdAt, sessionId: `acp-session-${index + 1}`, state: 'completed', stopReason: 'end_turn',
    requestedModel: 'argon', confirmedModel: 'argon',
    history: [
      { id: `message-${index + 1}-user`, at: createdAt, turnId: 'fixture-turn', kind: 'user', text: '¿Qué cambió?' },
      { id: `message-${index + 1}-reply`, at: createdAt, turnId: 'fixture-turn', kind: 'assistant', text: 'Se conservó el historial.' },
    ],
  }));
  writeFileSync(join(dataRoot, 'acp', 'workspace-v1.json'), JSON.stringify({
    format: 'arconte-acp-workspace', version: 1, projects, tasks: conversations,
  }) + '\n');

  const legacyTasks = [
    { schemaVersion: 1, id: 'task-1', title: 'Revisión sintética', workspaceId: 'workspace-a', createdAt },
    { schemaVersion: 1, id: 'task-2', title: 'Tarea en espera', workspaceId: 'workspace-b', createdAt },
  ];
  const legacyRuns = [
    { schemaVersion: 1, id: 'run-1', taskId: 'task-1', profileId: 'fixture-provider', nativeSessionId: 'native-session-1', status: 'succeeded', revision: 2 },
    { schemaVersion: 1, id: 'run-2', taskId: 'task-2', profileId: 'fixture-provider', nativeSessionId: null, status: 'queued', revision: 0 },
  ];
  const running: AgentEvent = {
    schemaVersion: 1, payloadVersion: 1, type: 'run.status', eventId: 'event-1',
    correlationId: 'run-1', taskId: 'task-1', runId: 'run-1', expectedRevision: 0,
    actor: 'fixture', timestamp: createdAt, status: 'running',
  };
  const succeeded: AgentEvent = {
    ...running, eventId: 'event-2', expectedRevision: 1, timestamp: '2026-11-17T12:01:00.000Z', status: 'succeeded',
  };

  {
    using database = new DatabaseSync(path);
    database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    database.exec(`BEGIN IMMEDIATE; ${schema0113} PRAGMA application_id = ${applicationId}; COMMIT;`);
    assert.equal(database.prepare('PRAGMA application_id').get()?.application_id, applicationId);
    const insertTask = database.prepare('INSERT INTO tasks (id, title, workspaceId, createdAt) VALUES (?, ?, ?, ?)');
    for (const task of legacyTasks) insertTask.run(task.id, task.title, task.workspaceId, task.createdAt);
    const insertRun = database.prepare('INSERT INTO runs (id, taskId, profileId, nativeSessionId, status, revision) VALUES (?, ?, ?, ?, ?, ?)');
    for (const run of legacyRuns) insertRun.run(run.id, run.taskId, run.profileId, run.nativeSessionId, run.status, run.revision);
    const insertEvent = database.prepare('INSERT INTO events (eventId, runId, eventJson) VALUES (?, ?, ?)');
    for (const event of [running, succeeded]) insertEvent.run(event.eventId, event.runId, JSON.stringify(event));
  }

  const openWorkspace = () => {
    const unexpectedAgent = (): never => assert.fail('C8 only exercises persisted state');
    return new AcpWorkspaceService(new AcpWorkspaceStore(dataRoot), unexpectedAgent, unexpectedAgent, unexpectedAgent);
  };
  const workspace = openWorkspace();
  const tasks = new TaskService(path);
  const goldenWorkspace = { projects, tasks: conversations, connections: [], approvals: [] };
  const written = (() => {
    try {
      {
        using opened = openTaskDatabase(path);
        assert.equal(opened.prepare('PRAGMA application_id').get()?.application_id, 0x4152434f);
        assert.equal(opened.prepare('PRAGMA trusted_schema').get()?.trusted_schema, 0);
      }
      assert.deepEqual(workspace.snapshot(), goldenWorkspace);
      assert.deepEqual(tasks.listAllTasks().map((task) => ({ ...task })), legacyTasks);
      for (const run of legacyRuns) assert.deepEqual({ ...tasks.getRun(run.id) }, run);
      for (const event of [running, succeeded]) {
        assert.deepEqual(tasks.appendEvent(event), { inserted: false, event });
      }

      const task = tasks.createTask({ title: 'Tarea posterior', workspaceId: 'workspace-a' });
      const run = tasks.createRun(task.id, 'fixture-provider', 'native-session-new');
      const event: AgentEvent = {
        ...running, eventId: 'event-new', correlationId: run.id, taskId: task.id, runId: run.id,
      };
      assert.deepEqual(tasks.appendEvent(event), { inserted: true, event });
      return { task, run: { ...run, status: 'running', revision: 1 }, event };
    } finally {
      tasks.close();
    }
  })();

  const reopened = new TaskService(path);
  try {
    assert.deepEqual(openWorkspace().snapshot(), goldenWorkspace);
    assert.deepEqual(reopened.listAllTasks().map((task) => ({ ...task })), [written.task, ...legacyTasks]);
    for (const run of [...legacyRuns, written.run]) assert.deepEqual({ ...reopened.getRun(run.id) }, run);
  } finally {
    reopened.close();
  }

  using database = new DatabaseSync(path, { readOnly: true });
  assert.equal(database.prepare('PRAGMA user_version').get()?.user_version, 1);
  assert.equal(database.prepare('PRAGMA application_id').get()?.application_id, 0x4152434f);
  assert.equal(database.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
  assert.deepEqual(database.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check), ['ok']);
  assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(database.prepare('SELECT eventId, runId, eventJson FROM events ORDER BY eventId').all().map((row) => ({ ...row })),
    [running, succeeded, written.event].map((event) => ({ eventId: event.eventId, runId: event.runId, eventJson: JSON.stringify(event) })));
}

// dcf1f7e:packages/storage/src/organization-store.ts (0.1.13).
const organizationSchema0113 = `
CREATE TABLE entities (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('product','project','repository','workspace')),
  name TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 0),
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, archivedAt TEXT,
  locationKind TEXT CHECK(locationKind IN ('local-path','remote-url')), locationValue TEXT,
  sourceProvider TEXT CHECK(sourceProvider IN ('tasks-v1','acp-v1')),
  sourceKind TEXT CHECK(sourceKind IN ('workspace','project')), nativeId TEXT,
  CHECK((locationKind IS NULL AND locationValue IS NULL) OR
    (locationKind IS NOT NULL AND locationValue IS NOT NULL AND kind IN ('repository','workspace'))),
  CHECK((sourceProvider IS NULL AND sourceKind IS NULL AND nativeId IS NULL) OR
    (sourceProvider IS NOT NULL AND sourceKind IS NOT NULL AND nativeId IS NOT NULL AND sourceKind=kind)),
  UNIQUE(sourceProvider,sourceKind,nativeId)
) STRICT;
CREATE TABLE relations (
  parentId TEXT NOT NULL REFERENCES entities(id), childId TEXT NOT NULL REFERENCES entities(id),
  createdAt TEXT NOT NULL, PRIMARY KEY(parentId,childId), CHECK(parentId != childId)
) STRICT;
CREATE TRIGGER relation_kinds BEFORE INSERT ON relations BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM entities p, entities c WHERE p.id=NEW.parentId AND c.id=NEW.childId AND
      ((p.kind='product' AND c.kind='project') OR
       (p.kind='project' AND c.kind IN ('repository','workspace')) OR
       (p.kind='repository' AND c.kind='workspace'))
  ) THEN RAISE(ABORT,'incompatible organization relation') END;
END;
CREATE TABLE changes (
  entityId TEXT NOT NULL REFERENCES entities(id), revision INTEGER NOT NULL CHECK(revision >= 0),
  action TEXT NOT NULL, at TEXT NOT NULL, detail TEXT NOT NULL, PRIMARY KEY(entityId,revision)
) STRICT;
`;

test('C8: opens 0.1.13 organization.sqlite and retains its records across new writes', (t) => {
  const root = mkdtempSync(join(realpathSync('.'), '.arconte-c8-org-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'organization.sqlite');
  const createdAt = '2026-11-17T12:00:00.000Z';
  const entities = [
    { id: 'legacy-product', kind: 'product', name: 'Legacy product' },
    { id: 'legacy-project', kind: 'project', name: 'Legacy project' },
  ].map((entity) => ({ ...entity, revision: 0, createdAt, updatedAt: createdAt, archivedAt: null, location: null, source: null }));
  const relation = { parentId: 'legacy-product', childId: 'legacy-project', createdAt };
  const change = { entityId: 'legacy-product', revision: 0, action: 'created', at: createdAt, detail: '{"name":"Legacy product"}' };

  {
    using database = new DatabaseSync(path);
    database.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;');
    database.exec(organizationSchema0113);
    database.exec('PRAGMA application_id=0x414f5247; PRAGMA user_version=1;');
    const insert = database.prepare('INSERT INTO entities (id, kind, name, revision, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)');
    for (const entity of entities) insert.run(entity.id, entity.kind, entity.name, entity.revision, entity.createdAt, entity.updatedAt);
    database.prepare('INSERT INTO relations VALUES (?, ?, ?)').run(relation.parentId, relation.childId, relation.createdAt);
    database.prepare('INSERT INTO changes VALUES (?, ?, ?, ?, ?)').run(change.entityId, change.revision, change.action, change.at, change.detail);
    database.exec('COMMIT;');
  }

  const organization = new OrganizationService(new OrganizationStore(root));
  try {
    const before = organization.snapshot();
    assert.deepEqual(before.entities, entities);
    assert.deepEqual(before.relations.map((row) => ({ ...row })), [relation]);
    const after = organization.create({ kind: 'project', name: 'New project' });
    assert.deepEqual(after.entities.slice(0, entities.length), entities);
    assert.equal(after.entities.length, 3);
    assert.equal(after.entities[2]?.name, 'New project');
    assert.deepEqual(after.relations, before.relations);
    const withTeam = organization.create({ kind: 'organization', name: 'New organization' });
    const team = withTeam.entities.find(item => item.kind === 'organization')!;
    const project = after.entities[2]!;
    const grouped = organization.relate({
      parentId: team.id, parentRevision: team.revision, childId: project.id, childRevision: project.revision,
    });
    assert.ok(grouped.relations.some(row => row.parentId === team.id && row.childId === project.id));
  } finally {
    organization.close();
  }

  using database = new DatabaseSync(path, { readOnly: true });
  assert.equal(database.prepare('PRAGMA user_version').get()?.user_version, 2);
  assert.equal(database.prepare('PRAGMA application_id').get()?.application_id, 0x414f5247);
  assert.deepEqual(database.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check), ['ok']);
  assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual({ ...database.prepare('SELECT * FROM changes WHERE entityId = ?').get(change.entityId) }, change);
  assert.equal(database.prepare('SELECT count(*) AS count FROM entities WHERE name = ?').get('New project')?.count, 1);
});
