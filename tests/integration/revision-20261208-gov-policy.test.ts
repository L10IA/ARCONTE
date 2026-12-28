import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';

test('revisión 2026-12-08 · el alcance de ruta también limita child-process y network', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-rev-gov-policy-'));
  try {
    const dataRoot = join(root, 'data');
    const scoped = join(root, 'repo', 'packages', 'foo');
    const outside = join(root, 'repo', 'apps', 'desktop');
    for (const dir of [dataRoot, scoped, outside]) mkdirSync(dir, { recursive: true });
    const broker = new PolicyBrokerService(dataRoot);
    const projectId = 'proj-rev';

    for (const capability of ['child-process', 'network'] as const) {
      await broker.grantPermission({ projectId, agentId: 'codex', capability, pathScope: scoped });

      const inside = await broker.evaluateAccess({ projectId, agentId: 'codex', capability, targetPath: join(scoped, 'src') });
      assert.equal(inside.allowed, true, `${capability}: dentro del alcance`);
      const root_ = await broker.evaluateAccess({ projectId, agentId: 'codex', capability, targetPath: scoped });
      assert.equal(root_.allowed, true, `${capability}: la propia carpeta del alcance`);

      const denied = await broker.evaluateAccess({ projectId, agentId: 'codex', capability, targetPath: outside });
      assert.equal(denied.allowed, false, `${capability}: fuera del alcance`);
      assert.equal(denied.grantId, null);
      assert.match(denied.reason, /fuera del alcance autorizado/);
      assert.equal(broker.inspectAccess({ projectId, agentId: 'codex', capability, targetPath: outside }).allowed, false);
      assert.throws(() => broker.assertAccessStillAllowed([{ projectId, agentId: 'codex', capability, targetPath: outside }]),
        /fuera del alcance autorizado/);

      const relativeTarget = await broker.evaluateAccess({ projectId, agentId: 'codex', capability, targetPath: 'apps/desktop' });
      assert.equal(relativeTarget.allowed, false, `${capability}: ruta relativa`);

      const targetless = await broker.evaluateAccess({ projectId, agentId: 'codex', capability });
      assert.equal(targetless.allowed, capability === 'network', `${capability}: sin ruta objetivo`);
    }

    // Un permiso sin alcance sigue autorizando cualquier destino.
    await broker.grantPermission({ projectId, agentId: 'claude-code', capability: 'child-process' });
    const unscoped = await broker.evaluateAccess({
      projectId, agentId: 'claude-code', capability: 'child-process', targetPath: outside,
    });
    assert.equal(unscoped.allowed, true);
    assert.equal(broker.inspectAccess({ projectId, agentId: 'claude-code', capability: 'child-process' }).allowed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
