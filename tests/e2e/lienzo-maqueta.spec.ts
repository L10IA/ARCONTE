import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';
import { openLienzo } from './helpers/lienzo.ts';

test('Maqueta inserta capas en el marco elegido y conserva una imagen local al reabrir', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-maqueta-'));
  const projectRoot = join(root, 'proyecto');
  const source = join(root, 'muestra.png');
  await mkdir(projectRoot);
  await writeFile(source, createSolidPngBuffer(300, 150, [41, 108, 135, 255]));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: {
      ...process.env,
      ARCONTE_DATA_DIR: join(root, 'data'),
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
      ARCONTE_CODEX_MEMORY_ROOT: 'none',
    },
  });

  try {
    const page = await desktop.firstWindow();
    await page.setViewportSize({ width: 1440, height: 950 });
    await page.getByRole('combobox', { name: 'Aspecto' }).selectOption('dark');
    const project = await page.evaluate(dir => window.arconte.acp.createProject('Proyecto Maqueta', dir), projectRoot);
    const toolbar = page.getByRole('group', { name: 'Insertar en Maqueta' });
    const layer = (kind: string) => page.locator(`[data-node-kind="${kind}"]`);
    const open = () => openLienzo(page, '1.0');
    await open();
    await page.getByRole('button', { name: 'Crear documento', exact: true }).click();
    await expect(toolbar).toBeVisible();

    const frame = toolbar.getByRole('combobox', { name: 'Marco de destino' });
    await toolbar.getByText('Marco', { exact: true }).click();
    await toolbar.getByLabel('Nombre del marco').fill('Mi formato');
    await toolbar.getByLabel('Ancho del marco').fill('600');
    await toolbar.getByLabel('Alto del marco').fill('480');
    await toolbar.getByRole('button', { name: 'Crear marco personalizado' }).click();
    await expect(frame.locator('option:checked')).toHaveText('Mi formato');
    await toolbar.getByText('Marco', { exact: true }).click();
    await toolbar.getByRole('button', { name: /Móvil/ }).click();
    await expect(frame.locator('option:checked')).toHaveText('Móvil');
    const frameId = await frame.inputValue();

    for (const [name, kind] of [['Rectángulo', 'rect'], ['Elipse', 'ellipse'], ['Línea', 'line'], ['Flecha', 'arrow'], ['Texto', 'text']] as const) {
      await toolbar.getByRole('button', { name, exact: true }).click();
      await expect(layer(kind)).toHaveAttribute('data-node-frame', frameId);
    }
    for (const [name, variant] of [['primario', 'primary'], ['secundario', 'secondary'], ['contorno', 'outline'], ['texto', 'text'], ['solo ícono', 'icon-only']] as const) {
      await toolbar.getByText('Botón', { exact: true }).click();
      await toolbar.getByRole('button', { name: `Botón ${name}`, exact: true }).click();
      await expect(page.locator(`[data-node-variant="${variant}"]`)).toHaveAttribute('data-node-frame', frameId);
    }
    await expect(page.getByLabel('Nombre accesible')).toHaveValue('Abrir');

    await desktop.evaluate(({ dialog }, filePath) => {
      Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [filePath] }) });
    }, source);
    await toolbar.getByText('Imagen', { exact: true }).click();
    await toolbar.getByRole('button', { name: 'Elegir archivo…', exact: true }).click();
    await expect(layer('image')).toHaveAttribute('data-node-frame', frameId);
    await expect(layer('image').locator('img')).toBeVisible();
    await expect.poll(() => layer('image').locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

    const document = await page.evaluate(async projectId => {
      const [saved] = await window.arconte.lienzo.listDocuments(projectId);
      return window.arconte.lienzo.getDocument({ projectId, documentId: saved!.id });
    }, project.id);
    const asset = document.nodes.find(node => node.kind === 'image');
    expect(document.frames.find(item => item.name === 'Mi formato')).toMatchObject({ width: 600, height: 480 });
    expect(asset?.imageSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(asset?.imageRelativePath).toBe(`assets/lienzo/${asset?.imageSha256}.png`);
    expect(await readFile(join(projectRoot, asset!.imageRelativePath!))).toEqual(await readFile(source));

    await page.getByRole('button', { name: 'Deshacer', exact: true }).click();
    await expect(layer('image')).toHaveCount(0);
    await page.getByRole('button', { name: 'Rehacer', exact: true }).click();
    await expect(layer('image')).toHaveCount(1);

    await page.reload();
    await open();
    await expect(layer('image')).toHaveAttribute('data-node-frame', frameId);
    await toolbar.getByRole('combobox', { name: 'Marco de destino' }).selectOption(frameId);
    await expect(layer('image').locator('img')).toBeVisible();
    await toolbar.getByText('Imagen', { exact: true }).click();
    await toolbar.getByRole('button', { name: 'Galería del proyecto…', exact: true }).click();
    const gallery = page.getByRole('group', { name: 'Galería de Maqueta' });
    await gallery.getByLabel('Imagen de la galería').selectOption({ index: 1 });
    await gallery.getByRole('button', { name: 'Insertar imagen', exact: true }).click();
    await expect(layer('image')).toHaveCount(2);
    await page.getByTestId('lienzo-workspace').screenshot({ path: info.outputPath('lienzo-l1b-maqueta.png') });
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
