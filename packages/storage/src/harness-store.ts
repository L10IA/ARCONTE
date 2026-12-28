import { execFileSync } from 'node:child_process';
import { linkSync, lstatSync, mkdtempSync, realpathSync, rmdirSync, statfsSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ARCONTE_APPLICATION_ID, transaction } from './migrations/index.ts';
import { openVerifiedDatabase, reachedThroughNoLink } from './open-database.ts';
import type { LeaseProof, LeaseRequest, WorkspaceLease } from '../../contracts/src/work-queue.ts';

const tables = [
  'CREATE TABLE task_specs (taskId TEXT PRIMARY KEY, spec TEXT NOT NULL) STRICT',
  'CREATE TABLE run_checkpoints (runId TEXT PRIMARY KEY, checkpoint TEXT NOT NULL) STRICT',
  'CREATE TABLE run_controls (runId TEXT PRIMARY KEY, controls TEXT NOT NULL) STRICT',
  'CREATE TABLE pending_bindings (runId TEXT PRIMARY KEY, nativeSessionId TEXT NOT NULL UNIQUE) STRICT',
  'CREATE TABLE run_operations (runId TEXT NOT NULL, operationKey TEXT NOT NULL, payloadSha256 TEXT NOT NULL, turnIndex INTEGER NOT NULL, repairCycle INTEGER NOT NULL, completed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(runId, operationKey)) STRICT',
  'CREATE TABLE evidences (runId TEXT NOT NULL, caseId TEXT NOT NULL, executor TEXT NOT NULL, status TEXT NOT NULL, examinedVersion TEXT NOT NULL, sourceSha256 TEXT NOT NULL, sourceRelativePath TEXT, stale INTEGER NOT NULL, PRIMARY KEY(runId, caseId)) STRICT',
  'CREATE TABLE workspace_leases (fencingToken INTEGER PRIMARY KEY AUTOINCREMENT, workspaceId TEXT NOT NULL, projectRoot TEXT NOT NULL, runId TEXT NOT NULL, agentId TEXT NOT NULL, nativeSessionId TEXT, expiresAt INTEGER NOT NULL, heavy INTEGER NOT NULL, baseSha256 TEXT, baseVersion TEXT, stale INTEGER NOT NULL, released INTEGER NOT NULL) STRICT',
  'CREATE INDEX leases_by_run ON workspace_leases(runId, fencingToken DESC)',
  'CREATE INDEX leases_by_expiry ON workspace_leases(released, expiresAt)',
];
const expectedSchema = [...tables].sort().join('\n');

function hasUncOrNtPrefix(path: string): boolean {
  return /^[/\\]{2}|^[/\\](?:\?\?|device)(?:[/\\]|$)/i.test(path.trim());
}

function buildCleanPowerShellEnv(system: string): Record<string, string> {
  const env: Record<string, string> = {
    SystemRoot: system,
    WINDIR: system,
    COMSPEC: join(system, 'System32', 'cmd.exe'),
    PATH: `${join(system, 'System32')};${join(system, 'System32', 'WindowsPowerShell', 'v1.0')}`,
  };
  if (process.env.TEMP && !hasUncOrNtPrefix(process.env.TEMP)) env.TEMP = process.env.TEMP;
  if (process.env.TMP && !hasUncOrNtPrefix(process.env.TMP)) env.TMP = process.env.TMP;
  return env;
}

function resolveValidatedSystemRoot(): string {
  const rawSystem = process.env.SystemRoot ?? 'C:\\Windows';
  if (
    !isAbsolute(rawSystem) ||
    hasUncOrNtPrefix(rawSystem) ||
    !/^[A-Z]:\\$/i.test(parse(rawSystem).root) ||
    !reachedThroughNoLink(rawSystem)
  ) {
    throw new Error('Invalid SystemRoot for local storage verification');
  }
  return resolve(rawSystem);
}

export function harnessDatabasePath(taskDatabasePath: string): string {
  if (taskDatabasePath === ':memory:') return ':memory:';
  if (hasUncOrNtPrefix(taskDatabasePath)) throw new Error('Harness WAL requires local storage');
  return join(dirname(resolve(taskDatabasePath)), 'harness-v1.sqlite');
}

