import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { providerAccount } from '../../packages/agents/src/provider-account.ts';
import { describeDelegation } from '../../packages/contracts/src/delegation-view.ts';
import type { DelegationDecision } from '../../packages/contracts/src/policy-broker.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { ProjectDispatchBroker, type ProjectDispatchRequest } from '../../packages/core/src/project-dispatch-broker.ts';

function fixture(t: TestContext) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-dispatch-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const projectRoot = join(dataRoot, 'project');
  mkdirSync(projectRoot);
  for (const file of ['a.md', 'b.md']) writeFileSync(join(projectRoot, file), 'fixture');
  const account = providerAccount('codex', 'a@arconte.invalid')!;
  const request: ProjectDispatchRequest = { agentId: 'codex', projectId: 'p', projectRoot, file: 'a.md', model: 'fixture-model',
    account, signal: new AbortController().signal };
  return { dataRoot, request, policy: new PolicyBrokerService(dataRoot) };
}

async function authorized(broker: ProjectDispatchBroker, request: ProjectDispatchRequest): Promise<boolean> {
  const permit = await broker.authorize(request);
  permit?.();
  return !!permit;
}

test('El permiso nativo queda ligado al esfuerzo elegido, también después de reabrir', async t => {
  const { dataRoot, request, policy } = fixture(t);
  const first = new ProjectDispatchBroker(policy, async () => 'allow-always');
  const high = { ...request, effort: 'high' as const };
  assert.ok(await authorized(first, high));
  const restored = new ProjectDispatchBroker(new PolicyBrokerService(dataRoot), async () => 'deny');
  assert.ok(await authorized(restored, high));
  assert.equal(await authorized(restored, request), false);
  assert.equal(await authorized(restored, { ...request, effort: 'low' }), false);
  const mutable: ProjectDispatchRequest = { ...high };
  const permit = await restored.authorize(mutable);
  assert.ok(permit);
  mutable.effort = 'max';
  assert.throws(permit, /alcance/);
});

test('Permitir siempre se conserva por cuenta, agente, proyecto y adjunto concreto y se puede revocar', async t => {
  const { dataRoot, request, policy } = fixture(t);
  let asks = 0;
  const first = new ProjectDispatchBroker(policy, async () => { asks++; return 'allow-always'; });
  assert.equal(await authorized(first, request), true);
  assert.equal(await authorized(first, request), true);
  assert.equal(asks, 1);
  const reopened = new ProjectDispatchBroker(new PolicyBrokerService(dataRoot), async () => { asks++; return 'deny'; });
  const permit = await reopened.authorize(request);
  assert.ok(permit);
  permit();
  assert.equal(asks, 1);
  for (const other of [
    { ...request, projectId: 'otro' },
    { ...request, agentId: 'claude-code' as const },
    { ...request, account: providerAccount('codex', 'b@arconte.invalid') },
    { ...request, file: 'b.md' },
    { ...request, file: '' },
  ]) assert.equal(await authorized(reopened, other), false);
  assert.equal(asks, 6);
  await assert.rejects(reopened.authorize({ ...request, file: '../outside.md' }), /dentro del proyecto/);
  assert.equal(asks, 6);
  const perm = (await policy.getSnapshot()).grants[0]!;
  assert.equal(perm.delegation?.accountKey, request.account?.key);
  assert.ok(perm.pathScope?.endsWith('a.md'));
  assert.equal((await policy.evaluateAccess({ projectId: 'p', agentId: 'codex', capability: 'network' })).allowed, false);
  await policy.revokePermission({ grantId: perm.id });
  assert.throws(permit, /revocó antes del envío/);
  assert.equal(await authorized(reopened, request), false);
  // Una nueva decisión equivalente no rehabilita un envío que quedó pendiente.
  assert.equal(await authorized(first, request), true);
  assert.throws(permit, /revocó antes del envío/);
  assert.equal(await authorized(reopened, request), true);
});

