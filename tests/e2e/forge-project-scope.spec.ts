import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';
import { openForge } from './helpers/routes.ts';

test('FORJA separa las fichas, las rutas y las autorizaciones de cada proyecto', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-forja-contexto-'));
  let desktop: ElectronApplication | undefined;
  try {
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    desktop = await _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'perfil'),
        ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
    });
    const page = await desktop.firstWindow();
    await page.setViewportSize({ width: 1400, height: 940 });
    await page.getByTestId('nav-forge').waitFor();
    const projects: string[] = [];
    for (const name of ['Costa', 'Sierra']) {
      const path = join(root, name);
      await mkdir(path);
      projects.push(await page.evaluate(async p => (await window.arconte.acp.createProject(p.name, p.path)).id, { name, path }));
    }
    await openForge(page);
    const project = page.locator('#forge-isolated-project');
    const panel = page.getByTestId('forge-acquisition-section');
    const field = (id: string) => panel.locator('#forge-acq-' + id);
    const next = panel.getByRole('button', { name: 'Definir pruebas y licencia' });
    await project.selectOption(projects[0]!);
    await field('name').fill('Conversor Costa');
    await field('goal').fill('Procesar tablas de Costa');
    await field('location').fill('Biblioteca Costa');
    await field('commit').fill('entrega-1');
    await next.click();
    await field('example').fill('Ejemplo Costa');
    await field('compat').check();
    await field('compatibility').fill('Comprobación solo para la entrega uno');
    const includeInput = page.getByLabel('Usar un archivo de entrada', { exact: true });
    await expect(includeInput).toBeDisabled();
    await page.getByTestId('forge-tab-pdf').click();
    const inputs = page.locator('#forge-pdf-inputs');
    await inputs.fill(join(root, 'Costa', 'tabla.pdf'));
    await page.getByTestId('forge-tab-image').click();
    await page.getByTestId('forge-btn-sandbox-image-optimizer').click();
    await expect(page.getByTestId('forge-status-image-optimizer')).toHaveText(/Pruebas locales superadas/);
    await page.getByTestId('forge-btn-approve-image-optimizer').click();
    await expect(page.getByTestId('forge-status-image-optimizer')).toHaveText('Activa');
    const image = page.locator('#forge-img-input');
    const png = join(root, 'Costa', 'imagen.png');
    await writeFile(png, createSolidPngBuffer(40, 20, [20, 120, 190, 128]));
    await image.fill(png);
    await page.getByTestId('forge-img-preview-btn').click();
    await expect(page.getByTestId('forge-img-compare')).toContainText('40×20 px');
    await project.selectOption(projects[1]!);
    await expect(image).toHaveValue('');
    await expect(page.getByTestId('forge-img-compare')).toHaveCount(0);
    await page.getByTestId('forge-tab-pdf').click();
    await expect(inputs).toHaveValue('');
    await page.getByTestId('tab-forge-external').click();
    await expect(field('name')).toBeVisible();
    await expect(field('name')).toHaveValue('');
    await expect(field('example')).toHaveValue('');
    await expect(field('compat')).not.toBeChecked();
    await expect(includeInput).not.toBeChecked();
    await field('name').fill('Conversor Sierra');
    const chat = panel.locator('.studio-chat');
    await chat.getByRole('button', { name: 'Chat de FORJA' }).click();
    const disclosure = chat.locator('details').filter({ hasText: 'Revisar lo que se enviará' });
    await disclosure.locator('summary').click();
    await expect(disclosure).toContainText('Conversor Sierra');
    await expect(disclosure).not.toContainText('Costa');
    await project.selectOption(projects[0]!);
    await expect(field('example')).toHaveValue('Ejemplo Costa');
    await expect(field('compat')).toBeChecked();
    await expect(includeInput).not.toBeChecked();
    await panel.getByRole('button', { name: 'Atrás', exact: true }).click();
    await expect(field('goal')).toHaveValue('Procesar tablas de Costa');
    for (const [id, value] of [['commit', 'entrega-2'], ['author', 'Nuevo equipo'], ['location', 'Otra biblioteca']] as const) {
      await field(id).fill(value);
      await next.click();
      await expect(field('compat')).not.toBeChecked();
      await field('compat').check();
      await expect(field('compatibility')).toHaveValue('');
      await field('compatibility').fill('Comprobación para la entrega actual');
      await panel.getByRole('button', { name: 'Atrás', exact: true }).click();
    }
    await field('source-kind').selectOption('local-workspace');
    await next.click();
    await expect(field('compat')).not.toBeChecked();
    await page.getByTestId('forge-tab-pdf').click();
    await expect(inputs).toHaveValue(join(root, 'Costa', 'tabla.pdf'));
    await project.selectOption(projects[1]!);
    await page.getByTestId('tab-forge-external').click();
    await expect(field('name')).toHaveValue('Conversor Sierra');
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
