import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ForgeIsolatedExecutor } from '../../packages/core/src/forge-isolated-executor.ts';
import { downloadApprovedForgeResource, downloadForgeHttps } from '../../packages/core/src/forge-network.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { isolatedPackageEvidence } from '../../packages/core/src/forge-independent-verifier.ts';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';

test('El JSON aislado sin firma o retirado durante la aprobación no llega al ejecutor', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-signed-json-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const verification = signedForgeFixture(root);
  const policy = new PolicyBrokerService(root);
  const projectId = 'local-qa';
  await policy.grantPermission({ projectId, agentId: 'forja', capability: 'child-process' });
  await policy.grantPermission({ projectId, agentId: 'forja', capability: 'file-read', pathScope: root });
  const packagePath = join(root, 'probe.json');
  const id = 'probe';
  const version = '1.0.0';
  const bytes = JSON.stringify({ schemaVersion: 1, id, version, script: 'synthetic' });
  writeFileSync(packagePath, bytes);
  const packageSha256 = createHash('sha256').update(bytes).digest('hex');
  let calls = 0;
  const unconfigured = new ForgeIsolatedExecutor(policy, { async execute() { calls++; return 'ok'; } });
  await assert.rejects(unconfigured.run({ projectId, projectRoot: root, packagePath },
    async () => assert.fail('Falta verificador'), new AbortController().signal), /forge:verification/);
  const executor = new ForgeIsolatedExecutor(policy, { async execute() { calls++; return 'ok'; } }, undefined,
    summary => verification.gate.requireIsolatedAttestation(isolatedPackageEvidence('isolated-json', summary), verification.getTrustedKeys()));
  const run = (approve: () => Promise<boolean>) => executor.run({ projectId, projectRoot: root, packagePath },
    approve, new AbortController().signal);
  await assert.rejects(run(async () => assert.fail('Se pidió aprobación sin verificar')), { code: 'invalid-signature' });
  await verification.sign(isolatedPackageEvidence('isolated-json', { packageId: id, version, packageSha256, sources: [] }));
  await assert.rejects(run(async () => { verification.setTrustedKeys({}); return true; }), { code: 'invalid-signature' });
  verification.setTrustedKeys(verification.keys);
  assert.equal((await run(async () => true)).stdout, 'ok');
  writeFileSync(packagePath, bytes + ' ');
  await assert.rejects(run(async () => true), { code: 'invalid-signature' });
  assert.equal(calls, 1);
});

test('FORJA bloquea archivos fuera de alcance, una aprobación denegada y una revocación antes de devolver el resultado', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'arconte-forge-executor-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const projectRoot = join(dataRoot, 'project');
  const approved = join(projectRoot, 'approved');
  mkdirSync(approved, { recursive: true });
  const packagePath = join(approved, 'probe.json');
  const excluded = join(projectRoot, 'excluded.txt');
  const alias = join(approved, 'alias.txt');
  const bytes = JSON.stringify({ schemaVersion: 1, id: 'probe', version: '1.0.0', script: 'Write-Output "probe"' });
  writeFileSync(packagePath, bytes);
  const verification = signedForgeFixture(dataRoot);
  await verification.sign(isolatedPackageEvidence('isolated-json', {
    packageId: 'probe', version: '1.0.0', packageSha256: createHash('sha256').update(bytes).digest('hex'), sources: [],
  }));
  writeFileSync(excluded, 'synthetic');
  linkSync(excluded, alias);
  const policy = new PolicyBrokerService(dataRoot);
  const projectId = 'probe-project';
  const permits = await policy.grantPermission({ projectId, agentId: 'forja', capability: 'child-process' });
  const permit = permits.grants.find(grant => grant.capability === 'child-process')!;
  await policy.grantPermission({ projectId, agentId: 'forja', capability: 'file-read', pathScope: approved });
  let executed = 0;
  const executor = new ForgeIsolatedExecutor(policy, {
    async execute() {
      executed += 1;
      await new PolicyBrokerService(dataRoot).revokePermission({ grantId: permit.id });
      return 'el resultado no debe publicarse';
    },
  }, undefined, summary => verification.gate.requireIsolatedAttestation(isolatedPackageEvidence('isolated-json', summary), verification.getTrustedKeys()));
  const input = { projectId, projectRoot, packagePath };
  const signal = new AbortController().signal;
  await assert.rejects(executor.run({ ...input, inputPath: excluded }, async () => true, signal), /forge:permission/);
  await assert.rejects(executor.run({ ...input, inputPath: alias }, async () => true, signal), /forge:file-changed/);
  await assert.rejects(executor.run(input, async () => false, signal), /forge:approval/);
  assert.equal(executed, 0);
  await assert.rejects(executor.run(input, async () => true, signal), /forge:revoked/);
  await assert.rejects(executor.run(input, async () => true, signal), /forge:permission/);
  assert.equal(executed, 1);
});

