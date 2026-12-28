import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { needsTeamReviewApproval, parseTeamInput, teamPermissionScopes, type TeamExecutionRun } from '../../packages/contracts/src/team-execution.ts';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { BASE_TEAM_TEMPLATE } from '../../packages/contracts/src/api-workers.ts';
import type { TeamAgentAvailability } from '../../packages/contracts/src/team-execution.ts';
import { CollaborationService, decideReviewedTeamReport } from '../../packages/core/src/collaboration-service.ts';
import { DeliverablesService } from '../../packages/core/src/deliverables-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { resolveGitExecutable } from '../../packages/core/src/project-git.ts';
import { gitFailureReason, parseTeamVerdicts, readSafeSourceFile, TeamExecutionService as CoreTeamExecutionService, type TeamExecutionServiceOptions, type TeamExecutorResult } from '../../packages/core/src/team-execution-service.ts';
import { WorkflowStudioService } from '../../packages/core/src/workflow-studio-service.ts';

// Los tres transportes de estas pruebas son dobles. El catálogo real no concede estos roles por defecto.
class TeamExecutionService extends CoreTeamExecutionService {
  constructor(root: string, options: TeamExecutionServiceOptions) {
    super(root, {
      inspectAvailability: () => (['antigravity', 'codex', 'claude-code'] as const).map(agentId => ({
        agentId, installed: true, supportsReadOnly: true, defaultModel: '', quotaState: 'unknown', detail: '',
        roles: ['researcher', 'reviewer', 'verifier'],
      })),
      ...options,
    });
  }

  // Estas pruebas recorren el relevo entre Antigravity y Claude Code, que «Equipo base» solo usa a petición.
  override proposeTeamRun(input: Parameters<CoreTeamExecutionService['proposeTeamRun']>[0]) {
    return super.proposeTeamRun({ antigravityAvailable: true, ...input });
  }
}

function antigravityTemplate() {
  const template = structuredClone(BASE_TEAM_TEMPLATE);
  const claude = structuredClone(template.verifier.member);
  const gemini = { kind: 'cli-agent', agentId: 'antigravity', model: 'gemini-4-neon-high' } as const;
  for (const seat of [template.levels[0]!.seats[0]!, template.verifier]) {
    seat.member = { ...gemini };
    seat.fallback = [structuredClone(claude)];
  }
  const first = template.levels.at(-1)!.seats[0]!;
  first.fallback = [first.member];
  first.member = structuredClone(claude);
  return template;
}

function changeDescriptorStats(t: TestContext, target: string, change: (stat: BigIntStats) => void) {
  const identity = fs.statSync(target, { bigint: true });
  const original = fs.fstatSync;
  const mock = t.mock.method(fs, 'fstatSync', (fd: number, options?: { bigint?: boolean }) => {
    if (!options?.bigint) return original(fd);
    const observed = original(fd, { bigint: true });
    if (observed.dev === identity.dev && observed.ino === identity.ino) change(observed);
    return observed;
  });
  syncBuiltinESMExports();
  return () => { mock.mock.restore(); syncBuiltinESMExports(); };
}

