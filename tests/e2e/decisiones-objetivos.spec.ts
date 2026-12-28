import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openProjectProduction } from './helpers/routes.ts';

test('Colaboración orienta por objetivo y permite revisar alcance y roles antes de autorizar', async ({}, info) => {
  test.skip(Boolean(process.env.ARCONTE_E2E_EXECUTABLE), 'Solo con ejecutores de desarrollo simulados.');
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-coord-'));
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    const repo = join(root, 'proyecto');
    const data = join(root, 'perfil');
    await mkdir(data);
    await mkdir(repo);
    await writeFile(join(repo, 'README.md'), 'Inventario ficticio. Centro 12, Norte 9.\n');
    app = await _electron.launch({args: ['.'], env: {
      ...process.env, ARCONTE_DATA_DIR: data, ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
      ARCONTE_TEAM_TEST_EXECUTOR: '1', ARCONTE_EGM_TEST_EXECUTOR: '1',
    }});
    const page = await app.firstWindow();
    const task = await page.evaluate(async dir => {
      const project = await window.arconte.acp.createProject('Atlas', dir);
      return window.arconte.acp.createTask(project.id, 'Revisar el inventario');
    }, repo);
    await openProjectProduction(page, task.projectId, 'collaboration');
    const panel = page.getByTestId('collaboration-panel');
    for (const key of ['inbox', 'handoff', 'runs', 'team']) {
      await panel.getByTestId('coord-go-' + key).press('Enter');
      await expect(panel.locator('[data-coord="' + key + '"]')).toBeFocused();
    }
    await panel.locator('#hoff-linked').selectOption(task.id);
    await expect(panel.getByTestId('handoff-task-input')).toHaveValue(task.id);
    await panel.getByTestId('team-task-input').selectOption(task.id);
    const sources = panel.getByTestId('team-sources-input');
    await sources.fill('a,b,c,d,e,f,g,h,i');
    await expect(panel.getByTestId('team-propose-btn')).toBeDisabled();
    await sources.fill('README.md');
    await panel.getByTestId('team-propose-btn').click();
    await expect(panel.locator('.coord-roles')).toContainText('Verifica después');
    await expect(panel.locator('.coord-scopes').first()).toContainText('README.md');
    await page.setViewportSize({ width: 720, height: 800 });
    await panel.getByTestId('coord-go-runs').click();
    await expect(panel.locator('[data-coord="runs"]')).toBeInViewport();
    await page.screenshot({ path: info.outputPath('reparto.png') });
    const plan = await page.evaluate(async () => (await window.arconte.teamExecution.getSnapshot()).runs[0]!);
    expect(plan.approvedPermissions).toEqual([]);
    expect(plan.status).toBe('awaiting-plan-confirmation');
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
