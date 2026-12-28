import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, test } from '@playwright/test';

test('appearance follows Windows only in system mode and remains usable in small renderer viewports', async ({}, info) => {
  const data = await mkdtemp(join(tmpdir(), 'arconte-appearance-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: { ...process.env, ARCONTE_DATA_DIR: data } });
  try {
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    const appearance = page.getByRole('combobox', { name: 'Aspecto' });
    await expect(appearance).toHaveValue('system');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await appearance.selectOption('dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    // Renderer emulation only. The native Windows DPI matrix is a separate gate.
    for (const theme of ['light', 'dark']) {
      await appearance.selectOption(theme);
      for (const [width, height] of [[1080, 720], [720, 560], [640, 480]] as const) {
        await page.setViewportSize({ width, height });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await expect(page.getByRole('button', { name: 'Guardar tarea', exact: true })).toBeEnabled();
        await page.getByLabel('Título', { exact: true }).fill('Título largo ' + 'ámbito local '.repeat(12));
        await page.getByRole('button', { name: 'Guardar tarea', exact: true }).click();
        await expect(page.getByRole('list', { name: 'Tareas recientes' })).toContainText('Título largo');
        await page.screenshot({ path: info.outputPath(`renderer-${theme}-${width}x${height}.png`), fullPage: true });
      }
    }
    // Reopen the renderer at its narrow size as well; Entorno starts closed there.
    await page.reload();
    if (await page.getByRole('button', { name: 'Menú', exact: true }).isVisible())
      await page.getByRole('button', { name: 'Menú', exact: true }).click();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(appearance).toHaveValue('dark');
    await expect(page.getByRole('button', { name: 'Entorno', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    // SVG currentColor must also follow Windows contrast colors, not the saved theme's muted color.
    const iconColors = await page.locator('.task-row .ui-icon').first().evaluate(icon => {
      const probe = document.createElement('span');
      probe.style.color = 'CanvasText';
      document.body.append(probe);
      const expected = getComputedStyle(probe).color;
      const actual = getComputedStyle(icon).color;
      probe.remove();
      return { actual, expected };
    });
    expect(iconColors.actual).toBe(iconColors.expected);
    const buttonColors = await page.getByRole('button', { name: 'Guardar tarea', exact: true }).evaluate(button => {
      const probe = document.createElement('button');
      probe.style.cssText = 'background: ButtonFace; color: ButtonText';
      document.body.append(probe);
      const expected = getComputedStyle(probe);
      const actual = getComputedStyle(button);
      const result = { foreground: actual.color, background: actual.backgroundColor, expectedForeground: expected.color, expectedBackground: expected.backgroundColor };
      probe.remove();
      return result;
    });
    expect(buttonColors.foreground).toBe(buttonColors.expectedForeground);
    expect(buttonColors.background).toBe(buttonColors.expectedBackground);
    await appearance.focus();
    await expect(appearance).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Entorno', exact: true })).toBeFocused();
    const contextWasOpen = await page.getByRole('button', { name: 'Entorno', exact: true }).getAttribute('aria-expanded') === 'true';
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Entorno', exact: true })).toHaveAttribute('aria-expanded', String(!contextWasOpen));
    if (contextWasOpen) await expect(page.getByRole('heading', { name: 'Entorno local' })).toBeHidden();
    else await expect(page.getByRole('heading', { name: 'Entorno local' })).toBeVisible();
    // A logo is an image, so Windows cannot recolor it. Original colors on a light plate stay visible on any palette.
    const logo = page.locator('.agent-list img[data-brand=opencode]');
    await expect(logo).toHaveCSS('filter', 'none');
    await expect(logo).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await page.screenshot({ path: info.outputPath('renderer-forced-colors.png'), fullPage: true });
  } finally {
    await desktop.close();
    await rm(data, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('missing decorative assets do not prevent task creation; a blocked preference store is reported', async ({}, info) => {
  test.skip(Boolean(process.env.ARCONTE_E2E_EXECUTABLE), 'Fault injection uses a private copy of the development bundle, not the installed executable.');
  const root = await mkdtemp(join(tmpdir(), 'arconte-missing-art-'));
  // Copy the compiled app to this test's own temporary directory before removing its artwork.
  // Esta ruta cubre además los caracteres que `loadFile` y `pathToFileURL` escriben distinto.
  const copy = join(root, 'Copia~1 [x] %41', 'out');
  await cp(resolve('out'), copy, { recursive: true });
  await rm(join(copy, 'renderer/visual/welcome.webp'));
  const desktop = await _electron.launch({ args: [join(copy, 'main.cjs')], env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'data') } });
  try {
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Tu espacio de trabajo' })).toBeVisible();
    for (const container of ['.workspace-banner', '.onboarding-hero']) {
      const illustration = page.locator(`${container} .banner-illustration[data-scene="welcome"]`);
      await expect(illustration).toHaveCount(1);
      await expect(illustration).toBeHidden();
    }
    await page.getByLabel('Título', { exact: true }).fill('Tarea sin ilustración disponible');
    await page.getByRole('button', { name: 'Guardar tarea', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Tareas recientes' })).toContainText('Tarea sin ilustración disponible');
    await page.context().addInitScript(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'arconte.appearance') throw new DOMException('Synthetic quota denial', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    });
    await page.reload();
    await page.getByRole('combobox', { name: 'Aspecto' }).selectOption('light');
    await expect(page.getByRole('alert')).toContainText('El aspecto cambió solo para esta sesión. No se pudo guardar la preferencia.');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByTestId('nav-direct-chat')).toHaveAttribute('aria-current','page');
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Inicio', exact: true })).toHaveAttribute('aria-current','page');
    await expect(page.getByRole('list', { name: 'Tareas recientes' })).toContainText('Tarea sin ilustración disponible');
    await page.screenshot({ path: info.outputPath('renderer-missing-art-storage-denied.png'), fullPage: true });
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