function makeTeamWorkspace(t: TestContext) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-team-test-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'repo-team');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  writeFileSync(join(projectRoot, 'README.md'), '# Repo Equipo\nBase inicial sin cambios.\n', 'utf8');
  writeFileSync(join(projectRoot, 'SPEC.md'), 'Criterios verificables de equipo.\n', 'utf8');

  execFileSync('git', ['init'], { cwd: projectRoot, stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'team@arconte.invalid'], { cwd: projectRoot, stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'ARCONTE Team'], { cwd: projectRoot, stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['add', '.'], { cwd: projectRoot, stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['commit', '-m', 'baseline'], { cwd: projectRoot, stdio: 'ignore', windowsHide: true });

  return {
    base,
    tasks: [{ id: 'task-f6', projectId: 'proj-team' }, { id: 'otra', projectId: 'otro-proyecto' }],
    dataRoot,
    projectRoot,
    projects: [{ id: 'proj-team', name: 'Proyecto Equipo', root: projectRoot }],
  };
}

async function grantAllTeamAgents(broker: PolicyBrokerService, projectId: string, projectRoot: string) {
  for (const agentId of ['antigravity', 'claude-code', 'codex'] as const) {
    await broker.grantPermission({ projectId, agentId, capability: 'file-read', pathScope: projectRoot });
    await broker.grantPermission({ projectId, agentId, capability: 'child-process', pathScope: projectRoot });
    await broker.grantPermission({ projectId, agentId, capability: 'network' });
  }
}

async function waitForRun(team: TeamExecutionService, id: string, ready: (run: TeamExecutionRun) => boolean) {
  const deadline = Date.now() + 120_000;
  do {
    const snap = await team.getSnapshot();
    const run = snap.runs.find(r => r.id === id)!;
    if (ready(run)) return { snapshot: snap, run };
    await new Promise(r => setTimeout(r, 10));
  } while (Date.now() < deadline);
  assert.fail('No llegó el estado esperado del equipo ' + id);
}

const settled = (team: TeamExecutionService, id: string) =>
  waitForRun(team, id, r => !['running', 'verifying', 'cancelling'].includes(r.status));

test('El checkpoint conserva los informes parciales de los frentes y distingue el resultado remoto confirmado', async t => {
  const w = makeTeamWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  await grantAllTeamAgents(policyBroker, 'proj-team', w.projectRoot);
  const ready = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let started = 0;
  let aborts = 0;
  const team = new TeamExecutionService(w.dataRoot, {
    policyBroker, getProjects: () => w.projects, getTasks: () => w.tasks, gitTimeoutMs: 60_000,
    teamExecutor: async input => {
      assert.equal(input.role, 'researcher');
      if (++started === 2) ready.resolve();
      input.signal.addEventListener('abort', () => { if (++aborts === 2) stopped.resolve(); }, { once: true });
      await release.promise;
      return { status: input.workstreamId === 'ws-1' ? 'completed' : 'cancelled', effectiveModel: input.model,
        sessionId: 'ses-' + input.workstreamId, output: 'Texto recibido ' + input.workstreamId,
        evidenceRefs: ['SPEC.md'], error: null };
    },
  });
  const { run } = await team.proposeTeamRun({ projectId: 'proj-team', taskId: 'task-f6', objective: 'Revisar.', sourceFiles: ['SPEC.md'] });
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await ready.promise;
  const stopping = team.stopQuotaWork();
  await stopped.promise;
  release.resolve();
  const receipts = await stopping;
  const stored = JSON.parse(readFileSync(join(w.dataRoot, 'team-execution', 'team-runs-v1.json'), 'utf8')).runs[0] as TeamExecutionRun;
  assert.equal(stored.status, 'partial-failed');
  for (const ws of stored.workstreams) {
    const attempt = ws.attempts.at(-1)!;
    const receipt = receipts.find(row => row.cursor === attempt.attemptId);
    assert.equal(attempt.output, 'Texto recibido ' + ws.id);
    assert.equal(attempt.sessionId, 'ses-' + ws.id);
    assert.deepEqual(attempt.evidenceRefs, ['SPEC.md']);
    assert.equal(attempt.status, ws.id === 'ws-1' ? 'cancelled' : 'uncertain');
    assert.equal(receipt?.outcome, ws.id === 'ws-1' ? 'saved' : 'unconfirmed');
  }
  assert.equal(started, 2);
});

test('El checkpoint guarda la verificación parcial con su sesión y exige reconciliar antes de repetir', async t => {
  const w = makeTeamWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  await grantAllTeamAgents(policyBroker, 'proj-team', w.projectRoot);
  const started = Promise.withResolvers<void>();
  const abort = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let calls = 0;
  const dependencies = { policyBroker, getProjects: () => w.projects, getTasks: () => w.tasks, gitTimeoutMs: 60_000 };
  const team = new TeamExecutionService(w.dataRoot, {
    ...dependencies,
    teamExecutor: async input => {
      if (input.role === 'verifier') {
        calls++;
        started.resolve();
        input.signal.addEventListener('abort', () => abort.resolve(), { once: true });
        await finish.promise;
        return { status: 'cancelled', output: 'Evidencia parcial', effectiveModel: input.model, sessionId: 'revision-parcial', error: null };
      }
      return { status: 'completed', output: 'Informe del frente', effectiveModel: input.model, sessionId: 'ses-' + input.workstreamId, error: null };
    },
  });
  const { run } = await team.proposeTeamRun({ projectId: 'proj-team', taskId: 'task-f6', objective: 'Revisar.', sourceFiles: ['SPEC.md'], acceptanceCriteria: ['Revisar SPEC.md'] });
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  const { run: researched } = await settled(team, run.id);
  await team.runTeamVerification({ runId: run.id });
  await started.promise;
  let flushed = false;
  const stopping = team.stopQuotaWork().then(rows => { flushed = true; return rows; });
  await abort.promise;
  assert.equal(flushed, false);
  finish.resolve();
  const [receipt] = await stopping;
  assert.equal(receipt?.state, 'uncertain');
  assert.equal(receipt?.outcome, 'unconfirmed');
  assert.equal(receipt?.sessionId, 'revision-parcial');
  assert.equal(receipt?.model, researched.verifierModel);
  const stored = JSON.parse(readFileSync(join(w.dataRoot, 'team-execution', 'team-runs-v1.json'), 'utf8')).runs[0] as TeamExecutionRun;
  assert.equal(stored.status, 'awaiting-verification');
  assert.equal(stored.verification.status, 'uncertain');
  assert.equal(stored.verification.rawResponse, 'Evidencia parcial');
  assert.equal(stored.verification.verifierSessionId, 'revision-parcial');
  assert.equal(stored.verification.verifierModel, researched.verifierModel);
  assert.ok(stored.verification.checkedAt);
  assert.ok(stored.verification.criteriaVerdicts.every(row => row.status === 'pending'));
  assert.deepEqual(stored.workstreams, researched.workstreams);
  const reopened = new TeamExecutionService(w.dataRoot, dependencies);
  assert.deepEqual((await reopened.getSnapshot()).runs[0]?.verification, stored.verification);
  await assert.rejects(reopened.runTeamVerification({ runId: run.id }), /reconciliation-required/);
  assert.equal(calls, 1);
});

test('F6 Criterios 2, 5, 6: paralelismo con ejecutor de prueba en solo lectura, Git intacto, bloqueo read-only/PolicyBroker y deriva de fuente', async t => {
  const w = makeTeamWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  await grantAllTeamAgents(policyBroker, 'proj-team', w.projectRoot);

  let inFlight = 0;
  let maxConcurrent = 0;
  const bothStarted = Promise.withResolvers<void>();
  const readmeBefore = readFileSync(join(w.projectRoot, 'README.md'), 'utf8');

  const team = new TeamExecutionService(w.dataRoot, {
    gitTimeoutMs: 60_000,
    policyBroker,
    getProjects: () => w.projects,
    getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (input.workstreamId === 'ws-2' && input.prompt.includes('Comprobar bloqueo')) throw new Error('Cuota');
      if (input.role === 'researcher') {
        inFlight += 1;
        if (inFlight > maxConcurrent) maxConcurrent = inFlight;
        if (inFlight === 2) bothStarted.resolve();
        await bothStarted.promise;
        inFlight -= 1;
        return {
          status: 'completed',
          output: `Informe ${input.workstreamId} (${input.agentId}) sobre README.md`,
          effectiveModel: input.model,
          sessionId: `ses-${input.workstreamId}-${input.agentId}`,
          error: null,
        };
      }
      return {
        status: 'completed',
        output: 'Contrastado contra commit base y fuentes.',
        effectiveModel: input.model,
        sessionId: 'ses-verifier-agy',
        error: null,
      };
    },
  });

  const proposed = await team.proposeTeamRun({
    projectId: 'proj-team',
    taskId: 'task-f6',
    objective: 'Revisar arquitectura e invariantes sin editar.',
    acceptanceCriteria: ['Citar README.md', 'Confirmar cobertura de pruebas'],
    sourceFiles: ['README.md', 'SPEC.md'],
  });
  assert.equal(proposed.run.status, 'awaiting-plan-confirmation');
  assert.equal(proposed.run.coordinator, 'antigravity');
  assert.ok(proposed.run.baseline.gitCommit);
  assert.equal(proposed.run.baseline.sourceHashes.length, 2);

  const start = await team.confirmAndLaunchTeamRun({ runId: proposed.run.id, approvedPermissions: teamPermissionScopes(proposed.run) });
  assert.equal(start.run.status, 'running');
  const launched = await settled(team, proposed.run.id);
  assert.equal(maxConcurrent, 2, 'Ambos encargos en solo lectura deben solaparse en paralelo');
  assert.equal(launched.run.status, 'awaiting-verification');
  assert.equal(launched.run.baseline.gitUnchanged, true);
  assert.equal(readFileSync(join(w.projectRoot, 'README.md'), 'utf8'), readmeBefore);

  // Modificar una fuente después de las investigaciones y antes de verificar -> deriva señalada
  writeFileSync(join(w.projectRoot, 'README.md'), '# Repo Equipo\nMODIFICADO TRAS FASE 1\n', 'utf8');
  await team.runTeamVerification({ runId: proposed.run.id });
  const verified = await settled(team, proposed.run.id);
  assert.equal(verified.run.status, 'awaiting-acceptance');
  assert.equal(verified.run.verification.sourceDriftDetected, true);
  assert.deepEqual(verified.run.verification.driftedFiles, ['README.md']);
  assert.ok(verified.run.verification.pendingPoints.some(p => p.includes('README.md')));
  assert.equal(verified.run.verification.criteriaVerdicts[0]?.status, 'pending');

  // Solo el usuario puede aceptar el informe (imported-untrusted rechazado)
  await assert.rejects(
    () =>
      team.acceptTeamReport({
        runId: proposed.run.id,
        decision: 'accepted',
        authority: 'imported-untrusted',
      }),
    /team:untrusted-authority/,
  );

  // También debe integrarse en Bandeja F2 (CollaborationService) como team-report
  const studio = new WorkflowStudioService(w.dataRoot, {
    policyBroker,
    deliverables: new DeliverablesService(w.dataRoot, { policyBroker, getProjects: () => w.projects }),
    getProjects: () => w.projects,
  });
  const collab = new CollaborationService(w.dataRoot, {
    getProjects: () => w.projects,
    workflowStudio: studio,
    getPendingTeamDecisions: async () => [
      {
        id: verified.run.id,
        kind: 'team-report',
        projectId: verified.run.projectId,
        projectName: 'Proyecto Equipo',
        title: `Informe: ${verified.run.title}`,
        summary: verified.run.verification.summary,
        reviewedVersionTag: verified.run.verification.checkedAt!,
        createdAt: verified.run.updatedAt,
        evidenceRefs: verified.run.baseline.sourceHashes.map(s => ({ label: s.relativePath, path: s.relativePath, sha256: s.sha256 })),
        dependentSteps: ['Cierre de tarea'],
        allowedActions: ['approve', 'reject'],
      },
    ],
    resolveTeamDecision: async ({ itemId, action, decidedBy, note, authority }) => {
      await decideReviewedTeamReport(team, w.projects, {
        runId: itemId,
        decision: action === 'approve' ? 'accepted' : 'rejected',
        decidedBy,
        note,
        authority,
      });
    },
  });

  const inbox = await collab.getSnapshot();
  const teamDecision = inbox.pendingDecisions.find(d => d.kind === 'team-report' && d.id === proposed.run.id)!;
  assert.ok(teamDecision);
  assert.equal(teamDecision.summary, 'Verificados: 0 · Incumplidos: 0 · Pendientes: 2 · Deriva: README.md');
  assert.equal('content' in teamDecision.evidenceRefs[0]!, false);
  const sourceRef = teamDecision.evidenceRefs[0]!;
  assert.ok('versionId' in sourceRef && typeof sourceRef.versionId === 'string');
  await assert.rejects(collab.readEvidenceVersion(sourceRef.versionId), /stale-version/);
  const specPath = join(w.projectRoot, 'SPEC.md');
  const reviewedSpec = readFileSync(specPath);
  writeFileSync(specPath, 'Cambio tras la revisión del equipo.');
  await assert.rejects(decideReviewedTeamReport(team, w.projects, { runId: teamDecision.id, decision: 'accepted' }), /stale-version/);
  await assert.rejects(collab.resolveDecision({ itemId: teamDecision.id, kind: 'team-report', action: 'approve',
    expectedVersionTag: teamDecision.reviewedVersionTag }), /stale-version/);
  writeFileSync(specPath, reviewedSpec);
  await collab.resolveDecision({
    itemId: teamDecision.id,
    kind: 'team-report',
    action: 'approve',
    expectedVersionTag: teamDecision.reviewedVersionTag,
    decidedBy: 'usuario-local',
    note: 'Aceptado tras revisar advertencia de deriva.',
  });
  const afterAccept = await team.getSnapshot('proj-team');
  assert.equal(fs.existsSync(join(dirname(team.statePath), start.run.permissionBundleId!)), false);
  assert.equal(afterAccept.runs.find(r => r.id === proposed.run.id)?.status, 'accepted');

  // Probar bloqueo explícito de cliente sin modo read-only (opencode) aislando al encargo afectado
  const propBlocked = await team.proposeTeamRun({
    projectId: 'proj-team',
    taskId: 'task-f6',
    objective: 'Comprobar bloqueo sin read-only garantizado.',
    sourceFiles: ['SPEC.md'],
  });
  const scopes = teamPermissionScopes(propBlocked.run);
  await assert.rejects(team.confirmAndLaunchTeamRun({
    runId: propBlocked.run.id,
    approvedPermissions: scopes.map(s => s.role === 'ws-2' ? { ...s, agentId: 'opencode' } : s),
    workstreams: [{ id: 'ws-2', agentId: 'opencode', model: 'kimi-k2' }],
  }), /team:readonly-unsupported/);
  await team.confirmAndLaunchTeamRun({ runId: propBlocked.run.id, approvedPermissions: scopes });
  const failed = await settled(team, propBlocked.run.id);
  const partialLaunch = await team.reconcileAndRetryWorkstream({ runId: propBlocked.run.id, workstreamId: 'ws-2',
    previousAttemptId: failed.run.workstreams[1].activeAttemptId!, agentId: 'opencode', model: 'kimi-k2' });
  assert.equal(partialLaunch.run.status, 'partial-failed');
  assert.equal(partialLaunch.run.workstreams[0].attempts[0]?.status, 'completed');
  assert.equal(partialLaunch.run.workstreams[1].attempts.at(-1)?.status, 'blocked');
  assert.match(partialLaunch.run.workstreams[1].attempts.at(-1)?.error ?? '', /team:readonly-unsupported/);
});

