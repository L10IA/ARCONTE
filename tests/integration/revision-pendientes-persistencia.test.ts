import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';
import { writePossiblyEncryptedJsonFile, writePossiblyEncryptedJsonFileAsync } from '../../packages/storage/src/store-security.ts';

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Cifrador de prueba: invierte el texto. Solo importa distinguir claro de cifrado.
const cipher = {
  isAvailable: () => true,
  encrypt: (text: string) => Buffer.from([...text].reverse().join(''), 'utf8'),
  decrypt: (blob: Buffer) => [...blob.toString('utf8')].reverse().join(''),
};
const unavailable = { ...cipher, isAvailable: () => false };
const MARK = 'valor-de-prueba-' + 'R7q';

test('B6: sin cifrador no se reescribe en claro un almacén que estaba cifrado', t => {
  const dir = tempDir(t, 'arconte-pend-store-');
  const file = join(dir, 'almacen.json');
  writePossiblyEncryptedJsonFile(file, { dato: MARK }, { cipher });
  const before = readFileSync(file, 'utf8');
  assert.ok(!before.includes(MARK), 'el almacén quedó cifrado');

  assert.throws(() => writePossiblyEncryptedJsonFile(file, { dato: MARK + '-2' }, { cipher: unavailable }), /cifra/i);
  assert.throws(() => writePossiblyEncryptedJsonFile(file, { dato: MARK + '-3' }), /cifra/i);
  assert.equal(readFileSync(file, 'utf8'), before, 'el archivo cifrado no cambió');
  for (const name of readdirSync(dir)) {
    assert.ok(!readFileSync(join(dir, name), 'utf8').includes(MARK), `${name} no contiene el valor en claro`);
  }
});

test('B6: al cifrar un almacén que estaba en claro se retiran sus copias .bak en claro', t => {
  const dir = tempDir(t, 'arconte-pend-store-');
  const file = join(dir, 'almacen.json');
  writePossiblyEncryptedJsonFile(file, { dato: MARK, n: 1 });
  writePossiblyEncryptedJsonFile(file, { dato: MARK, n: 2 });
  assert.ok(readdirSync(dir).some(name => name.includes('.bak-')), 'hay copias en claro antes de migrar');
  const unreadable = join(dir, 'almacen.json.bak-ilegible');
  const future = join(dir, 'almacen.json.bak-version-desconocida');
  writeFileSync(unreadable, '{"truncado":');
  writeFileSync(future, JSON.stringify({ format: 'arconte-encrypted-store', version: 2, encoding: 'enc:v2' }));

  writePossiblyEncryptedJsonFile(file, { dato: MARK, n: 3 }, { cipher });
  assert.equal(readFileSync(unreadable, 'utf8'), '{"truncado":');
  assert.equal(JSON.parse(readFileSync(future, 'utf8')).version, 2);
  for (const name of readdirSync(dir)) {
    assert.ok(!readFileSync(join(dir, name), 'utf8').includes(MARK), `${name} no debe conservar el valor en claro`);
  }
  // Un almacén que sigue en claro (sin cifrador) conserva su rotación normal.
  const plain = join(dir, 'otro.json');
  writePossiblyEncryptedJsonFile(plain, { n: 1 });
  writePossiblyEncryptedJsonFile(plain, { n: 2 });
  assert.ok(readdirSync(dir).some(name => name.startsWith('otro.json.bak-')));
});

