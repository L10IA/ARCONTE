import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openProjectProduction } from './helpers/routes.ts';

test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;

function electronEnv(dataDir: string) {
  return {
    ...process.env,
    ARCONTE_DATA_DIR: dataDir,
    ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
    ARCONTE_CODEX_MEMORY_ROOT: 'none',
    ARCONTE_EGM_TEST_EXECUTOR: '1',
  };
}

test('EGM preinstalado en Electron: reparto de fábrica, entregables, roles invertidos y persistencia al reabrir', async () => {
  test.skip(
    Boolean(executablePath),
    'El doble de pruebas EGM está bloqueado en compilaciones empaquetadas.',
  );
  const root = await mkdtemp(join(tmpdir(), 'arconte-egm-e2e-'));
  const dataDir = join(root, 'state');
  const workDir = join(root, 'repo-egm-e2e');
  const outsideDir = join(root, 'outside');
  await mkdir(dataDir, { recursive: true });
  await mkdir(workDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });

  await writeFile(
    join(workDir, 'README.md'),
    '# Repo EGM E2E\nEspecificación base para revisión independiente.\n',
    'utf8',
  );

  const launchDesktop = async () => {
    const app = await _electron.launch({
      executablePath,
      args: executablePath ? [] : ['.'],
      env: electronEnv(dataDir),
    });
    try {
      // Esperar al registro del IPC de Main. El doble de ejecución no cubre el catálogo.
      const window = await app.firstWindow({ timeout: 25_000 });
      await window.getByTestId('nav-direct-chat').waitFor();
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('arconte:codex');
        ipcMain.handle('arconte:codex', (_event, method) => {
          if (method === 'snapshot') return { runs: [], available: false, busy: false, dispatches: [] };
          if (method === 'listModels') return { models: [{ id: 'gpt-6.2-astra', model: 'gpt-6.2-astra' }], catalogError: null };
          throw new Error('Consulta a Codex fuera de la prueba de revisión.');
        });
      });
      return app;
    } catch (error) {
      await app.close();
      throw error;
    }
  };

  let desktop = await launchDesktop();
  try {
    const page = await desktop.firstWindow();

    const ipcCheck = await page.evaluate(
      async ({ dir, extDir }) => {
        const project = await window.arconte.acp.createProject('Proyecto-EGM', dir);
        const snap = await window.arconte.workflowStudio.getSnapshot();
        let rejectedRoot = false;
        try {
          await window.arconte.workflowStudio.runEgmWorkflow({
            projectId: project.id,
            objective: 'No permitir projectRoot inyectado',
            // @ts-expect-error prueba de rechazo IPC de projectRoot externo
            projectRoot: extDir,
          });
        } catch (err) {
          rejectedRoot = String(err).includes('unsafe-project-root');
        }
        return {
          projectId: project.id,
          egmVersion: snap.egmPack.version,
          egmLicense: snap.egmPack.license,
          hasBuiltinEgmTemplate: snap.templates.some(t => t.id === 'builtin-egm-design-review'),
          rejectedRoot,
        };
      },
      { dir: workDir, extDir: outsideDir },
    );

    expect(ipcCheck.egmVersion).toBe('0.1.1');
    expect(ipcCheck.egmLicense).toBe('Apache-2.0');
    expect(ipcCheck.hasBuiltinEgmTemplate).toBe(true);
    expect(ipcCheck.rejectedRoot).toBe(true);

    // Ola UI-4: la tarjeta de revisión de diseño vive en Proyectos → «Producción y calidad» → Flujos.
    await openProjectProduction(page, ipcCheck.projectId, 'workflows');
    await expect(page.getByTestId('egm-project-select-fixed')).toContainText('Proyecto-EGM');
    await expect(page.getByTestId('egm-workflow-card')).toBeVisible();
    await expect(page.getByTestId('egm-workflow-card')).toContainText('v0.1.1 · Apache-2.0');

    // Reparto de fábrica por defecto
    await expect(page.getByTestId('egm-stage-agent-draft')).toHaveValue('claude-code');
    await expect(page.getByTestId('egm-stage-model-draft')).toHaveValue('claude-opus-5-5');
    await expect(page.getByTestId('egm-stage-agent-review')).toHaveValue('codex');
    await expect(page.getByTestId('egm-stage-model-review')).toHaveValue('gpt-6.2-astra');

    // Autorización explícita desde la UI (PolicyBroker M3: lectura, CLI y red)
    await page.getByTestId('egm-grant-perms-btn').click();
    await expect(page.getByTestId('wfstudio-notice')).toContainText('Permisos de ejecución');

    // Ejecución con reparto de fábrica
    await page.getByTestId('egm-objective-input').fill('Diseñar flujo EGM nativo sin editar código.');
    await page.getByTestId('egm-source-files-input').fill('README.md');
    await page.getByTestId('egm-run-btn').click();

    await expect(page.getByTestId('egm-runs-list')).toContainText('awaiting-approval');
    await expect(page.getByTestId('egm-runs-list')).toContainText('Sesión: new-isolated');
    await expect(page.getByTestId('egm-runs-list')).toContainText('Sesión: reused-author');
    await expect(page.getByTestId('egm-runs-list')).toContainText('01-borrador.md');
    await expect(page.getByTestId('egm-runs-list')).toContainText('02-informe-revision.md');
    await expect(page.getByTestId('egm-runs-list')).toContainText('03-propuesta-ajustes.md');
    await expect(page.getByTestId('egm-runs-list')).toContainText('Contexto recibido: fuentes+borrador');
    await expect(page.getByTestId('egm-runs-list')).toContainText('Contexto recibido: borrador+informe');

    // La corrida DAG vinculada está bloqueada para botones manuales
    await expect(page.getByTestId('wfstudio-runs-list')).toContainText('Gestionado desde tarjeta de revisión');
    await expect(
      page.locator(
        '[data-testid^="wfstudio-start-"], [data-testid^="wfstudio-complete-"], [data-testid^="wfstudio-gate-"]',
      ),
    ).toHaveCount(0);

    // Aprobación y creación de flujo de implementación posterior con ejecutor elegido
    await page.locator('[data-testid^="egm-approve-"]').first().click();
    await expect(page.getByTestId('egm-runs-list')).toContainText('completed (approved)');
    await page.locator('[data-testid^="egm-impl-executor-"]').first().selectOption('codex');
    await page.locator('[data-testid^="egm-launch-impl-"]').first().click();
    await expect(page.locator('[data-testid^="egm-impl-linked-"]').first()).toBeVisible();
    await expect(page.getByTestId('wfstudio-runs-list')).toContainText('Implementación EGM:');
    await expect(page.getByTestId('wfstudio-runs-list')).toContainText('codex');

    // Verificar los 3 entregables en el panel Entregables
    await page.getByTestId('project-prod-tab-deliverables').click();
    await expect(page.getByTestId('deliverables-list')).toContainText('01-borrador.md');
    await expect(page.getByTestId('deliverables-list')).toContainText('02-informe-revision.md');
    await expect(page.getByTestId('deliverables-list')).toContainText('03-propuesta-ajustes.md');

    // Volver a Flujos, invertir roles, cambiar instrucciones por etapa y probar rechazo explícito
    await page.getByTestId('project-prod-tab-workflows').click();
    await page.getByTestId('egm-swap-roles-btn').click();
    await expect(page.getByTestId('egm-stage-agent-draft')).toHaveValue('codex');
    await expect(page.getByTestId('egm-stage-agent-review')).toHaveValue('claude-code');

    await page.getByTestId('egm-stage-instructions-draft').fill('INST-ETAPA-1-INVERTIDA');
    await page.getByTestId('egm-stage-instructions-review').fill('INST-ETAPA-2-INVERTIDA');
    await page.getByTestId('egm-stage-instructions-propose-adjustments').fill('INST-ETAPA-3-INVERTIDA');
    await page.getByTestId('egm-save-config-btn').click();
    await expect(page.getByTestId('wfstudio-notice')).toContainText('Configuración de revisión del proyecto guardada');

    await page.getByTestId('egm-objective-input').fill('Ejecución con roles invertidos e instrucciones propias.');
    await page.getByTestId('egm-run-btn').click();
    await expect(page.getByTestId('egm-runs-list')).toContainText('INST-ETAPA-1-INVERTIDA');
    await expect(page.getByTestId('egm-runs-list')).toContainText('INST-ETAPA-2-INVERTIDA');
    await expect(page.getByTestId('egm-runs-list')).toContainText('INST-ETAPA-3-INVERTIDA');

    await page.locator('[data-testid^="egm-reject-"]').first().click();
    await expect(page.getByTestId('egm-runs-list')).toContainText('rejected (rejected)');

    // Simular un fallo, comprobar que Antigravity está habilitado y cambiar a otro proveedor compatible.
    await page.getByTestId('egm-stage-instructions-review').fill('INST-FAIL [SIMULATE_REVIEW_FAIL]');
    await page.getByTestId('egm-objective-input').fill('Ejecución con fallo controlado en etapa 2.');
    await page.getByTestId('egm-run-btn').click();
    await expect(page.getByTestId('wfstudio-error')).toContainText('review');
    await expect(page.getByTestId('egm-runs-list')).toContainText('partial-failed');

    await expect(page.getByTestId('egm-stage-agent-review').locator('option[value="antigravity"]')).toBeEnabled();
    await page.getByTestId('egm-stage-agent-review').selectOption('kimi');
    await page.getByTestId('egm-stage-model-review').selectOption('omniroute/cfp/moonshotai/kimi-k2.7-code');
    await page.getByTestId('egm-stage-instructions-review').fill('INST-ETAPA-2-INVERTIDA');
    await page.getByTestId('egm-grant-perms-btn').click();
    await expect(page.getByTestId('wfstudio-notice')).toContainText('Permisos de ejecución');

    await page.locator('[data-testid^="egm-retry-"]').first().click();
    await expect(page.getByTestId('wfstudio-notice')).toContainText('Reintento completado');
    await expect(page.getByTestId('egm-runs-list')).toContainText('kimi/omniroute/cfp/moonshotai/kimi-k2.7-code');
    await expect(page.getByTestId('egm-runs-list')).toContainText('INST-ETAPA-2-INVERTIDA');

    // Probar toggle de terminar tras revisión
    await page.getByTestId('egm-stop-after-review-toggle').check();
    await page.getByTestId('egm-objective-input').fill('Solo borrador e informe tras toggle.');
    await page.getByTestId('egm-run-btn').click();
    await expect(page.getByTestId('egm-runs-list')).toContainText('skipped');

    // Restaurar configuración invertida (codex / claude-code) con todas las etapas activas y guardarla
    await page.getByTestId('egm-stop-after-review-toggle').uncheck();
    await page.getByTestId('egm-stage-agent-review').selectOption('claude-code');
    await page.getByTestId('egm-stage-instructions-review').fill('INST-ETAPA-2-INVERTIDA');
    await page.getByTestId('egm-save-config-btn').click();
    await expect(page.getByTestId('wfstudio-notice')).toContainText('Configuración de revisión del proyecto guardada');

    await desktop.close();

    // Reabrir Electron y comprobar persistencia de configuración invertida, instrucciones y entregables
    desktop = await launchDesktop();
    const page2 = await desktop.firstWindow();
    await openProjectProduction(page2, ipcCheck.projectId, 'workflows');
    await expect(page2.getByTestId('egm-stage-agent-draft')).toHaveValue('codex');
    await expect(page2.getByTestId('egm-stage-agent-review')).toHaveValue('claude-code');
    await expect(page2.getByTestId('egm-stage-instructions-draft')).toHaveValue('INST-ETAPA-1-INVERTIDA');
    await expect(page2.getByTestId('egm-stage-instructions-review')).toHaveValue('INST-ETAPA-2-INVERTIDA');
    await expect(page2.getByTestId('egm-stage-instructions-propose-adjustments')).toHaveValue('INST-ETAPA-3-INVERTIDA');
    await expect(page2.getByTestId('egm-runs-list')).toContainText('completed (approved)');

    await page2.getByTestId('project-prod-tab-deliverables').click();
    await expect(page2.getByTestId('deliverables-list')).toContainText('01-borrador.md');
    await expect(page2.getByTestId('deliverables-list')).toContainText('02-informe-revision.md');
    await expect(page2.getByTestId('deliverables-list')).toContainText('03-propuesta-ajustes.md');

    // Configuración con Antigravity en etapa aislada: persiste el modelo y mantiene habilitados los controles.
    await page2.evaluate(async projectId => {
      const studio = window.arconte.workflowStudio;
      const config = (await studio.getSnapshot()).egmConfigs[projectId]!;
      await studio.saveEgmConfig({ projectId, standardId: config.standardId, personas: config.personas,
        stages: config.stages.map(s => s.id === 'review' ? { ...s, agentId: 'antigravity', model: 'gemini-helium-high' } : s) });
    }, ipcCheck.projectId);
    await desktop.close();
    desktop = await launchDesktop();
    const legacy = await desktop.firstWindow();
    await openProjectProduction(legacy, ipcCheck.projectId, 'workflows');
    await expect(legacy.getByTestId('egm-stage-agent-review')).toHaveValue('antigravity');
    await expect(legacy.getByTestId('egm-stage-model-review')).toHaveValue('gemini-helium-high');
    await legacy.getByTestId('egm-objective-input').fill('Revisar la configuración recuperada.');
    await expect(legacy.getByTestId('egm-grant-perms-btn')).toBeEnabled();
    await expect(legacy.getByTestId('egm-run-btn')).toBeEnabled();
    await expect(legacy.getByTestId('egm-stage-instructions-review')).toHaveValue('INST-ETAPA-2-INVERTIDA');
  } finally {
    await desktop.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
