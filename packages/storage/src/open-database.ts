import { closeSync, constants, copyFileSync, lstatSync, mkdtempSync, openSync, readSync, rmSync, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { ARCONTE_APPLICATION_ID, assertCompatibleDatabase, isBlankDatabase } from './migrations/index.ts';

const COMPANIONS = ['-wal', '-shm', '-journal'];

function entry(path: string): Stats | null {
  try { return lstatSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

// The folder and everything above it are folders, none of them a symbolic link
// or a junction. The spelling of the path is not judged: Windows hands out
// short names (C:\Users\LONGNA~1\...) for the same folders, the temporary
// folder of an account with a long name among them, and they are not links.
export function reachedThroughNoLink(folder: string): boolean {
  for (let current = resolve(folder); ; current = dirname(current)) {
    const status = entry(current);
    if (!status || status.isSymbolicLink() || !status.isDirectory()) return false;
    if (dirname(current) === current) return true;
  }
}

// Decides, without letting SQLite touch the file, whether a task database may
// be opened for writing, and opens it.
//
// SQLite cannot look at a database without side effects: a connection that
// may write consolidates somebody else's write-ahead log into their file and
// deletes it, or rolls their unfinished transaction back; a read-only one
// leaves -shm and -wal files next to it. So a file that is not known to be
// ours is never given to SQLite. It is judged from its header, and, when the
// header does not settle it, from a private copy that is deleted afterwards.
// The original is only read.
export function openTaskDatabase(path: string): DatabaseSync {
  return openVerifiedDatabase(path, assertCompatibleDatabase);
}

/** Preflight the main file and SQLite's sidecars before a writable connection may touch them. */
function configureDatabase(database: DatabaseSync): DatabaseSync {
  database.exec('PRAGMA trusted_schema = OFF;');
  return database;
}

export function openVerifiedDatabase(
  path: string,
  checkCompatible: (database: DatabaseSync) => void,
  checkMarkedSchema = false,
): DatabaseSync {
  if (path === ':memory:') return configureDatabase(new DatabaseSync(path));

  // Nothing is opened through a link: not the folder or anything above it,
  // not the file, not the files SQLite would open next to it.
  if (!reachedThroughNoLink(dirname(path))) throw new Error('the data folder is not a plain folder reached through no link');
  const file = entry(path);
  if (file && (file.isSymbolicLink() || !file.isFile() || file.nlink !== 1)) throw new Error('the task database is not a plain file');
  const present = file !== null && file.size > 0;
  let pending = false;
  for (const suffix of COMPANIONS) {
    const companion = entry(path + suffix);
    if (!companion) continue;
    if (companion.isSymbolicLink() || !companion.isFile() || companion.nlink !== 1) throw new Error(`${suffix} next to the task database is not a plain file`);
    // SQLite would delete or overwrite them while creating the new database.
    if (!present) throw new Error(`${suffix} of a database that is not there is where the task database would be created`);
    // Changes that are not in the file yet. (-shm holds none.)
    if (suffix !== '-shm' && companion.size > 0) pending = true;
  }

  if (present) {
    // The first hundred bytes of a SQLite file say what it is and whose.
    const header = Buffer.alloc(100);
    const handle = openSync(path, 'r');
    let read: number;
    try { read = readSync(handle, header, 0, 100, 0); } finally { closeSync(handle); }
    if (read !== 100 || header.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0') throw new Error('this is not an ARCONTE database');
    const applicationId = header.readUInt32BE(68);
    if (applicationId !== 0 && applicationId !== ARCONTE_APPLICATION_ID) throw new Error('this database belongs to another application');
    if (applicationId === ARCONTE_APPLICATION_ID) {
      // Ours by its mark, but perhaps of a later version, which this one must
      // refuse without consolidating what it cannot read. The version is in
      // the header too (user_version; 1 is the one assertCompatibleDatabase
      // accepts). Pending changes may carry another, so then a copy decides.
      // Closed in order there are none: the ordinary opening makes no copy.
      if (header.readUInt32BE(60) !== 1) throw new Error('unsupported ARCONTE database version');
      if (pending) assertCompatibleCopy(path, checkCompatible);
      else if (checkMarkedSchema) {
        // The closed main file contains the complete schema. Immutable mode cannot create sidecars on a foreign file.
        const inspection = new DatabaseSync(pathToFileURL(resolve(path)).href + '?immutable=1', { readOnly: true });
        try {
          inspection.exec('PRAGMA trusted_schema = OFF;');
          checkCompatible(inspection);
        } finally { inspection.close(); }
      }
    } else {
      // Without ARCONTE's mark it may be a database of an earlier version, or
      // anybody's. Its schema decides, read from a copy.
      assertCompatibleCopy(path, checkCompatible);
    }
  }
  return configureDatabase(new DatabaseSync(path));
}

// The private copy could not be deleted: another program may have kept it open
// for longer than the opener waits, or the permission to delete it may be
// missing; `cause` says which. Nothing was opened and the database itself was
// only read, but a copy of it is still on disk, at `copyPath`, and nothing
// will delete it later. Whoever starts the application has to be told where.
//   cause         why the copy could not be deleted (the error of the last try);
//   checkRefusal  what the check of the copy had found, when it had refused
//                 the database; undefined when the database had passed it.
export class DatabaseCopyPendingError extends Error {
  readonly code = 'ARCONTE_DATABASE_COPY_PENDING';
  readonly copyPath: string;
  readonly databasePath: string;
  readonly checkRefusal: unknown;

  constructor(copyPath: string, databasePath: string, cleanupError: unknown, checkRefusal: unknown) {
    super(`a private copy of the task database could not be deleted and is still at ${copyPath}`, { cause: cleanupError });
    this.name = 'DatabaseCopyPendingError';
    this.copyPath = copyPath;
    this.databasePath = databasePath;
    this.checkRefusal = checkRefusal;
  }
}

function assertCompatibleCopy(path: string, checkCompatible: (database: DatabaseSync) => void): void {
  const folder = mkdtempSync(join(tmpdir(), 'arconte-db-check-'));
  let refusal: { error: unknown } | undefined;
  try {
    checkCopy(path, join(folder, 'copy.sqlite'), checkCompatible);
  } catch (error) {
    refusal = { error };
  }
  // A scanner or an indexer may hold a new file for a moment: five more tries,
  // each after a longer wait (100 ms more every time). If the copy is still
  // there after that, the database is not opened, whatever the check said: a
  // copy of somebody's tasks left behind is not something to go on from in
  // silence. Nothing looks for copies of earlier runs to delete them.
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error) {
    throw new DatabaseCopyPendingError(folder, path, error, refusal?.error);
  }
  if (refusal) throw refusal.error;
}

function checkCopy(path: string, copy: string, checkCompatible: (database: DatabaseSync) => void): void {
  copyFileSync(path, copy, constants.COPYFILE_EXCL);
  // What has not been consolidated yet is part of the database.
  for (const suffix of ['-wal', '-journal']) if (entry(path + suffix)) copyFileSync(path + suffix, copy + suffix, constants.COPYFILE_EXCL);
  const database = new DatabaseSync(copy);
  try {
    database.exec('PRAGMA trusted_schema = OFF;');
    // The same three conditions as migrate: the file's header said 0, but a
    // mark of another application may be waiting in its -wal.
    if (!isBlankDatabase(database)) checkCompatible(database);
  } finally { database.close(); }
}