test('Una vez y sesión no sobreviven a su alcance; cancelar o no identificar la cuenta nunca los amplía', async t => {
  const { request, policy } = fixture(t);
  let choice: DelegationDecision = 'allow-once';
  let asks = 0;
  const respond = async () => { asks++; return choice; };
  const current = new ProjectDispatchBroker(policy, respond);
  assert.equal(await authorized(current, request), true);
  assert.equal(await authorized(current, request), true);
  assert.equal(asks, 2);
  choice = 'allow-session';
  assert.equal(await authorized(current, request), true);
  assert.equal(await authorized(current, request), true);
  assert.equal(asks, 3);
  const next = new ProjectDispatchBroker(policy, respond);
  assert.equal(await authorized(next, request), true);
  assert.equal(asks, 4);
  assert.equal(await authorized(next, { ...request, account: null }), false);
  const controller = new AbortController();
  const aborted = new ProjectDispatchBroker(policy, async () => { controller.abort(); return 'allow-always'; });
  assert.equal(await authorized(aborted, { ...request, signal: controller.signal }), false);
  assert.equal((await policy.getSnapshot()).grants.length, 0);
});

test('Política descarta permisos antiguos de imágenes y exige una decisión por operación', async t => {
  const { request, policy } = fixture(t);
  const scope = { projectRoot: request.projectRoot, projectId: 'p', targetPath: null, accountKey: 'synthetic',
    agentId: 'claude-code' as const, operation: 'project-image-prompt' as const, model: 'fixture' };
  for (const decision of ['allow-session', 'allow-always'] as const) {
    assert.throws(() => policy.recordDelegationDecision(scope, decision), /un uso/);
    assert.throws(() => policy.recordDelegationDecision({ ...scope, operation: 'acp-read' }, decision), /un uso/);
  }
  policy.recordDelegationDecision(scope, 'allow-once');
  assert.equal((await policy.getSnapshot()).grants.length, 0);
  policy.recordDelegationDecision({ ...scope, operation: 'project-prompt' }, 'allow-always');
  const legacy = JSON.parse(readFileSync(policy.statePath, 'utf8'));
  legacy.grants[0].delegation.operation = scope.operation;
  writeFileSync(policy.statePath, JSON.stringify(legacy));
  assert.equal((await policy.getSnapshot()).grants[0]!.delegation?.operation, scope.operation);
  assert.equal(policy.hasDelegationGrant(scope), false);
  assert.equal(policy.useDelegationGrant(scope), false);
});

test('Codex sin modelo confirmado ignora permisos antiguos y admite solo una vez', async t => {
  const { dataRoot, policy, request } = fixture(t);
  const unknown = { ...request, model: undefined };
  const seed = new ProjectDispatchBroker(policy, async scope => {
    assert.throws(() => policy.recordDelegationDecision(scope, 'allow-always'), /un uso/);
    // Simula una versión anterior que guardó la decisión sin modelo.
    policy.recordDelegationDecision({ ...scope, model: 'fixture-model' }, 'allow-always');
    const legacy = JSON.parse(readFileSync(policy.statePath, 'utf8'));
    delete legacy.grants[0].delegation.model;
    writeFileSync(policy.statePath, JSON.stringify(legacy));
    assert.equal(policy.hasDelegationGrant(scope), false);
    return 'deny';
  });
  await seed.authorize(unknown);
  assert.equal((await policy.getSnapshot()).grants.length, 1);
  const decisions: DelegationDecision[] = ['allow-always', 'allow-session', 'allow-once', 'deny'];
  let asks = 0;
  const reopened = new ProjectDispatchBroker(new PolicyBrokerService(dataRoot), async (scope, label) => {
    assert.equal(label, request.account!.label);
    assert.equal(describeDelegation(scope, label).detail.split('\n').at(-1), 'Vigencia: solo esta operación. El modelo no está confirmado.');
    return decisions[asks++]!;
  });
  for (const expected of [false, false, true, false]) assert.equal(await authorized(reopened, unknown), expected);
  assert.equal(asks, 4);

  const claude = { ...unknown, agentId: 'claude-code' as const };
  const grant = new ProjectDispatchBroker(policy, async (scope, label) => {
    const verified = 'Vigencia: una vez, hasta cerrar ARCONTE o hasta revocar el permiso en Política.';
    const unidentified = 'Vigencia: solo esta operación. El cliente no identifica la cuenta ante ARCONTE.';
    assert.equal(describeDelegation(scope, label).detail.split('\n').at(-1), verified);
    assert.equal(describeDelegation({ ...scope, agentId: 'codex', model: 'confirmado' }, label).detail.split('\n').at(-1), verified);
    assert.equal(describeDelegation(scope, null).detail.split('\n').at(-1), unidentified);
    return 'allow-always';
  });
  assert.equal(await authorized(grant, claude), true);
  assert.equal(await authorized(new ProjectDispatchBroker(policy, async () => 'deny'), claude), true);
});

