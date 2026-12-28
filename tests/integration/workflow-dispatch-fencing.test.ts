import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { teamPermissionScopes } from '../../packages/contracts/src/team-execution.ts';
import { BASE_TEAM_TEMPLATE } from '../../packages/contracts/src/api-workers.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { bundleBroker } from '../../packages/core/src/team-execution-permissions.ts';
import { TeamExecutionService } from '../../packages/core/src/team-execution-service.ts';
import { WorkflowStudioService } from '../../packages/core/src/workflow-studio-service.ts';

async function waitForTeamPhase(team: TeamExecutionService, id: string, phase: 'awaiting-verification' | 'opinion' | 'failed' | 'awaiting-acceptance') {
  for (let i = 0; i < 500; i++) {
    const row = (await team.getSnapshot()).runs.find(candidate => candidate.id === id)!;
    if (phase === 'awaiting-verification' || phase === 'awaiting-acceptance') {
      if (row.status === phase) return row;
    }
    if (phase === 'opinion' && row.status !== 'verifying' && row.verification.secondOpinion) return row;
    if (phase === 'failed' && row.verification.status === 'failed') return row;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('No terminó la fase de prueba ' + phase);
}

function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-source-fence-'));
  const root = join(base, 'project');
  const data = join(base, 'data');
  mkdirSync(root); mkdirSync(data);
  writeFileSync(join(root, 'note.md'), 'Synthetic selected text');
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
  const replace = () => {
    const previous = join(base, 'original');
    assert.equal(dirname(root), base); assert.equal(dirname(previous), base);
    renameSync(root, previous); mkdirSync(root);
    writeFileSync(join(root, 'note.md'), 'Synthetic selected text');
  };
  return { root, data, replace, getProjects: () => [{ id: 'p', name: 'Proyecto', root }] };
}

test('El permiso persistente de una etapa exige también la longitud exacta del contenido', t => {
  const w = fixture(t);
  const broker = new PolicyBrokerService(w.data);
  const bundle = { sha256: 'a'.repeat(64), label: 'Ficha de lectura', bytes: 25 };
  const scope = {
    projectId: 'p', projectRoot: w.root, targetPath: null, agentId: 'codex' as const,
    accountKey: 'synthetic', operation: 'team-step' as const, model: 'fixture', bundle,
  };
  broker.recordDelegationDecision(scope, 'allow-always');
  const reopened = new PolicyBrokerService(w.data);
  assert.equal(reopened.useDelegationGrant(scope), true);
  const changed = { ...scope, bundle: { ...bundle, bytes: bundle.bytes + 1 } };
  assert.equal(reopened.hasDelegationGrant(changed), false);
  assert.equal(reopened.useDelegationGrant(changed), false);
  assert.equal(reopened.hasDelegationGrant(scope), true);
});

for (const change of ['file-read', 'child-process', 'network', 'root'] as const) {
  test('EGM vuelve a verificar ' + change + ' durante la autorización sin duplicar la auditoría', async t => {
    const w = fixture(t);
    const policy = new PolicyBrokerService(w.data);
    for (const capability of ['file-read', 'child-process', 'network'] as const) {
      await policy.grantPermission({ projectId: 'p', agentId: 'claude-code', capability,
        ...(capability === 'network' ? {} : { pathScope: w.root }) });
    }
    let sent = 0;
    let verified = 0;
    const studio = new WorkflowStudioService(w.data, { getProjects: w.getProjects, policyBroker: policy,
      egmStageExecutor: async input => {
        assert.ok(input.verifySource); input.verifySource();
        const before = await policy.getSnapshot();
        assert.equal(before.requestHistory.length, 3);
        if (change === 'root') w.replace();
        else await policy.revokePermission({ grantId: before.grants.find(g => g.capability === change)!.id });
        verified++;
        input.verifySource();
        sent++;
        return { status: 'completed', output: 'Synthetic', effectiveModel: input.model, sessionId: null, error: null };
      } });
    const { egmRun } = await studio.runEgmWorkflow({ projectId: 'p', objective: 'Revisar nota', sourceFiles: ['note.md'] });
    assert.equal(verified, 1); assert.equal(sent, 0);
    assert.equal(egmRun.status, 'partial-failed'); assert.equal(egmRun.failedStageId, 'draft');
    assert.match(egmRun.failureMessage!, change === 'root' ? /carpeta física/ : /Sin permiso activo/);
    assert.equal((await policy.getSnapshot()).requestHistory.length, 3);
    if (change === 'root') {
      await assert.rejects(studio.runEgmWorkflow({ projectId: 'p', objective: egmRun.objective, resumeFromRunId: egmRun.id }), /carpeta física/);
    }
  });
}

