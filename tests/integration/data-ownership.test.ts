// Exercises the actual application migration and default-root ownership markers.
// Synthetic databases and folders in a temporary folder of the run. Nothing of the host's.
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { ARCONTE_APPLICATION_ID, initialSchema, migrate } from '../../packages/storage/src/migrations/index.ts';
import { DATA_ROOT_MARKER, DATA_ROOT_MARKER_TEXT, isRealFolder, markDefaultDataRoot } from '../../packages/storage/src/data-ownership.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';

function readSqliteIdentity(path: string) {
  const header = readFileSync(path);
  if (header.length < 100) return { sqlite: false, applicationId: 0, userVersion: 0 };
  return { sqlite: header.subarray(0, 16).toString('latin1') === 'SQLite format 3\0',
    applicationId: header.readUInt32BE(68), userVersion: header.readUInt32BE(60) };
}

const work = mkdtempSync(join(tmpdir(), 'arconte-ownership-'));
const junctions: string[] = [];
after(() => {
  for (const junction of junctions) { try { rmdirSync(junction); } catch { /* already gone */ } }
  rmSync(work, { recursive: true, force: true });
});

// The previous version migrated schema 1 without setting application_id.
function migrateAsBase(database: DatabaseSync) {
  database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  database.exec('BEGIN IMMEDIATE');
  const version = database.prepare('PRAGMA user_version').get()?.user_version;
  if (version === 0) database.exec(initialSchema);
  else if (version !== 1) { database.exec('ROLLBACK'); throw new Error('unsupported ARCONTE database version'); }
  database.exec('COMMIT');
}
const fresh = (name: string) => join(work, name);
// Opens, expects the proposed migration to refuse, and checks the file was not touched at all.
function assertRefusedUntouched(path: string, pattern: RegExp) {
  const before = readFileSync(path);
  const database = new DatabaseSync(path);
  try { assert.throws(() => migrate(database), pattern); } finally { database.close(); }
  assert.equal(Buffer.compare(before, readFileSync(path)), 0, 'the file is byte for byte what it was');
  assert.equal(existsSync(`${path}-wal`), false);
}

// What Codex found the first check let through: the same names and types with one rule changed.
const changes: Array<[string, (sql: string) => string]> = [
  ['without STRICT', (sql) => sql.replaceAll(') STRICT;', ');')],
  ['without the foreign keys', (sql) => sql.replaceAll(' REFERENCES tasks(id)', '').replaceAll(' REFERENCES runs(id)', '')],
  ['with the index on another column', (sql) => sql.replace('runs_by_task ON runs(taskId)', 'runs_by_task ON runs(profileId)')],
  ['with another default', (sql) => sql.replace('DEFAULT 0', 'DEFAULT 17')],
  ['with one column NOT NULL removed', (sql) => sql.replace('title TEXT NOT NULL', 'title TEXT')],
  ['with an extra index', (sql) => `${sql} CREATE INDEX de_otro ON tasks(title);`],
  ['with a trigger', (sql) => `${sql} CREATE TRIGGER de_otro AFTER INSERT ON tasks BEGIN SELECT 1; END;`],
  ['with a view', (sql) => `${sql} CREATE VIEW de_otro AS SELECT id FROM tasks;`],
];
for (const [name, alter] of changes) {
  for (const marked of [false, true]) {
    test(`a database like ours ${name}${marked ? ', already carrying our mark,' : ''} is refused and not touched`, () => {
      const altered = alter(initialSchema);
      assert.notEqual(altered, initialSchema, 'the counterexample really differs');
      const path = fresh(`counter-${name.replaceAll(' ', '-')}-${marked}.sqlite`);
      const database = new DatabaseSync(path);
      database.exec(altered);
      if (marked) database.exec(`PRAGMA application_id = ${ARCONTE_APPLICATION_ID}`);
      database.close();
      assertRefusedUntouched(path, /not an ARCONTE database/);
      assert.equal(readSqliteIdentity(path).applicationId, marked ? ARCONTE_APPLICATION_ID : 0);
    });
  }
}

test('a new database is claimed and the header on disk says so after a clean close', () => {
  const path = fresh('new.sqlite');
  const database = new DatabaseSync(path);
  migrate(database);
  database.prepare("INSERT INTO tasks VALUES ('1', 'tarea', 'local', '2026-11-12')").run();
  database.close();
  assert.deepEqual(readSqliteIdentity(path), { sqlite: true, applicationId: ARCONTE_APPLICATION_ID, userVersion: 1 });
  assert.equal(existsSync(`${path}-wal`), false, 'a clean close leaves no WAL');
});