test('Modelo e hilo nativo delimitan tanto el permiso de sesión como el persistente', async t => {
  for (const kind of ['allow-always', 'allow-session'] as const) {
    const { policy, request } = fixture(t);
    let decisions = 0;
    const broker = new ProjectDispatchBroker(policy, async () => ++decisions === 1 ? kind : 'deny');
    const scope = { ...request, model: 'modelo-a', sessionId: 'hilo-a' };
    assert.equal(await authorized(broker, scope), true);
    assert.equal(await authorized(broker, scope), true);
    assert.equal(await authorized(broker, { ...scope, model: 'modelo-b' }), false);
    assert.equal(await authorized(broker, { ...scope, sessionId: 'hilo-b' }), false);
    assert.equal(await authorized(broker, { ...scope, sessionId: undefined }), false);
    assert.equal(decisions, 4);
  }
});

test('La aprobación queda ligada al archivo y la carpeta vistos al abrir el diálogo', async t => {
  const { policy, request } = fixture(t);
  const path = join(request.projectRoot, request.file);
  const broker = new ProjectDispatchBroker(policy, async () => {
    renameSync(path, path + '.old');
    writeFileSync(path, 'sustituto');
    return 'allow-always';
  });
  await assert.rejects(broker.authorize({ ...request, expectedContent: 'contenido anterior' }), /contenido del archivo cambió/);
  await assert.rejects(broker.authorize(request), /archivo cambió/);
  assert.equal((await policy.getSnapshot()).grants.length, 0);
  const once = new ProjectDispatchBroker(policy, async () => 'allow-once');
  const permit = await once.authorize({ ...request, file: '' });
  const persistent = new ProjectDispatchBroker(policy, async () => 'allow-always');
  assert.equal(await authorized(persistent, { ...request, file: '' }), true);
  renameSync(request.projectRoot, request.projectRoot + '.old');
  mkdirSync(request.projectRoot);
  assert.throws(() => permit!(), /carpeta del proyecto cambió/);
  assert.equal(await authorized(new ProjectDispatchBroker(policy, async () => 'deny'), { ...request, file: '' }), false);
});

test('Las operaciones ACP identifican el destino y la CLI de Gemini se deriva al cliente supervisado', async t => {
  const { policy, request } = fixture(t);
  const acp = { ...request, agentId: 'antigravity' as const, account: null, file: '' };
  const operations: string[] = [];
  const broker = new ProjectDispatchBroker(policy, async scope => {
    operations.push(scope.operation!);
    const { detail } = describeDelegation(scope, null);
    assert.ok(detail.includes(request.projectRoot));
    assert.match(detail, /solo esta operación/);
    assert.match(detail, /herramientas nativas pueden leer/);
    return 'allow-once';
  });
  for (const operation of ['acp-session', 'acp-resume', 'acp-prompt'] as const) {
    assert.equal(await authorized(broker, { ...acp, operation }), true);
  }
  assert.equal(await authorized(broker, { ...acp, operation: 'acp-read', file: 'a.md' }), true);
  await assert.rejects(broker.authorize({ ...acp, operation: 'acp-read' }), /fuera del alcance/);
  await assert.rejects(broker.authorize({ ...acp, operation: 'acp-session', file: 'a.md' }), /fuera del alcance/);
  await assert.rejects(broker.authorize({ ...request, operation: 'acp-prompt' }), /fuera del alcance/);
  await assert.rejects(broker.authorize({ ...acp, operation: 'cli-prompt' }), /fuera del alcance/);
  assert.deepEqual(operations, ['acp-session', 'acp-resume', 'acp-prompt', 'acp-read']);
  assert.equal((await policy.getSnapshot()).grants.length, 0);
});

