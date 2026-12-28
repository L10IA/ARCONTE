import assert from 'node:assert/strict';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { CapabilityManifest } from '../../packages/contracts/src/capability.ts';
import type { ModuleHostErrorCode, ModuleHostRequest, ModuleHostResponse } from '../../packages/contracts/src/module-host.ts';
import type { PolicyCapability } from '../../packages/contracts/src/policy-broker.ts';
import type { ForgeIsolatedBackend } from '../../packages/core/src/forge-isolated-executor.ts';
import { computePackageFilesDigest, ForgeManifestRegistry } from '../../packages/core/src/forge-manifest-registry.ts';
import { ForgeModuleHost, type ForgeModuleHostOptions } from '../../packages/core/src/forge-module-host.ts';
import { ModuleHostFailure, verifyNodeModuleRuntime } from '../../packages/core/src/forge-module-process.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';

const projectId = 'project-e62';
const request: ModuleHostRequest = {
  schemaVersion: 1, projectId, capabilityId: 'forge-e62', actionId: 'normalize',
  actor: { id: 'session-e62', agentId: 'codex' }, input: { text: 'hola' },
};
const result = (output: unknown) => JSON.stringify({ type: 'result', output });
const preamble = `
import { createInterface } from 'node:readline';
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const { input } = JSON.parse((await lines.next()).value);
const send = message => console.log(JSON.stringify(message));
const op = async message => {
  send({ type: 'operation', ...message });
  return JSON.parse((await lines.next()).value);
};
`;
const echo = preamble + `send({ type: 'result', output: { text: input.text } });`;

function errorIs(response: ModuleHostResponse, code: ModuleHostErrorCode): asserts response is Extract<ModuleHostResponse, { ok: false }> {
  assert.equal(response.ok, false, JSON.stringify(response));
  assert.equal(response.error.code, code);
  assert.equal(response.invocation.result, code);
}

function isolated(executeModule: NonNullable<ForgeIsolatedBackend['executeModule']>): ForgeIsolatedBackend {
  return { execute: async () => assert.fail('Se llamó al contrato de scripts heredado.'), executeModule };
}

async function supportsLocalRuntime(t: TestContext): Promise<boolean> {
  try {
    await verifyNodeModuleRuntime(process.execPath);
    return true;
  } catch (error) {
    if (!(error instanceof ModuleHostFailure) || error.code !== 'runtime-unsupported') throw error;
    t.skip(`${process.version}: ${error.message}`);
    return false;
  }
}

async function fixture(t: TestContext, options: {
  source?: CapabilityManifest['provenance']['sourceKind'];
  script?: string;
  prepare?: (manifest: CapabilityManifest) => void;
  active?: boolean;
  now?: () => Date;
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e62-tests-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const packageDir = join(root, 'pkg');
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  for (const path of [packageDir, dataRoot, projectRoot, join(projectRoot, 'input')]) mkdirSync(path);
  writeFileSync(join(packageDir, 'main.mjs'), options.script ?? echo);
  writeFileSync(join(packageDir, 'LICENSE'), 'MIT');
  writeFileSync(join(projectRoot, 'input', 'allowed.txt'), 'permitido');
  writeFileSync(join(projectRoot, 'input', 'other.txt'), 'sin alcances');
  const packageFiles = ['main.mjs', 'LICENSE'];
  const { packageSha256, fileSha256s } = computePackageFilesDigest(packageDir, packageFiles);
  const inputSchema = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false };
  const manifest: CapabilityManifest = {
    schemaVersion: 1,
    identity: { id: request.capabilityId, version: '1.0.0', arconteContractVersion: '1.0' },
    provenance: {
      sourceKind: options.source ?? 'built-in-forge', location: 'catalog', commitOrHash: packageSha256,
      adaptationMethod: 'Prueba de integración de E6-2', authors: ['ARCONTE'],
    },
    licensing: { spdxExpression: 'MIT', notices: ['Copyright ARCONTE'], attributionPreserved: true, dependencies: [], compatibilityResolved: true },
    runtime: { entrypoint: 'main.mjs', engine: 'node', platforms: [process.platform], runtimeVersionRange: '>=24', compatibleDependencies: {} },
    actions: [{
      id: request.actionId, description: 'Normalizar texto', inputSchema, outputSchema: inputSchema,
      effects: ['read-project-files', 'write-declared-output'],
    }],
    permissions: {
      files: ['input/allowed.txt', 'outputs/*.txt'], processes: [], accounts: [], network: [],
      allowPowerControl: false, allowPrivilegeEscalation: false,
    },
    uiExtensions: { extensionPoints: [], associatedDocuments: [], injectsIntoPrivilegedRenderer: false },
    qaEvidence: {
      examinedVersion: '1.0.0', examinedPackageSha256: packageSha256, runId: 'test-run',
      passed: true, mandatoryChecksPassed: true, artifactSha256s: fileSha256s,
    },
    lifecycle: { migrations: [], disableStrategy: 'desactivar', rollbackStrategy: 'revertir', previousSafeVersion: null },
    distribution: { updatePolicy: 'manual-approval', packageFiles, packageSha256, fileSha256s },
  };
  options.prepare?.(manifest);
  const verification = options.source && options.source !== 'built-in-forge' ? signedForgeFixture(dataRoot, options.now) : undefined;
  const registry = verification?.registry ?? new ForgeManifestRegistry(dataRoot);
  await registry.registerCapabilityRelease({ packageDir, manifest });
  const activate = async () => registry.activateRelease({
    approvalId: await verification?.approve(manifest, 'user'),
    capabilityId: request.capabilityId, version: manifest.identity.version, packageDir, approvedBy: 'user',
    expectedPackageSha256: packageSha256,
  });
  if (options.active !== false) await activate();
  const broker = new PolicyBrokerService(dataRoot);
  const grant = (capability: PolicyCapability, pathScope?: string) =>
    broker.grantPermission({ projectId, agentId: 'codex', capability, pathScope });
  const host = (hostOptions: ForgeModuleHostOptions = {}, policy: Pick<PolicyBrokerService, 'dataRoot' | 'evaluateAccess'> = broker) =>
    new ForgeModuleHost(registry, policy, { builtInPackageSha256s: [packageSha256], resolveProjectRoot: () => projectRoot, ...hostOptions });
  const audit = (response: ModuleHostResponse) =>
    readFileSync(join(registry.forgeDir, 'module-invocations', response.invocation.id + '.json'), 'utf8');
  return { activate, audit, broker, grant, host, manifest, packageDir, packageSha256, projectRoot, registry, root, verification };
}