function requireLocalStorage(path: string): void {
  if (!isAbsolute(path) || hasUncOrNtPrefix(path)) throw new Error('Harness WAL requires local storage');
  if (process.platform === 'win32') {
    const drive = parse(path).root;
    if (!/^[A-Z]:\\$/i.test(drive)) throw new Error('Unsupported local drive');
    // The OS boot volume is necessarily local. Other drive letters can be mapped to shares.
    const system = resolveValidatedSystemRoot();
    if (parse(system).root.toUpperCase() !== drive.toUpperCase()) {
      const shell = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const kind = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command',
        "[IO.DriveInfo]::new('" + drive[0] + ":').DriveType.ToString()"],
      { env: buildCleanPowerShellEnv(system), windowsHide: true, timeout: 5000, encoding: 'utf8' }).trim();
      if (kind !== 'Fixed' && kind !== 'Ram') throw new Error('Harness WAL requires a fixed local drive');
    }
  } else if (process.platform === 'linux') {
    const local = [0xef53, 0x01021994, 0x794c7630, 0x58465342, 0x9123683e, 0x2fc12fc1, 0xf2f52010];
    if (!local.includes(statfsSync(dirname(path)).type >>> 0)) throw new Error('Harness WAL requires a verified local filesystem');
  } else {
    throw new Error('Local WAL storage has not been verified for this platform');
  }
}

function verifySchema(db: DatabaseSync): void {
  const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite~_%' ESCAPE '~' ORDER BY sql")
    .all().map(row => row.sql).join('\n');
  if (db.prepare('PRAGMA application_id').get()?.application_id !== ARCONTE_APPLICATION_ID ||
      db.prepare('PRAGMA user_version').get()?.user_version !== 1 || sql !== expectedSchema) {
    throw new Error('incompatible harness database');
  }
}

export function openHarnessDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') requireLocalStorage(path);
  const db = openVerifiedDatabase(path, verifySchema, true);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
    // Initialize under the writer lock; another process may have created the schema meanwhile.
    transaction(db, () => {
      if (!db.prepare('SELECT name FROM sqlite_schema LIMIT 1').get() &&
          db.prepare('PRAGMA application_id').get()?.application_id === 0 &&
          db.prepare('PRAGMA user_version').get()?.user_version === 0) {
        db.exec(tables.join(';') + '; PRAGMA user_version=1; PRAGMA application_id=' + ARCONTE_APPLICATION_ID);
      }
      verifySchema(db);
    });
    const journal = db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode;
    if (path !== ':memory:' && journal !== 'wal') throw new Error('Harness database requires WAL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function normRoot(path: string) {
  if (!isAbsolute(path) || hasUncOrNtPrefix(path) || /[\0\r\n]/.test(path)) throw new Error('invalid lease project root');
  if (!reachedThroughNoLink(path)) throw new Error('invalid lease project root');
  const root = realpathSync.native(path);
  if (!lstatSync(root).isDirectory()) throw new Error('lease project root is not a directory');
  return process.platform === 'win32' ? root.toLowerCase() : root;
}