test('F6 Criterios 3 y 4: relevo trazable de coordinador, no autoverificación, cancelación y reconciliación previa a reintento', async t => {
  const w = makeTeamWorkspace(t);
  const policyBroker = new PolicyBrokerService(w.dataRoot);
  await grantAllTeamAgents(policyBroker, 'proj-team', w.projectRoot);

  let holdAbort = false;
  let observedAbort = false;
  let forceWs2Fail = false;

  const team = new TeamExecutionService(w.dataRoot, {
    policyBroker,
    getProjects: () => w.projects,
    getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (holdAbort && input.workstreamId === 'ws-1') {
        await new Promise<void>(resolveWait => {
          if (input.signal.aborted) {
            observedAbort = true;
            resolveWait();
            return;
          }
          input.signal.addEventListener(
            'abort',
            () => {
              observedAbort = true;
              resolveWait();
            },
            { once: true },
          );
        });
        return { status: 'cancelled', output: '', effectiveModel: null, sessionId: null, error: 'Abortado' };
      }
      if (forceWs2Fail && input.workstreamId === 'ws-2') {
        return { status: 'failed', output: '', effectiveModel: null, sessionId: null, error: 'Cuota temporal Codex' };
      }
      return {
        status: 'completed',
        output: `Resultado ${input.role} (${input.agentId})`,
        effectiveModel: input.model,
        sessionId: `ses-${input.role}-${input.agentId}-1`,
        error: null,
      };
    },
  });

  // Inicio sin Antigravity -> Claude Code coordina y verifica dos sesiones separadas de Codex
  const offlineStart = await team.proposeTeamRun({
    projectId: 'proj-team',
    taskId: 'task-f6',
    objective: 'Ejecutar sin Antigravity desde el inicio.',
    antigravityAvailable: false,
  });
  assert.equal(offlineStart.run.coordinator, 'claude-code');
  assert.equal(offlineStart.run.workstreams[0].agentId, 'codex');
  assert.equal(offlineStart.run.workstreams[1].agentId, 'codex');
  assert.equal(offlineStart.run.verifierAgentId, 'claude-code');

  const offlineRan = await team.confirmAndLaunchTeamRun({ runId: offlineStart.run.id, approvedPermissions: teamPermissionScopes(offlineStart.run) });
  await settled(team, offlineRan.run.id);
  await team.runTeamVerification({ runId: offlineRan.run.id });
  const offlineVerified = await settled(team, offlineRan.run.id);
  assert.equal(offlineVerified.run.verification.status, 'completed');
  assert.equal(offlineVerified.run.verification.verifierAgentId, 'claude-code');

  // Caída de Antigravity tras investigaciones con Claude Code en ws-1 -> verificación pendiente sin autoverificación
  const midProp = await team.proposeTeamRun({
    projectId: 'proj-team',
    taskId: 'task-f6',
    objective: 'Probar relevo de coordinador a mitad del flujo.',
  });
  await team.confirmAndLaunchTeamRun({ runId: midProp.run.id, approvedPermissions: teamPermissionScopes(midProp.run) });
  await settled(team, midProp.run.id);
  const failedOver = await team.setCoordinatorAvailability({
    runId: midProp.run.id,
    antigravityAvailable: false,
  });
  assert.equal(failedOver.run.coordinator, 'claude-code');
  assert.equal(failedOver.run.coordinatorHistory.length, 2);
  assert.equal(failedOver.run.verification.status, 'pending-independent-agent');

  const blockedSelfVerify = await team.runTeamVerification({ runId: midProp.run.id });
  assert.equal(blockedSelfVerify.run.verification.status, 'pending-independent-agent');

  const restored = await team.setCoordinatorAvailability({
    runId: midProp.run.id,
    antigravityAvailable: true,
  });
  assert.equal(restored.run.coordinator, 'antigravity');
  assert.equal(restored.run.coordinatorHistory.length, 3);
  await team.runTeamVerification({ runId: midProp.run.id });
  const nowVerified = await settled(team, midProp.run.id);
  assert.equal(nowVerified.run.verification.status, 'completed');
  assert.equal(nowVerified.run.verification.verifierAgentId, 'antigravity');

  // Cancelación real por señal abort + limpieza
  holdAbort = true;
  const cancelProp = await team.proposeTeamRun({
    projectId: 'proj-team',
    taskId: 'task-f6',
    objective: 'Probar cancelación en curso.',
  });
  const launched = await team.confirmAndLaunchTeamRun({ runId: cancelProp.run.id, approvedPermissions: teamPermissionScopes(cancelProp.run) });
  assert.equal(launched.run.status, 'running');
  await waitForRun(team, cancelProp.run.id, r => r.workstreams[1].attempts[0]?.status === 'completed');
  const cancelled = await team.cancelTeamRun({ runId: cancelProp.run.id });
  assert.equal(cancelled.run.workstreams[1].attempts[0]?.status, 'completed');
  assert.equal(observedAbort, true);
  assert.equal(cancelled.run.status, 'cancelled');
  assert.equal(cancelled.run.cancellationState, 'confirmed');
  assert.equal(cancelled.run.permissionBundleId, null);
  assert.equal(fs.existsSync(join(dirname(team.statePath), launched.run.permissionBundleId!)), false);
  await assert.rejects(team.reconcileAndRetryWorkstream({ runId: cancelled.run.id, workstreamId: 'ws-1',
    previousAttemptId: cancelled.run.workstreams[0].activeAttemptId! }), /permission-denied/);
  holdAbort = false;
  const reauthorized = await team.reconcileAndRetryWorkstream({ runId: cancelled.run.id, workstreamId: 'ws-1',
    previousAttemptId: cancelled.run.workstreams[0].activeAttemptId!, approvedPermissions: teamPermissionScopes(cancelled.run) });
  assert.notEqual(reauthorized.run.permissionBundleId, launched.run.permissionBundleId);
  assert.equal((await settled(team, cancelled.run.id)).run.status, 'awaiting-verification');

  // Reconciliación obligatoria cuando un intento previo queda en estado 'uncertain' en disco
  forceWs2Fail = true;
  const retryProp = await team.proposeTeamRun({
    projectId: 'proj-team',
    taskId: 'task-f6',
    objective: 'Probar reconciliación y reintento único por encargo.',
  });
  await team.confirmAndLaunchTeamRun({ runId: retryProp.run.id, approvedPermissions: teamPermissionScopes(retryProp.run) });
  const failed = await settled(team, retryProp.run.id);
  const previousAttemptId = failed.run.workstreams[1].activeAttemptId!;
  forceWs2Fail = false;

  // Simular cierre abrupto después de persistir el primer informe.
  const rawState = JSON.parse(readFileSync(team.statePath, 'utf8'));
  const diskRun = rawState.runs.find((r: { id: string }) => r.id === retryProp.run.id);
  diskRun.workstreams[1].attempts[0].status = 'running';
  diskRun.status = 'running';
  writeFileSync(team.statePath, JSON.stringify(rawState, null, 2), 'utf8');

  const recovered = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks, policyBroker,
    teamExecutor: async () => ({ status: 'completed', output: 'Resultado recuperado', effectiveModel: null, sessionId: 'reintento', error: null }),
  });
  assert.equal((await recovered.getSnapshot()).runs[0]?.workstreams[1].attempts[0]?.status, 'uncertain');
  await assert.rejects(
    () => recovered.reconcileAndRetryWorkstream({ runId: retryProp.run.id, workstreamId: 'ws-2', previousAttemptId }),
    /team:reconciliation-required/,
  );

  await recovered.reconcileAndRetryWorkstream({
    previousAttemptId,
    runId: retryProp.run.id,
    workstreamId: 'ws-2',
    reconciliationNote: 'Comprobado en disco que Codex no dejó procesos hijos.',
  });
  const retried = await settled(recovered, retryProp.run.id);
  assert.equal(retried.run.status, 'awaiting-verification');
  assert.equal(retried.run.workstreams[1].attempts.length, 2);
  assert.ok(retried.run.workstreams[1].attempts[0]?.reconciledAt);
  assert.notEqual(
    retried.run.workstreams[1].attempts[0]?.attemptId,
    retried.run.workstreams[1].attempts[1]?.attemptId,
  );
  // ws-1 conservó su resultado original sin duplicar intento
  assert.equal(retried.run.workstreams[0].attempts.length, 1);

  // Persistencia al reabrir servicio
  const reopened = new TeamExecutionService(w.dataRoot, {
    policyBroker,
    getProjects: () => w.projects,
    getTasks: () => w.tasks,
  });
  const snapReopened = await reopened.getSnapshot('proj-team');
  assert.equal(snapReopened.runs.length, 4);
  assert.equal(snapReopened.runs[0]?.workstreams[1].attempts.length, 2);
});

const proposal = {
  projectId: 'proj-team', taskId: 'task-f6', objective: 'Revisar especificación',
  sourceFiles: ['SPEC.md'], acceptanceCriteria: ['Contenido de SPEC'],
};

function response(output = 'Informe terminado'): TeamExecutorResult {
  return { status: 'completed', output, effectiveModel: null, sessionId: null, error: null };
}

function observedTeam(t: TestContext, failFirst = false) {
  const w = makeTeamWorkspace(t);
  const availability: TeamAgentAvailability[] = (['antigravity', 'codex', 'claude-code'] as const).map(agentId => ({
    agentId, installed: true, supportsReadOnly: true, defaultModel: '', quotaState: 'unknown', detail: '',
    roles: ['researcher', 'reviewer', 'verifier'],
  }));
  const calls: string[] = [];
  const custom = antigravityTemplate();
  custom.id = 'prueba';
  custom.builtin = false;
  const team = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks, inspectAvailability: () => structuredClone(availability),
    templates: { resolve: id => id === custom.id ? custom : BASE_TEAM_TEMPLATE },
    teamExecutor: async input => {
      calls.push(input.agentId);
      if (failFirst && input.workstreamId === 'ws-1') throw new Error('Fallo de prueba');
      return { ...response(), effectiveModel: input.model, sessionId: 'prueba-' + input.workstreamId };
    },
  });
  return { team, calls, agy: availability[0]!, codex: availability[1]!, custom };
}

test('Equipos vuelve a comprobar la función exacta tras revisar el plan, incluso si sigue admitiendo lectura', async t => {
  const { team, calls, agy } = observedTeam(t);
  const { run } = await team.proposeTeamRun(proposal);
  assert.equal(run.verifierAgentId, 'antigravity');
  agy.roles = ['researcher', 'reviewer'];
  await assert.rejects(team.confirmAndLaunchTeamRun({
    runId: run.id, approvedPermissions: teamPermissionScopes(run),
  }), /team:unavailable.*verificar los informes/);
  const pending = (await team.getSnapshot()).runs[0]!;
  assert.equal(pending.permissionBundleId, null);
  assert.equal(pending.status, 'awaiting-plan-confirmation');
  assert.deepEqual(calls, []);
});

test('Equipos contrasta la preferencia con la capacidad real antes de gastar cuota o conceder permisos', async t => {
  const { team, calls, agy, codex } = observedTeam(t);
  const old = (await team.proposeTeamRun(proposal)).run;
  assert.equal(old.verifierAgentId, 'antigravity');
  agy.supportsReadOnly = false;
  const { run } = await team.proposeTeamRun({ ...proposal, antigravityAvailable: true });
  assert.equal(run.antigravityAvailable, false);
  assert.deepEqual(run.workstreams.map(ws => ws.agentId), ['codex', 'codex']);
  assert.equal(run.verifierAgentId, 'claude-code');
  const launch = { runId: run.id, approvedPermissions: teamPermissionScopes(run) };
  const reason = /team:unavailable.*Antigravity/;
  await assert.rejects(team.confirmAndLaunchTeamRun({ runId: old.id, approvedPermissions: teamPermissionScopes(old) }), reason);
  await assert.rejects(team.setCoordinatorAvailability({ runId: run.id, antigravityAvailable: true }), reason);
  await assert.rejects(team.confirmAndLaunchTeamRun({ ...launch, verifierAgentId: 'antigravity' }), reason);
  await assert.rejects(team.confirmAndLaunchTeamRun({ ...launch, workstreams: [{ id: 'ws-1', agentId: 'antigravity' }] }), reason);
  codex.installed = false;
  await assert.rejects(team.confirmAndLaunchTeamRun(launch), /team:unavailable.*Codex/);
  const unavailable = await team.getSnapshot();
  for (const pending of unavailable.runs) {
    assert.equal(pending.availability.find(agent => agent.agentId === 'codex')?.installed, false);
    assert.equal(pending.availability.find(agent => agent.agentId === 'antigravity')?.supportsReadOnly, false);
    assert.equal(pending.status, 'awaiting-plan-confirmation');
    assert.equal(pending.permissionBundleId, null);
    assert.deepEqual(pending.approvedPermissions, []);
    assert.equal(pending.workstreams.flatMap(ws => ws.attempts).length, 0);
  }
  assert.deepEqual(calls, []);
  codex.installed = true;
  const recovered = (await team.getSnapshot()).runs.find(item => item.id === run.id)!;
  assert.equal(recovered.availability.find(agent => agent.agentId === 'codex')?.installed, true);
  assert.deepEqual(teamPermissionScopes(recovered), launch.approvedPermissions);
  await team.confirmAndLaunchTeamRun(launch);
  const finished = await settled(team, run.id);
  assert.equal(finished.run.status, 'awaiting-verification');
  assert.deepEqual(calls, ['codex', 'codex']);
  await team.runTeamVerification({ runId: run.id });
  await settled(team, run.id);
  assert.deepEqual(calls, ['codex', 'codex', 'claude-code']);
});

