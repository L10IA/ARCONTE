import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  canImportedMemoryAuthorizeAction,
  classifyMemoryAuthority,
} from '../../packages/contracts/src/context-memory.ts';
import {
  classifyArconteHubAuthority,
  ArconteHubError,
} from '../../packages/contracts/src/arconte-hub.ts';
import { PowerServiceError } from '../../packages/contracts/src/power.ts';
import { ContextMemoryService } from '../../packages/core/src/context-memory-service.ts';
import { ContinuityBackupService } from '../../packages/core/src/continuity-backup-service.ts';
import { ForgeService } from '../../packages/core/src/forge-service.ts';
import { createSolidPngBuffer, inspectImageBuffer } from '../../packages/core/src/image-capability.ts';
import { ArconteHubService } from '../../packages/core/src/arconte-hub-service.ts';
import { OrganizationService } from '../../packages/core/src/organization-service.ts';
import { createSimplePdfBuffer, inspectPdfFile } from '../../packages/core/src/pdf-capability.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { PowerAndAlertsService } from '../../packages/core/src/power-service.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import {
  AcpWorkspaceStore,
  readAcpWorkspaceSources,
} from '../../packages/storage/src/acp-workspace-store.ts';
import { OrganizationStore } from '../../packages/storage/src/organization-store.ts';

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function sha256File(filePath: string): string {
  return sha256(readFileSync(filePath));
}

function claudeSlug(folderPath: string): string {
  return folderPath.replace(/[^a-zA-Z0-9]/g, '-');
}

function jsonLine(obj: unknown): string {
  return JSON.stringify(obj) + '\n';
}

