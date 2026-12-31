import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openForge } from './helpers/routes.ts';

test('FORJA abre la adaptación sin proyecto, comprueba la ficha en local y separa la activación', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-forja-ficha-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: root, ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
  });
  try {
    const page = await desktop.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    await openForge(page);
    await expect(page.getByTestId('tab-forge-external')).toHaveAttribute('aria-selected', 'true');
    const panel = page.getByTestId('forge-acquisition-section');
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    const field = (id: string) => panel.locator('#forge-acq-' + id);
    await expect(panel).toBeVisible();
    await page.screenshot({ path: info.outputPath('forja-adaptar.png') });
    await button('Definir pruebas y licencia').click();
    await expect(field('name')).toBeFocused();
    await field('name').fill('Conversión CSV');
    await field('goal').fill('Exportar las filas a JSON sin modificar la tabla.');
    await field('source-kind').selectOption('archive-file');
    await expect(field('source-hint')).toContainText('no se abre');
    await field('source-kind').selectOption('local-workspace');
    await expect(field('source-hint')).toContainText('no da acceso');
    await field('location').fill('C:\\ruta-privada\\archivo');
    await button('Definir pruebas y licencia').click();
    await expect(field('location')).toBeFocused();
    await field('location').fill('Herramientas de datos');
    await field('commit').fill('revision-sintetica');
    await button('Definir pruebas y licencia').click();
    await field('example').fill('Tabla de dos filas');
    await field('crit-title').fill('Dos objetos JSON');
    await field('crit-method').fill('Comparar el contenido de las filas');
    await button('Comprobar ficha en local').click();
    await expect(field('plan')).toHaveValue(/conversion-csv/);
    await expect(field('plan')).toHaveValue(/Pendiente · Identifica la licencia/);
    await expect(button('Copiar ficha')).toBeEnabled();
    // Simula ambos resultados sin escribir en el portapapeles del equipo.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (value: string) => { document.body.dataset.copiedPlan = value; } },
      });
    });
    await button('Copiar ficha').click();
    await expect(panel.getByRole('status').filter({ hasText: 'Ficha copiada' })).toBeVisible();
    expect(await page.evaluate(() => document.body.dataset.copiedPlan)).toBe(await field('plan').inputValue());
    await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }); });
    await button('Copiar ficha').click();
    await expect(field('plan')).toBeFocused();
    await expect(field('error')).toContainText('Ctrl+C');
    await panel.getByText('Evaluación con ejecutores configurados').click();
    await expect(panel.getByTestId('forge-acq-submit')).toBeDisabled();
    await button('Atrás').click();
    await field('spdx').fill('MIT');
    await field('attribution').fill('Aviso sintético de atribución');
    await button('Comprobar ficha en local').click();
    await expect(panel.getByText('Comprobación local completada')).toBeVisible();
    await panel.getByText('Evaluación con ejecutores configurados').click();
    await expect(panel.getByText(/Los ejecutores de Node.js no están disponibles/)).toBeVisible();
    await expect(panel.getByTestId('forge-acq-submit')).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Elegir adaptador y crear paquete' })).toBeDisabled();
    const local = page.getByRole('region', { name: 'Prueba local de paquete', exact: true });
    await expect(local.getByRole('button', { name: 'Revisar paquete existente' })).toBeDisabled();
    await expect(local.getByRole('button', { name: 'Crear ejemplo CSV a JSON' })).toBeDisabled();
    await expect(local.getByRole('button', { name: 'Probar paquete revisado' })).toHaveCount(0);
    await expect(local).not.toContainText(/VirtualBox|6 GiB|45 segundos/);
    await page.setViewportSize({ width: 640, height: 800 });
    await field('plan').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('forja-ficha-640.png') });
    await button('Atrás').click();
    await button('Atrás').click();
    await expect(field('name')).toHaveValue('Conversión CSV');
    for (const width of [640, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await button('Probar paquete').click();
    await expect(page.locator('#forge-isolated-title')).toBeFocused();
    await button('Revisar catálogo').click();
    await expect(page.locator('#forge-external-title')).toBeFocused();
    await page.getByTestId('forge-tab-pdf').click();
    await expect(page.getByTestId('forge-status-pdf-composer')).toBeVisible();
    await page.getByTestId('forge-tab-image').click();
    await expect(page.getByTestId('forge-status-image-optimizer')).toBeVisible();
    expect(await page.locator('form form').count()).toBe(0);
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true });
  }
});
