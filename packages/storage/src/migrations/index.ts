import type { DatabaseSync } from 'node:sqlite';

export const initialSchema = `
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

// ARCO in the SQLite header. Keep user_version at 1 so earlier versions can
// still open the database when an application update is rolled back.
export const ARCONTE_APPLICATION_ID = 0x4152434f;
const normalizeSql = (sql: string): string => sql.replace(/\s+/g, ' ').trim();
const expectedSchema = JSON.stringify(initialSchema.split(';').map(normalizeSql)
  .filter((statement) => statement.startsWith('CREATE ')).sort());

// Reading an unrelated database must not even switch its journal mode. Names
// and column types alone are insufficient: compare the actual CREATE clauses,
// including STRICT, defaults, foreign keys, indexes and any extra objects.
export function assertCompatibleDatabase(database: DatabaseSync): void {
  const applicationId = database.prepare('PRAGMA application_id').get()?.application_id;
  if (applicationId !== 0 && applicationId !== ARCONTE_APPLICATION_ID) {
    throw new Error('this database belongs to another application');
  }
  if (database.prepare('PRAGMA user_version').get()?.user_version !== 1) {
    throw new Error('unsupported ARCONTE database version');
  }
  // Names that begin with sqlite_ are SQLite's own (statistics after ANALYZE,
  // for one); nobody else can create them, and they are not part of a schema.
  const schema = database.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite~_%' ESCAPE '~'").all()
    .map((row) => normalizeSql(String(row.sql))).sort();
  if (JSON.stringify(schema) !== expectedSchema) throw new Error('this is not an ARCONTE database');
}

export function transaction<T>(database: DatabaseSync, operation: () => T): T {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function isBlankDatabase(database: DatabaseSync): boolean {
  return database.prepare('PRAGMA user_version').get()?.user_version === 0 &&
    database.prepare('PRAGMA application_id').get()?.application_id === 0 &&
    database.prepare('SELECT count(*) AS n FROM sqlite_master').get()?.n === 0;
}

export function migrate(database: DatabaseSync): void {
  database.exec('PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const blank = isBlankDatabase(database);
  if (!blank) assertCompatibleDatabase(database);
  database.exec('PRAGMA journal_mode = WAL;');
  transaction(database, () => {
    if (blank) database.exec(initialSchema);
    assertCompatibleDatabase(database);
    if (database.prepare('PRAGMA application_id').get()?.application_id !== ARCONTE_APPLICATION_ID) {
      database.exec(`PRAGMA application_id = ${ARCONTE_APPLICATION_ID};`);
    }
  });
}