test('Calificacion Piloto MVP 0.1.14: valida de extremo a extremo los 10 criterios de aceptacion integral', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-mvp-pilot-'));
  const junctionsToClean: string[] = [];

  try {
    const dataRoot = join(root, 'data');
    const reposRoot = join(root, 'repos');
    const arconteRoot = join(reposRoot, 'Arconte-Desktop');
    const arconteHubRoot = join(reposRoot, 'Arconte-Hub-Native');
    const forjaRoot = join(reposRoot, 'Forja-Pipeline');
    const sharedRepoRoot = join(reposRoot, 'Shared-Contracts');
    const outsideDir = join(root, 'outside-secret');

    const claudeRoot = join(root, 'home', '.claude');
    const codexRoot = join(root, 'home', '.codex');
    const antigravityRoot = join(root, 'home', '.gemini', 'antigravity');

    for (const dir of [
      dataRoot,
      arconteRoot,
      arconteHubRoot,
      forjaRoot,
      sharedRepoRoot,
      outsideDir,
      claudeRoot,
      codexRoot,
      antigravityRoot,
    ]) {
      mkdirSync(dir, { recursive: true });
    }

    // -------------------------------------------------------------------------
    // Criterio 1: 3 proyectos reales autorizados + recurso compartido intacto
    // -------------------------------------------------------------------------
    const sharedContractFile = join(sharedRepoRoot, 'shared-contract.ts');
    writeFileSync(sharedContractFile, 'export const SHARED_SCHEMA_VERSION = 1;\n', 'utf8');
    const sharedContractHash = sha256File(sharedContractFile);

    const trackedCodeFile = join(arconteRoot, 'feature.ts');
    writeFileSync(trackedCodeFile, 'export const featureReady = true;\n', 'utf8');

    const outsideSecretFile = join(outsideDir, 'credenciales.txt');
    writeFileSync(outsideSecretFile, 'NO_EXPONER\n', 'utf8');

    const nowIso = '2026-11-19T18:00:00.000Z';
    const acpStore = new AcpWorkspaceStore(dataRoot);
    acpStore.state.projects.push(
      {
        id: 'proj-arconte',
        name: 'Arconte-Desktop',
        root: arconteRoot,
        createdAt: nowIso,
        requestedModel: null,
        confirmedModel: null,
        agentVersion: null,
        executablePath: null,
        preferences: {},
      },
      {
        id: 'proj-arcontehub',
        name: 'Arconte-Hub-Native',
        root: arconteHubRoot,
        createdAt: nowIso,
        requestedModel: null,
        confirmedModel: null,
        agentVersion: null,
        executablePath: null,
        preferences: {},
      },
      {
        id: 'proj-forja',
        name: 'Forja-Pipeline',
        root: forjaRoot,
        createdAt: nowIso,
        requestedModel: null,
        confirmedModel: null,
        agentVersion: null,
        executablePath: null,
        preferences: {},
      },
    );
    acpStore.state.tasks.push(
      {
        id: 'acp-task-running',
        projectId: 'proj-arconte',
        title: 'Integrar consola de gobernanza',
        createdAt: nowIso,
        sessionId: 'sess-acp-1',
        requestedModel: 'claude-fable-5-2',
        confirmedModel: 'claude-fable-5-2',
        stopReason: null,
        state: 'running',
        history: [],
      },
      {
        id: 'acp-task-done',
        projectId: 'proj-forja',
        title: 'Validar motor PDF e imagen',
        createdAt: nowIso,
        sessionId: 'sess-acp-2',
        requestedModel: null,
        confirmedModel: null,
        stopReason: 'end_turn',
        state: 'completed',
        history: [],
      },
    );
    acpStore.save();

    const taskService = new TaskService(join(dataRoot, 'arconte.sqlite'));
    try {
      const localTask = taskService.createTask({ title: 'Checklist piloto 0.1.14', workspaceId: 'local' });
      taskService.createRun(localTask.id, 'codex', null);
    } finally {
      taskService.close();
    }

    const orgStore = new OrganizationStore(dataRoot);
    let orgSnap;
    try {
      const org = new OrganizationService(orgStore);
      const acpSources = readAcpWorkspaceSources(dataRoot);
      const tempTasks = new TaskService(join(dataRoot, 'arconte.sqlite'));
      const allTasks = tempTasks.listAllTasks();
      tempTasks.close();

      org.syncSources({
        tasks: allTasks,
        acpProjects: acpSources.projects,
        acpTasks: acpSources.tasks,
      });

      const createdRepoSnap = org.create({
        kind: 'repository',
        name: 'Shared-Contracts',
        location: { kind: 'local-path', value: sharedRepoRoot },
      });
      const sharedRepoEntity = createdRepoSnap.entities.find(
        e => e.kind === 'repository' && e.name === 'Shared-Contracts',
      )!;
      const arconteEntity = createdRepoSnap.entities.find(
        e => e.kind === 'project' && e.name === 'Arconte-Desktop',
      )!;
      const forjaEntity = createdRepoSnap.entities.find(
        e => e.kind === 'project' && e.name === 'Forja-Pipeline',
      )!;
      const hubEntity = createdRepoSnap.entities.find(
        e => e.kind === 'project' && e.name === 'Arconte-Hub-Native',
      )!;
      assert.ok(arconteEntity && hubEntity && forjaEntity && sharedRepoEntity);

      // Recurso compartido relacionado con 2 proyectos sin mover ni duplicar archivos
      org.relate({
        parentId: arconteEntity.id,
        childId: sharedRepoEntity.id,
        parentRevision: arconteEntity.revision,
        childRevision: sharedRepoEntity.revision,
      });
      const afterFirstRel = org.snapshot();
      const forjaLatest = afterFirstRel.entities.find(e => e.id === forjaEntity.id)!;
      const repoLatest = afterFirstRel.entities.find(e => e.id === sharedRepoEntity.id)!;
      orgSnap = org.relate({
        parentId: forjaLatest.id,
        childId: repoLatest.id,
        parentRevision: forjaLatest.revision,
        childRevision: repoLatest.revision,
      });

      const repoParents = orgSnap.relations.filter(r => r.childId === sharedRepoEntity.id);
      assert.equal(repoParents.length, 2, 'El repositorio compartido debe enlazar a ambos proyectos');
      assert.equal(sha256File(sharedContractFile), sharedContractHash);
    } finally {
      orgStore.close();
    }

    // -------------------------------------------------------------------------
    // Criterios 1, 2 y 3: Historiales mixtos Claude Code, Codex y Antigravity
    // -------------------------------------------------------------------------
    const claudeDir = join(claudeRoot, 'projects', claudeSlug(arconteRoot));
    const claudeUnclassifiedDir = join(claudeRoot, 'projects', 'shared-orphan');
    const codexDir = join(codexRoot, 'sessions', '2026', '11', '19');
    const antigravityConvId = '11112222-3333-4444-8555-666677778888';
    const antigravityLog = join(antigravityRoot, 'brain', antigravityConvId, '.system_generated', 'logs', 'transcript.jsonl');

    mkdirSync(claudeDir, { recursive: true });
    mkdirSync(claudeUnclassifiedDir, { recursive: true });
    mkdirSync(codexDir, { recursive: true });
    mkdirSync(dirname(antigravityLog), { recursive: true });

    const claudeFile = join(claudeDir, 'arconte-main.jsonl');
    const claudeOrphanFile = join(claudeUnclassifiedDir, 'shared-notes.jsonl');
    const codexFile = join(codexDir, 'rollout-forja.jsonl');
    const geminiMdFile = join(antigravityRoot, 'GEMINI.md');
    const claudeMdFile = join(claudeRoot, 'CLAUDE.md');

    writeFileSync(geminiMdFile, '# GEMINI.md\nRegla local de referencia.\n', 'utf8');
    writeFileSync(claudeMdFile, '# CLAUDE.md\nInstrucciones locales de Claude.\n', 'utf8');

    writeFileSync(
      claudeFile,
      [
        jsonLine({
          type: 'user',
          uuid: 'cl-u1',
          sessionId: 'sess-cl-arconte',
          cwd: arconteRoot,
          timestamp: '2026-11-19T10:00:00.000Z',
          message: { role: 'user', content: '¿Qué decidimos sobre la persistencia de Arconte-Desktop?' },
        }),
        jsonLine({
          type: 'assistant',
          uuid: 'cl-a1',
          sessionId: 'sess-cl-arconte',
          cwd: arconteRoot,
          timestamp: '2026-11-19T10:01:00.000Z',
          message: {
            role: 'assistant',
            content:
              'Decidimos usar writeProjectState para escrituras atómicas. Implementé el panel de gobernanza y las pruebas pasan. Propongo añadir exportación avanzada en la siguiente fase.',
          },
        }),
      ].join(''),
      'utf8',
    );

    writeFileSync(
      claudeOrphanFile,
      jsonLine({
        type: 'assistant',
        uuid: 'cl-orph-1',
        sessionId: 'sess-cl-orphan',
        timestamp: '2026-11-19T10:05:00.000Z',
        message: { role: 'assistant', content: 'Nota del repositorio compartido pendiente de asignar.' },
      }),
      'utf8',
    );

    writeFileSync(
      codexFile,
      [
        jsonLine({
          type: 'session_meta',
          payload: { id: 'sess-cx-forja', cwd: forjaRoot, timestamp: '2026-11-19T11:00:00.000Z' },
        }),
        jsonLine({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            id: 'cx-1',
            timestamp: '2026-11-19T11:01:00.000Z',
            content: [
              {
                type: 'output_text',
                text: 'I implemented the PDF pipeline validation in Forja-Pipeline. We should add digital signature verification later.',
              },
            ],
          },
        }),
      ].join(''),
      'utf8',
    );

    writeFileSync(
      antigravityLog,
      [
        jsonLine({
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          status: 'DONE',
          created_at: '2026-11-19T12:00:00.000Z',
          content: [
            '<USER_REQUEST>',
            '¿Qué quedó implementado en Arconte-Hub-Native y qué falta?',
            '</USER_REQUEST>',
            '<ADDITIONAL_METADATA>',
            `Command Working Directory: ${arconteHubRoot}`,
            '</ADDITIONAL_METADATA>',
          ].join('\n'),
        }),
        jsonLine({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-19T12:01:00.000Z',
          content:
            'Implementé el conector local de Arconte Hub con verificación SHA-256. Propongo añadir sincronización diferida después.',
        }),
      ].join(''),
      'utf8',
    );

    const claudeHash = sha256File(claudeFile);
    const orphanHash = sha256File(claudeOrphanFile);
    const codexHash = sha256File(codexFile);
    const antigravityHashInitial = sha256File(antigravityLog);
    const geminiMdHash = sha256File(geminiMdFile);
    const claudeMdHash = sha256File(claudeMdFile);

    const memory = new ContextMemoryService(dataRoot, {
      claudeRoot,
      codexRoot,
      antigravityRoot,
    });

    const firstImport = memory.importIncremental();
    assert.equal(firstImport.conversationsCreated, 4);
    assert.equal(firstImport.snapshot.totals.conversations, 4);
    assert.equal(firstImport.snapshot.hints.some(h => h.kind === 'gemini-md' && h.present), true);
    assert.equal(firstImport.snapshot.hints.some(h => h.kind === 'claude-md' && h.present), true);

    // SHA-256 intactos en todas las fuentes originales
    assert.equal(sha256File(claudeFile), claudeHash);
    assert.equal(sha256File(claudeOrphanFile), orphanHash);
    assert.equal(sha256File(codexFile), codexHash);
    assert.equal(sha256File(antigravityLog), antigravityHashInitial);
    assert.equal(sha256File(geminiMdFile), geminiMdHash);
    assert.equal(sha256File(claudeMdFile), claudeMdHash);

    // Verificar frontera imported-untrusted
    assert.equal(canImportedMemoryAuthorizeAction('tool-execution'), false);
    assert.equal(classifyMemoryAuthority({ authority: 'system' }).authority, 'imported-untrusted');

    const arconteConv = firstImport.snapshot.conversations.find(c => c.provider === 'claude-code' && c.sessionId === 'sess-cl-arconte')!;
    const forjaConv = firstImport.snapshot.conversations.find(c => c.provider === 'codex')!;
    const hubConversation = firstImport.snapshot.conversations.find(c => c.provider === 'antigravity')!;
    const orphanConv = firstImport.snapshot.conversations.find(c => c.sessionId === 'sess-cl-orphan')!;
    assert.equal(arconteConv.classification.projectId, 'proj-arconte');
    assert.equal(forjaConv.classification.projectId, 'proj-forja');
    assert.equal(hubConversation.classification.projectId, 'proj-arcontehub');
    assert.equal(orphanConv.classification.projectId, null);

    // Reasignación manual persistente + reimportación incremental con 0 duplicados
    memory.reassignConversation({
      conversationKey: orphanConv.key,
      projectId: 'proj-arconte',
      reason: 'Contexto del repositorio compartido asignado a Arconte-Desktop',
    });

    writeFileSync(
      antigravityLog,
      readFileSync(antigravityLog, 'utf8') +
        jsonLine({
          step_index: 2,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-19T12:02:00.000Z',
          content: 'Decidimos exigir authority imported-untrusted en todo borrador recibido.',
        }),
      'utf8',
    );
    const antigravityHashAfterAppend = sha256File(antigravityLog);

    const secondImport = memory.importIncremental();
    assert.equal(secondImport.messagesImported, 1);
    assert.equal(secondImport.duplicatesSkipped, 0);
    assert.equal(sha256File(antigravityLog), antigravityHashAfterAppend);
    assert.equal(sha256File(claudeFile), claudeHash);
    assert.equal(sha256File(codexFile), codexHash);

    const thirdNoOpImport = memory.importIncremental();
    assert.equal(thirdNoOpImport.messagesImported, 0);
    const preservedManual = thirdNoOpImport.snapshot.conversations.find(c => c.key === orphanConv.key)!;
    assert.equal(preservedManual.classification.projectId, 'proj-arconte');
    assert.equal(preservedManual.classification.matchReason, 'manual');

    // Búsqueda por intención y citas exactas
    const decisionSearch = memory.searchMemory({
      query: '¿Qué decisiones hay sobre persistencia atómica?',
      projectId: 'proj-arconte',
    });
    assert.ok(decisionSearch.intents.includes('decision'));
    assert.equal(decisionSearch.hits[0]?.provider, 'claude-code');
    assert.equal(decisionSearch.hits[0]?.sourcePath, claudeFile);
    assert.equal(decisionSearch.hits[0]?.lineNumber, 2);

    const antigravitySearch = memory.searchMemory({
      query: 'conector local SHA-256',
      provider: 'antigravity',
    });
    assert.equal(antigravitySearch.hits[0]?.sourcePath, antigravityLog);
    assert.equal(antigravitySearch.hits[0]?.lineNumber, 2);
    assert.equal(antigravitySearch.hits[0]?.projectId, 'proj-arcontehub');

    // Resumen de reanudación distinguiendo claimed-implemented vs proposed-only con citas exactas
    const resumeArconte = memory.getResumeSummary('proj-arconte');
    assert.ok(resumeArconte.decisions.some(d => d.text.includes('writeProjectState')));
    assert.ok(
      resumeArconte.implementedFacts.every(
        f => f.status === 'claimed-implemented' && f.authority === 'imported-untrusted',
      ),
    );
    assert.ok(resumeArconte.implementedFacts.some(f => f.text.includes('panel de gobernanza')));
    assert.ok(resumeArconte.proposals.every(p => p.status === 'proposed-only'));
    assert.ok(resumeArconte.proposals.some(p => p.text.includes('exportación avanzada')));
    assert.equal(
      resumeArconte.implementedFacts.some(f => f.text.includes('exportación avanzada')),
      false,
    );

    const resumeHub = memory.getResumeSummary('proj-arcontehub');
    assert.ok(resumeHub.implementedFacts.some(f => f.text.includes('conector local de Arconte Hub')));
    assert.ok(resumeHub.proposals.some(p => p.text.includes('sincronización diferida')));

    // -------------------------------------------------------------------------
    // Criterios 4, 5 y 6: Permisos, symlinks, imported-untrusted, flujo Plan->Impl->Rev
    // -------------------------------------------------------------------------
    const broker = new PolicyBrokerService(dataRoot);
    assert.equal(
      (
        await broker.evaluateAccess({
          projectId: 'proj-arconte',
          agentId: 'claude-code',
          capability: 'file-read',
          targetPath: trackedCodeFile,
          authority: 'imported-untrusted',
        })
      ).allowed,
      false,
    );

    const gRead = (
      await broker.grantPermission({
        projectId: 'proj-arconte',
        agentId: 'claude-code',
        capability: 'file-read',
        pathScope: arconteRoot,
      })
    ).grants.at(-1)!;
    await broker.grantPermission({
      projectId: 'proj-arconte',
      agentId: 'claude-code',
      capability: 'file-write',
      pathScope: arconteRoot,
    });
    await broker.grantPermission({
      projectId: 'proj-forja',
      agentId: 'codex',
      capability: 'child-process',
    });
    await broker.grantPermission({
      projectId: 'global',
      agentId: 'antigravity',
      capability: 'network',
    });

    assert.equal(
      (
        await broker.evaluateAccess({
          projectId: 'proj-arconte',
          agentId: 'claude-code',
          capability: 'file-read',
          targetPath: trackedCodeFile,
        })
      ).allowed,
      true,
    );
    assert.equal(
      (
        await broker.evaluateAccess({
          projectId: 'proj-arconte',
          agentId: 'claude-code',
          capability: 'file-write',
          targetPath: trackedCodeFile,
        })
      ).allowed,
      true,
    );
    assert.equal(
      (
        await broker.evaluateAccess({
          projectId: 'proj-arconte',
          agentId: 'claude-code',
          capability: 'file-read',
          targetPath: outsideSecretFile,
        })
      ).allowed,
      false,
    );
    assert.equal(
      (
        await broker.evaluateAccess({
          projectId: 'proj-forja',
          agentId: 'codex',
          capability: 'child-process',
        })
      ).allowed,
      true,
    );
    assert.equal(
      (
        await broker.evaluateAccess({
          projectId: 'proj-arcontehub',
          agentId: 'antigravity',
          capability: 'network',
        })
      ).allowed,
      true,
    );

    // Bloqueo de symlinks / junctions
    const symlinkDir = join(arconteRoot, 'enlace-externo');
    symlinkSync(outsideDir, symlinkDir, process.platform === 'win32' ? 'junction' : 'dir');
    junctionsToClean.push(symlinkDir);
    await assert.rejects(
      () =>
        broker.grantPermission({
          projectId: 'proj-arconte',
          agentId: 'claude-code',
          capability: 'file-read',
          pathScope: symlinkDir,
        }),
      /simbólicos/i,
    );
    const evalSymlink = await broker.evaluateAccess({
      projectId: 'proj-arconte',
      agentId: 'claude-code',
      capability: 'file-read',
      targetPath: join(symlinkDir, 'credenciales.txt'),
    });
    assert.equal(evalSymlink.allowed, false);

    // Revocación persistente
    await broker.revokePermission({ grantId: gRead.id, reason: 'Fin del turno de lectura' });
    const reopenedBroker = new PolicyBrokerService(dataRoot);
    assert.equal(
      (
        await reopenedBroker.evaluateAccess({
          projectId: 'proj-arconte',
          agentId: 'claude-code',
          capability: 'file-read',
          targetPath: trackedCodeFile,
        })
      ).allowed,
      false,
    );

    // Flujo Codex -> Claude -> Revisión (incluyendo consulta iniciada por Claude e invalidación externa)
    const wfSnap = await reopenedBroker.createWorkflow({
      projectId: 'proj-arconte',
      title: 'Piloto Codex -> Claude -> Revisión',
      plannerAgent: 'codex',
      implementerAgent: 'claude-code',
      reviewerAgent: 'codex',
    });
    const wfId = wfSnap.workflows[0]!.id;

    const waitingConsult = await reopenedBroker.setWorkflowWaitState({
      workflowId: wfId,
      waitReason: 'user-input',
      note: 'Consulta iniciada por Claude: confirmar formato del contrato compartido.',
    });
    assert.equal(waitingConsult.workflows[0]!.waitReason, 'user-input');

    await reopenedBroker.setWorkflowWaitState({ workflowId: wfId, waitReason: 'none', note: 'Respondida por usuario' });
    await reopenedBroker.recordImplementation({
      workflowId: wfId,
      trackedFilePaths: [trackedCodeFile],
      note: 'Implementado por Claude Code',
    });

    const cleanReview = await reopenedBroker.verifyAndReviewWorkflow({
      workflowId: wfId,
      verdict: 'approved',
    });
    assert.equal(cleanReview.invalidatedByExternalChange, false);
    assert.equal(cleanReview.snapshot.workflows[0]!.stage, 'approved');

    // Nueva implementación + cambio externo -> invalidación automática
    await reopenedBroker.recordImplementation({
      workflowId: wfId,
      trackedFilePaths: [trackedCodeFile],
    });
    writeFileSync(trackedCodeFile, 'export const featureReady = false; // cambio externo\n', 'utf8');
    const invalidatedReview = await reopenedBroker.verifyAndReviewWorkflow({
      workflowId: wfId,
      verdict: 'approved',
    });
    assert.equal(invalidatedReview.invalidatedByExternalChange, true);
    assert.equal(invalidatedReview.snapshot.workflows[0]!.stage, 'invalidated');
    assert.equal(invalidatedReview.snapshot.workflows[0]!.reviewVerdict, 'invalidated-by-external-change');

    // Cuotas honestas sin contadores inventados
    const quotaSnap = await reopenedBroker.recordQuotaObservation({
      provider: 'codex',
      state: 'exhausted',
      provenance: 'registro-piloto-cli',
      resetNote: 'Reinicio programado',
    });
    assert.equal(quotaSnap.quotas[0]!.inputTokens, null);

    // -------------------------------------------------------------------------
    // Criterio 7: FORJA — adquisición, sandbox, packageSha256, PDF, Imágenes, desactivar y rollback
    // -------------------------------------------------------------------------
    const forge = new ForgeService({ dataRoot });

    // Bloqueo inicial y rechazo de origen imported-untrusted
    await assert.rejects(() => forge.approveAndActivate({ capabilityId: 'pdf-composer' }), /sandbox/i);
    await forge.requestCapability({
      capabilityId: 'pdf-composer',
      sourceKind: 'imported-untrusted',
      version: '1.0.0-ext',
    });
    await forge.runSandboxTests('pdf-composer');
    await assert.rejects(() => forge.approveAndActivate({ capabilityId: 'pdf-composer' }), /imported-untrusted/i);

    // Adquisición legítima + sandbox + aprobación ligada a packageSha256
    const reqPdfSnap = await forge.requestCapability({
      capabilityId: 'pdf-composer',
      sourceKind: 'user-request',
      version: '1.0.0',
    });
    const pdfSha = reqPdfSnap.capabilities.find(c => c.id === 'pdf-composer')!.packageSha256;
    const pdfSandbox = await forge.runSandboxTests('pdf-composer');
    assert.equal(pdfSandbox.result.passed, true);
    assert.equal(pdfSandbox.result.cleanedUp, true);
    assert.equal(existsSync(pdfSandbox.result.sandboxDir), false);
    const activePdfSnap = await forge.approveAndActivate({
      capabilityId: 'pdf-composer',
      approvedBy: 'usuario-local',
    });
    assert.equal(
      activePdfSnap.capabilities.find(c => c.id === 'pdf-composer')!.approval?.packageSha256,
      pdfSha,
    );

    const imgSandbox = await forge.runSandboxTests('image-optimizer');
    assert.equal(imgSandbox.result.passed, true);
    assert.equal(imgSandbox.result.cleanedUp, true);
    await forge.approveAndActivate({ capabilityId: 'image-optimizer', approvedBy: 'usuario-local' });

    // PDF merge / extract / reorder desde UI ('user') y agente ('agent') sin alterar SHA-256 origen
    const pdfOne = join(forjaRoot, 'uno.pdf');
    const pdfTwo = join(forjaRoot, 'dos.pdf');
    writeFileSync(
      pdfOne,
      createSimplePdfBuffer([
        { text: 'Forja Pagina 1', widthPt: 612, heightPt: 792, rotate: 90 },
        { text: 'Forja Pagina 2', widthPt: 612, heightPt: 792, rotate: 0 },
      ]),
    );
    writeFileSync(
      pdfTwo,
      createSimplePdfBuffer([{ text: 'Forja Pagina 3 A4', widthPt: 595, heightPt: 842, rotate: 180 }]),
    );
    const pdfOneHash = sha256File(pdfOne);
    const pdfTwoHash = sha256File(pdfTwo);

    const mergedPdf = join(forjaRoot, 'merged.pdf');
    const extractedPdf = join(forjaRoot, 'extracted.pdf');
    const reorderedPdf = join(forjaRoot, 'reordered.pdf');
    const mergeRes = await forge.composePdf({
      operation: 'merge',
      inputPaths: [pdfOne, pdfTwo],
      outputPath: mergedPdf,
      projectRoot: forjaRoot,
      actor: 'user',
    });
    assert.equal(mergeRes.pageCount, 3);
    await forge.composePdf({
      operation: 'extract',
      inputPaths: [mergedPdf],
      outputPath: extractedPdf,
      pages: [3, 1],
      projectRoot: forjaRoot,
      actor: 'agent',
    });
    await forge.composePdf({
      operation: 'reorder',
      inputPaths: [mergedPdf],
      outputPath: reorderedPdf,
      pages: [2, 3, 1],
      projectRoot: forjaRoot,
      actor: 'user',
    });
    assert.equal(inspectPdfFile({ path: extractedPdf, projectRoot: forjaRoot }).pageCount, 2);
    assert.equal(inspectPdfFile({ path: reorderedPdf, projectRoot: forjaRoot }).pages[0]?.textPreview.includes('Forja Pagina 2'), true);
    assert.equal(sha256File(pdfOne), pdfOneHash);
    assert.equal(sha256File(pdfTwo), pdfTwoHash);

    // Imágenes PNG / JPEG / WebP preservando SHA-256 original
    const srcPng = join(forjaRoot, 'banner.png');
    writeFileSync(srcPng, createSolidPngBuffer(48, 24, [40, 120, 200, 128]));
    const srcPngHash = sha256File(srcPng);

    const outJpg = join(forjaRoot, 'banner.jpg');
    const outWebp = join(forjaRoot, 'banner.webp');
    const outPng = join(forjaRoot, 'banner-small.png');

    await forge.optimizeImage({
      inputPath: srcPng,
      outputPath: outJpg,
      targetFormat: 'jpeg',
      maxWidth: 24,
      quality: 80,
      projectRoot: forjaRoot,
      actor: 'agent',
    });
    await forge.optimizeImage({
      inputPath: srcPng,
      outputPath: outWebp,
      targetFormat: 'webp',
      maxWidth: 24,
      quality: 85,
      projectRoot: forjaRoot,
      actor: 'user',
    });
    await forge.optimizeImage({
      inputPath: srcPng,
      outputPath: outPng,
      targetFormat: 'png',
      maxHeight: 12,
      quality: 70,
      projectRoot: forjaRoot,
      actor: 'user',
    });
    assert.equal(inspectImageBuffer(readFileSync(outJpg), outJpg).format, 'jpeg');
    assert.equal(inspectImageBuffer(readFileSync(outWebp), outWebp).format, 'webp');
    assert.equal(inspectImageBuffer(readFileSync(outPng), outPng).format, 'png');
    assert.equal(sha256File(srcPng), srcPngHash);

    // Desactivar y rollback de FORJA
    await forge.requestCapability({
      capabilityId: 'pdf-composer',
      sourceKind: 'user-request',
      version: '1.1.0',
    });
    await forge.runSandboxTests('pdf-composer');
    await forge.approveAndActivate({ capabilityId: 'pdf-composer', approvedBy: 'usuario-local' });
    await forge.disableCapability({ capabilityId: 'pdf-composer', reason: 'Regresión simulada en 1.1.0' });
    await assert.rejects(
      () => forge.inspectPdf({ path: pdfOne, projectRoot: forjaRoot, actor: 'agent' }),
      /Bloqueado/,
    );
    const rolledBack = await forge.rollbackCapability({
      capabilityId: 'pdf-composer',
      targetVersion: '1.0.0',
    });
    assert.equal(rolledBack.capabilities.find(c => c.id === 'pdf-composer')!.status, 'active');
    assert.equal(rolledBack.capabilities.find(c => c.id === 'pdf-composer')!.activeVersion, '1.0.0');

    // -------------------------------------------------------------------------
    // Fases E8 y E9: Conector Arconte Hub (H0-H3) + Control de Energía / Avisos Muse
    // -------------------------------------------------------------------------
    const hub = new ArconteHubService(dataRoot, {
      getProjects: () =>
        readAcpWorkspaceSources(dataRoot).projects.map(p => ({
          id: p.id,
          name: p.name,
          root: p.root,
        })),
      getTasks: () =>
        readAcpWorkspaceSources(dataRoot).tasks.map(t => ({
          id: t.id,
          projectId: t.projectId,
          title: t.title,
          state: t.state,
          createdAt: t.createdAt,
        })),
      getWorkflows: async () =>
        (await reopenedBroker.getSnapshot()).workflows.map(w => ({
          id: w.id,
          projectId: w.projectId,
          title: w.title,
          stage: w.stage,
          waitReason: w.waitReason,
          reviewVerdict: w.reviewVerdict,
          createdAt: w.createdAt,
          updatedAt: w.updatedAt,
        })),
    });

    assert.equal(classifyArconteHubAuthority({ trigger: true }).agentTriggered, false);
    await assert.rejects(
      () => hub.queryFromHub({}),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'connector-disabled',
    );
    await hub.setConnectorEnabled(true);

    const preview = await hub.previewTextTransfer({
      requestId: 'pilot-prev-1',
      projectId: 'proj-arcontehub',
      kind: 'markdown',
      title: 'Borrador piloto',
      content: '## Pendiente\nRevisar entrega final.',
    });
    assert.equal(preview.persistedToDisk, false);
    const cancelledPrev = await hub.cancelTransfer('pilot-prev-1');
    assert.equal(cancelledPrev.cancelled, true);

    const textTransfer = await hub.receiveTextTransfer({
      requestId: 'pilot-txt-1',
      projectId: 'proj-arcontehub',
      kind: 'markdown',
      title: 'Especificación recibida',
      content: 'Conectar visor y validar hashes.',
    });
    assert.equal(textTransfer.authority, 'imported-untrusted');
    assert.equal(textTransfer.agentTriggered, false);
    assert.equal(
      (
        await hub.receiveTextTransfer({
          requestId: 'pilot-txt-1',
          projectId: 'proj-arcontehub',
          kind: 'markdown',
          title: 'Especificación recibida',
          content: 'Conectar visor y validar hashes.',
        })
      ).deduplicated,
      true,
    );

    const fileCopy = await hub.receiveFileTransfer({
      requestId: 'pilot-img-1',
      projectId: 'proj-forja',
      mode: 'copy',
      sourcePath: srcPng,
      note: 'Imagen muestra para piloto',
    });
    assert.equal(fileCopy.item.sha256, srcPngHash);
    assert.equal(fileCopy.item.entryType, 'file-transfer');
    assert.equal(fileCopy.item.storedPath !== null && existsSync(fileCopy.item.storedPath), true);

    await assert.rejects(
      () =>
        hub.receiveFileTransfer({
          requestId: 'pilot-symlink-reject',
          projectId: 'proj-arconte',
          mode: 'copy',
          sourcePath: join(symlinkDir, 'credenciales.txt'),
        }),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'unsafe-source',
    );

    const hubQuery = await hub.queryFromHub({});
    assert.equal(hubQuery.projects.length, 3);
    assert.equal(hubQuery.hasIncompleteWork, true);
    const runningAcp = hubQuery.tasks.find(t => t.id === 'acp-task-running')!;
    assert.equal(runningAcp.incompleteWork, true);
    assert.equal(runningAcp.completed, false);

    await hub.setConnectorEnabled(false);
    await assert.rejects(
      () => hub.queryFromHub({}),
      (err: unknown) => err instanceof ArconteHubError && err.code === 'connector-disabled',
    );

    // E9 Control de energía seguro y avisos verificados Muse
    assert.throws(
      () => new PowerAndAlertsService(dataRoot, { adapter: 'unsafe-win32' as never }),
      (err: unknown) => err instanceof PowerServiceError && err.code === 'unsafe-adapter',
    );
    const power = new PowerAndAlertsService(dataRoot);
    assert.equal(power.adapter, 'simulated-safe');

    const armed = await power.armShutdown({
      mode: 'normal',
      reason: 'Cierre controlado post-piloto',
      countdownSeconds: 10,
      activeWorkCount: 1,
    });
    assert.equal(armed.state, 'draining');
    const finalizing = await power.advanceShutdown({ activeWorkCount: 0 });
    assert.equal(finalizing.state, 'finalizing');
    const countdown = await power.advanceShutdown({ activeWorkCount: 0 });
    assert.equal(countdown.state, 'countdown');
    const executed = await power.advanceShutdown({ activeWorkCount: 0 });
    assert.equal(executed.state, 'executing');
    assert.equal(executed.realExecutionBlocked, true);
    assert.match(executed.simulatedCommand ?? '', /SIMULATED-SAFE/);

    await power.armShutdown({ mode: 'normal', reason: 'Rearme de prueba', activeWorkCount: 0 });
    const cancelledPower = await power.cancelShutdown('Cancelado por usuario en piloto');
    assert.equal(cancelledPower.state, 'cancelled');

    const museAlert = await power.sendVerifiedAlert({
      channel: 'muse-verified',
      projectId: 'proj-arconte',
      title: 'Piloto 0.1.14 verificado',
      message: 'Todos los criterios listos para revisión final.',
      provenance: 'pilot-qualification:e9',
    });
    assert.equal(museAlert.receipt.status, 'delivered-simulated');
    assert.equal(museAlert.receipt.simulated, true);
    assert.equal(museAlert.receipt.payloadSha256.length, 64);

    // -------------------------------------------------------------------------
    // Criterio 8 y 5: Respaldo completo, verificación SHA-256 y restauración con conciliación
    // -------------------------------------------------------------------------
    mkdirSync(join(dataRoot, 'cli-agents'), { recursive: true });
    const cliRunsPath = join(dataRoot, 'cli-agents', 'project-runs-v1.json');
    writeFileSync(
      cliRunsPath,
      JSON.stringify(
        {
          version: 1,
          runs: [
            {
              id: 'cli-run-in-flight',
              projectId: 'proj-arconte',
              provider: 'claude-code',
              model: 'claude-fable-5-2',
              file: '',
              prompt: 'Ejecución en vuelo antes de respaldo',
              startedAt: nowIso,
              status: 'running',
              output: '',
              message: null,
              sessionId: null,
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    );

    const backups = new ContinuityBackupService(dataRoot, '0.1.14');
    const backup = await backups.createBackup({ label: 'Piloto MVP completo' });
    for (const expectedRel of [
      'arconte.sqlite',
      'organization.sqlite',
      'acp/workspace-v1.json',
      'cli-agents/project-runs-v1.json',
      'context-memory/context-memory-v1.json',
      'forge/forge-state-v1.json',
      'policy/policy-broker-v1.json',
    ]) {
      assert.ok(
        backup.manifest.files.some(f => f.relativePath === expectedRel),
        `El respaldo debe incluir ${expectedRel}`,
      );
    }

    const verified = await backups.verifyBackup(backup.manifest.backupId);
    assert.equal(verified.valid, true);

    // Simular corrupción/pérdida del estado en disco y restaurar
    writeFileSync(cliRunsPath, JSON.stringify({ version: 1, runs: [] }), 'utf8');
    writeFileSync(join(dataRoot, 'acp', 'workspace-v1.json'), JSON.stringify({ format: 'arconte-acp-workspace', version: 1, projects: [], tasks: [] }), 'utf8');

    const restored = await backups.restoreBackup(backup.manifest.backupId);
    assert.equal(restored.result.interruptedRunsReconciled, 2, 'Debe conciliar tanto la tarea ACP running como el run CLI running');
    assert.ok(existsSync(join(backups.backupsRoot, restored.result.preRestoreBackupId, 'manifest.json')));

    const restoredCliRuns = JSON.parse(readFileSync(cliRunsPath, 'utf8')) as { runs: Array<{ status: string }> };
    assert.equal(restoredCliRuns.runs[0]?.status, 'interrupted');
    const restoredAcp = readAcpWorkspaceSources(dataRoot);
    assert.equal(restoredAcp.projects.length, 3);
    assert.equal(restoredAcp.tasks.find(t => t.id === 'acp-task-running')?.state, 'interrupted');

    // Reabrir servicios tras restauración para verificar compatibilidad e integridad
    const restoredOrgStore = new OrganizationStore(dataRoot);
    try {
      const restoredOrg = new OrganizationService(restoredOrgStore).snapshot();
      assert.ok(restoredOrg.entities.some(e => e.name === 'Shared-Contracts'));
    } finally {
      restoredOrgStore.close();
    }
    const restoredMemory = new ContextMemoryService(dataRoot, { claudeRoot, codexRoot, antigravityRoot });
    assert.equal(restoredMemory.getSnapshot().totals.conversations, 4);
    const restoredForge = new ForgeService({ dataRoot });
    assert.equal((await restoredForge.getSnapshot()).capabilities.find(c => c.id === 'pdf-composer')?.status, 'active');

    // Alterar archivo respaldado invalida verificación y bloquea restauración
    const tamperedTarget = join(backups.backupsRoot, backup.manifest.backupId, 'files', 'cli-agents', 'project-runs-v1.json');
    writeFileSync(tamperedTarget, '{"tampered":true}', 'utf8');
    const invalidCheck = await backups.verifyBackup(backup.manifest.backupId);
    assert.equal(invalidCheck.valid, false);
    assert.ok(invalidCheck.tamperedFiles.includes('cli-agents/project-runs-v1.json'));
    await assert.rejects(() => backups.restoreBackup(backup.manifest.backupId), /corrupto/i);
  } finally {
    for (const j of junctionsToClean) {
      try {
        rmdirSync(j);
      } catch {
        /* ignore cleanup errors */
      }
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