/** Materialize a self-contained snapshot from SQLite's read transaction, including the committed WAL. */
export function backupHarnessDatabase(source: string, destination: string): void {
  requireLocalStorage(source);
  requireLocalStorage(destination);
  if (!isAbsolute(destination) || !reachedThroughNoLink(dirname(destination)) || source === ':memory:' ||
      !lstatSync(source, { throwIfNoEntry: false })?.isFile()) throw new Error('invalid harness backup location');
  if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error('harness backup already exists');
  const db = openHarnessDatabase(source);
  try {
    const temp = mkdtempSync(join(dirname(destination), '.harness-backup-'));
    const image = join(temp, 'snapshot.sqlite');
    try {
      db.prepare('VACUUM INTO ?').run(image);
      const verify = new DatabaseSync(image, { readOnly: true });
      try {
        verify.exec('PRAGMA trusted_schema = OFF;');
        verifySchema(verify);
        if (verify.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('invalid harness backup');
      } finally { verify.close(); }
      // Atomic publication without replacing an existing backup, even if another worker won the race.
      linkSync(image, destination);
    } finally {
      for (const suffix of ['', '-shm', '-wal', '-journal']) {
        if (lstatSync(image + suffix, { throwIfNoEntry: false })) unlinkSync(image + suffix);
      }
      rmdirSync(temp);
    }
  } finally { db.close(); }
}

/** Reserve all source writers together. Readers can still VACUUM committed pages, including the WAL. */
export function snapshotContinuityDatabases(
  sourceDir: string, outputDir: string, names: readonly string[], collectFiles: () => void,
): void {
  const lock = new DatabaseSync(':memory:');
  try {
    lock.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF');
    names.forEach((name, index) => lock.prepare('ATTACH DATABASE ? AS db' + index).run(join(sourceDir, name)));
    lock.exec('BEGIN IMMEDIATE');
    for (const name of names) {
      const db = new DatabaseSync(join(sourceDir, name), { readOnly: true });
      try {
        db.exec('PRAGMA trusted_schema=OFF');
        if (name === 'harness-v1.sqlite') verifySchema(db);
        db.prepare('VACUUM INTO ?').run(join(outputDir, name));
      } finally { db.close(); }
    }
    collectFiles();
    lock.exec('COMMIT');
  } finally { lock.close(); }
}

/** Called on a private restore image before it is made visible to any worker. */
export function retireRestoredLeases(image: string, currentSnapshot: string): void {
  let floor = Date.now();
  if (lstatSync(currentSnapshot, { throwIfNoEntry: false })) {
    const old = new DatabaseSync(currentSnapshot, { readOnly: true });
    try {
      old.exec('PRAGMA trusted_schema = OFF;');
      verifySchema(old);
      floor = Math.max(floor, Number(old.prepare("SELECT seq FROM sqlite_sequence WHERE name='workspace_leases'").get()?.seq ?? 0));
    } finally { old.close(); }
  }
  const db = new DatabaseSync(image);
  try {
    db.exec('PRAGMA trusted_schema = OFF;');
    verifySchema(db);
    transaction(db, () => {
      db.exec('UPDATE workspace_leases SET released=1, stale=1 WHERE released=0');
      if (!db.prepare("SELECT 1 FROM sqlite_sequence WHERE name='workspace_leases'").get()) {
        db.prepare("INSERT INTO sqlite_sequence(name, seq) VALUES ('workspace_leases', ?)").run(floor);
      } else {
        db.prepare("UPDATE sqlite_sequence SET seq=max(seq, ?) WHERE name='workspace_leases'").run(floor);
      }
    });
  } finally { db.close(); }
}

function boundedId(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !/[\x00-\x1f]/.test(value);
}

function expires(now: number, ttlMs: number) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || !Number.isSafeInteger(now + ttlMs)) throw new Error('invalid lease TTL');
  return now + ttlMs;
}

function leaseFromRow(row: Record<string, unknown>): WorkspaceLease {
  return {
    workspaceId: String(row.workspaceId), runId: String(row.runId), agentId: String(row.agentId),
    projectRoot: String(row.projectRoot), fencingToken: Number(row.fencingToken), expiresAt: Number(row.expiresAt),
    nativeSessionId: row.nativeSessionId === null ? null : String(row.nativeSessionId),
    heavy: !!row.heavy, stale: !!row.stale, baseSha256: row.baseSha256 === null ? null : String(row.baseSha256),
    baseVersion: row.baseVersion === null ? null : String(row.baseVersion),
  };
}

export function getLease(db: DatabaseSync, token: number): WorkspaceLease {
  const row = db.prepare('SELECT * FROM workspace_leases WHERE fencingToken=?').get(token);
  if (!row) throw new Error('unknown fencing token');
  return leaseFromRow(row);
}

// All lease functions run inside their caller's BEGIN IMMEDIATE transaction.
export function requireLease(db: DatabaseSync, proof: LeaseProof, now: number): WorkspaceLease {
  if (!proof || !Number.isSafeInteger(proof.fencingToken)) throw new Error('invalid lease fencing token');
  const row = db.prepare('SELECT * FROM workspace_leases WHERE fencingToken=? AND workspaceId=? AND runId=? AND agentId=? AND released=0 AND expiresAt>?')
    .get(proof.fencingToken, proof.workspaceId, proof.runId, proof.agentId, now);
  if (!row) throw new Error('stale lease fencing token');
  return leaseFromRow(row);
}

export function acquireLease(db: DatabaseSync, req: LeaseRequest, now: number, maxHeavy: number): WorkspaceLease {
  return claimLease(db, req, now, maxHeavy, normRoot(req.projectRoot), false);
}

/** Observe the original run after a crash, even if the authorized folder has since been moved or deleted.
 * Mark this lease stale from birth so it cannot dispatch a new effect, verify evidence, or resume execution. */