test('dos investigadores de Equipo conservan la carpeta física original al esperar sus permisos', async t => {
  const w = fixture(t);
  const both = Promise.withResolvers<void>();
  const observed = Promise.withResolvers<void>();
  let ready = 0; let denied = 0;
  const team = new TeamExecutionService(w.data, { getProjects: w.getProjects, getTasks: () => [{ id: 't', projectId: 'p' }],
    teamExecutor: async input => {
      input.verifySource!();
      if (++ready === 2) { w.replace(); both.resolve(); }
      await both.promise;
      assert.throws(input.verifySource!, /carpeta física/);
      if (++denied === 2) observed.resolve();
      return { status: 'failed', output: '', effectiveModel: null, sessionId: null, error: 'Raíz cambiada' };
    } });
  const { run } = await team.proposeTeamRun({ projectId: 'p', taskId: 't', objective: 'Revisar nota', sourceFiles: ['note.md'] });
  assert.ok(run.baseline.projectRootIdentity);
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await observed.promise;
  await team.cancelTeamRun({ runId: run.id });
});

test('Equipos no verifica fuentes ausentes, repetidas o fuera del reparto al restaurar', { timeout: 30_000 }, async t => {
  const w = fixture(t);
  writeFileSync(join(w.root, 'extra.md'), 'Esta fuente no está incluida.');
  let reviews = 0;
  const team = new TeamExecutionService(w.data, {
    getProjects: w.getProjects, getTasks: () => [{ id: 't', projectId: 'p' }],
    teamExecutor: async input => {
      if (input.role !== 'researcher') reviews++;
      return { status: 'completed', output: 'Informe', effectiveModel: input.model, sessionId: null, error: null };
    },
  });
  const { run } = await team.proposeTeamRun({ projectId: 'p', taskId: 't', objective: 'Revisar nota', sourceFiles: ['note.md'] });
  const launched = await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await waitForTeamPhase(team, run.id, 'awaiting-verification');
  const original = readFileSync(team.statePath, 'utf8');
  const held = bundleBroker(w.data, launched.run.permissionBundleId!);
  const before = await held.getSnapshot();
  for (const change of ['extra', 'duplicate', 'missing', 'replace'] as const) {
    const state = JSON.parse(original);
    const sources = state.runs[0].baseline.sourceHashes;
    const extra = { ...sources[0], relativePath: 'extra.md' };
    if (change === 'extra') sources.push(extra);
    if (change === 'duplicate') sources.push(sources[0]);
    if (change === 'missing') sources.pop();
    if (change === 'replace') sources[0] = extra;
    writeFileSync(team.statePath, JSON.stringify(state));
    await assert.rejects(team.runTeamVerification({ runId: run.id }), /team:review-sources/);
  }
  assert.equal(reviews, 0);
  assert.deepEqual((await held.getSnapshot()).requestHistory, before.requestHistory);
});

