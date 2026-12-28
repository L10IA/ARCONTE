import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  classifyArconteHubAuthority,
  arconteHubAllowedFileExtensions,
  arconteHubCapabilities,
  ArconteHubError,
  arconteHubLimits,
  arconteHubProtocolVersion,
  arconteHubSchemaVersion,
} from '../../packages/contracts/src/arconte-hub.ts';
import {
  PowerServiceError,
  type ShutdownIntent,
  type ShutdownState,
} from '../../packages/contracts/src/power.ts';
import { ArconteHubService } from '../../packages/core/src/arconte-hub-service.ts';
import { PowerAndAlertsService } from '../../packages/core/src/power-service.ts';

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

test('E8 H0: contrato, limites, autoridad imported-untrusted, habilitacion opcional y revocabilidad persistente', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-ihub-h0-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const projects = [{ id: 'proj-alpha', name: 'Proyecto Alpha', root: join(root, 'alpha') }];

    const hub = new ArconteHubService(dataRoot, { getProjects: () => projects });
    const initial = await hub.getSnapshot();

    assert.equal(initial.schemaVersion, arconteHubSchemaVersion);
    assert.equal(initial.schemaVersion, 1);
    assert.equal(initial.protocolVersion, arconteHubProtocolVersion);
    assert.equal(initial.protocolVersion, '1.0.0');
    assert.deepEqual(initial.capabilities, [...arconteHubCapabilities]);
    assert.deepEqual(initial.capabilities, ['text-draft', 'image-and-file-transfer', 'project-query']);
    assert.equal(initial.limits.maxTextBytes, 256 * 1024);
    assert.equal(initial.limits.maxFileBytes, 32 * 1024 * 1024);
    assert.deepEqual(initial.limits.allowedExtensions, [...arconteHubAllowedFileExtensions]);
    assert.deepEqual(initial.limits.allowedExtensions, ['.png', '.jpg', '.jpeg', '.webp', '.pdf', '.md', '.txt', '.json']);
    assert.equal(initial.authority, 'imported-untrusted');
    assert.equal(initial.agentTriggered, false);
    assert.equal(initial.enabled, false);
    assert.equal(existsSync(hub.statePath), false, 'getSnapshot no escribe en disco cuando no hay estado previo');

    const authorityDecision = classifyArconteHubAuthority({ authority: 'system', trigger: true });
    assert.equal(authorityDecision.authority, 'imported-untrusted');
    assert.equal(authorityDecision.canAuthorizeActions, false);
    assert.equal(authorityDecision.agentTriggered, false);

    // Mientras este deshabilitado, toda operacion de transferencia o consulta debe fallar
    await assert.rejects(
      () =>
        hub.previewTextTransfer({
          requestId: 'req-disabled-1',
          projectId: 'proj-alpha',
          kind: 'text',
          content: 'Borrador bloqueado',
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'connector-disabled',
    );
    await assert.rejects(
      () =>
        hub.receiveTextTransfer({
          requestId: 'req-disabled-2',
          projectId: 'proj-alpha',
          kind: 'text',
          content: 'Borrador bloqueado',
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'connector-disabled',
    );
    await assert.rejects(
      () => hub.queryFromHub({ projectId: 'proj-alpha' }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'connector-disabled',
    );

    // Habilitar persiste y permite operar; revocar vuelve a bloquear tras reabrir servicio
    const enabledSnap = await hub.setConnectorEnabled(true);
    assert.equal(enabledSnap.enabled, true);
    assert.equal(existsSync(hub.statePath), true);

    const reopened = new ArconteHubService(dataRoot, { getProjects: () => projects });
    assert.equal((await reopened.getSnapshot()).enabled, true);

    const revokedSnap = await reopened.setConnectorEnabled(false);
    assert.equal(revokedSnap.enabled, false);

    const reopenedRevoked = new ArconteHubService(dataRoot, { getProjects: () => projects });
    await assert.rejects(
      () => reopenedRevoked.queryFromHub({}),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'connector-disabled',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E8 H1: previewTextTransfer y cancelTransfer operan solo en memoria sin escribir disco; receiveTextTransfer persiste e idempotencia', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-ihub-h1-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const projects = [
      { id: 'proj-1', name: 'Arconte Desktop', root: join(root, 'arconte') },
      { id: 'proj-2', name: 'Forja Pipeline', root: join(root, 'forja') },
    ];

    // Conector habilitado inicialmente en memoria sin haber escrito estado en disco
    const hub = new ArconteHubService(dataRoot, {
      enabled: true,
      getProjects: () => projects,
    });

    const preview = await hub.previewTextTransfer({
      requestId: 'prev-001',
      projectId: 'proj-1',
      kind: 'markdown',
      title: 'Notas de arquitectura',
      content: '# Encabezado\n- Punto uno\n',
    });
    assert.equal(preview.requestId, 'prev-001');
    assert.equal(preview.authority, 'imported-untrusted');
    assert.equal(preview.agentTriggered, false);
    assert.equal(preview.persistedToDisk, false);
    assert.equal(existsSync(hub.hubDir), false, 'previewTextTransfer no debe crear carpetas ni archivos en disco');
    assert.equal((await hub.getSnapshot()).pendingPreviews.length, 1);

    const cancelled = await hub.cancelTransfer('prev-001');
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.persistedToDisk, false);
    assert.equal(cancelled.snapshot.pendingPreviews.length, 0);
    assert.equal(existsSync(hub.hubDir), false, 'cancelTransfer no debe escribir en disco');

    // Validacion de proyecto desconocido y limite maxTextBytes
    await assert.rejects(
      () =>
        hub.previewTextTransfer({
          requestId: 'prev-bad-proj',
          projectId: 'inexistente',
          kind: 'text',
          content: 'hola',
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'project-not-found',
    );
    await assert.rejects(
      () =>
        hub.previewTextTransfer({
          requestId: 'prev-too-big',
          projectId: 'proj-1',
          kind: 'text',
          content: 'a'.repeat(arconteHubLimits.maxTextBytes + 1),
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'payload-too-large',
    );
    await assert.rejects(
      () =>
        hub.previewTextTransfer({
          requestId: 'prev-bad-link',
          projectId: 'proj-1',
          kind: 'link',
          content: 'javascript:alert(1)',
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'invalid-input',
    );

    // Persistir enlace y texto/markdown via receiveTextTransfer con idempotencia por requestId
    await hub.setConnectorEnabled(true);
    const linkPreview = await hub.previewTextTransfer({
      requestId: 'txt-link-1',
      projectId: 'proj-2',
      kind: 'link',
      title: 'Referencia local',
      content: 'https://example.org/spec',
    });
    assert.equal(linkPreview.persistedToDisk, false);

    // Verificar que preview + cancel sobre estado ya existente tampoco reescribe el archivo en disco
    const beforeMtime = statSync(hub.statePath).mtimeMs;
    const beforeRaw = readFileSync(hub.statePath, 'utf8');
    await hub.previewTextTransfer({
      requestId: 'txt-temp-cancel',
      projectId: 'proj-1',
      kind: 'text',
      content: 'No persistir',
    });
    await hub.cancelTransfer('txt-temp-cancel');
    assert.equal(statSync(hub.statePath).mtimeMs, beforeMtime);
    assert.equal(readFileSync(hub.statePath, 'utf8'), beforeRaw);

    const first = await hub.receiveTextTransfer({
      requestId: 'txt-link-1',
      projectId: 'proj-2',
      kind: 'link',
      title: 'Referencia local',
      content: 'https://example.org/spec',
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.authority, 'imported-untrusted');
    assert.equal(first.agentTriggered, false);
    assert.equal(first.item.entryType, 'text-draft');
    assert.equal(first.item.sha256, sha256('https://example.org/spec'));
    assert.ok(Date.parse(first.item.createdAt) > 0);
    assert.equal(first.snapshot.pendingPreviews.length, 0);
    assert.equal(first.snapshot.items.length, 1);

    // Reintento idempotente incluso desde nueva instancia abierta desde disco
    const reopened = new ArconteHubService(dataRoot, { getProjects: () => projects });
    const duplicate = await reopened.receiveTextTransfer({
      requestId: 'txt-link-1',
      projectId: 'proj-2',
      kind: 'link',
      title: 'Referencia local',
      content: 'https://example.org/spec',
    });
    assert.equal(duplicate.deduplicated, true);
    assert.deepEqual(duplicate.item, first.item);
    assert.equal(duplicate.snapshot.items.length, 1);

    const persisted = JSON.parse(readFileSync(hub.statePath, 'utf8')) as { items: unknown[] };
    assert.equal(persisted.items.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E8 H2: receiveFileTransfer valida symlinks, extensiones, limites, copia con SHA-256 e idempotencia', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-ihub-h2-'));
  const junctions: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    const sourceDir = join(root, 'origen');
    const outsideDir = join(root, 'externo');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(sourceDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const projects = [{ id: 'proj-files', name: 'Arconte Hub Native', root: sourceDir }];
    const hub = new ArconteHubService(dataRoot, { getProjects: () => projects });
    await hub.setConnectorEnabled(true);

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const pngPath = join(sourceDir, 'captura.png');
    const jsonPath = join(sourceDir, 'manifiesto.json');
    const badExtPath = join(sourceDir, 'script.ps1');
    const oversizedPath = join(sourceDir, 'enorme.txt');
    const outsideSecret = join(outsideDir, 'secreto.txt');
    writeFileSync(pngPath, pngBytes);
    writeFileSync(jsonPath, '{"ok":true}\n', 'utf8');
    writeFileSync(badExtPath, 'Write-Host "no"\n', 'utf8');
    writeFileSync(oversizedPath, Buffer.alloc(arconteHubLimits.maxFileBytes + 1, 0x41));
    writeFileSync(outsideSecret, 'contenido via junction', 'utf8');

    // Rechazos de validacion y rutas UNC/dispositivo antes de tocar red
    await assert.rejects(
      () =>
        hub.receiveFileTransfer({
          requestId: 'file-unc-reject',
          projectId: 'proj-files',
          mode: 'reference',
          sourcePath: '\\\\servidor-ajeno\\recurso\\secreto.png',
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'unsafe-source',
    );
    await assert.rejects(
      () =>
        hub.receiveFileTransfer({
          requestId: 'file-device-reject',
          projectId: 'proj-files',
          mode: 'reference',
          sourcePath: '\\\\?\\C:\\secreto.png',
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'unsafe-source',
    );
    await assert.rejects(
      () =>
        hub.receiveFileTransfer({
          requestId: 'file-dir-reject',
          projectId: 'proj-files',
          mode: 'reference',
          sourcePath: sourceDir,
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'unsafe-source',
    );
    await assert.rejects(
      () =>
        hub.receiveFileTransfer({
          requestId: 'file-missing',
          projectId: 'proj-files',
          mode: 'copy',
          sourcePath: join(sourceDir, 'no-existe.png'),
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'not-found',
    );
    await assert.rejects(
      () =>
        hub.receiveFileTransfer({
          requestId: 'file-bad-ext',
          projectId: 'proj-files',
          mode: 'reference',
          sourcePath: badExtPath,
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'unsupported-extension',
    );
    await assert.rejects(
      () =>
        hub.receiveFileTransfer({
          requestId: 'file-too-big',
          projectId: 'proj-files',
          mode: 'copy',
          sourcePath: oversizedPath,
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'payload-too-large',
    );

    // Rechazo de junction / symlink en ancestro y en archivo directo si el SO permite symlink de archivo
    const linkedDir = join(sourceDir, 'alias-externo');
    await t.test('rechaza un ancestro enlazado', async linkTest => {
      if (!createTestSymlink(linkTest, outsideDir, linkedDir, 'junction')) return;
      junctions.push(linkedDir);
      await assert.rejects(
        () =>
          hub.receiveFileTransfer({
            requestId: 'file-junction',
            projectId: 'proj-files',
            mode: 'copy',
            sourcePath: join(linkedDir, 'secreto.txt'),
          }),
        (err: unknown) => err instanceof ArconteHubError && err.code === 'unsafe-source',
      );
    });

    const fileSymlink = join(sourceDir, 'enlace-archivo.txt');
    await t.test('rechaza un archivo enlazado', async linkTest => {
      if (!createTestSymlink(linkTest, outsideSecret, fileSymlink, 'file')) return;
      await assert.rejects(
        () =>
          hub.receiveFileTransfer({
            requestId: 'file-symlink',
            projectId: 'proj-files',
            mode: 'reference',
            sourcePath: fileSymlink,
          }),
        (err: unknown) => err instanceof ArconteHubError && err.code === 'unsafe-source',
      );
    });

    // Modo reference: calcula sha256 sin copiar archivo
    const refRes = await hub.receiveFileTransfer({
      requestId: 'file-ref-1',
      projectId: 'proj-files',
      mode: 'reference',
      sourcePath: jsonPath,
      note: 'Referencia de configuracion',
    });
    assert.equal(refRes.deduplicated, false);
    assert.equal(refRes.item.entryType, 'file-transfer');
    assert.equal(refRes.item.mode, 'reference');
    assert.equal(refRes.item.storedPath, null);
    assert.equal(refRes.item.sha256, sha256(readFileSync(jsonPath)));
    assert.equal(refRes.item.authority, 'imported-untrusted');
    assert.equal(refRes.item.agentTriggered, false);

    // Modo copy: copia a <dataRoot>/arconte-hub/files/<requestId>-<basename> y verifica SHA-256
    const upperPngPath = join(sourceDir, 'IMAGEN.PNG');
    writeFileSync(upperPngPath, pngBytes);
    const upperRes = await hub.receiveFileTransfer({
      requestId: 'file-upper-1',
      projectId: 'proj-files',
      mode: 'reference',
      sourcePath: upperPngPath,
    });
    assert.equal(upperRes.item.entryType, 'file-transfer');
    assert.equal(upperRes.item.extension, '.png');

    const copyRes = await hub.receiveFileTransfer({
      requestId: 'file-copy-1',
      projectId: 'proj-files',
      mode: 'copy',
      sourcePath: pngPath,
      note: 'Captura adjunta',
    });
    assert.equal(copyRes.deduplicated, false);
    assert.equal(copyRes.item.entryType, 'file-transfer');
    assert.equal(copyRes.item.mode, 'copy');
    const expectedCopyPath = join(dataRoot, 'local-bridge', 'files', 'file-copy-1-captura.png');
    assert.equal(copyRes.item.storedPath, expectedCopyPath);
    assert.equal(existsSync(expectedCopyPath), true);
    assert.equal(sha256(readFileSync(expectedCopyPath)), sha256(pngBytes));
    assert.equal(copyRes.item.sha256, sha256(pngBytes));

    // Idempotencia por requestId en transferencia de archivo
    const copyDup = await hub.receiveFileTransfer({
      requestId: 'file-copy-1',
      projectId: 'proj-files',
      mode: 'copy',
      sourcePath: pngPath,
    });
    assert.equal(copyDup.deduplicated, true);
    assert.deepEqual(copyDup.item, copyRes.item);
    assert.equal(copyDup.snapshot.items.length, 3);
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

test('E8 H3: queryFromHub falla si esta deshabilitado y expone estados de espera como incompleteWork=true y completed=false', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-ihub-h3-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });

    const projects = [
      { id: 'p-1', name: 'Arconte Desktop', root: join(root, 'arconte') },
      { id: 'p-2', name: 'Muse Connector', root: join(root, 'muse') },
    ];
    const tasks = [
      { id: 't-perm', projectId: 'p-1', title: 'Esperando permiso de archivo', state: 'waiting-permission' },
      { id: 't-input', projectId: 'p-1', title: 'Esperando entrada de usuario', status: 'waiting-input' },
      { id: 't-quota', projectId: 'p-1', title: 'Esperando cuota Codex', status: 'waiting-quota' },
      { id: 't-conn', projectId: 'p-1', title: 'Esperando conexion MCP', status: 'waiting-connection' },
      { id: 't-run', projectId: 'p-1', title: 'Compilando paquete', state: 'running' },
      { id: 't-done', projectId: 'p-1', title: 'Validacion inicial', state: 'completed' },
      { id: 't-other', projectId: 'p-2', title: 'Tarea otro proyecto', state: 'running' },
    ];
    const workflows = [
      {
        id: 'wf-perm',
        projectId: 'p-1',
        title: 'Flujo Revision E8',
        stage: 'review',
        waitReason: 'permission',
        reviewVerdict: 'pending',
      },
      {
        id: 'wf-conn',
        projectId: 'p-1',
        title: 'Flujo Conexion Externa',
        stage: 'implementation',
        waitReason: 'connection',
      },
      {
        id: 'wf-approved',
        projectId: 'p-1',
        title: 'Flujo Cerrado M5',
        stage: 'approved',
        waitReason: 'none',
        reviewVerdict: 'approved',
      },
    ];

    const hub = new ArconteHubService(dataRoot, {
      getProjects: () => projects,
      getTasks: () => tasks,
      getWorkflows: () => workflows,
    });

    await assert.rejects(
      () => hub.queryFromHub({ projectId: 'p-1' }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'connector-disabled',
    );

    await hub.setConnectorEnabled(true);
    await hub.receiveTextTransfer({
      requestId: 'q-note-1',
      projectId: 'p-1',
      kind: 'text',
      title: 'Pendiente de revision',
      content: 'Verificar cuota y permisos antes de empaquetar',
    });

    const fullQuery = await hub.queryFromHub({ projectId: 'p-1' });
    assert.equal(fullQuery.authority, 'imported-untrusted');
    assert.equal(fullQuery.agentTriggered, false);
    assert.equal(fullQuery.projects.length, 1);
    assert.equal(fullQuery.projects[0]!.id, 'p-1');
    assert.equal(fullQuery.items.length, 1);
    assert.equal(fullQuery.tasks.length, 6);
    assert.equal(fullQuery.workflows.length, 3);
    assert.equal(fullQuery.hasIncompleteWork, true);

    for (const expectedState of [
      'waiting-permission',
      'waiting-input',
      'waiting-quota',
      'waiting-connection',
      'running',
    ]) {
      const task = fullQuery.tasks.find(t => t.status === expectedState);
      assert.ok(task, `Falta estado esperado ${expectedState}`);
      assert.equal(task.incompleteWork, true, `${expectedState} debe marcar incompleteWork=true`);
      assert.equal(task.completed, false, `${expectedState} debe marcar completed=false`);
    }

    const doneTask = fullQuery.tasks.find(t => t.id === 't-done')!;
    assert.equal(doneTask.incompleteWork, false);
    assert.equal(doneTask.completed, true);

    const wfPerm = fullQuery.workflows.find(w => w.id === 'wf-perm')!;
    assert.equal(wfPerm.status, 'waiting-permission');
    assert.equal(wfPerm.incompleteWork, true);
    assert.equal(wfPerm.completed, false);

    const wfConn = fullQuery.workflows.find(w => w.id === 'wf-conn')!;
    assert.equal(wfConn.status, 'waiting-connection');
    assert.equal(wfConn.incompleteWork, true);
    assert.equal(wfConn.completed, false);

    const wfApproved = fullQuery.workflows.find(w => w.id === 'wf-approved')!;
    assert.equal(wfApproved.status, 'approved');
    assert.equal(wfApproved.incompleteWork, false);
    assert.equal(wfApproved.completed, true);

    // Consulta filtrada por query y limit
    const limited = await hub.queryFromHub({ projectId: 'p-1', query: 'cuota', limit: 1 });
    assert.equal(limited.tasks.length, 1);
    assert.equal(limited.tasks[0]!.id, 't-quota');
    assert.equal(limited.items.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E9: PowerAndAlertsService mantiene maquina de estados determinista, simulated-safe y recibos Muse SHA-256', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-power-e9-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });

    // Compatibilidad de tipos originales ShutdownState / ShutdownIntent
    const compatState: ShutdownState = 'armed';
    const compatIntent: ShutdownIntent = {
      schemaVersion: 1,
      id: 'compat-1',
      scope: 'all-observed-work',
      mode: 'normal',
      state: compatState,
      armSessionId: 'session-1',
    };
    assert.equal(compatIntent.state, 'armed');

    // Rechaza adaptador no seguro
    assert.throws(
      () => new PowerAndAlertsService(dataRoot, { adapter: 'windows-real' as never }),
      (err: unknown) => err instanceof PowerServiceError && err.code === 'unsafe-adapter',
    );

    const power = new PowerAndAlertsService(dataRoot);
    assert.equal(power.adapter, 'simulated-safe');

    const initial = await power.getSnapshot();
    assert.equal(initial.adapter, 'simulated-safe');
    assert.equal(initial.realExecutionBlocked, true);
    assert.equal(initial.state, 'disabled');
    assert.equal(initial.intent, null);

    // Camino con trabajos activos: draining -> draining -> finalizing -> countdown -> executing (simulado)
    const draining1 = await power.armShutdown({
      mode: 'normal',
      reason: 'Fin de lote nocturno',
      countdownSeconds: 20,
      activeWorkCount: 2,
    });
    assert.equal(draining1.state, 'draining');
    assert.equal(draining1.intent?.state, 'draining');
    assert.equal(draining1.intent?.mode, 'normal');

    const draining2 = await power.advanceShutdown({ activeWorkCount: 1 });
    assert.equal(draining2.state, 'draining');

    const finalizing = await power.advanceShutdown({ activeWorkCount: 0 });
    assert.equal(finalizing.state, 'finalizing');

    const countdown = await power.advanceShutdown({ activeWorkCount: 0 });
    assert.equal(countdown.state, 'countdown');

    const executing = await power.advanceShutdown({ activeWorkCount: 0 });
    assert.equal(executing.state, 'executing');
    assert.equal(executing.adapter, 'simulated-safe');
    assert.equal(executing.realExecutionBlocked, true);
    assert.match(executing.simulatedCommand ?? '', /SIMULATED-SAFE/);

    // Ya en executing no puede volver a avanzar ni cancelar
    await assert.rejects(
      () => power.advanceShutdown({ activeWorkCount: 0 }),
      (err: unknown) => err instanceof PowerServiceError && err.code === 'invalid-transition',
    );
    await assert.rejects(
      () => power.cancelShutdown('tarde'),
      (err: unknown) => err instanceof PowerServiceError && err.code === 'invalid-transition',
    );

    // Camino directo sin trabajo activo -> armed -> finalizing -> vuelve a draining si surge trabajo -> cancelled(string)
    const armed = await power.armShutdown({
      mode: 'forced',
      reason: 'Mantenimiento controlado',
      countdownSeconds: 10,
      activeWorkCount: 0,
    });
    assert.equal(armed.state, 'armed');

    const armedToFinalizing = await power.advanceShutdown({ activeWorkCount: 0 });
    assert.equal(armedToFinalizing.state, 'finalizing');

    const backToDraining = await power.advanceShutdown({ activeWorkCount: 2 });
    assert.equal(backToDraining.state, 'draining');

    const blocked = await power.advanceShutdown({
      activeWorkCount: 0,
      blockedReason: 'Documento abierto sin guardar',
    });
    assert.equal(blocked.state, 'blocked');
    assert.equal(blocked.blockedReason, 'Documento abierto sin guardar');

    const cancelled = await power.cancelShutdown('El usuario pospuso el apagado');
    assert.equal(cancelled.state, 'cancelled');
    assert.equal(cancelled.cancelReason, 'El usuario pospuso el apagado');

    // cancelShutdown sin argumentos tambien funciona tras rearmar
    await power.armShutdown({ mode: 'normal', reason: 'Rearme', activeWorkCount: 0 });
    const cancelledDefault = await power.cancelShutdown();
    assert.equal(cancelledDefault.state, 'cancelled');
    assert.ok((cancelledDefault.cancelReason ?? '').length > 0);

    // Garantia estatica: power-service.ts nunca importa child_process ni invoca shutdown.exe
    const powerSource = readFileSync(
      join(process.cwd(), 'packages', 'core', 'src', 'power-service.ts'),
      'utf8',
    );
    assert.equal(/node:child_process|child_process/.test(powerSource), false);

    // Avisos verificados (local-tray y muse-verified) con payloadSha256 y persistencia en governance/power-and-alerts-v1.json
    const trayResult = await power.sendVerifiedAlert({
      channel: 'local-tray',
      projectId: 'proj-alpha',
      title: 'Lote completado',
      message: 'Todas las pruebas terminaron sin errores.',
      provenance: 'runner:integration-test',
    });
    assert.equal(trayResult.receipt.channel, 'local-tray');
    assert.equal(trayResult.receipt.status, 'delivered-simulated');
    assert.equal(trayResult.receipt.simulated, true);
    assert.equal(
      trayResult.receipt.payloadSha256,
      sha256(
        JSON.stringify({
          channel: 'local-tray',
          projectId: 'proj-alpha',
          title: 'Lote completado',
          message: 'Todas las pruebas terminaron sin errores.',
          provenance: 'runner:integration-test',
        }),
      ),
    );
    assert.ok(Date.parse(trayResult.receipt.timestamp) > 0);

    const museResult = await power.sendVerifiedAlert({
      channel: 'muse-verified',
      projectId: 'proj-alpha',
      title: 'Aviso Muse verificado',
      message: 'Revision aprobada y lista para entrega.',
      provenance: 'muse:local-receipt-v1',
    });
    assert.equal(museResult.receipt.channel, 'muse-verified');
    assert.equal(museResult.receipt.status, 'delivered-simulated');
    assert.equal(museResult.snapshot.alerts.length, 2);

    const expectedPath = join(dataRoot, 'governance', 'power-and-alerts-v1.json');
    assert.equal(power.statePath, expectedPath);
    assert.equal(existsSync(expectedPath), true);

    // Persistencia al reabrir desde disco
    const reopened = new PowerAndAlertsService(dataRoot);
    const snap = await reopened.getSnapshot();
    assert.equal(snap.state, 'cancelled');
    assert.equal(snap.alerts.length, 2);
    assert.equal(snap.alerts[1]!.payloadSha256, museResult.receipt.payloadSha256);

    // Validacion de campos obligatorios en avisos
    await assert.rejects(
      () =>
        reopened.sendVerifiedAlert({
          channel: 'muse-verified',
          projectId: 'proj-alpha',
          title: 'Sin procedencia',
          message: 'Debe fallar',
          provenance: '   ',
        }),
      (err: unknown) => err instanceof PowerServiceError && err.code === 'invalid-input',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
