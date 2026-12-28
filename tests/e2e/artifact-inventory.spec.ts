import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openForgeTab, openProjectProduction } from './helpers/routes.ts';

test('Inventario · cambio de proyecto, verificación y revisión de la limpieza global', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-inventario-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  let desktop: ElectronApplication | undefined;
  try {
    desktop = await _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'estado'),
        ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none' },
    });
    const page = await desktop.firstWindow();
    await page.getByTestId('nav-forge').waitFor();
    await desktop.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('arconte:codex');
      ipcMain.handle('arconte:codex', (_event, method: string) => {
        if (method === 'listModels') return { models: [], catalogError: 'Prueba local sin proveedor' };
        if (method === 'snapshot') return { available: false, busy: false, runs: [], dispatches: [], hasMore: false };
        throw new Error('Sin proveedor en esta prueba local.');
      });
    });
    const ids: string[] = [];
    for (const name of ['Norte', 'Sur']) {
      const folder = join(root, name);
      await mkdir(folder);
      await writeFile(join(folder, name + '.txt'), 'Informe de ' + name);
      await writeFile(join(folder, 'nuevo.txt'), 'Prueba de ' + name);
      ids.push(await page.evaluate(async ({ name, folder }) => {
        const project = await window.arconte.acp.createProject(name, folder);
        await window.arconte.lienzo.createDocument({ projectId: project.id, name: 'Maqueta ' + name });
        await window.arconte.artifactRegistry.storeProjectFile({
          projectId: project.id, relativePath: name + '.txt', kind: 'report',
        });
        return project.id;
      }, { name, folder }));
    }

    await openForgeTab(page, 'tab-visual-studio');
    const queue = page.getByTestId('qa-queue-panel').filter({ visible: true });
    const registry = queue.getByTestId('qa-artifact-registry-section');
    const selector = queue.getByTestId('qa-project-select');
    await selector.selectOption(ids[0]!);
    await registry.locator(':scope > summary').click();
    const list = registry.getByRole('list', { name: 'Archivos registrados' });
    await expect(list).toContainText('Norte.txt');
    await expect(list).not.toContainText('Sur.txt');
    await registry.getByRole('searchbox').fill('informe');
    await list.getByRole('button', { name: 'Verificar integridad de Norte.txt' }).click();
    await expect(registry.getByRole('status')).toContainText('coincide con la huella');
    await list.getByRole('button', { name: 'Eliminar registro de Norte.txt' }).click();
    const review = registry.getByRole('dialog');
    await expect(review).toContainText('Norte.txt');

    // Simula un salto de proyecto externo al diálogo modal, no un clic detrás del cuadro.
    await selector.evaluate((el, id) => {
      (el as HTMLSelectElement).value = id;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, ids[1]!);
    await expect(review).toHaveCount(0);
    await expect(registry.getByRole('searchbox')).toHaveValue('');
    await expect(list).toContainText('Sur.txt');
    await expect(list).not.toContainText('Norte.txt');
    await registry.getByLabel('Mostrar archivos de').selectOption('global');
    await expect(list).toContainText('Norte.txt');
    await expect(list).toContainText('Sur.txt');
    await registry.getByText('Limpieza global del registro', { exact: true }).click();
    await registry.getByRole('button', { name: 'Revisar limpieza global' }).click();
    await expect(review).toContainText('todos los proyectos');
    await review.getByRole('button', { name: 'Cancelar' }).click();
    await expect(review).toHaveCount(0);
    expect(await page.evaluate(async () => (await window.arconte.artifactRegistry.listArtifacts()).length)).toBe(2);

    await openProjectProduction(page, ids[1]!, 'qa');
    const assets = page.getByTestId('project-assets');
    await assets.locator('summary').click();
    await expect(assets).toContainText('Archivos registrados (1)');
    await expect(assets).toContainText('Maqueta Sur');
    await expect(assets).not.toContainText('Maqueta Norte');
    await assets.getByRole('searchbox').fill('Sur');
    const fixed = page.getByTestId('project-production-view').getByTestId('qa-artifact-registry-section');
    await fixed.locator(':scope > summary').click();
    await expect(fixed).toContainText('Sur.txt');
    await expect(fixed).not.toContainText('Norte.txt');
    await expect(fixed.getByLabel('Mostrar archivos de')).toHaveCount(0);
    await expect(fixed.getByText('Limpieza global del registro')).toHaveCount(0);
    await fixed.getByLabel('Ruta relativa').fill('nuevo.txt');
    await fixed.getByRole('button', { name: 'Registrar archivo' }).click();
    await expect(assets).toContainText('Archivos registrados (2)');
    await fixed.getByRole('button', { name: 'Eliminar registro de nuevo.txt' }).click();
    await fixed.getByRole('dialog').getByRole('button', { name: 'Eliminar registro' }).click();
    await expect(assets).toContainText('Archivos registrados (1)');
    // A real second link prevents cleanup after the registry was committed.
    await fixed.getByLabel('Ruta relativa').fill('nuevo.txt');
    await fixed.getByRole('button', { name: 'Registrar archivo' }).click();
    await expect(assets).toContainText('Archivos registrados (2)');
    const copy = await page.evaluate(async () =>
      (await window.arconte.artifactRegistry.listArtifacts()).find(item => item.originalName === 'nuevo.txt')!.blobRelativePath);
    const saved = join(root, 'copia-conservada.txt');
    await link(join(root, 'estado', 'artifacts', 'blobs', copy), saved);
    await fixed.getByRole('button', { name: 'Eliminar registro de nuevo.txt' }).click();
    await fixed.getByRole('dialog').getByRole('button', { name: 'Eliminar registro' }).click();
    await expect(fixed.getByRole('alert')).toBeVisible();
    await expect(fixed.getByRole('list', { name: 'Archivos registrados' })).not.toContainText('nuevo.txt');
    await expect(assets).toContainText('Archivos registrados (1)');
    expect(await readFile(saved, 'utf8')).toBe('Prueba de Sur');
    await openProjectProduction(page, ids[0]!, 'qa');
    await assets.locator('summary').click();
    await expect(assets.getByRole('searchbox')).toHaveValue('');
    await expect(assets).toContainText('Maqueta Norte');
    await expect(assets).not.toContainText('Maqueta Sur');
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
