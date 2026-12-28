import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { cpSync, existsSync, lstatSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { DeliverablesService } from '../../packages/core/src/deliverables-service.ts';
import { WorkQueueService } from '../../packages/core/src/work-queue-service.ts';
import { WorkflowStudioService, readGateArchive } from '../../packages/core/src/workflow-studio-service.ts';
import { migrate } from '../../packages/storage/src/migrations/index.ts';
import { OrganizationStore } from '../../packages/storage/src/organization-store.ts';
import { openHarnessDatabase } from '../../packages/storage/src/harness-store.ts';
import { dirname, join } from 'node:path';
import { ArconteHubService } from '../../packages/core/src/arconte-hub-service.ts';
import test from 'node:test';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';
import { ContextMemoryService } from '../../packages/core/src/context-memory-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';

test('PolicyBrokerService M3 gestiona permisos persistentes, revocacion, alcance de rutas y frontera imported-untrusted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-policy-m3-'));
  try {
    const dataRoot = join(root, 'data');
    const allowedDir = join(root, 'proyecto-seguro');
    const outsideDir = join(root, 'ajeno');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(allowedDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const targetInside = join(allowedDir, 'notas.md');
    const targetOutside = join(outsideDir, 'secreto.txt');
    writeFileSync(targetInside, 'contenido valido', 'utf8');
    writeFileSync(targetOutside, 'no autorizado', 'utf8');

    const broker = new PolicyBrokerService(dataRoot);
    const deniedUntrusted = await broker.evaluateAccess({
      projectId: 'proj-1',
      agentId: 'claude-code',
      capability: 'file-read',
      targetPath: targetInside,
      authority: 'imported-untrusted',
    });
    assert.equal(deniedUntrusted.allowed, false);

    const grantedSnap = await broker.grantPermission({
      projectId: 'proj-1',
      agentId: 'claude-code',
      capability: 'file-read',
      pathScope: allowedDir,
      reason: 'Lectura del repositorio asignado',
    });
    const activeGrant = grantedSnap.grants[0]!;
    assert.equal(activeGrant.status, 'active');

    const evalInside = await broker.evaluateAccess({
      projectId: 'proj-1',
      agentId: 'claude-code',
      capability: 'file-read',
      targetPath: targetInside,
    });
    assert.equal(evalInside.allowed, true);

    const evalOutside = await broker.evaluateAccess({
      projectId: 'proj-1',
      agentId: 'claude-code',
      capability: 'file-read',
      targetPath: targetOutside,
    });
    assert.equal(evalOutside.allowed, false);

    // Persiste al reabrir servicio desde disco y deja de permitir al revocarse
    const reopened = new PolicyBrokerService(dataRoot);
    await reopened.revokePermission({ grantId: activeGrant.id, reason: 'Fin del encargo' });
    const evalAfterRevoke = await reopened.evaluateAccess({
      projectId: 'proj-1',
      agentId: 'claude-code',
      capability: 'file-read',
      targetPath: targetInside,
    });
    assert.equal(evalAfterRevoke.allowed, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('PolicyBrokerService M3 sella implementacion Plan->Implementacion->Revision, detecta cambios externos y registra cuotas con procedencia', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-workflow-m3-'));
  try {
    const dataRoot = join(root, 'data');
    const codeFile = join(root, 'modulo.ts');
    mkdirSync(dataRoot, { recursive: true });
    writeFileSync(codeFile, 'export const v = 1;\n', 'utf8');

    const broker = new PolicyBrokerService(dataRoot);
    const created = await broker.createWorkflow({
      projectId: 'proj-1',
      title: 'Implementar adaptador M3',
      plannerAgent: 'antigravity',
      implementerAgent: 'codex',
      reviewerAgent: 'claude-code',
    });
    const wfId = created.workflows[0]!.id;

    await broker.recordImplementation({ workflowId: wfId, trackedFilePaths: [codeFile] });
    const cleanReview = await broker.verifyAndReviewWorkflow({ workflowId: wfId, verdict: 'approved' });
    assert.equal(cleanReview.invalidatedByExternalChange, false);
    assert.equal(cleanReview.snapshot.workflows[0]!.stage, 'approved');

    // Simular cambio externo tras la implementacion e intentar nueva revision
    await broker.recordImplementation({ workflowId: wfId, trackedFilePaths: [codeFile] });
    writeFileSync(codeFile, 'export const v = 999; // alterado externamente\n', 'utf8');
    const invalidated = await broker.verifyAndReviewWorkflow({ workflowId: wfId, verdict: 'approved' });
    assert.equal(invalidated.invalidatedByExternalChange, true);
    assert.deepEqual(invalidated.changedFiles, [codeFile]);
    assert.equal(invalidated.snapshot.workflows[0]!.stage, 'invalidated');
    assert.equal(invalidated.snapshot.workflows[0]!.reviewVerdict, 'invalidated-by-external-change');

    // Cuotas honestas sin inventar contadores no reportados
    const quotaSnap = await broker.recordQuotaObservation({
      provider: 'codex',
      state: 'exhausted',
      provenance: 'aviso-codex.json',
      resetNote: '2026-11-20',
    });
    assert.equal(quotaSnap.quotas[0]!.inputTokens, null);
    assert.equal(quotaSnap.quotas[0]!.provenance, 'aviso-codex.json');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ContinuityBackupService M6 crea respaldos con SHA-256, detecta manipulacion y restaura conciliando ejecuciones activas sin repetir efectos', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-backup-m6-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(join(dataRoot, 'cli-agents'), { recursive: true });
    mkdirSync(join(dataRoot, 'acp'), { recursive: true });

    const runsPath = join(dataRoot, 'cli-agents', 'project-runs-v1.json');
    const originalRunState = {
      version: 1,
      runs: [
        {
          id: 'run-in-flight',
          projectId: 'proj-1',
          provider: 'claude-code',
          model: 'claude-fable-5-2',
          file: '',
          prompt: 'Prueba persistida en curso',
          startedAt: '2026-11-19T17:00:00.000Z',
          status: 'running',
          output: '',
          message: null,
          sessionId: null,
        },
      ],
    };
    writeFileSync(runsPath, JSON.stringify(originalRunState, null, 2), 'utf8');

    const policy = new PolicyBrokerService(dataRoot);
    await policy.grantPermission({ projectId: 'proj-1', agentId: 'claude-code', capability: 'file-read' });

    const backups = new ContinuityBackupService(dataRoot, '0.1.14');
    const created = await backups.createBackup({ label: 'Antes de cambio' });
    assert.ok(created.manifest.files.length >= 2);

    const checkValid = await backups.verifyBackup(created.manifest.backupId);
    assert.equal(checkValid.valid, true);

    // Modificar estado actual y restaurar desde el respaldo valido
    writeFileSync(runsPath, JSON.stringify({ version: 1, runs: [] }), 'utf8');
    const restored = await backups.restoreBackup(created.manifest.backupId);
    assert.equal(restored.result.interruptedRunsReconciled, 1);
    assert.ok(existsSync(join(backups.backupsRoot, restored.result.preRestoreBackupId, 'manifest.json')));

    const restoredRuns = JSON.parse(readFileSync(runsPath, 'utf8'));
    assert.equal(restoredRuns.runs[0].status, 'interrupted');

    // Si alguien altera un archivo dentro del respaldo, verifyBackup y restoreBackup lo rechazan
    const backedFile = join(backups.backupsRoot, created.manifest.backupId, 'files', 'cli-agents', 'project-runs-v1.json');
    writeFileSync(backedFile, '{"tampered":true}', 'utf8');
    const checkTampered = await backups.verifyBackup(created.manifest.backupId);
    assert.equal(checkTampered.valid, false);
    assert.ok(checkTampered.tamperedFiles.includes('cli-agents/project-runs-v1.json'));
    await assert.rejects(() => backups.restoreBackup(created.manifest.backupId), /corrupto/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Un alcance concedido no autoriza el destino físico de una carpeta sustituida por una junction', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scope = join(root, 'scope');
  const outside = join(root, 'outside');
  mkdirSync(scope);
  mkdirSync(outside);
  const broker = new PolicyBrokerService(root);
  const grant = { projectId: 'p', agentId: 'codex', capability: 'file-read' } as const;
  await broker.grantPermission({ ...grant, pathScope: scope });
  assert.equal((await broker.evaluateAccess({ ...grant, targetPath: scope })).allowed, true);
  rmdirSync(scope);
  if (!createTestSymlink(t, outside, scope, process.platform === 'win32' ? 'junction' : 'dir')) return;
  for (const targetPath of [outside, join(outside, 'file'), join(scope, 'file')]) {
    assert.equal((await broker.evaluateAccess({ ...grant, targetPath })).allowed, false);
  }
});

test('ContextMemoryService getProjects dinamico reconoce proyectos manuales externos en reassignConversation', () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-m2-getprojects-'));
  try {
    const dataRoot = join(root, 'data');
    const srcDir = join(root, 'claude-src', 'projects', 'demo');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    const logPath = join(srcDir, 'sess-1.jsonl');
    writeFileSync(
      logPath,
      JSON.stringify({
        type: 'user',
        uuid: 'u1',
        sessionId: 'sess-1',
        timestamp: '2026-11-19T17:00:00.000Z',
        message: { role: 'user', content: 'Nota de contexto general.' },
      }) + '\n',
      'utf8',
    );

    const memory = new ContextMemoryService(dataRoot, {
      claudeRoot: join(root, 'claude-src'),
      codexRoot: null,
      getProjects: () => [{ id: 'org-manual-1', name: 'Proyecto Manual Org', root: join(root, 'org-manual') }],
    });
    const imp = memory.importIncremental();
    const convKey = imp.snapshot.conversations[0]!.key;
    const reassigned = memory.reassignConversation({
      conversationKey: convKey,
      projectId: 'org-manual-1',
      reason: 'Proyecto creado solo en Organización',
    });
    assert.equal(reassigned.conversations[0]!.classification.projectId, 'org-manual-1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('PolicyBrokerService rechaza enlaces colgantes (dangling junctions/symlinks) en evaluateAccess y en policy-broker-v1.json', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-policy-symlink-'));
  const junctions: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    const allowedDir = join(root, 'allowed');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(allowedDir, { recursive: true });

    const broker = new PolicyBrokerService(dataRoot);
    await broker.grantPermission({
      projectId: 'proj-sec',
      agentId: 'codex',
      capability: 'file-write',
      pathScope: allowedDir,
      reason: 'Prueba de enlace colgante',
    });

    // Crear junction colgante (destino inexistente): existsSync() devuelve false, pero lstatSync().isSymbolicLink() devuelve true
    const danglingDir = join(allowedDir, 'enlace-colgante');
    symlinkSync(join(root, 'destino-inexistente'), danglingDir, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(danglingDir);

    const deniedDangling = await broker.evaluateAccess({
      projectId: 'proj-sec',
      agentId: 'codex',
      capability: 'file-write',
      targetPath: join(danglingDir, 'nuevo.ts'),
    });
    assert.equal(deniedDangling.allowed, false);
    assert.match(deniedDangling.reason, /enlaces simbólicos/i);

    // Tambien rechaza si la carpeta policy/ dentro de dataRoot es reemplazada por una junction
    const linkedDataRoot = join(root, 'linked-data');
    const realOutside = join(root, 'outside-policy');
    mkdirSync(linkedDataRoot, { recursive: true });
    mkdirSync(realOutside, { recursive: true });
    const policyJunction = join(linkedDataRoot, 'policy');
    symlinkSync(realOutside, policyJunction, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(policyJunction);

    const tamperedBroker = new PolicyBrokerService(linkedDataRoot);
    await assert.rejects(() => tamperedBroker.getSnapshot(), /carpeta debe ser real|enlaces/i);

    const backupSvc = new ContinuityBackupService(dataRoot, '0.1.16');
    await assert.rejects(() => backupSvc.verifyBackup('..'), /inválido|backupsRoot/i);
    await assert.rejects(() => backupSvc.restoreBackup('.'), /inválido|backupsRoot/i);
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        /* ignore cleanup errors */
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('Continuidad conserva índices, blobs y evidencia al mover un respaldo; detecta omisiones con manifiesto válido', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-backup-tree-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'original'), fresh = join(root, 'nuevo'), project = join(root, 'project');
  for (const path of [data, fresh, project]) mkdirSync(path);
  const options = { getProjects: () => [{ id: 'p', name: 'Proyecto', root: project }] };
  const content = '{"unaltered":true}';
  const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
  const { deliverable } = await new DeliverablesService(data, options).createDeliverable({
    projectId: 'p', title: 'Archivo', relativePath: 'nota.json', content,
    provenance: { kind: 'user-authored', authority: 'local-authored', sourceNote: 'Inicial', sourceRunId: null, model: null, agentId: null },
  });
  const queue = new WorkQueueService(data, options);
  const { item } = await queue.enqueueTask({ projectId: 'p', title: 'Tarea', worktreeKey: 'w', assignedAgent: 'codex' });
  const { restorePoint } = await queue.createTaskRestorePoint({ queueItemId: item.id, relativePaths: ['nota.json'] });
  const studio = new WorkflowStudioService(data, options);
  const { run } = await studio.instantiateWorkflow({ templateId: 'builtin-parallel-impl-review', projectId: 'p', title: 'Sellado' });
  await studio.startStep({ runId: run.id, stepId: 'plan' });
  await studio.completeStep({ runId: run.id, stepId: 'plan', trackedFilePaths: ['nota.json'] });
  const service = new ContinuityBackupService(data);
  const { manifest } = await service.createBackup();
  assert.equal(manifest.schemaVersion, 2);
  const expected = ['deliverables/snapshots/' + deliverable.id + '/v1.txt',
    'work-queue/restore-points/' + restorePoint.restorePointId + '/manifest.json',
    'work-queue/restore-points/' + restorePoint.restorePointId + '/files/nota.json', 'workflows/evidence/' + digest(content) + '.json'];
  for (const rel of expected) assert.equal(manifest.files.find(f => f.relativePath === rel)?.sha256, digest(readFileSync(join(data, rel))));
  cpSync(service.backupsRoot, join(fresh, 'backups'), { recursive: true });
  rmSync(data, { recursive: true });
  const restored = new ContinuityBackupService(fresh);
  assert.equal((await restored.verifyBackup(manifest.backupId)).valid, true);
  await restored.restoreBackup(manifest.backupId);
  const version = await new DeliverablesService(fresh, options).getVersionContent(deliverable.id, 1);
  assert.equal(version.content, content);
  assert.equal(readGateArchive(fresh, digest(content)), content);
  writeFileSync(join(project, 'nota.json'), 'modificado');
  await new WorkQueueService(fresh, options).restoreTaskPoint({ restorePointId: restorePoint.restorePointId });
  assert.equal(readFileSync(join(project, 'nota.json'), 'utf8'), content);
  rmSync(join(fresh, expected[0]!));
  const damagedSource = await restored.createBackup();
  assert.deepEqual(damagedSource.manifest.declaredMissing, [expected[0]]);
  assert.equal((await restored.verifyBackup(damagedSource.manifest.backupId)).status, 'verified-with-omissions');
  const applied = await restored.restoreBackup(manifest.backupId);
  assert.equal((await restored.verifyBackup(applied.result.preRestoreBackupId)).status, 'verified-with-omissions');
  const undo = await restored.restoreBackup(applied.result.preRestoreBackupId);
  assert.equal(undo.result.mode, 'partial');
  assert.equal(existsSync(join(fresh, expected[0]!)), false);
  assert.ok(existsSync(join(undo.result.reservePath, 'originals', expected[0]!)));
  await restored.restoreBackup(manifest.backupId);
  assert.equal((await new DeliverablesService(fresh, options).getVersionContent(deliverable.id, 1)).content, content);
  const { manifestSha256: _, ...base } = manifest;
  const manifestPath = join(restored.backupsRoot, manifest.backupId, 'manifest.json');
  for (const omitted of expected) {
    const files = base.files.filter(entry => entry.relativePath !== omitted).sort((a, b) => a.relativePath < b.relativePath ? -1 : 1);
    const incomplete = { ...base, files };
    writeFileSync(manifestPath, JSON.stringify({ ...incomplete, manifestSha256: digest(JSON.stringify(incomplete)) }));
    const check = await restored.verifyBackup(manifest.backupId);
    assert.equal(check.valid, false);
    assert.ok(check.missingFiles.includes(omitted), check.detail);
    assert.equal(check.status, 'corrupt');
    assert.ok((await restored.getSnapshot()).backups.some(row => row.backupId === manifest.backupId));
    await assert.rejects(restored.restoreBackup(manifest.backupId), /abortada/);
  }
  const legacyRoot = join(root, 'historico');
  const copy = join(legacyRoot, 'backups', manifest.backupId);
  cpSync(join(restored.backupsRoot, manifest.backupId), copy, { recursive: true });
  const files = base.files.filter(entry => !expected.includes(entry.relativePath) && entry.relativePath !== 'harness-v1.sqlite')
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  for (const omitted of expected) rmSync(join(copy, 'files', omitted));
  const legacy = { ...base, schemaVersion: 1, files };
  writeFileSync(join(copy, 'manifest.json'), JSON.stringify({ ...legacy, manifestSha256: digest(JSON.stringify(legacy)) }));
  const old = new ContinuityBackupService(legacyRoot);
  const check = await old.verifyBackup(manifest.backupId);
  assert.equal(check.valid, false);
  assert.equal(check.status, 'incomplete-legacy');
  assert.deepEqual(new Set(check.missingFiles), new Set(expected));
  assert.match(check.detail, /histórico incompleto/);
  for (const rel of expected) {
    mkdirSync(dirname(join(legacyRoot, rel)), { recursive: true });
    cpSync(join(fresh, rel), join(legacyRoot, rel));
  }
  const hubOptions = { ...options, enabled: true };
  const attachment = join(project, 'recibido.txt');
  writeFileSync(attachment, 'adjunto');
  await new ArconteHubService(legacyRoot, hubOptions).receiveFileTransfer({
    requestId: 'recibido', projectId: 'p', sourcePath: attachment, mode: 'copy',
  });
  const retained = ['collaboration/collaboration-v1.json', 'team-execution/team-runs-v1.json'];
  for (const rel of retained) {
    mkdirSync(dirname(join(legacyRoot, rel)), { recursive: true });
    writeFileSync(join(legacyRoot, rel), '{}');
  }
  const { result } = await old.restoreBackup(manifest.backupId);
  assert.equal(result.mode, 'partial');
  assert.deepEqual(result.missingFiles, check.missingFiles);
  for (const rel of expected) assert.ok(result.detail.includes(rel));
  assert.match(result.detail, /Restauración parcial/);
  assert.doesNotMatch(result.detail, /verificad|completo/i);
  assert.ok(existsSync(join(legacyRoot, 'deliverables', 'deliverables-v1.json')));
  assert.equal((await new DeliverablesService(legacyRoot, options).getVersionContent(deliverable.id, 1)).content, content);
  assert.equal(readGateArchive(legacyRoot, digest(content)), content);
  await new WorkQueueService(legacyRoot, options).restoreTaskPoint({ restorePointId: restorePoint.restorePointId });
  const { items } = await new ArconteHubService(legacyRoot, hubOptions).getSnapshot();
  const attachmentItem = items.find(entry => entry.requestId === 'recibido');
  assert.ok(attachmentItem?.entryType === 'file-transfer' && attachmentItem.storedPath);
  assert.equal(readFileSync(attachmentItem.storedPath, 'utf8'), 'adjunto');
  for (const rel of retained) assert.equal(readFileSync(join(legacyRoot, rel), 'utf8'), '{}');
  const index = join(copy, 'files', 'deliverables', 'deliverables-v1.json');
  writeFileSync(index, 'alterado');
  assert.equal((await old.verifyBackup(manifest.backupId)).status, 'corrupt');
  await assert.rejects(old.restoreBackup(manifest.backupId), /abortada/);
  rmSync(index);
  assert.equal((await old.verifyBackup(manifest.backupId)).status, 'corrupt');
  await assert.rejects(old.restoreBackup(manifest.backupId), /abortada/);
});

test('Continuidad captura WAL de tres bases abiertas y restaura con nuevos permisos y fencing tokens', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-backup-wal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'original'), fresh = join(root, 'nuevo');
  mkdirSync(data); mkdirSync(fresh);
  const primary = new DatabaseSync(join(data, 'arconte.sqlite'));
  migrate(primary);
  const org = new OrganizationStore(data).database;
  const harness = openHarnessDatabase(join(data, 'harness-v1.sqlite'));
  try {
    for (const db of [primary, org]) db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
    primary.exec("INSERT INTO tasks VALUES ('t','confirmado','w','hoy')");
    org.exec("INSERT INTO entities (id,kind,name,revision,createdAt,updatedAt) VALUES ('p','product','confirmado',0,'hoy','hoy')");
    harness.exec("PRAGMA wal_autocheckpoint=0; INSERT INTO task_specs VALUES ('checkpoint', '{}')");
    const queue = new WorkQueueService(data, { harnessDatabase: harness });
    const req = { projectRoot: root, workspaceId: 'w', agentId: 'codex', runId: 'r', ttlMs: 120000 };
    const lease = queue.acquireLease(req);
    const policy = new PolicyBrokerService(data);
    const grant = { projectId: 'p', agentId: 'codex', capability: 'file-read' } as const;
    await policy.grantPermission(grant);
    policy.rememberChatText('d'.repeat(64), { agent:'codex', model:'prueba', projectId:'p', mode:'direct', accountHint:'f'.repeat(8) });
    assert.equal((await policy.getSnapshot()).chatGrants?.length, 1);
    const backups = new ContinuityBackupService(data);
    const { manifest } = await backups.createBackup();
    for (const name of ['arconte.sqlite', 'organization.sqlite', 'harness-v1.sqlite']) {
      assert.ok(existsSync(join(data, name + '-wal')));
      assert.ok(manifest.files.some(entry => entry.relativePath === name));
      assert.ok(!manifest.files.some(entry => entry.relativePath === name + '-wal'));
    }
    const later = queue.renewLease(lease, 120000);
    const second = await policy.grantPermission({ ...grant, projectId: 'despues' });
    await assert.rejects(backups.restoreBackup(manifest.backupId), /Cierra las conexiones SQLite/);
    assert.deepEqual((await policy.getSnapshot()).grants, second.grants);
    cpSync(join(backups.backupsRoot, manifest.backupId), join(fresh, 'backups', manifest.backupId), { recursive: true });
    await new ContinuityBackupService(fresh).restoreBackup(manifest.backupId);
    for (const name of ['arconte.sqlite', 'organization.sqlite', 'harness-v1.sqlite']) {
      const db = new DatabaseSync(join(fresh, name), { readOnly: true });
      try {
        assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
        if (name === 'harness-v1.sqlite') assert.equal(db.prepare('SELECT taskId FROM task_specs').get()?.taskId, 'checkpoint');
        else if (name === 'arconte.sqlite') assert.equal(db.prepare('SELECT title FROM tasks').get()?.title, 'confirmado');
        else assert.equal(db.prepare('SELECT name FROM entities').get()?.name, 'confirmado');
      } finally { db.close(); }
    }
    const next = new WorkQueueService(fresh);
    assert.throws(() => next.renewLease(lease, 1000), /stale/);
    const replacement = next.acquireLease(req);
    assert.ok(replacement.fencingToken > later.fencingToken);
    assert.throws(() => next.renewLease(later, 1000), /stale/);
    const reopened = new PolicyBrokerService(fresh);
    assert.equal((await reopened.getSnapshot()).grants[0]?.status, 'revoked');
    assert.equal((await reopened.getSnapshot()).chatGrants, undefined);
    assert.equal((await reopened.evaluateAccess(grant)).allowed, false);
  } finally {
    harness.close(); org.close(); primary.close();
  }
});

test('Continuidad lee un respaldo v1 anterior con WAL y restaura sus datos sin publicar SHM', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-backup-legacy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data'), backupId = 'bkp-historico';
  const filesDir = join(data, 'backups', backupId, 'files');
  mkdirSync(filesDir, { recursive: true });
  const legacyPath = join(root, 'arconte.sqlite');
  const legacyDb = new DatabaseSync(legacyPath);
  const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
  try {
    migrate(legacyDb);
    legacyDb.exec("PRAGMA application_id=0; PRAGMA wal_autocheckpoint=0; INSERT INTO tasks VALUES ('t','histórico','w','hoy')");
    const files = ['', '-wal', '-shm'].map(suffix => {
      const relativePath = 'arconte.sqlite' + suffix;
      const bytes = readFileSync(legacyPath + suffix);
      writeFileSync(join(filesDir, relativePath), bytes);
      return { relativePath, sizeBytes: bytes.length, sha256: digest(bytes) };
    }).sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    const header = { backupId, schemaVersion: 1, appVersion: '0.1.14', createdAt: '2026-11-19T00:00:00.000Z', label: 'Histórico', files };
    writeFileSync(join(data, 'backups', backupId, 'manifest.json'), JSON.stringify({ ...header, manifestSha256: digest(JSON.stringify(header)) }));
  } finally { legacyDb.close(); }
  const backups = new ContinuityBackupService(data);
  const check = await backups.verifyBackup(backupId);
  assert.equal(check.valid, false);
  assert.equal(check.status, 'incomplete-legacy');
  assert.deepEqual(check.missingFiles, []);
  assert.match(check.detail, /Sin referencias faltantes identificadas/);
  const { result } = await backups.restoreBackup(backupId);
  assert.equal(result.mode, 'partial');
  assert.deepEqual(result.missingFiles, []);
  assert.match(result.detail, /Restauración parcial/);
  assert.match(result.detail, /Sin referencias faltantes identificadas/);
  assert.equal(existsSync(join(data, 'arconte.sqlite-shm')), false);
  assert.equal(existsSync(join(data, 'arconte.sqlite-wal')), false);
  const restored = new DatabaseSync(join(data, 'arconte.sqlite'), { readOnly: true });
  try { assert.equal(restored.prepare('SELECT title FROM tasks').get()?.title, 'histórico'); } finally { restored.close(); }
});

test('Continuidad rotula íntegro, corrupto e incompleto con el conteo de referencias históricas', async t => {
  const { registerHooks } = await import('node:module');
  const { transformSync } = await import('esbuild');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const renderer = new URL('../../apps/desktop/src/renderer/', import.meta.url);
  const hook = registerHooks({ load(url, context, next) {
    if (!url.startsWith(renderer.href) || !url.endsWith('.tsx')) return next(url, context);
    const { code } = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'tsx', format: 'esm', jsx: 'automatic' });
    return { format: 'module', source: code, shortCircuit: true };
  } });
  t.after(() => hook.deregister());
  const { BackupVerificationNotice } = await import('../../apps/desktop/src/renderer/governance/continuity.tsx');
  for (const [status, missingFiles, label] of [
    ['verified', [], 'Íntegro'], ['corrupt', ['alterado'], 'Corrupto'],
    ['incomplete-legacy', [], 'Incompleto (formato anterior, 0 referencias sin archivo)'],
    ['incomplete-legacy', ['nota'], 'Incompleto (formato anterior, 1 referencia sin archivo)'],
    ['incomplete-legacy', ['nota', 'copia'], 'Incompleto (formato anterior, 2 referencias sin archivo)'],
  ] as const) {
    const html = renderToStaticMarkup(createElement(BackupVerificationNotice, { result: {
      backupId: 'bkp', status, valid: status === 'verified', checkedFiles: 1, tamperedFiles: [],
      missingFiles: [...missingFiles], detail: missingFiles.join(', '),
    } }));
    assert.ok(html.includes('<strong>' + label + '</strong>'), html);
    assert.ok(html.includes(missingFiles.join(', ')));
  }
});

