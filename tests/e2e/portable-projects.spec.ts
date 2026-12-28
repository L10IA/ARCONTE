import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { openSettings } from './helpers/routes.ts';

test('portable projects keep distinct origins, require a choice and bound long lists', async ({}, info) => {
  test.skip(!!process.env.ARCONTE_E2E_EXECUTABLE, 'Uses a synthetic Hub list in a temporary development profile');
  const dir = await mkdtemp(join(tmpdir(), 'arconte-export-selection-'));
  let desktop: ElectronApplication | undefined;
  try {
    const folder = join(dir, 'Revista');
    await mkdir(folder);
    desktop = await _electron.launch({ args: ['.'], env: {
      ...process.env, ARCONTE_DATA_DIR: join(dir, 'data'),
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none',
      ARCONTE_OPENCODE_MEMORY_ROOT: 'none', ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none',
    } });
    const page = await desktop.firstWindow();
    await expect(page.getByTestId('nav-settings')).toBeVisible();
    const hub = await page.evaluate(async root => {
      await window.arconte.acp.createProject('Revista', root);
      await window.arconte.organization.create({ kind: 'project', name: 'Archivo' });
      return window.arconte.arconteHub.getSnapshot();
    }, folder);
    expect(hub.knownProjects.find(p => p.name === 'Revista')?.registry).toBe('workspace');
    expect(hub.knownProjects.find(p => p.name === 'Archivo')?.registry).toBe('organization');
    const original = hub.knownProjects.find(p => p.name === 'Revista')!;
    hub.knownProjects.push({ ...original, registry: 'organization', id: 'duplicado' });
    hub.knownProjects.push(...Array.from({ length: 300 }, (_, i) => ({
      id: 'item-' + i, name: 'Maqueta ' + i, registry: 'workspace' as const, root: join(dir, 'Carpeta ' + i),
    })));
    await desktop.evaluate(({ ipcMain }, snapshot) => {
      ipcMain.removeHandler('arconte:arconte-hub');
      ipcMain.handle('arconte:arconte-hub', () => snapshot);
    }, hub);
    await page.setViewportSize({ width: 1280, height: 820 });
    await openSettings(page, 'backups-data');
    const picker = page.getByRole('group', { name: 'Origen del paquete' });
    const choose = page.getByTestId('portable-project-select');
    const query = picker.getByRole('searchbox');
    await expect(choose).toHaveValue('');
    await expect(choose.locator('option')).toHaveCount(11);
    await expect(page.getByTestId('portable-export-btn')).toBeDisabled();
    await picker.getByRole('button', { name: 'Siguiente', exact: true }).click();
    await expect(picker).toContainText('11–20');
    await query.fill('REVISTA');
    await expect(choose.locator('optgroup option')).toHaveCount(2);
    await choose.selectOption(original.id);
    await expect(picker).toContainText('Revista · Proyectos');
    await expect(page.locator('#portable-output-path')).toHaveValue(folder + '/arconte-portable.json');
    await picker.screenshot({ path: info.outputPath('export-selection.png') });
    await page.getByTestId('portable-export-passphrase').fill('frase de prueba temporal');
    await expect(page.getByTestId('portable-export-btn')).toBeDisabled();
    await choose.selectOption('duplicado');
    await expect(page.getByTestId('portable-export-passphrase')).toHaveValue('');
    await expect(picker).toContainText('Revista · Organización');
    await query.fill('Archivo');
    await expect(choose).toHaveValue('');
    await choose.selectOption(hub.knownProjects.find(p => p.name === 'Archivo')!.id);
    await expect(page.locator('#portable-output-path')).toHaveValue('');
    await expect(page.getByTestId('portable-export-btn')).toBeDisabled();
    await query.fill('carpeta 237');
    await expect(choose.locator('option')).toHaveCount(2);
    await choose.selectOption('item-237');
    await page.setViewportSize({ width: 720, height: 900 });
    expect(await picker.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await picker.screenshot({ path: info.outputPath('export-selection-narrow.png') });
    const source = picker.getByRole('combobox', { name: 'Registro', exact: true });
    await expect(source).toBeEnabled();
    await source.selectOption('organization');
    await expect(choose).toBeDisabled();
    await expect(choose).toHaveValue('');
    await source.selectOption('workspace');
    await expect(choose).toBeEnabled();
    await choose.selectOption('item-237');
    await desktop.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('arconte:arconte-hub');
      ipcMain.handle('arconte:arconte-hub', () => ({ knownProjects: [] }));
    });
    await expect(page.getByTestId('portable-export-btn')).toBeEnabled();
    await page.getByTestId('portable-export-btn').click();
    await expect(page.getByText(/El proyecto cambió antes de exportar/)).toBeVisible();
    await expect(choose).toHaveValue('');
    await expect(page.locator('#portable-output-path')).toHaveValue('');
  } finally {
    await desktop?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