test('Equipos conserva los informes si el verificador pierde su capacidad y respeta los relevos declarados', async t => {
  const { team, calls, agy, custom } = observedTeam(t);
  const { run } = await team.proposeTeamRun(proposal);
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  const before = await settled(team, run.id);
  assert.equal(before.run.status, 'awaiting-verification');
  agy.supportsReadOnly = false;
  await assert.rejects(team.runTeamVerification({ runId: run.id }), /team:unavailable.*Antigravity/);
  const after = await settled(team, run.id);
  assert.deepEqual(after.run.workstreams, before.run.workstreams);
  assert.deepEqual(after.run.verification, before.run.verification);
  const seats = custom.levels.at(-1)!.seats;
  seats[0]!.member = structuredClone(seats[1]!.member);
  const plan = await team.proposeTeamRun({ ...proposal, templateId: custom.id });
  assert.equal(plan.run.verifierAgentId, 'claude-code');
  custom.verifier.fallback = [];
  await assert.rejects(team.proposeTeamRun({ ...proposal, templateId: custom.id }), /team:template-unavailable/);
  agy.supportsReadOnly = true;
  agy.quotaState = 'exhausted';
  assert.equal((await team.proposeTeamRun(proposal)).run.verifierAgentId, 'claude-code');
  assert.equal(calls.length, 2);
});

test('Perder la segunda opinión no reenvía los informes ni impide la verificación independiente', async t => {
  const { team, calls, agy, custom } = observedTeam(t);
  const seats = custom.levels.at(-1)!.seats;
  seats[0]!.member = structuredClone(seats[1]!.member);
  custom.secondOpinion = { ...structuredClone(custom.verifier), id: 'opinion', fallback: [] };
  custom.verifier.member = structuredClone(custom.verifier.fallback[0]!);
  custom.verifier.fallback = [];
  const { run } = await team.proposeTeamRun({ ...proposal, templateId: custom.id });
  assert.equal(run.secondOpinion?.agentId, 'antigravity');
  assert.equal(run.verifierAgentId, 'claude-code');
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await settled(team, run.id);
  agy.supportsReadOnly = false;
  await team.runTeamVerification({ runId: run.id });
  const { run: verified } = await waitForRun(team, run.id, r => r.status !== 'verifying' && !!r.verification.secondOpinion);
  assert.equal(verified.verification.secondOpinion?.status, 'skipped');
  assert.equal(verified.verification.secondOpinion?.callsUsed, 0);
  assert.match(verified.verification.secondOpinion?.error ?? '', /Antigravity/);
  assert.deepEqual(calls, ['codex', 'codex', 'claude-code']);
});

test('Un reintento no puede cambiar el destino a un cliente sin aislamiento', async t => {
  const { team, calls, agy } = observedTeam(t, true);
  agy.supportsReadOnly = false;
  const { run } = await team.proposeTeamRun(proposal);
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  const finished = await settled(team, run.id);
  assert.equal(finished.run.status, 'partial-failed');
  const failed = finished.run.workstreams[0];
  await assert.rejects(team.reconcileAndRetryWorkstream({
    runId: run.id, workstreamId: failed.id, previousAttemptId: failed.activeAttemptId!,
    agentId: 'antigravity', reconciliationNote: 'Cancelado en el cliente de prueba.',
  }), /team:unavailable.*Antigravity/);
  assert.deepEqual((await settled(team, run.id)).run.workstreams, finished.run.workstreams);
  assert.equal(calls.length, 2);
});

test('F6 exige tarea del proyecto y confirmación; dos solicitudes sobre el mismo intento reservan un solo reintento', async t => {
  const w = makeTeamWorkspace(t);
  let calls = 0;
  const retryStarted = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const team = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      calls++;
      if (input.workstreamId === 'ws-2' && calls <= 2) throw new Error('Cuota agotada');
      if (input.workstreamId === 'ws-2') {
        retryStarted.resolve();
        await gate.promise;
      }
      return response();
    },
  });
  for (const taskId of ['inexistente', 'otra']) {
    await assert.rejects(team.proposeTeamRun({ ...proposal, taskId }), /invalid-task/);
  }
  const { run } = await team.proposeTeamRun(proposal);
  const retry = { runId: run.id, workstreamId: 'ws-2', previousAttemptId: 'inexistente', reconciliationNote: 'Observado' };
  await assert.rejects(team.reconcileAndRetryWorkstream(retry), /invalid-state/);
  await assert.rejects(team.runTeamVerification({ runId: run.id }), /invalid-state/);
  assert.equal(calls, 0);
  const launches = await Promise.allSettled([1, 2].map(() => team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) })));
  assert.equal(launches.filter(r => r.status === 'fulfilled').length, 1);
  const failed = await settled(team, run.id);
  assert.equal(failed.run.status, 'partial-failed');
  await assert.rejects(team.runTeamVerification({ runId: run.id }), /invalid-state/);
  assert.equal(calls, 2);
  await assert.rejects(team.reconcileAndRetryWorkstream(retry), /stale-attempt/);
  retry.previousAttemptId = failed.run.workstreams[1].activeAttemptId!;
  const retries = await Promise.allSettled([1, 2].map(() => team.reconcileAndRetryWorkstream(retry)));
  assert.equal(retries.filter(r => r.status === 'fulfilled').length, 1);
  const active = (await team.getSnapshot()).runs[0]!.workstreams[1];
  assert.equal(active.attempts.length, 2);
  await assert.rejects(team.reconcileAndRetryWorkstream({ ...retry, previousAttemptId: active.activeAttemptId! }), /stale-attempt/);
  await retryStarted.promise;
  const cancel = team.cancelTeamRun({ runId: run.id });
  await waitForRun(team, run.id, r => r.status === 'cancelling');
  gate.resolve();
  const cancelled = await cancel;
  assert.equal(calls, 3);
  assert.equal(cancelled.run.workstreams[1].attempts[1]?.status, 'cancelled');
  assert.equal(cancelled.run.workstreams[1].attempts[1]?.output, null);
  assert.equal(cancelled.run.status, 'cancelled');
});

test('F6 solo admite dos informes completed de los intentos vigentes', async t => {
  const w = makeTeamWorkspace(t);
  let reviews = 0;
  const team = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => { if (input.role === 'verifier') reviews++; return response(); },
  });
  const { run } = await team.proposeTeamRun(proposal);
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await settled(team, run.id);
  const original = readFileSync(team.statePath, 'utf8');
  for (const condition of ['missing', 'old', 'duplicate', 'empty', 'failed', 'blocked', 'cancelled', 'uncertain']) {
    const state = JSON.parse(original);
    const ws = state.runs[0].workstreams[0];
    if (condition === 'missing') ws.attempts = [];
    else if (condition === 'old') ws.activeAttemptId = 'ausente';
    else if (condition === 'duplicate') {
      ws.activeAttemptId = state.runs[0].workstreams[1].activeAttemptId;
      ws.attempts[0].attemptId = ws.activeAttemptId;
    }
    else if (condition === 'empty') ws.attempts[0].output = ' ';
    else ws.attempts[0].status = condition;
    writeFileSync(team.statePath, JSON.stringify(state));
    await assert.rejects(team.runTeamVerification({ runId: run.id }), /incomplete-reports/);
  }
  assert.equal(reviews, 0);
});

test('F6 valida por criterio cita, versión y estado; texto libre queda pendiente y modelo ausente queda desconocido', async t => {
  const w = makeTeamWorkspace(t);
  const criteria = ['positivo', 'incumplido', 'sin cita', 'cita inventada', 'versión ajena', 'duplicado', 'estado extraño', 'ausente'];
  let freeText = false;
  const calls: string[] = [];
  const team = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (input.role === 'researcher') return response();
      calls.push(input.contextMarkdown);
      const ref = input.contextMarkdown.match(/SPEC\.md@[0-9a-f]{64}/)?.[0];
      const base = { status: 'verified', evidence: 'Criterios verificables', versionRef: ref };
      const output = freeText ? 'Todo está incumplido.' : JSON.stringify({ criteriaVerdicts: [
        { ...base, criterion: 'positivo' }, { ...base, criterion: 'incumplido', status: 'unmet', note: 'Incumplido' },
        { ...base, criterion: 'sin cita', evidence: ' ' }, { ...base, criterion: 'cita inventada', evidence: 'Texto inexistente' },
        { ...base, criterion: 'versión ajena', versionRef: 'informe' },
        { ...base, criterion: 'duplicado' }, { ...base, criterion: 'duplicado' },
        { ...base, criterion: 'estado extraño', status: 'aprobado' }, { ...base, criterion: 'criterio ajeno' },
      ] });
      return { ...response(output), criteriaVerdicts: parseTeamVerdicts(output), sessionId: 'verificador-observado' };
    },
  });
  for (const plain of [false, true]) {
    freeText = plain;
    const { run } = await team.proposeTeamRun({ ...proposal, acceptanceCriteria: criteria });
    await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
    await settled(team, run.id);
    await team.runTeamVerification({ runId: run.id });
    const { run: reviewed } = await settled(team, run.id);
    const v = reviewed.verification;
    assert.ok(calls.at(-1)?.includes('Criterios verificables de equipo.'));
    assert.equal(v.verifierModel, null);
    assert.equal(v.verifierRequestedModel, run.verifierModel);
    assert.equal(v.verifierSessionId, 'verificador-observado');
    assert.deepEqual(v.criteriaVerdicts.map(c => c.criterion), criteria);
    assert.deepEqual(v.criteriaVerdicts.map(c => c.status), plain ? criteria.map(() => 'pending') :
      ['verified', 'unmet', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending']);
    assert.ok(v.criteriaVerdicts.filter(c => c.status === 'pending').every(c => c.evidence === '' && c.versionRef === null));
    if (!plain) {
      assert.match(v.criteriaVerdicts[3]!.note, /cita/);
      assert.match(v.criteriaVerdicts[4]!.note, /referencia/);
      assert.match(v.criteriaVerdicts[5]!.note, /varias respuestas/);
      assert.match(v.criteriaVerdicts[6]!.note, /estado/);
    }
    assert.match(v.criteriaVerdicts[7]!.note, /texto exacto/);
  }
});

