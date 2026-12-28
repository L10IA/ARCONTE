import assert from 'node:assert/strict';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import {
  DiagnosticsPortableError,
  type EncryptedPortableBundle,
} from '../../packages/contracts/src/diagnostics-portable.ts';
import { importedMemoryAuthority } from '../../packages/contracts/src/context-memory.ts';
import { DiagnosticsPortableService } from '../../packages/core/src/diagnostics-portable-service.ts';

function makeWorkspace(t: TestContext) {
  const sysTmp = resolve(tmpdir());
  const base = mkdtempSync(join(sysTmp, 'arconte-e8-portable-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), sysTmp);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const sourceDataRoot = join(base, 'source-data');
  const targetDataRoot = join(base, 'target-data');
  const exportDir = join(base, 'exports');
  mkdirSync(sourceDataRoot, { recursive: true });
  mkdirSync(targetDataRoot, { recursive: true });
  mkdirSync(exportDir, { recursive: true });
  return { base, sourceDataRoot, targetDataRoot, exportDir };
}

function seedProjectMemoryWithSecrets(dataRoot: string, projectId: string) {
  const secretToken = ['sk-', 'proj_secret0123456789abcdef012345'].join('');
  const privatePath = 'C:\\Users\\' + 'fixture_private_home\\repo';
  mkdirSync(join(dataRoot, 'policy'), { recursive: true });
  writeFileSync(join(dataRoot, 'policy', 'policy-broker-v1.json'), JSON.stringify({ version: 1, grants: [{ id: 'grant-private-marker', projectId, active: true }] }), 'utf8');
  mkdirSync(join(dataRoot, 'work-queue'), { recursive: true });
  writeFileSync(
    join(dataRoot, 'work-queue', 'work-queue-v1.json'),
    JSON.stringify({
      format: 'arconte-work-queue',
      version: 1,
      items: [
        {
          id: 'wq-e8-1',
          projectId,
          title: `Tarea exportable desde ${privatePath}`,
          status: 'queued',
          note: `Credencial ${secretToken}`,
        },
      ],
    }),
    'utf8',
  );
  mkdirSync(join(dataRoot, 'qa'), { recursive: true });
  writeFileSync(
    join(dataRoot, 'qa', 'qa-factory-v1.json'),
    JSON.stringify({
      version: 1,
      plans: [{ id: 'plan-1', projectId, objective: 'Validar portabilidad' }],
    }),
    'utf8',
  );
}

test('E8-2: exportEncryptedPortableBundle cifra con AES-256-GCM y rechaza passphrase corta', async t => {
  const w = makeWorkspace(t);
  seedProjectMemoryWithSecrets(w.sourceDataRoot, 'proj-port-1');
  const service = new DiagnosticsPortableService(w.sourceDataRoot);
  const outPath = join(w.exportDir, 'continuidad.arconte');

  await assert.rejects(
    () =>
      service.exportEncryptedPortableBundle({
        projectId: 'proj-port-1',
        projectName: 'Proyecto Portable',
        outputPath: outPath,
        passphrase: 'corta',
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'invalid-input',
  );

  const exported = await service.exportEncryptedPortableBundle({
    projectId: 'proj-port-1',
    projectName: 'Proyecto C:\\Users\\' + 'fixture_private_home\\demo',
    outputPath: outPath,
    passphrase: 'clave-portable-segura-2026',
  });
  assert.equal(existsSync(outPath), true);
  assert.equal(exported.authority, importedMemoryAuthority);
  assert.ok(exported.redactionCount >= 2);
  assert.match(exported.ciphertextSha256, /^[0-9a-f]{64}$/);

  const raw = readFileSync(outPath, 'utf8');
  const envelope = JSON.parse(raw) as EncryptedPortableBundle;
  assert.equal(envelope.format, 'arconte-encrypted-portable-bundle');
  assert.equal(envelope.cipher, 'aes-256-gcm');
  assert.equal(envelope.kdf, 'scrypt');
  assert.equal(raw.includes('fixture_private_home'), false);
  assert.equal(raw.includes('proj_' + 'secret0123456789'), false);
});

test('E8-2: importPortableBundle descifra, importa con autoridad untrusted, lista revalidación y rechaza manipulaciones', async t => {
  const w = makeWorkspace(t);
  seedProjectMemoryWithSecrets(w.sourceDataRoot, 'proj-import-1');
  const exporter = new DiagnosticsPortableService(w.sourceDataRoot);
  const bundlePath = join(w.exportDir, 'portable.arconte');
  const passphrase = 'passphrase-fuerte-e8-import';

  await exporter.exportEncryptedPortableBundle({
    projectId: 'proj-import-1',
    projectName: 'Proyecto Importado',
    outputPath: bundlePath,
    passphrase,
  });

  const importer = new DiagnosticsPortableService(w.targetDataRoot);

  // Confirmación obligatoria
  await assert.rejects(
    () =>
      importer.importPortableBundle({
        bundlePath,
        targetDataRoot: w.targetDataRoot,
        passphrase,
        confirmImport: false as unknown as true,
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'security-violation',
  );

  // Passphrase incorrecta
  await assert.rejects(
    () =>
      importer.importPortableBundle({
        bundlePath,
        targetDataRoot: w.targetDataRoot,
        passphrase: 'clave-equivocada-123',
        confirmImport: true,
      }),
    err => err instanceof DiagnosticsPortableError && (err.code === 'security-violation' || err.code === 'invalid-input'),
  );

  // Ciphertext manipulado (1 byte)
  const tamperedCipherPath = join(w.exportDir, 'tampered-cipher.arconte');
  const parsed = JSON.parse(readFileSync(bundlePath, 'utf8')) as EncryptedPortableBundle;
  const buf = Buffer.from(parsed.ciphertext, 'base64');
  buf[0] = buf[0]! ^ 0xff;
  writeFileSync(
    tamperedCipherPath,
    JSON.stringify({ ...parsed, ciphertext: buf.toString('base64') }),
    'utf8',
  );
  await assert.rejects(
    () =>
      importer.importPortableBundle({
        bundlePath: tamperedCipherPath,
        targetDataRoot: w.targetDataRoot,
        passphrase,
        confirmImport: true,
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'security-violation',
  );

  // AuthTag manipulado
  const tamperedTagPath = join(w.exportDir, 'tampered-tag.arconte');
  const tagBuf = Buffer.from(parsed.authTag, 'base64');
  tagBuf[0] = tagBuf[0]! ^ 0x55;
  writeFileSync(
    tamperedTagPath,
    JSON.stringify({ ...parsed, authTag: tagBuf.toString('base64') }),
    'utf8',
  );
  await assert.rejects(
    () =>
      importer.importPortableBundle({
        bundlePath: tamperedTagPath,
        targetDataRoot: w.targetDataRoot,
        passphrase,
        confirmImport: true,
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'security-violation',
  );

  // Importación real válida
  const imported = await importer.importPortableBundle({
    bundlePath,
    targetDataRoot: w.targetDataRoot,
    passphrase,
    confirmImport: true,
  });
  assert.equal(imported.imported, true);
  assert.equal(imported.authority, importedMemoryAuthority);
  assert.equal(imported.canAuthorizeActions, false);
  assert.equal(imported.agentTriggered, false);
  assert.equal(imported.itemCounts.workQueueItems, 1);
  assert.equal(imported.itemCounts.qaPlans, 1);
  assert.ok(imported.revalidationRequired.some(r => r.item === 'accounts'));
  assert.ok(imported.revalidationRequired.some(r => r.item === 'local-paths'));
  assert.equal(existsSync(imported.importedPath), true);

  const persisted = readFileSync(imported.importedPath, 'utf8');
  assert.equal(persisted.includes('fixture_private_home'), false);
  assert.equal(persisted.includes('proj_' + 'secret0123456789'), false);

  // Traversal y UNC en targetDataRoot rechazados
  await assert.rejects(
    () =>
      importer.importPortableBundle({
        bundlePath,
        targetDataRoot: `${w.targetDataRoot}\\..\\outside`,
        passphrase,
        confirmImport: true,
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'invalid-input',
  );
  await assert.rejects(
    () =>
      importer.importPortableBundle({
        bundlePath,
        targetDataRoot: '\\\\servidor\\recurso\\target',
        passphrase,
        confirmImport: true,
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'invalid-input',
  );
});

test('E8-1: reparación acotada requiere autorización del anfitrión y guarda recibo', async t => {
  const w = makeWorkspace(t);
  const noAuthorization = new DiagnosticsPortableService(w.sourceDataRoot);
  await assert.rejects(() => noAuthorization.executeAuthorizedRepairAction({ actionId: 'clear-corrupt-diagnostics-cache', authorized: true }),
    err => err instanceof DiagnosticsPortableError && err.code === 'security-violation');
  const service = new DiagnosticsPortableService(w.sourceDataRoot, { authorizeRepair: () => true });
  await assert.rejects(() => service.executeAuthorizedRepairAction({ actionId: 'clear-corrupt-diagnostics-cache', authorized: false }));
  await assert.rejects(() => service.executeAuthorizedRepairAction({ actionId: 'ensure-governance-dir' as never, authorized: true }));
  mkdirSync(join(w.sourceDataRoot, 'governance'), { recursive: true });
  writeFileSync(service.statePath, JSON.stringify({ format: 'arconte-diagnostics-portable', version: 2 }));
  await assert.rejects(() => service.executeAuthorizedRepairAction({ actionId: 'clear-corrupt-diagnostics-cache', authorized: true }));
  assert.equal(existsSync(service.statePath), true);
  writeFileSync(service.statePath, '{json-corrupto');
  const receipt = await service.executeAuthorizedRepairAction({ actionId: 'clear-corrupt-diagnostics-cache', authorized: true });
  assert.equal(receipt.outcome, 'backed-up');
  assert.ok(receipt.backupPath && existsSync(receipt.backupPath));
  const stored = JSON.parse(readFileSync(join(w.sourceDataRoot, 'governance', 'repair-receipts', `${receipt.receiptId}.json`), 'utf8'));
  assert.deepEqual(stored, receipt);
});

test('E8: inspección cifrada, límites KDF, permisos forjados y reimportación', async t => {
  const w = makeWorkspace(t);
  const source = new DiagnosticsPortableService(w.sourceDataRoot);
  const target = new DiagnosticsPortableService(w.targetDataRoot, { pathEnv: '' });
  const path = join(w.exportDir, 'secure.arconte');
  const passphrase = 'contraseña-visible-larga';
  seedProjectMemoryWithSecrets(w.sourceDataRoot, 'proj-negativo');
  const synthetic = 'gsk_' + 'A1b2C3d4E5f6G7h8I9j0'.repeat(3);
  const privateFragment = 'Acme' + 'Confidencial';
  const queuePath = join(w.sourceDataRoot, 'work-queue', 'work-queue-v1.json');
  const queue = JSON.parse(readFileSync(queuePath, 'utf8'));
  queue.items[0].note = synthetic + ' D:\\Clientes\\' + privateFragment;
  queue.items[0].map = { [synthetic]: 'valor' };
  writeFileSync(queuePath, JSON.stringify(queue));
  for (const bad of [' '.repeat(20), 'a'.repeat(8)]) {
    await assert.rejects(() => source.exportEncryptedPortableBundle({ projectId: 'proj-negativo', projectName: 'P', outputPath: path, passphrase: bad }));
  }
  await source.exportEncryptedPortableBundle({ projectId: 'proj-negativo', projectName: 'P', outputPath: path, passphrase });
  const verified = await target.verifyPortableBundle(path, { passphrase: passphrase.normalize('NFD') });
  assert.equal(verified.valid, true);
  assert.equal(verified.encrypted, true);
  const preview = await target.previewPortableImport(path, { passphrase, targetDataRoot: w.targetDataRoot });
  assert.equal(preview.canImport, true);
  assert.equal(preview.encrypted, true);
  assert.ok(preview.revalidationRequired.some(x => x.item.startsWith('tool:')));
  const first = await target.importPortableBundle({ bundlePath: path, targetDataRoot: w.targetDataRoot, passphrase, confirmImport: true });
  const second = await target.importPortableBundle({ bundlePath: path, targetDataRoot: w.targetDataRoot, passphrase, confirmImport: true });
  assert.notEqual(first.importedPath, second.importedPath);
  assert.equal(existsSync(first.importedPath), true);
  assert.deepEqual(first.inventory, preview.inventory);
  const text = readFileSync(first.importedPath, 'utf8');
  assert.equal(text.includes('grant-private-marker'), false);
  assert.equal(text.includes(synthetic), false);
  assert.equal(text.includes(privateFragment), false);
  assert.equal(first.encrypted, true);
  assert.equal(existsSync(second.importedPath), true);
  const envelope = JSON.parse(readFileSync(path, 'utf8'));
  for (const kdfParams of [{ N: 2, r: 8, p: 1 }, { N: 32769, r: 8, p: 1 }, { N: 131072, r: 8, p: 1 }, { N: 16384, r: 0, p: 1 }, { N: 16384, r: 8, p: 999 }]) {
    const modified = join(w.exportDir, 'bad-kdf.arconte');
    writeFileSync(modified, JSON.stringify({ ...envelope, kdfParams }));
    await assert.rejects(() => target.verifyPortableBundle(modified, { passphrase }));
  }
  const forgedEnvelope = join(w.exportDir, 'forged-envelope.arconte');
  writeFileSync(forgedEnvelope, JSON.stringify({ ...envelope, policyGrants: [] }));
  await assert.rejects(() => target.verifyPortableBundle(forgedEnvelope, { passphrase }));
  const plain = join(w.exportDir, 'plain.json');
  await source.exportPortableBundle({ projectId: 'proj-negativo', projectName: 'P', outputPath: plain });
  await assert.rejects(() => target.importPortableBundle({ bundlePath: plain, targetDataRoot: w.targetDataRoot, passphrase, confirmImport: true }));
  for (const section of ['policyGrants', 'policyWorkflows']) {
    const forged = JSON.parse(readFileSync(plain, 'utf8'));
    forged.sections[section] = [];
    const { bundleSha256: _, ...payload } = forged;
    forged.bundleSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const forgedPath = join(w.exportDir, 'forged.json');
    writeFileSync(forgedPath, JSON.stringify(forged));
    await assert.rejects(() => target.verifyPortableBundle(forgedPath));
    await assert.rejects(() => target.previewPortableImport(forgedPath));
    await assert.rejects(() => target.importPortableBundle({ bundlePath: forgedPath, targetDataRoot: w.targetDataRoot, confirmImport: true }));
  }
  const linkedRoot = join(w.base, 'linked-target');
  if (createTestSymlink(t, w.targetDataRoot, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir')) {
    t.after(() => { try { rmdirSync(linkedRoot); } catch { /* limpieza */ } });
    await assert.rejects(() => target.previewPortableImport(plain, { targetDataRoot: linkedRoot }));
    await assert.rejects(() => target.importPortableBundle({ bundlePath: plain, targetDataRoot: linkedRoot, confirmImport: true }));
  }
  await assert.rejects(() => target.previewPortableImport(plain, { targetDataRoot: join(w.base, 'missing-target') }));
  assert.equal((await target.verifyPortableBundle(plain)).encrypted, false);
  for (const outputPath of [w.sourceDataRoot, join(w.sourceDataRoot, 'work-queue', 'work-queue-v1.json')]) {
    await assert.rejects(() => source.exportPortableBundle({ projectId: 'proj-negativo', projectName: 'P', outputPath }));
  }
});


test('inventario portable describe secciones y rechaza alteraciones incluso con hash recalculado', async t => {
  const w = makeWorkspace(t);
  seedProjectMemoryWithSecrets(w.sourceDataRoot, 'inventory-project');
  const service = new DiagnosticsPortableService(w.sourceDataRoot);
  const path = join(w.exportDir, 'inventory.json');
  const result = await service.exportPortableBundle({ projectId: 'inventory-project', projectName: 'Inventario', outputPath: path });
  assert.equal(result.inventory.included.length, 11);
  assert.deepEqual(result.inventory, result.bundle.inventory);
  assert.deepEqual(result.inventory.excluded.map(x => x.category), ['policyGrants', 'policyWorkflows', 'credentials/tokens', 'SQLite', 'externalSessions']);
  for (const entry of result.inventory.included) {
    const section = result.bundle.sections[entry.section];
    const serialized = JSON.stringify(section);
    assert.equal(entry.itemCount, section.length);
    assert.equal(entry.byteSize, Buffer.byteLength(serialized));
    assert.equal(entry.sha256, createHash('sha256').update(serialized).digest('hex'));
    assert.ok(entry.sourceStore.endsWith('.json'));
  }
  assert.equal(readFileSync(path, 'utf8').includes('grant-private-marker'), false);
  const preview = await service.previewPortableImport(path, { targetDataRoot: w.targetDataRoot });
  assert.equal(preview.valid, true);
  assert.deepEqual(preview.inventory, result.inventory);
  const original = JSON.parse(readFileSync(path, 'utf8'));
  for (const field of ['itemCount', 'byteSize', 'sha256', 'sourceStore'] as const) {
    const altered = structuredClone(original);
    altered.inventory.included[0][field] = field === 'itemCount' || field === 'byteSize' ? 999 : 'altered';
    const { bundleSha256: _hash, ...payload } = altered;
    altered.bundleSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    writeFileSync(path, JSON.stringify(altered));
    assert.equal((await service.verifyPortableBundle(path)).valid, false, field);
    assert.equal((await service.previewPortableImport(path, { targetDataRoot: w.targetDataRoot })).inventory, null);
    await assert.rejects(() => service.importPortableBundle({ bundlePath: path, targetDataRoot: w.targetDataRoot, confirmImport: true }));
  }
  const altered = structuredClone(original);
  altered.inventory.excluded.pop();
  writeFileSync(path, JSON.stringify(altered));
  assert.equal((await service.verifyPortableBundle(path)).valid, false);
});
