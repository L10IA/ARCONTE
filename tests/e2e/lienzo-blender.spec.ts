import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { _electron, expect, test } from '@playwright/test';
import { findInstalledBlender } from '../../packages/core/src/forge-blender-service.ts';
import { createSolidPngBuffer, inspectImageBuffer } from '../../packages/core/src/image-capability.ts';
import { blendReferenceData } from '../fixtures/blend-reference-data.ts';
import { openLienzo } from './helpers/lienzo.ts';

const createFixture = `
import bpy
import os
import sys

target = sys.argv[sys.argv.index('--') + 1]
directory = os.path.dirname(target)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 1
scene.render.resolution_x = 160
scene.render.resolution_y = 96
scene.render.resolution_percentage = 100
scene.render.film_transparent = True
scene.render.use_multiview = True
scene.frame_end = 3
cube = bpy.data.objects['Cube']
cube.rotation_euler.z = 0.0
cube.keyframe_insert(data_path='rotation_euler', frame=1)
cube.rotation_euler.z = 0.7
cube.keyframe_insert(data_path='rotation_euler', frame=3)

# La escena conserva una biblioteca y una textura externas, ambas relativas y locales.
library_path = os.path.join(directory, 'biblioteca.blend')
donor = bpy.data.objects.new('Biblioteca local', None)
bpy.data.libraries.write(library_path, {donor}, compress=True)
bpy.data.objects.remove(donor)
with bpy.data.libraries.load(library_path, link=True, relative=True) as (source, library):
    library.objects = ['Biblioteca local']
scene.collection.objects.link(library.objects[0])
image = bpy.data.images.load(os.path.join(directory, 'textura.png'))
material = bpy.data.materials.new('Textura local')
material.use_nodes = True
texture = material.node_tree.nodes.new('ShaderNodeTexImage')
texture.image = image
material.node_tree.links.new(texture.outputs['Color'], material.node_tree.nodes.get('Principled BSDF').inputs['Base Color'])
cube.data.materials.clear()
cube.data.materials.append(material)
bpy.ops.wm.save_as_mainfile(filepath=target, compress=True)
# Blender normaliza las rutas al guardar por primera vez. Guarda explícitamente con //.
image.filepath = '//textura.png'
for linked in bpy.data.libraries:
    linked.filepath = '//biblioteca.blend'
bpy.ops.wm.save_as_mainfile(filepath=target, compress=True)
`;

