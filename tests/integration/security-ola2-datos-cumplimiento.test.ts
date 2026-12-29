import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ContextMemoryError } from '../../packages/contracts/src/context-memory.ts';
import { SideChatError } from '../../packages/contracts/src/side-chat.ts';
import { AcpWorkspaceService, type WorkspaceAgent, type WorkspaceAgentOptions } from '../../packages/core/src/acp-workspace-service.ts';
import { ContextMemoryService } from '../../packages/core/src/context-memory-service.ts';
import {
  BACKUP_CANDIDATES,
  ContinuityBackupService,
  EXCLUDED_BACKUP_PATHS,
  TREES,
} from '../../packages/core/src/continuity-backup-service.ts';
import { ForgeService } from '../../packages/core/src/forge-service.ts';
import { DiagnosticsPortableService } from '../../packages/core/src/diagnostics-portable-service.ts';
import { SideChatService } from '../../packages/core/src/side-chat-service.ts';
import {
  AcpWorkspaceStore,
  readAcpWorkspaceSources,
  setHostDefaultAcpCipher,
  writeProjectStateAsync,
} from '../../packages/storage/src/acp-workspace-store.ts';
import {
  STORE_CRITICALITY_POLICY,
  StoreCorruptQuarantinedError,
  StoreDecryptionError,
  quarantineCorruptJsonStore,
  readPossiblyEncryptedJsonFile,
  writePossiblyEncryptedJsonFile,
  writePossiblyEncryptedJsonFileAsync,
  type StoreSecretCipher,
} from '../../packages/storage/src/index.ts';
// @ts-expect-error build/release.mjs is an untyped ESM build script.
import { generateSbom } from '../../build/release.mjs';

const REPO_ROOT = join(import.meta.dirname, '..', '..');

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTestCipher(seed = 'ola2-key-material', available = true): StoreSecretCipher {
  const key = createHash('sha256').update(seed).digest();
  return {
    isAvailable: () => available,
    encrypt(plain: string): Buffer {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, encrypted]);
    },
    decrypt(blob: Buffer): string {
      if (blob.length < 28) throw new Error('Invalid ciphertext blob');
      const iv = blob.subarray(0, 12);
      const tag = blob.subarray(12, 28);
      const data = blob.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    },
  };
}

