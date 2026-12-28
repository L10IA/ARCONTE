import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';

test('Los ajustes se buscan por objetivo y la memoria explica su alcance sin importar nada', async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-ajustes-'));
  let app: ElectronApplication | undefined;
  try {
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    app = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'state'), ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' } });
    const page = await app.firstWindow();
    await page.getByTestId('nav-settings').click();
    const finder = page.getByRole('search', { name: 'Ajustes de ARCONTE' });
    const query = finder.getByLabel('Buscar ajustes');
    const contrast = page.getByTestId('settings-contrast-select');
    const original = await contrast.inputValue();
    await query.fill('agente inicial');
    await expect(finder.getByRole('button', { name: /Cliente inicial de Proyectos/ })).toBeVisible();
    await expect(page.getByTestId('settings-nav-appearance-a11y')).toHaveAttribute('aria-current', 'true');
    await query.fill('ajuste-inexistente');
    await expect(finder).toContainText('Sin coincidencias');
    await finder.getByRole('button', { name: 'Limpiar' }).click();
    await expect(query).toBeFocused();
    await query.fill('lectura');
    await query.press('Escape');
    await expect(query).toHaveValue('');
    await query.fill('contraste');
    await query.press('Enter');
    await expect(contrast).toBeFocused();
    await expect(contrast).toBeInViewport();
    await expect(contrast).toHaveValue(original);
    await query.fill('atajos de teclado');
    await finder.getByRole('button', { name: /Atajos de teclado/ }).click();
    await expect(page.locator('#settings-keys')).toBeFocused();
    await expect(page.locator('#settings-keys')).toBeInViewport();
    await page.setViewportSize({ width: 640, height: 780 });
    await query.fill('guia primeros pasos');
    await query.press('Enter');
    await expect(page.getByTestId('settings-onboarding-toggle')).toBeFocused();
    await expect(page.getByTestId('settings-category-select')).toHaveValue('appearance-a11y');
    await query.fill('permisos');
    await expect(finder.getByRole('button', { name: /Consultar y revocar permisos/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('buscar-640.png') });
    await query.press('Escape');
    await page.setViewportSize({ width: 1340, height: 850 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath('ajustes.png') });
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    const memory = page.getByTestId('context-memory-panel');
    await memory.getByText('¿Qué se importa y dónde se busca?').click();
    await expect(memory).toContainText('El selector de proyecto limita el resumen y la búsqueda');
    await memory.getByRole('button', { name: 'Ir a la búsqueda' }).press('Enter');
    await expect(memory.locator('#memory-search-input')).toBeFocused();
    await expect(memory.locator('#memory-search-scope')).toContainText('Todos los proyectos');
    await expect(memory.getByTestId('memory-totals')).toContainText('0 conversaciones');
    await expect(memory.getByTestId('memory-import-receipt')).toHaveCount(0);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