export function acquireObservationLease(db: DatabaseSync, runId: string, ttlMs: number, nativeSessionId: string | null,
  now: number): WorkspaceLease {
  const previous = db.prepare('SELECT * FROM workspace_leases WHERE runId=? ORDER BY fencingToken DESC LIMIT 1').get(runId);
  if (!previous) throw new Error('no lease to reconcile');
  const { workspaceId, projectRoot, agentId } = leaseFromRow(previous);
  const request = { runId, workspaceId, projectRoot, agentId, ttlMs, ...(nativeSessionId && { nativeSessionId }) };
  return claimLease(db, request, now, 0, projectRoot, true);
}

function claimLease(db: DatabaseSync, req: LeaseRequest, now: number, maxHeavy: number, projectRoot: string, stale: boolean): WorkspaceLease {
  if (![req.workspaceId, req.runId, req.agentId].every(boundedId) ||
      (req.nativeSessionId !== undefined && !boundedId(req.nativeSessionId)) ||
      (req.baseVersion !== undefined && !boundedId(req.baseVersion)) ||
      (req.baseSha256 !== undefined && !/^[a-f0-9]{64}$/.test(req.baseSha256)) ||
      (req.heavy !== undefined && typeof req.heavy !== 'boolean')) throw new Error('invalid lease request');
  const pending = db.prepare('SELECT nativeSessionId FROM pending_bindings WHERE runId=?').get(req.runId);
  if (pending && req.nativeSessionId && pending.nativeSessionId !== req.nativeSessionId) throw new Error('run has a pending session binding');
  const native = req.nativeSessionId ?? (pending ? String(pending.nativeSessionId) : null);
  if (native && db.prepare('SELECT 1 FROM pending_bindings WHERE nativeSessionId=? AND runId<>?').get(native, req.runId)) {
    throw new Error('native session binding pending reconciliation');
  }
  const blocked = db.prepare('SELECT 1 FROM workspace_leases WHERE released=0 AND expiresAt>? AND (workspaceId=? OR projectRoot=? OR nativeSessionId=? OR runId=?)')
    .get(now, req.workspaceId, projectRoot, native, req.runId);
  if (blocked) throw new Error('workspace or native session already leased');
  if (req.heavy && Number(db.prepare('SELECT count(*) AS n FROM workspace_leases WHERE released=0 AND heavy=1 AND expiresAt>?').get(now)?.n) >= maxHeavy) {
    throw new Error('heavy job budget exhausted');
  }
  const result = db.prepare('INSERT INTO workspace_leases(workspaceId, projectRoot, runId, agentId, nativeSessionId, expiresAt, heavy, baseSha256, baseVersion, stale, released) VALUES (?,?,?,?,?,?,?,?,?,?,0)')
    .run(req.workspaceId, projectRoot, req.runId, req.agentId, native, expires(now, req.ttlMs), req.heavy ? 1 : 0, req.baseSha256 ?? null, req.baseVersion ?? null, stale ? 1 : 0);
  return getLease(db, Number(result.lastInsertRowid));
}

export function renewLease(db: DatabaseSync, proof: LeaseProof, ttlMs: number, now: number): WorkspaceLease {
  requireLease(db, proof, now);
  const result = db.prepare('INSERT INTO workspace_leases(workspaceId,projectRoot,runId,agentId,nativeSessionId,expiresAt,heavy,baseSha256,baseVersion,stale,released) SELECT workspaceId,projectRoot,runId,agentId,nativeSessionId,?,heavy,baseSha256,baseVersion,stale,0 FROM workspace_leases WHERE fencingToken=?')
    .run(expires(now, ttlMs), proof.fencingToken);
  db.prepare('UPDATE workspace_leases SET released=1 WHERE fencingToken=?').run(proof.fencingToken);
  return getLease(db, Number(result.lastInsertRowid));
}

export function releaseLease(db: DatabaseSync, proof: LeaseProof, now: number): void {
  requireLease(db, proof, now);
  db.prepare('UPDATE workspace_leases SET released=1 WHERE fencingToken=?').run(proof.fencingToken);
}

export function checkLeaseBaseline(db: DatabaseSync, proof: LeaseProof, sha256: string, now: number, version?: string): WorkspaceLease {
  requireLease(db, proof, now);
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('invalid source SHA-256');
  if (version !== undefined && !boundedId(version)) throw new Error('invalid source version');
  db.prepare('UPDATE workspace_leases SET stale=1 WHERE fencingToken=? AND (baseSha256<>? OR baseVersion<>?)')
    .run(proof.fencingToken, sha256, version ?? null);
  const lease = getLease(db, proof.fencingToken);
  if (lease.stale) db.prepare('UPDATE evidences SET stale=1 WHERE runId=?').run(proof.runId);
  return lease;
}
