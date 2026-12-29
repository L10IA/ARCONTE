import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { UpdateManifestPayload } from '../../packages/contracts/src/updater.ts';
import { inspectLocalUpdate, verifyUpdateNotice } from '../../packages/core/src/local-update-notice.ts';
import { signUpdateManifest } from '../../packages/core/src/verified-updater-service.ts';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';

function pair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function fixture(t: TestContext) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-update-notice-'));
  t.after(() => rmSync(dataRoot, { force: true, recursive: true, maxRetries: 3 }));
  const updates = join(dataRoot, 'updates');
  const path = join(updates, 'latest.json');
  const { publicKey, privateKey } = pair();
  const options = { dataRoot, currentVersion: '1.9.9', pinnedPublicKeys: [publicKey] };
  const now = Date.now();
  const sign = (overrides: Partial<UpdateManifestPayload> = {}) => signUpdateManifest({
    version: '1.10.0',
    publishedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    artifactName: 'ARCONTE-Setup-x64.exe',
    artifactSha256: 'ab'.repeat(32),
    artifactSizeBytes: 100,
    channel: 'stable',
    releaseNotes: 'Versión nueva: "Avisos" y rutas C:\\ejemplo. No mostrar en la barra.',
    ...overrides,
  }, privateKey);
  const inspect = (content: string | Buffer) => {
    mkdirSync(updates, { recursive: true });
    writeFileSync(path, content);
    return inspectLocalUpdate(options);
  };
  return { dataRoot, updates, path, options, sign, inspect, now };
}

test('X-2: sin ancla de distribución no se consulta el perfil ni se aceptan claves externas', () => {
  assert.deepEqual(inspectLocalUpdate({
    get dataRoot(): string { throw new Error('No debe consultar la ruta'); },
    currentVersion: '1.0.0',
    pinnedPublicKeys: [],
  }), { status: 'unconfigured' });
});

test('X-2: faltar el aviso no crea directorios de datos, preparación ni descarga', t => {
  const h = fixture(t);
  assert.deepEqual(inspectLocalUpdate(h.options), { status: 'missing' });
  assert.deepEqual(inspectLocalUpdate({ ...h.options, dataRoot: join(h.dataRoot, 'new') }), { status: 'missing' });
  assert.deepEqual(readdirSync(h.dataRoot), []);
});

test('X-2: anuncia una estable superior por versión numérica y solo entrega metadatos firmados', t => {
  const h = fixture(t);
  const manifest = h.sign();
  const text = JSON.stringify(manifest, null, 2);
  const expected = {
    status: 'available', version: manifest.version, sha256: manifest.artifactSha256, expiresAt: manifest.expiresAt,
  };
  assert.deepEqual(h.inspect(text), expected);
  assert.deepEqual(inspectLocalUpdate({ ...h.options, currentVersion: '1.10.0-rc.2' }), expected);
  assert.deepEqual(readdirSync(h.dataRoot), ['updates']);
  assert.deepEqual(readdirSync(h.updates), ['latest.json']);
  assert.equal(readFileSync(h.path, 'utf8'), text);
  assert.equal(existsSync(join(h.updates, manifest.artifactName)), false);
});

test('X-2: el mismo número u otro anterior requieren igualmente una firma válida', t => {
  const h = fixture(t);
  for (const version of ['1.9.9', '1.8.0']) {
    assert.deepEqual(h.inspect(JSON.stringify(h.sign({ version }))), { status: 'not-newer' });
    assert.deepEqual(h.inspect(JSON.stringify({ ...h.sign(), version })), { status: 'invalid' });
  }
});

test('X-2: rechaza otro firmante, firma, huella, notas, clave o campo de entrega adulterado', t => {
  const h = fixture(t);
  const signed = h.sign();
  h.inspect(JSON.stringify(signed));
  for (const key of [pair().publicKey, pair().privateKey, '', 'bad']) {
    assert.deepEqual(inspectLocalUpdate({ ...h.options, pinnedPublicKeys: [key] }), { status: 'invalid' });
  }
  for (const change of [
    { signatureBase64: 'A'.repeat(88) }, { signatureBase64: signed.signatureBase64 + ' ' },
    { artifactSha256: 'cd'.repeat(32) }, { releaseNotes: 'otras notas' }, { artifactSizeBytes: 101 },
    { trustedKey: h.options.pinnedPublicKeys[0]! }, { url: 'file:///somewhere' },
  ]) assert.deepEqual(h.inspect(JSON.stringify({ ...signed, ...change })), { status: 'invalid' });
});

