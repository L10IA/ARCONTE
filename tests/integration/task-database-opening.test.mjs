// node --test tests/integration/task-database-opening.test.mjs
// The real TaskService (with the database preflight
// opener) against synthetic databases in a temporary folder of the run.
// Only synthetic databases under this test's temporary folder are written.
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { execSync } from 'node:child_process';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { isRealFolder } from '../../packages/storage/src/data-ownership.ts';
import { ARCONTE_APPLICATION_ID, initialSchema } from '../../packages/storage/src/migrations/index.ts';

const base = mkdtempSync(join(tmpdir(), 'arconte-opener-'));
const work = join(base, 'casos');
mkdirSync(work);
// The opener makes its private copies in the temporary folder. This process
// gets one of its own, so that what the opener leaves behind is counted
// exactly: other test files run at the same time and make copies of theirs
// (a second TaskService on a database whose mark is still only in the -wal).
const ownTemp = join(base, 'tmp');
mkdirSync(ownTemp);
process.env.TEMP = ownTemp;
process.env.TMP = ownTemp;
assert.equal(tmpdir(), ownTemp);
const junctions = [];
after(() => {
  for (const junction of junctions) { try { rmdirSync(junction); } catch { /* already gone */ } }
  rmSync(base, { recursive: true, force: true });
});
let counter = 0;
const folder = (name) => { counter += 1; const path = join(work, `${counter}-${name}`); mkdirSync(path); return path; };
// Every file of a folder with its content and the time it was last written:
// what "not touched" is measured against. (The time of last access is not.)
const state = (path) => JSON.stringify(readdirSync(path, { recursive: true }).sort().map((name) => {
  const full = join(path, name);
  const status = statSync(full, { bigint: true });
  return status.isDirectory() ? `${name}/` : `${name}:${status.size}:${status.mtimeNs}:${createHash('sha256').update(readFileSync(full)).digest('hex')}`;
}));
const checks = () => readdirSync(ownTemp).length;
const applicationIdOnDisk = (path) => readFileSync(path).readUInt32BE(68);
const copyAll = (from, to) => { for (const suffix of ['', '-wal', '-shm', '-journal']) if (existsSync(from + suffix)) copyFileSync(from + suffix, to + suffix); };
// TaskService must refuse the database and leave the whole folder byte for byte as it was.
function assertRefusedUntouched(directory, pattern, path = join(directory, 'arconte.sqlite')) {
  const before = state(directory);
  const leftovers = checks();
  assert.throws(() => new TaskService(path), pattern);
  assert.equal(state(directory), before, 'no file was added, removed or changed');
  assert.equal(checks(), leftovers, 'the private copy was deleted');
}
// A database as the current version of the application leaves it: its schema, WAL, no mark.
function makeOurs(path, { claimed = false, extra = '' } = {}) {
  const database = new DatabaseSync(path);
  database.exec(`PRAGMA journal_mode = WAL; ${initialSchema} INSERT INTO tasks VALUES ('1', 'tarea anterior', 'local', '2026-11-12'); ${extra}`);
  if (claimed) database.exec(`PRAGMA application_id = ${ARCONTE_APPLICATION_ID}`);
  database.close();
}
const foreignSchema = "CREATE TABLE notas (texto TEXT); INSERT INTO notas VALUES ('ajena');";

test('a new database is created, claimed and usable', () => {
  const directory = folder('nueva');
  const path = join(directory, 'arconte.sqlite');
  const service = new TaskService(path);
  service.createTask({ title: 'primera', workspaceId: 'local' });
  assert.equal(service.listTasks('local').length, 1);
  service.close();
  assert.equal(applicationIdOnDisk(path), ARCONTE_APPLICATION_ID);
});

test('a database of the current version is opened, claimed, and keeps its rows', () => {
  const directory = folder('anterior');
  const path = join(directory, 'arconte.sqlite');
  makeOurs(path);
  assert.equal(applicationIdOnDisk(path), 0);
  const leftovers = checks();
  const service = new TaskService(path);
  assert.deepEqual(service.listTasks('local').map((task) => task.title), ['tarea anterior']);
  service.close();
  assert.equal(applicationIdOnDisk(path), ARCONTE_APPLICATION_ID);
  assert.equal(checks(), leftovers, 'the private copy was deleted');
});

