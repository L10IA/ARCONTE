import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { seedProjectWithResults } from './helpers/seed.ts';

// Ola 5 · Buscar en el proyecto (Ctrl+K) e Historial y decisiones, sobre una conversación sembrada.
test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;

test('Buscar en proyecto encuentra conversaciones, archivos, decisiones y mensajes, y filtra por tipo', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-records-e2e-'));
  const seed = await seedProjectWithResults(root, join(root, 'Proyecto Ola 5'));
  const desktop = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: { ...process.env, ARCONTE_DATA_DIR: root } });
  try {
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(page.locator('#acp-project')).toHaveValue(seed.projectId);

    // Ctrl+K abre la búsqueda con el foco en el campo.
    await page.keyboard.press('Control+K');
    const search = page.getByRole('region', { name: 'Buscar en el proyecto' });
    await expect(search).toBeVisible();
    const box = search.getByRole('searchbox');
    await expect(box).toBeFocused();
    const status = search.getByRole('status');
    await expect(status).toContainText('resultados');

    await box.fill('margen operativo');
    await expect(status).toHaveText(/^1 resultado/);
    await expect(search.locator('.project-record-list')).toContainText('El margen operativo subió a 18 por ciento.');

    // Sin acentos ni mayúsculas también encuentra.
    await box.fill('SUBIO');
    await expect(status).toHaveText(/^1 resultado/);
    await box.fill('');
    await search.getByRole('group', { name: 'Tipo de resultado' }).getByRole('button', { name: 'Archivos' }).click();
    await expect(search.getByRole('button', { name: 'Archivos' })).toHaveAttribute('aria-pressed', 'true');
    await expect(search.locator('.project-record-list')).toContainText('informe.md');
    await expect(search.locator('.project-record-list')).toContainText('cifras.csv');

    await search.getByRole('group', { name: 'Tipo de resultado' }).getByRole('button', { name: 'Decisiones' }).click();
    await expect(status).toHaveText(/^1 resultado/);
    await expect(search.locator('.project-record-list')).toContainText('Permiso concedido para escribir informe.md');

    // El menú de acciones del resultado se maneja con teclado y Escape devuelve el foco.
    const trigger = page.getByRole('button', { name: 'Acciones del resultado' });
    await trigger.click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Ver detalles' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Abrir conversación' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.screenshot({ path: info.outputPath('busqueda-proyecto.png'), fullPage: true });

    await page.getByRole('button', { name: 'Volver al proyecto' }).click();
    await expect(search).toHaveCount(0);

    // Historial y decisiones de la conversación activa.
    await page.getByRole('button', { name: 'Historial y decisiones' }).click();
    const history = page.getByRole('region', { name: 'Historial y decisiones' });
    await expect(history).toBeVisible();
    await history.getByRole('group', { name: 'Tipo de resultado' }).getByRole('button', { name: 'Cambios' }).click();
    await expect(history.getByRole('status')).toHaveText(/^2 resultados/);
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