test('Una base ilegible se aparta byte por byte en una reserva cruda y se publica SQLite íntegro', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-reserve-corrupt-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const svc = new ContinuityBackupService(root), org = join(root, 'organization.sqlite');
  const db = new OrganizationStore(root);
  db.database.exec("INSERT INTO entities (id,kind,name,revision,createdAt,updatedAt) VALUES ('p','product','respaldo',0,'hoy','hoy')");
  db.close();
  const {manifest} = await svc.createBackup();
  const broken = Buffer.from('preimagen ilegible\0sin perder bytes');
  writeFileSync(org, broken);
  const {result} = await svc.restoreBackup(manifest.backupId);
  assert.equal(result.reserveKind, 'raw');
  assert.ok(result.detail.includes(result.reservePath));
  assert.match(result.detail, /cruda sin verificar/);
  assert.deepEqual(readFileSync(join(result.reservePath, 'files', 'organization.sqlite')), broken);
  assert.ok(!existsSync(join(result.reservePath, 'manifest.json')));
  assert.deepEqual(readFileSync(join(result.reservePath, 'originals', 'organization.sqlite')), broken);
  const fixed = new DatabaseSync(org,{readOnly:true});
  try {
    assert.equal(fixed.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.equal(fixed.prepare('SELECT name FROM entities').get()?.name, 'respaldo');
  } finally { fixed.close(); }
  // Even a newly sealed manifest cannot make invalid SQLite a usable replacement.
  const dir = join(svc.backupsRoot, manifest.backupId);
  writeFileSync(join(dir, 'files', 'organization.sqlite'), broken);
  const {manifestSha256: unused, ...base} = manifest;
  const sha = (data: Buffer|string) => createHash('sha256').update(data).digest('hex');
  const forged = {...base, files:[{relativePath:'organization.sqlite', sizeBytes:broken.length, sha256:sha(broken)}]};
  writeFileSync(join(dir,'manifest.json'), JSON.stringify({...forged,manifestSha256:sha(JSON.stringify(forged))}));
  const before = readdirSync(svc.backupsRoot);
  await assert.rejects(svc.restoreBackup(manifest.backupId), /database|SQLite/i);
  assert.deepEqual(readdirSync(svc.backupsRoot),before);
});