test('a database made by the current version is claimed when the new one opens it, keeps its rows, and the current one still opens it', () => {
  const path = fresh('base.sqlite');
  let database = new DatabaseSync(path);
  migrateAsBase(database);
  database.prepare("INSERT INTO tasks VALUES ('1', 'tarea anterior', 'local', '2026-11-11')").run();
  database.close();
  assert.equal(readSqliteIdentity(path).applicationId, 0, 'the current version leaves no application_id');
  database = new DatabaseSync(path);
  migrate(database);
  database.close();
  assert.deepEqual(readSqliteIdentity(path), { sqlite: true, applicationId: ARCONTE_APPLICATION_ID, userVersion: 1 });
  const claimedBytes = readFileSync(path);
  database = new DatabaseSync(path);
  migrateAsBase(database);
  assert.equal(database.prepare('SELECT title FROM tasks').get()?.title, 'tarea anterior');
  database.close();
  database = new DatabaseSync(path);
  migrate(database);
  database.close();
  assert.deepEqual(readFileSync(path), claimedBytes, 'reopening either compatible version does not rewrite a marked database');
});

test('a database of another application is refused and not touched', () => {
  const path = fresh('other-id.sqlite');
  const database = new DatabaseSync(path);
  database.exec(`${initialSchema} PRAGMA application_id = 12345;`);
  database.close();
  assertRefusedUntouched(path, /another application/);
});

test('a database named like ours, with user_version 1 and another schema, is refused and not touched', () => {
  const path = fresh('other-schema.sqlite');
  const database = new DatabaseSync(path);
  database.exec('CREATE TABLE tasks (id TEXT PRIMARY KEY, nombre TEXT); CREATE TABLE notas (texto TEXT); PRAGMA user_version = 1;');
  database.close();
  assertRefusedUntouched(path, /not an ARCONTE database/);
});

test('a database that carries our mark but another schema is refused and not touched', () => {
  const path = fresh('marked-other-schema.sqlite');
  const database = new DatabaseSync(path);
  database.exec(`CREATE TABLE tasks (id TEXT PRIMARY KEY, nombre TEXT); PRAGMA user_version = 1; PRAGMA application_id = ${ARCONTE_APPLICATION_ID};`);
  database.close();
  assertRefusedUntouched(path, /not an ARCONTE database/);
});

test('a database that carries our mark and an extra table is refused and not touched', () => {
  const path = fresh('marked-extra.sqlite');
  const database = new DatabaseSync(path);
  database.exec(`${initialSchema} CREATE TABLE de_otro (x); PRAGMA application_id = ${ARCONTE_APPLICATION_ID};`);
  database.close();
  assertRefusedUntouched(path, /not an ARCONTE database/);
});

test('a database that carries our mark and a later version is refused and not touched', () => {
  const path = fresh('marked-later.sqlite');
  const database = new DatabaseSync(path);
  database.exec(`${initialSchema} PRAGMA user_version = 2; PRAGMA application_id = ${ARCONTE_APPLICATION_ID};`);
  database.close();
  assertRefusedUntouched(path, /unsupported ARCONTE database version/);
});

test('a database with objects and user_version 0 is refused and not touched', () => {
  const path = fresh('foreign-v0.sqlite');
  const database = new DatabaseSync(path);
  database.exec('CREATE TABLE cosas (x)');
  database.close();
  assertRefusedUntouched(path, /unsupported/);
});

test('while the claim is only in the WAL, the header does not show it: an uninstaller would not recognise the database', () => {
  const path = fresh('uncheckpointed.sqlite');
  const base = new DatabaseSync(path);
  migrateAsBase(base);
  base.close();
  const database = new DatabaseSync(path);
  database.exec('PRAGMA wal_autocheckpoint = 0');
  migrate(database);
  // What a process that died here would leave: main file and WAL, as they are now.
  const copy = fresh('crashed.sqlite');
  copyFileSync(path, copy);
  copyFileSync(`${path}-wal`, `${copy}-wal`);
  database.close();
  assert.equal(readSqliteIdentity(copy).applicationId, 0, 'not recognised: kept, never deleted');
  const reopened = new DatabaseSync(copy);
  assert.equal(reopened.prepare('PRAGMA application_id').get()?.application_id, ARCONTE_APPLICATION_ID, 'SQLite itself recovers the claim from the WAL');
  reopened.close();
});

test('something that is not a database is not taken for one', () => {
  const path = fresh('text.sqlite');
  writeFileSync(path, 'x'.repeat(200));
  assertRefusedUntouched(path, /database/i);
  assert.equal(readSqliteIdentity(path).sqlite, false);
  writeFileSync(path, 'corto');
  assert.equal(readSqliteIdentity(path).sqlite, false);
});