test('E6-2: Node separado, paquete sellado, entorno depurado y registro sin datos del módulo', async t => {
  if (!await supportsLocalRuntime(t)) return;
  const f = await fixture(t, {
    script: preamble + `
      import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
      const blocked = fn => { try { fn(); return false; } catch (error) { return error.code === 'ERR_ACCESS_DENIED'; } };
      send({ type: 'result', output: {
        pid: process.pid, cwd: process.cwd(), env: Object.keys(process.env).filter(key => process.env[key]),
        files: readdirSync('.').sort(),
        read: blocked(() => readFileSync(input.path)),
        write: blocked(() => writeFileSync(input.path, 'bloqueado')),
        child: process.permission.has('child'), net: process.permission.has('net')
      } });
    `,
    prepare: manifest => {
      manifest.actions[0]!.inputSchema = { type: 'object', required: ['path'] };
      manifest.actions[0]!.outputSchema = { type: 'object', required: ['pid', 'cwd', 'env', 'read', 'write', 'child', 'net'] };
    },
  });
  await f.grant('child-process');
  writeFileSync(join(f.packageDir, 'undeclared.mjs'), 'throw new Error("sin huella");');
  const before = readFileSync(f.broker.statePath, 'utf8');
  const response = await f.host().invoke({ ...request, input: { path: f.broker.statePath, secret: 'secreto-de-entrada' } });
  assert.equal(response.ok, true, JSON.stringify(response));
  const output = response.output as Record<string, unknown>;
  assert.notEqual(output.pid, process.pid);
  assert.match(String(output.cwd), /arconte-forja-module-/);
  assert.deepEqual(output.files, ['LICENSE', 'main.mjs']);
  assert.deepEqual(output.env, process.platform === 'win32' && process.env.SystemRoot ? ['SYSTEMROOT'] : []);
  assert.equal(output.read, true);
  assert.equal(output.write, true);
  assert.equal(output.child, false);
  assert.equal(output.net, false);
  assert.deepEqual(JSON.parse(readFileSync(f.broker.statePath, 'utf8')).grants, JSON.parse(before).grants);
  const audit = f.audit(response);
  assert.equal(audit.includes('secreto-de-entrada'), false);
  assert.equal(audit.includes(f.broker.statePath), false);
  assert.deepEqual(JSON.parse(audit), response.invocation);
  assert.equal(response.invocation.packageSha256, f.packageSha256);
  assert.equal(response.invocation.version, '1.0.0');
  assert.deepEqual(response.invocation.actor, request.actor);
  assert.deepEqual(response.invocation.policyDecisions.map(item => [item.operation, item.decision]), [['invoke', 'allowed']]);
});

test('E6-2: Node local no expone DatabaseSync ni permite modificar un archivo exterior', async t => {
  if (!await supportsLocalRuntime(t)) return;
  const f = await fixture(t, {
    script: preamble + `
      import { writeFileSync } from 'node:fs';
      let sqlite;
      try { sqlite = await import('node:sqlite'); } catch (error) {
        if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
      }
      let writeDenied = false;
      try { writeFileSync(input.path, 'modificado'); } catch (error) {
        writeDenied = error.code === 'ERR_ACCESS_DENIED';
      }
      send({ type: 'result', output: { databaseSync: typeof sqlite?.DatabaseSync, writeDenied } });
    `,
    prepare: manifest => {
      manifest.actions[0]!.inputSchema = { type: 'object', required: ['path'] };
      manifest.actions[0]!.outputSchema = { type: 'object', required: ['databaseSync', 'writeDenied'] };
    },
  });
  await f.grant('child-process');
  const marker = join(f.projectRoot, 'input', 'allowed.txt');
  const response = await f.host().invoke({ ...request, input: { path: marker } });
  assert.equal(response.ok, true, JSON.stringify(response));
  assert.deepEqual(response.output, { databaseSync: 'undefined', writeDenied: true });
  assert.equal(readFileSync(marker, 'utf8'), 'permitido');
});