test('Equipos vuelve a contrastar las fuentes si cambian mientras se autoriza la revisión', { timeout: 30_000 }, async t => {
  const w = fixture(t);
  let rejected = false;
  const team = new TeamExecutionService(w.data, {
    getProjects: w.getProjects, getTasks: () => [{ id: 't', projectId: 'p' }],
    teamExecutor: async input => {
      if (input.role === 'verifier') {
        input.verifySource!();
        const state = JSON.parse(readFileSync(team.statePath, 'utf8'));
        state.runs[0].baseline.sourceHashes[0].relativePath = 'extra.md';
        writeFileSync(team.statePath, JSON.stringify(state));
        assert.throws(input.verifySource!, /team:review-sources/);
        rejected = true;
      }
      // Incluso si llega una respuesta tardía, no se conserva como evidencia.
      return { status: 'completed', output: 'Informe', effectiveModel: input.model, sessionId: null, error: null };
    },
  });
  const { run } = await team.proposeTeamRun({ projectId: 'p', taskId: 't', objective: 'Revisar nota', sourceFiles: ['note.md'] });
  await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
  await waitForTeamPhase(team, run.id, 'awaiting-verification');
  await team.runTeamVerification({ runId: run.id });
  const { verification } = await waitForTeamPhase(team, run.id, 'failed');
  assert.equal(rejected, true);
  assert.equal(verification.rawResponse, null);
  assert.match(verification.error!, /team:review-sources/);
});

for (const role of ['reviewer', 'verifier', 'closing'] as const) {
  const name = role === 'closing' ? 'descarta el contenido tardío de la segunda opinión al cerrar el informe'
    : 'respeta el retiro de red durante la revisión de ' + role;
  test('Equipos ' + name, { timeout: 30_000 }, async t => {
    const w = fixture(t);
    // Dos autores de Codex, Claude verifica y un doble de Antigravity ofrece una segunda opinión.
    const custom = structuredClone(BASE_TEAM_TEMPLATE);
    custom.builtin = false;
    custom.id = 'contraste';
    custom.secondOpinion = { ...structuredClone(custom.verifier), id: 'opinion',
      member: { kind: 'cli-agent', agentId: 'antigravity', model: 'gemini-4-neon-high' } };
    const responses: string[] = [];
    let held: PolicyBrokerService;
    let rejected = false;
    const answering = Promise.withResolvers<void>();
    const late = Promise.withResolvers<void>();
    const team = new TeamExecutionService(w.data, {
      getProjects: w.getProjects, getTasks: () => [{ id: 't', projectId: 'p' }],
      templates: { resolve: () => custom },
      // Solo los transportes sintéticos de este caso simulan una segunda opinión aislada.
      inspectAvailability: () => (['antigravity', 'codex', 'claude-code'] as const).map(agentId => ({
        agentId, installed: true, supportsReadOnly: true, defaultModel: '', quotaState: 'unknown', detail: '',
        roles: agentId === 'antigravity' ? ['reviewer'] : ['researcher', 'reviewer', 'verifier'],
      })),
      teamExecutor: async input => {
        input.verifySource!();
        if (role === 'closing' && input.role === 'reviewer') {
          answering.resolve();
          await late.promise;
        }
        if (input.role === role) {
          const grant = (await held.getSnapshot()).grants.find(g => g.agentId === input.agentId && g.capability === 'network');
          assert.ok(grant);
          await held.revokePermission({ grantId: grant.id });
          try { input.verifySource!(); }
          catch (error) {
            rejected = /Sin permiso activo/.test(String(error));
            throw error;
          }
        }
        responses.push(input.role);
        return { status: 'completed', output: 'Informe sintético', effectiveModel: input.model, sessionId: null, error: null };
      },
    });
    const { run } = await team.proposeTeamRun({
      projectId: 'p', taskId: 't', objective: 'Leer nota', sourceFiles: ['note.md'], templateId: custom.id,
    });
    assert.equal(run.secondOpinion?.agentId, 'antigravity');
    assert.equal(run.verifierAgentId, 'claude-code');
    const launched = await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
    held = bundleBroker(w.data, launched.run.permissionBundleId!);
    await waitForTeamPhase(team, run.id, 'awaiting-verification');
    await team.runTeamVerification({ runId: run.id });
    if (role === 'closing') {
      try {
        await answering.promise;
        await waitForTeamPhase(team, run.id, 'awaiting-acceptance');
        await team.acceptTeamReport({ runId: run.id, decision: 'accepted' });
      } finally {
        late.resolve();
      }
      const closed = await waitForTeamPhase(team, run.id, 'opinion');
      assert.equal(closed.status, 'accepted');
      assert.equal(closed.verification.secondOpinion?.status, 'skipped');
      assert.equal(closed.verification.secondOpinion?.output, null);
      assert.equal(closed.verification.secondOpinion?.callsUsed, 1);
      return;
    }
    await waitForTeamPhase(team, run.id, 'opinion');
    assert.equal(rejected, true);
    assert.deepEqual(responses, ['researcher', 'researcher', role === 'verifier' ? 'reviewer' : 'verifier']);
  });
}

