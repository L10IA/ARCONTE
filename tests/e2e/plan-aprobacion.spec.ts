import { test, expect, _electron } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openForgeTab, openProjectProduction } from './helpers/routes.ts';

test('Flujos · guardar el plan y confirmarlo antes de habilitar la implementación', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-plan-local-'));
  const folder = join(root, 'proyecto');
  await mkdir(folder);
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'estado'),
      ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none' },
  });
  try {
    const page = await desktop.firstWindow();
    const by = (id: string) => page.getByTestId(id);
    await by('nav-forge').waitFor();
    await desktop.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('arconte:codex');
      ipcMain.handle('arconte:codex', (_event, method: string) => {
        if (method === 'listModels') return { models: [], catalogError: 'Prueba local sin proveedor' };
        if (method === 'snapshot') return { available: false, busy: false, runs: [], dispatches: [], hasMore: false };
        throw new Error('Sin proveedor en esta prueba local.');
      });
    });
    const projectId = await page.evaluate(async dir => {
      const project = await window.arconte.acp.createProject('Informe', dir);
      await window.arconte.policy.grantPermission({
        projectId: project.id, agentId:'antigravity', capability:'file-read', pathScope:dir,
      });
      return project.id;
    }, folder);
    await openForgeTab(page,'tab-workflows');
    await page.getByText('Crear plantilla personalizada', {exact:true}).click();
    await page.locator('#wfstudio-tpl-name').fill('Plan revisable');
    await expect(page.getByLabel('Exigir aprobación humana tras la planificación')).toBeChecked();
    await by('wfstudio-create-template-btn').click();
    await expect(by('wfstudio-notice')).toContainText('creada');
    await openProjectProduction(page,projectId,'workflows');
    await expect(by('plan-confirmation-policy')).toContainText('permite avanzar');
    const option = page.locator('#wfstudio-template option').filter({hasText:'Plan revisable'});
    await page.locator('#wfstudio-template').selectOption((await option.getAttribute('value'))!);
    await expect(by('plan-confirmation-policy')).toContainText('Debes confirmar');
    await by('wfstudio-instantiate-btn').click();
    const runs = by('wfstudio-runs-list');
    const finish = runs.locator('[data-testid^="wfstudio-complete-"][data-testid$="-plan"]');
    const start = runs.locator('[data-testid^="wfstudio-start-"][data-testid$="-impl"]');
    await expect(finish).toBeDisabled();
    const note = 'Revisar el informe sin modificar el original.';
    await runs.getByLabel(/Plan para revisión/).fill(note);
    await by('project-prod-tab-qa').click();
    await by('qa-queue-panel').waitFor();
    await by('project-prod-tab-workflows').click();
    await expect(runs.getByLabel(/Plan para revisión/)).toHaveValue(note);
    await finish.click();
    const gate = runs.getByRole('button', { name:'Confirmar plan y habilitar el siguiente paso' });
    await expect(gate).toBeVisible();
    await expect(runs).toContainText(note);
    await expect(start).toHaveCount(0);
    await page.reload();
    await openProjectProduction(page,projectId,'workflows');
    await expect(runs).toContainText(note);
    await expect(start).toHaveCount(0);
    await gate.click();
    await expect(start).toBeEnabled();
    await expect(runs).toContainText('Plan confirmado');
    await expect(gate).toHaveCount(0);
  } finally {
    await desktop.close();
    await rm(root, { recursive:true, force:true, maxRetries:4, retryDelay:100 });
  }
});