function verdictTemplate(prompt: string) {
  return parseTeamVerdicts(prompt.split('\n').find(line => line.startsWith('{"criteriaVerdicts":')) ?? '');
}

test('F6 conserva criterio y versión literales al pedir la verificación de los dos informes', async t => {
  const w = makeTeamWorkspace(t);
  const criterion = 'Validar el total de plazas en la ficha.';
  const evidence = 'El total registrado es de 21 plazas.';
  const content = 'Zona norte 12 plazas.\nZona sur 9 plazas.\n' + evidence + '\n';
  const ref = 'FICHA.md@' + createHash('sha256').update(content).digest('hex');
  writeFileSync(join(w.projectRoot, 'FICHA.md'), content);
  let prompt = '';
  const team = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (input.role === 'researcher') return response(input.workstreamId === 'ws-1' ? 'TOTAL=21' : 'DIFERENCIA=3');
      prompt = input.prompt;
      const [row] = verdictTemplate(prompt);
      const output = JSON.stringify({ criteriaVerdicts: [{ ...row, status: 'verified', evidence, note: '12 + 9 = 21. 12 − 9 = 3.' }] });
      return { ...response(output), criteriaVerdicts: parseTeamVerdicts(output) };
    },
  });
  const { run } = await team.proposeTeamRun({ ...proposal, sourceFiles: ['FICHA.md'], acceptanceCriteria: [criterion] });
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await settled(team, run.id);
  await team.runTeamVerification({ runId: run.id });
  const { run: reviewed } = await settled(team, run.id);
  const [verified] = reviewed.verification.criteriaVerdicts;
  assert.equal(verified?.status, 'verified');
  assert.equal(verified?.versionRef, ref);
  assert.equal(verified?.criterion, criterion);
  assert.equal(verified?.evidence, evidence);
  assert.ok(prompt.includes(JSON.stringify(ref)));
});

test('F6 separa las referencias reales de los encabezados en informes y escapa criterios', async t => {
  const w = makeTeamWorkspace(t);
  const criteria = ['Comprobar "capacidad" y \\rutas\nsin omitir la segunda línea.', 'Confirmar la versión.'];
  const fake = 'inventada.md@' + '0'.repeat(64);
  const evidence = 'Criterios verificables de equipo.';
  const ref = (file: string) => file + '@' + createHash('sha256').update(readFileSync(join(w.projectRoot, file))).digest('hex');
  const spec = ref('SPEC.md');
  const readme = ref('README.md');
  const prompts: string[] = [];
  const team = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (input.role === 'researcher') return response('## Fuente ' + fake + '\n' + evidence);
      prompts.push(input.prompt);
      const rows = verdictTemplate(input.prompt);
      const output = JSON.stringify({ criteriaVerdicts: rows.map((row, index) => ({
        ...row, status: 'verified', evidence, versionRef: index ? fake : spec,
      })) });
      return { ...response(output), criteriaVerdicts: parseTeamVerdicts(output) };
    },
  });
  for (const sourceFiles of [['SPEC.md', 'README.md'], []]) {
    const { run } = await team.proposeTeamRun({ ...proposal, sourceFiles, acceptanceCriteria: criteria });
    await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
    await settled(team, run.id);
    await team.runTeamVerification({ runId: run.id });
    const { run: reviewed } = await settled(team, run.id);
    const prompt = prompts.at(-1)!;
    const rows = verdictTemplate(prompt);
    assert.deepEqual(rows.map(r => r.criterion), criteria);
    assert.ok(rows.every(r => r.versionRef === null));
    assert.equal(prompt.includes(fake), false);
    assert.equal(prompt.includes(evidence), false);
    for (const version of [spec, readme]) assert.equal(prompt.includes(JSON.stringify(version)), sourceFiles.length > 0);
    assert.deepEqual(reviewed.verification.criteriaVerdicts.map(r => r.status),
      [sourceFiles.length ? 'verified' : 'pending', 'pending']);
  }
});

test('F6 compara estado Git completo, contenido ya modificado y las fuentes finales al regresar el verificador', async t => {
  const w = makeTeamWorkspace(t);
  writeFileSync(join(w.projectRoot, 'SPEC.md'), 'Primera modificación\n');
  for (let i = 0; i < 105; i++) writeFileSync(join(w.projectRoot, 'dato-' + i), String(i));
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const team = new TeamExecutionService(w.dataRoot, {
    gitTimeoutMs: 60_000,
    getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (input.role !== 'verifier') return response();
      started.resolve();
      await gate.promise;
      const versionRef = input.contextMarkdown.match(/SPEC\.md@[0-9a-f]{64}/)![0];
      return { ...response(), criteriaVerdicts: [{ criterion: proposal.acceptanceCriteria[0]!,
        status: 'verified', evidence: 'Primera modificación', versionRef, note: '' }] };
    },
  });
  const { run } = await team.proposeTeamRun({ ...proposal, sourceFiles: ['README.md'] });
  const launched = await team.confirmAndLaunchTeamRun({ runId: run.id,
    approvedPermissions: teamPermissionScopes(run).map(s => ({ ...s, sourceFiles: ['SPEC.md'] })),
    workstreams: run.workstreams.map(ws => ({ id: ws.id, sourceFiles: ['SPEC.md'] })) });
  assert.deepEqual(launched.run.baseline.sourceHashes.map(f => f.relativePath), ['SPEC.md']);
  const finished = await settled(team, run.id);
  assert.ok(finished.run.baseline.gitStatusBefore!.length > 100);
  assert.equal(finished.run.baseline.gitUnchanged, true);
  await team.runTeamVerification({ runId: run.id });
  await started.promise;
  await assert.rejects(team.runTeamVerification({ runId: run.id }), /invalid-state/);
  writeFileSync(join(w.projectRoot, 'SPEC.md'), 'Segunda modificación\n');
  gate.resolve();
  const reviewed = await settled(team, run.id);
  assert.deepEqual(reviewed.run.baseline.gitStatusAfter, reviewed.run.baseline.gitStatusBefore);
  assert.equal(reviewed.run.baseline.gitUnchanged, false);
  assert.deepEqual(reviewed.run.verification.driftedFiles, ['SPEC.md']);
  assert.equal(reviewed.run.verification.criteriaVerdicts[0]?.status, 'pending');
});

test('F6 cancela una revisión registrada y descarta un resultado tardío; Git inobservable queda desconocido', async t => {
  const w = makeTeamWorkspace(t);
  // Un HEAD no verificable hace fallar la consulta, aunque status pudiera parecer vacío.
  writeFileSync(join(w.projectRoot, '.git', 'HEAD'), 'ref: refs/heads/inexistente\n');
  const gate = Promise.withResolvers<void>();
  let aborted = false;
  const started = Promise.withResolvers<void>();
  const team = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (input.role === 'verifier') {
        started.resolve();
        input.signal.addEventListener('abort', () => { aborted = true; }, { once: true });
        await gate.promise;
      }
      return response();
    },
  });
  const { run } = await team.proposeTeamRun(proposal);
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  const baseline = (await settled(team, run.id)).run.baseline;
  assert.equal(baseline.gitUnchanged, null);
  assert.match(baseline.gitUnknownReason ?? '', /sin commits|no tiene commits/);
  await team.runTeamVerification({ runId: run.id });
  await started.promise;
  const cancel = team.cancelTeamRun({ runId: run.id });
  await waitForRun(team, run.id, r => r.status === 'cancelling');
  assert.equal(aborted, true);
  gate.resolve();
  assert.equal((await cancel).run.verification.status, 'cancelled');
  await assert.rejects(team.acceptTeamReport({ runId: run.id, decision: 'accepted' }), /invalid-state/);
});

test('F6 publica el lote de permisos completo para el reparto confirmado y conserva los permisos del proyecto', async t => {
  const w = makeTeamWorkspace(t);
  const broker = new PolicyBrokerService(w.dataRoot);
  const calls: string[] = [];
  const team = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks, policyBroker: broker,
    teamExecutor: async input => { calls.push(input.agentId); return response(); },
  });
  const { run } = await team.proposeTeamRun({ ...proposal, antigravityAvailable: false });
  const scopes = teamPermissionScopes(run);
  assert.deepEqual(scopes.map(s => s.agentId), ['codex', 'codex', 'claude-code']);
  const approve = { runId: run.id, approvedPermissions: scopes };
  await assert.rejects(team.confirmAndLaunchTeamRun({ ...approve,
    workstreams: [{ id: 'ws-1', sourceFiles: ['README.md'] }] }), /plan-changed/);
  const grant = PolicyBrokerService.prototype.grantPermission;
  let count = 0;
  const mock = t.mock.method(PolicyBrokerService.prototype, 'grantPermission', function (
    this: PolicyBrokerService, input: Parameters<typeof grant>[0]) {
    if (++count === 3) throw new Error('Fallo antes de conceder red');
    return grant.call(this, input);
  });
  await assert.rejects(team.confirmAndLaunchTeamRun(approve), /Fallo antes/);
  mock.mock.restore();
  const pending = (await team.getSnapshot()).runs[0]!;
  assert.equal(pending.planConfirmedAt, null);
  assert.equal(pending.permissionBundleId, null);
  assert.equal(calls.length, 0);
  assert.ok(!fs.readdirSync(dirname(team.statePath)).some(f => f.startsWith('bundle-')));
  const launched = await team.confirmAndLaunchTeamRun(approve);
  await settled(team, run.id);
  const scoped = new PolicyBrokerService(join(dirname(team.statePath), launched.run.permissionBundleId!));
  const grants = (await scoped.getSnapshot()).grants;
  assert.deepEqual(new Set(grants.map(g => g.agentId)), new Set(['codex', 'claude-code']));
  assert.deepEqual(new Set(grants.filter(g => g.capability === 'file-read').map(g => g.pathScope)), new Set([join(w.projectRoot, 'SPEC.md')]));
  assert.equal((await broker.getSnapshot()).grants.length, 0);
  assert.deepEqual(calls, ['codex', 'codex']);
});

