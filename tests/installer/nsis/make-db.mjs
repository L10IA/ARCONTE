// Makes a synthetic task database for the data-removal cases.
//   node make-db.mjs <path> claimed|unclaimed|other [wal]
// claimed    ARCONTE's schema and application_id, as the proposed version leaves it
// unclaimed  ARCONTE's schema, no application_id, as R5 leaves it
// other      the same schema with another application's id
// wal        also leaves -wal and -shm files next to it, as after a process that died
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [, , target, kind, wal] = process.argv;
const work = mkdtempSync(join(tmpdir(), 'nsis-make-db-'));
const path = join(work, 'db.sqlite');
let database = new DatabaseSync(path);
database.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, workspaceId TEXT NOT NULL, createdAt TEXT NOT NULL) STRICT;
  CREATE TABLE runs (id TEXT PRIMARY KEY, taskId TEXT NOT NULL REFERENCES tasks(id), profileId TEXT NOT NULL, nativeSessionId TEXT,
    status TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0) STRICT;
  CREATE INDEX runs_by_task ON runs(taskId);
  CREATE TABLE events (eventId TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), eventJson TEXT NOT NULL) STRICT;
  PRAGMA user_version = 1;
  INSERT INTO tasks VALUES ('1', 'tarea sintética', 'local', '2026-11-12');`);
if (kind === 'claimed') database.exec('PRAGMA application_id = 0x4152434f');
if (kind === 'other') database.exec('PRAGMA application_id = 12345');
database.close();
if (wal === 'wal') {
  database = new DatabaseSync(path);
  database.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO tasks VALUES ('2', 'sin consolidar', 'local', '2026-11-12');");
  for (const suffix of ['', '-wal', '-shm']) copyFileSync(path + suffix, target + suffix);
  database.close();
} else {
  copyFileSync(path, target);
}
rmSync(work, { recursive: true, force: true });