test('EGM reutiliza únicamente el mismo paquete, etapa, modelo y cuenta; Equipo pide su propio permiso', async t => {
  const { policy, request } = fixture(t);
  const bundle = { sha256: 'a'.repeat(64), label: 'Borrador', bytes: 324 };
  const stage = { ...request, file: '', operation: 'egm-stage' as const, model: 'fixture-model', bundle };
  const approve = new ProjectDispatchBroker(policy, async () => 'allow-always');
  assert.equal(await authorized(approve, stage), true);
  const reopened = new ProjectDispatchBroker(policy, async () => 'deny');
  assert.equal(await authorized(reopened, stage), true);
  for (const changed of [
    { ...stage, model: 'otro' }, { ...stage, bundle: { ...bundle, label: 'Revisión' } },
    { ...stage, bundle: { ...bundle, sha256: 'b'.repeat(64) } }, { ...stage, operation: 'team-step' as const },
    { ...request, file: '' },
  ]) assert.equal(await authorized(reopened, changed), false);
  await assert.rejects(reopened.authorize({ ...stage, bundle: undefined }), /contexto exacto/);
  const grant = (await policy.getSnapshot()).grants[0]!;
  await policy.revokePermission({ grantId: grant.id });
  assert.equal(await authorized(reopened, stage), false);
});

test('Claude separa el puente de imágenes del permiso de texto y solo lo permite una vez', async t => {
  const { policy, request } = fixture(t);
  const text = { ...request, agentId: 'claude-code' as const, account: providerAccount('claude-code', 'a@arconte.invalid')! };
  const image = { ...text, operation: 'project-image-prompt' as const };
  let prompts = 0;
  const broker = new ProjectDispatchBroker(policy, async (scope, label) => {
    prompts++;
    if (prompts === 1) return 'allow-always';
    assert.match(describeDelegation(scope, label).detail, /permisos de imágenes/);
    return prompts === 2 ? 'allow-once' : 'allow-session';
  });
  assert.equal(await authorized(broker, text), true);
  assert.equal(await authorized(broker, image), true);
  assert.equal(await authorized(broker, image), false);
  assert.equal(await authorized(broker, text), true);
  assert.equal(prompts, 3);
  await assert.rejects(broker.authorize({ ...image, agentId: 'codex' }), /fuera del alcance/);
});

test('Un permiso de sesión no cubre otro tamaño de contexto ni una solicitud con contenido sustituido', async t => {
  const { policy, request } = fixture(t);
  const bundle = { sha256: 'd'.repeat(64), label: 'Investigación', bytes: 12 };
  const step = { ...request, file: '', operation: 'team-step' as const, bundle };
  let asks = 0;
  const broker = new ProjectDispatchBroker(policy, async scope => {
    assert.ok(Object.isFrozen(scope) && Object.isFrozen(scope.bundle));
    return ++asks === 1 ? 'allow-session' : 'deny';
  });
  assert.equal(await authorized(broker, step), true);
  assert.equal(await authorized(broker, step), true);
  assert.equal(await authorized(broker, { ...step, bundle: { ...bundle, bytes: 13 } }), false);
  await assert.rejects(broker.authorize({ ...step, agentId: 'antigravity' }), /fuera del alcance/);
  await assert.rejects(broker.authorize({ ...step, operation: 'egm-stage', agentId: 'antigravity' }), /fuera del alcance/);
  assert.equal(asks, 2);
  request.expectedContent = 'fixture';
  const mutate = new ProjectDispatchBroker(policy, async () => {
    delete request.expectedContent;
    return 'allow-once';
  });
  await assert.rejects(mutate.authorize(request), /alcance/);
});

test('dos envíos concurrentes comparten una decisión persistente y cancelar en espera libera al solicitante', async t => {
  const { policy, request } = fixture(t);
  const decision = Promise.withResolvers<DelegationDecision>();
  let asks = 0;
  const broker = new ProjectDispatchBroker(policy, async () => { asks++; return decision.promise; });
  const first = authorized(broker, request);
  const second = authorized(broker, request);
  const controller = new AbortController();
  const cancelled = broker.authorize({ ...request, projectId: 'otro', signal: controller.signal });
  controller.abort();
  assert.equal(await cancelled, null);
  decision.resolve('allow-always');
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(asks, 1);
});
