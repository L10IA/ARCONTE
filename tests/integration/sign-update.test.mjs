import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUpdateKeys } from '../../build/update-keys.mjs';
import { createNotice, writeNotice } from '../../build/sign-update.mjs';
import { verifyUpdateNotice } from '../../packages/core/src/local-update-notice.ts';

const phrase = 'frase larga de prueba';

function candidate(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-firma-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const bytes = Buffer.from('instalador de prueba');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(join(root, 'ARCONTE-Setup-x64.exe'), bytes);
  const receipt = { installer: 'ARCONTE-Setup-x64.exe', version: '1.0.1', sha256: sha256.toUpperCase() };
  writeFileSync(join(root, 'installer-verification.json'), JSON.stringify(receipt));
  const keys = createUpdateKeys(join(root, 'claves'), { principal: phrase, reserva: phrase + ' 2' });
  return { root, bytes, sha256, receipt, keys, key: join(root, 'claves', 'principal.pem') };
}

test('Claves: crea dos parejas distintas, cifra las privadas y no reemplaza las que ya existen', t => {
  const h = candidate(t);
  assert.deepEqual(readdirSync(join(h.root, 'claves')).sort(), ['principal.pem', 'publicas.json', 'reserva.pem']);
  const stored = JSON.parse(readFileSync(join(h.root, 'claves', 'publicas.json'), 'utf8'));
  assert.deepEqual(stored, h.keys);
  assert.notEqual(stored.principal, stored.reserva);
  for (const name of ['principal', 'reserva']) {
    const text = readFileSync(join(h.root, 'claves', name + '.pem'), 'utf8');
    assert.ok(text.startsWith('-----BEGIN ENCRYPTED '));
    assert.throws(() => createPrivateKey(text));
    const opened = createPrivateKey({ key: text, passphrase: name === 'principal' ? phrase : phrase + ' 2' });
    assert.equal(createPublicKey(opened).export({ type: 'spki', format: 'pem' }), stored[name]);
  }
  const before = readFileSync(h.key, 'utf8');
  assert.throws(() => createUpdateKeys(join(h.root, 'claves'), { principal: phrase, reserva: phrase }), /ya existen/i);
  assert.equal(readFileSync(h.key, 'utf8'), before);
});

test('Claves: rechaza una frase corta sin dejar archivos', t => {
  const h = candidate(t);
  const folder = join(h.root, 'otras');
  assert.throws(() => createUpdateKeys(folder, { principal: 'corta', reserva: phrase }), /12/);
  assert.equal(existsSync(folder), false);
});

test('Firma: el aviso del instalador calificado lo acepta la aplicación anterior durante un año', t => {
  const h = candidate(t);
  const pins = [h.keys.principal, h.keys.reserva];
  const now = new Date(Date.now() - 1000);
  const notice = createNotice({ folder: h.root, keyFile: h.key, passphrase: phrase, pins, now });
  const path = writeNotice(h.root, notice);
  const read = verifyUpdateNotice(readFileSync(path), { currentVersion: '1.0.0', pinnedPublicKeys: pins });
  assert.equal(read.status, 'available');
  assert.equal(read.manifest.version, '1.0.1');
  assert.equal(read.manifest.artifactSha256, h.sha256);
  assert.equal(read.manifest.artifactSizeBytes, h.bytes.length);
  assert.equal(Date.parse(read.manifest.expiresAt) - now.getTime(), 365 * 86_400_000);
});

test('Firma: se niega con otro instalador, otra clave o una frase equivocada', t => {
  const h = candidate(t);
  const base = { folder: h.root, keyFile: h.key, passphrase: phrase, pins: [h.keys.principal, h.keys.reserva] };
  assert.throws(() => createNotice({ ...base, passphrase: 'otra frase larga' }), /frase/i);
  assert.throws(() => createNotice({ ...base, pins: [h.keys.reserva] }), /no está entre las claves/i);
  writeFileSync(join(h.root, 'ARCONTE-Setup-x64.exe'), 'otro contenido');
  assert.throws(() => createNotice(base), /huella/i);
});
