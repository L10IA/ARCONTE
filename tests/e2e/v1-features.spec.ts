import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openProjectProduction, openSettings } from './helpers/routes.ts';

test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;

function electronEnv(dataDir: string) {
  return {
    ...process.env,
    ARCONTE_DATA_DIR: dataDir,
    ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
    ARCONTE_CODEX_MEMORY_ROOT: 'none',
    ARCONTE_EGM_TEST_EXECUTOR: '1',
    ARCONTE_TEAM_TEST_EXECUTOR: '1',
  };
}

test('Equipos comprueba los clientes locales antes de autorizar un plan y permite cancelarlo sin lanzar agentes', async ({}, testInfo) => {
  test.skip(Boolean(executablePath), 'Esta comprobación usa un perfil de desarrollo aislado.');
  const root = await mkdtemp(join(tmpdir(), 'arconte-team-availability-'));
  let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    const data = join(root, 'perfil');
    const repo = join(root, 'proyecto');
    await mkdir(data);
    await mkdir(repo);
    await writeFile(join(repo, 'README.md'), 'Inventario ficticio. Centro 12, Norte 9.\n');
    // Inspeccionar disponibilidad en Main. Nunca pulsar el botón de ejecución ni conceder permisos.
    desktop = await _electron.launch({ args: ['.'], env: { ...electronEnv(data), ARCONTE_TEAM_TEST_EXECUTOR: '0' } });
    const page = await desktop.firstWindow();
    const task = await page.evaluate(async dir => {
      const project = await window.arconte.acp.createProject('Inventario ficticio', dir);
      return window.arconte.acp.createTask(project.id, 'Revisar el inventario');
    }, repo);
    await openProjectProduction(page, task.projectId, 'collaboration');
    await page.getByTestId('team-task-input').selectOption(task.id);
    await page.getByTestId('team-propose-btn').click();
    const plan = page.getByRole('region', { name: 'Revisar plan de equipo' });
    await expect(plan).toBeVisible();
    const run = await page.evaluate(async () => (await window.arconte.teamExecution.getSnapshot()).runs[0]!);
    const agy = run.availability.find(entry => entry.agentId === 'antigravity');
    expect(agy?.supportsReadOnly).toBe(true);
    // El reparto de fábrica no depende de que este PC tenga Antigravity.
    expect(run.coordinator).toBe('claude-code');
    expect(run.verifierAgentId).toBe('claude-code');
    expect(run.workstreams.map(ws => ws.agentId)).toEqual(['codex', 'codex']);
    const ready = run.availability.filter(entry => ['codex', 'claude-code'].includes(entry.agentId))
      .every(entry => entry.installed && entry.supportsReadOnly && entry.quotaState !== 'exhausted');
    const launch = page.getByTestId('team-launch-' + run.id);
    if (ready) {
      await expect(plan).toContainText('dos sesiones de Codex en paralelo');
      await expect(plan).toContainText('En este plan del Equipo base');
      await expect(plan).toContainText('Claude Code verificará ambos informes');
      await expect(launch).toBeEnabled();
    } else {
      await expect(plan.getByRole('alert')).toBeVisible();
      await expect(launch).toBeDisabled();
    }
    await plan.screenshot({ path: testInfo.outputPath('revision-equipo.png') });
    await page.getByTestId('team-cancel-' + run.id).click();
    await page.getByTestId('team-cancel-confirm-submit').click();
    await expect(plan).toHaveCount(0);
    const saved = await page.evaluate(async () => (await window.arconte.teamExecution.getSnapshot()).runs[0]!);
    expect(saved.status).toBe('cancelled');
    expect(saved.approvedPermissions).toEqual([]);
    expect(saved.permissionBundleId).toBeNull();
    expect(saved.workstreams.flatMap(ws => ws.attempts)).toHaveLength(0);
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test('ARCONTE 1.0 E2E: MCP 1.0 Inspector, F1 Relevo, F2 Bandeja, F3 CSV Watch, F4 Métricas, F5 Simulador y F6 Equipo', async () => {
  test.setTimeout(240_000);
  test.skip(
    Boolean(executablePath),
    'Los dobles de prueba E2E están bloqueados en compilaciones empaquetadas.',
  );

  const root = await mkdtemp(join(tmpdir(), 'arconte-v1-e2e-'));
  const dataDir = join(root, 'state');
  const workDir = join(root, 'repo-v1-e2e');
  await mkdir(dataDir, { recursive: true });
  await mkdir(join(workDir, 'data'), { recursive: true });
  await writeFile(join(workDir, 'README.md'), '# Proyecto V1\nBase estable inicial.\n', 'utf8');
  await writeFile(join(workDir, 'data', 'metrics.csv'), 'kpi,valor\np95,250\n', 'utf8');

  const launchDesktop = () =>
    _electron.launch({
      executablePath,
      args: executablePath ? [] : ['.'],
      env: electronEnv(dataDir),
    });

  let desktop: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    desktop = await launchDesktop();
    const page = await desktop.firstWindow();

    const project = await page.evaluate(
      async ({ dir }) => window.arconte.acp.createProject('Proyecto-V1', dir),
      { dir: workDir },
    );

    // 1. Inspector MCP 1.0 Comunitario (Ola UI-4: Configuración → Integraciones)
    await openSettings(page, 'integrations');
    await page.getByTestId('mcp-inspect-btn').click();
    await expect(page.getByTestId('mcp-bridges-report')).toContainText('Política de puentes: presente');
    await expect(page.getByTestId('mcp-bridges-report')).toContainText('sí (5/5)');
    await expect(page.getByTestId('mcp-srv-codex-local')).toContainText('v1.0.0 · ARCONTE_OK');
    await expect(page.getByTestId('mcp-srv-claude-code-local')).toContainText('v1.0.0 · ARCONTE_OK');
    await expect(page.getByTestId('mcp-srv-antigravity-local')).toContainText('v1.0.0 · ARCONTE_OK');

    // 2. F5 Simulador PolicyBroker en seco (no altera permisos activos; Configuración → Privacidad y seguridad)
    await page.getByTestId('settings-nav-privacy-security').click();
    await page.locator('#policy-project').fill(project.id);
    await page.locator('#policy-agent').selectOption('codex');
    await page.locator('#policy-cap').selectOption('file-write');
    await page.locator('#policy-scope').fill(workDir);
    await page.getByTestId('policy-eval-btn').click();
    await expect(page.getByTestId('policy-eval-result')).toContainText('Denegado');

    await page.getByTestId('policy-sim-op').selectOption('grant');
    await page.getByTestId('policy-sim-agent').selectOption('codex');
    await page.getByTestId('policy-sim-cap').selectOption('file-write');
    await page.getByTestId('policy-sim-scope').fill(workDir);
    await page.getByTestId('policy-simulate-btn').click();
    await expect(page.getByTestId('policy-simulate-result')).toContainText('Vista previa (ninguna regla modificada)');
    await expect(page.getByTestId('policy-simulate-result')).toContainText('[+Permitida] codex · Escritura de archivos');

    await page.getByTestId('policy-eval-btn').click();
    await expect(page.getByTestId('policy-eval-result')).toContainText('Denegado');

    // 3. F3 Vigilancia de fuentes CSV + F4 Seguimiento de resultado posterior
    // Ola UI-4: Proyectos → «Producción y calidad» → Entregables, con el proyecto fijado.
    await openProjectProduction(page, project.id, 'deliverables');
    await expect(page.getByTestId('deliverables-project-select-fixed')).toContainText(project.name);
    await page.getByTestId('deliverables-create-btn').click();
    await expect(page.getByTestId('deliverables-list')).toContainText('docs/entregable-local.md');
    await page.locator('[data-testid^="deliverables-open-"]').first().click();

    await page.getByTestId('deliv-watch-link-btn').click();
    await expect(page.getByTestId('deliv-watch-list')).toContainText('data/metrics.csv · estado: sin cambios');

    await writeFile(join(workDir, 'data', 'metrics.csv'), 'kpi,valor\np95,115\n', 'utf8');
    await page.getByTestId('deliv-watch-check-btn').click();
    await expect(page.getByTestId('deliv-watch-list')).toContainText('estado: cambió');
    await expect(page.getByTestId('deliv-watch-list')).toContainText('Tarea borrador:');
    await expect(page.getByTestId('deliv-watch-card')).toContainText('cambios: 1 · tareas creadas: 1');

    await page.getByTestId('deliv-watch-check-btn').click();
    await expect(page.getByTestId('deliv-watch-card')).toContainText('cambios: 0 · tareas creadas: 0');

    await page.getByTestId('deliv-outcome-date').fill('');
    await expect(page.getByTestId('deliv-outcome-save-btn')).toBeDisabled();
    await expect(page.getByTestId('deliv-outcome-preview')).toContainText('Completa la métrica');
    await page.getByTestId('deliv-outcome-today').click();
    await expect(page.getByTestId('deliv-outcome-date')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    await page.getByTestId('deliv-outcome-measured').fill('115');
    await expect(page.getByTestId('deliv-outcome-preview')).toContainText('115 ms');
    await page.getByTestId('deliv-outcome-status').selectOption('met');
    await page.getByTestId('deliv-outcome-save-btn').click();
    await expect(page.getByTestId('deliv-outcomes-list')).toContainText('Tiempo de respuesta p95 · Cumplido');
    await expect(page.getByTestId('deliv-outcomes-list')).toContainText('Medido: 115');

    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await page.getByRole('region', { name: 'Elementos de organización' }).getByRole('button')
      .filter({ has: page.getByText(project.name, { exact: true }) }).click();
    await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
    const { draftTasks, contextId, driftTaskId } = await page.evaluate(async projectId => {
      const [catalog, records] = await Promise.all([
        window.arconte.organization.snapshot(),
        window.arconte.deliverables.getSnapshot(projectId),
      ]);
      const owner = catalog.entities.find(entity => entity.kind === 'project' &&
        entity.source?.provider === 'acp-v1' && entity.source.nativeId === projectId);
      const deliverable = records.deliverables.find(item => item.relativePath === 'docs/entregable-local.md');
      const watch = deliverable?.watchedSources.find(source => source.relativePath === 'data/metrics.csv');
      return {
        draftTasks: catalog.taskReferences.filter(task => task.title.includes('data/metrics.csv')),
        contextId: owner?.id,
        driftTaskId: watch?.driftTaskId,
      };
    }, project.id);
    expect(draftTasks.length).toBe(1);
    expect(draftTasks[0]).toMatchObject({ contextId, source: { provider: 'tasks-v1', nativeId: driftTaskId } });
    const draftRow = page.getByRole('region', { name: 'Tareas del contexto' }).getByRole('listitem')
      .filter({ hasText: draftTasks[0]!.title });
    await expect(draftRow.getByText(`${project.name} · Tarea local`, { exact: true })).toBeVisible();

    // 4. F6 Ejecutar en equipo + F2 Bandeja de decisiones + F1 Relevo entre proveedores
    const teamTask = await page.evaluate(id => window.arconte.acp.createTask(id, 'Revisión del proyecto V1'), project.id);
    await openProjectProduction(page, project.id, 'collaboration');

    // F6 Ejecutar en equipo + caída/retorno de Antigravity + verificación + aprobación desde F2 Bandeja
    await page.getByTestId('team-task-input').selectOption(teamTask.id);
    await expect(page.getByTestId('team-agy-available-toggle')).not.toBeChecked();
    await page.getByTestId('team-agy-available-toggle').check();
    await page.getByTestId('team-criteria-input').fill('README.md contiene «Base estable inicial.»\nFalta comprobar los demás riesgos');
    await page.getByTestId('team-propose-btn').click();
    const plan = page.getByRole('region',{ name:'Revisar plan de equipo' }).first();
    await expect(plan).toContainText('Falta comprobar los demás riesgos');
    await expect(plan).toContainText('README.md');
    await expect(page.getByTestId('team-runs-list')).toContainText('Pendiente de tu aprobación');
    const notice = page.getByTestId('team-runs-list').getByText('Autorizas este reparto', { exact: false });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('sus reintentos y la revisión');
    await expect(notice).toContainText('iniciar los clientes locales y enviar por red el encargo y las fuentes indicadas a cada destinatario');
    await expect(page.getByTestId('team-runs-list')).toContainText('README.md');
    const launchTeam = page.locator('[data-testid^="team-launch-"]').first();
    await page.locator('[data-testid^="team-failover-"]').first().click();
    await expect(launchTeam).toBeDisabled();
    await expect(page.getByTestId('team-runs-list')).toContainText('verificador independiente antes de lanzar');
    await page.locator('[data-testid^="team-restore-coord-"]').first().click();
    await expect(launchTeam).toBeEnabled();
    await page.locator('[data-testid^="team-launch-"]').first().click();
    await expect(page.getByTestId('team-runs-list')).toContainText('Pendiente de verificación');
    await expect(page.getByTestId('team-runs-list')).toContainText('Git sin cambios: sin verificar');

    await page.locator('[data-testid^="team-failover-"]').first().click();
    await expect(page.getByTestId('team-runs-list')).toContainText('coordinador activo claude-code');
    await expect(page.getByTestId('team-runs-list')).toContainText('Falta un verificador independiente');

    await page.locator('[data-testid^="team-restore-coord-"]').first().click();
    await expect(page.getByTestId('team-runs-list')).toContainText('coordinador activo antigravity');

    await page.locator('[data-testid^="team-verify-"]').first().click();
    await expect(page.getByTestId('team-runs-list')).toContainText('Informe por revisar');
    await expect(page.getByTestId('team-runs-list')).toContainText('Verificado · README.md contiene');
    await expect(page.getByTestId('team-runs-list')).toContainText('Pendiente · Falta comprobar');

    const teamDecisionCard = page.locator('[data-testid^="decision-item-team-report-"]').first();
    await expect(teamDecisionCard).toBeVisible();
    await expect(teamDecisionCard).toContainText('Verificados: 1 · Incumplidos: 0 · Pendientes: 1 · Deriva: ninguna detectada');
    const evidence = teamDecisionCard.locator('details').filter({ has: page.locator('summary', { hasText: 'README.md' }) });
    await expect(evidence.locator('pre')).toHaveCount(0);
    await evidence.locator('summary').click();
    await expect(evidence.locator('pre')).toContainText('Base estable inicial.');
    const rawResponse = teamDecisionCard.locator('details')
      .filter({ has: page.getByText('Respuesta sin validar', { exact: true }) });
    await expect(rawResponse.locator('summary')).toHaveText('Respuesta sin validar');
    await expect(rawResponse.locator('pre')).toBeHidden();
    await rawResponse.locator('summary').click();
    await expect(rawResponse.locator('pre')).toContainText('criteriaVerdicts');
    await teamDecisionCard.locator('[data-testid^="decision-approve-"]').click();
    await expect(page.getByTestId('team-runs-list')).toContainText('Informe aceptado');
    await expect(page.getByTestId('decisions-history-list')).toContainText('[team-report] approve');

    // F1 vincula las dos sesiones registradas por el equipo para esta misma tarea.
    const { runs } = await page.evaluate(id => window.arconte.teamExecution.getSnapshot(id), project.id);
    const run = runs.find(item => item.taskId === teamTask.id && item.status === 'accepted');
    const originSession = run?.verification.verifierSessionId;
    const oldSession = run?.workstreams.find(line => line.agentId === 'claude-code')
      ?.attempts.find(attempt => attempt.status === 'completed')?.sessionId;
    expect(run?.verification.verifierAgentId).toBe('antigravity');
    expect(originSession).toBeTruthy();
    expect(oldSession).toBeTruthy();
    await page.getByTestId('handoff-task-input').fill(teamTask.id);
    await page.getByTestId('handoff-session-input').fill(originSession!);
    await page.getByTestId('handoff-objective-input').fill('Dar seguimiento a los criterios pendientes');
    await page.getByTestId('handoff-nextstep-input').fill('Revisar el informe aceptado del equipo');
    await page.getByTestId('handoff-uncertain-toggle').check();
    const waitForHandoff = async (expectedError = false) => {
      await expect(page.getByTestId('handoff-uncertain-toggle')).toBeEnabled({timeout:20_000});
      if (!expectedError) await expect(page.getByTestId('collab-error')).toHaveCount(0);
    };
    await page.getByTestId('handoff-prepare-btn').click();
    await waitForHandoff();
    const handoffs = page.getByTestId('handoff-list');
    await expect(handoffs).toContainText('blocked-uncertain-write');
    await handoffs.locator('[data-testid^="handoff-note-reconcile-"]').fill('Revisé el informe y la cola de escrituras.');
    await handoffs.locator('[data-testid^="handoff-reconcile-"]').click();
    await waitForHandoff();
    await expect(handoffs).toContainText('estado draft');
    await expect(page.getByTestId('decisions-pending-list')).toContainText('[handoff-confirm]');
    await handoffs.getByLabel('Sesión de destino de la tarea').fill(oldSession!);
    await handoffs.locator('[data-testid^="handoff-confirm-"]').click();
    await waitForHandoff(true);
    await expect(page.getByTestId('collab-error')).toContainText('posterior a la creación del relevo');
    await expect(handoffs).toContainText('estado draft');

    const handoffId = (await page.evaluate(() => window.arconte.collaboration.getSnapshot())).handoffs[0]!.id;
    await writeFile(join(workDir, 'acuse.json'), JSON.stringify({ handoffId, projectId: project.id, taskId: teamTask.id,
      toAgentId: 'claude-code', receivedBy: 'Receptor declarado' }));
    await handoffs.getByLabel('Sesión de destino de la tarea').fill('');
    await handoffs.getByLabel('O ruta relativa del acuse JSON recibido').fill('acuse.json');
    await handoffs.getByRole('button', { name: 'Registrar acuse declarado' }).click();
    await waitForHandoff();
    await expect(handoffs).toContainText('Acuse declarado, no verificado');
    await expect(handoffs).toContainText('estado draft');

    await page.getByTestId('team-propose-btn').click();
    await page.locator('[data-testid^="team-launch-"]').click();
    await expect(page.getByTestId('team-runs-list')).toContainText('Pendiente de verificación');
    const destinationSession = await page.evaluate(async id => {
      const { runs } = await window.arconte.teamExecution.getSnapshot(id);
      return runs.find(r => r.status === 'awaiting-verification')?.workstreams.find(ws => ws.agentId === 'claude-code')
        ?.attempts.find(a => a.status === 'completed')?.sessionId;
    }, project.id);
    expect(destinationSession).toBeTruthy();
    await handoffs.getByLabel('O ruta relativa del acuse JSON recibido').fill('');
    await handoffs.getByLabel('Sesión de destino de la tarea').fill(destinationSession!);
    await handoffs.locator('[data-testid^="handoff-confirm-"]').click();
    await waitForHandoff();
    await expect(handoffs).toContainText('estado dispatched');
    await expect(handoffs).toContainText(`origin:antigravity:${originSession}`);
    await expect(handoffs).toContainText(`continuation:claude-code:${destinationSession}`);

    await page.getByTestId('team-objective-input').fill('[SIMULATE_TEAM_WAIT_FOR_CANCEL] Comprobar recuperación');
    await page.getByTestId('team-propose-btn').click();
    const interrupted = page.getByTestId('team-runs-list').locator(':scope > li').filter({ hasText: 'Pendiente de tu aprobación' });
    await interrupted.locator('[data-testid^="team-launch-"]').click();
    const running = page.getByTestId('team-runs-list').locator(':scope > li').filter({ hasText: 'Equipo en ejecución' });
    await expect(running.locator('[data-testid^="team-cancel-"]')).toBeEnabled();
    await expect(running).toContainText('— Completado');
    await desktop.close();

    // 5. Reabrir Electron y verificar persistencia íntegra de F1, F2, F3, F4 y F6
    desktop = await launchDesktop();
    const page2 = await desktop.firstWindow();
    await openProjectProduction(page2, project.id, 'deliverables');
    await page2.locator('[data-testid^="deliverables-open-"]').first().click();
    await expect(page2.getByTestId('deliv-watch-list')).toContainText('data/metrics.csv · estado: cambió');
    await expect(page2.getByTestId('deliv-outcomes-list')).toContainText('Tiempo de respuesta p95 · Cumplido');
    await expect(page2.getByTestId('deliv-outcomes-list')).toContainText('Medido: 115');

    await page2.getByTestId('project-prod-tab-collaboration').click();
    await expect(page2.getByTestId('handoff-list')).toContainText('estado dispatched');
    await expect(page2.getByTestId('decisions-history-list')).toContainText('[team-report] approve');
    await expect(page2.getByTestId('team-runs-list')).toContainText('Informe aceptado');
    const recovering = page2.getByTestId('team-runs-list').locator(':scope > li').filter({ hasText: 'Trabajo incompleto' });
    await expect(recovering).toContainText('— Sin confirmar');
    await recovering.getByLabel('Comprobación del intento anterior').fill('Comprobado el cierre de la sesión sintética.');
    await recovering.getByRole('button', { name: 'Reintentar línea 1' }).click();
    const retrying = page2.getByTestId('team-runs-list').locator(':scope > li').filter({ hasText: 'Equipo en ejecución' });
    await expect(retrying).toContainText('Intentos: 2');
    await retrying.locator('[data-testid^="team-cancel-"]').click();
    // Ola UI-4: cancelar pide confirmación en un diálogo.
    await page2.getByTestId('team-cancel-confirm-submit').click();
    await expect(page2.getByTestId('team-runs-list')).toContainText('Cancelación confirmada');
  } finally {
    await desktop?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
