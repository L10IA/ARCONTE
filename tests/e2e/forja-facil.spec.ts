import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { expectProject } from './helpers/chat-shell.ts';
import { extensionFixture } from './helpers/extension-fixture.ts';
import { openForge } from './helpers/routes.ts';

test('FORJA · de la necesidad a una herramienta escrita en el chat del proyecto', async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-forja-facil-'));
  let desktop: ElectronApplication | undefined;
  try {
    // Solo son dobles quien revisa y la confirmación nativa. La puerta, la biblioteca y el IPC son los reales.
    desktop = await _electron.launch({ args: [await extensionFixture(root)], env: { ...process.env, ARCONTE_LANGUAGE: 'es',
      ARCONTE_DATA_DIR: join(root, 'estado'), ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none',
      ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none', ARCONTE_GEMINI_MEMORY_ROOT: 'none' } });
    const page = await desktop.firstWindow();
    const by = (id: string) => page.getByTestId(id);
    const box = page.getByLabel('¿Qué herramienta necesitas?');
    const shot = async (name: string) => {
      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: 940 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' ' + width).toBe(true);
        await page.screenshot({ path: info.outputPath(name + '-' + width + '.png') });
      }
      await page.setViewportSize({ width: 1440, height: 940 });
    };
    await page.setViewportSize({ width: 1440, height: 940 });
    await by('nav-forge').waitFor();
    const ids: string[] = [];
    for (const name of ['Costa', 'Sierra']) {
      const folder = join(root, name);
      await mkdir(folder);
      ids.push(await page.evaluate(async p => (await window.arconte.acp.createProject(p.name, p.folder)).id, { name, folder }));
    }
    // «/forja» en el chat lleva al cuadro, listo para escribir.
    await by('inbox-prompt').fill('/forja');
    await expect(by('chat-command-forja')).toHaveAttribute('aria-selected', 'true');
    await by('inbox-prompt').press('Enter');
    await expect(box).toBeFocused();
    await expect(by('forge-create')).toBeVisible();
    // Lo de siempre sigue ahí, plegado.
    await expect(by('forge-tab-pdf')).toBeHidden();
    await shot('entrada');

    // Lo que ya existe aparece al escribir, y se abre desde ahí.
    await box.fill('unir varios PDF');
    await page.getByRole('heading', { name: 'Esto ya lo tienes' }).waitFor();
    await shot('coincidencias');
    await page.locator('.fs-tool').filter({ hasText: 'Compositor PDF' }).getByRole('button', { name: 'Abrir herramienta' }).click();
    await expect(by('forge-tab-pdf')).toBeFocused();
    // Lo que falta se dice junto a la acción, antes de intentarla.
    await expect(by('forge-pdf-compose-btn')).toBeDisabled();
    await by('forge-missing-pdf-composer').scrollIntoViewIfNeeded();
    await shot('pdf-falta');
    await by('forge-missing-btn-pdf-composer').click();
    await expect(by('forge-missing-btn-pdf-composer')).toHaveText('Activar');
    await by('forge-missing-btn-pdf-composer').click();
    await expect(by('forge-missing-pdf-composer')).toHaveCount(0);
    await expect(by('forge-pdf-compose-btn')).toBeEnabled();

    // Sin proyecto se pide uno, y al elegirlo se sigue donde se estaba sin perder lo escrito.
    const need = 'Resumir las notas de una reunión';
    await box.fill(need);
    await by('forge-create-by-hand').click();
    await expect(page.getByRole('alert').filter({ hasText: 'Elige arriba el proyecto' })).toBeVisible();
    await expect(page.locator('#forge-isolated-project')).toBeFocused();
    await page.locator('#forge-isolated-project').selectOption(ids[1]!);
    await expect(by('forge-maker-description')).toHaveValue(need);
    await expect(by('forge-install')).toBeDisabled();
    await by('forge-maker-name').fill('Resumen de reunión');
    await by('forge-maker-instructions').fill('Enumera los acuerdos, los responsables y las fechas.');
    await shot('ficha');

    // El borrador es de su proyecto.
    await page.locator('#forge-isolated-project').selectOption(ids[0]!);
    await expect(by('forge-maker')).toHaveCount(0);
    await page.locator('#forge-isolated-project').selectOption(ids[1]!);
    await expect(by('forge-maker-name')).toHaveValue('Resumen de reunión');

    await by('forge-install').click();
    await expect(by('forge-ready')).toContainText('/resumen-de-reunion');
    await shot('lista');
    expect(await page.evaluate(async pair => Promise.all(pair.map(async id =>
      (await window.arconte.extensions.commands(id)).map(row => row.command))), ids)).toEqual([[], ['resumen-de-reunion']]);

    await by('forge-use-in-chat').click();
    await expectProject(page, ids[1]!);
    const prompt = page.locator('.direct-workspace textarea:visible');
    await expect(prompt).toHaveValue('/resumen-de-reunion ');
    await shot('chat');

    // Ya instalada, buscarla basta para usarla.
    await by('nav-forge').click();
    await box.fill('resumen reunión');
    await page.locator('.fs-tool[data-kind=skill]').getByRole('button', { name: 'Usar en el chat' }).waitFor();

    // Con un agente: la petición queda preparada y no sale nada hasta que la persona lo autoriza.
    await box.fill('Ordenar los gastos del mes');
    await by('forge-create').click();
    const chat = by('forge-maker').locator('.studio-chat');
    await expect(chat.getByTestId('chat-prompt')).toHaveValue(/a partir de la necesidad/);
    await expect(chat.getByTestId('chat-send')).toBeDisabled();
    await expect(chat.locator('details pre').first()).toContainText('"necesidad": "Ordenar los gastos del mes"');
    await shot('agente');

    // «Crear en FORJA» trae la propuesta al cuadro, con su proyecto.
    await desktop.evaluate(({ ipcMain }, projectId) => {
      const none: string[] = [];
      const row = { suggestionId: 's1', projectId, level: 'glue-code', status: 'pending', occurrences: 3, card: {
        summary: 'Pasar tablas a fichas.', evidenceRefs: none,
        estimatedBenefit: { summary: 'Menos pasos', stepsSaved: 2, tokensSaved: 10 },
        proposedCapability: { name: 'Fichas de tablas', strategy: 'build-new', origin: 'propio', expectedLicense: 'MIT',
          minimalPermissions: { files: none, processes: none, network: none, accounts: none } } } };
      const view = (pending: boolean) => ({ pendingCount: pending ? 1 : 0, suggestions: pending ? [row] : [], silenceRules: [] });
      ipcMain.removeHandler('arconte:forge-suggestions');
      ipcMain.handle('arconte:forge-suggestions', (_event, method: string) => method === 'decide' ? { snapshot: view(false) } : view(true));
    }, ids[0]!);
    await by('nav-direct-chat').click();
    await openForge(page);
    await by('forge-area-home').click();
    await page.getByRole('button', { name: 'Crear en FORJA' }).click();
    await expect(box).toHaveValue('Fichas de tablas. Pasar tablas a fichas.');
    await expect(box).toBeFocused();
    await expect(page.locator('#forge-isolated-project')).toHaveValue(ids[0]!);
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
});
