import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { systemTaskkillPath, terminateCliProcessTree } from '../../packages/agents/src/process-tree.ts';
import { parseTeamInput, type TeamExecutionApi } from '../../packages/contracts/src/team-execution.ts';

const source = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

test('5.3 valida cada método antes de admitir campos de otro método o autoridad del cliente', () => {
  const inputs = {
    proposeTeamRun: { projectId: 'p', taskId: 't', objective: 'Revisar' },
    confirmAndLaunchTeamRun: { runId: 'r', approvedPermissions: [] },
    planWithOrchestrator: { runId: 'r', approvedPermissions: [] },
    cancelTeamRun: { runId: 'r' },
    reconcileAndRetryWorkstream: { runId: 'r', workstreamId: 'w', previousAttemptId: 'a' },
    setCoordinatorAvailability: { runId: 'r', antigravityAvailable: true },
    runTeamVerification: { runId: 'r' },
    acceptTeamReport: { runId: 'r', decision: 'accepted' },
  } satisfies { [M in Exclude<keyof TeamExecutionApi, 'getSnapshot'>]: Parameters<TeamExecutionApi[M]>[0] };
  for (const method of Object.keys(inputs) as (keyof typeof inputs)[]) {
    const valid = inputs[method];
    assert.deepEqual(parseTeamInput(method, valid), valid);
    const otherField = method === 'proposeTeamRun' ? 'runId' : 'objective';
    for (const key of [otherField, 'unexpected', 'authority']) {
      assert.throws(() => parseTeamInput(method, { ...valid, [key]: 'local-authored' }),
        new RegExp('team:invalid-input.*' + key));
    }
    assert.throws(() => parseTeamInput(method, Object.defineProperty({ ...valid }, 'authority', { value: 'local-authored' })),
      /team:invalid-input.*authority/);
  }
});

test('5.3 valida todos los elementos del reparto y de los permisos, incluidas las opciones de obreros API', () => {
  const stream = { id: 'w', sourceFiles: ['nota.md'], expectedOutput: 'Informe' };
  const scope = { role: 'w', agentId: 'api:local', sourceFiles: ['nota.md'], destination: 'ejemplo.invalid', accountKey: 'cuenta' };
  const valid = { runId: 'r', workstreams: [stream], approvedPermissions: [scope] };
  assert.deepEqual(parseTeamInput('confirmAndLaunchTeamRun', valid), valid);
  assert.throws(() => parseTeamInput('confirmAndLaunchTeamRun', {
    ...valid, workstreams: [stream, { ...stream, authority: 'local-authored' }],
  }), /workstreams\.authority/);
  assert.throws(() => parseTeamInput('planWithOrchestrator', {
    runId: 'r', approvedPermissions: [scope, { ...scope, model: 'local' }],
  }), /approvedPermissions\.model/);
});

test('4.6(e) los fallos de sincronización y refresco llegan a la alerta de su vista', () => {
  const settings = source('apps/desktop/src/renderer/settings/SettingsWorkspace.tsx');
  assert.match(settings, /syncTheme\?\.\(readAppearance\(\)\)[^}]+}\s*catch\s*\{\s*setPrefsError\(/);
  assert.match(settings, /role="alert"[^>]*>\s*\{prefsError\}/);
  const workspace = source('apps/desktop/src/renderer/lienzo-workspace.tsx');
  for (const message of ['No se pudieron cargar los proyectos de LIENZO.', 'No se pudo actualizar el documento abierto.']) {
    assert.ok(workspace.includes("if (!cancelled) setError(stripIpcErrorPrefix(cause, '" + message + "'))"));
  }
  assert.match(workspace, /role="alert">\{error\}<\/p>/);
});

test('3.1 las tres rutas Git cortan el árbol de Windows incluso sin una raíz de sistema válida', () => {
  const release = source('packages/core/src/coordinated-release-service.ts');
  assert.match(release, /execFile\(systemTaskkillPath\(\), \['\/PID', String\(child\.pid\), '\/T', '\/F'\]/);
  assert.doesNotMatch(release, /process\.env\.SystemRoot/i);
  for (const file of ['team-execution-git', 'context-memory-verifier']) {
    assert.match(source('packages/core/src/' + file + '.ts'), /execFileGit\((?:exe|binary),/);
  }
  assert.match(source('packages/core/src/project-git.ts'), /terminateCliProcessTree\(child,\s*\{\s*onSettled:/);
  const calls: string[] = [];
  terminateCliProcessTree({ pid: 12, kill() { calls.push('principal'); return true; } }, {
    platform: 'win32', systemRoot: '',
    runTaskkill(exe, args, done) {
      assert.equal(exe, systemTaskkillPath(''));
      assert.deepEqual(args, ['/PID', '12', '/T', '/F']);
      calls.push('árbol');
      done(null);
    },
  });
  assert.deepEqual(calls, ['árbol', 'principal']);
});
