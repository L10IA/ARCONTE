import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { CodexPairing } from '../../packages/core/src/codex-pairing.ts';
import { readPossiblyEncryptedJsonFile, writePossiblyEncryptedJsonFile, type StoreSecretCipher } from '../../packages/storage/src/store-security.ts';

const account = 'a'.repeat(64);
const other = 'b'.repeat(64);
const rules = '# Estilo\n- Breve\n- Preciso\n\n<!-- gestión privada -->\n\n' +
  ['oculto', 'ejemplo.invalid'].join('@');

// A local lookup simulates opaque, authenticated ciphertext. No login, real profile,
// keychain, subprocess or provider request is involved in any case below.
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-synthetic-pair-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const data = join(root, 'data'), home = join(root, 'synthetic');
  mkdirSync(data);
  mkdirSync(home);
  const primary = join(home, 'AGENTS.md');
  const override = join(home, 'AGENTS.override.md');
  const store = join(data, 'codex-choice-v1.json');
  const records = new Map<string, string>();
  const cipher: StoreSecretCipher = {
    isAvailable: () => true,
    encrypt(value) {
      const handle = randomBytes(32);
      records.set(handle.toString('hex'), value);
      return handle;
    },
    decrypt(handle) {
      const plain = records.get(handle.toString('hex'));
      if (plain === undefined) throw new Error('Registro desconocido.');
      return plain;
    },
  };
  const pairing = new CodexPairing(data, cipher, home);
  return { root, data, home, primary, override, store, cipher, pairing };
}

test('Emparejar · selección explícita y orden estable, sin copiar reglas al espacio de sesión ni al almacén', t => {
  const { data, home, primary, override, store, cipher, pairing } = fixture(t);
  assert.equal(pairing.bind(), undefined);
  assert.throws(() => pairing.prepareLogin());
  assert.equal(pairing.inspect().source, null);
  writeFileSync(primary, rules);
  writeFileSync(override, ' \r\n');
  const v = pairing.inspect();
  assert.equal(v.source, 'AGENTS.md');
  assert.deepEqual(v.sections.map(s => s.text), ['# Estilo', '- Breve', '- Preciso', '']);
  assert.deepEqual(v.selected, []);
  assert.equal(v.sections[3]!.blocked, true);
  assert.doesNotMatch(JSON.stringify(v), /oculto|gestión privada/);
  const a = v.sections[1]!.id, b = v.sections[2]!.id;
  for (const ids of [[a, a], [v.sections[3]!.id], ['desconocido'], [other], Array(101).fill(a)]) {
    assert.throws(() => pairing.save(v.revision, ids));
  }
  assert.deepEqual(readdirSync(data), []);
  const saved = pairing.save(v.revision, [b, a]);
  assert.deepEqual(saved.selected, [a, b]);
  assert.equal(saved.saved, true);
  assert.equal(saved.connected, false);
  assert.throws(() => pairing.save(v.revision, []));
  assert.throws(() => pairing.bind());
  const ready = pairing.prepareLogin();
  assert.equal(dirname(ready.home), data);
  assert.deepEqual(readdirSync(ready.home), []);
  assert.throws(() => ready.complete('identidad inválida'));
  const done = pairing.prepareLogin().complete(account);
  assert.equal(done.connected, true);
  assert.doesNotMatch(JSON.stringify(done), /codex-session-|aaaaaaa/);
  const fresh = new CodexPairing(data, cipher, home);
  assert.deepEqual(fresh.inspect(), done);
  const binding = fresh.bind()!;
  assert.equal(binding.text, '- Breve\n\n- Preciso');
  assert.equal(binding.account, account);
  assert.equal(binding.home, ready.home);
  binding.verify();
  const { raw, wasEncrypted } = readPossiblyEncryptedJsonFile(store, { cipher });
  assert.equal(wasEncrypted, true);
  assert.doesNotMatch(raw, /Breve|Preciso|oculto|Estilo|gestión privada/);
  assert.doesNotMatch(readFileSync(store, 'utf8'), /aaaaaaa|Preciso|oculto|sourceHash|selected/);
  assert.equal(readFileSync(primary, 'utf8'), rules);
  assert.equal(readFileSync(override, 'utf8'), ' \r\n');
  assert.deepEqual(readdirSync(ready.home), []);
});