test('P1-5: el guardado sin rotación lee solo el prefijo del sobre habitual y decide el cifrado una vez', t => {
  const file = join(tempDir(t, 'arconte-pend-cabecera-'), 'almacen.json');
  const simpleCipher = { ...cipher, encrypt: (text: string) => Buffer.from(text, 'utf8') };
  const state = { dato: 'x'.repeat(2 * 1024 * 1024) };
  writePossiblyEncryptedJsonFile(file, state, { cipher: simpleCipher, keepBackups: 0 });
  const read = fs.readSync;
  const requested: number[] = [];
  let prefixReadBytes = 0;
  let backupReadBytes = 0;
  const previousSize = fs.statSync(file).size;
  let queries = 0;
  fs.readSync = (fd, buffer, offsetOrOptions?: number | fs.ReadOptions, length?: number, position?: fs.ReadPosition | null) => {
    if (typeof offsetOrOptions === 'number' && length !== undefined) {
      requested.push(length);
      return read(fd, buffer, offsetOrOptions, length, position ?? null);
    }
    const options = typeof offsetOrOptions === 'object' ? offsetOrOptions : undefined;
    requested.push(options?.length ?? buffer.byteLength);
    return read(fd, buffer, options);
  };
  syncBuiltinESMExports();
  try {
    writePossiblyEncryptedJsonFile(file, state, {
      keepBackups: 0,
      cipher: { ...simpleCipher, isAvailable: () => ++queries === 1 },
    });
    prefixReadBytes = requested.reduce((sum, size) => sum + size, 0);
    requested.length = 0;
    writePossiblyEncryptedJsonFile(file, state, { cipher: simpleCipher });
    backupReadBytes = requested.reduce((sum, size) => sum + size, 0);
  } finally {
    fs.readSync = read;
    syncBuiltinESMExports();
  }
  assert.equal(queries, 1);
  assert.ok(prefixReadBytes > 0 && prefixReadBytes < 128);
  assert.equal(backupReadBytes, previousSize, 'la clasificación y la rotación reutilizan los mismos bytes');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).encoding, 'enc:v1');
});

test('P1-5: un sobre antiguo con orden distinto tampoco puede pasar a texto claro', async t => {
  const file = join(tempDir(t, 'arconte-pend-legado-'), 'almacen.json');
  writePossiblyEncryptedJsonFile(file, { dato: MARK }, { cipher });
  const { format, version, encoding, ciphertext } = JSON.parse(readFileSync(file, 'utf8'));
  const oldEnvelope = JSON.stringify({ ciphertext, encoding, version, format });
  writeFileSync(file, oldEnvelope);
  await assert.rejects(writePossiblyEncryptedJsonFileAsync(file, { dato: MARK }, { cipher: unavailable, keepBackups: 0 }), /cifra/i);
  assert.equal(readFileSync(file, 'utf8'), oldEnvelope);
});

test('P1-5: un reintento en claro no sobrescribe el cifrado confirmado por otro guardado', async t => {
  const dir = tempDir(t, 'arconte-pend-reintento-');
  const file = join(dir, 'almacen.json');
  writePossiblyEncryptedJsonFile(file, { dato: MARK });
  let attempts = 0;
  const pending = writePossiblyEncryptedJsonFileAsync(file, { dato: MARK }, {
    retryDelayMs: 1,
    replaceFile: (source, target) => {
      if (++attempts === 1) throw Object.assign(new Error('ocupado'), { code: 'EBUSY' });
      renameSync(source, target);
    },
  });
  writePossiblyEncryptedJsonFile(file, { dato: MARK }, { cipher });
  await assert.rejects(pending, { code: 'ERR_FILE_CHANGED' });
  assert.equal(attempts, 1);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).encoding, 'enc:v1');
  assert.equal(readdirSync(dir).some(name => name.endsWith('.tmp')), false);
});

test('B10: un manifiesto de respaldo sin createdAt no rompe el listado', async t => {
  const dataRoot = tempDir(t, 'arconte-pend-backup-');
  const service = new ContinuityBackupService(dataRoot, '0.1.17');
  const good = join(dataRoot, 'backups', 'bueno');
  const bad = join(dataRoot, 'backups', 'manual');
  mkdirSync(good, { recursive: true });
  mkdirSync(bad, { recursive: true });
  writeFileSync(join(good, 'manifest.json'), JSON.stringify({ schemaVersion: 2, createdAt: '2026-12-01T00:00:00.000Z', files: [] }));
  writeFileSync(join(bad, 'manifest.json'), JSON.stringify({ schemaVersion: 2, files: [] }));
  const snapshot = await service.getSnapshot();
  assert.deepEqual(snapshot.backups.map(b => b.createdAt), ['2026-12-01T00:00:00.000Z']);
});
