import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { buildForgePackage } from '../../packages/core/src/forge-package-builder.ts';
import { localPackageEvidence } from '../../packages/core/src/forge-local-evidence.ts';
import { isolatedPackageEvidence } from '../../packages/core/src/forge-independent-verifier.ts';
import { signedForgeFixture } from '../fixtures/forge-signature.ts';

test('FORJA vuelve a comprobar remitente, carpeta, registro y revisión después de cada diálogo y al devolver resultados', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-recheck-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = { id: 'p', name: 'Prueba', root: join(root, 'project') };
  mkdirSync(project.root);
  const packagePath = join(project.root, 'tool.json');
  const tablePath = join(project.root, 'tabla.csv');
  writeFileSync(tablePath, 'a\nb');
  const bytes = buildForgePackage('csv-json', '1.0.0', null);
  writeFileSync(packagePath, bytes);
  const policy = new PolicyBrokerService(root);
  await policy.grantPermission({ projectId: project.id, agentId: 'forja', capability: 'file-read', pathScope: project.root });
  await policy.grantPermission({ projectId: project.id, agentId: 'forja', capability: 'child-process' });
  const fixture = signedForgeFixture(root);
  await fixture.sign(localPackageEvidence('isolated-json', {
    packageId: 'csv-json', version: '1.0.0', packageSha256: createHash('sha256').update(bytes).digest('hex'), sources: [],
  }));
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const event = { sender: { id: 7, isDestroyed: () => false } };
  let projects = [project], senderValid = true, calls = 0, approvals = 0;
  let onSelect = () => {}, onApproval = () => {}, onExecute = () => {};
  const electron = {
    BrowserWindow: { fromWebContents: () => owner },
    dialog: {
      async showOpenDialog(_, { title }) {
        onSelect();
        return { canceled: false, filePaths: [title === 'Elige la única entrada del paquete' ? tablePath : packagePath] };
      },
      async showMessageBox() { approvals++; await onApproval(); return { response: 1 }; },
    },
  };
  const file = new URL('../../apps/desktop/src/main/forge-isolation.ts', import.meta.url);
  const req = createRequire(file);
  const { code } = transformSync(readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, name => {
    if (name === 'electron') return electron;
    if (name.endsWith('/forge-local-backend.ts')) return {
      ForgeLocalBackend: class { validateLocal() {} async executeLocal() { calls++; onExecute(); return 'test'; } } };
    if (name.endsWith('/acp-workspace-store.ts')) return { ...req(name), readAcpWorkspaceSources: () => ({ projects }) };
    return req(name);
  });
  const api = mod.exports.createForgeIsolation(root, fixture.getTrustedKeys);
  const assertSender = () => { if (!senderValid) throw new Error('remitente'); };
  const inspect = () => api.prepare(event, { projectId: project.id, action: 'inspect' }, assertSender);
  let active = await inspect();
  const run = (receiptId = active.receiptId) => api.run(event, { projectId: project.id, includeInput: true, receiptId }, assertSender);
  await assert.rejects(api.run(event, { projectId: project.id, includeInput: true }, assertSender), /Vuelve a elegir/);
  await assert.rejects(api.run(event, { projectId: project.id, includeInput: false, receiptId: active.receiptId }, assertSender), /local-input/);
  onSelect = () => { projects = []; };
  await assert.rejects(run(), /Cambió el proyecto/);
  assert.equal(approvals, 0);
  projects = [project];
  onSelect = () => {};
  onApproval = () => { senderValid = false; };
  await assert.rejects(run(), /remitente/);
  senderValid = true;
  onApproval = () => { projects = [{ ...project, root }]; };
  await assert.rejects(run(), /Cambió el proyecto/);
  projects = [project];
  const first = await inspect();
  onApproval = inspect;
  await assert.rejects(run(first.receiptId), /Vuelve a elegir/);
  active = await inspect();
  onApproval = () => {
    renameSync(project.root, join(root, 'previous'));
    mkdirSync(project.root);
    writeFileSync(packagePath, bytes);
    writeFileSync(tablePath, 'a\nb');
  };
  await assert.rejects(run(), /Cambió el proyecto/);
  assert.equal(calls, 0);
  active = await inspect();
  onApproval = () => {};
  onExecute = () => { projects = []; };
  await assert.rejects(run(), /Cambió el proyecto/);
  assert.equal(calls, 1);
  projects = [project];
  onExecute = () => {};
  assert.equal((await run()).stdout, 'test');
  assert.equal(calls, 2);
});

test('el modo local rechaza toda descarga antes del diálogo aun con permiso de red y firma del entorno anterior', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-approval-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = { id: 'p', name: 'Prueba', root };
  const sources = [
    { url: 'https://recurso.test/uno', sha256: '1'.repeat(64) },
    { url: 'https://recurso.test/dos', sha256: '2'.repeat(64) },
  ];
  const packagePath = join(root, 'module.json');
  writeFileSync(packagePath, JSON.stringify({ schemaVersion: 1, id: 'dialogo', version: '1.0.0', script: 'Write-Output ok', sources }));
  const policy = new PolicyBrokerService(root);
  for (const capability of ['file-read', 'child-process', 'network']) {
    await policy.grantPermission({ projectId: project.id, agentId: 'forja', capability, ...(capability === 'file-read' ? { pathScope: root } : {}) });
  }
  const file = new URL('../../apps/desktop/src/main/forge-isolation.ts', import.meta.url);
  const require = createRequire(file);
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  let prompt;
  const electron = {
    BrowserWindow: { fromWebContents: () => owner },
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: [packagePath] }),
      showMessageBox: async (_owner, options) => { prompt = options; return { response: 0 }; },
    },
  };
  function load(name) {
    if (name === 'electron') return electron;
    if (name.endsWith('/acp-workspace-store.ts')) {
      return { ...require(name), readAcpWorkspaceSources: () => ({ projects: [project] }) };
    }
    return require(name);
  }
  const { code } = transformSync(readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, load);
  const verification = signedForgeFixture(root);
  const isolation = module.exports.createForgeIsolation(root, verification.getTrustedKeys);
  const event = { sender: { id: 17, isDestroyed: () => false } };
  const { receiptId } = await isolation.prepare(event, { projectId: 'p', action: 'inspect' }, () => {});
  const run = () => isolation.run(event, { projectId: 'p', receiptId, includeInput: true }, () => {});
  await assert.rejects(run(), /local-unsupported/);
  assert.equal(prompt, undefined);
  const packageSha256 = createHash('sha256').update(readFileSync(packagePath)).digest('hex');
  await verification.sign(isolatedPackageEvidence('isolated-json', {
    packageId: 'dialogo', version: '1.0.0', packageSha256, sources,
  }));
  await assert.rejects(run(), /local-unsupported/);
  assert.equal(prompt, undefined);
});