test('Q-3 & Q-4: store-security lee legado/enc:v1, falla cerrado sin alterar disco, rota .bak y pone en cuarentena JSON corrupto', async t => {
  const dir = makeTempDir(t, 'arconte-store-sec-');
  const filePath = join(dir, 'critical-store.json');
  const cipher = makeTestCipher('primary');
  const wrongCipher = makeTestCipher('wrong');
  const unavailableCipher = makeTestCipher('primary', false);

  // 1. Legado JSON plano -> lectura dual
  writeFileSync(filePath, JSON.stringify({ hello: 'legacy' }), 'utf8');
  const legacyRead = readPossiblyEncryptedJsonFile(filePath, { cipher });
  assert.equal(legacyRead.wasEncrypted, false);
  assert.deepEqual(JSON.parse(legacyRead.raw), { hello: 'legacy' });

  // 2. Escritura cifrada enc:v1 y rotación .bak (máximo 5 copias)
  for (let i = 1; i <= 7; i++) {
    writePossiblyEncryptedJsonFile(filePath, { round: i }, { cipher });
  }
  const onDisk = JSON.parse(readFileSync(filePath, 'utf8'));
  assert.equal(onDisk.format, 'arconte-encrypted-store');
  assert.equal(onDisk.version, 1);
  assert.equal(onDisk.encoding, 'enc:v1');
  assert.equal(typeof onDisk.ciphertext, 'string');
  assert.equal(readFileSync(filePath, 'utf8').includes('"round"'), false);

  const baks = readdirSync(dir).filter(name => name.startsWith('critical-store.json.bak-'));
  assert.equal(baks.length, 5);

  const decryptedRead = readPossiblyEncryptedJsonFile(filePath, { cipher });
  assert.equal(decryptedRead.wasEncrypted, true);
  assert.deepEqual(JSON.parse(decryptedRead.raw), { round: 7 });

  // 3. Fallo cerrado en StoreDecryptionError sin tocar archivo en disco
  const shaBefore = createHash('sha256').update(readFileSync(filePath)).digest('hex');
  assert.throws(() => readPossiblyEncryptedJsonFile(filePath), StoreDecryptionError);
  assert.throws(() => readPossiblyEncryptedJsonFile(filePath, { cipher: unavailableCipher }), StoreDecryptionError);
  assert.throws(() => readPossiblyEncryptedJsonFile(filePath, { cipher: wrongCipher }), StoreDecryptionError);
  assert.equal(createHash('sha256').update(readFileSync(filePath)).digest('hex'), shaBefore);

  // 4. Escritura asíncrona tolera bloqueo transitorio usando setTimeout (0 Atomics.wait)
  let lockAttempts = 0;
  await writePossiblyEncryptedJsonFileAsync(
    filePath,
    { round: 8 },
    {
      cipher,
      retryDelayMs: 1,
      replaceFile: (src, dst) => {
        lockAttempts++;
        if (lockAttempts < 3) throw Object.assign(new Error('transient lock'), { code: 'EPERM' });
        renameSync(src, dst);
      },
    },
  );
  assert.equal(lockAttempts, 3);
  assert.deepEqual(JSON.parse(readPossiblyEncryptedJsonFile(filePath, { cipher }).raw), { round: 8 });

  // 5. Rechaza symlink y hardlink (nlink > 1)
  const hardlink = join(dir, 'hardlink.json');
  linkSync(filePath, hardlink);
  assert.throws(() => readPossiblyEncryptedJsonFile(filePath, { cipher }), /regular|seguro/i);
  rmSync(hardlink);

  const linkTarget = join(dir, 'symlink.json');
  let symlinkCreated = false;
  try {
    symlinkSync(filePath, linkTarget);
    symlinkCreated = true;
  } catch {
    symlinkCreated = false;
  }
  if (symlinkCreated) {
    assert.throws(() => readPossiblyEncryptedJsonFile(linkTarget, { cipher }), /regular|seguro|enlace/i);
    rmSync(linkTarget);
  }

  // 6. Cuarentena critical vs cache con poda a 5 copias
  assert.equal(STORE_CRITICALITY_POLICY['acp/workspace-v1.json'], 'critical');
  assert.equal(STORE_CRITICALITY_POLICY['forge/forge-state-v1.json'], 'cache');

  const cachePath = join(dir, 'cache-store.json');
  for (let i = 1; i <= 7; i++) {
    writeFileSync(cachePath, `{corrupt-${i}`, 'utf8');
    const res = quarantineCorruptJsonStore(cachePath, { criticality: 'cache' });
    assert.equal(res.recoveredClean, true);
    assert.equal(existsSync(res.quarantinedPath), true);
    assert.equal(existsSync(cachePath), false);
  }
  const cacheCorrupts = readdirSync(dir).filter(name => name.startsWith('cache-store.json.corrupt-'));
  assert.equal(cacheCorrupts.length, 5);
  assert.ok(cacheCorrupts.every(name => /\.corrupt-.+-\d{3}$/.test(name)));

  writeFileSync(filePath, '{corrupt-critical', 'utf8');
  assert.throws(
    () => quarantineCorruptJsonStore(filePath, { criticality: 'critical' }),
    err => err instanceof StoreCorruptQuarantinedError && existsSync(err.quarantinedPath) && !existsSync(filePath),
  );
});

test('Q-2: cero Atomics.wait en acp-workspace-store.ts, store-security.ts y continuity-backup-service.ts', () => {
  for (const rel of [
    'packages/storage/src/store-security.ts',
    'packages/storage/src/acp-workspace-store.ts',
    'packages/core/src/continuity-backup-service.ts',
  ]) {
    const source = readFileSync(join(REPO_ROOT, rel), 'utf8');
    assert.equal(/\bAtomics\.wait\b/.test(source), false, `No debe existir Atomics.wait en ${rel}`);
  }
});

