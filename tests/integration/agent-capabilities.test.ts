import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentCapabilities, canDelegate, canTakeTeamRole, teamRoles } from '../../packages/contracts/src/agent-capabilities.ts';
import type { DelegationOperation, PolicyAgentId } from '../../packages/contracts/src/policy-broker.ts';
import { teamAgentReady, teamAvailabilityIssue } from '../../packages/contracts/src/team-execution.ts';
import { buildAvailability } from '../../packages/core/src/team-execution-planner.ts';

test('Cada adaptador solo admite sus operaciones y los identificadores desconocidos no conceden acceso', () => {
  const operations: DelegationOperation[] = ['project-prompt', 'project-image-prompt', 'cli-prompt', 'acp-session',
    'acp-resume', 'acp-prompt', 'acp-read', 'egm-stage', 'team-step'];
  const allowed: Record<PolicyAgentId, DelegationOperation[]> = {
    codex: ['project-prompt', 'egm-stage', 'team-step'],
    'claude-code': ['project-prompt', 'project-image-prompt', 'egm-stage', 'team-step'],
    antigravity: ['acp-session', 'acp-resume', 'acp-prompt', 'acp-read', 'egm-stage', 'team-step'],
    deepseek: ['cli-prompt', 'egm-stage'], kimi: ['cli-prompt', 'egm-stage'],
    opencode: ['cli-prompt', 'egm-stage'], forja: [],
  };
  for (const id of Object.keys(allowed) as PolicyAgentId[]) {
    assert.ok(Object.isFrozen(agentCapabilities(id)));
    assert.deepEqual(operations.filter(op => canDelegate(id, op)), allowed[id]);
    for (const role of teamRoles) assert.equal(canTakeTeamRole(id, role), allowed[id].includes('team-step'));
    assert.equal(canDelegate(id, 'constructor' as DelegationOperation), false);
  }
  assert.equal(canDelegate('__proto__' as PolicyAgentId, 'team-step'), false);
});

test('buildAvailability habilita funciones aisladas de Antigravity solo cuando está disponible y bloquea clientes sin roles', async () => {
  const catalog = await buildAvailability(true, {});
  const entry = catalog.find(item => item.agentId === 'antigravity')!;
  for (const role of teamRoles) {
    assert.equal(teamAgentReady(entry, role), true);
    assert.equal(teamAgentReady({ ...entry, roles: [], supportsReadOnly: true }, role), false);
  }
  const offline = await buildAvailability(false, {});
  const offlineEntry = offline.find(item => item.agentId === 'antigravity')!;
  for (const role of teamRoles) assert.equal(teamAgentReady(offlineEntry, role), false);
  assert.match(teamAvailabilityIssue(offline, [{ role: 'verifier', agentId: 'antigravity' }])!, /no encuentra el cliente de Antigravity/);
  assert.match(teamAvailabilityIssue(catalog, [{ role: 'second-opinion', agentId: 'opencode' }])!, /revisar un informe/);
  assert.match(teamAvailabilityIssue(catalog, [{ role: 'unknown', agentId: 'codex' }])!, /no reconoce/);
});
