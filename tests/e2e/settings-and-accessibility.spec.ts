import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openSettings, type SettingsCategory } from './helpers/routes.ts';

// Ola 5 · Configuración con sus 7 categorías, conexiones por API sin llaves preconfiguradas,
// la categoría «Equipo» y los atajos de accesibilidad básicos (salto al contenido y vista estrecha).
test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;

const CATEGORIES: ReadonlyArray<{ id: SettingsCategory; marker: string }> = [
  { id: 'appearance-a11y', marker: 'Aspecto' },
  { id: 'models', marker: 'Modelo' },
  { id: 'privacy-security', marker: 'Permisos' },
  { id: 'backups-data', marker: 'Copias de seguridad verificadas' },
  { id: 'bar-shortcuts', marker: 'Ctrl + Shift + A' },
  { id: 'integrations', marker: 'Conexiones por API' },
  { id: 'team', marker: 'Equipo base' },
];

test('Configuración: 7 categorías navegables, conexiones por API del usuario y plantillas de equipo', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-settings-e2e-'));
  const desktop = await _electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'state'), ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
  });
  try {
    const page = await desktop.firstWindow();

    // ARCONTE no trae conexiones ni llaves preconfiguradas.
    const initial = await page.evaluate(() => window.arconte.apiConnections.getSnapshot());
    expect(initial.connections).toEqual([]);

    for (const { id, marker } of CATEGORIES) {
      await openSettings(page, id);
      await expect(page.locator('.settings-detail')).toContainText(marker);
    }

    // Integraciones → Conexiones por API: el destino se dice con claridad y nunca se muestra una llave.
    await page.evaluate(async () => {
      await window.arconte.apiConnections.create({ label: 'NIM de prueba', preset: 'nvidia-nim', baseUrl: 'https://integrate.api.nvidia.com/v1' });
      await window.arconte.apiConnections.create({ label: 'Servidor local', preset: 'local', baseUrl: 'http://127.0.0.1:11434/v1' });
    });
    await openSettings(page, 'team');
    await openSettings(page, 'integrations');
    const panel = page.getByTestId('api-connections-panel');
    await expect(panel.getByTestId('api-connection')).toHaveCount(2);
    await expect(panel).toContainText('Los datos salen a integrate.api.nvidia.com');
    await expect(panel).toContainText('Los datos no salen del equipo');
    await expect(panel.getByTestId('api-connections-billing')).toBeVisible();
    await expect(panel.locator('input[type="password"]').first()).toHaveValue('');
    expect(await panel.innerText()).not.toMatch(/nvapi-|sk-or-v1-/);

    // Configuración → Equipo: «Equipo base» de fábrica en solo lectura, con su organigrama en texto.
    await page.getByTestId('settings-nav-team').click();
    const templates = page.getByTestId('team-templates-panel');
    await expect(templates).toContainText('Equipo base');
    await expect(page.getByTestId('team-organigram').first()).toContainText('Orquesta:');
    await expect(page.getByTestId('team-organigram').first()).toContainText('Verifica:');
    await page.screenshot({ path: info.outputPath('settings-team.png'), fullPage: true });

    // Salto al contenido con teclado.
    const skip = page.getByRole('link', { name: 'Ir al contenido' });
    await skip.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#contenido')).toBeFocused();

    // Vista estrecha: la navegación se vuelve un selector nativo y no hay desplazamiento horizontal.
    await page.setViewportSize({ width: 640, height: 800 });
    const mobileNav = page.getByTestId('settings-category-select');
    await expect(mobileNav).toBeVisible();
    await mobileNav.selectOption('integrations');
    await expect(page.getByTestId('api-connections-panel')).toBeVisible();
    await mobileNav.selectOption('team');
    await expect(page.getByTestId('team-templates-panel')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('settings-640.png'), fullPage: true });
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
