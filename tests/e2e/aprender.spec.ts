import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { _electron, expect, test } from '@playwright/test';

test('La práctica de delegación y el mapa enseñan pasos sin enviar datos ni iniciar una tarea', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-aprender-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: {
      ...process.env, ARCONTE_DATA_DIR: root, ARCONTE_CODEX_MEMORY_ROOT: 'none',
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none',
      ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none',
    },
  });
  try {
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const practice = button('Practicar una delegación');
    const map = button('Mapa de funciones');
    await page.setViewportSize({ width: 1440, height: 920 });
    await expect(practice).toBeVisible();
    const before = await page.evaluate(() => window.arconte.acp.snapshot());
    await desktop.evaluate(({ ipcMain }, snapshot) => {
      const calls: string[] = [];
      (globalThis as typeof globalThis & { practiceCalls: string[] }).practiceCalls = calls;
      for (const channel of ['arconte:acp', 'arconte:codex', 'arconte:cli-agent']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, method: string) => {
          if (channel === 'arconte:acp' && method === 'snapshot') return snapshot;
          calls.push(channel + '.' + method);
          throw new Error('El ejercicio debe ser local.');
        });
      }
    }, before);
    await page.locator('.onboarding-guide').screenshot({ path: info.outputPath('inicio.png') });
    await practice.press('Enter');
    const exercise = page.getByRole('dialog', { name: 'Practicar una delegación' });
    const choose = (name: string) => exercise.getByRole('button', { name, exact: true }).press('Enter');
    await expect(exercise.getByRole('heading', { level: 3 })).toBeFocused();
    await expect(exercise).toContainText('Simulación local');
    await choose('Tareas');
    await expect(exercise.getByRole('status')).toContainText('pendiente privado');
    await choose('Proyectos');
    await choose('Rechazar lectura');
    await expect(exercise.getByRole('status')).toContainText('lectura queda pendiente');
    await choose('Permitir esta lectura');
    await expect(exercise).toContainText('cambiar la fecha');
    await expect(exercise.getByRole('button', { name: 'Rechazar el cambio' })).toHaveAttribute('data-decision', 'deny');
    await expect(exercise.getByRole('button', { name: 'Permitir el cambio' })).toHaveAttribute('data-decision', 'allow');
    for (const theme of ['dark', 'light']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      const decisions = exercise.locator('.decision-button');
      await expect(decisions).toHaveCount(2);
      await expect.poll(() => decisions.evaluateAll(nodes => {
        function luminance(rgb: string) {
          const values = rgb.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
          if (!values) throw new Error('Se esperaba un color opaco en sRGB.');
          return values.slice(1).reduce((sum, channel, i) => {
            const c = Number(channel) / 255;
            return sum + [0.2126, 0.7152, 0.0722][i]! * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
          }, 0);
        }
        return Math.min(...nodes.map(node => {
          const style = getComputedStyle(node);
          const a = luminance(style.color), b = luminance(style.backgroundColor);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        }));
      }), 'Contraste de ambas decisiones en ' + theme).toBeGreaterThanOrEqual(4.5);
      await exercise.screenshot({ path: info.outputPath('decision-' + theme + '.png') });
    }
    await exercise.screenshot({ path: info.outputPath('decision.png') });
    await choose('Permitir el cambio');
    await expect(exercise.getByRole('status')).toContainText('Una escritura');
    await choose('Rechazar el cambio');
    await expect(exercise).toContainText('línea 3');
    await choose('Repetir práctica');
    await expect(exercise.getByRole('heading', { level: 3 })).toContainText('1 de 4');
    await page.keyboard.press('Escape');
    await expect(practice).toBeFocused();

    await map.click();
    const index = page.getByRole('dialog', { name: 'Mapa de funciones' });
    const search = index.getByRole('searchbox', { name: 'Buscar una función' });
    await expect(search).toBeFocused();
    await expect(index.locator('.feature-group')).toHaveCount(7);
    await index.locator('.feature-group > summary').filter({ hasText: 'LIENZO' }).click();
    await expect(index.getByText('Conectar dos pantallas', { exact: true })).toBeVisible();
    await search.fill('zzzzzzz');
    await expect(index.getByRole('status')).toContainText('Sin resultados');
    await index.getByRole('button', { name: 'Limpiar' }).click();
    await expect(search).toBeFocused();
    await search.fill('GÉMINI');
    await index.getByText('Elegir Gemini con Antigravity').click();
    await expect(index).toContainText('Gemini · Antigravity');
    await index.screenshot({ path: info.outputPath('mapa-gemini.png') });
    await page.setViewportSize({ width: 460, height: 640 });
    await page.emulateMedia({ forcedColors: 'active' });
    await page.evaluate(() => { document.documentElement.dataset.reading = 'large'; });
    await expect.poll(() => index.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await index.screenshot({ path: info.outputPath('mapa-contraste.png') });
    expect(await desktop.evaluate(() => (globalThis as typeof globalThis & { practiceCalls: string[] }).practiceCalls)).toEqual([]);
    await search.fill('equipo agentes');
    await index.getByText('Configurar el equipo de agentes').click();
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.emulateMedia({ forcedColors: 'none' });
    await index.getByRole('button', { name: 'Abrir Configuración' }).click();
    await expect(page.getByTestId('settings-nav-team')).toHaveAttribute('aria-current', 'true');
    await button('Inicio').click();
    await expect(map).toBeFocused();
    await button('Cerrar guía').click();
    await expect(map).toBeVisible();
    const help = page.getByTestId('contextual-help-toggle');
    await help.click();
    const drawer = page.getByTestId('contextual-help-drawer');
    await drawer.getByText('Mapa de funciones', { exact: true }).click();
    await drawer.getByRole('searchbox').fill('Gemini');
    await drawer.getByText('Elegir Gemini con Antigravity').click();
    await drawer.getByRole('button', { name: 'Ver ayuda de Chat directo' }).click();
    await expect(drawer.getByRole('heading', { name: 'Chat directo · Conversar con un modelo' })).toBeFocused();
    await expect(drawer.getByRole('listitem').filter({ hasText: 'selecciona «Gemini · Antigravity»' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(help).toBeFocused();
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