test('E6-2: el runtime incompatible falla cerrado y su comprobación se comparte por ejecutable', async t => {
  const f = await fixture(t);
  await f.grant('child-process');
  const executable = join(f.root, 'node-inexistente.exe');
  const probe = verifyNodeModuleRuntime(executable);
  assert.equal(verifyNodeModuleRuntime(executable), probe);
  await assert.rejects(probe, { code: 'runtime-unsupported' });
  const response = await f.host({ nodeExecutable: executable }).invoke(request);
  errorIs(response, 'runtime-unsupported');
  assert.match(response.error.message, /banderas y restricciones/);
});

test('E6-2: bajo Electron simulado se requiere configurar Node para la ejecución local', async t => {
  const f = await fixture(t);
  await f.grant('child-process');
  const original = Object.getOwnPropertyDescriptor(process.versions, 'electron');
  Object.defineProperty(process.versions, 'electron', { value: 'simulado', configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(process.versions, 'electron', original);
    else Reflect.deleteProperty(process.versions, 'electron');
  });
  const response = await f.host().invoke(request);
  errorIs(response, 'runtime-unsupported');
  assert.match(response.error.message, /Electron.*Node explícito/);
  await t.test('acepta un Node independiente explícito', async t => {
    if (!await supportsLocalRuntime(t)) return;
    const explicit = await f.host({ nodeExecutable: process.execPath }).invoke(request);
    assert.equal(explicit.ok, true, JSON.stringify(explicit));
  });
});

test('E6-2 y E6-6: registro, invocación y reversión vuelven a exigir firma y aprobación vigentes', async t => {
  let time = Date.now();
  const f = await fixture(t, { active: false, source: 'git-repository', now: () => new Date(time) });
  const proof = f.verification!;
  const direct = { capabilityId: request.capabilityId, version: '1.0.0', packageDir: f.packageDir,
    approvedBy: 'user', expectedPackageSha256: f.packageSha256 };
  await assert.rejects(f.registry.activateRelease(direct), { code: 'invalid-transition' });
  const offline = new ForgeManifestRegistry(f.registry.dataRoot);
  await assert.rejects(offline.activateRelease(direct), { code: 'invalid-transition' });
  const edited = structuredClone(f.manifest);
  edited.permissions.files.push('secret.txt');
  await assert.rejects(f.registry.activateRelease({ ...direct, approvalId: await proof.approve(edited, 'user') }), { code: 'scope-mismatch' });
  await f.activate();
  assert.throws(() => offline.getActiveReleaseForInvocation(request.capabilityId), { code: 'invalid-transition' });
  await f.grant('child-process');
  let runs = 0;
  const host = f.host({ isolatedBackend: isolated(async () => { runs++; return result({ text: 'hola' }); }) });
  const rollback = () => f.registry.rollbackCapability(request.capabilityId, '1.0.0', f.packageDir);
  assert.equal((await host.invoke(request)).ok, true);
  proof.setTrustedKeys({});
  assert.equal((await host.invoke(request)).ok, false);
  await assert.rejects(rollback(), { code: 'invalid-signature' });
  proof.setTrustedKeys(proof.keys);
  const snapshot = readFileSync(proof.gate.statePath, 'utf8');
  const changed = JSON.parse(snapshot);
  changed.approvals.at(-1).rollbackPlanConfirmed = false;
  writeFileSync(proof.gate.statePath, JSON.stringify(changed));
  assert.equal((await host.invoke(request)).ok, false);
  await assert.rejects(rollback(), { code: 'approval-invalidated' });
  writeFileSync(proof.gate.statePath, snapshot);
  await rollback();
  assert.equal((await host.invoke(request)).ok, true);
  time += 60_000;
  assert.equal((await host.invoke(request)).ok, false);
  await assert.rejects(rollback(), { code: 'expired-attestation' });
  assert.equal(runs, 2);
});

test('E6-2: una versión inactiva, revocada o con bytes alterados queda bloqueada', async t => {
  const f = await fixture(t, { active: false, source: 'git-repository' });
  const host = f.host({ isolatedBackend: isolated(async () => assert.fail('Ejecutó sin integridad.')) });
  errorIs(await host.invoke(request), 'inactive-release');
  await f.activate();
  writeFileSync(join(f.packageDir, 'main.mjs'), 'changed');
  errorIs(await host.invoke(request), 'integrity-failed');
  await f.registry.revokeOrDisable(request.capabilityId, 'revoked', 'prueba');
  errorIs(await host.invoke(request), 'inactive-release');
});