test('X-2: ni canal alterno, ni ejecutable distinto, ni versión preliminar, futura o caducada', t => {
  const h = fixture(t);
  const changes: Partial<UpdateManifestPayload>[] = [
    { channel: 'offline' }, { channel: 'rc' }, { channel: 'beta' }, { channel: 'canary' },
    { artifactName: 'ARCONTE.exe' }, { artifactName: 'ARCONTE-Setup-arm64.exe' },
    { version: '2.0.0-rc.1' }, { version: '2.0.0+dev' },
    { publishedAt: new Date(h.now + 30_000).toISOString() },
    { expiresAt: new Date(h.now).toISOString() },
  ];
  for (const change of changes) assert.deepEqual(h.inspect(JSON.stringify(h.sign(change))), { status: 'invalid' });
});

test('X-2: 32 KiB exactos, UTF-8 estricto, claves únicas y JSON bien formado', t => {
  const h = fixture(t);
  const signed = JSON.stringify(h.sign());
  const exact = signed + ' '.repeat(32 * 1024 - Buffer.byteLength(signed));
  assert.equal(h.inspect(exact).status, 'available');
  const bytes = Buffer.from(JSON.stringify(h.sign({ releaseNotes: '\ufffd' })));
  const invalidUtf8 = Buffer.concat([bytes.subarray(0, bytes.indexOf('\ufffd')), Buffer.of(255),
    bytes.subarray(bytes.indexOf('\ufffd') + 3)]);
  for (const input of [
    exact + ' ', invalidUtf8, signed.replace('{', '{"\\u0076ersion":"0.0.1",'), signed.slice(1), '[]', 'null',
  ]) assert.deepEqual(h.inspect(input), { status: 'invalid' });
});

test('X-2: rechaza otra ruta, alias, recorridos y vínculos físicos', t => {
  const h = fixture(t);
  h.inspect(JSON.stringify(h.sign()));
  for (const dataRoot of ['.', 'relative', h.dataRoot + '/updates/..', join(h.dataRoot, 'desktop.asar')]) {
    assert.deepEqual(inspectLocalUpdate({ ...h.options, dataRoot }), { status: 'invalid' });
  }
  linkSync(h.path, join(h.dataRoot, 'other.json'));
  assert.deepEqual(inspectLocalUpdate(h.options), { status: 'invalid' });
});

test('X-2: una unión de directorio hacia otro perfil no entrega el aviso aunque sea válido', t => {
  const h = fixture(t);
  const other = join(h.dataRoot, 'other');
  mkdirSync(other);
  writeFileSync(join(other, 'latest.json'), JSON.stringify(h.sign()));
  if (!createTestSymlink(t, other, h.updates, 'junction')) return;
  assert.deepEqual(inspectLocalUpdate(h.options), { status: 'invalid' });
});

test('X-2: la clave de reserva firma versiones igual que la principal, y una tercera no', t => {
  const h = fixture(t);
  const main = pair().publicKey;
  const text = JSON.stringify(h.sign());
  h.inspect(text);
  const reserve = h.options.pinnedPublicKeys[0]!;
  assert.equal(inspectLocalUpdate({ ...h.options, pinnedPublicKeys: [main, reserve] }).status, 'available');
  assert.deepEqual(inspectLocalUpdate({ ...h.options, pinnedPublicKeys: [main, pair().publicKey] }), { status: 'invalid' });
});

test('X-2: una clave fijada ilegible invalida el canal aunque la otra sea buena', t => {
  const h = fixture(t);
  h.inspect(JSON.stringify(h.sign()));
  const [good] = h.options.pinnedPublicKeys;
  assert.deepEqual(inspectLocalUpdate({ ...h.options, pinnedPublicKeys: [good!, 'bad'] }), { status: 'invalid' });
});

test('X-2: verifica en memoria lo recibido y dice qué clave lo firmó', t => {
  const h = fixture(t);
  const manifest = h.sign();
  const spare = pair().publicKey;
  const [key] = h.options.pinnedPublicKeys;
  const options = { currentVersion: '1.9.9', pinnedPublicKeys: [spare, key!] };
  assert.deepEqual(verifyUpdateNotice(Buffer.from(JSON.stringify(manifest)), options), { status: 'available', manifest, key });
  assert.equal(verifyUpdateNotice(Buffer.from(JSON.stringify(manifest)), { ...options, currentVersion: '1.10.0' }).status, 'not-newer');
  assert.equal(verifyUpdateNotice(Buffer.from('<html>'), options).status, 'invalid');
  assert.equal(verifyUpdateNotice(Buffer.alloc(32 * 1024 + 1, 32), options).status, 'invalid');
  assert.equal(readdirSync(h.dataRoot).length, 0);
});
