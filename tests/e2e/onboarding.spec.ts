import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';

test('inspects local clients and reopens a persisted synthetic task', async ({}, testInfo) => {
  const retainedData = process.env.ARCONTE_E2E_DATA_DIR;
  const data = retainedData ?? await mkdtemp(join(tmpdir(), 'arconte-e2e-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  let desktop: ElectronApplication | undefined;
  const launch = () => _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: data },
  });
  try {
    desktop = await launch();
    const window = await desktop.firstWindow();
    await window.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Tu espacio de trabajo' })).toBeVisible();
    await window.getByRole('combobox', { name: 'Aspecto' }).selectOption('light');
    await expect(window.locator('html')).toHaveAttribute('data-theme', 'light');
    const context = window.getByRole('button', { name: 'Entorno', exact: true });
    if (await context.getAttribute('aria-expanded') !== 'true') await context.click();
    await expect(window.getByRole('heading', { name: 'Clientes de agentes' })).toBeVisible();
    await context.click();
    await expect(window.getByRole('heading', { name: 'Entorno local' })).toBeHidden();
    await context.click();
    await expect(window.getByRole('heading', { name: 'Entorno local' })).toBeVisible();
    const blocked = await window.evaluate(async () => {
      const original = location.href;
      history.replaceState(null, '', '#unexpected');
      try {
        await globalThis.window.arconte.inspect();
        return false;
      } catch (error) {
        return String(error).includes('untrusted IPC sender');
      } finally {
        history.replaceState(null, '', original);
      }
    });
    expect(blocked).toBe(true);
    await window.screenshot({ path: testInfo.outputPath('onboarding.png') });
    await window.getByRole('button', { name: 'Abrir tareas' }).click();
    await expect(window.getByRole('heading', { name: 'Tareas locales', exact: true })).toBeVisible();
    await window.getByLabel('Título').fill('Tarea sintética de E1');
    await window.getByRole('button', { name: 'Guardar tarea' }).click();
    await expect(window.getByRole('list', { name: 'Tareas guardadas' })).toContainText('Tarea sintética de E1');
    await window.screenshot({ path: testInfo.outputPath('tareas.png') });
    await desktop.close();
    const header = readFileSync(join(data, 'arconte.sqlite'));
    expect(header.readUInt32BE(68)).toBe(0x4152434f);
    expect(header.readUInt32BE(60)).toBe(1);
    if (!retainedData) expect(existsSync(join(data, '.arconte-data-root'))).toBe(false);

    desktop = await launch();
    const reopened = await desktop.firstWindow();
    await reopened.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(reopened.getByRole('combobox', { name: 'Aspecto' })).toHaveValue('light');
    await expect(reopened.locator('html')).toHaveAttribute('data-theme', 'light');
    await reopened.getByRole('button', { name: 'Abrir tareas' }).click();
    await expect(reopened.getByRole('list', { name: 'Tareas guardadas' })).toContainText('Tarea sintética de E1');
    const search = reopened.getByRole('searchbox', { name: 'Buscar tareas' });
    await search.fill('sin coincidencias');
    await expect(reopened.getByText('Ninguna tarea coincide con la búsqueda.')).toBeVisible();
    await search.fill('sintetica');
    await expect(reopened.getByRole('list', { name: 'Tareas guardadas' })).toContainText('Tarea sintética de E1');
    await reopened.getByRole('list', { name: 'Tareas guardadas' }).getByRole('button', { name: /Tarea sintética de E1/ }).click();
    await expect(reopened.getByRole('heading', { name: 'Tarea sintética de E1', exact: true })).toBeFocused();
    await expect(reopened.getByText('Tarea guardada en este equipo', { exact: true })).toBeVisible();
  } finally {
    await desktop?.close();
    if (!retainedData) await rm(data, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('interactive onboarding guide steps through all views and persists dismissal', async ({}, testInfo) => {
  const data = await mkdtemp(join(tmpdir(), 'arconte-onboarding-guide-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: data, ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none' },
  });
  try {
    const window = await desktop.firstWindow();
    await window.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Cómo funciona ARCONTE' })).toBeVisible();
    await expect(window.getByText('Paso 1 de 6')).toBeVisible();
    await expect(window.getByText(/Empieza con un agente o combina varios en el mismo proyecto/)).toBeVisible();
    const menu = await desktop.evaluate(({ Menu, app }) => ({
      packaged: app.isPackaged,
      items: Menu.getApplicationMenu()?.items.map(entry => ({
        name: entry.label.replace('&', ''),
        actions: entry.submenu?.items.filter(action => action.type !== 'separator').map(action => action.label.replace('&', '')),
      })),
    }));
    if (process.platform !== 'darwin') {
      expect(menu.items?.map(item => item.name)).toEqual(['Archivo', 'Editar', 'Ver', 'Ventana']);
      expect(menu.items?.find(item => item.name === 'Editar')?.actions).toContain('Seleccionar todo');
      const view = menu.items?.find(item => item.name === 'Ver')?.actions;
      expect(view).toContain('Pantalla completa');
      expect(view?.includes('Herramientas de desarrollo')).toBe(!menu.packaged);
    }
    // Measure before a click or focus operation can scroll the button into view.
    const next = window.getByRole('button', { name: 'Siguiente paso', exact: true });
    for (const [width, height] of [[720, 480], [1280, 720], [1080, 720], [1058, 638]] as const) {
      await window.setViewportSize({ width, height });
      await expect(next).toBeInViewport({ ratio: 1 });
      expect(await next.evaluate(button => {
        const { left, right, top, bottom } = button.getBoundingClientRect();
        return button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight &&
          [left + 6, (left + right) / 2, right - 6].every(x =>
            [top + 6, (top + bottom) / 2, bottom - 6].every(y => button.contains(document.elementFromPoint(x, y))));
      }), `Siguiente paso completo y sin solapes en ${width} × ${height}`).toBe(true);
    }
    await window.screenshot({ path: testInfo.outputPath('onboarding-guide-step1.png'), fullPage: true });
    await next.press('Enter');
    await expect(window.getByText('Paso 2 de 6')).toBeVisible();
    await expect(window.getByText(/Inicia sesión en el cliente que elijas.*modelo por API/)).toBeVisible();
    await expect(window.getByRole('heading', { name: 'Prueba con tu primer encargo' })).toBeVisible();
    const clients = window.getByRole('list', { name: 'Clientes detectados en el recorrido' });
    const tools = await window.evaluate(async () => (await globalThis.window.arconte.inspect()).tools.map(tool => tool.id));
    expect(tools.length).toBeGreaterThan(0);
    await expect(clients.getByRole('listitem')).toHaveCount(tools.length);
    for (const id of tools) await expect(clients.getByText(id, { exact: true })).toBeVisible();
    await window.screenshot({ path: testInfo.outputPath('onboarding-guide-step2.png'), fullPage: true });
    await window.getByRole('button', { name: 'Siguiente paso' }).click();
    await expect(window.getByText('Paso 3 de 6')).toBeVisible();
    await expect(window.getByRole('button', { name: 'Migrar conversaciones y proyectos' })).toBeEnabled();
    await window.getByRole('button', { name: 'Elegir ubicación manual' }).click();
    const migration = window.getByRole('dialog', { name: 'Elegir la ubicación de tus archivos' });
    await expect(migration).toBeVisible();
    await expect(migration.getByRole('button', { name: 'Registrar carpetas' })).toBeDisabled();
    await migration.getByRole('button', { name: 'Cancelar' }).click();
    for (const type of ['skills', 'plugins']) {
      const action = window.getByRole('button', { name: 'Migrar ' + type, exact: true });
      await action.click();
      await expect(window.getByRole('dialog', { name: 'Importar ' + type, exact: true })).toBeVisible();
      await window.keyboard.press('Escape');
      await expect(action).toBeFocused();
    }
    await window.getByRole('button', { name: 'Siguiente paso' }).click();
    await expect(window.getByText('Paso 4 de 6')).toBeVisible();
    const products = window.getByRole('list', { name: 'Productos de ARCONTE' });
    await expect(products.getByRole('listitem')).toHaveCount(2);
    const connectors = window.getByRole('note').filter({ hasText: 'Conectores' });
    await expect(connectors).toBeVisible();
    for (const name of ['LIENZO', 'FORJA']) {
      const item = products.getByRole('listitem').filter({ has: window.getByRole('heading', { name, exact: true }) });
      const description = await item.locator('p').innerText();
      expect(description).not.toEqual('');
      await expect(item.getByRole('button', { name: 'Abrir ' + name, exact: true })).toHaveAccessibleDescription(description);
    }
    for (const width of [1920, 720, 460, 1280]) {
      await window.setViewportSize({ width, height: 920 });
      const [lienzo, forge] = await products.getByRole('listitem').evaluateAll(items => items.map(item => {
        const button = item.querySelector('button')!;
        const action = button.getBoundingClientRect();
        const title = item.querySelector('h4')!.getBoundingClientRect();
        const text = item.querySelector('p')!.getBoundingClientRect();
        return { top: title.top, left: title.left, actionTop: action.top, bottom: action.bottom,
          aligned: Math.abs(action.left - title.left) < 1 && text.bottom < action.top,
          fits: button.scrollWidth <= button.clientWidth && item.scrollWidth <= item.clientWidth };
      }));
      expect(lienzo!.aligned && forge!.aligned && lienzo!.fits && forge!.fits, 'Alineación y espacio a ' + width).toBe(true);
      if (width >= 1280) {
        expect(forge!.left).toBeGreaterThan(lienzo!.left);
        expect(forge!.actionTop).toBeCloseTo(lienzo!.actionTop, 0);
      } else {
        expect(forge!.top).toBeGreaterThan(lienzo!.bottom);
      }
      expect((await connectors.boundingBox())!.y).toBeGreaterThan(forge!.bottom);
    }
    const openLienzo = products.getByRole('button', { name: 'Abrir LIENZO' });
    const openForge = products.getByRole('button', { name: 'Abrir FORJA' });
    await openLienzo.press('Enter');
    await expect(window.getByTestId('lienzo-workspace')).toBeVisible();
    await window.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(window.getByText('Paso 4 de 6')).toBeVisible();
    await expect(openLienzo).toBeFocused();
    await window.keyboard.press('Tab');
    await expect(openForge).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(window.getByTestId('guide-forge')).toBeVisible();
    await window.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(window.getByText('Paso 4 de 6')).toBeVisible();
    await expect(openForge).toBeFocused();
    await window.getByRole('button', { name: 'Siguiente paso' }).click();
    await expect(window.getByText('Paso 5 de 6')).toBeVisible();
    await window.getByRole('button', { name: 'Siguiente paso' }).click();
    await expect(window.getByText('Paso 6 de 6')).toBeVisible();
    await expect(window.getByText(/Un agente independiente verifica los resultados/)).toBeVisible();
    await window.getByRole('button', { name: 'Finalizar recorrido' }).click();
    await expect(window.getByRole('button', { name: 'Ver recorrido de bienvenida' })).toBeVisible();
    await window.reload();
    await expect(window.getByTestId('nav-direct-chat')).toHaveAttribute('aria-current','page');
    await window.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(window.getByRole('button', { name: 'Ver recorrido de bienvenida' })).toBeVisible();
    await window.getByRole('button', { name: 'Ver recorrido de bienvenida' }).click();
    await expect(window.getByRole('heading', { name: 'Cómo funciona ARCONTE' })).toBeVisible();
    await window.setViewportSize({ width: 640, height: 800 });
    const stepPicker = window.getByRole('combobox', { name: 'Elegir paso del recorrido' });
    await expect(stepPicker).toBeVisible();
    await stepPicker.selectOption({ label: 'Trae tu trabajo' });
    await expect(window.getByRole('heading', { name: 'Trae tus conversaciones y proyectos' })).toBeFocused();
    await expect(window.getByRole('button', { name: 'Migrar conversaciones y proyectos' })).toBeEnabled();
  } finally {
    await desktop.close();
    await rm(data, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('onboarding previews folders before registering projects from detected and manual histories', async ({}, testInfo) => {
  test.skip(!!process.env.ARCONTE_E2E_EXECUTABLE, 'Uses development-only overrides for isolated history roots');
  const temp = await realpath(tmpdir());
  const prefix = 'arconte-onboarding-import-';
  const profile = await realpath(await mkdtemp(join(temp, prefix)));
  const gemini = join(profile, '.gemini');
  const automaticRoot = join(profile, 'Primer proyecto');
  const manualRoot = join(profile, 'Otro proyecto');
  // El perfil vive en la carpeta temporal: ARCONTE usa otra durante la prueba para poder distinguirlas.
  const temporary = join(profile, 'Temp');
  const temporaryRoot = join(temporary, 'Prueba suelta');
  const chats = join(gemini, 'tmp', 'primer-proyecto', 'chats');
  const automaticFile = join(chats, 'session-example.json');
  const manualFile = join(profile, 'historial-movido.json');
  const history = (sessionId: string, cwd: string) => JSON.stringify({
    sessionId, cwd, messages: [{ id: sessionId + '-message', type: 'user', content: 'Una conversación de prueba' }],
  });
  let desktop: ElectronApplication | undefined;
  try {
    await Promise.all([mkdir(chats, { recursive: true }), mkdir(automaticRoot), mkdir(manualRoot), mkdir(temporaryRoot, { recursive: true })]);
    await Promise.all([
      writeFile(automaticFile, history('auto-test', automaticRoot)), writeFile(manualFile, history('manual-test', manualRoot)),
      writeFile(join(chats, 'session-temporal.json'), history('temporary-test', temporaryRoot)),
    ]);
    desktop = await _electron.launch({ args: ['.'], env: {
      ...process.env, ARCONTE_DATA_DIR: join(profile, 'data'), ARCONTE_GEMINI_MEMORY_ROOT: gemini,
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none',
      ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', TEMP: temporary, TMP: temporary, LOCALAPPDATA: profile,
    } });
    const window = await desktop.firstWindow();
    await window.getByRole('button', { name: 'Inicio', exact: true }).click();
    await window.setViewportSize({ width: 1440, height: 900 });
    await window.getByRole('navigation', { name: 'Pasos del recorrido de bienvenida' })
      .getByRole('button', { name: 'Trae tu trabajo', exact: true }).click();
    await window.getByRole('button', { name: 'Migrar conversaciones y proyectos' }).click();
    const importHistories = window.getByRole('button', { name: 'Importar historiales', exact: true });
    await importHistories.click();
    const review = window.getByRole('dialog', { name: 'Elige las carpetas que quieres guardar' });
    await expect(review).toBeVisible();
    await expect(review.getByRole('checkbox')).toHaveCount(1);
    await expect(review.getByRole('checkbox')).not.toBeChecked();
    await expect(review.getByRole('button', { name: 'Guardar selección (0)' })).toBeDisabled();
    await review.getByRole('button', { name: 'Solo conservar historiales' }).click();
    expect(await window.evaluate(async () => (await globalThis.window.arconte.acp.snapshot()).projects)).toHaveLength(0);
    await expect(window.getByText('Conversaciones nuevas: 2. Mensajes nuevos: 2.')).toBeVisible();
    await window.getByRole('button', { name: 'Migrar conversaciones y proyectos' }).click();
    await importHistories.click();
    await review.getByRole('checkbox').check();
    await review.screenshot({ path: testInfo.outputPath('onboarding-folder-selection.png') });
    await review.getByRole('button', { name: 'Guardar selección (1)' }).click();
    await expect(window.getByText('Proyectos añadidos: 1. Proyectos que ya tenías: 0.')).toBeVisible();
    await expect(window.getByText('Conversaciones nuevas: 0. Mensajes nuevos: 0.')).toBeVisible();
    await expect(window.getByText('Omitimos una carpeta (temporales,')).toBeVisible();
    await window.locator('.onboarding-guide').screenshot({ path: testInfo.outputPath('onboarding-automatic-import.png') });
    await desktop.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, manualFile);
    await window.getByRole('button', { name: 'Elegir ubicación manual' }).click();
    const migration = window.getByRole('dialog', { name: 'Elegir la ubicación de tus archivos' });
    await migration.getByLabel('Cliente de origen').selectOption('gemini');
    await migration.getByRole('button', { name: 'Elegir archivos de historial' }).click();
    await expect(review.getByRole('checkbox')).not.toBeChecked();
    await review.getByRole('checkbox').check();
    await review.getByRole('button', { name: 'Guardar selección (1)' }).click();
    await expect(migration).toBeHidden();
    await expect(review).toBeHidden();
    const rows = await window.evaluate(async () => ({
      projects: (await globalThis.window.arconte.acp.snapshot()).projects,
      conversations: (await globalThis.window.arconte.contextMemory.getSnapshot()).conversations,
    }));
    expect(rows.projects).toHaveLength(2);
    expect(rows.conversations).toHaveLength(3);
    expect(rows.conversations.map(row => row.classification.projectId).filter(id => id !== null).sort()).toEqual(rows.projects.map(row => row.id).sort());

    const projects = () => window.evaluate(async () => (await globalThis.window.arconte.acp.snapshot()).projects);
    const removed = rows.projects.find(row => row.root === automaticRoot)!;
    const archived = async () => (await window.evaluate(async () => (await globalThis.window.arconte.organization.snapshot()).entities))
      .filter(row => row.source?.nativeId === removed.id).map(row => row.archivedAt !== null);
    expect(await archived()).toEqual([false, false]);
    await window.getByRole('button', { name: 'Abrir proyectos con agente' }).click();
    await window.getByLabel('Proyecto', { exact: true }).selectOption({ label: 'Primer proyecto' });
    const remove = window.getByRole('button', { name: 'Quitar proyecto' });
    const confirmation = window.getByRole('dialog', { name: '¿Quitar «Primer proyecto» de ARCONTE?' });
    await remove.click();
    await expect(confirmation).toContainText('La carpeta y sus archivos se quedan en tu equipo.');
    await confirmation.screenshot({ path: testInfo.outputPath('project-remove.png') });
    await confirmation.getByRole('button', { name: 'Cancelar' }).click();
    await expect(remove).toBeFocused();
    expect(await projects()).toHaveLength(2);
    await remove.click();
    await confirmation.getByRole('button', { name: 'Quitar proyecto' }).click();
    await expect(window.getByText('Se quitó «Primer proyecto». Su carpeta sigue en tu equipo.', { exact: true })).toBeVisible();
    await window.screenshot({ path: testInfo.outputPath('project-removed.png') });
    expect((await projects()).map(row => row.root)).toEqual([manualRoot]);
    expect(existsSync(automaticRoot)).toBe(true);
    expect(await archived()).toEqual([true, true]);

    await window.getByRole('button', { name: 'Inicio', exact: true }).click();
    await window.getByRole('button', { name: 'Migrar conversaciones y proyectos' }).click();
    await importHistories.click();
    await expect(window.getByText('Omitimos 2 carpetas (temporales,')).toBeVisible();
    await expect(window.getByText('Proyectos añadidos: 0. Proyectos que ya tenías: 0.')).toBeVisible();
    expect(await projects()).toHaveLength(1);
    const restored = await window.evaluate(path => globalThis.window.arconte.acp.createProject('Primer proyecto', path), automaticRoot);
    expect(restored.id).toBe(removed.id);
    expect(await archived()).toEqual([false, false]);
  } finally {
    await desktop?.close();
    if (dirname(profile) === temp && basename(profile).startsWith(prefix)) await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