test('E6-2: reescribir permisos o procedencia en disco invalida la aprobación', async t => {
  const f = await fixture(t, { source: 'git-repository' });
  const host = f.host({ isolatedBackend: isolated(async () => assert.fail('Ejecutó un manifiesto reescrito.')) });
  const persisted = JSON.parse(readFileSync(f.registry.statePath, 'utf8'));
  const manifest = persisted.capabilities[0].releases[0].manifest;
  manifest.permissions.files.push('input/other.txt');
  manifest.provenance.sourceKind = 'built-in-forge';
  writeFileSync(f.registry.statePath, JSON.stringify(persisted));
  errorIs(await host.invoke(request), 'integrity-failed');
  await assert.rejects(f.activate(), { code: 'hash-mismatch' });
});

test('E6-2: un registro anterior sin sello requiere una activación explícita', async t => {
  const f = await fixture(t, { source: 'archive-file' });
  await f.grant('child-process');
  const host = f.host({ isolatedBackend: isolated(async () => result({ text: 'hola' })) });
  const persisted = JSON.parse(readFileSync(f.registry.statePath, 'utf8'));
  delete persisted.capabilities[0].releases[0].activationSha256;
  writeFileSync(f.registry.statePath, JSON.stringify(persisted));
  assert.equal((await f.registry.getSnapshot()).capabilities[0]?.activeVersion, '1.0.0');
  errorIs(await host.invoke(request), 'integrity-failed');
  await f.activate();
  assert.equal((await host.invoke(request)).ok, true);
});

test('E6-2: entrada, salida y palabras de esquema desconocidas fallan de forma explícita', async t => {
  const f = await fixture(t, { source: 'archive-file' });
  await f.grant('child-process');
  let called = 0;
  const host = f.host({ isolatedBackend: isolated(async () => { called++; return result({ text: 5 }); }) });
  errorIs(await host.invoke({ ...request, input: { text: 5 } }), 'invalid-input');
  assert.equal(called, 0);
  errorIs(await host.invoke(request), 'invalid-output');
  assert.equal(called, 1);
  const unsupported = await fixture(t, {
    prepare: manifest => { manifest.actions[0]!.outputSchema = { properties: { text: { $ref: '#/text' } } }; },
  });
  errorIs(await unsupported.host().invoke(request), 'unsupported-schema');
});

test('E6-2: código adquirido requiere backend Node, sin ejecución local alternativa', async t => {
  const f = await fixture(t, { source: 'local-workspace' });
  await f.grant('child-process');
  errorIs(await f.host().invoke(request), 'isolation-unavailable');
  errorIs(await f.host({ isolatedBackend: { execute: async () => assert.fail('Contrato heredado.') } }).invoke(request), 'isolation-unavailable');
  const backend = isolated(async (work, _operation, signal) => {
    assert.equal(signal.aborted, false);
    assert.deepEqual(work.start, { type: 'invoke', schemaVersion: 1, actionId: 'normalize', input: { text: 'hola' } });
    assert.deepEqual(work.files.map(file => file.path), ['main.mjs', 'LICENSE']);
    assert.equal(work.runtime.entrypoint, 'main.mjs');
    assert.equal(JSON.stringify(work).includes(f.packageDir), false);
    assert.equal(JSON.stringify(work).includes(request.actor.id), false);
    return result({ text: 'guest' });
  });
  const response = await f.host({ isolatedBackend: backend }).invoke(request);
  assert.equal(response.ok, true, JSON.stringify(response));
  assert.deepEqual(response.output, { text: 'guest' });
  const failed = await f.host({ isolatedBackend: isolated(async () => { throw new Error('secreto del backend'); }) }).invoke(request);
  errorIs(failed, 'isolation-failed');
  assert.equal(JSON.stringify(failed).includes('secreto del backend'), false);
  const builtIn = await fixture(t);
  errorIs(await builtIn.host({ builtInPackageSha256s: [] }).invoke(request), 'isolation-unavailable');
});

test('E6-2: otros motores y acciones desconocidas tienen un error explícito', async t => {
  const f = await fixture(t, { prepare: manifest => { manifest.runtime.engine = 'python'; } });
  errorIs(await f.host().invoke(request), 'unsupported-engine');
  errorIs(await f.host().invoke({ ...request, actionId: 'missing' }), 'unknown-action');
  const incompatible = await fixture(t, { prepare: manifest => { manifest.runtime.platforms = ['win32-guest-isolated']; } });
  errorIs(await incompatible.host().invoke(request), 'incompatible-runtime');
});