test('Una carpeta gestionada enlazada queda en la reserva y la restauración no sigue el enlace', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-reserve-link-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const live = join(root,'perfil'), other = join(root,'externo');
  mkdirSync(join(live,'workflows','evidence'),{recursive:true}); mkdirSync(other);
  const marker = 'centinela';
  writeFileSync(join(other,'externo.txt'), marker);
  writeFileSync(join(live,'workflows','evidence','real.json'), '[]');
  const svc = new ContinuityBackupService(live);
  const {manifest} = await svc.createBackup();
  rmSync(join(live,'workflows'),{recursive:true});
  symlinkSync(other, join(live,'workflows'), process.platform==='win32' ? 'junction' : 'dir');
  const {result} = await svc.restoreBackup(manifest.backupId);
  assert.equal(result.reserveKind,'raw');
  assert.ok(lstatSync(join(result.reservePath,'originals','workflows')).isSymbolicLink());
  assert.equal(readFileSync(join(live,'workflows','evidence','real.json'),'utf8'),'[]');
  assert.deepEqual(readdirSync(other),['externo.txt']);
  assert.equal(readFileSync(join(other,'externo.txt'),'utf8'),marker);
});

for (const schemaVersion of [1,2] as const) {
  test('El respaldo v'+schemaVersion+' sin arnés conserva sus filas actuales y retira cada lease', async t => {
    const root = mkdtempSync(join(tmpdir(), 'arconte-keep-harness-'));
    t.after(() => rmSync(root, {recursive:true, force:true}));
    const svc = new ContinuityBackupService(root);
    const {manifest} = await svc.createBackup();
    if (schemaVersion===1) {
      const {manifestSha256: unused,...base} = manifest;
      const old = {...base, schemaVersion};
      writeFileSync(join(svc.backupsRoot,manifest.backupId,'manifest.json'),
        JSON.stringify({...old,manifestSha256:createHash('sha256').update(JSON.stringify(old)).digest('hex')}));
    }
    const path = join(root,'harness-v1.sqlite'), harness = openHarnessDatabase(path);
    const request = { projectRoot:root, workspaceId:'w', agentId:'codex', runId:'r', ttlMs:120000 };
    const queue = new WorkQueueService(root,{harnessDatabase:harness});
    const lease = queue.acquireLease(request);
    harness.exec("INSERT INTO task_specs VALUES ('t','{}'); INSERT INTO run_controls VALUES ('r','{}'); INSERT INTO run_checkpoints VALUES ('r','{}'); INSERT INTO evidences VALUES ('r','c','codex','ok','one','sha',null,0)");
    harness.close();
    const policy = new PolicyBrokerService(root);
    await policy.grantPermission({projectId:'p',agentId:'codex',capability:'file-read'});
    const {result} = await svc.restoreBackup(manifest.backupId);
    assert.equal(result.preservedHarness,true);
    assert.equal(result.mode,schemaVersion===1 ? 'partial':'complete');
    assert.match(result.detail,/conservó el arnés/);
    assert.ok(existsSync(join(result.reservePath,'originals','policy','policy-broker-v1.json')));
    const grants = (await new PolicyBrokerService(root).getSnapshot()).grants;
    assert.deepEqual(grants.map(grant => grant.status), schemaVersion === 1 ? ['revoked'] : []);
    const reopened = openHarnessDatabase(path);
    try {
      for (const table of ['task_specs','run_controls','run_checkpoints','evidences'])
        assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM '+table).get()?.n,1);
      const next = new WorkQueueService(root,{harnessDatabase:reopened});
      assert.throws(() => next.renewLease(lease,1000),/stale/);
      assert.ok(next.acquireLease(request).fencingToken>lease.fencingToken);
    } finally {reopened.close();}
  });
}

