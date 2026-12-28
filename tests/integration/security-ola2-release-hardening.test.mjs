import { usePrivacyFixture } from './privacy-fixture.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPackage } from '@electron/asar';
import { verifyDistPrivacy, scanSingleArtifactPrivacy } from '../../build/verify-dist-privacy.cjs';
import { peAuthenticodeDigest } from '../../build/verify-electron.cjs';
import { verifyPayload } from '../../build/verify-installer-build.cjs';
import { collectPackagedEntries, renderManifest } from '../../build/after-pack.cjs';
import { exceptionKeys } from '../../build/security-scan.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');
const REPO_ROOT = join(import.meta.dirname, '..', '..');

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const REQUIRED_REL_FILES = [
  ...['mcp-stdio', 'bridge-policy', 'antigravity-mcp-server', 'claude-code-mcp-server', 'codex-mcp-server']
    .map(name => `resources/mcp-bridges/src/${name}.mjs`),
  'resources/arconte-mcp/ArconteMcp.exe',
  'resources/arconte-bar/ArconteBar.exe',
  'resources/egm/LICENSE',
  'resources/egm/NOTICE',
];

async function populateMinimalDist(outDir) {
  const src = join(outDir, '_asar_src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'index.js'), 'module.exports = {};\n');
  mkdirSync(join(outDir, 'resources'), { recursive: true });
  await createPackage(src, join(outDir, 'resources', 'app.asar'));
  rmSync(src, { recursive: true, force: true });
  for (const rel of REQUIRED_REL_FILES) {
    const abs = join(outDir, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, `// clean fixture ${rel}\n`);
  }
}

function makeWinCertificate(payloadText) {
  const payload = Buffer.from(payloadText, 'utf8');
  const cert = Buffer.alloc(8 + payload.length, 0);
  cert.writeUInt32LE(cert.length, 0); // dwLength
  cert.writeUInt16LE(0x0200, 4);      // wRevision
  cert.writeUInt16LE(0x0002, 6);      // wCertificateType (WIN_CERT_TYPE_PKCS_SIGNED_DATA)
  payload.copy(cert, 8);
  return cert;
}

function makeSyntheticPe64({
  codeByte = 0x90,
  checksum = 0,
  certOffset = 0,
  certBytes = null,
  trailingExtra = 0,
  sectionRawPtr = 0x200,
  sectionRawSize = 0x200,
  includeSection = true,
} = {}) {
  const bodySize = Math.max(1024, includeSection ? sectionRawPtr + sectionRawSize : 1024);
  const totalSize = (certBytes ? certOffset + certBytes.length : bodySize) + trailingExtra;
  const buf = Buffer.alloc(totalSize, 0);
  // DOS header
  buf.writeUInt16LE(0x5a4d, 0);
  const eLfanew = 0x80;
  buf.writeUInt32LE(eLfanew, 0x3c);
  // PE\0\0
  buf.writeUInt32LE(0x00004550, eLfanew);
  buf.writeUInt16LE(includeSection ? 1 : 0, eLfanew + 6);
  // COFF SizeOfOptionalHeader = 240
  buf.writeUInt16LE(240, eLfanew + 20);
  const optOffset = eLfanew + 24;
  // PE32+ magic
  buf.writeUInt16LE(0x20b, optOffset);
  buf.writeUInt32LE(checksum, optOffset + 64);
  buf.writeUInt32LE(16, optOffset + 108);
  if (includeSection) {
    const secOffset = optOffset + 240;
    buf.write('.text', secOffset, 'ascii');
    buf.writeUInt32LE(sectionRawSize, secOffset + 16);
    buf.writeUInt32LE(sectionRawPtr, secOffset + 20);
  }
  if (certBytes) {
    buf.writeUInt32LE(certOffset, optOffset + 144);
    buf.writeUInt32LE(certBytes.length, optOffset + 148);
    certBytes.copy(buf, certOffset);
  }
  buf[bodySize - 1] = codeByte;
  return buf;
}

test('S-5: verifyDistPrivacy verifica SHA-256 de binarios grandes contra electronDistDir', async t => {
  usePrivacyFixture(t);
  const root = makeTempDir(t, 'arconte-dist-large-');
  const outDir = join(root, 'win-unpacked');
  const upstreamDir = join(root, 'electron-dist');
  await populateMinimalDist(outDir);
  mkdirSync(upstreamDir, { recursive: true });

  const largeBytes = Buffer.alloc(36 * 1024 * 1024 + 64, 0x41);
  writeFileSync(join(outDir, 'vulkan-1.dll'), largeBytes);
  writeFileSync(join(upstreamDir, 'vulkan-1.dll'), largeBytes);
  // Archivo vacío de 0 bytes no debe fallar como "archivo grande no verificado"
  writeFileSync(join(outDir, 'empty-marker.txt'), Buffer.alloc(0));

  const ok = await verifyDistPrivacy(outDir, { requireRuntime: false, electronDistDir: upstreamDir });
  assert.equal(ok.passed, true);
  assert.equal(ok.verifiedUpstreamBinaries.length, 1);
  assert.equal(ok.verifiedUpstreamBinaries[0].file, 'vulkan-1.dll');

  // Alterar 1 byte del binario grande -> falla cerrado
  const tampered = Buffer.from(largeBytes);
  tampered[12345] ^= 0xff;
  writeFileSync(join(outDir, 'vulkan-1.dll'), tampered);
  await assert.rejects(
    verifyDistPrivacy(outDir, { requireRuntime: false, electronDistDir: upstreamDir }),
    /difiere del runtime upstream/,
  );

  // Binario grande ausente en upstream -> falla cerrado
  writeFileSync(join(outDir, 'foreign-huge.dll'), largeBytes);
  writeFileSync(join(outDir, 'vulkan-1.dll'), largeBytes);
  await assert.rejects(
    verifyDistPrivacy(outDir, { requireRuntime: false, electronDistDir: upstreamDir }),
    /no verificado contra el runtime upstream/,
  );
});

test('S-5: verifyDistPrivacy cubre prefijos, JWT, rutas POSIX/file:// y restringe exención de correos', async t => {
  usePrivacyFixture(t);
  const root = makeTempDir(t, 'arconte-dist-rules-');
  const outDir = join(root, 'win-unpacked');
  await populateMinimalDist(outDir);

  // Correo permitido en aviso oficial de terceros
  writeFileSync(join(outDir, 'resources', 'THIRD-PARTY-NOTICES.md'), 'Contacto licencia: legal@example-upstream.invalid.org\n');
  // Pero en user-notice.json NO debe eximirse por nombre *notice*
  const okWithAllowed = await verifyDistPrivacy(outDir, { requireRuntime: false, electronDistDir: root });
  assert.equal(okWithAllowed.passed, true);

  writeFileSync(join(outDir, 'resources', 'user-notice.json'), '{"contact":"auditoria@dominio-privado.org"}\n');
  await assert.rejects(
    verifyDistPrivacy(outDir, { requireRuntime: false, electronDistDir: root }),
    /user-notice\.json \[email-address/,
  );
  rmSync(join(outDir, 'resources', 'user-notice.json'));

  const dyn = (...parts) => parts.join('');
  const canaries = [
    dyn('hf', '_', 'AbCdEfGh1234567890'),
    dyn('gsk', '_', 'ZxCvBnM1234567890'),
    dyn('xai', '-', 'QwErTyUiOp12345678'),
    dyn('pplx', '-', 'AsDfGhJkL12345678'),
    dyn('r8', '_', 'MnBvCxZlKj12345678'),
    dyn('np', 'm_', 'AbC123dEf456GhI789JkL012MnO345'),
    dyn('gl', 'pat-', 'AbCdEf123456GhIjKl'),
    dyn('ya', '29.', 'AbCdEfGh1234567890'),
    dyn('sk', '_', 'live', '_1234567890abcdef'),
    dyn('AK', 'IA', 'IOSFODNN7EXAMPLE'),
    dyn('xo', 'xb-', '1234567890-abcdef'),
    dyn('ey', 'JhbGciOi', '.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV'),
    dyn(' /', 'home/', 'alice_user', '/secrets.txt'),
    dyn('file', ':///C:/', 'Users/', 'alice', '/id_rsa'),
  ];

  const probeFile = join(outDir, 'resources', 'probe.txt');
  for (const canary of canaries) {
    writeFileSync(probeFile, canary);
    await assert.rejects(
      verifyDistPrivacy(outDir, { requireRuntime: false, electronDistDir: root }),
      err => Array.isArray(err.findings) && err.findings.length > 0,
      `Debió detectar canario sintético: ${canary.slice(0, 8)}...`,
    );
  }
});

test('S-5: scanSingleArtifactPrivacy detecta fugas en frontera de bloque de 4 MiB en binarios', t => {
  usePrivacyFixture(t);
  const dir = makeTempDir(t, 'arconte-setup-scan-');
  const binPath = join(dir, 'ARCONTE-Setup-x64.exe');
  const leak = Buffer.from(['C', ':\\', 'Us', 'ers\\', 'iv', 'an', '\\secret.txt'].join(''), 'utf16le');
  const buf = Buffer.alloc(4 * 1024 * 1024 + 64, 0x00);
  // Colocar la fuga cruzando el límite exacto de 4 MiB
  leak.copy(buf, 4 * 1024 * 1024 - 8);
  writeFileSync(binPath, buf);

  assert.throws(
    () => scanSingleArtifactPrivacy(binPath, 'ARCONTE-Setup-x64.exe'),
    err => Array.isArray(err.findings) && err.findings.length > 0,
  );
});

test('P0-1: peAuthenticodeDigest ignora firma/checksum, valida secciones y rechaza bytes anexados', t => {
  const dir = makeTempDir(t, 'arconte-pe-digest-');
  const unsignedPath = join(dir, 'unsigned.exe');
  const signedPath = join(dir, 'signed.exe');
  const alignedSignedPath = join(dir, 'aligned-signed.exe');
  const tamperedPath = join(dir, 'tampered.exe');
  const trailingPath = join(dir, 'trailing.exe');
  const truncSectionPath = join(dir, 'trunc-section.exe');

  writeFileSync(unsignedPath, makeSyntheticPe64({ codeByte: 0x90 }));
  writeFileSync(
    signedPath,
    makeSyntheticPe64({
      codeByte: 0x90,
      checksum: 0x12345678,
      certOffset: 1024,
      certBytes: makeWinCertificate('FAKE_PKCS7_CERT_PAYLOAD'),
    }),
  );
  writeFileSync(
    alignedSignedPath,
    makeSyntheticPe64({
      codeByte: 0x90,
      checksum: 0x12345678,
      certOffset: 1028, // +4 bytes de padding cero antes de la tabla de certificados
      certBytes: makeWinCertificate('FAKE_PKCS7_CERT_PAYLOAD'),
    }),
  );
  writeFileSync(
    tamperedPath,
    makeSyntheticPe64({
      codeByte: 0xc3,
      checksum: 0x12345678,
      certOffset: 1024,
      certBytes: makeWinCertificate('FAKE_PKCS7_CERT_PAYLOAD'),
    }),
  );
  writeFileSync(
    trailingPath,
    makeSyntheticPe64({
      codeByte: 0x90,
      checksum: 0x12345678,
      certOffset: 1024,
      certBytes: makeWinCertificate('FAKE_PKCS7_CERT_PAYLOAD'),
      trailingExtra: 16,
    }),
  );
  writeFileSync(
    truncSectionPath,
    makeSyntheticPe64({
      codeByte: 0x90,
      checksum: 0x12345678,
      sectionRawPtr: 0x200,
      sectionRawSize: 0x300, // maxSectionEnd = 1280 > certOffset (1024)
      certOffset: 1024,
      certBytes: makeWinCertificate('FAKE_PKCS7_CERT_PAYLOAD'),
    }),
  );

  const unsignedPe = peAuthenticodeDigest(unsignedPath);
  const paddedUnsignedPe = peAuthenticodeDigest(unsignedPath, { padTrailingZeros: 4 });
  const signedPe = peAuthenticodeDigest(signedPath);
  const alignedSignedPe = peAuthenticodeDigest(alignedSignedPath);
  const tamperedPe = peAuthenticodeDigest(tamperedPath);

  assert.equal(unsignedPe.signed, false);
  assert.equal(signedPe.signed, true);
  assert.equal(signedPe.digest, unsignedPe.digest);
  assert.equal(alignedSignedPe.digest, paddedUnsignedPe.digest);
  assert.notEqual(tamperedPe.digest, signedPe.digest);
  assert.throws(() => peAuthenticodeDigest(trailingPath), /bytes anexados|fuera de rango|inválida/);
  assert.throws(() => peAuthenticodeDigest(truncSectionPath), /inválida|Sección PE fuera de rango/);
});

test('S-5: verifyPayload falla cerrado si existe generated/native-progress pero falta x86-unicode/ArconteProgress.dll', async t => {
  usePrivacyFixture(t);
  const dir = makeTempDir(t, 'arconte-payload-dll-');
  const out = join(dir, 'win-unpacked');
  const buildDir = join(dir, 'build-dir');
  mkdirSync(join(out, 'resources'), { recursive: true });
  mkdirSync(join(buildDir, 'generated', 'native-progress'), { recursive: true });
  copyFileSync(join(REPO_ROOT, 'THIRD-PARTY-NOTICES.md'), join(out, 'resources', 'THIRD-PARTY-NOTICES.md'));
  const packaged = await collectPackagedEntries(out);
  writeFileSync(join(buildDir, 'generated', 'remove-files.nsh'), renderManifest(packaged));

  await assert.rejects(
    verifyPayload(out, packaged, buildDir),
    /Falta ArconteProgress\.dll.*x86-unicode[\\/]ArconteProgress\.dll/,
  );
});

test('S-6: installer.nsh y installer-update.nsh validan GUID, $LOCALAPPDATA, SHA-256 de 64 chars y reparse antes de ExecWait', () => {
  const installerNsh = readFileSync(join(REPO_ROOT, 'build', 'installer.nsh'), 'utf8');
  const updateNsh = readFileSync(join(REPO_ROOT, 'build', 'installer-update.nsh'), 'utf8');

  assert.match(installerNsh, /!macro ArconteDefineIsGuid _PREFIX/);
  assert.match(installerNsh, /Call un\.ArconteIsGuid/);
  assert.match(installerNsh, /\$1 == "\$4\\arconte-recover-\$0\.exe"/);
  assert.match(installerNsh, /StrLen \$3 \$2/);
  assert.match(installerNsh, /\$3 = 64/);
  assert.match(installerNsh, /Call un\.ArconteHasReparseAncestor/);

  assert.match(updateNsh, /Function ArconteTxAgentIsValid[\s\S]*Call ArconteIsGuid/);
  assert.match(updateNsh, /Function ArconteTxAgentIsValid[\s\S]*Call ArconteHasReparseAncestor/);
  assert.match(updateNsh, /Function ArconteTxAgentIsValid[\s\S]*StrLen \$2 \$1[\s\S]*\$2 = 64/);
});

test('S-8 & P0-1: security-scan exige dueño humano y TTL <= 365 días, y ci.yml vincula hashes entre package y sign-and-publish', () => {
  const policy = JSON.parse(readFileSync(join(REPO_ROOT, 'build', 'security-exceptions.json'), 'utf8'));
  const keys = exceptionKeys(policy, '2026-12-07');
  assert.equal(keys.size, policy.exceptions.length);

  for (const badOwner of ['Claude Code', 'Claude Code (2026-12-03)', 'Codex', 'Antigravity', 'bot', 'agente', 'sistema', 'auto', 'system']) {
    assert.throws(
      () => exceptionKeys({
        exceptions: [{
          scanner: 'osv',
          finding: 'pkg@1:OSV-1',
          owner: badOwner,
          reason: 'revisado',
          expires: '2027-06-01',
        }],
      }, '2026-12-07'),
      /responsable humano/,
    );
  }

  assert.throws(
    () => exceptionKeys({ exceptions: [null] }, '2026-12-07'),
    /inválida/,
  );

  assert.throws(
    () => exceptionKeys({
      exceptions: [{
        scanner: 'osv',
        finding: 'pkg@1:OSV-1',
        owner: 'Seguridad ARCONTE',
        reason: 'revisado',
        expires: '2028-01-01',
      }],
    }, '2026-12-07'),
    /365 días/,
  );

  const ci = yaml.load(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8'));
  assert.ok(ci.jobs.package.outputs['setup-sha256']);
  assert.ok(ci.jobs.package.outputs['verification-sha256']);
  const releaseStep = ci.jobs['sign-and-publish'].steps.find(s => s.run);
  assert.equal(releaseStep.env.EXPECTED_VERIFICATION_SHA256, '${{ needs.package.outputs.verification-sha256 }}');
  assert.equal(releaseStep.env.EXPECTED_SETUP_SHA256, '${{ needs.package.outputs.setup-sha256 }}');
  assert.doesNotMatch(releaseStep.run, /\$\{\{/);
  assert.match(releaseStep.run, /\$env:EXPECTED_VERIFICATION_SHA256/);
  assert.match(releaseStep.run, /\$env:EXPECTED_SETUP_SHA256/);
});