test('the data root is marked only on evidence, once, and never over a file that is already there', () => {
  const root = mkdtempSync(join(work, 'root-'));
  assert.equal(markDefaultDataRoot(root, undefined as never), false, 'no evidence');
  assert.equal(markDefaultDataRoot(root, 'location' as never), false, 'being where ARCONTE looks is not evidence');
  assert.deepEqual(readdirSync(root), []);
  assert.equal(markDefaultDataRoot(root, 'database'), true);
  assert.equal(readFileSync(join(root, DATA_ROOT_MARKER), 'latin1'), DATA_ROOT_MARKER_TEXT);
  assert.equal(markDefaultDataRoot(root, 'created'), true, 'already marked');
  for (const content of ['de otra persona', `${DATA_ROOT_MARKER_TEXT}y algo distinto`, DATA_ROOT_MARKER_TEXT.trimEnd(), DATA_ROOT_MARKER_TEXT.toLowerCase(), '']) {
    const foreign = mkdtempSync(join(work, 'foreign-'));
    writeFileSync(join(foreign, DATA_ROOT_MARKER), content);
    assert.equal(markDefaultDataRoot(foreign, 'database'), false, JSON.stringify(content));
    assert.equal(readFileSync(join(foreign, DATA_ROOT_MARKER), 'latin1'), content);
  }
});

test('a folder or a junction of the marker\'s name is not a marker', () => {
  const root = mkdtempSync(join(work, 'root-'));
  mkdirSync(join(root, DATA_ROOT_MARKER));
  assert.equal(markDefaultDataRoot(root, 'database'), false);
  assert.deepEqual(readdirSync(join(root, DATA_ROOT_MARKER)), []);
  const linked = mkdtempSync(join(work, 'root-'));
  const elsewhere = mkdtempSync(join(work, 'elsewhere-'));
  symlinkSync(elsewhere, join(linked, DATA_ROOT_MARKER), 'junction');
  junctions.push(join(linked, DATA_ROOT_MARKER));
  assert.equal(markDefaultDataRoot(linked, 'database'), false);
  assert.deepEqual(readdirSync(elsewhere), [], 'nothing was written where the junction leads');
});

test('nothing is marked through a junction, in the folder itself or above it', () => {
  const target = mkdtempSync(join(work, 'target-'));
  mkdirSync(join(target, 'state'));
  const holder = mkdtempSync(join(work, 'holder-'));
  const linkedRoot = join(holder, 'state');
  symlinkSync(join(target, 'state'), linkedRoot, 'junction');
  junctions.push(linkedRoot);
  assert.equal(isRealFolder(linkedRoot), false);
  assert.equal(markDefaultDataRoot(linkedRoot, 'database'), false, 'the data folder is a junction');
  const linkedParent = join(holder, 'ARCONTE');
  symlinkSync(target, linkedParent, 'junction');
  junctions.push(linkedParent);
  assert.equal(isRealFolder(join(linkedParent, 'state')), false);
  assert.equal(markDefaultDataRoot(join(linkedParent, 'state'), 'database'), false, 'the folder above it is a junction');
  assert.deepEqual(readdirSync(join(target, 'state')), [], 'nothing was written where the junctions lead');
  assert.equal(isRealFolder(join(target, 'state')), true);
});

test('a marker that is a link to a real marker is not accepted', (context) => {
  const root = mkdtempSync(join(work, 'root-'));
  const elsewhere = mkdtempSync(join(work, 'elsewhere-'));
  writeFileSync(join(elsewhere, 'real'), DATA_ROOT_MARKER_TEXT);
  if (!createTestSymlink(context, join(elsewhere, 'real'), join(root, DATA_ROOT_MARKER), 'file')) return;
  assert.equal(markDefaultDataRoot(root, 'database'), false);
  assert.equal(readFileSync(join(elsewhere, 'real'), 'latin1'), DATA_ROOT_MARKER_TEXT);
});

test('SQLite statistics do not prevent reopening an owned task database', () => {
  const path = fresh('analysed.sqlite');
  const database = new DatabaseSync(path);
  migrate(database);
  database.prepare("INSERT INTO tasks VALUES ('1', 'before analyse', 'local', '2026-11-12')").run();
  database.exec('ANALYZE;');
  assert.ok(database.prepare("SELECT name FROM sqlite_master WHERE name = 'sqlite_stat1'").get());
  database.close();
  const service = new TaskService(path);
  try { assert.equal(service.listTasks('local')[0]?.title, 'before analyse'); }
  finally { service.close(); }
});

test('rejecting a foreign database preserves its uncheckpointed main file, WAL and SHM', () => {
  const source = fresh('foreign-live.sqlite');
  const crashed = fresh('foreign-uncheckpointed.sqlite');
  const writer = new DatabaseSync(source);
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE notes(text); INSERT INTO notes VALUES (\'foreign content\'); PRAGMA application_id=12345; PRAGMA user_version=1;');
    for (const suffix of ['', '-wal', '-shm']) copyFileSync(source + suffix, crashed + suffix);
  } finally { writer.close(); }
  const fingerprint = () => Object.fromEntries(['', '-wal', '-shm'].map((suffix) => [suffix,
    existsSync(crashed + suffix) ? createHash('sha256').update(readFileSync(crashed + suffix)).digest('hex') : '<absent>']));
  const before = fingerprint();
  assert.throws(() => new TaskService(crashed), /another application/);
  assert.deepEqual(fingerprint(), before, 'rejection must not recover or checkpoint foreign data');
});