test('FORJA filtra la URL exacta antes del transporte y rechaza resoluciones locales', async () => {
  const allowed = 'https://example.com/data';
  const signal = new AbortController().signal;
  const requests: string[] = [];
  const transport = async (url: URL) => { requests.push(url.href); return Buffer.from('synthetic'); };
  await assert.rejects(downloadApprovedForgeResource('https://example.com/other', [allowed], signal, transport), /forge:network-denied/);
  await assert.rejects(downloadApprovedForgeResource('http://example.com/data', [allowed], signal, transport), /forge:network-url/);
  await assert.rejects(downloadApprovedForgeResource('https://example.com/data?token=q', [allowed], signal, transport), /forge:network-url/);
  assert.deepEqual(requests, []);
  assert.equal((await downloadApprovedForgeResource(allowed, [allowed], signal, transport)).toString(), 'synthetic');
  assert.deepEqual(requests, [allowed]);
  await assert.rejects(downloadForgeHttps(new URL('https://localhost/'), signal), /forge:network-address/);
});

test('revalida todos los permisos de lectura antes de abrir el primer archivo', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-revoked-read-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packagePath = join(root, 'package.json');
  const inputPath = join(root, 'input.txt');
  writeFileSync(packagePath, '{}');
  writeFileSync(inputPath, 'dato sintético');
  const policy = new PolicyBrokerService(root);
  const projectId = 'revoked-read';
  await policy.grantPermission({ projectId, agentId: 'forja', capability: 'child-process' });
  await policy.grantPermission({ projectId, agentId: 'forja', capability: 'file-read', pathScope: root });
  const executor = new ForgeIsolatedExecutor({
    getSnapshot: () => policy.getSnapshot(),
    async evaluateAccess(request) {
      const permit = await policy.evaluateAccess(request);
      if (request.targetPath === inputPath) {
        await policy.revokePermission({ grantId: permit.grantId! });
        // A read now would report a missing package instead of a revoked permission.
        unlinkSync(packagePath);
      }
      return permit;
    },
  }, { execute: async () => assert.fail('No se debe llamar al invitado') });
  await assert.rejects(executor.run({ projectId, projectRoot: root, packagePath, inputPath },
    async () => false, new AbortController().signal), /forge:revoked/);
});

test('cada recurso necesita el SHA-256 aprobado y se verifica antes de entrar al backend', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-source-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from('recurso sintético');
  const source = { url: 'https://fixture.test/data', sha256: createHash('sha256').update(bytes).digest('hex') };
  const path = join(root, 'package.json');
  const input = { projectId: 'p', projectRoot: root, packagePath: path };
  const policy = new PolicyBrokerService(root);
  for (const capability of ['child-process', 'file-read', 'network'] as const) {
    await policy.grantPermission({ projectId: 'p', agentId: 'forja', capability, ...(capability === 'file-read' ? { pathScope: root } : {}) });
  }
  let downloads = 0, executions = 0, approvals = 0;
  let reply = Buffer.from('respuesta distinta');
  const verification = signedForgeFixture(root);
  const makePackage = (sources: unknown[]) => JSON.stringify({ schemaVersion: 1, id: 'prueba', version: '1.0.0', script: 'Write-Output ok', sources });
  await verification.sign(isolatedPackageEvidence('isolated-json', {
    packageId: 'prueba', version: '1.0.0', packageSha256: createHash('sha256').update(makePackage([source])).digest('hex'), sources: [source],
  }));
  const executor = new ForgeIsolatedExecutor(policy, {
    async execute(work) {
      executions++;
      assert.deepEqual(work.resources, [{ url: source.url, base64: bytes.toString('base64') }]);
      return 'ok';
    },
  }, async () => { downloads++; return reply; },
  summary => verification.gate.requireIsolatedAttestation(isolatedPackageEvidence('isolated-json', summary), verification.getTrustedKeys()));
  function run(sources: unknown[]) {
    writeFileSync(path, makePackage(sources));
    return executor.run(input, async approval => {
      approvals++;
      assert.deepEqual(approval.sources, [source]);
      return true;
    }, new AbortController().signal);
  }
  for (const invalid of [source.url, { url: source.url }, { ...source, sha256: 'zz' }]) {
    await assert.rejects(run([invalid]), /\[forge:source-sha256\]/);
  }
  assert.deepEqual([approvals, downloads, executions], [0, 0, 0]);
  await assert.rejects(run([source]), /\[forge:source-integrity\]/);
  assert.deepEqual([approvals, downloads, executions], [1, 1, 0]);
  reply = bytes;
  assert.equal((await run([source])).stdout, 'ok');
  assert.deepEqual([approvals, downloads, executions], [2, 2, 1]);
});
