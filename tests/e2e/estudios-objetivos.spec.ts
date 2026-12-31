import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { openLienzo } from './helpers/lienzo.ts';
import { openForge } from './helpers/routes.ts';

test('FORJA y LIENZO orientan por objetivo sin enviar instrucciones ni crear al navegar', async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-estudios-objetivos-'));
  const folder = join(root, 'Atlas');
  await mkdir(folder);
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  let desktop: ElectronApplication | undefined;
  try {
    desktop = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'state'),
        ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none' } });
    const page = await desktop.firstWindow();
    await page.getByTestId('nav-forge').waitFor();
    await desktop.evaluate(({ ipcMain }) => {
      const calls: string[] = [];
      (globalThis as typeof globalThis & { studioCalls: string[] }).studioCalls = calls;
      for (const channel of ['arconte:codex', 'arconte:cli-agent']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, method: string) => {
          calls.push(channel + '.' + method);
          throw new Error('La navegación no debe iniciar un agente.');
        });
      }
    });
    const project = await page.evaluate(dir => window.arconte.acp.createProject('Atlas', dir), folder);
    const tools = async (id: 'forge' | 'lienzo') => {
      const toggle = page.getByTestId(id + '-goals');
      await expect(toggle).toBeVisible();
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      return toggle;
    };
    await page.setViewportSize({ width: 1340, height: 900 });
    await openForge(page);
    const forge = await tools('forge');
    await page.getByTestId('forge-goal-pdf').press('Escape');
    await expect(forge).toBeFocused();
    await expect(forge).toHaveAttribute('aria-expanded', 'false');
    await forge.press('Enter');
    await page.screenshot({ path: info.outputPath('forja-objetivos.png') });
    await page.getByTestId('forge-goal-pdf').press('Enter');
    await expect(page.getByTestId('forge-tab-pdf')).toBeFocused();
    const draft = join(folder, 'propuesta.pdf');
    await page.locator('#forge-pdf-inputs').fill(draft);
    await tools('forge');
    await page.getByTestId('forge-goal-image').click();
    await expect(page.getByTestId('forge-tab-image')).toHaveAttribute('aria-selected', 'true');
    await tools('forge');
    await page.getByTestId('forge-goal-resume-pdf').click();
    await expect(page.locator('#forge-pdf-inputs')).toHaveValue(draft);

    await openLienzo(page, '1.0');
    const name = page.locator('#lienzo-new-name');
    await expect(name).toBeVisible();
    await tools('lienzo');
    await page.screenshot({ path: info.outputPath('lienzo-objetivos.png') });
    await page.getByTestId('lienzo-goal-video').press('Enter');
    await expect(name).toBeFocused();
    await expect(page.locator('#lienzo-mode-video')).toHaveAttribute('aria-selected', 'true');
    await name.fill('Primera pantalla');
    await page.setViewportSize({ width: 640, height: 780 });
    await tools('lienzo');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByTestId('lienzo-goal-wireframe').click();
    await expect(name).toHaveValue('Primera pantalla');
    const documents = () => page.evaluate(id => window.arconte.lienzo.listDocuments(id), project.id);
    expect(await documents()).toHaveLength(0);
    await page.getByRole('button', { name: 'Crear documento', exact: true }).click();
    const select = page.getByLabel('Documento de LIENZO', { exact: true });
    await expect(select).toBeVisible();
    const [created] = await documents();
    await tools('lienzo');
    await page.getByTestId('lienzo-goal-new').click();
    await expect(name).toBeFocused();
    await tools('lienzo');
    await page.getByTestId('lienzo-goal-doc-' + created!.id).click();
    await expect(select).toHaveValue(created!.id);
    expect(await documents()).toHaveLength(1);
    await tools('lienzo');
    await page.getByTestId('lienzo-goal-guide').click();
    const guide = page.getByTestId('guide-lienzo');
    await expect(guide.locator('[data-guide-title]')).toBeFocused();
    await expect(page.getByTestId('lienzo-goals')).toHaveCount(0);
    await guide.getByTestId('guide-pause').click();
    await expect(page.getByTestId('lienzo-goals')).toHaveAttribute('aria-expanded', 'false');
    expect(await desktop.evaluate(() => (globalThis as typeof globalThis & { studioCalls: string[] }).studioCalls)).toEqual([]);
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
