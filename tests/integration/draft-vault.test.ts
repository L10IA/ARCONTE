import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { draftVaultLimits } from '../../packages/contracts/src/draft-vault.ts';
import { DraftVault, DraftVaultError } from '../../packages/core/src/draft-vault.ts';

// Un cifrador reversible de prueba: basta para comprobar que nada llega al disco en claro.
const mask = (bytes: Buffer) => Buffer.from(bytes.map(byte => byte ^ 0x5a));
const cipher = {
  isAvailable: () => true,
  encrypt: (text: string) => mask(Buffer.from(text)),
  decrypt: (bytes: Buffer) => mask(bytes).toString(),
};

function profile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-borradores-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return { dir, path: join(dir, 'drafts-v1.json') };
}

test('Lo escrito vuelve tras reiniciar y no queda en claro en el disco', t => {
  const { dir, path } = profile(t);
  const vault = new DraftVault(dir, cipher);
  assert.deepEqual(vault.load(), { entries: [], kept: true });
  assert.deepEqual(vault.save([['chat', '"Un secreto a medio escribir"'], ['lienzo', '{"doc":"portada"}']]), { kept: true });
  assert.equal(vault.flush(), true);
  assert.doesNotMatch(readFileSync(path, 'utf8'), /secreto|portada/);

  const next = new DraftVault(dir, cipher);
  assert.deepEqual(next.load(), { entries: [['chat', '"Un secreto a medio escribir"'], ['lienzo', '{"doc":"portada"}']], kept: true });
});

test('Vaciar un texto lo retira también del disco', t => {
  const { dir } = profile(t);
  const vault = new DraftVault(dir, cipher);
  vault.save([['chat', '"hola"'], ['otro', '"sigue"']]);
  vault.flush();
  vault.save([['chat', null]]);
  vault.flush();
  assert.deepEqual(new DraftVault(dir, cipher).load().entries, [['otro', '"sigue"']]);
});

test('Varias pulsaciones seguidas producen una sola escritura y no esperan al cierre', async t => {
  const { dir, path } = profile(t);
  const vault = new DraftVault(dir, cipher, 40);
  for (const text of ['h', 'ho', 'hol', 'hola']) vault.save([['chat', JSON.stringify(text)]]);
  assert.equal(statSync(path, { throwIfNoEntry: false }), undefined);
  await new Promise(done => setTimeout(done, 200));
  const written = statSync(path, { bigint: true });
  assert.deepEqual(new DraftVault(dir, cipher).load().entries, [['chat', '"hola"']]);
  await new Promise(done => setTimeout(done, 120));
  assert.equal(statSync(path, { bigint: true }).mtimeNs, written.mtimeNs);
});

test('Sin cifrado disponible conserva la sesión en memoria, lo dice y nunca escribe en claro', t => {
  const { dir } = profile(t);
  const vault = new DraftVault(dir, { ...cipher, isAvailable: () => false });
  assert.deepEqual(vault.save([['chat', '"privado"']]), { kept: false });
  assert.equal(vault.flush(), false);
  assert.deepEqual(vault.load(), { entries: [['chat', '"privado"']], kept: false });
  assert.deepEqual(readdirSync(dir), []);
});

test('Un archivo que ya no se puede descifrar se aparta intacto y se sigue guardando', t => {
  const { dir, path } = profile(t);
  const first = new DraftVault(dir, cipher);
  first.save([['chat', '"con la clave anterior"']]);
  first.flush();
  const before = readFileSync(path);
  const changed = { ...cipher, decrypt(bytes: Buffer) {
    if (bytes.equals(Buffer.from(JSON.parse(before.toString()).ciphertext, 'base64'))) throw new Error('clave ajena');
    return cipher.decrypt(bytes);
  } };
  const vault = new DraftVault(dir, changed);
  assert.deepEqual(vault.load(), { entries: [], kept: true });
  vault.save([['chat', '"nuevo"']]);
  assert.equal(vault.flush(), true);
  assert.deepEqual(new DraftVault(dir, changed).load().entries, [['chat', '"nuevo"']]);
  const aside = readdirSync(dir).filter(name => name.includes('.corrupt-'));
  assert.equal(aside.length, 1);
  assert.deepEqual(readFileSync(join(dir, aside[0]!)), before);
});