for (const change of ['file-read', 'child-process', 'network', 'renew'] as const) {
  const capability = change === 'renew' ? 'file-read' : change;
  const action = change === 'renew' ? 'no reutiliza una aprobación tras renovar un permiso' : 'revalida ' + capability;
  test('Equipos ' + action + ' al terminar la revisión de contenido', { timeout: 30_000 }, async t => {
    const w = fixture(t);
    const waiting = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const checked = Promise.withResolvers<void>();
    const checks: Array<() => void> = [];
    const sent: string[] = [];
    let finished = 0;
    const team = new TeamExecutionService(w.data, {
      getProjects: w.getProjects, getTasks: () => [{ id: 't', projectId: 'p' }],
      teamExecutor: async input => {
        input.verifySource!();
        checks.push(input.verifySource!);
        if (checks.length === 2) waiting.resolve();
        await resume.promise;
        try {
          input.verifySource!();
          sent.push(input.agentId);
          return { status: 'completed', output: 'Revisión sintética', effectiveModel: input.model, sessionId: null, error: null };
        } finally {
          if (++finished === 2) checked.resolve();
        }
      },
    });
    const { run } = await team.proposeTeamRun({
      projectId: 'p', taskId: 't', objective: 'Leer nota',
      sourceFiles: change === 'renew' && process.platform === 'win32' ? ['note.md', 'NOTE.md'] : ['note.md'],
      ...(change === 'renew' && { antigravityAvailable: false }),
    });
    const launched = await team.confirmAndLaunchTeamRun({ runId: run.id, approvedPermissions: teamPermissionScopes(run) });
    try {
      await waiting.promise;
      const broker = bundleBroker(w.data, launched.run.permissionBundleId!);
      const before = await broker.getSnapshot();
      const targets = before.grants.filter(grant => grant.capability === capability);
      assert.ok(targets.length > 0);
      if (change === 'renew') {
        assert.deepEqual(run.workstreams.map(front => front.agentId), ['codex', 'codex']);
        const shared = before.grants.filter(grant => grant.agentId === 'codex');
        assert.deepEqual(shared.map(grant => grant.capability).sort(), ['child-process', 'file-read', 'network']);
        const access = { projectId: run.projectId, agentId: 'codex' as const, capability: 'file-read' as const };
        const pathScope = join(w.root, 'note.md');
        const previous = broker.inspectAccess({ ...access, targetPath: pathScope });
        assert.ok(previous.grantId);
        await broker.revokePermission({ grantId: previous.grantId });
        assert.equal(broker.inspectAccess({ ...access, targetPath: pathScope }).allowed, false);
        if (process.platform === 'win32') {
          assert.equal(broker.inspectAccess({ ...access, targetPath: join(w.root, 'NOTE.md') }).allowed, false);
        }
        await broker.grantPermission({ ...access, pathScope });
        assert.equal(broker.inspectAccess({ ...access, targetPath: pathScope }).allowed, true);
      } else {
        for (const grant of targets) await broker.revokePermission({ grantId: grant.id });
      }
      resume.resolve();
      await checked.promise;
      assert.deepEqual(sent, []);
      for (const check of checks) assert.throws(check, change === 'renew' ? /Cambió el permiso/ : /Sin permiso activo/);
      assert.equal((await broker.getSnapshot()).requestHistory.length, before.requestHistory.length);
    } finally {
      resume.resolve();
      await team.cancelTeamRun({ runId: run.id });
    }
  });
}