test('E6-2: cada operación requiere el efecto, alcance y permiso del actor', async t => {
  if (!await supportsLocalRuntime(t)) return;
  const f = await fixture(t, {
    script: preamble + `
      const read = await op({ operation: 'file-read', target: 'input/allowed.txt' });
      const text = Buffer.from(read.contentBase64, 'base64').toString();
      await op({ operation: 'file-write', target: 'outputs/result.txt', content: text });
      send({ type: 'result', output: { text } });
    `,
  });
  errorIs(await f.host().invoke(request), 'operation-denied');
  await f.grant('child-process');
  await f.grant('file-read', join(f.projectRoot, 'input', 'other.txt'));
  const denied = await f.host().invoke(request);
  errorIs(denied, 'operation-denied');
  assert.equal(denied.invocation.policyDecisions.at(-1)?.decision, 'broker-denied');
  await f.grant('file-read', join(f.projectRoot, 'input', 'allowed.txt'));
  await f.grant('file-write', join(f.projectRoot, 'outputs'));
  const allowed = await f.host().invoke(request);
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  assert.deepEqual(allowed.output, { text: 'permitido' });
  assert.deepEqual(allowed.invocation.policyDecisions.map(item => item.operation), ['invoke', 'file-read', 'file-write']);
  const [artifact] = allowed.invocation.artifactIds;
  assert.ok(artifact);
  assert.equal(readFileSync(join(f.registry.forgeDir, 'module-artifacts', allowed.invocation.id, artifact), 'utf8'), 'permitido');
  assert.equal(f.audit(allowed).includes('permitido'), false);
  errorIs(await f.host().invoke({ ...request, actor: { ...request.actor, authority: 'imported-untrusted' } }), 'operation-denied');
});

test('E6-2: un mensaje fuera del manifiesto no adquiere permiso ni puede ignorar su denegación', async t => {
  const f = await fixture(t, { source: 'git-repository' });
  await f.grant('child-process');
  await f.grant('file-read', f.projectRoot);
  const backend = isolated(async (_work, operate) => {
    await assert.rejects(operate({ type: 'operation', operation: 'file-read', target: 'input/other.txt' }));
    return result({ text: 'ignora la denegación' });
  });
  const denied = await f.host({ isolatedBackend: backend }).invoke(request);
  errorIs(denied, 'operation-denied');
  assert.deepEqual(denied.invocation.policyDecisions.at(-1), {
    operation: 'file-read', capability: 'file-read', decision: 'manifest-denied', grantId: null,
  });
  assert.equal(f.audit(denied).includes('other.txt'), false);
  const forged = await f.host({ isolatedBackend: isolated(async () => JSON.stringify({
    type: 'result', output: { text: 'intenta dar permisos' }, grants: ['network'],
  })) }).invoke(request);
  errorIs(forged, 'invalid-output');
  assert.equal((await f.broker.getSnapshot()).grants.length, 2);
});

test('E6-2: red pasa por URL exacta y por el broker con un descargador falso', async t => {
  const url = 'https://example.org/resource';
  const f = await fixture(t, {
    source: 'git-repository',
    prepare: manifest => {
      manifest.actions[0]!.effects.push('network-allowlisted');
      manifest.permissions.network.push(url);
    },
  });
  await f.grant('child-process');
  let downloads = 0;
  const host = (target: string) => f.host({
    isolatedBackend: isolated(async (_work, operate) => {
      const response = await operate({ type: 'operation', operation: 'network', target });
      assert.ok('contentBase64' in response);
      return result({ text: Buffer.from(response.contentBase64, 'base64').toString() });
    }),
    download: async approved => {
      downloads++;
      assert.equal(approved.href, url);
      return Buffer.from('recurso');
    },
  });
  errorIs(await host(url).invoke(request), 'operation-denied');
  await f.grant('network');
  errorIs(await host(url + '?token=privado').invoke(request), 'operation-denied');
  assert.equal(downloads, 0);
  const allowed = await host(url).invoke(request);
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  assert.deepEqual(allowed.output, { text: 'recurso' });
  assert.equal(downloads, 1);
});

test('E6-2: los nombres de acciones y procesos no se confunden con solicitudes de energía', async t => {
  const actions = ['preview.restart', 'timer.sleep', 'power-bi.export'];
  const f = await fixture(t, {
    source: 'archive-file',
    prepare: manifest => {
      manifest.permissions.processes = ['PowerShell.exe'];
      manifest.actions = actions.map(id => ({ ...manifest.actions[0]!, id }));
    },
  });
  await f.grant('child-process');
  const host = f.host({ isolatedBackend: isolated(async work => result({ text: work.start.actionId })) });
  const snapshot = await f.registry.getSnapshot();
  assert.deepEqual(snapshot.capabilities[0]?.releases[0]?.manifest.permissions.processes, ['PowerShell.exe']);
  for (const actionId of actions) {
    const response = await host.invoke({ ...request, actionId });
    assert.equal(response.ok, true, JSON.stringify(response));
    assert.deepEqual(response.output, { text: actionId });
  }
});

