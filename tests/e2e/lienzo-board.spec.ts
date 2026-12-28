import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openLienzo } from './helpers/lienzo.ts';

test('LIENZO encuadra la maqueta y conserva una operación por arrastre, incluso con zoom', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-board-'));
  const projectRoot = join(root, 'proyecto');
  await mkdir(projectRoot);
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: {
      ...process.env, ARCONTE_DATA_DIR: join(root, 'data'),
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none',
    },
  });
  try {
    const page = await desktop.firstWindow();
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByTestId('nav-lienzo').waitFor();
    const project = await page.evaluate(dir => window.arconte.acp.createProject('Estudio', dir), projectRoot);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await openLienzo(page, '1.0');
    await button('Crear documento').click();
    const tools = page.getByRole('group', { name: 'Insertar en Maqueta' });
    await tools.getByRole('button', { name: 'Rectángulo' }).click();
    const node = page.locator('[data-node-kind="rect"]');
    const readNode = () => page.evaluate(async projectId => {
      const [summary] = await window.arconte.lienzo.listDocuments(projectId);
      const doc = await window.arconte.lienzo.getDocument({ projectId, documentId: summary!.id });
      const { x, y } = doc.nodes[0]!;
      return { x, y, revision: doc.revision };
    }, project.id);
    await expect(node).toHaveAttribute('aria-pressed', 'true');
    const original = await readNode();
    await button('Ver al 100 %').click();
    await expect.poll(async () => (await node.boundingBox())?.width).toBe(240);
    await button('Acercar').click();
    await expect.poll(async () => (await node.boundingBox())?.width).toBe(300);
    const drag = async (cancel: boolean) => {
      const box = (await node.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 50, y + 25, { steps: 5 });
      if (cancel) await page.keyboard.press('Escape');
      await page.mouse.up();
    };
    await drag(true);
    await expect.poll(readNode).toEqual(original);
    await drag(false);
    await expect.poll(readNode).toEqual({ x: original.x + 40, y: original.y + 20, revision: original.revision + 1 });
    await button('Deshacer').click();
    await expect.poll(readNode).toMatchObject({ x: original.x, y: original.y });
    await button('Ajustar').click();
    await button('Cerrar panel de capas').click();
    await button('Capas').click();
    await button('Seleccionar capa Rectángulo').press('Enter');
    const inspector = page.getByRole('complementary', { name: 'Inspector de selección' });
    const position = inspector.getByLabel('X', { exact: true });
    await position.fill('235');
    await position.press('Enter');
    await expect.poll(readNode).toMatchObject({ x: 235 });
    for (const width of [1440, 1024, 720, 640]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => page.getByTestId('lienzo-grid-viewport').evaluate(viewport => {
        const view = viewport.getBoundingClientRect();
        const frame = viewport.querySelector('.lienzo-frame-box.is-selected')!.getBoundingClientRect();
        return frame.left > view.left && frame.top > view.top && frame.right < view.right
          && frame.bottom < view.bottom && document.documentElement.scrollWidth <= innerWidth;
      })).toBe(true);
    }
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