test('LIENZO abre, renderiza e importa una escena real de Blender vía FORJA', async ({}, info) => {
  const blender = findInstalledBlender();
  test.skip(!blender, 'La prueba requiere Blender instalado.');
  if (!blender) return;
  test.setTimeout(90_000);

  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-blender-'));
  const projectRoot = join(root, 'proyecto');
  const source = join(root, 'escena.blend');
  const rejectedSource = join(root, 'referencia-simulada.blend');
  const dataRoot = join(root, 'datos');
  try {
    await mkdir(projectRoot);
    await writeFile(join(root, 'textura.png'), createSolidPngBuffer(8, 8, [82, 151, 217, 255]));
    // Es un marcador de prueba en un archivo sin bloques ejecutables ni dependencias reales.
    await writeFile(rejectedSource, blendReferenceData({ resources: [String.raw`\\example.invalid\recursos\textura.png`] }));
    await promisify(execFile)(blender, ['--background', '--factory-startup', '--disable-autoexec',
      '--python-exit-code', '1', '--python-expr', createFixture, '--', source], {
      cwd: root, windowsHide: true, timeout: 25_000,
    });
    const original = await readFile(source);
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    const desktop = await _electron.launch({
      executablePath,
      args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: dataRoot, ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
    });

    try {
      const page = await desktop.firstWindow();
      await page.setViewportSize({ width: 1320, height: 980 });
      await page.getByRole('combobox', { name: 'Aspecto' }).selectOption('dark');
      const project = await page.evaluate(dir => window.arconte.acp.createProject('Proyecto Blender', dir), projectRoot);
      const enter = () => openLienzo(page, '1.0');
      await enter();
      await page.getByRole('button', { name: 'Crear documento', exact: true }).click();
      const frame = page.getByRole('combobox', { name: 'Marco de destino' });
      const frameId = await frame.inputValue();
      expect(frameId).not.toBe('');

      // Simulamos solo el selector nativo. La escena local, Blender y el PNG son reales.
      const chooseFile = (path: string) => desktop.evaluate(({ dialog }, path) => {
        Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [path] }) });
      }, path);
      await page.getByRole('button', { name: 'Conectores', exact: true }).click();
      await page.getByRole('button', { name: 'Abrir conector de Blender' }).click();
      const panel = page.getByRole('region', { name: 'Blender vía FORJA' });
      await chooseFile(rejectedSource);
      await panel.getByRole('button', { name: 'Abrir escena .blend…' }).click();
      await expect(panel.getByText('referencia-simulada.blend', { exact: true })).toBeVisible();
      await panel.getByRole('button', { name: 'Renderizar fotograma' }).click();
      await expect(panel.getByRole('alert')).toContainText('contiene una referencia de red');
      await expect(panel.getByRole('button', { name: 'Importar a Maqueta' })).toHaveCount(0);

      await chooseFile(source);
      await panel.getByRole('button', { name: 'Abrir escena .blend…' }).click();
      await expect(panel.getByText('escena.blend', { exact: true })).toBeVisible();
      await panel.getByLabel('Fotograma', { exact: true }).fill('2');
      await panel.getByRole('button', { name: 'Renderizar fotograma' }).click();
      const preview = panel.getByRole('img', { name: 'Vista previa del fotograma 2 de Blender' });
      await expect(preview).toBeVisible({ timeout: 35_000 });
      await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(160);
      expect(await page.evaluate(async id => (await window.arconte.visualStudio.getSnapshot(id)).assets.length, project.id)).toBe(0);

      await panel.getByRole('button', { name: 'Importar a Maqueta' }).click();
      const layer = page.locator('[data-node-kind="image"]');
      await expect(layer).toHaveAttribute('data-node-frame', frameId);
      await layer.scrollIntoViewIfNeeded();
      await expect(layer.locator('img')).toBeVisible();
      await expect(layer).toHaveAccessibleName('escena · 2.png');
      const document = await page.evaluate(async projectId => {
        const [saved] = await window.arconte.lienzo.listDocuments(projectId);
        return window.arconte.lienzo.getDocument({ projectId, documentId: saved!.id });
      }, project.id);
      const node = document.nodes.find(item => item.kind === 'image')!;
      const png = await readFile(join(projectRoot, node.imageRelativePath!));
      expect(inspectImageBuffer(png, 'render.png')).toMatchObject({ format: 'png', width: 160, height: 96 });
      const tintedPixels = await desktop.evaluate(({ nativeImage }, bytes) => {
        const bitmap = nativeImage.createFromBuffer(Buffer.from(bytes)).toBitmap();
        let count = 0;
        for (let i = 0; i < bitmap.length; i += 4) {
          if (bitmap[i]! > bitmap[i + 2]! + 24 && bitmap[i + 3]! > 127) count++;
        }
        return count;
      }, [...png]);
      expect(tintedPixels).toBeGreaterThan(100);
      expect(node.imageSha256).toBe(createHash('sha256').update(png).digest('hex'));
      expect(await readFile(source)).toEqual(original);
      await page.getByTestId('lienzo-workspace').screenshot({ path: info.outputPath('lienzo-blender.png') });

      await page.reload();
      await enter();
      await expect(layer).toHaveAttribute('data-node-frame', frameId);
      await layer.scrollIntoViewIfNeeded();
      await expect(layer.locator('img')).toBeVisible();
    } finally {
      await desktop.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
