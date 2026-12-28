import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import type { CodexProjectRequest, CodexProjectRun } from '../../packages/contracts/src/codex-project.ts';
import { createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';
import { openLienzo } from './helpers/lienzo.ts';

type FixtureGlobal = typeof globalThis & { prototypeRequests: CodexProjectRequest[] };

// Solo se sustituye el proveedor en el proceso efímero de esta prueba.
// El proyecto, los activos, LIENZO, los permisos de envío y el historial usan sus rutas reales.
function installProvider({ ipcMain }: Pick<typeof import('electron'), 'ipcMain'>) {
  const requests: CodexProjectRequest[] = [];
  const runs: CodexProjectRun[] = [];
  (globalThis as FixtureGlobal).prototypeRequests = requests;
  const model = 'gpt-5.3-codex';
  ipcMain.removeHandler('arconte:cli-agent');
  ipcMain.handle('arconte:cli-agent', (_event, method, _projectId, provider) => {
    if (method !== 'snapshot') throw new Error('La prueba solo admite el proveedor de ejemplo.');
    return { runs: [], available: false, busy: false, hasMore: false, dispatches: [], provider, activeSessionId: null };
  });
  ipcMain.removeHandler('arconte:codex');
  ipcMain.handle('arconte:codex', (_event, method: string, input) => {
    if (method === 'listModels') {
      return { models: [{ id: model, model, displayName: 'Codex de prueba', isDefault: true }],
        effectiveDefaultModel: model, cliVersion: 'fixture' };
    }
    if (method === 'snapshot') {
      return { runs: runs.filter(run => run.projectId === input), available: true, busy: false, hasMore: false, dispatches: [] };
    }
    if (method !== 'run' || requests.length >= 2) throw new Error('Consulta inesperada al proveedor de prueba.');
    const request = input as CodexProjectRequest;
    requests.push(request);
    const id = '00000000-0000-4000-8000-' + String(requests.length).padStart(12, '0');
    const changes = { 'Texto 1': requests.length === 1 ? 'Acceso seguro' : 'Usa un correo de prueba.' };
    runs.unshift({
      ...request, id, status: 'completed', threadId: id, turnId: id, profileId: 'desktop:codex',
      ...(request.dispatchId && { harnessRunId: 'desktop:' + request.dispatchId }),
      dispatchAccountKey: 'a'.repeat(64), startedAt: new Date().toISOString(), requestedModel: request.model ?? null,
      model: request.model || model, serverVersion: 'fixture', message: null,
      output: 'Revisa el texto propuesto.\n\n```json\n' + JSON.stringify({ changes }) + '\n```',
    });
  });
}

test('LIENZO convierte dos maquetas en pantallas enlazadas y recupera marca, edición y navegación al recargar', async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-prototype-'));
  const projectRoot = join(root, 'proyecto');
  const source = join(root, 'marca.png');
  let desktop: ElectronApplication | undefined;
  try {
    await mkdir(projectRoot);
    await writeFile(source, createSolidPngBuffer(40, 40, [23, 84, 109, 255]));
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    desktop = await _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'data'),
        ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
    });
    const page = await desktop.firstWindow();
    await page.setViewportSize({ width: 1440, height: 960 });
    const nav = page.getByTestId('nav-lienzo');
    await nav.waitFor();
    await desktop.evaluate(installProvider);
    const projectId = await page.evaluate(async path =>
      (await window.arconte.acp.createProject('Prueba de prototipo', path)).id, projectRoot);
    const read = () => page.evaluate(id => window.arconte.lienzo.getPrototypeStudio(id), projectId);
    const calls = () => desktop!.evaluate(() => (globalThis as FixtureGlobal).prototypeRequests);
    const control = (id: string) => page.getByTestId('prototype-' + id);
    const surface = control('surface');
    const workspace = page.locator('.prototype-workspace');
    const landing = () => surface.getByText('Acceso del equipo', { exact: true });
    const description = () => surface.getByText('Usa un correo de prueba.', { exact: true });

    async function addDocument(name: string, template: 'login' | 'dashboard') {
      await page.locator('#lienzo-new-name').fill(name);
      await page.getByRole('button', { name: 'Crear documento', exact: true }).click();
      await control('wireframe').selectOption(template);
      await expect(page.getByText(/Maqueta añadida/)).toBeVisible();
      await capture('maqueta-'+template);
      await control('from-frame').click();
      await expect(workspace).toBeVisible();
    }

    async function propose(message?: string) {
      const prompt = workspace.getByTestId('chat-prompt');
      if (message) await prompt.fill(message);
      else await expect(prompt).not.toHaveValue('');
      const approve = workspace.getByRole('checkbox', { name: /Compartir esta selección/ });
      const send = workspace.getByTestId('chat-send');
      await expect(approve).not.toBeChecked();
      await expect(send).toBeDisabled();
      await approve.check();
      await send.click();
      const apply = workspace.getByRole('button', { name: 'Aplicar cambios', exact: true });
      await expect(apply).toBeVisible();
      return apply;
    }

    async function navigate() {
      await expect(surface).toHaveAttribute('data-mode', 'preview');
      await expect(landing()).toBeVisible();
      const email = surface.getByLabel(/Correo electrónico/);
      const password = surface.getByLabel(/Contraseña/);
      const enter = surface.getByRole('button', { name: 'Entrar', exact: true });
      await enter.click();
      await expect(surface.locator('[data-proto-error]:visible')).toHaveCount(2);
      await expect(email).toBeFocused();
      await email.fill('demo@example.org');
      await password.fill('corta');
      await enter.click();
      await expect(password).toHaveAttribute('aria-invalid', 'true');
      await expect(password).toBeFocused();
      await password.fill('Prueba01');
      await password.press('Enter');
      await expect(surface.getByText('Panel de actividad', { exact: true })).toBeVisible();
      await surface.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
      await expect(landing()).toBeVisible();
      await expect(email).toHaveValue('');
      await expect(password).toHaveValue('');
    }

    const capture = async (name: string) => {
      await page.evaluate(() => window.scrollTo(0,0));
      if (name === 'conversion' || name === 'edicion') {
        const box = await surface.boundingBox();
        expect(box?.x).toBeLessThan(400);
        expect(box?.y).toBeLessThan(500);
        expect(box!.x + box!.width).toBeLessThanOrEqual((await workspace.locator('.proto-chat').boundingBox())!.x);
      }
      await page.screenshot({ path: info.outputPath(name + '.png'), scale: 'css', animations:'disabled' });
    };
    await openLienzo(page, '1.0');
    await addDocument('Entrada del equipo', 'login');
    await control('kit').click();
    await control('brand-name').fill('Taller Norte');
    await control('brand-primary').fill('#17546D');
    await control('kit').click();
    await control('kit').click();
    await expect(control('brand-name')).toHaveValue('Taller Norte');
    await control('brand-heading-font').selectOption('Verdana');
    await control('brand-radius').fill('12');
    await desktop.evaluate(({ dialog }, file) => {
      const original = dialog.showOpenDialog;
      Object.assign(dialog, { showOpenDialog: async () => {
        Object.assign(dialog, { showOpenDialog: original });
        return { canceled: false, filePaths: [file] };
      } });
    }, source);
    await control('brand-pick-logo').click();
    await expect(control('brand-preview').locator('img')).toBeVisible();
    await capture('kit');
    await control('brand-save').click();
    await expect.poll(async () => (await read()).brand).toMatchObject({
      name: 'Taller Norte', primary: '#17546D', headingFont: 'Verdana', radius: 12,
      logoPath: expect.stringMatching(/^assets\/lienzo\/[a-f0-9]{64}\.png$/),
      logoSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const brand = (await read()).brand;
    await control('create').click();
    const create = await propose();
    expect((await read()).prototypes).toHaveLength(0);
    await capture('conversion');
    await create.click();
    await expect(surface).toHaveAttribute('data-mode', 'edit');
    await surface.getByText('Acceso seguro', { exact: true }).click();
    await expect(control('text')).toHaveValue('Acceso seguro');
    await control('text').fill('Acceso del equipo');
    await control('preview').click();
    await control('edit').click();
    await surface.getByText('Acceso seguro', { exact:true }).click();
    await expect(control('text')).toHaveValue('Acceso del equipo');
    await control('apply').click();
    await expect(landing()).toBeVisible();
    await expect.poll(async () => (await read()).prototypes[0]?.screens[0]?.elements[0]?.text).toBe('Acceso del equipo');

    // A draft made before integration must not replace the connection created in the next revision.
    await surface.getByText('Entrar', { exact: true }).click();
    await expect(control('text')).toHaveValue('Entrar');
    await control('text').fill('Acceder al panel');
    await control('back').click();
    await page.getByLabel('Documento de LIENZO', { exact: true }).selectOption('');
    await addDocument('Resumen del equipo', 'dashboard');
    await control('integrate').click();
    await capture('integracion');
    await control('local').click();
    await expect.poll(async () => (await read()).prototypes[0]?.screens.length).toBe(2);
    const combined = await read();
    expect(combined.prototypes).toHaveLength(1);
    const prototype = combined.prototypes[0]!;
    const login = prototype.screens.find(screen => screen.kind === 'login')!;
    const dashboard = prototype.screens.find(screen => screen.kind === 'dashboard')!;
    expect(login.sourceDocumentId).not.toBe(dashboard.sourceDocumentId);
    expect(prototype.startId).toBe(login.id);
    expect(login.elements.find(item => item.text === 'Entrar')?.targetId).toBe(dashboard.id);
    expect(dashboard.elements.find(item => item.text === 'Cerrar sesión')?.targetId).toBe(login.id);
    expect(await calls()).toHaveLength(1);
    await expect(control('integrate')).toHaveCount(0);
    await control('existing').click();
    expect((await read()).prototypes).toEqual(combined.prototypes);
    await capture('panel');

    await control('screen').selectOption({ label: 'Acceso' });
    await surface.getByText('Entrar', { exact: true }).click();
    await expect(control('text')).toHaveValue('Acceder al panel');
    await control('keep').click();
    await expect(control('link')).toHaveValue(dashboard.id);
    await control('apply').click();
    await expect(surface.getByText('Acceder al panel', { exact: true })).toBeVisible();
    await expect.poll(async () => (await read()).prototypes[0]?.screens.find(item => item.id === login.id)
      ?.elements.find(item => item.text === 'Acceder al panel')?.targetId).toBe(dashboard.id);
    await control('undo').click();
    await expect(surface.getByText('Entrar', { exact: true })).toBeVisible();
    await expect.poll(async () => (await read()).prototypes).toEqual(combined.prototypes);
    await control('preview').click();
    await control('mobile').click();
    await expect(surface.getByText('Taller Norte', { exact: true })).toBeVisible();
    await expect(surface.locator('img.pt-logo')).toBeVisible();
    await expect(surface).toHaveClass(/\bis-mobile\b/);
    await surface.screenshot({ path: info.outputPath('prototype-mobile.png'), scale: 'css' });
    await navigate();
    await control('desktop').click();
    await expect(surface).not.toHaveClass(/\bis-mobile\b/);
    await control('edit').click();
    await surface.getByText('Usa datos de ejemplo.', { exact: true }).click();
    await expect(control('text')).toHaveValue('Usa datos de ejemplo.');
    await control('text').fill('Mi borrador pendiente');
    await control('chat').click();
    const edit = await propose('Aclara que debo usar un correo de prueba.');
    expect((await read()).prototypes).toEqual(combined.prototypes);
    await capture('edicion');
    await edit.click();
    await expect(description()).toBeVisible();
    await expect(landing()).toBeVisible();

    if ((await control('chat').getAttribute('aria-pressed')) === 'true') await control('chat').click();
    await description().click();
    await expect(control('apply')).toBeDisabled();
    await expect(control('draft-text')).toBeVisible();
    await expect(control('text')).toBeDisabled();
    await control('current-text').click();
    await expect(control('text')).toBeEnabled();
    await expect(control('text')).toHaveValue('Usa un correo de prueba.');
    const savedText = async () => (await read()).prototypes[0]?.screens
      .find(screen => screen.id === login.id)?.elements.find(item => item.kind === 'text')?.text;
    await expect.poll(savedText).toBe('Usa un correo de prueba.');
    await control('undo').click();
    await expect.poll(savedText).toBe('Usa datos de ejemplo.');
    await control('redo').click();
    await expect.poll(savedText).toBe('Usa un correo de prueba.');
    const saved = await read();
    expect(saved.brand).toEqual(brand);
    expect(JSON.stringify(saved)).not.toMatch(/Prueba01|demo@example\.org/);

    await control('code').click();
    const sourceText = () => control('source').evaluate(node =>
      node instanceof HTMLTextAreaElement ? node.value : node.textContent ?? '');
    await expect.poll(sourceText).toContain('Usa un correo de prueba.');
    const code = await sourceText();
    expect(code).toContain('Acceso del equipo');
    expect(code).toContain('Panel de actividad');
    expect(code).not.toMatch(/Prueba01|demo@example\.org/);

    await capture('codigo');
    const [isolated] = await Promise.all([desktop.waitForEvent('window'), control('window').click()]);
    await expect(isolated.getByText('Acceso del equipo', {exact:true})).toBeVisible();
    for (const width of [1120,390,1120]) {
      if (await isolated.evaluate(() => window.innerWidth) !== width) {
        await control(width===390 ? 'mobile' : 'desktop').click();
        await Promise.all([isolated.waitForEvent('domcontentloaded'),control('window').click()]);
      }
      await expect.poll(() => isolated.evaluate(() => window.innerWidth)).toBe(width);
      await expect(isolated.getByText('Acceso del equipo',{exact:true})).toBeVisible();
      expect(await isolated.evaluate(() => [typeof window.arconte,typeof require,typeof process])).toEqual(['undefined','undefined','undefined']);
      expect(await isolated.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await isolated.evaluate(() => fetch('https://example.invalid/').then(()=>false,()=>true))).toBe(true);
      await isolated.getByRole('button',{name:'Entrar'}).click();
      await expect(isolated.locator('[data-proto-error]:visible')).toHaveCount(2);
      await isolated.getByLabel(/Correo electrónico/).fill('demo@example.org');
      await isolated.getByLabel(/Contraseña/).fill('Prueba01');
      await isolated.getByRole('button',{name:'Entrar'}).click();
      await expect(isolated.getByText('Panel de actividad',{exact:true})).toBeVisible();
      await isolated.screenshot({ path: info.outputPath('ventana-'+width+'.png'), scale:'css' });
      await isolated.getByRole('button',{name:'Cerrar sesión'}).click();
    }
    await isolated.close();
    await page.reload();
    await openLienzo(page, '1.0');
    await page.getByTestId('lienzo-prototype').click();
    await control('screen').selectOption({ label: 'Acceso' });
    await control('preview').click();
    await control('desktop').click();
    await expect(description()).toBeVisible();
    await expect(landing()).toBeVisible();
    await expect(surface.locator('img.pt-logo')).toBeVisible();
    await surface.screenshot({ path: info.outputPath('prototype-reopened.png'), scale: 'css' });
    await navigate();
    for (const width of [1440,1280,1024,720,640]) {
      await page.setViewportSize({width,height:900});
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await capture('reapertura-'+width);
    }
    expect(await read()).toEqual(saved);
    const sent = await calls();
    expect(sent).toHaveLength(2);
    for (const request of sent) {
      expect(request).toMatchObject({ projectId, file: '', sandboxMode: 'read-only', ephemeral: true });
      expect(request.prompt).not.toContain(projectRoot);
      expect(request.prompt).not.toContain(brand.logoPath!);
      expect(request.prompt).not.toMatch(/Prueba01|demo@example\.org/);
    }

    // Undo the type change with a pending destination. Only an explicit choice
    // may drop the connection or restore its button.
    await page.setViewportSize({width:1440,height:960});
    await control('edit').click();
    await description().click();
    const role = workspace.getByRole('combobox', { name:'Función', exact:true });
    await expect(role).toBeVisible();
    await role.selectOption('button');
    await control('apply').click();
    const savedDescription = async () => (await read()).prototypes[0]?.screens.find(item=>item.id === login.id)
      ?.elements.find(item=>item.text === 'Usa un correo de prueba.');
    await expect.poll(savedDescription).toMatchObject({ kind:'button' });
    await description().click();
    await control('link').selectOption(dashboard.id);
    await control('undo').click();
    await expect.poll(savedDescription).toMatchObject({ kind:'text' });
    await description().click();
    await expect(control('apply')).toBeDisabled();
    await expect(workspace.locator('.proto-conflict')).toContainText('Panel');
    await control('draft-kind').click();
    await control('keep').click();
    await expect(control('link')).toHaveValue(dashboard.id);
    await control('apply').click();
    await expect.poll(savedDescription).toMatchObject({ kind:'button', targetId:dashboard.id });
    await control('undo').click();
    await expect.poll(async () => (await read()).prototypes).toEqual(saved.prototypes);

    // Choosing the saved role also restores its existing link, without losing
    // an independent edit to the caption.
    const enterCaption = () => surface.getByText('Entrar', {exact:true});
    await enterCaption().click();
    await role.selectOption('text');
    await control('apply').click();
    const savedEnter = async () => (await read()).prototypes[0]?.screens.find(item=>item.id === login.id)
      ?.elements.find(item=>item.id === login.elements.find(original=>original.text === 'Entrar')?.id);
    await expect.poll(savedEnter).toMatchObject({ kind:'text' });
    await enterCaption().click();
    await role.selectOption('email');
    await workspace.getByLabel('Obligatorio', {exact:true}).check();
    await control('text').fill('Abrir panel');
    await control('undo').click();
    await expect.poll(savedEnter).toMatchObject({ kind:'button', targetId:dashboard.id });
    await enterCaption().click();
    await control('current-kind').click();
    await control('keep').click();
    await expect(control('link')).toHaveValue(dashboard.id);
    await control('apply').click();
    await expect.poll(savedEnter).toMatchObject({ kind:'button', targetId:dashboard.id, text:'Abrir panel' });
    expect((await savedEnter())?.required).toBeUndefined();
    await control('undo').click();
    await expect.poll(async () => (await read()).prototypes).toEqual(saved.prototypes);
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