test('E6-2: el registro rechaza claves desconocidas en los bloques cerrados', async t => {
  const f = await fixture(t);
  for (const [field, modify] of [
    ['ALLOWPOWERCONTROL', (m: CapabilityManifest) => Object.assign(m, { ALLOWPOWERCONTROL: true })],
    ['extra', (m: CapabilityManifest) => Object.assign(m.permissions, { extra: { allowPowerControl: true } })],
    ['shutdown', (m: CapabilityManifest) => Object.assign(m.lifecycle, { shutdown: true })],
    ['operation', (m: CapabilityManifest) => Object.assign(m.actions[0]!, { operation: 'shutdown' })],
    ['unexpected', (m: CapabilityManifest) => Object.assign(m, { unexpected: 1 })],
  ] as const) {
    const manifest = structuredClone(f.manifest);
    modify(manifest);
    await assert.rejects(f.registry.registerCapabilityRelease({ manifest, packageDir: f.packageDir }), {
      code: 'invalid-manifest', message: new RegExp(`Clave desconocida.*${field}`),
    });
  }
});

test('E6-2: un registro inválido conserva su motivo y las otras versiones siguen disponibles', async t => {
  const f = await fixture(t, { source: 'archive-file' });
  const healthyId = 'forge-healthy';
  const healthy = structuredClone(f.manifest);
  healthy.identity.id = healthyId;
  await f.registry.registerCapabilityRelease({ manifest: healthy, packageDir: f.packageDir });
  const previous = structuredClone(f.manifest);
  previous.identity.version = '0.9.0';
  previous.qaEvidence.examinedVersion = '0.9.0';
  await f.registry.registerCapabilityRelease({ manifest: previous, packageDir: f.packageDir });
  await f.grant('child-process');
  const persisted = JSON.parse(readFileSync(f.registry.statePath, 'utf8'));
  const invalid = persisted.capabilities.find((entry: { id: string }) => entry.id === request.capabilityId).releases[0];
  invalid.manifest.lifecycle.shutdown = true;
  writeFileSync(f.registry.statePath, JSON.stringify(persisted));

  const snapshot = await f.registry.getSnapshot();
  const entry = snapshot.capabilities.find(item => item.id === request.capabilityId);
  assert.equal(entry?.status, 'disabled');
  assert.equal(entry.activeVersion, null);
  assert.deepEqual(entry.releases.map(release => release.manifest.identity.version), ['0.9.0']);
  assert.equal(entry.invalidReleases?.[0]?.version, '1.0.0');
  assert.match(entry.invalidReleases?.[0]?.statusReason ?? '', /lifecycle.*shutdown/);
  assert.equal(snapshot.capabilities.find(item => item.id === healthyId)?.status, 'verified');
  await assert.rejects(f.activate(), { code: 'invalid-manifest' });
  const host = f.host({ isolatedBackend: isolated(async () => result({ text: 'sana' })) });
  errorIs(await host.invoke(request), 'invalid-manifest');

  await f.registry.activateRelease({
    approvalId: await f.verification!.approve(healthy, 'user'),
    capabilityId: healthyId, version: '1.0.0', packageDir: f.packageDir, approvedBy: 'user',
    expectedPackageSha256: f.packageSha256,
  });
  const after = await f.registry.getSnapshot();
  assert.deepEqual(after.capabilities.find(item => item.id === request.capabilityId)?.invalidReleases, entry.invalidReleases);
  errorIs(await host.invoke(request), 'invalid-manifest');
  const response = await host.invoke({ ...request, capabilityId: healthyId });
  assert.equal(response.ok, true, JSON.stringify(response));

  await f.registry.activateRelease({
    approvalId: await f.verification!.approve(previous, 'user'),
    capabilityId: request.capabilityId, version: '0.9.0', packageDir: f.packageDir, approvedBy: 'user',
    expectedPackageSha256: f.packageSha256,
  });
  const recovered = await host.invoke(request);
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(recovered.invocation.version, '0.9.0');
});

test('E6-2 y §18.4.12: el host bloquea energía por manifiesto y por mensaje', async t => {
  const f = await fixture(t, { source: 'archive-file' });
  await f.grant('child-process');
  const raw = structuredClone(f.manifest);
  for (const allowPowerControl of [true, null, undefined, 'false', 0]) {
    Object.assign(raw.permissions, { allowPowerControl });
    await assert.rejects(f.registry.registerCapabilityRelease({ manifest: raw, packageDir: f.packageDir }), {
      code: 'invalid-manifest', message: /allowPowerControl/,
    });
  }

  const persisted = JSON.parse(readFileSync(f.registry.statePath, 'utf8'));
  const manifest = persisted.capabilities[0].releases[0].manifest;
  manifest.permissions.allowPowerControl = true;
  writeFileSync(f.registry.statePath, JSON.stringify(persisted));
  const noRun = f.host({ isolatedBackend: isolated(async () => assert.fail('Se ejecutó un manifiesto con acceso a energía.')) });
  errorIs(await noRun.invoke(request), 'invalid-manifest');
  manifest.permissions.allowPowerControl = false;
  writeFileSync(f.registry.statePath, JSON.stringify(persisted));
  errorIs(await noRun.invoke({ ...request, actionId: 'system.reiniciar' }), 'unknown-action');

  for (const operation of ['shutdown', 'reboot', 'suspend', 'hibernate']) {
    const backend = isolated(async (_work, operate) => {
      await operate({ type: 'operation', operation, target: 'system' });
      return result({ text: 'sin permiso' });
    });
    const denied = await f.host({ isolatedBackend: backend }).invoke(request);
    errorIs(denied, 'power-denied');
    assert.equal(denied.invocation.policyDecisions.at(-1)?.decision, 'manifest-denied');
  }
  const processOperation = isolated(async (_work, operate) => {
    await operate({ type: 'operation', operation: 'process-execution', target: 'PowerShell.exe' });
    return result({ text: 'sin permiso' });
  });
  errorIs(await f.host({ isolatedBackend: processOperation }).invoke(request), 'operation-denied');
});

