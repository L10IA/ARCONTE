import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { openForge } from './helpers/routes.ts';

test('Guía de FORJA separa el ejemplo de la ficha, valida el avance y conserva las otras pestañas', async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-guia-forja-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  let desktop: ElectronApplication | undefined;
  try {
    const folder = join(root, 'proyecto');
    await mkdir(folder);
    desktop = await _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'state'),
        ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
    });
    const page = await desktop.firstWindow();
    await page.setViewportSize({ width: 1280, height: 920 });
    const nav = page.getByTestId('nav-forge');
    await nav.waitFor();
    const project = await page.evaluate(async path =>
      (await window.arconte.acp.createProject('Proyecto de práctica', path)).id, folder);
    const state = () => page.evaluate(async () => ({
      requests: (await window.arconte.forgeAcquisition.getSnapshot()).acquisitions,
      audit: (await window.arconte.forge.getSnapshot()).auditLog,
    }));
    const initial = await state();
    await openForge(page);
    const guide = page.getByTestId('guide-forge');
    const action = guide.getByTestId('guide-action');
    const next = guide.getByTestId('guide-next');
    const sheet = page.getByTestId('forge-acquisition-section');
    const field = (id: string) => sheet.locator('#forge-acq-' + id);
    const selector = page.locator('#forge-isolated-project');
    const example = sheet.getByTestId('forge-toggle-example');

    // La guía se puede cerrar y reabrir sin abandonar la pestaña actual.
    await expect(guide.getByTestId('guide-start')).toBeEnabled();
    await guide.getByTestId('guide-skip').click();
    await expect(guide).toBeHidden();
    const workflows = page.getByTestId('tab-workflows');
    await workflows.click();
    await page.getByText('Crear plantilla personalizada', {exact:true}).click();
    const template = page.locator('#wfstudio-tpl-name');
    await template.fill('Propuesta sin terminar');
    await page.getByTestId('contextual-help-toggle').click();
    await page.getByTestId('help-product-guide').click();
    await expect(action).toBeVisible();
    await expect(workflows).toHaveAttribute('aria-selected', 'true');
    await expect(next).toBeDisabled();
    await action.click();
    await expect(sheet.getByTestId('forge-practice')).toBeVisible();
    await expect(selector).toHaveValue('');
    await expect(field('name')).toHaveValue('Conversor de CSV a JSON');
    await expect(sheet.locator('.studio-chat')).toHaveCount(0);
    await workflows.click();
    await expect(template).toHaveValue('Propuesta sin terminar');
    await page.getByTestId('tab-forge-external').click();

    // Una acción guiada atraviesa la misma validación que el formulario normal.
    await next.click();
    await field('goal').fill('');
    await action.click();
    await expect(field('goal')).toBeFocused();
    await expect(field('goal')).toHaveAttribute('aria-invalid', 'true');
    await expect(next).toBeDisabled();
    await field('goal').fill('Conservar la tabla original de prueba');
    await action.click();
    await expect(field('example')).toHaveValue(/tres filas/);
    await expect(field('crit-title')).toHaveValue(/Tres objetos JSON/);
    await expect(field('spdx')).toHaveValue('');
    await expect(field('compat')).not.toBeChecked();
    await expect(field('compat')).toBeDisabled();
    await next.click();
    await guide.getByTestId('guide-pause').click();
    await page.getByTestId('nav-lienzo').click();
    await nav.click();
    await guide.getByTestId('guide-resume').click();
    await expect(action).toHaveText('Comprobar ficha en local');
    await action.click();
    await expect(field('plan')).toHaveValue(/Conservar la tabla original de prueba/);
    await expect(field('plan')).toHaveValue(/Pendiente · Identifica la licencia/);
    await expect(sheet.getByRole('button', { name: 'Copiar ficha', exact: true })).toBeEnabled();
    await expect(sheet.getByTestId('forge-acq-submit')).toHaveCount(0);
    await next.click();
    await action.click();
    await expect(field('review')).toBeFocused();
    await expect(next).toHaveText('Ya lo comprobé');
    await page.setViewportSize({ width: 640, height: 820 });
    await guide.scrollIntoViewIfNeeded();
    expect(await guide.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('guia-forja-resultado.png'), scale: 'css' });
    await next.click();
    await guide.getByTestId('guide-repeat').click();

    // Retomar no sustituye una ficha en curso. Las ediciones del ejemplo también se conservan.
    await example.click();
    await expect(field('name')).toHaveValue('');
    await field('name').fill('Trabajo pendiente del equipo');
    await expect(action).toHaveText('Retomar mi ficha');
    await action.click();
    await expect(field('name')).toHaveValue('Trabajo pendiente del equipo');
    await example.click();
    await expect(field('plan')).toHaveValue(/Conservar la tabla original de prueba/);
    await example.click();
    await expect(field('name')).toHaveValue('Trabajo pendiente del equipo');
    await selector.selectOption(project);
    await expect(field('name')).toHaveValue('');
    await expect(sheet.getByTestId('forge-practice')).toHaveCount(0);
    await selector.selectOption('');
    await expect(field('name')).toHaveValue('Trabajo pendiente del equipo');
    await guide.getByTestId('guide-resume').click();
    await next.click();
    await guide.getByTestId('guide-pause').click();

    // Se persiste únicamente el avance. Al reiniciar falta la ficha temporal.
    await page.reload();
    await openForge(page);
    await guide.getByTestId('guide-resume').click();
    await expect(guide.getByRole('heading')).toHaveText('Elige una ficha de adaptación');
    await expect(next).toBeDisabled();
    await expect(field('name')).toHaveValue('');
    expect(await state()).toEqual(initial);
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