test('F6 rechaza identidades distintas en el descriptor y persiste la pérdida de una fuente antes del ejecutor', async t => {
  const w = makeTeamWorkspace(t);
  const calls: string[] = [];
  const team = new TeamExecutionService(w.dataRoot, {
    getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      calls.push(input.workstreamId!);
      return response();
    },
  });
  const fake = changeDescriptorStats(t, join(w.projectRoot, 'SPEC.md'), stat => { stat.ino += 1n; });
  try {
    await assert.rejects(team.proposeTeamRun(proposal), /source-changed/);
  } finally {
    fake();
  }
  const linked = join(w.projectRoot, 'fuente-con-dos-enlaces.txt');
  fs.linkSync(join(w.projectRoot, 'README.md'), linked);
  await assert.rejects(team.proposeTeamRun({ ...proposal, sourceFiles: ['README.md'] }), /unsafe-source/);
  fs.unlinkSync(linked);
  writeFileSync(join(w.projectRoot, 'grande.txt'), Buffer.alloc(128 * 1024 + 1));
  await assert.rejects(team.proposeTeamRun({ ...proposal, sourceFiles: ['grande.txt'] }), /source-too-large/);
  const { run } = await team.proposeTeamRun(proposal);
  await team.confirmAndLaunchTeamRun({ runId: run.id,
    approvedPermissions: teamPermissionScopes(run).map(s => ({ ...s, sourceFiles: s.role === 'ws-1' ? ['README.md'] :
      s.role === 'verifier' ? ['README.md', 'SPEC.md'] : s.sourceFiles })), workstreams: [{ id: 'ws-1', sourceFiles: ['README.md'] }] });
  // El lanzamiento ya se persistió. Se pierde la fuente antes de abrirla para la segunda línea.
  fs.unlinkSync(join(w.projectRoot, 'SPEC.md'));
  const done = await settled(team, run.id);
  assert.equal(done.run.status, 'partial-failed');
  assert.equal(done.run.workstreams[1].attempts[0]?.status, 'failed');
  assert.match(done.run.workstreams[1].attempts[0]?.error ?? '', /SPEC\.md/);
  assert.deepEqual(calls, ['ws-1']);
});

test('F6 detecta un cambio de HEAD con el mismo estado limpio y conserva el informe que el usuario rechazó', async t => {
  const w = makeTeamWorkspace(t);
  const opts = { getProjects: () => w.projects, getTasks: () => w.tasks, teamExecutor: async () => response() };
  const team = new TeamExecutionService(w.dataRoot, opts);
  const { run } = await team.proposeTeamRun(proposal);
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await settled(team, run.id);
  execFileSync('git', ['commit', '--allow-empty', '-m', 'Otra revisión del proyecto de prueba'], {
    cwd: w.projectRoot, stdio: 'ignore', windowsHide: true,
  });
  await team.runTeamVerification({ runId: run.id });
  const reviewed = await settled(team, run.id);
  assert.deepEqual(reviewed.run.baseline.gitStatusBefore, reviewed.run.baseline.gitStatusAfter);
  assert.notEqual(reviewed.run.baseline.gitCommit, reviewed.run.baseline.gitCommitAfter);
  assert.equal(reviewed.run.baseline.gitUnchanged, false);
  await team.acceptTeamReport({ runId: run.id, decision: 'rejected' });
  const disk = JSON.parse(readFileSync(team.statePath, 'utf8'));
  delete disk.runs[0].planConfirmedAt;
  disk.runs[0].verification.criteriaVerdicts = [{ criterion: proposal.acceptanceCriteria[0], status: 'verified', evidence: 'informe' }];
  writeFileSync(team.statePath, JSON.stringify(disk));
  const reopened = new TeamExecutionService(w.dataRoot, opts);
  const historical = (await reopened.getSnapshot()).runs[0]!;
  assert.equal(historical.userDecision.status, 'rejected');
  assert.deepEqual(historical.verification.criteriaVerdicts, disk.runs[0].verification.criteriaVerdicts);
  assert.equal(historical.baseline.gitUnchanged, null);
});

test('F6 reconcilia el verificador interrumpido tras reabrir, incluso si el usuario había pedido cancelar', async t => {
  const w = makeTeamWorkspace(t);
  let calls = 0;
  const opts = {
    getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async () => { calls++; return response(); },
  };
  const team = new TeamExecutionService(w.dataRoot, opts);
  const { run } = await team.proposeTeamRun(proposal);
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await settled(team, run.id);
  const disk = JSON.parse(readFileSync(team.statePath, 'utf8'));
  disk.runs[0].status = 'verifying';
  disk.runs[0].verification.status = 'running';
  writeFileSync(team.statePath, JSON.stringify(disk));
  const recovered = new TeamExecutionService(w.dataRoot, opts);
  await assert.rejects(recovered.runTeamVerification({ runId: run.id }), /reconciliation-required/);
  await assert.rejects(recovered.setCoordinatorAvailability({ runId: run.id, antigravityAvailable: false }), /invalid-state/);
  assert.equal(calls, 2);
  await recovered.runTeamVerification({ runId: run.id, reconciliationNote: 'Sesión terminada.' });
  const verified = await settled(recovered, run.id);
  assert.equal(verified.run.verification.reconciliationNote, 'Sesión terminada.');
  assert.equal(calls, 3);
  disk.runs[0].status = 'cancelling';
  disk.runs[0].cancellationState = 'requested';
  writeFileSync(team.statePath, JSON.stringify(disk));
  const interrupted = new TeamExecutionService(w.dataRoot, opts);
  const pending = (await interrupted.getSnapshot()).runs[0]!;
  assert.equal(pending.verification.status, 'uncertain');
  assert.equal(pending.cancellationState, 'requested');
  await assert.rejects(interrupted.cancelTeamRun({ runId: run.id }), /reconciliation-required/);
  const confirmed = await interrupted.cancelTeamRun({ runId: run.id, reconciliationNote: 'Comprobada la salida del proceso.' });
  assert.equal(confirmed.run.status, 'cancelled');
  assert.equal(confirmed.run.cancellationState, 'confirmed');
  assert.equal(confirmed.run.verification.reconciliationNote, 'Comprobada la salida del proceso.');
  assert.equal(calls, 3);
});

test('F6 bloquea el lanzamiento tras la caída, exige el lote explícito y llega a revisión al restaurar Antigravity', async t => {
  const w = makeTeamWorkspace(t);
  const broker = new PolicyBrokerService(w.dataRoot);
  await grantAllTeamAgents(broker, proposal.projectId, w.projectRoot);
  const calls: string[] = [];
  const team = new TeamExecutionService(w.dataRoot, { getProjects: () => w.projects, getTasks: () => w.tasks,
    policyBroker: broker, teamExecutor: async input => { calls.push(input.role); return response(); } });
  const { run } = await team.proposeTeamRun(proposal);
  const runId = run.id;
  const down = await team.setCoordinatorAvailability({ runId, antigravityAvailable: false });
  assert.equal(down.run.verifierAgentId, null);
  await assert.rejects(team.confirmAndLaunchTeamRun({ runId, approvedPermissions: teamPermissionScopes(down.run) }), /verifier-required/);
  const waiting = (await team.getSnapshot()).runs[0]!;
  assert.equal(waiting.status, 'awaiting-plan-confirmation');
  assert.equal(waiting.permissionBundleId, null);
  assert.deepEqual(calls, []);
  const restored = await team.setCoordinatorAvailability({ runId, antigravityAvailable: true });
  const approvedPermissions = teamPermissionScopes(restored.run);
  assert.deepEqual(approvedPermissions.at(-1), { role: 'verifier', agentId: 'antigravity', sourceFiles: ['SPEC.md'] });
  // Un consumidor JS puede omitir una propiedad requerida por TypeScript.
  await assert.rejects(team.confirmAndLaunchTeamRun({ runId, approvedPermissions: undefined! }), /permission-denied/);
  await assert.rejects(team.confirmAndLaunchTeamRun({ runId, approvedPermissions, verifierAgentId: 'forja' }), /invalid-agent/);
  await assert.rejects(team.confirmAndLaunchTeamRun({ runId, approvedPermissions, verifierModel: 'gpt-6.2-astra' }), /invalid-model/);
  assert.deepEqual(calls, []);
  await team.confirmAndLaunchTeamRun({ runId, approvedPermissions });
  assert.equal((await settled(team, runId)).run.status, 'awaiting-verification');
  await team.runTeamVerification({ runId });
  const reviewed = (await settled(team, runId)).run;
  assert.equal(reviewed.verification.status, 'completed');
  assert.deepEqual(calls, ['researcher', 'researcher', 'verifier']);
  const rejected = await team.acceptTeamReport({ runId, decision: 'rejected' });
  assert.equal(rejected.run.permissionBundleId, null);
  assert.equal(fs.existsSync(join(dirname(team.statePath), reviewed.permissionBundleId!)), false);
});

test('F6 recupera un lote antiguo sin verificador únicamente con consentimiento sobre el reparto actual', async t => {
  const w = makeTeamWorkspace(t);
  const team = new TeamExecutionService(w.dataRoot, { getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async () => response() });
  const { run } = await team.proposeTeamRun(proposal);
  const approvedPermissions = teamPermissionScopes(run);
  const { run: launched } = await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions });
  await settled(team, run.id);
  const disk = JSON.parse(readFileSync(team.statePath, 'utf8'));
  disk.runs[0].approvedPermissions.pop();
  writeFileSync(team.statePath, JSON.stringify(disk));
  await assert.rejects(team.runTeamVerification({ runId: run.id }), /permission-denied/);
  await assert.rejects(team.runTeamVerification({ runId: run.id, approvedPermissions: approvedPermissions.slice(0, 2) }), /plan-changed/);
  assert.equal((await team.getSnapshot()).runs[0]!.permissionBundleId, launched.permissionBundleId);
  await team.runTeamVerification({ runId: run.id, approvedPermissions });
  const reviewed = (await settled(team, run.id)).run;
  assert.equal(reviewed.verification.status, 'completed');
  assert.notEqual(reviewed.permissionBundleId, launched.permissionBundleId);
  assert.equal(fs.existsSync(join(dirname(team.statePath), launched.permissionBundleId!)), false);
});