test('Lo que no se pudo leer al arrancar no se pisa: se une a lo escrito después', t => {
  const { dir, path } = profile(t);
  const first = new DraftVault(dir, cipher);
  first.save([['norte', '"norte"'], ['sur', '"sur"'], ['este', '"este"']]);
  first.flush();
  const before = readFileSync(path);
  let ready = false;
  const vault = new DraftVault(dir, { ...cipher, isAvailable: () => ready });
  assert.deepEqual(vault.load(), { entries: [], kept: false });
  vault.save([['sur', '"sur nuevo"'], ['este', null], ['oeste', '"oeste"']]);
  assert.equal(vault.flush(), false);
  assert.deepEqual(readFileSync(path), before);
  ready = true;
  assert.equal(vault.flush(), true);
  assert.deepEqual(new DraftVault(dir, cipher).load().entries, [['norte', '"norte"'], ['sur', '"sur nuevo"'], ['oeste', '"oeste"']]);
});

test('Un archivo dañado se aparta sin borrarlo y se sigue guardando', t => {
  const { dir, path } = profile(t);
  writeFileSync(path, '{"format":"arconte-encr');
  const vault = new DraftVault(dir, cipher);
  assert.deepEqual(vault.load(), { entries: [], kept: true });
  vault.save([['chat', '"sigo"']]);
  assert.equal(vault.flush(), true);
  assert.deepEqual(new DraftVault(dir, cipher).load().entries, [['chat', '"sigo"']]);
  const aside = readdirSync(dir).filter(name => name.includes('.corrupt-'));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(join(dir, aside[0]!), 'utf8'), '{"format":"arconte-encr');
});

test('Si el disco falla conserva el texto y lo guarda en cuanto se puede', t => {
  const { dir } = profile(t);
  let broken = true;
  const vault = new DraftVault(dir, { ...cipher, encrypt(text) {
    if (broken) throw new Error('sin espacio');
    return cipher.encrypt(text);
  } });
  vault.save([['chat', '"no lo pierdas"']]);
  assert.equal(vault.flush(), false);
  assert.equal(vault.load().kept, false);
  broken = false;
  assert.equal(vault.flush(), true);
  assert.equal(vault.load().kept, true);
  assert.deepEqual(new DraftVault(dir, cipher).load().entries, [['chat', '"no lo pierdas"']]);
});

test('Tras un fallo del disco lo vuelve a intentar sin esperar a que se escriba más', async t => {
  const { dir } = profile(t);
  let broken = true;
  const vault = new DraftVault(dir, { ...cipher, encrypt(text) {
    if (broken) throw new Error('archivo ocupado');
    return cipher.encrypt(text);
  } }, 10);
  vault.save([['chat', '"último texto"']]);
  await new Promise(done => setTimeout(done, 40));
  assert.equal(vault.load().kept, false);
  broken = false;
  await new Promise(done => setTimeout(done, 250));
  assert.equal(vault.load().kept, true);
  assert.deepEqual(new DraftVault(dir, cipher).load().entries, [['chat', '"último texto"']]);
});

test('Rechaza cambios fuera de forma o de tamaño sin tocar lo ya guardado', t => {
  const { dir } = profile(t);
  const vault = new DraftVault(dir, cipher);
  vault.save([['chat', '"bueno"']]);
  const long = 'x'.repeat(draftVaultLimits.value + 1);
  for (const changes of [
    'chat', [['chat']], [['chat', 7]], [['', '"x"']], [['a\u0000b', '"x"']], [['chat', '\ud800']],
    [['x'.repeat(draftVaultLimits.key + 1), '"x"']], [['chat', '"cambia"'], ['otro', long]],
    Array.from({ length: draftVaultLimits.entries + 1 }, (_, i) => ['k' + i, '"x"']),
  ]) assert.throws(() => vault.save(changes as never), DraftVaultError);
  assert.deepEqual(vault.load().entries, [['chat', '"bueno"']]);
});

test('Al llenarse retira primero lo que lleva más tiempo sin tocarse', t => {
  const { dir } = profile(t);
  const vault = new DraftVault(dir, cipher);
  const text = JSON.stringify('x'.repeat(200_000));
  const count = Math.ceil(draftVaultLimits.total / text.length) + 2;
  vault.save([['viejo', '"viejo"'], ['reciente', '"r"']]);
  for (let i = 0; i < count; i++) {
    vault.save([['grande-' + i, text]]);
    vault.save([['reciente', JSON.stringify('r' + i)]]);
  }
  const { entries } = vault.load();
  const keys = entries.map(([key]) => key);
  assert.ok(entries.reduce((n, [key, value]) => n + key.length + value.length, 0) <= draftVaultLimits.total);
  assert.ok(!keys.includes('viejo'));
  assert.ok(!keys.includes('grande-0'));
  assert.ok(keys.includes('reciente'));
  assert.ok(keys.includes('grande-' + (count - 1)));
  assert.equal(vault.flush(), true);
  assert.deepEqual(new DraftVault(dir, cipher).load().entries, entries);
});