test('Emparejar · la prioridad del archivo y todo su contenido invalidan una aprobación anterior', t => {
  const { primary, override, pairing } = fixture(t);
  writeFileSync(primary, rules);
  const first = pairing.inspect();
  pairing.save(first.revision, [first.sections[1]!.id]);
  const staleLogin = pairing.prepareLogin();
  writeFileSync(override, rules); // same bytes, different authorized source
  assert.throws(() => staleLogin.complete(account));
  const next = pairing.inspect();
  assert.equal(next.source, 'AGENTS.override.md');
  assert.equal(next.changed, true);
  assert.equal(next.saved, false);
  assert.deepEqual(next.selected, []);
  assert.throws(() => pairing.prepareLogin());
  assert.throws(() => pairing.bind());
  pairing.save(next.revision, [next.sections[1]!.id]);
  pairing.prepareLogin().complete(account);
  const turn = pairing.bind()!;
  assert.equal(turn.text, '- Breve');
  writeFileSync(primary, 'Reglas sin prioridad');
  turn.verify();
  writeFileSync(override, rules + '\n\nOtro párrafo no seleccionado.');
  assert.throws(() => turn.verify());
  assert.throws(() => pairing.bind());
  const review = pairing.inspect();
  assert.equal(review.changed, true);
  assert.deepEqual(review.selected, []);
  pairing.save(review.revision, []);
  assert.equal(pairing.bind()?.text, '');
  assert.throws(() => turn.verify());
});

test('Emparejar · nuevas decisiones y otra cuenta dejan obsoletos el login y las consultas en curso', t => {
  const { primary, pairing } = fixture(t);
  writeFileSync(primary, 'Breve');
  const initial = pairing.inspect();
  const saved = pairing.save(initial.revision, []);
  const stale = pairing.prepareLogin();
  pairing.save(saved.revision, [initial.sections[0]!.id]);
  assert.throws(() => stale.complete(other));
  assert.equal(pairing.inspect().connected, false);
  const first = pairing.prepareLogin();
  const second = pairing.prepareLogin();
  first.complete(account);
  assert.throws(() => second.complete(other));
  const active = pairing.bind()!;
  assert.equal(active.account, account);
  pairing.prepareLogin().complete(other);
  assert.throws(() => active.verify());
  assert.equal(pairing.bind()?.account, other);
  const current = pairing.bind()!;
  pairing.save(pairing.inspect().revision, []);
  assert.throws(() => current.verify());
  assert.equal(pairing.bind()?.text, '');
});

test('Emparejar · bloquea entradas grandes, UTF-8 inválido y reglas ocultas antes de enlazar', t => {
  const { primary, pairing, store } = fixture(t);
  for (const bytes of [Buffer.from([0xff, 0xfe, 0x00]), Buffer.alloc(65537, 97), Buffer.from('<!-- sin cierre')]) {
    writeFileSync(primary, bytes);
    assert.throws(() => pairing.inspect());
    assert.throws(() => pairing.save('x', []));
  }
  writeFileSync(primary, 'párrafo\u202e');
  const view = pairing.inspect();
  assert.equal(view.sections[0]!.blocked, true);
  assert.throws(() => pairing.save(view.revision, [view.sections[0]!.id]));
  assert.equal(existsSync(store), false);
});

test('Emparejar · perfil vacío explícito y rechazo de instrucciones o config en el hogar aislado', t => {
  const { pairing } = fixture(t);
  const preview = pairing.inspect();
  assert.equal(preview.source, null);
  assert.deepEqual(preview.sections, []);
  pairing.save(preview.revision, []);
  const login = pairing.prepareLogin();
  const injected = join(login.home, 'AGENTS.md');
  writeFileSync(injected, '');
  assert.throws(() => login.complete(account));
  assert.throws(() => pairing.prepareLogin());
  rmSync(injected);
  pairing.prepareLogin().complete(account);
  assert.equal(pairing.bind()?.text, '');
  for (const file of ['AGENTS.md', 'AGENTS.override.md', 'config.toml']) {
    const turn = pairing.bind()!;
    const path = join(turn.home, file);
    writeFileSync(path, 'contenido ajeno');
    assert.throws(() => turn.verify());
    assert.throws(() => pairing.bind());
    assert.throws(() => pairing.prepareLogin());
    rmSync(path);
  }
});