test('F6 requiere confirmar los dos informes y las fuentes para el relevo de Antigravity a Claude Code', async t => {
  const w = makeTeamWorkspace(t);
  const reviews: string[] = [];
  const team = new TeamExecutionService(w.dataRoot, { getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (input.role === 'verifier') {
        reviews.push(input.agentId);
        assert.equal(input.model, 'claude-opus-5-5');
        assert.equal(input.readOnly, true);
        assert.ok(input.contextMarkdown.includes('Informe ws-1') && input.contextMarkdown.includes('Informe ws-2'));
      }
      return response('Informe ' + input.workstreamId);
    } });
  const { run } = await team.proposeTeamRun(proposal);
  const runId = run.id;
  const approvedPermissions = teamPermissionScopes(run).map(s => s.role === 'ws-1' ? { ...s, agentId: 'codex' as const } : s);
  const { run: launched } = await team.confirmAndLaunchTeamRun({ runId, approvedPermissions,
    workstreams: [{ id: 'ws-1', agentId: 'codex' }], verifierModel: 'gemini-4-neon-xhigh' });
  await settled(team, runId);
  await team.setCoordinatorAvailability({ runId, antigravityAvailable: false });
  const restored = await team.setCoordinatorAvailability({ runId, antigravityAvailable: true });
  assert.equal(restored.run.verifierModel, 'gemini-4-neon-xhigh');
  assert.equal(needsTeamReviewApproval(restored.run), false);
  const { run: relay } = await team.setCoordinatorAvailability({ runId, antigravityAvailable: false });
  assert.equal(relay.verifierAgentId, 'claude-code');
  assert.equal(needsTeamReviewApproval(relay), true);
  assert.deepEqual(teamPermissionScopes(relay).at(-1), { role: 'verifier', agentId: 'claude-code', sourceFiles: ['SPEC.md'] });
  await assert.rejects(team.runTeamVerification({ runId }), /permission-denied/);
  await assert.rejects(team.runTeamVerification({ runId, approvedPermissions }), /plan-changed/);
  assert.deepEqual(reviews, []);
  assert.equal((await team.getSnapshot()).runs[0]!.permissionBundleId, launched.permissionBundleId);
  await team.runTeamVerification({ runId, approvedPermissions: teamPermissionScopes(relay) });
  const reviewed = (await settled(team, runId)).run;
  assert.equal(reviewed.verification.status, 'completed');
  assert.deepEqual(reviews, ['claude-code']);
  assert.equal(fs.existsSync(join(dirname(team.statePath), launched.permissionBundleId!)), false);
});

test('F6 contrasta ocho positivos con la fuente y conserva el JSON original y el incumplimiento sin cita', async t => {
  const w = makeTeamWorkspace(t);
  const line = 'Versión ágil 2'; // Doce letras y números, menos de veinte caracteres.
  const punctuation = 'abc' + '-'.repeat(30);
  writeFileSync(join(w.projectRoot, 'SPEC.md'), ['OK', '}', '---', line, 'Se analiza la documentación del proyecto.',
    'La revisión continúa aquí.', punctuation + 'resto'].join('\r\n'));
  const criteria = Array.from({ length: 9 }, (_, i) => 'Criterio ' + (i + 1));
  const team = new TeamExecutionService(w.dataRoot, { getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (input.role !== 'verifier') return response('Informe del investigador con una frase verificable.');
      const ref = input.contextMarkdown.match(/## Fuente (SPEC\.md@[\da-f]{64})/)?.[1];
      const report = input.contextMarkdown.match(/(att-[\da-f-]+@[\da-f]{64})/)![1];
      const evidence = ['OK', 'Informe del investigador con una frase verificable.', '}', '---', punctuation,
        line, 'documentación del proyecto.\nLa revisión', 'documentación del proyecto.\r\nLa revisión', 'a'];
      const rows = criteria.map((criterion, i) => ({ criterion, status: i === 8 ? 'unmet' : 'verified',
        evidence: evidence[i],
        versionRef: i === 1 || !ref ? report : ref, note: 'El revisor explica el resultado.' }));
      const output = JSON.stringify({ criteriaVerdicts: rows });
      return { ...response(output), criteriaVerdicts: parseTeamVerdicts(output) };
    } });
  for (const withSource of [true, false]) {
    const { run } = await team.proposeTeamRun({ ...proposal, acceptanceCriteria: criteria, sourceFiles: withSource ? ['SPEC.md'] : [] });
    await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
    await settled(team, run.id);
    await team.runTeamVerification({ runId: run.id });
    const v = (await settled(team, run.id)).run.verification;
    assert.equal(parseTeamVerdicts(v.rawResponse!).filter(c => c.status === 'verified').length, 8);
    assert.equal(v.summary, withSource ? 'Verificados: 3 · Incumplidos: 1 · Pendientes: 5 · Deriva: ninguna detectada'
      : 'Verificados: 0 · Incumplidos: 1 · Pendientes: 8 · Deriva: ninguna detectada');
    assert.ok(v.criteriaVerdicts.slice(0, 5).every(c => c.status === 'pending' && c.versionRef === null));
    assert.ok(v.criteriaVerdicts.slice(5, 8).every(c => c.status === (withSource ? 'verified' : 'pending')));
    assert.equal(v.criteriaVerdicts[8]!.status, 'unmet');
    assert.equal(v.criteriaVerdicts[8]!.versionRef, null);
    assert.match(v.criteriaVerdicts[8]!.note, /sin cita.*El revisor explica/);
    if (!withSource) assert.match(v.criteriaVerdicts[0]!.note, /Sin fuentes seleccionadas/);
    if (withSource) {
      const disk = JSON.parse(readFileSync(team.statePath, 'utf8'));
      const old = disk.runs[0].verification;
      old.summary = old.rawResponse;
      delete old.rawResponse;
      old.criteriaVerdicts[8] = { ...old.criteriaVerdicts[8], status: 'pending', note: 'Sin cita' };
      for (const status of ['accepted', 'rejected']) {
        const closed = structuredClone(disk.runs[0]);
        closed.id += '-' + status;
        closed.status = closed.userDecision.status = status;
        closed.permissionBundleId = null;
        disk.runs.push(closed);
      }
      writeFileSync(team.statePath, JSON.stringify(disk));
      const [migrated, ...closed] = (await team.getSnapshot()).runs;
      assert.ok(migrated);
      assert.equal(migrated.status, 'awaiting-verification');
      assert.equal(migrated.verification.rawResponse, v.rawResponse);
      assert.equal(migrated.verification.criteriaVerdicts[8]?.status, 'unmet');
      assert.equal(migrated.verification.summary, 'Verificados: 0 · Incumplidos: 1 · Pendientes: 8 · Deriva: ninguna detectada');
      assert.deepEqual(closed.map(r => r.status), ['accepted', 'rejected']);
      for (const historical of closed) {
        assert.deepEqual(historical.verification.criteriaVerdicts, old.criteriaVerdicts);
        assert.equal(historical.verification.summary, old.summary);
        assert.deepEqual(historical.verification.pendingPoints, old.pendingPoints);
        assert.equal(historical.userDecision.status, historical.status);
      }
    }
  }
});

test('F6 consulta Git instalado desde fuera del proyecto y aísla el entorno y la configuración de filtros', async t => {
  const w = makeTeamWorkspace(t);
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: w.projectRoot, encoding: 'utf8' }).trim();
  // Un homónimo inerte basta: si se escogiera, no podría contestar rev-parse.
  execFileSync('git', ['config', 'filter.prueba.clean', 'filtro-inexistente-de-prueba'], { cwd: w.projectRoot });
  execFileSync('git', ['config', 'filter.prueba.required', 'true'], { cwd: w.projectRoot });
  execFileSync('git', ['config', 'core.hooksPath', 'hooks-del-proyecto'], { cwd: w.projectRoot });
  writeFileSync(join(w.projectRoot, '.gitattributes'), 'SPEC.md filter=prueba\n');
  writeFileSync(join(w.projectRoot, 'SPEC.md'), 'Cambio local para contrastar el filtro.\n');
  writeFileSync(join(w.projectRoot, 'git.exe'), 'Archivo de prueba, sin código ejecutable.');
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_GLOBAL']) {
    const prev = process.env[key];
    process.env[key] = join(w.base, 'ajeno');
    t.after(() => { if (prev === undefined) delete process.env[key]; else process.env[key] = prev; });
  }
  const orphan = mkdtempSync(join(w.dataRoot, 'team-git-'));
  writeFileSync(join(orphan, 'HEAD'), commit);
  const unrelated = join(w.dataRoot, 'team-git-documentacion');
  mkdirSync(unrelated);
  const team = new TeamExecutionService(w.dataRoot, { getProjects: () => w.projects, getTasks: () => w.tasks });
  assert.equal(fs.existsSync(orphan), false);
  assert.equal(fs.existsSync(unrelated), true);
  const { run } = await team.proposeTeamRun(proposal);
  assert.equal(run.baseline.gitCommit, commit);
  assert.ok(run.baseline.gitStatusBefore?.includes('?? git.exe'));
  assert.ok(run.baseline.gitStatusBefore?.includes(' M SPEC.md'));
  assert.deepEqual(fs.readdirSync(w.dataRoot).filter(dir => dir.startsWith('team-git-')), ['team-git-documentacion']);
});

test('F6 distingue los diagnósticos de Git sin depender del idioma del sistema', () => {
  assert.match(gitFailureReason({ code: 'ENOENT' }) ?? '', /ejecutable/);
  assert.match(gitFailureReason({ code: 128, stderr: Buffer.from('fatal: not a git repository') }) ?? '', /no pertenece/);
  assert.match(gitFailureReason({ code: 128, stderr: 'fatal: Needed a single revision' }) ?? '', /commits/);
  assert.match(gitFailureReason({ code: 128, stderr: 'fatal: detected dubious ownership in repository' }) ?? '', /propiedad dudosa/);
  assert.match(gitFailureReason({ killed: true }) ?? '', /tiempo de espera/);
});