test('Q-2/Q-3/Q-4: AcpWorkspaceStore, AcpWorkspaceService, SideChatService, ContextMemoryService y ForgeService', async t => {
  const root = makeTempDir(t, 'arconte-ola2-services-');
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  const sampleFile = join(projectRoot, 'notes.txt');
  writeFileSync(sampleFile, 'linea 1\nlinea 2\n', 'utf8');

  const cipher = makeTestCipher('services-cipher');
  const wrongCipher = makeTestCipher('wrong-cipher');

  // A. AcpWorkspaceStore + AcpWorkspaceService (cifrado enc:v1, saveAsync, fallo cerrado, cuarentena)
  const store = new AcpWorkspaceStore(dataRoot, { cipher });
  const fakeConfig = [
    { id: 'model', category: 'model', name: 'Model', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }] },
    { id: 'mode', category: 'mode', name: 'Mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
  ];
  const createAgent = (_opts: WorkspaceAgentOptions): WorkspaceAgent => ({
    start: async () => ({ agentInfo: { version: '1.0' } }),
    newSession: async () => ({ sessionId: 's1', configOptions: fakeConfig }),
    resumeSession: async (id: string) => ({ sessionId: id, configOptions: fakeConfig }),
    getSession: () => ({ sessionId: 's1', configOptions: fakeConfig }),
    setConfigOption: async () => ({ sessionId: 's1', configOptions: fakeConfig }),
    selectModel: async () => ({ sessionId: 's1', configOptions: fakeConfig }),
    prompt: async () => ({ stopReason: 'end_turn' }),
    cancel: async () => {},
    dispose: async () => {},
  });
  const acpService = new AcpWorkspaceService(store, () => 'fixture.exe', createAgent, async () => () => {});
  const proj = acpService.createProject('Demo', projectRoot);
  await acpService.connect(proj.id);
  await acpService.configure(proj.id, 'model', 'm1');
  const acpEnvelope = JSON.parse(readFileSync(store.path, 'utf8'));
  assert.equal(acpEnvelope.encoding, 'enc:v1');

  assert.equal(readAcpWorkspaceSources(dataRoot, { cipher }).projects.length, 1);
  assert.throws(() => readAcpWorkspaceSources(dataRoot), StoreDecryptionError);
  assert.throws(() => new AcpWorkspaceStore(dataRoot, { cipher: wrongCipher }), StoreDecryptionError);
  assert.equal(existsSync(store.path), true);

  // writeProjectStateAsync
  const asyncTarget = join(root, 'async-state.json');
  await writeProjectStateAsync(asyncTarget, { ok: true });
  assert.deepEqual(JSON.parse(readFileSync(asyncTarget, 'utf8')), { ok: true });

  // Cuarentena critical en JSON corrupto al abrir AcpWorkspaceStore
  writeFileSync(store.path, '{corrupt-acp', 'utf8');
  assert.throws(() => new AcpWorkspaceStore(dataRoot, { cipher }), StoreCorruptQuarantinedError);
  assert.equal(existsSync(store.path), false);

  // B. SideChatService (enc:v1, fallo cerrado, cuarentena)
  const sideChat = new SideChatService(dataRoot, {
    resolveProjectRoot: id => (id === proj.id ? projectRoot : null),
    cipher,
  });
  const fileSha = createHash('sha256').update(readFileSync(sampleFile)).digest('hex');
  await sideChat.querySelection({
    selection: { projectId: proj.id, filePath: 'notes.txt', startLine: 1, endLine: 2, selectedText: '', versionSha256: fileSha },
    question: '¿Qué contiene notes.txt?',
  });
  const sideChatPath = join(dataRoot, 'governance', 'side-chat-v1.json');
  assert.equal(JSON.parse(readFileSync(sideChatPath, 'utf8')).encoding, 'enc:v1');

  const sideChatWrong = new SideChatService(dataRoot, {
    resolveProjectRoot: id => (id === proj.id ? projectRoot : null),
    cipher: wrongCipher,
  });
  await assert.rejects(
    () => sideChatWrong.getSnapshot(),
    err => err instanceof SideChatError && err.code === 'incompatible-store',
  );
  assert.equal(existsSync(sideChatPath), true);

  writeFileSync(sideChatPath, '{corrupt-sidechat', 'utf8');
  await assert.rejects(
    () => sideChat.getSnapshot(),
    err => err instanceof SideChatError && err.code === 'incompatible-store',
  );
  assert.equal(existsSync(sideChatPath), false);
  assert.equal(
    readdirSync(join(dataRoot, 'governance')).some(n => n.startsWith('side-chat-v1.json.corrupt-')),
    true,
  );

  // C. ContextMemoryService (enc:v1, fallo cerrado, cuarentena)
  const claudeRoot = join(root, 'claude');
  const codexRoot = join(root, 'codex');
  mkdirSync(join(claudeRoot, 'projects', 'demo'), { recursive: true });
  writeFileSync(
    join(claudeRoot, 'projects', 'demo', 'sess.jsonl'),
    JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 's-mem', timestamp: '2026-12-01T10:00:00.000Z', cwd: projectRoot, message: { role: 'user', content: 'Hola memoria' } }) + '\n',
    'utf8',
  );
  const mem = new ContextMemoryService(dataRoot, { claudeRoot, codexRoot, antigravityRoot: null, projects: [{ id: proj.id, name: proj.name, root: projectRoot }], cipher });
  mem.importSources();
  const memPath = join(dataRoot, 'context-memory', 'context-memory-v1.json');
  assert.equal(JSON.parse(readFileSync(memPath, 'utf8')).encoding, 'enc:v1');

  assert.throws(
    () => new ContextMemoryService(dataRoot, { claudeRoot, codexRoot, antigravityRoot: null, cipher: wrongCipher }),
    err => err instanceof ContextMemoryError && err.code === 'incompatible-store',
  );
  assert.equal(existsSync(memPath), true);

  writeFileSync(memPath, '{corrupt-memory', 'utf8');
  assert.throws(
    () => new ContextMemoryService(dataRoot, { claudeRoot, codexRoot, antigravityRoot: null, cipher }),
    err => err instanceof ContextMemoryError && err.code === 'incompatible-store',
  );
  assert.equal(existsSync(memPath), false);
  assert.equal(
    readdirSync(join(dataRoot, 'context-memory')).some(n => n.startsWith('context-memory-v1.json.corrupt-')),
    true,
  );

  // D. ForgeService (propaga StoreDecryptionError/errores de lectura sin cuarentena, pero pone en cuarentena JSON corrupto)
  const forge = new ForgeService({ dataRoot });
  await forge.getSnapshot();
  const forgeBefore = readFileSync(forge.statePath, 'utf8');

  // Archivo con sobre enc:v1 en forge-state-v1.json -> StoreDecryptionError sin cuarentena ni sobrescritura
  writePossiblyEncryptedJsonFile(forge.statePath, JSON.parse(forgeBefore), { cipher, keepBackups: 0 });
  const encryptedForgeBytes = readFileSync(forge.statePath);
  await assert.rejects(() => forge.getSnapshot(), StoreDecryptionError);
  assert.deepEqual(readFileSync(forge.statePath), encryptedForgeBytes);
  assert.equal(
    readdirSync(join(dataRoot, 'forge')).some(n => n.startsWith('forge-state-v1.json.corrupt-')),
    false,
  );

  // Error de lectura (hardlink nlink > 1) -> propaga ERR_UNSAFE_FILE sin cuarentena ni sobrescritura
  writeFileSync(forge.statePath, forgeBefore, 'utf8');
  const forgeHardlink = join(dataRoot, 'forge', 'forge-hardlink.json');
  linkSync(forge.statePath, forgeHardlink);
  await assert.rejects(
    () => forge.getSnapshot(),
    err => (err as NodeJS.ErrnoException).code === 'ERR_UNSAFE_FILE',
  );
  rmSync(forgeHardlink);
  assert.equal(readFileSync(forge.statePath, 'utf8'), forgeBefore);

  // JSON corrupto en forge-state-v1.json -> cuarentena cache + recuperación limpia
  writeFileSync(forge.statePath, '{corrupt-forge', 'utf8');
  const recoveredForge = await forge.getSnapshot();
  assert.equal(recoveredForge.capabilities.length, 2);
  assert.equal(
    readdirSync(join(dataRoot, 'forge')).some(n => n.startsWith('forge-state-v1.json.corrupt-')),
    true,
  );
});

