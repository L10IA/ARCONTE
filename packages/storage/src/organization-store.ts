import { constants, copyFileSync, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, closeSync, readSync, readFileSync, rmSync, unlinkSync, writeFileSync, type Stats } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OrganizationError } from '../../contracts/src/organization.ts';
import { assertPlainDirectory } from './acp-workspace-store.ts';

export const ORGANIZATION_APPLICATION_ID = 0x414f5247; // AORG, distinct from the Tasks database.
const companions = ['-wal', '-journal', '-shm'] as const;
type SchemaVersion = 1 | 2;
const currentVersion = 2;
function isSchemaVersion(value: unknown): value is SchemaVersion { return value === 1 || value === currentVersion; }
function schema(version: SchemaVersion): string {
  const kinds = version === 1 ? "'product','project','repository','workspace'" : "'organization','product','project','repository','workspace'";
  const projectParent = version === 1 ? "p.kind='product'" : "p.kind IN ('organization','product')";
  return `
CREATE TABLE entities (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN (${kinds})),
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
      ((${projectParent} AND c.kind='project') OR
       (p.kind='project' AND c.kind IN ('repository','workspace')) OR
       (p.kind='repository' AND c.kind='workspace'))
  ) THEN RAISE(ABORT,'incompatible organization relation') END;
END;
CREATE TABLE changes (
  entityId TEXT NOT NULL REFERENCES entities(id), revision INTEGER NOT NULL CHECK(revision >= 0),
  action TEXT NOT NULL, at TEXT NOT NULL, detail TEXT NOT NULL, PRIMARY KEY(entityId,revision)
) STRICT;
`;
}
const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim().replace(/;$/, '');
// Derive the canonical DDL once using SQLite itself; triggers contain internal semicolons.
const expectedSchemas = new Map<SchemaVersion, string>();
function schemaIdentity(database: DatabaseSync): string {
  return JSON.stringify(database.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite~_%' ESCAPE '~'").all()
    .map(row => normalize(String(row.sql))).sort());
}
function canonicalSchema(version: SchemaVersion): string {
  const cached = expectedSchemas.get(version);
  if (cached) return cached;
  const temporary = new DatabaseSync(':memory:');
  try {
    temporary.exec('PRAGMA trusted_schema = OFF;');
    temporary.exec(schema(version));
    const expected = schemaIdentity(temporary);
    expectedSchemas.set(version, expected);
    return expected;
  } finally { temporary.close(); }
}
function incompatible(message: string): never { throw new OrganizationError('incompatible-store', message); }
export function assertCompatibleOrganizationDatabase(database: DatabaseSync): SchemaVersion {
  const version = database.prepare('PRAGMA user_version').get()?.user_version;
  if (database.prepare('PRAGMA application_id').get()?.application_id !== ORGANIZATION_APPLICATION_ID ||
      !isSchemaVersion(version) || schemaIdentity(database) !== canonicalSchema(version)) {
    incompatible('La base de organización pertenece a otra aplicación o versión; se conservó sin modificar.');
  }
  if (database.prepare('PRAGMA quick_check').all().some(row => row.quick_check !== 'ok') ||
      database.prepare('PRAGMA foreign_key_check').all().length) incompatible('La base de organización no superó la comprobación de integridad.');
  return version;
}
/** Caller owns an IMMEDIATE transaction. SQLite rebuilds the tables to expand the entity CHECK. */
function migrateV1(database: DatabaseSync): void {
  database.exec(`
    DROP TRIGGER relation_kinds;
    ALTER TABLE relations RENAME TO previous_relations;
    ALTER TABLE changes RENAME TO previous_changes;
    ALTER TABLE entities RENAME TO previous_entities;
    ${schema(currentVersion)}
    INSERT INTO entities SELECT * FROM previous_entities;
    INSERT INTO relations SELECT * FROM previous_relations;
    INSERT INTO changes SELECT * FROM previous_changes;
    DROP TABLE previous_relations;
    DROP TABLE previous_changes;
    DROP TABLE previous_entities;
    PRAGMA user_version=${currentVersion};
  `);
  assertCompatibleOrganizationDatabase(database);
}
function entry(path: string): Stats | null {
  try { return lstatSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
function plainFile(path: string): Stats | null {
  const item = entry(path);
  if (item && (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1)) incompatible('La base de organización y sus archivos deben ser archivos regulares, sin enlaces.');
  return item;
}
function inspectFiles(path: string): string {
  assertPlainDirectory(dirname(path));
  const main = plainFile(path);
  const rows = [main];
  for (const suffix of companions) {
    const companion = plainFile(path + suffix);
    if (companion && (!main || main.size === 0)) incompatible('Hay archivos de una transacción sin su base de organización. Se conservaron.');
    rows.push(companion);
  }
  return JSON.stringify(rows.map(item => item && [item.dev, item.ino, item.size, item.mtimeMs, item.ctimeMs]));
}
function header(path: string): void {
  const bytes = Buffer.alloc(100); const handle = openSync(path, 'r'); let read: number;
  try { read = readSync(handle, bytes, 0, bytes.length, 0); } finally { closeSync(handle); }
  if (read !== 100 || bytes.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0' ||
      bytes.readUInt32BE(68) !== ORGANIZATION_APPLICATION_ID || !isSchemaVersion(bytes.readUInt32BE(60))) {
    incompatible('El archivo de organización no corresponde a una versión compatible. Se conservó sin modificar.');
  }
}
export class OrganizationCopyPendingError extends Error {
  readonly code = 'ARCONTE_ORGANIZATION_COPY_PENDING';
  readonly copyPath: string;
  constructor(copyPath: string, cause: unknown) {
    super(`No se pudo retirar la copia privada de comprobación: ${copyPath}. La base original no se abrió.`, { cause });
    this.copyPath = copyPath; this.name = 'OrganizationCopyPendingError';
  }
}
/** Validate a private copy, including committed WAL and pending rollback journal, before any writable opening. */
function verifyCopy(path: string, pair?: { alias: string; sha256: string }): void {
  const inspect = (): string => pair ? inspectInitializationPair(path, pair.alias, pair.sha256) : inspectFiles(path);
  const before = inspect();
  header(path);
  const temporaryRoot = resolve(tmpdir());
  const directory = mkdtempSync(join(temporaryRoot, 'arconte-organization-check-'));
  let refusal: { error: unknown } | undefined;
  try {
    assertPlainDirectory(directory);
    const copy = join(directory, 'organization.sqlite');
    copyFileSync(path, copy, constants.COPYFILE_EXCL);
    for (const suffix of ['-wal', '-journal']) if (entry(path + suffix)) copyFileSync(path + suffix, copy + suffix, constants.COPYFILE_EXCL);
    if (before !== inspect()) incompatible('La organización cambió durante la comprobación. Cierra la otra instancia y vuelve a intentarlo.');
    const database = new DatabaseSync(copy);
    try { database.exec('PRAGMA trusted_schema = OFF;'); assertCompatibleOrganizationDatabase(database); } finally { database.close(); }
    if (before !== inspect()) incompatible('La organización cambió durante la comprobación. Vuelve a intentarlo.');
  } catch (error) { refusal = { error }; }
  try {
    // This directory was exclusively created above. Never recursively remove a computed external path.
    const resolved = resolve(directory); const suffix = relative(temporaryRoot, resolved);
    if (dirname(resolved) !== temporaryRoot || !suffix.startsWith('arconte-organization-check-') || isAbsolute(suffix)) throw new Error('Invalid private-copy cleanup path');
    assertPlainDirectory(resolved);
    rmSync(resolved, { recursive: true, force: false, maxRetries: 5, retryDelay: 100 });
  } catch (error) { throw new OrganizationCopyPendingError(directory, error); }
  if (refusal) throw refusal.error;
}
export interface OrganizationStoreOptions {
  /** Test seam for actual process interruption; never exposed through renderer IPC. */
  onInitializationPhase?: (phase: 'prepared' | 'published' | 'temporary-removed') => void;
  removeInitializationFile?: typeof unlinkSync;
  writeInitializationReceipt?: (handle: number, text: string) => void;
  syncInitializationReceipt?: (handle: number) => void;
}
interface InitializationReceipt { format: 'arconte-organization-initialization'; version: 1; temporaryName: string; sha256: string }
interface FileIdentity { dev: bigint; ino: bigint }
function removeOwnedInitializationFile(path: string, identity: FileIdentity, remove: typeof unlinkSync): void {
  assertPlainDirectory(dirname(path));
  let item;
  try { item = lstatSync(path, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1n || item.dev !== identity.dev || item.ino !== identity.ino) {
    incompatible('El archivo de inicialización cambió de identidad; no se retiró.');
  }
  remove(path);
}
const hash = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
function sameFile(first: string, second: string): boolean {
  const a = lstatSync(first, { bigint: true }); const b = lstatSync(second, { bigint: true });
  return a.dev === b.dev && a.ino === b.ino;
}
function assertInitializationFile(path: string, expectedHash: string, links: number): void {
  const item = entry(path);
  if (!item || !item.isFile() || item.isSymbolicLink() || item.nlink !== links || item.size > 1024 * 1024 || hash(path) !== expectedHash) {
    incompatible('La inicialización de organización no coincide con su recibo. Conserva los archivos para revisión.');
  }
  header(path);
}
function inspectInitializationPair(path: string, alias: string, sha256: string): string {
  if (dirname(path) !== dirname(alias)) incompatible('El alias de inicialización está fuera de la carpeta de organización.');
  assertPlainDirectory(dirname(path));
  assertInitializationFile(path, sha256, 2); assertInitializationFile(alias, sha256, 2);
  if (!sameFile(path, alias)) incompatible('La publicación de organización no corresponde a su alias temporal.');
  for (const candidate of [path, alias]) for (const suffix of companions) if (entry(candidate + suffix)) {
    incompatible('La inicialización tiene archivos de transacción inesperados.');
  }
  const a = lstatSync(path, { bigint: true }); const b = lstatSync(alias, { bigint: true });
  return JSON.stringify([a.ino.toString(), a.size.toString(), a.mtimeNs.toString(), b.ino.toString(), b.mtimeNs.toString()]);
}
/** Complete only a recorded, same-directory publication. Arbitrary hardlinks are still always refused. */
function recoverInitialization(path: string, options: OrganizationStoreOptions): void {
  const receiptPath = path + '.initialization.json';
  const receiptFile = plainFile(receiptPath);
  if (!receiptFile) return;
  if (receiptFile.size > 4096) incompatible('El recibo de inicialización de organización no es válido.');
  let receipt: InitializationReceipt;
  try { receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as InitializationReceipt; }
  // An arbitrary crash during receipt writing is deliberately fail-closed: no complete
  // record exists from which to infer ownership or a recovery operation. Keep all evidence.
  catch { return incompatible('El recibo de inicialización está incompleto. Se conservaron todos los archivos.'); }
  if (!receipt || receipt.format !== 'arconte-organization-initialization' || receipt.version !== 1 ||
      typeof receipt.temporaryName !== 'string' || !/^organization\.sqlite\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.new$/.test(receipt.temporaryName) ||
      typeof receipt.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(receipt.sha256)) incompatible('El recibo de inicialización de organización no es válido.');
  const temporary = join(dirname(path), receipt.temporaryName);
  assertPlainDirectory(dirname(path));
  // An initializing candidate is closed in DELETE mode. Extra sidecars are not ours to recover.
  for (const candidate of [path, temporary]) for (const suffix of companions) if (entry(candidate + suffix)) {
    incompatible('La inicialización de organización tiene archivos de transacción inesperados. Se conservaron.');
  }
  const destination = entry(path); const source = entry(temporary);
  const remove = options.removeInitializationFile ?? unlinkSync;
  if (!destination && source) {
    assertInitializationFile(temporary, receipt.sha256, 1);
    verifyCopy(temporary);
    linkSync(temporary, path); // Exclusive: refuses another writer's destination.
    assertInitializationFile(path, receipt.sha256, 2);
    assertInitializationFile(temporary, receipt.sha256, 2);
    if (!sameFile(path, temporary)) incompatible('La publicación de organización cambió durante la recuperación.');
    remove(temporary);
  } else if (destination && source) {
    assertInitializationFile(path, receipt.sha256, 2);
    assertInitializationFile(temporary, receipt.sha256, 2);
    if (!sameFile(path, temporary)) incompatible('El destino de organización no corresponde a su temporal.');
    // Exactly two aliases, both in this directory, and a verified receipt: remove only the recorded alias.
    verifyCopy(path, { alias: temporary, sha256: receipt.sha256 });
    remove(temporary);
  } else if (destination && !source) {
    assertInitializationFile(path, receipt.sha256, 1);
  } else incompatible('Faltan los archivos de inicialización de organización. Se conservó el recibo.');
  verifyCopy(path);
  remove(receiptPath);
}
/** Initial schema is built and committed privately, then published without replacing an existing file. */
function initialize(path: string, options: OrganizationStoreOptions): void {
  const temporary = `${path}.${randomUUID()}.new`;
  const handle = openSync(temporary, 'wx', 0o600);
  let temporaryIdentity: FileIdentity;
  try { temporaryIdentity = fstatSync(handle, { bigint: true }); } finally { closeSync(handle); }
  const receiptPath = path + '.initialization.json';
  const remove = options.removeInitializationFile ?? unlinkSync;
  let receiptIdentity: FileIdentity | undefined;
  let receiptDurable = false;
  let published = false;
  try {
    const database = new DatabaseSync(temporary);
    try {
      database.exec('PRAGMA trusted_schema = OFF; PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;');
      try { database.exec(schema(currentVersion)); database.exec(`PRAGMA application_id=${ORGANIZATION_APPLICATION_ID}; PRAGMA user_version=${currentVersion}; COMMIT;`); }
      catch (error) { try { database.exec('ROLLBACK'); } catch { /* Keep original initialization error. */ } throw error; }
      assertCompatibleOrganizationDatabase(database);
    } finally { database.close(); }
    const receipt: InitializationReceipt = { format: 'arconte-organization-initialization', version: 1,
      temporaryName: relative(dirname(path), temporary), sha256: hash(temporary) };
    const receiptHandle = openSync(receiptPath, 'wx', 0o600);
    try {
      receiptIdentity = fstatSync(receiptHandle, { bigint: true });
      (options.writeInitializationReceipt ?? writeFileSync)(receiptHandle, JSON.stringify(receipt) + '\n');
      (options.syncInitializationReceipt ?? fsyncSync)(receiptHandle);
      receiptDurable = true;
    } finally { closeSync(receiptHandle); }
    options.onInitializationPhase?.('prepared');
    inspectFiles(path);
    // Atomic, exclusive publication on the same volume. No replace-on-Windows rename.
    linkSync(temporary, path);
    published = true;
    options.onInitializationPhase?.('published');
    remove(temporary);
    options.onInitializationPhase?.('temporary-removed');
    remove(receiptPath);
  } catch (error) {
    // A durable receipt owns recovery after publication or interruption. Do not destroy its evidence.
    if (!receiptDurable && !published) {
      const retained: string[] = [];
      if (receiptIdentity) {
        try { removeOwnedInitializationFile(receiptPath, receiptIdentity, remove); } catch { retained.push(receiptPath); }
      }
      try { removeOwnedInitializationFile(temporary, temporaryIdentity, remove); } catch { retained.push(temporary); }
      if (retained.length) throw new Error(`La inicialización falló y no se pudieron retirar estos archivos de inicialización: ${retained.join(', ')}. Se conservaron para revisión.`, { cause: error });
    }
    throw error;
  }
}

/** Own database only; no migration of arconte.sqlite or ACP, and no automatic restoration of older data. */
export class OrganizationStore {
  readonly path: string;
  readonly database: DatabaseSync;
  private closed = false;
  constructor(dataRoot: string, options: OrganizationStoreOptions = {}) {
    if (!isAbsolute(dataRoot)) throw new OrganizationError('invalid-input', 'La carpeta de organización debe ser absoluta.');
    assertPlainDirectory(dataRoot);
    this.path = join(dataRoot, 'organization.sqlite');
    recoverInitialization(this.path, options);
    inspectFiles(this.path);
    if (existsSync(this.path)) verifyCopy(this.path); else initialize(this.path, options);
    inspectFiles(this.path);
    this.database = new DatabaseSync(this.path);
    try {
      this.database.exec('PRAGMA trusted_schema = OFF;');
      this.database.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
      if (assertCompatibleOrganizationDatabase(this.database) === 1) {
        this.transaction(() => {
          // Recheck after acquiring the writer lock in case another instance finished first.
          if (assertCompatibleOrganizationDatabase(this.database) === 1) migrateV1(this.database);
        });
      }
    } catch (error) { this.database.close(); this.closed = true; throw error; }
  }
  assertOpen(): void { if (this.closed) throw new OrganizationError('closed', 'La organización está cerrada.'); }
  transaction<T>(operation: () => T): T {
    this.assertOpen(); inspectFiles(this.path);
    this.database.exec('BEGIN IMMEDIATE');
    try { const value = operation(); this.database.exec('COMMIT'); return value; }
    catch (error) { try { this.database.exec('ROLLBACK'); } catch { /* Preserve the actual operation error. */ } throw error; }
  }
  close(): void { if (!this.closed) { this.database.close(); this.closed = true; } }
}
