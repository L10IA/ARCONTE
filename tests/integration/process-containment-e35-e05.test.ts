import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ProcessContainmentError } from '../../packages/contracts/src/process-containment.ts';
import {
  evaluateNetworkDestination,
  ProcessContainmentService,
} from '../../packages/core/src/process-containment-service.ts';

test('E3-5/E0-5: sonda real valida contencion de credenciales, archivos, arbol de procesos y red', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e35-'));
  try {
    const dataRoot = join(sandbox, 'data');
    const workspaceRoot = join(sandbox, 'workspace');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, 'README.md'), 'proyecto prueba\n');

    const svc = new ProcessContainmentService(dataRoot);
    const probe = await svc.runContainmentProbe({
      projectId: 'proj-e35',
      workspaceRoot,
    });

    assert.equal(probe.backend, 'windows-isolated-env-and-process-tree');
    assert.equal(probe.credentialBoundaryPassed, true);
    assert.equal(probe.fileBoundaryPassed, true);
    const tree=probe.details.find(line=>line.startsWith('Terminación de árbol='));
    assert.equal(probe.processTreeBoundaryPassed, true, tree??'No se pudo comprobar la salida del proceso secundario');
    assert.equal(probe.networkBoundaryPassed, true);
    assert.equal(probe.allPassed, true);
    assert.ok(probe.declaredLimits.length >= 2);

    const reopened = new ProcessContainmentService(dataRoot);
    assert.equal(reopened.listProbes('proj-e35').length, 1);
    assert.ok(reopened.listRuns('proj-e35').length >= 2);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('E3-5: evalua politicas de red fail-closed y redacta secretos en salidas de procesos contenidos', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e35-net-'));
  try {
    const dataRoot = join(sandbox, 'data');
    const workspaceRoot = join(sandbox, 'workspace');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(workspaceRoot, { recursive: true });

    assert.equal(evaluateNetworkDestination('deny-all', 'https://api.example.com').allowed, false);
    assert.equal(evaluateNetworkDestination('loopback-only', 'http://127.0.0.1:4312/events').allowed, true);
    assert.equal(evaluateNetworkDestination('loopback-only', 'https://example.com').allowed, false);
    assert.equal(
      evaluateNetworkDestination('allowlist', 'https://192.168.1.10/api', ['192.168.1.10']).allowed,
      false,
    );
    assert.equal(
      evaluateNetworkDestination('allowlist', 'https://api.github.com/repos', ['api.github.com']).allowed,
      true,
    );

    const svc = new ProcessContainmentService(dataRoot);
    await assert.rejects(
      () =>
        svc.runContainedProcess({
          projectId: 'proj-e35',
          workspaceRoot,
          executable: process.execPath,
          args: ['-e', 'console.log("never")'],
          networkPolicy: 'deny-all',
          declaredNetworkTargets: ['https://example.com'],
        }),
      (err: unknown) => err instanceof ProcessContainmentError && err.code === 'boundary-violation',
    );

    const dynamicSecret = ['sk', 'proj', 'containmentsecret123456'].join('-');
    const rec = await svc.runContainedProcess({
      projectId: 'proj-e35',
      workspaceRoot,
      executable: process.execPath,
      args: ['-e', `console.log("KEY=" + ["sk","proj","containmentsecret123456"].join("-"))`],
      networkPolicy: 'loopback-only',
    });
    assert.equal(rec.status, 'completed');
    assert.ok(!rec.stdout.includes(dynamicSecret));
    assert.ok(rec.stdout.includes('[REDACTED:API_KEY]'));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