for (const claimed of [false, true]) {
  test(`our database after ANALYZE or PRAGMA optimize still opens (${claimed ? 'claimed' : 'not yet claimed'})`, () => {
    const directory = folder('analyze');
    const path = join(directory, 'arconte.sqlite');
    makeOurs(path, { claimed, extra: "INSERT INTO runs VALUES ('r', '1', 'p', NULL, 'queued', 0); ANALYZE;" });
    const check = new DatabaseSync(path);
    // The case really has what ANALYZE leaves: a table of SQLite's own, with its CREATE text.
    assert.deepEqual(check.prepare("SELECT name FROM sqlite_master WHERE sql IS NOT NULL AND name LIKE 'sqlite~_%' ESCAPE '~'").all().map((row) => row.name), ['sqlite_stat1']);
    check.close();
    const service = new TaskService(path);
    assert.equal(service.listTasks('local').length, 1);
    service.close();
    assert.equal(applicationIdOnDisk(path), ARCONTE_APPLICATION_ID);
  });
}

test('our database left by a process that died, with changes only in the WAL, opens with those changes', () => {
  const directory = folder('propia-wal');
  const live = join(folder('viva'), 'arconte.sqlite');
  const database = new DatabaseSync(live);
  database.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; ${initialSchema} INSERT INTO tasks VALUES ('1', 'solo en el wal', 'local', '2026-11-12');`);
  const path = join(directory, 'arconte.sqlite');
  copyAll(live, path);
  database.close();
  assert.ok(existsSync(`${path}-wal`) && statSync(`${path}-wal`).size > 0);
  const service = new TaskService(path);
  assert.deepEqual(service.listTasks('local').map((task) => task.title), ['solo en el wal']);
  service.close();
});

test('two services on the same database, as the integration tests use them', (context) => {
  const path = join(folder('dos'), 'arconte.sqlite');
  const first = new TaskService(path);
  // While the first is open its mark may still be only in the -wal: the file
  // says 0, and the second is let in by the schema of a private copy.
  context.diagnostic(`application_id in the file while the first is open: ${applicationIdOnDisk(path)}`);
  const second = new TaskService(path);
  first.createTask({ title: 'compartida', workspaceId: 'local' });
  assert.equal(second.listTasks('local').length, 1);
  first.close();
  second.close();
  assert.equal(applicationIdOnDisk(path), ARCONTE_APPLICATION_ID);
  assert.equal(checks(), 0, 'the private copy was deleted');
});

// ---------- Somebody else's database is refused without being touched ----------
const foreignStates = {
  'WAL, consolidated, no -wal or -shm': (path) => { const database = new DatabaseSync(path); database.exec(`PRAGMA journal_mode = WAL; ${foreignSchema}`); database.close(); },
  'WAL with changes not consolidated, with -wal and -shm': (path) => {
    const live = join(folder('viva'), 'x.sqlite');
    const database = new DatabaseSync(live);
    database.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; ${foreignSchema}`);
    copyAll(live, path);
    database.close();
  },
  'WAL with changes not consolidated, without -shm': (path) => { foreignStates['WAL with changes not consolidated, with -wal and -shm'](path); rmSync(`${path}-shm`); },
  'rollback journal, consolidated': (path) => { const database = new DatabaseSync(path); database.exec(`PRAGMA journal_mode = DELETE; ${foreignSchema}`); database.close(); },
  'rollback journal, with the -journal of an unfinished transaction': (path) => {
    const live = join(folder('viva'), 'x.sqlite');
    const database = new DatabaseSync(live);
    database.exec(`PRAGMA journal_mode = DELETE; PRAGMA cache_size = 1; ${foreignSchema} CREATE TABLE relleno (x);`);
    database.exec('BEGIN');
    const insert = database.prepare('INSERT INTO relleno VALUES (?)');
    for (let row = 0; row < 3000; row += 1) insert.run('x'.repeat(200));
    copyAll(live, path);
    database.exec('ROLLBACK');
    database.close();
    assert.ok(existsSync(`${path}-journal`), 'the case really has a journal');
  },
};
for (const [name, make] of Object.entries(foreignStates)) {
  test(`a database of somebody else, without any mark (${name}), is refused and nothing next to it changes`, () => {
    const directory = folder('ajena');
    make(join(directory, 'arconte.sqlite'));
    assertRefusedUntouched(directory, /not an ARCONTE database|unsupported ARCONTE database version/);
  });
}