test('Arnés ilegible y omitido conserva los bytes y aborta antes de publicar; con imagen sana informa del máximo desconocido', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-unreadable-harness-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const svc = new ContinuityBackupService(root), path = join(root,'harness-v1.sqlite');
  const absent = (await svc.createBackup()).manifest;
  openHarnessDatabase(path).close();
  const sound = (await svc.createBackup()).manifest;
  const bad = Buffer.from('arnés local ilegible'); writeFileSync(path,bad);
  await assert.rejects(svc.restoreBackup(absent.backupId),/respaldo con arnés sano.*ARCONTE_DATA_DIR.*backups/);
  assert.deepEqual(readFileSync(path),bad);
  const raw = readdirSync(svc.backupsRoot).find(d => d.startsWith('raw-'))!;
  assert.deepEqual(readFileSync(join(svc.backupsRoot,raw,'files','harness-v1.sqlite')),bad);
  const {result} = await svc.restoreBackup(sound.backupId);
  assert.match(result.detail,/secuencia máxima/);
  assert.equal(result.reserveKind,'raw');
  assert.deepEqual(readFileSync(join(result.reservePath,'files','harness-v1.sqlite')),bad);
});

test('Índices de colaboración, equipo e Arconte Hub viajan con sus copias, sin resucitar permisos ni tocar archivos ajenos', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-three-stores-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const from = join(root,'origen'), to = join(root,'destino'), proj = join(root,'p');
  for (const path of [from,to,proj]) mkdirSync(path);
  const hub = new ArconteHubService(from,{enabled:true,getProjects:()=>[{id:'p',name:'P',root:proj}]});
  const source = join(proj,'nota.txt'); writeFileSync(source,'texto');
  for (const mode of ['copy','reference'] as const)
    await hub.receiveFileTransfer({requestId:'solicitud-'+mode,projectId:'p',sourcePath:source,mode});
  const collab = 'collaboration/collaboration-v1.json', teams = 'team-execution/team-runs-v1.json';
  const bundle = 'bundle-c3859a3f-0340-4a35-9c69-cfe31315cadd';
  const decision = {version:1,updatedAt:new Date().toISOString(),handoffs:[],decisionHistory:[{id:'decisión'}]};
  const run = {id:'trabajo',permissionBundleId:bundle};
  for (const [rel, value] of [[collab,decision],[teams,{version:1,runs:[run]}]] as const) {
    mkdirSync(dirname(join(from,rel)),{recursive:true}); writeFileSync(join(from,rel),JSON.stringify(value));
  }
  const svc = new ContinuityBackupService(from), {manifest} = await svc.createBackup();
  for (const rel of [collab,teams,'local-bridge/local-bridge-v1.json','local-bridge/files/solicitud-copy-nota.txt'])
    assert.ok(manifest.files.some(f=>f.relativePath===rel),rel);
  assert.ok(!manifest.files.some(f => f.relativePath.includes('solicitud-reference-')));
  cpSync(svc.backupsRoot,join(to,'backups'),{recursive:true}); rmSync(from,{recursive:true});
  rmSync(source);
  const policy = join('team-execution',bundle,'policy','policy-broker-v1.json');
  mkdirSync(dirname(join(to,policy)),{recursive:true}); writeFileSync(join(to,policy),'{"grants":["anterior"]}');
  writeFileSync(join(to,'ajeno.txt'),'ajeno');
  const extra = 'local-bridge/files/sobrante.txt';
  mkdirSync(dirname(join(to, extra)), { recursive: true });
  writeFileSync(join(to, extra), 'anterior');
  const result = (await new ContinuityBackupService(to).restoreBackup(manifest.backupId)).result;
  assert.ok(result.detail.includes(extra));
  assert.ok(result.detail.includes('team-execution/' + bundle));
  assert.ok(result.detail.includes(join(result.reservePath, 'originals')));
  assert.equal(readFileSync(join(result.reservePath, 'originals', extra), 'utf8'), 'anterior');
  assert.deepEqual(JSON.parse(readFileSync(join(to,collab),'utf8')),decision);
  assert.deepEqual(JSON.parse(readFileSync(join(to,teams),'utf8')).runs,[{...run,permissionBundleId:null}]);
  assert.equal(existsSync(join(to,policy)),false);
  assert.equal(readFileSync(join(result.reservePath,'originals',policy),'utf8'),'{"grants":["anterior"]}');
  const items = JSON.parse(readFileSync(join(to,'local-bridge','local-bridge-v1.json'),'utf8')).items;
  const item = items.find((entry:{mode:string})=>entry.mode==='copy');
  assert.equal(item.storedPath,join(to,'local-bridge','files','solicitud-copy-nota.txt'));
  assert.equal(readFileSync(item.storedPath,'utf8'),'texto');
  assert.equal(items.find((entry:{mode:string})=>entry.mode==='reference').storedPath,null);
  assert.equal(readFileSync(join(to,'ajeno.txt'),'utf8'),'ajeno');
});

