// Generate the synthetic, unmarked database for windows-startup-copy-pending.ps1.
// Usage: node tests/installer/make-startup-fixture.mjs <new database path>
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initialSchema } from '../../packages/storage/src/migrations/index.ts';

if (!process.argv[2]) throw new Error('Supply a new synthetic database path');
const path = resolve(process.argv[2]);
for (const suffix of ['', '-wal', '-shm', '-journal']) {
  if (existsSync(path + suffix)) throw new Error('Fixture destination is occupied');
}
const database = new DatabaseSync(path);
try {
  database.exec(`PRAGMA journal_mode = WAL; ${initialSchema}
    INSERT INTO tasks VALUES ('fixture-1', 'Tarea sintetica de laboratorio', 'local', '2026-11-12T00:00:00.000Z');`);
} finally { database.close(); }
const bytes = readFileSync(path);
console.log(JSON.stringify({ path, bytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex').toUpperCase(),
  userVersion: bytes.readUInt32BE(60), applicationId: bytes.readUInt32BE(68) }));