test('Q-1: ContinuityBackupService cubre stores/árboles nuevos, trusted_schema=OFF y reconcilia ACP cifrado', async t => {
  const src = readFileSync(join(REPO_ROOT, 'packages', 'core', 'src', 'continuity-backup-service.ts'), 'utf8');
  assert.match(src, /VACUUM INTO \?/);
  assert.ok((src.match(/PRAGMA trusted_schema\s*=\s*OFF/g) ?? []).length >= 3);

  for (const required of [
    'authorized-savings-v1.json',
    'forge-suggestions-v1.json',
    'forge/activation-gate-v1.json',
    'forge/capability-registry-v1.json',
    'forge/acquisitions/acquisitions-v1.json',
    'governance/coordinated-release-v1.json',
    'governance/diagnostics-portable-v1.json',
    'governance/power-and-alerts-v1.json',
    'governance/shutdown-drain-v1.json',
    'governance/event-queue-v1.json',
    'artifacts/registry-v1.json',
    'global-quota-coverage-v1.json',
  ]) {
    assert.ok((BACKUP_CANDIDATES as readonly string[]).includes(required), `Falta en BACKUP_CANDIDATES: ${required}`);
  }
  for (const tree of [
    'project-editor/snapshots',
    'artifacts/blobs',
    'forge/acquisitions',
    'governance/repair-receipts',
    'imported',
  ]) {
    assert.ok(TREES.includes(tree), `Falta en TREES: ${tree}`);
  }
  for (const excluded of [
    'api-workers/keys',
    'support',
    'quota-checkpoints',
    '.arconte-data-root',
    'organization.sqlite.initialization.json',
    'bar/desktop-sync.json',
    'vivo',
  ]) {
    assert.ok((EXCLUDED_BACKUP_PATHS as readonly string[]).includes(excluded), `Falta en EXCLUDED_BACKUP_PATHS: ${excluded}`);
  }

  const root = makeTempDir(t, 'arconte-q1-backup-');
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  const cipher = makeTestCipher('backup-cipher');

  // Crear stores nuevos + ACP cifrado con tarea en ejecución
  mkdirSync(join(dataRoot, 'forge', 'acquisitions'), { recursive: true });
  mkdirSync(join(dataRoot, 'artifacts', 'blobs'), { recursive: true });
  mkdirSync(join(dataRoot, 'governance', 'repair-receipts'), { recursive: true });
  writeFileSync(join(dataRoot, 'authorized-savings-v1.json'), '{"version":1}\n', 'utf8');
  writeFileSync(join(dataRoot, 'forge', 'acquisitions', 'acquisitions-v1.json'), '{"version":1}\n', 'utf8');
  writeFileSync(join(dataRoot, 'artifacts', 'registry-v1.json'), '{"version":1}\n', 'utf8');
  writeFileSync(join(dataRoot, 'artifacts', 'blobs', 'blob.txt'), 'artifact-data\n', 'utf8');
  writeFileSync(join(dataRoot, 'governance', 'repair-receipts', 'r1.json'), '{"ok":true}\n', 'utf8');

  mkdirSync(join(dataRoot, 'acp'), { recursive: true });
  writePossiblyEncryptedJsonFile(
    join(dataRoot, 'acp', 'workspace-v1.json'),
    {
      format: 'arconte-acp-workspace',
      version: 1,
      projects: [{
        id: 'p1', name: 'P1', root: projectRoot, createdAt: '2026-12-01T00:00:00.000Z',
        requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null,
      }],
      tasks: [{
        id: 't1', projectId: 'p1', title: 'Live task', createdAt: '2026-12-01T00:00:00.000Z',
        sessionId: 's1', state: 'running', stopReason: null, requestedModel: null, confirmedModel: null, history: [],
      }],
    },
    { cipher },
  );

  const backups = new ContinuityBackupService(dataRoot, '0.1.17', { cipher });
  const created = await backups.createBackup({ label: 'Backup Q1 cifrado' });
  const paths = created.manifest.files.map(f => f.relativePath);
  assert.equal(paths.filter(p => p === 'forge/acquisitions/acquisitions-v1.json').length, 1);
  assert.ok(paths.includes('authorized-savings-v1.json'));
  assert.ok(paths.includes('artifacts/blobs/blob.txt'));
  assert.ok(paths.includes('governance/repair-receipts/r1.json'));

  const verified = await backups.verifyBackup(created.manifest.backupId);
  assert.equal(verified.valid, true);

  // Restauración sin cipher sobre acp/workspace-v1.json en enc:v1 debe fallar cerrado (StoreDecryptionError)
  const backupsNoCipher = new ContinuityBackupService(dataRoot, '0.1.17');
  await assert.rejects(() => backupsNoCipher.restoreBackup(created.manifest.backupId), StoreDecryptionError);

  const restored = await backups.restoreBackup(created.manifest.backupId);
  assert.equal(restored.result.interruptedRunsReconciled, 1);
  const restoredAcp = readAcpWorkspaceSources(dataRoot, { cipher });
  assert.equal(restoredAcp.tasks[0]?.state, 'interrupted');
  assert.equal(JSON.parse(readFileSync(join(dataRoot, 'acp', 'workspace-v1.json'), 'utf8')).encoding, 'enc:v1');

  // Excluir rutas de EXCLUDED_BACKUP_PATHS incluso si existen en dataRoot
  mkdirSync(join(dataRoot, 'api-workers', 'keys'), { recursive: true });
  writeFileSync(join(dataRoot, 'api-workers', 'keys', 'secret.json'), '{"k":1}', 'utf8');
  writeFileSync(join(dataRoot, 'organization.sqlite.initialization.json'), '{"init":true}', 'utf8');
  mkdirSync(join(dataRoot, 'vivo', '0123456789'), { recursive: true });
  writeFileSync(join(dataRoot, 'vivo', '0123456789', 'conversacion.json'), '{}', 'utf8');
  const bkpExcluded = await backups.createBackup({ label: 'Exclusiones' });
  const excludedPaths = bkpExcluded.manifest.files.map(f => f.relativePath);
  assert.equal(excludedPaths.some(p => p.startsWith('api-workers/keys')), false);
  assert.equal(excludedPaths.some(p => p.startsWith('vivo')), false);
  assert.equal(excludedPaths.includes('organization.sqlite.initialization.json'), false);
});