test('Emparejar · rechaza enlaces de origen, almacén y carpeta privada sin seguirlos', t => {
  const { root, data, home, primary, override, store, cipher, pairing } = fixture(t);
  writeFileSync(primary, 'Origen');
  const alias = join(root, 'alias');
  symlinkSync(home, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => new CodexPairing(data, cipher, alias).inspect());
  linkSync(primary, override);
  assert.throws(() => pairing.inspect());
  rmSync(override);
  pairing.save(pairing.inspect().revision, []);
  const login = pairing.prepareLogin();
  login.complete(account);
  const turn = pairing.bind()!;
  const copy = join(root, 'vinculo.json');
  linkSync(store, copy);
  assert.throws(() => turn.verify());
  assert.throws(() => pairing.bind());
  rmSync(copy);
  renameSync(login.home, join(root, 'anterior'));
  symlinkSync(home, login.home, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => pairing.bind());
  assert.throws(() => pairing.prepareLogin());
  assert.throws(() => turn.verify());
  assert.equal(readFileSync(primary, 'utf8'), 'Origen');
});

test('Emparejar · el cifrado es obligatorio y los datos corruptos o incompatibles no se rescatan en claro', t => {
  const { data, home, store, pairing, cipher } = fixture(t);
  const denied = new CodexPairing(data, { ...cipher, isAvailable: () => false }, home);
  assert.throws(() => denied.save(denied.inspect().revision, []));
  assert.equal(existsSync(store), false);
  pairing.save(pairing.inspect().revision, []);
  pairing.prepareLogin().complete(account);
  const turn = pairing.bind()!;
  const { raw } = readPossiblyEncryptedJsonFile(store, { cipher });
  assert.throws(() => denied.inspect());
  assert.throws(() => denied.bind());
  for (const damaged of ['{', raw, '{"format":"arconte-encrypted-store","version":1,"encoding":"enc:v1","ciphertext":"eA=="}']) {
    writeFileSync(store, damaged);
    assert.throws(() => turn.verify());
    assert.throws(() => pairing.bind());
    assert.throws(() => pairing.prepareLogin());
    assert.equal(readFileSync(store, 'utf8'), damaged);
  }
  rmSync(store);
  const original = JSON.parse(raw);
  for (const override of [{ version: 2 }, { sourceHash: 2 }, { account: 'inválida' }, { home: '../fuera' },
    { selected: [null] }, { selected: [other] }]) {
    writePossiblyEncryptedJsonFile(store, { ...original, ...override }, { cipher, keepBackups: 0 });
    assert.throws(() => pairing.bind());
    assert.throws(() => turn.verify());
  }
});

test('Emparejar · una pérdida de cifrado durante la primera escritura jamás degrada a texto claro', t => {
  const { data, home, store, cipher } = fixture(t);
  let probes = 0;
  const unstable = new CodexPairing(data, { ...cipher, isAvailable: () => ++probes === 1 }, home);
  const preview = unstable.inspect();
  assert.throws(() => unstable.save(preview.revision, []));
  if (existsSync(store)) assert.equal(readPossiblyEncryptedJsonFile(store, { cipher }).wasEncrypted, true);
});

test('Emparejar · sustituir la carpeta por otra real de idéntica ruta revoca la revisión y el login en curso', t => {
  const { root, pairing } = fixture(t);
  pairing.save(pairing.inspect().revision, []);
  pairing.prepareLogin().complete(account);
  const pending = pairing.prepareLogin();
  const binding = pairing.bind()!;
  writeFileSync(join(pending.home, 'estado-sintetico.txt'), 'El cliente puede actualizar su estado.');
  binding.verify();
  renameSync(pending.home, join(root, 'carpeta-anterior'));
  mkdirSync(pending.home);
  assert.throws(() => binding.verify());
  assert.throws(() => pending.complete(other));
});

test('Emparejar · una sesión modificada exige renovar y no se reutiliza su configuración',t=>{
  const {pairing}=fixture(t);
  pairing.save(pairing.inspect().revision,[]);
  const login=pairing.prepareLogin();
  login.complete(account);
  const path=join(login.home,'config.toml');
  writeFileSync(path,'# prueba');
  assert.throws(()=>pairing.bind());
  const view=pairing.inspect();
  assert.equal(view.needsRenewal,true);
  assert.equal(view.connected,false);
  pairing.save(view.revision,[]);
  assert.throws(()=>pairing.bind());
  const fresh=pairing.prepareLogin();
  assert.notEqual(fresh.home,login.home);
  assert.equal(readFileSync(path,'utf8'),'# prueba');
  fresh.complete(account);
  assert.equal(pairing.bind()?.home,fresh.home);
});