test('La huella v2 de ñandu.txt y nz.txt se conserva al cambiar la intercalación regional', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-orden-canonico-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const dir = join(root,'work-queue','restore-points','p','files');
  mkdirSync(dir,{recursive:true});
  for (const name of ['ñandu.txt','nz.txt','ä.txt','z.txt']) writeFileSync(join(dir,name),name);
  const international = String.prototype.localeCompare;
  const mock = t.mock.method(String.prototype,'localeCompare',function(this:string, other:string) {
    return international.call(this,other,'es');
  });
  const svc = new ContinuityBackupService(root);
  const {manifest} = await svc.createBackup();
  mock.mock.mockImplementation(function(this:string, other:string) {return international.call(this,other,'sv');});
  assert.equal((await svc.verifyBackup(manifest.backupId)).status,'verified');
  assert.ok(intlOrder('es')!==intlOrder('sv'));
  function intlOrder(locale: string) {
    return manifest.files.map(f=>f.relativePath).sort(new Intl.Collator(locale).compare).join('|');
  }
});

test('La compuerta anterior al archivo de evidencia produce una copia v2 reversible con ausencia sellada', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-gate-before-archive-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const svc = new ContinuityBackupService(root), digest = 'a'.repeat(64);
  const index = 'workflows/workflow-studio-v1.json', missing = 'workflows/evidence/'+digest+'.json';
  mkdirSync(join(root,'workflows'));
  writeFileSync(join(root,index),JSON.stringify({runs:[{id:'anterior',steps:[
    {id:'implementación',gateRequiresApproval:true,trackedFiles:[{path:'original.txt',sha256AtImplementation:digest}]}]}]}));
  const {manifest} = await svc.createBackup();
  assert.deepEqual(manifest.declaredMissing,[missing]);
  assert.deepEqual((await svc.verifyBackup(manifest.backupId)).missingFiles,[missing]);
  const {result} = await svc.restoreBackup(manifest.backupId);
  assert.match(result.detail,/ausencias declaradas/);
  assert.deepEqual((await svc.restoreBackup(result.preRestoreBackupId)).result.missingFiles,[missing]);
  const dir = join(svc.backupsRoot,manifest.backupId);
  const {manifestSha256: unused,...base} = manifest;
  for (const declaredMissing of [[],[missing,'workflows/evidence/extra.json']]) {
    const wrong = {...base,declaredMissing};
    writeFileSync(join(dir,'manifest.json'),JSON.stringify({...wrong,manifestSha256:createHash('sha256').update(JSON.stringify(wrong)).digest('hex')}));
    const result = await svc.verifyBackup(manifest.backupId);
    assert.equal(result.status,'corrupt');
    assert.ok(result.tamperedFiles.includes('manifest.json'));
  }
  writeFileSync(join(dir,'manifest.json'),JSON.stringify(manifest));
  rmSync(join(dir,'files',index));
  assert.equal((await svc.verifyBackup(manifest.backupId)).status,'corrupt');
});