test('S-8: hardening nativo, SBOM enriquecido, licencias MPL-2.0/MIT y ADR 0012', t => {
  const cmake = readFileSync(join(REPO_ROOT, 'packages', 'arconte-bar', 'CMakeLists.txt'), 'utf8');
  assert.match(cmake, /VERSION 1\.0\.1/);
  assert.match(cmake, /\/guard:cf/);
  assert.match(cmake, /\/HIGHENTROPYVA/);
  assert.match(cmake, /\/GUARD:CF/);
  assert.match(cmake, /\/CETCOMPAT/);

  const rc = readFileSync(join(REPO_ROOT, 'packages', 'arconte-bar', 'app.rc'), 'utf8');
  assert.match(rc, /FILEVERSION 1,0,1,0/);
  assert.match(rc, /"1\.0\.1"/);

  const nativeBuild = readFileSync(join(REPO_ROOT, 'build', 'native-progress', 'build.ps1'), 'utf8');
  assert.match(nativeBuild, /\/guard:cf/);
  assert.match(nativeBuild, /\/experimental:deterministic/);
  assert.match(nativeBuild, /\/pathmap:/);
  assert.match(nativeBuild, /\/GUARD:CF/);

  const notices = readFileSync(join(REPO_ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8');
  assert.match(notices, /libical[\s\S]*MPL-2\.0/);
  assert.match(notices, /https:\/\/github\.com\/libical\/libical\/releases\/tag\/v3\.0\.20/);

  const adr0007 = readFileSync(join(REPO_ROOT, 'docs', 'adr', '0007-licencia-publica.md'), 'utf8');
  assert.match(adr0007, /Aceptada/);
  assert.match(adr0007, /MIT/);
  assert.match(adr0007, /MPL-2\.0/);

  const adr0012 = readFileSync(join(REPO_ROOT, 'docs', 'adr', '0012-cifrado-almacenes-en-reposo.md'), 'utf8');
  assert.match(adr0012, /^# ADR 0012/m);
  assert.match(adr0012, /enc:v1/);
  assert.match(adr0012, /Q-4/);

  const dir = makeTempDir(t, 'arconte-s8-sbom-');
  const sbomPath = join(dir, 'arconte.cdx.json');
  const bom = generateSbom(sbomPath);
  for (const [name, version] of [
    ['ArconteBar', '1.0.1'],
    ['ArconteMcp', '1.0.1'],
    ['ArconteProgress', '1.0.1'],
    ['nlohmann/json', '3.12.0'],
    ['zxing-cpp', '2.3.0'],
    ['libzueci', 'embedded'],
    ['libical', '3.0.20'],
    ['egm', '0.1.1'],
    ['crc32.js', '1.2.0'],
  ]) {
    const found = bom.components.find((c: { name: string; version: string }) => c.name === name && c.version === version);
    assert.ok(found, `Falta componente nativo/embebido en SBOM: ${name}@${version}`);
    if (name === 'libical') {
      assert.equal(found.licenses?.[0]?.license?.id, 'MPL-2.0');
    }
  }
});

test('Q-3 wiring: DiagnosticsPortableService y setHostDefaultAcpCipher leen stores cifrados enc:v1', async t => {
  const root = makeTempDir(t, 'arconte-q3-wiring-');
  const dataRoot = join(root, 'data');
  const projectDir = join(root, 'proj');
  const exportPath = join(root, 'portable.json');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  const cipher = makeTestCipher('wiring-seed');

  const acpStore = new AcpWorkspaceStore(dataRoot, { cipher });
  acpStore.state.projects.push({
    id: 'proj-q3-enc',
    name: 'Proyecto Q3 Cifrado',
    root: projectDir,
    createdAt: '2026-12-07T15:00:00.000Z',
    requestedModel: null,
    confirmedModel: null,
    agentVersion: null,
    executablePath: null,
    preferences: {},
  });
  await acpStore.saveAsync();

  const memory = new ContextMemoryService(dataRoot, { cipher });
  memory.importIncremental({ projects: [{ id: 'proj-q3-enc', name: 'Proyecto Q3 Cifrado', root: projectDir }] });

  t.after(() => setHostDefaultAcpCipher(undefined));
  setHostDefaultAcpCipher(cipher);
  const sources = readAcpWorkspaceSources(dataRoot);
  assert.equal(sources.projects.length, 1);
  assert.equal(sources.projects[0]?.id, 'proj-q3-enc');

  const diag = new DiagnosticsPortableService(dataRoot, { cipher });
  const report = await diag.runIntegrationDiagnostics({});
  const memoryEntry = report.stores.find(entry => entry.id === 'context-memory');
  assert.equal(memoryEntry?.status, 'verified');

  const exported = await diag.exportPortableBundle({
    projectId: 'proj-q3-enc',
    projectName: 'Proyecto Q3 Cifrado',
    outputPath: exportPath,
  });
  assert.equal(exported.itemCounts.acpProjects, 1);
});
