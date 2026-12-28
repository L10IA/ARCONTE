import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { _electron, test, expect } from '@playwright/test';

test('conversation renders code and Markdown, validates forms and sends once through the real service', async ({}, info) => {
  test.setTimeout(180000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-conversations-e2e-'));
  const fixturePath = join(root, 'fixture.cjs');
  await build({ entryPoints: ['tests/fixtures/conversation-workspace.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: fixturePath, external: ['electron'] });
  const desktop = await _electron.launch({ args: ['.'], env: { ...process.env, ARCONTE_DATA_DIR: root } });
  try {
    const page = await desktop.firstWindow();
    const errors: string[] = []; const requests: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
    await desktop.evaluate(({ ipcMain }, paths) => {
      const load = process.getBuiltinModule('module').createRequire(paths.fixturePath);
      (globalThis as any).conversationFixture = load(paths.fixturePath).installFixture(ipcMain, paths.root);
    }, { fixturePath, root });
    const projectRoot = await desktop.evaluate(() => (globalThis as any).conversationFixture.projectRoot);
    await page.evaluate(async path => {
      const p = await window.arconte.acp.createProject('Revisión de conversaciones', path);
      await window.arconte.acp.connect(p.id); await window.arconte.acp.configure(p.id, 'model', 'fixture');
      const t = await window.arconte.acp.createTask(p.id, 'Diseño de conversación integrado');
      await window.arconte.acp.send(t.id, 'Muestra selección múltiple');
    }, projectRoot);
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Qué quieres revisar' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Resaltado por lenguaje', exact: true })).toBeVisible();
    await expect(page.locator('.conversation-code').first().locator('.code-token').first()).toBeVisible();
    const colorCount = await page.locator('.conversation-code').first().evaluate(el => new Set([...el.querySelectorAll('.code-token')].map(t => getComputedStyle(t).color)).size);
    expect(colorCount).toBeGreaterThan(2);
    await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { (window as any).copiedCode = text; } }, configurable: true }); });
    await page.getByRole('button', { name: 'Copiar código', exact: true }).first().click();
    expect(await page.evaluate(() => (window as any).copiedCode)).toContain('export function preparar');
    expect(await page.evaluate(() => (window as any).copiedCode)).not.toContain('1  ');
    await page.getByRole('button', { name: 'Ampliar código' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.waitForTimeout(1200);
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toBeHidden();
    await page.getByRole('button', { name: 'Enviar respuesta', exact: true }).click();
    await expect(page.locator('.conversation-form [aria-invalid="true"]').first()).toBeFocused();
    await page.waitForTimeout(1200);
    await expect(page.locator('.conversation-form [aria-invalid="true"]').first()).toBeFocused();
    await page.getByLabel('Código legible', { exact: false }).check();
    await page.getByLabel('Markdown completo', { exact: false }).check();
    await page.getByLabel('También puedes responder con tus palabras').pressSequentially('Priorizar lectura y teclado.', { delay: 60 });
    await page.waitForTimeout(1200);
    await expect(page.getByLabel('También puedes responder con tus palabras')).toBeFocused();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(page.getByLabel('Código legible', { exact: false })).toBeChecked();
    await expect(page.getByLabel('También puedes responder con tus palabras')).toHaveValue('Priorizar lectura y teclado.');
    await page.locator('.conversation-form').screenshot({ path: info.outputPath('multiple-current-theme.png') });
    await page.getByRole('button', { name: 'Enviar respuesta', exact: true }).dblclick();
    await expect(page.getByRole('heading', { name: 'Respuesta recibida', exact: true })).toBeVisible();
    const state = await page.evaluate(() => window.arconte.acp.snapshot());
    expect(state.tasks[0]!.history.filter(e => e.data?.formResponse)).toHaveLength(1);
    const calls = await desktop.evaluate(() => (globalThis as any).conversationFixture.calls as string[]);
    expect(calls.filter(c => c.startsWith('Respuesta a'))).toHaveLength(1);
    expect(calls.some(c => c.startsWith('presentation:'))).toBe(true);
    const prompt = page.getByLabel('Instrucción para el agente', { exact: true });
    await prompt.fill('Muestra un formulario'); await page.getByRole('button', { name: 'Enviar instrucción', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Unos datos para empezar', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Enviar respuesta', exact: true }).click();
    await expect(page.getByLabel('Nombre del proyecto')).toBeFocused();
    await page.getByLabel('Nombre del proyecto').fill('Diseño <script>literal</script>');
    await page.getByLabel('Tipo de trabajo').selectOption('app');
    await page.getByLabel('Qué quieres conseguir').fill('Una conversación clara con código y formularios.');
    for (const theme of ['dark', 'light']) {
      await page.getByRole('combobox', { name: 'Aspecto' }).selectOption(theme);
      for (const width of [1440, 640]) {
        await page.setViewportSize({ width, height: 1000 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.locator('.acp-conversation').screenshot({ path: info.outputPath(`conversation-${theme}-${width}.png`) });
      }
    }
    await page.getByRole('button', { name: 'Enviar respuesta', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Respuesta recibida', exact: true })).toHaveCount(2);
    await expect(page.locator('.conversation-response-summary').last()).toContainText('Diseño <script>literal</script>');
    expect(await page.locator('.acp-history script').count()).toBe(0);
    await prompt.fill('Muestra selección única'); await page.getByRole('button', { name: 'Enviar instrucción', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Por dónde empezamos' })).toBeVisible();
    await page.getByRole('radio').nth(0).check(); await page.getByRole('radio').nth(1).check();
    expect(await page.getByRole('radio').evaluateAll(inputs => inputs.filter(i => (i as HTMLInputElement).checked).length)).toBe(1);
    await prompt.fill('Otra instrucción'); await page.getByRole('button', { name: 'Enviar instrucción', exact: true }).click();
    await expect(page.getByText('Esta pregunta ya no está activa. Consulta la última respuesta del agente.')).toBeVisible();
    const stored = JSON.parse(await readFile(join(root, 'acp/workspace-v1.json'), 'utf8'));
    expect(stored.tasks[0].history.filter((e: any) => e.data?.formResponse)).toHaveLength(2);
    expect(requests).toEqual([]); expect(errors).toEqual([]);
    await desktop.evaluate(async () => (globalThis as any).conversationFixture.close());
  } finally {
    await desktop.close();
    expect(dirname(resolve(root))).toBe(resolve(tmpdir()));
    expect(root).toContain('arconte-conversations-e2e-');
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
});