for (const name of ['arconte.sqlite', 'organization.sqlite']) {
  test('Una versión posterior de ' + name + ' se rechaza antes de publicar o apartar el destino', async t => {
    const root = mkdtempSync(join(tmpdir(), 'arconte-restore-version-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const db = name === 'organization.sqlite' ? new OrganizationStore(root).database : new DatabaseSync(join(root, name));
    let currentVersion: number;
    try {
      if (name === 'arconte.sqlite') migrate(db);
      currentVersion = Number(db.prepare('PRAGMA user_version').get()!.user_version);
      db.exec(`PRAGMA user_version=${currentVersion + 1}`);
    } finally { db.close(); }
    const svc = new ContinuityBackupService(root);
    const { manifest } = await svc.createBackup();
    const active = new DatabaseSync(join(root, name));
    try { active.exec(`PRAGMA user_version=${currentVersion}`); } finally { active.close(); }
    const bytes = readFileSync(join(root, name));
    const before = readdirSync(svc.backupsRoot);
    await assert.rejects(svc.restoreBackup(manifest.backupId), error =>
      error instanceof Error && error.message.includes(name) && /versi[oó]n/i.test(error.message));
    assert.deepEqual(readFileSync(join(root, name)), bytes);
    assert.deepEqual(readdirSync(svc.backupsRoot), before);
  });
}