test('a database marked by another application, with changes not consolidated, is refused from its header alone', () => {
  const directory = folder('ajena-marcada');
  const live = join(folder('viva'), 'x.sqlite');
  const database = new DatabaseSync(live);
  database.exec(`PRAGMA journal_mode = WAL; PRAGMA application_id = 12345; PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint = 0; ${foreignSchema}`);
  copyAll(live, join(directory, 'arconte.sqlite'));
  database.close();
  assert.equal(applicationIdOnDisk(join(directory, 'arconte.sqlite')), 12345);
  assert.ok(statSync(join(directory, 'arconte.sqlite-wal')).size > 0);
  assertRefusedUntouched(directory, /another application/);
});

// The file says 0 and holds nothing; that it is another application's is
// written only in its -wal. (Codex's review of the first delivery.)
for (const [name, content] of [['and no object at all', ''], ['and its tables', foreignSchema]]) {
  test(`a database whose mark of another application is still only in its -wal, ${name}, is refused and not touched`, () => {
    const directory = folder('ajena-marca-en-wal');
    const path = join(directory, 'arconte.sqlite');
    const live = join(folder('viva'), 'x.sqlite');
    const database = new DatabaseSync(live);
    database.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA application_id = 12345; ${content}`);
    copyAll(live, path);
    database.close();
    assert.equal(applicationIdOnDisk(path), 0, 'the file itself carries no mark');
    assert.ok(statSync(`${path}-wal`).size > 0);
    // What SQLite would read from it, seen in a copy elsewhere.
    const elsewhere = join(folder('vista'), 'x.sqlite');
    copyAll(path, elsewhere);
    const view = new DatabaseSync(elsewhere);
    assert.equal(view.prepare('PRAGMA application_id').get().application_id, 12345);
    assert.equal(view.prepare('PRAGMA user_version').get().user_version, 0);
    assert.equal(view.prepare('SELECT count(*) AS n FROM sqlite_master').get().n, content ? 1 : 0);
    view.close();
    assertRefusedUntouched(directory, /another application/);
  });
}

for (const [name, alter] of [
  ['without STRICT', (sql) => sql.replaceAll(') STRICT;', ');')],
  ['with the index on another column', (sql) => sql.replace('runs_by_task ON runs(taskId)', 'runs_by_task ON runs(profileId)')],
  ['with an extra table', (sql) => `${sql} CREATE TABLE de_otro (x);`],
]) {
  test(`a database like ours ${name} is refused and not touched`, () => {
    const directory = folder('casi');
    const database = new DatabaseSync(join(directory, 'arconte.sqlite'));
    database.exec(`PRAGMA journal_mode = WAL; ${alter(initialSchema)}`);
    database.close();
    assertRefusedUntouched(directory, /not an ARCONTE database/);
  });
}

test('a file that is not a database is refused and not touched', () => {
  for (const content of ['x'.repeat(300), 'corto', 'SQLite format 3\0' + 'x'.repeat(20)]) {
    const directory = folder('texto');
    writeFileSync(join(directory, 'arconte.sqlite'), content);
    assertRefusedUntouched(directory, /not an ARCONTE database/);
  }
});

test('files of a database that is not there are not taken for the start of a new one', () => {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    for (const empty of [false, true]) {
      const directory = folder('huerfano');
      // Real companions, as another application leaves them when its database is moved away.
      const live = join(folder('viva'), 'x.sqlite');
      const database = new DatabaseSync(live);
      database.exec(`PRAGMA journal_mode = ${suffix === '-journal' ? 'DELETE' : 'WAL'}; PRAGMA wal_autocheckpoint = 0; PRAGMA cache_size = 1; ${foreignSchema} CREATE TABLE relleno (x);`);
      database.exec('BEGIN');
      const insert = database.prepare('INSERT INTO relleno VALUES (?)');
      for (let row = 0; row < 3000; row += 1) insert.run('x'.repeat(200));
      if (suffix !== '-journal') database.exec('COMMIT; BEGIN');
      copyFileSync(live + suffix, join(directory, `arconte.sqlite${suffix}`));
      database.exec('ROLLBACK');
      database.close();
      if (empty) writeFileSync(join(directory, 'arconte.sqlite'), '');
      assertRefusedUntouched(directory, /of a database that is not there/);
    }
  }
});

test('an empty file is the start of a new database', () => {
  const path = join(folder('vacio'), 'arconte.sqlite');
  writeFileSync(path, '');
  new TaskService(path).close();
  assert.equal(applicationIdOnDisk(path), ARCONTE_APPLICATION_ID);
});

// ---------- A database with our mark, of this version or of a later one ----------
// What a later version of the application left is refused without a byte of
// it, or of its -wal, changing: an earlier version put back by a rollback of
// an update must not consolidate what it cannot read.
const ourMark = `PRAGMA journal_mode = WAL; ${initialSchema} PRAGMA application_id = ${ARCONTE_APPLICATION_ID}; INSERT INTO tasks VALUES ('1', 'tarea', 'local', '2026-11-12');`;
const laterVersion = 'CREATE TABLE de_una_version_posterior (x); PRAGMA user_version = 99;';
const inTheWal = "INSERT INTO tasks VALUES ('2', 'solo en el wal', 'local', '2026-11-12');";
const userVersionOnDisk = (path) => readFileSync(path).readUInt32BE(60);
// The files of a process that died: what is in `consolidated` is in the file, what is in `pending` only in the -wal.
function leftByADeadProcess(path, consolidated, pending) {
  const live = join(folder('viva'), 'arconte.sqlite');
  const database = new DatabaseSync(live);
  database.exec(`${consolidated} PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint = 0; ${pending}`);
  copyAll(live, path);
  database.close();
  assert.ok(statSync(`${path}-wal`).size > 0, 'the case really has changes pending');
}
for (const [name, make, onDisk] of [
  ['A. closed in order', (path) => { const database = new DatabaseSync(path); database.exec(`${ourMark} ${laterVersion}`); database.close(); }, 99],
  ['B. left by a process that died, the file already says its version', (path) => leftByADeadProcess(path, `${ourMark} ${laterVersion}`, inTheWal), 99],
  ['C. left by a process that died, its version is only in the -wal and the file says 1', (path) => leftByADeadProcess(path, ourMark, laterVersion), 1],
  ['with our mark and no version at all', (path) => leftByADeadProcess(path, `PRAGMA journal_mode = WAL; PRAGMA application_id = ${ARCONTE_APPLICATION_ID};`, `${initialSchema} ${laterVersion}`), 0],
]) {
  test(`a database with our mark and a later version (${name}) is refused and not touched`, () => {
    const directory = folder('posterior');
    const path = join(directory, 'arconte.sqlite');
    make(path);
    assert.equal(applicationIdOnDisk(path), ARCONTE_APPLICATION_ID);
    assert.equal(userVersionOnDisk(path), onDisk);
    assertRefusedUntouched(directory, /unsupported ARCONTE database version/);
  });
}

test('our database with our mark, left by a process that died, opens with what was only in the -wal', () => {
  const path = join(folder('propia-marcada-wal'), 'arconte.sqlite');
  leftByADeadProcess(path, ourMark, inTheWal);
  assert.equal(applicationIdOnDisk(path), ARCONTE_APPLICATION_ID);
  const service = new TaskService(path);
  assert.deepEqual(service.listTasks('local').map((task) => task.title).sort(), ['solo en el wal', 'tarea']);
  service.close();
  assert.equal(checks(), 0, 'the private copy was deleted');
});

test('the ordinary opening, of our database closed in order, makes no copy', () => {
  const path = join(folder('ordinaria'), 'arconte.sqlite');
  const database = new DatabaseSync(path);
  database.exec(ourMark);
  database.close();
  assert.deepEqual(readdirSync(join(path, '..')), ['arconte.sqlite']);
  // With no temporary folder to copy to, a copy would fail.
  process.env.TEMP = join(base, 'no-existe');
  process.env.TMP = process.env.TEMP;
  try {
    assert.throws(() => mkdtempSync(join(tmpdir(), 'x-')), /ENOENT/, 'a copy really could not be made');
    const service = new TaskService(path);
    assert.deepEqual(service.listTasks('local').map((task) => task.title), ['tarea']);
    service.close();
  } finally {
    process.env.TEMP = ownTemp;
    process.env.TMP = ownTemp;
  }
});

test('a database with our mark and this version but another schema, nothing pending, is refused and not touched', () => {
  const directory = folder('marca-falsa');
  const database = new DatabaseSync(join(directory, 'arconte.sqlite'));
  database.exec(`PRAGMA journal_mode = WAL; ${foreignSchema} PRAGMA application_id = ${ARCONTE_APPLICATION_ID}; PRAGMA user_version = 1;`);
  database.close();
  assertRefusedUntouched(directory, /not an ARCONTE database/);
});

// ---------- Nothing is opened through a link ----------
test('a folder reached by its short name is not a link, and opens', (context) => {
  const directory = folder('nombre largo de carpeta');
  const short = execSync(`cmd /d /c for %I in ("${directory}") do @echo %~sI`, { encoding: 'utf8' }).trim();
  if (short.toLowerCase() === directory.toLowerCase() || !existsSync(short)) { context.skip('this volume gives no short names'); return; }
  context.diagnostic(`short name: ${short}`);
  const service = new TaskService(join(short, 'arconte.sqlite'));
  service.createTask({ title: 'por nombre corto', workspaceId: 'local' });
  service.close();
  assert.equal(applicationIdOnDisk(join(directory, 'arconte.sqlite')), ARCONTE_APPLICATION_ID);
  // The check the marker uses compares spellings, and would have refused it.
  context.diagnostic(`isRealFolder of the short name: ${isRealFolder(short)}`);
});


test('a data folder that is a junction, or is below one, is refused and nothing is created where it leads', () => {
  const target = folder('destino');
  const holder = folder('contenedor');
  const linked = join(holder, 'state');
  symlinkSync(target, linked, 'junction');
  junctions.push(linked);
  assert.throws(() => new TaskService(join(linked, 'arconte.sqlite')), /not a plain folder/);
  mkdirSync(join(target, 'sub'));
  assert.throws(() => new TaskService(join(linked, 'sub', 'arconte.sqlite')), /not a plain folder/);
  assert.deepEqual(readdirSync(target), ['sub']);
  assert.deepEqual(readdirSync(join(target, 'sub')), []);
});

test('a junction or a folder named like the database, or like a file next to it, is refused', () => {
  const elsewhere = folder('otro-sitio');
  const directory = folder('enlace');
  symlinkSync(elsewhere, join(directory, 'arconte.sqlite'), 'junction');
  junctions.push(join(directory, 'arconte.sqlite'));
  assert.throws(() => new TaskService(join(directory, 'arconte.sqlite')), /not a plain file/);
  assert.deepEqual(readdirSync(elsewhere), []);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const other = folder('junto');
    makeOurs(join(other, 'arconte.sqlite'), { claimed: true });
    mkdirSync(join(other, `arconte.sqlite${suffix}`));
    assertRefusedUntouched(other, /is not a plain file/);
  }
});

test('a link to a file named like the database is refused and its target is not touched', (context) => {
  const elsewhere = folder('otro-sitio');
  makeOurs(join(elsewhere, 'real.sqlite'));
  const directory = folder('enlace-archivo');
  if (!createTestSymlink(context, join(elsewhere, 'real.sqlite'), join(directory, 'arconte.sqlite'), 'file')) return;
  const before = state(elsewhere);
  assert.throws(() => new TaskService(join(directory, 'arconte.sqlite')), /not a plain file/);
  assert.equal(state(elsewhere), before);
});