test('el resolvedor compartido de Git ignora instalaciones enlazadas y copias del proyecto', {
  skip: process.platform !== 'win32',
}, t => {
  const w = makeTeamWorkspace(t);
  const install = join(w.base, 'installation');
  mkdirSync(install);
  const executable = join(install, 'git.exe');
  writeFileSync(executable, 'fixture inerte');
  writeFileSync(join(w.projectRoot, 'git.exe'), 'fixture inerte');
  const linked = join(w.base, 'junction');
  fs.symlinkSync(install, linked, 'junction');
  const previousPath = process.env.PATH;
  const previousProgramFiles = process.env.ProgramFiles;
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousProgramFiles === undefined) delete process.env.ProgramFiles;
    else process.env.ProgramFiles = previousProgramFiles;
  });
  process.env.ProgramFiles = w.base;
  process.env.PATH = [w.projectRoot, linked].join(delimiter);
  assert.equal(resolveGitExecutable(w.projectRoot), null);
  process.env.PATH += delimiter + install;
  assert.equal(resolveGitExecutable(w.projectRoot), fs.realpathSync.native(executable));
});

test('se usa el Git de verdad y no su lanzador, que abre dos programas por orden', { skip: process.platform !== 'win32' }, t => {
  const w = makeTeamWorkspace(t), previous = process.env.ProgramFiles;
  t.after(() => { if (previous === undefined) delete process.env.ProgramFiles; else process.env.ProgramFiles = previous; });
  process.env.ProgramFiles = w.base;
  // Desde la 2.56, Git para Windows lo instala en `ucrt64` en vez de `mingw64`.
  for (const folder of ['cmd', 'mingw64/bin', 'ucrt64/bin']) {
    const executable = join(w.base, 'Git', folder, 'git.exe');
    mkdirSync(dirname(executable), { recursive: true });
    writeFileSync(executable, 'fixture inerte');
    assert.equal(resolveGitExecutable(w.projectRoot), fs.realpathSync.native(executable));
  }
});

test('F6 permite leer el estado con lotes bloqueados y reintenta su borrado, incluso al reabrir', async t => {
  const w = makeTeamWorkspace(t);
  const opts = { getProjects: () => w.projects, getTasks: () => w.tasks, teamExecutor: async () => response() };
  const team = new TeamExecutionService(w.dataRoot, opts);
  const { run } = await team.proposeTeamRun(proposal);
  const { run: launched } = await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await settled(team, run.id);
  const disk = JSON.parse(readFileSync(team.statePath, 'utf8'));
  disk.runs[0].status = 'cancelled';
  disk.runs[0].cancellationState = 'confirmed';
  writeFileSync(team.statePath, JSON.stringify(disk));
  const locked = join(dirname(team.statePath), launched.permissionBundleId!);
  const remove = fs.rmSync;
  const errors = ['EBUSY', 'EPERM'];
  const busy = t.mock.method(fs, 'rmSync', (path: fs.PathLike, options?: fs.RmOptions) => {
    if (path === locked && errors.length) {
      assert.ok(options?.maxRetries);
      throw Object.assign(new Error('Bloqueado'), { code: errors.shift() });
    }
    remove(path, options);
  });
  try {
    for (let i = 0; i < 2; i++) {
      const snapshot = await team.getSnapshot();
      assert.equal(snapshot.runs[0]!.permissionBundleId, null);
      assert.equal(snapshot.runs[0]!.status, 'cancelled');
      assert.ok(fs.existsSync(locked));
    }
    assert.deepEqual(errors, []);
    await new TeamExecutionService(w.dataRoot, opts).getSnapshot();
    assert.equal(fs.existsSync(locked), false);
  } finally { busy.mock.restore(); }
});

test('F6 limita archivos de Git, muestra el motivo y conserva un cambio ya observado', async t => {
  const w = makeTeamWorkspace(t);
  const team = new TeamExecutionService(w.dataRoot, { getProjects: () => w.projects, getTasks: () => w.tasks,
    teamExecutor: async input => {
      if (input.workstreamId === 'ws-1') writeFileSync(join(w.projectRoot, 'nuevo.txt'), 'Cambio ajeno a las fuentes.');
      return response();
    } });
  const { run } = await team.proposeTeamRun(proposal);
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  assert.equal((await settled(team, run.id)).run.baseline.gitUnchanged, false);
  for (let i = 0; i < 257; i++) writeFileSync(join(w.projectRoot, 'extra-' + i), 'x');
  await team.runTeamVerification({ runId: run.id });
  const after = (await settled(team, run.id)).run.baseline;
  assert.equal(after.gitIdentityAfter, null);
  assert.equal(after.gitUnchanged, false);
  assert.match(after.gitUnknownReason ?? '', /256 archivos/);
  const over = await team.proposeTeamRun(proposal);
  assert.equal(over.run.baseline.gitUnchanged, null);
  assert.match(over.run.baseline.gitUnknownReason ?? '', /256 archivos/);
});

test('F6 lee el package.json de este worktree con ctime variable y valida la ruta canónica de una unidad asignada', async t => {
  const root = resolve('.');
  const expected = createHash('sha256').update(readFileSync(join(root, 'package.json'))).digest('hex');
  let n = 0;
  const handle = changeDescriptorStats(t, join(root, 'package.json'), stat => { stat.ctimeNs += BigInt(++n); });
  try {
    const real = await readSafeSourceFile(root, 'package.json');
    assert.equal(real.sha256, expected);
    assert.equal(real.relativePath, 'package.json');
    assert.ok(n >= 2);
    if (process.platform === 'win32') {
      const native = fs.realpathSync.native;
      let canonicalCalls = 0;
      const canonical = t.mock.method(fs.realpathSync, 'native', (path: string) => {
        canonicalCalls++;
        const found = native(path);
        return found.startsWith(root) ? '\\\\servidor\\proyectos' + found.slice(root.length) : found;
      });
      syncBuiltinESMExports();
      try {
        const mapped = await readSafeSourceFile(root, 'package.json');
        assert.deepEqual(mapped, real);
        assert.ok(canonicalCalls >= 2);
      } finally { canonical.mock.restore(); syncBuiltinESMExports(); }
    }
  } finally {
    handle();
  }
});

test('F6 valida datos IPC antes de operar sobre criterios, destinatarios, motivos o notas', () => {
  for (const bad of [42, [''], ['x'.repeat(1001)], Array(13).fill('criterio'), [true]]) {
    assert.throws(() => parseTeamInput('proposeTeamRun', { ...proposal, acceptanceCriteria: bad }), /team:invalid-input.*acceptanceCriteria/);
  }
  assert.deepEqual(parseTeamInput('proposeTeamRun', proposal), proposal);
  assert.throws(() => parseTeamInput('setCoordinatorAvailability', { runId: 'x', antigravityAvailable: 1 }), /invalid-input.*antigravityAvailable/);
  for (const reason of [false, 'x'.repeat(401)]) {
    assert.throws(() => parseTeamInput('setCoordinatorAvailability', { runId: 'x', antigravityAvailable: true, reason }), /invalid-input.*reason/);
  }
  for (const note of [{}, 'x'.repeat(501)]) {
    assert.throws(() => parseTeamInput('acceptTeamReport', { runId: 'x', decision: 'accepted', note }), /invalid-input.*note/);
  }
  assert.throws(() => parseTeamInput('runTeamVerification', { runId: 'x', reconciliationNote: [] }), /invalid-input.*reconciliationNote/);
  assert.throws(() => parseTeamInput('confirmAndLaunchTeamRun', { runId: 'x', workstreams: [null] }), /invalid-input.*workstreams/);
  assert.throws(() => parseTeamInput('confirmAndLaunchTeamRun', { runId: 'x', approvedPermissions: [{ role: 'v', agentId: 'codex', sourceFiles: [3] }] }), /invalid-input.*sourceFiles/);
});

test('5.3: cada operación IPC acepta los campos de la interfaz y rechaza la autoridad del remitente', () => {
  const permission = { role: 'verifier', agentId: 'codex', sourceFiles: ['entrada.md'], destination: 'ejemplo.invalid', accountKey: 'modelo' };
  const stream = { id: 'frente', title: 'Revisión', model: 'modelo', agentId: 'codex', question: '¿Está completo?', limits: 'lectura', expectedOutput: 'dictamen', sourceFiles: ['entrada.md'] };
  const inputs = {
    proposeTeamRun: { ...proposal, title: 'Entrega', templateId: 'base', antigravityAvailable: true },
    confirmAndLaunchTeamRun: { runId: 'x', workstreams: [stream], approvedPermissions: [permission], verifierAgentId: null, verifierModel: null },
    planWithOrchestrator: { runId: 'x', approvedPermissions: [permission] },
    cancelTeamRun: { runId: 'x', reconciliationNote: 'Pausa' },
    reconcileAndRetryWorkstream: { runId: 'x', workstreamId: 'frente', previousAttemptId: 'intento', reconciliationNote: 'Revisado', approvedPermissions: [permission], agentId: 'codex', model: 'modelo' },
    setCoordinatorAvailability: { runId: 'x', antigravityAvailable: true, reason: 'Disponible' },
    runTeamVerification: { runId: 'x', approvedPermissions: [permission], reconciliationNote: 'Revisado' },
    acceptTeamReport: { runId: 'x', decision: 'accepted', decidedBy: 'usuario', note: 'Revisado' },
  };
  for (const method of Object.keys(inputs) as Array<keyof typeof inputs>) {
    assert.deepEqual(parseTeamInput(method, inputs[method]), inputs[method]);
    assert.throws(() => parseTeamInput(method, { ...inputs[method], authority: 'local-authored' }), /invalid-input.*authority/);
  }
  assert.throws(() => parseTeamInput('cancelTeamRun', { runId: 'x', approvedPermissions: [] }), /invalid-input.*approvedPermissions/);
  assert.throws(() => parseTeamInput('confirmAndLaunchTeamRun', {
    ...inputs.confirmAndLaunchTeamRun, workstreams: [{ ...stream, extra: true }],
  }), /invalid-input.*workstreams\.extra/);
  assert.throws(() => parseTeamInput('planWithOrchestrator', {
    runId: 'x', approvedPermissions: [{ ...permission, extra: true }],
  }), /invalid-input.*approvedPermissions\.extra/);
});
