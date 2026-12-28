import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';

async function withDesktop(check: (app: ElectronApplication, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ux-destinos-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  let app: ElectronApplication | undefined;
  try {
    app = await test.step('Abrir Desktop en un perfil temporal', () => _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'data'),
        ARCONTE_CODEX_MEMORY_ROOT:'none', ARCONTE_CLAUDE_MEMORY_ROOT:'none' },
    }));
    const current=app;
    await test.step('Comprobar destinos en la interfaz',()=>check(current,root));
  } finally {
    await test.step('Cerrar Desktop', async()=>{ await app?.close(); });
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

test('Organización abre la carpeta correcta entre homónimos y pide elegir si falta la referencia', async () => {
  test.setTimeout(90_000);
  await withDesktop(async (app, root) => {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    const first = join(root, 'Norte', 'App');
    const second = join(root, 'Sur', 'app');
    await Promise.all([first, second].map(path => mkdir(path, { recursive: true })));
    // The guide replaces the home shortcut once the initial snapshot is loaded.
    const entry = page.locator('.onboarding-intents').getByRole('button', { name: 'Delegar a un agente' });
    await entry.waitFor({state:'visible',timeout:30_000});
    await page.evaluate(path => window.arconte.acp.createProject('App', path), first);
    await entry.click();
    const select = page.locator('#acp-project');
    await expect(select.locator('option')).toHaveText(['App']);
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    // La segunda carpeta llega desde fuera de Proyectos mientras la vista está oculta.
    const target = await page.evaluate(path => window.arconte.acp.createProject('app', path), second);
    const organization = page.getByRole('button', { name: 'Organización', exact: true });
    const open = page.getByRole('button', { name: 'Abrir en Proyectos con agente', exact: true });
    await organization.click();
    await page.locator('.org-item').filter({ has: page.getByText('app', { exact: true }) }).click();
    await open.click();
    await expect(select).toHaveValue(target.id);
    await expect(select.locator('option')).toHaveText([`App · ${first}`, `app · ${second}`]);
    await page.getByRole('button', { name: 'Quitar proyecto', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: `¿Quitar «app · ${second}» de ARCONTE?` });
    await confirmation.getByRole('button', { name: 'Cancelar' }).click();

    await organization.click();
    await page.getByRole('button', { name: 'Nuevo elemento', exact: true }).click();
    await page.getByLabel('Tipo', { exact: true }).selectOption('project');
    await page.getByLabel('Nombre del elemento').fill('APP');
    await page.getByRole('button', { name: 'Guardar elemento', exact: true }).click();
    await open.click();
    await expect(select).toHaveValue('');
    await expect(select).toBeFocused();
    await expect(page.locator('#acp-connect')).toHaveCount(0);
    await select.selectOption(target.id);
    await expect(page.locator('#acp-project-name')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Agente del proyecto', exact: true }).locator('.acp-project-path')).toHaveText(second);
  });
});

test('Cancelar y Escape descartan las carpetas de una migración manual', async () => {
  await withDesktop(async (app, root) => {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    const folder = join(root, 'Proyecto sin registrar');
    await mkdir(folder);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('navigation', { name: 'Pasos del recorrido de bienvenida' })
      .getByRole('button', { name: 'Trae tu trabajo', exact: true }).click();
    const manual = page.getByRole('button', { name: 'Elegir ubicación manual' });
    const dialog = page.getByRole('dialog', { name: 'Elegir la ubicación de tus archivos' });
    const register = dialog.getByRole('button', { name: 'Registrar carpetas' });
    await manual.click();
    for (const action of ['Cancelar', 'Escape']) {
      await dialog.getByRole('button', { name: 'Añadir carpeta de proyecto' }).click();
      await expect(register).toBeEnabled();
      if (action === 'Cancelar') await dialog.getByRole('button', { name: action }).click();
      else await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await manual.click();
      await expect(register).toBeDisabled();
      await expect(dialog.getByRole('list')).toHaveCount(0);
    }
    expect(await page.evaluate(async () => (await window.arconte.acp.snapshot()).projects)).toEqual([]);
  });
});
