import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openLienzo } from './helpers/lienzo.ts';

test('LIENZO guía una práctica local, comprueba los errores en móvil y recupera el diseño sin modificar la marca', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-guia-lienzo-'));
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
    const nav = page.getByTestId('nav-lienzo');
    await nav.waitFor();
    const project = await page.evaluate(dir => window.arconte.acp.createProject('Prácticas', dir), projectRoot);
    const read = () => page.evaluate(id => window.arconte.lienzo.getPrototypeStudio(id), project.id);
    const original = await read();
    const guide = page.getByTestId('guide-lienzo');
    const control = (key: string) => guide.getByTestId('guide-' + key);
    const proto = (key: string) => page.getByTestId('prototype-' + key);
    const action = control('action');
    const next = control('next');
    // Doble en Main para impedir y registrar incluso una enumeración de modelos sin envío.
    await desktop.evaluate(({ ipcMain }) => {
      const calls: string[] = [];
      (globalThis as typeof globalThis & { guideCalls: string[] }).guideCalls = calls;
      for (const channel of ['arconte:codex', 'arconte:cli-agent']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, method: string) => {
          calls.push(channel + '.' + method);
          throw new Error('El recorrido local no debe consultar modelos.');
        });
      }
    });
    const providerCalls = () => desktop.evaluate(() =>
      (globalThis as typeof globalThis & { guideCalls: string[] }).guideCalls);
    await openLienzo(page, '1.0');
    await control('start').click();
    await expect(next).toBeDisabled();
    await control('pause').click();
    await control('resume').click();
    await action.click();
    await expect(page.locator('#lienzo-new-name')).toHaveValue('Práctica de acceso');
    await page.getByRole('button', { name: 'Crear documento', exact: true }).click();
    await next.click();
    await expect(next).toBeDisabled();
    await expect(action).toHaveText('Añadir marco Acceso');
    await action.click();
    await expect(action).toHaveText('Editar título');
    await action.click();
    const title = page.locator('.lienzo-inspector textarea');
    await expect(title).toBeFocused();
    await title.fill('Acceso del equipo');
    await title.press('Tab');
    await next.click();
    await expect(action).toHaveText('Abrir Prototipo');
    await action.click();
    await proto('kit').click();
    await proto('brand-ink').fill(original.brand.background);
    await proto('brand-contrast-suggest').click();
    await expect(proto('brand-ink')).not.toHaveValue(original.brand.background);
    expect((await read()).brand).toEqual(original.brand);
    await page.getByRole('button', { name: 'Descartar cambios', exact: true }).click();
    await proto('kit').click();
    await proto('create').click();
    const surface = proto('surface');
    await expect(surface).toHaveAttribute('data-mode', 'review');
    await expect(proto('enable-agent')).toBeVisible();
    await expect(page.getByTestId('chat-prompt')).toHaveCount(0);
    expect(await providerCalls()).toEqual([]);
    await expect(surface.getByRole('heading', { name: 'Acceso del equipo' })).toBeVisible();
    await expect(surface.locator('a, input, button, [role=button], [data-proto-target]')).toHaveCount(0);
    await page.getByText('Leer los elementos y sus destinos').click();
    await expect(page.locator('.proto-reading li').filter({ hasText: 'Obligatorio' })).toHaveCount(2);
    await expect(page.locator('.proto-reading')).toContainText('Sin enlace');
    await expect(next).toBeDisabled();
    await proto('local').click();
    await next.click();
    await expect(action).toHaveText('Probar en móvil');
    await action.click();
    await expect(proto('mobile')).toHaveAttribute('aria-pressed', 'true');
    await expect(surface).toHaveAttribute('data-mode', 'preview');
    await surface.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(surface.getByRole('alert')).toHaveCount(2);
    await expect(surface.getByLabel(/Correo electrónico/)).toBeFocused();
    await expect(next).toBeDisabled();
    await expect(action).toHaveText('Reabrir prototipo');
    await action.click();
    await expect(surface.getByRole('alert')).toHaveCount(0);
    await expect(surface.getByRole('heading', { name: 'Acceso del equipo' })).toBeVisible();
    await next.click();
    const saved = await read();
    expect(saved.brand).toEqual(original.brand);
    expect(saved.prototypes).toHaveLength(1);
    await control('repeat').click();
    await expect(guide).toContainText('Práctica de acceso');
    await control('pause').click();
    await control('skip').click();
    await expect(guide).toHaveCount(0);
    await page.getByTestId('contextual-help-toggle').click();
    await page.getByTestId('help-product-guide').click();
    await expect(next).toBeEnabled();
    expect((await read()).revision).toBe(saved.revision);
    const topics = page.getByTestId('lienzo-practices');
    await topics.getByText('Más prácticas de LIENZO').click();
    await expect(topics.locator('details')).toHaveCount(7);
    expect(await providerCalls()).toEqual([]);
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
