import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import test from 'node:test';
import { buildForgeTrust, getForgeVerifierTrustedKeys } from '../../apps/desktop/src/main/forge-trust.ts';

function signer(der: Buffer) {
  return { keyId: 'test-only', spkiBase64: der.toString('base64'), sha256: createHash('sha256').update(der).digest('hex') };
}

test('la confianza de FORJA está cerrada sin verificador y la configuración es inmutable', () => {
  assert.deepEqual(Object.keys(buildForgeTrust([])), []);
  const keys = getForgeVerifierTrustedKeys();
  assert.ok(Object.isFrozen(keys));
  assert.equal(Object.getPrototypeOf(keys), null);
  assert.equal(Reflect.set(keys, 'test-only', 'cambio'), false);
});

test('la versión 1.0 reconoce el verificador público de FORJA por la huella de su SPKI', () => {
  const signers = Object.entries(getForgeVerifierTrustedKeys());
  assert.equal(signers.length, 1);
  for (const [id, pem] of signers) {
    assert.match(pem, /^-----BEGIN PUBLIC KEY-----/);
    const key = createPublicKey(pem);
    assert.equal(key.asymmetricKeyType, 'ed25519');
    const der = key.export({ type: 'spki', format: 'der' });
    const fingerprint = createHash('sha256').update(der).digest('hex');
    assert.equal(id, 'forja-' + fingerprint.slice(0, 16));
  }
});

test('solo admite una clave pública Ed25519 canónica con su huella verificada', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  const entry = signer(der);
  const configured = buildForgeTrust([entry]);
  const bytes = Buffer.from('propuesta sintetica');
  const signature = sign(null, bytes, privateKey);
  assert.equal(verify(null, bytes, configured[entry.keyId]!, signature), true);
  assert.equal(verify(null, Buffer.from('otra propuesta'), configured[entry.keyId]!, signature), false);
  assert.throws(() => buildForgeTrust([{ ...entry, sha256: '0'.repeat(64) }]), /huella/);
  assert.throws(() => buildForgeTrust([entry, entry]), /repetido/);
  assert.throws(() => buildForgeTrust([{ ...entry, keyId: 'constructor' }]), /inválido/);
  assert.throws(() => buildForgeTrust([signer(Buffer.concat([der, Buffer.from([0])]))]));
  assert.throws(() => buildForgeTrust([signer(generateKeyPairSync('ed448').publicKey.export({ format: 'der', type: 'spki' }))]), /Ed25519/);
  assert.equal(getForgeVerifierTrustedKeys()[entry.keyId], undefined);
});
