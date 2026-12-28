import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

async function withProfile(run: (page: Page) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'arconte-org-guide-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  let desktop: ElectronApplication | undefined;
  try {
    desktop = await _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'state'),
        ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none' },
    });
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await expect(page.locator('#org-start-title')).toBeVisible();
    await run(page);
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

test.describe.configure({ timeout: 90_000 });

test('Organización mantiene el foco si la búsqueda empieza antes del cuadro de navegación', async () => {
  await withProfile(async page => {
    const nav = page.getByRole('button',{name:'Organización',exact:true});
    await expect(page.locator('#organization-title')).toBeFocused();
    const search = page.getByRole('searchbox',{name:'Buscar elementos'});
    await search.fill('Trabajo en curso');
    await nav.evaluate(async button => {
      // Volver a entrar y elegir el campo antes de que el shell procese el foco.
      if (!(button instanceof HTMLButtonElement)) throw new Error('Se esperaba el botón de Organización.');
      button.focus();
      button.click();
      document.querySelector<HTMLInputElement>('.org-filters input[type=search]')!.focus();
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('Trabajo en curso');
  });
});

test('Desde un proyecto se crea un grupo, se confirma el vínculo y se navega en ambos sentidos', async ({}, info) => {
  await withProfile(async page => {
    const org = page.locator('.organization-workspace');
    const action = (name: string) => org.getByRole('button', { name, exact: true });
    const snapshot = () => page.evaluate(() => window.arconte.organization.snapshot());
    const field = org.getByLabel('Nombre del elemento', { exact: true });
    const detail = org.locator('#org-detail-title');
    const before = await snapshot();
    await org.getByText('Ver un ejemplo con los cinco tipos').click();
    await expect(action('Crear repositorio')).toBeVisible();
    await expect(action('Crear espacio de trabajo')).toBeVisible();
    expect(await snapshot()).toEqual(before);
    await action('Crear proyecto').press('Enter');
    await expect(field).toBeFocused();
    await expect(org.locator('#org-kind')).toHaveValue('project');
    await field.fill('Tienda');
    await action('Guardar elemento').click();
    await expect(detail).toHaveText('Tienda');
    await org.getByLabel('Título de la tarea').fill('Borrador de la tienda');
    await action('Crear organización').click();
    await expect(org.locator('#org-kind')).toHaveValue('organization');
    await expect(org.locator('#org-kind-help')).toContainText('Tienda');
    await field.fill('Estudio Ámbar');
    // En un equipo lento el fotograma llega antes de que React pinte el resultado: se fuerza ese orden.
    await page.evaluate(() => {
      const original = window.requestAnimationFrame;
      Object.assign(window, { restoreFrames: () => { window.requestAnimationFrame = original; } });
      window.requestAnimationFrame = callback => { callback(performance.now()); return 0; };
    });
    await action('Guardar elemento').click();
    const related = org.getByLabel('Añadir elemento relacionado');
    await expect(related).toBeFocused();
    await page.evaluate(() => (window as unknown as { restoreFrames(): void }).restoreFrames());
    await expect(org.locator('#org-preview')).toContainText('«Estudio Ámbar» incluirá «Tienda»');
    await expect(action('Relacionar elemento')).toHaveAccessibleDescription(/extensiones activas/);
    const records = await snapshot();
    expect(records.relations).toEqual(before.relations);
    await action('Relacionar elemento').press('Enter');
    await expect(detail).toBeFocused();
    await expect(org.locator('.org-relations')).toContainText('Forma parte de');
    const project = records.entities.find(item => item.name === 'Tienda')!;
    const group = records.entities.find(item => item.name === 'Estudio Ámbar')!;
    expect((await snapshot()).relations).toContainEqual(expect.objectContaining({ parentId: group.id, childId: project.id }));
    await org.locator('.org-relations').getByRole('button', { name: group.name, exact: true }).click();
    await expect(detail).toHaveText(group.name);
    await expect(org.locator('.org-relations')).toContainText('Incluye');
    await org.locator('.org-relations').getByRole('button', { name: project.name, exact: true }).click();
    await expect(org.getByLabel('Título de la tarea')).toHaveValue('Borrador de la tienda');
    await action('Volver al resumen').click();
    await expect(org.locator('#org-start-title')).toBeFocused();
    await page.setViewportSize({ width: 1320, height: 850 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath('inicio.png') });
    await org.getByLabel('Buscar elementos').fill('ambar');
    await expect(org.locator('.org-item')).toHaveCount(1);
    await org.locator('.org-item').click();
    await action('Crear proyecto').click();
    await action('Cancelar edición').click();
    await expect(detail).toBeFocused();
    await expect(detail).toHaveText(group.name);
    await action('Memoria e importación').click();
    await expect(org.getByRole('group', { name: 'Memoria e importación' })).toBeFocused();
    await action('Volver a Organización').click();
    await expect(org.locator('#organization-title')).toBeFocused();
  });
});

test('Lista larga, carpetas homónimas y teclado en una ventana estrecha', async ({}, info) => {
  await withProfile(async page => {
    const total = await page.evaluate(async () => {
      const api = window.arconte.organization;
      const initial = await api.snapshot();
      for (const value of ['Norte', 'Sur', 'Norte']) {
        await api.create({ kind: 'repository', name: 'Catálogo', location: { kind: 'remote-url', value: 'https://example.org/' + value + '/tienda.git' } });
      }
      for (let i = 1; i <= 14; i++) await api.create({ kind: 'project', name: 'Entrega ' + i });
      return initial.entities.filter(item => !item.archivedAt).length + 17;
    });
    const org = page.locator('.organization-workspace');
    const action = (name: string) => org.getByRole('button', { name, exact: true });
    await action('Actualizar lista').click();
    await expect(org.locator('.org-item')).toHaveCount(total);
    await page.setViewportSize({ width: 640, height: 750 });
    const search = org.getByLabel('Buscar elementos');
    await search.fill('catalogo');
    await expect(org.locator('.org-item')).toHaveCount(3);
    const duplicates = org.locator('.org-item').filter({ hasText: '/Norte/' });
    await expect(duplicates).toHaveCount(2);
    expect(new Set(await duplicates.allTextContents()).size).toBe(2);
    await search.fill('sur/tienda');
    await org.locator('.org-item').press('Enter');
    const heading = org.locator('#org-detail-title');
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    await expect(org.locator('.org-path')).toContainText('/Sur/');
    await action('Buscar otro elemento').press('Enter');
    await expect(search).toBeFocused();
    await expect(search).toBeInViewport();
    await search.fill('ausente');
    await action('Limpiar filtros').press('Enter');
    await expect(search).toBeFocused();
    await expect(org.locator('.org-item')).toHaveCount(total);
    await org.locator('.org-item').filter({ has: page.getByText('Entrega 12', { exact: true }) }).press('Enter');
    await expect(heading).toHaveText('Entrega 12');
    await expect(heading).toBeInViewport();
    await action('Ver tareas (0)').press('Enter');
    await expect(org.locator('#org-task-title')).toBeFocused();
    await expect(org.locator('#org-task-title')).toBeInViewport();
    for (const width of [640, 1060]) {
      await page.setViewportSize({ width, height: 750 });
      await heading.focus();
      await expect(heading).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath('detalle-' + width + '.png') });
    }
  });
});