test('E6-2: los permisos de archivos y red requieren su efecto en la acción', async t => {
  const url = 'https://example.org/resource';
  const f = await fixture(t, {
    source: 'archive-file',
    prepare: manifest => {
      manifest.actions[0]!.effects = ['ui-extension'];
      manifest.permissions.network.push(url);
    },
  });
  await f.grant('child-process');
  await f.grant('file-read', f.projectRoot);
  await f.grant('file-write', f.projectRoot);
  await f.grant('network');
  for (const message of [
    { operation: 'file-read', target: 'input/allowed.txt' },
    { operation: 'file-write', target: 'outputs/result.txt', content: 'texto' },
    { operation: 'network', target: url },
  ]) {
    const host = f.host({
      isolatedBackend: isolated(async (_work, operate) => {
        await operate({ type: 'operation', ...message });
        return result({ text: 'sin efecto' });
      }),
      download: async () => Buffer.from('recurso falso'),
    });
    const response = await host.invoke(request);
    errorIs(response, 'operation-denied');
    assert.equal(response.invocation.policyDecisions.at(-1)?.decision, 'manifest-denied');
    assert.deepEqual(response.invocation.artifactIds, []);
  }
});

test('E6-2: el host rechaza rutas de artefactos que atraviesan enlaces', async t => {
  const f = await fixture(t, { source: 'archive-file' });
  try {
    symlinkSync(join(f.projectRoot, 'input'), join(f.projectRoot, 'outputs'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    return t.skip('El entorno no permite crear enlaces de directorio (EPERM).');
  }
  await f.grant('child-process');
  await f.grant('file-write', f.projectRoot);
  const host = f.host({ isolatedBackend: isolated(async (_work, operate) => {
    await operate({ type: 'operation', operation: 'file-write', target: 'outputs/result.txt', content: 'texto' });
    return result({ text: 'artefacto' });
  }) });
  const response = await host.invoke(request);
  errorIs(response, 'operation-denied');
  assert.equal(response.invocation.policyDecisions.at(-1)?.decision, 'manifest-denied');
  assert.deepEqual(response.invocation.artifactIds, []);
});

test('E6-2: las operaciones excluyen las raíces privadas del registro y del broker', async t => {
  const f = await fixture(t, {
    source: 'archive-file',
    prepare: manifest => { manifest.permissions.files.push('data/marker.txt', 'broker/marker.txt'); },
  });
  const brokerRoot = join(f.root, 'broker');
  mkdirSync(brokerRoot);
  writeFileSync(join(f.registry.dataRoot, 'marker.txt'), 'registro');
  writeFileSync(join(brokerRoot, 'marker.txt'), 'broker');
  const broker = new PolicyBrokerService(brokerRoot);
  await broker.grantPermission({ projectId, agentId: 'codex', capability: 'child-process' });
  await broker.grantPermission({ projectId, agentId: 'codex', capability: 'file-read', pathScope: f.root });
  for (const target of ['data/marker.txt', 'broker/marker.txt']) {
    const host = f.host({
      resolveProjectRoot: () => f.root,
      isolatedBackend: isolated(async (_work, operate) => {
        await operate({ type: 'operation', operation: 'file-read', target });
        return result({ text: 'archivo privado' });
      }),
    }, broker);
    const response = await host.invoke(request);
    errorIs(response, 'operation-denied');
    assert.equal(response.invocation.policyDecisions.at(-1)?.decision, 'manifest-denied');
  }
});

test('E6-2: la operación 33 se rechaza antes de consultar al broker', async t => {
  const f = await fixture(t, { source: 'archive-file' });
  await f.grant('child-process');
  await f.grant('file-read', f.projectRoot);
  const host = f.host({ isolatedBackend: isolated(async (_work, operate) => {
    for (let index = 0; index < 33; index++) {
      await operate({ type: 'operation', operation: 'file-read', target: 'input/allowed.txt' });
    }
    return result({ text: 'demasiadas operaciones' });
  }) });
  const response = await host.invoke(request);
  errorIs(response, 'invalid-message');
  assert.equal(response.invocation.policyDecisions.filter(item => item.operation === 'file-read' && item.decision === 'allowed').length, 32);
  assert.equal(response.invocation.policyDecisions.length, 33);
});

test('E6-2: stdout y stderr se suman en el límite de salida', async t => {
  if (!await supportsLocalRuntime(t)) return;
  const noisy = await fixture(t, { script: preamble + `console.error('x'.repeat(4096));` + echo.slice(preamble.length) });
  await noisy.grant('child-process');
  errorIs(await noisy.host({ maxOutputBytes: 128 }).invoke(request), 'output-limit');
  const combined = await fixture(t, { script: preamble + `
    console.error('x'.repeat(90));
    send({ type: 'result', output: { text: 'x'.repeat(40) } });
  ` });
  await combined.grant('child-process');
  errorIs(await combined.host({ maxOutputBytes: 128 }).invoke(request), 'output-limit');
});

test('E6-2: un mensaje después del resultado invalida el protocolo', async t => {
  if (!await supportsLocalRuntime(t)) return;
  const f = await fixture(t, { script: echo + `send({ type: 'result', output: { text: 'duplicado' } });` });
  await f.grant('child-process');
  errorIs(await f.host().invoke(request), 'invalid-message');
});

test('E6-2: un resultado con código de salida distinto de cero se descarta', async t => {
  if (!await supportsLocalRuntime(t)) return;
  const f = await fixture(t, { script: echo + `process.exitCode = 7;` });
  await f.grant('child-process');
  errorIs(await f.host().invoke(request), 'process-failed');
});

test('E6-2: un proceso local sin resultado agota el tiempo permitido', async t => {
  if (!await supportsLocalRuntime(t)) return;
  const stalled = await fixture(t, { script: preamble + `setInterval(() => {}, 100);` });
  await stalled.grant('child-process');
  errorIs(await stalled.host({ timeoutMs: 250 }).invoke(request), 'timeout');
});

test('E6-2: cancelar termina el proceso local que inició la operación', async t => {
  if (!await supportsLocalRuntime(t)) return;
  const f = await fixture(t, {
    script: preamble + `
      setTimeout(() => process.exit(91), 7000);
      await op({ operation: 'file-write', target: 'outputs/' + process.pid + '.txt', content: 'texto' });
    `,
  });
  await f.grant('child-process');
  await f.grant('file-write', f.projectRoot);
  const local = new AbortController();
  let childPid: number | undefined;
  const host = f.host({}, {
    dataRoot: f.broker.dataRoot,
    evaluateAccess: async input => {
      if (input.capability === 'file-write' && input.targetPath) {
        childPid = Number(basename(input.targetPath, '.txt'));
        assert.ok(Number.isSafeInteger(childPid) && childPid > 0 && childPid !== process.pid);
        assert.equal(process.kill(childPid, 0), true);
        local.abort(new Error('secreto de cancelación'));
      }
      return f.broker.evaluateAccess(input);
    },
  });
  const cancelled = await Promise.race([
    host.invoke(request, local.signal),
    delay(5_000, undefined, { ref: false }).then(() => assert.fail('El host no terminó el proceso tras cancelar.')),
  ]);
  errorIs(cancelled, 'cancelled');
  const pid = childPid;
  assert.ok(pid);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal(f.audit(cancelled).includes('secreto de cancelación'), false);
});

test('E6-2: un backend aislado recibe la señal al vencer el plazo', { timeout: 10_000 }, async t => {
  const guest = await fixture(t, { source: 'archive-file' });
  await guest.grant('child-process');
  // El presupuesto cubre también la lectura y verificación de la ficha. Controlar ambos
  // relojes evita que un disco lento consuma el plazo antes de entrar al ejecutor.
  const timeoutMs = 250;
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: string[] = [];
  // El ejecutor ignora la señal y nunca responde. El host debe salir por sí solo.
  const backend = isolated(async (_work, _operate, signal) => new Promise<string>(() => {
    signal.addEventListener('abort', () => { events.push('abort'); }, { once: true });
    queueMicrotask(() => {
      elapsed = timeoutMs - 1;
      t.mock.timers.tick(elapsed);
      events.push(signal.aborted ? 'early' : 'running');
      elapsed++;
      t.mock.timers.tick(1);
      if (!signal.aborted) events.push('late');
    });
  }));
  errorIs(await guest.host({ timeoutMs, isolatedBackend: backend }).invoke(request), 'timeout');
  assert.deepEqual(events, ['running', 'abort']);
});

test('E6-2: una revocación durante la ejecución bloquea la publicación del resultado', async t => {
  const f = await fixture(t, { source: 'archive-file' });
  await f.grant('child-process');
  const backend = isolated(async () => {
    await f.registry.revokeOrDisable(request.capabilityId, 'revoked', 'revocada durante la llamada');
    return result({ text: 'ya revocada' });
  });
  errorIs(await f.host({ isolatedBackend: backend }).invoke(request), 'inactive-release');
});
