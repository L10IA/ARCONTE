import { mkdtemp, mkdir, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron, expect, test } from '@playwright/test';
import type { AcpWorkspaceSnapshot } from '../../packages/contracts/src/acp-workspace.ts';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
const launch = (data: string) => _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: { ...process.env, ARCONTE_DATA_DIR: data } });

async function cleanup(path: string) {
  expect(dirname(resolve(path))).toBe(resolve(tmpdir()));
  expect(path).toContain('arconte-ux-e2e-');
  await rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}

test('real project storage: actionable folder error, focus and drafts survive navigation', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ux-e2e-'));
  const projectRoot = join(root, 'Proyecto á'); await mkdir(projectRoot);
  const secondRoot = join(root, 'Segundo proyecto'); await mkdir(secondRoot);
  const desktop = await launch(join(root, 'state'));
  try {
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await page.locator('.onboarding-intents').getByRole('button', { name: 'Delegar a un agente' }).click();
    const title = page.getByRole('heading', { name: 'Proyectos con agente' });
    await expect(title).toBeVisible();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect(title).toBeFocused();
    await page.getByLabel('Nombre del proyecto').fill('Proyecto de revisión');
    await page.getByLabel('Carpeta del proyecto').fill(join(root, 'inexistente'));
    await page.getByRole('button', { name: 'Guardar proyecto', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Elige una carpeta existente');
    await expect(page.getByLabel('Carpeta del proyecto')).toBeFocused();
    await expect(page.getByLabel('Carpeta del proyecto')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel('Nombre del proyecto')).toHaveValue('Proyecto de revisión');
    await expect(page.getByRole('alert').locator('pre')).toBeHidden();
    await page.screenshot({ path: info.outputPath('01-folder-recovery.png'), fullPage: true });
    await page.getByLabel('Carpeta del proyecto').fill(projectRoot);
    await page.getByRole('button', { name: 'Guardar proyecto', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Conectar agente', exact: true })).toBeFocused();
    await page.getByLabel('Título de la tarea').fill('Analizar CSV');
    await page.getByRole('button', { name: 'Crear tarea', exact: true }).click();
    const prompt = page.getByLabel('Instrucción para el agente', { exact: true });
    await expect(prompt).toBeFocused();
    await prompt.fill('Borrador con acentos: revisar siete tareas y veinte horas.');
    const selected = await page.getByLabel('Proyecto', { exact: true }).inputValue();
    await page.getByLabel('Título de la tarea').fill('Título pendiente del primer proyecto');
    const second = await page.evaluate(async path => {
      const project = await window.arconte.acp.createProject('Segundo proyecto', path);
      await window.arconte.acp.createTask(project.id, 'Otra tarea');
      return project.id;
    }, secondRoot);
    await page.getByLabel('Proyecto', { exact: true }).selectOption(second);
    await expect(page.getByLabel('Título de la tarea')).toHaveValue('');
    await page.getByLabel('Título de la tarea').fill('Título pendiente del segundo proyecto');
    await prompt.fill('Borrador del segundo proyecto');
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(prompt).toBeHidden();
    await page.getByRole('button', { name: 'Nueva tarea local', exact: true }).click();
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(prompt).toHaveValue('Borrador del segundo proyecto');
    await expect(page.getByLabel('Proyecto', { exact: true })).toHaveValue(second);
    await expect(page.getByLabel('Título de la tarea')).toHaveValue('Título pendiente del segundo proyecto');
    await page.getByLabel('Proyecto', { exact: true }).selectOption(selected);
    await expect(page.getByLabel('Título de la tarea')).toHaveValue('Título pendiente del primer proyecto');
    await expect(prompt).toHaveValue('Borrador con acentos: revisar siete tareas y veinte horas.');
    await page.getByRole('button', { name: 'Nuevo proyecto', exact: true }).click();
    await expect(page.getByLabel('Nombre del proyecto')).toBeFocused();
    await page.getByLabel('Nombre del proyecto').fill('Otro borrador de proyecto');
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(page.getByLabel('Nombre del proyecto')).toHaveValue('Otro borrador de proyecto');
    await page.getByRole('button', { name: 'Nuevo proyecto', exact: true }).click();
    await page.screenshot({ path: info.outputPath('02-retained-draft.png'), fullPage: true });
    expect(await page.evaluate(async () => (await window.arconte.acp.snapshot()).tasks[0]?.history.length)).toBe(0);
  } finally { await desktop.close(); await cleanup(root); }
});

test('agent UI: permissions, Markdown results, file actions, cancellation and narrow layout', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ux-e2e-'));
  const desktop = await launch(join(root, 'state'));
  const fixture: AcpWorkspaceSnapshot = {
    projects: [{ id: 'p', name: 'Revisión de pendientes', root: 'C:\\Pruebas\\Proyecto á', createdAt: new Date().toISOString(), requestedModel: 'orchestrator', confirmedModel: 'orchestrator', preferences: {}, agentVersion: 'test-fixture', executablePath: null }],
    tasks: [{ id: 't', projectId: 'p', title: 'Analizar pendientes', createdAt: new Date().toISOString(), sessionId: 's', state: 'ready', stopReason: null, requestedModel: 'orchestrator', confirmedModel: 'orchestrator', history: [] }],
    connections: [{ projectId: 'p', state: 'connected', sessionId: 's', activeTaskIds: ['t'], configOptions: [{ id: 'model', name: 'Model', category: 'model', currentValue: 'orchestrator', options: [{ value: 'orchestrator', name: 'Orchestrator (Argon)' }] }] }], approvals: [],
  };
  try {
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Tu espacio de trabajo' })).toBeVisible();
    await desktop.evaluate(({ ipcMain }, snapshot) => {
      const calls: unknown[][] = [];
      (globalThis as unknown as { uxCalls: unknown[][] }).uxCalls = calls;
      ipcMain.removeHandler('arconte:acp');
      ipcMain.handle('arconte:acp', async (_event, method, ...args) => {
        if (method !== 'snapshot' && method !== 'listOutputs') calls.push([method, ...args]);
        const task = snapshot.tasks[0]!;
        if (method === 'snapshot') return structuredClone(snapshot);
        if (method === 'listOutputs') return task.state === 'completed' ? ['resumen.md', 'resumen.json'].map(relativePath => ({ relativePath, fileUrl: `file:///C:/Pruebas/Proyecto%20%C3%A1/${relativePath}` })) : [];
        if (method === 'openOutput') return;
        if (method === 'send') {
          task.history.push({ id: `user-${task.history.length}`, kind: 'user', text: args[1], turnId: 'turn', at: new Date().toISOString() });
          if (args[1] === 'Prueba de cancelación') { task.state = 'running'; return; }
          task.state = 'waiting-permission';
          snapshot.approvals = [{ id: 'approve', taskId: 't', sessionId: 's', title: 'write_file', toolCall: { kind: 'edit', name: 'write_file', rawInput: { Path: 'C:/Pruebas/Proyecto á/resumen.md', oldText: '# Informe\n3 tareas', Content: '# Informe\n7 tareas y 20 horas', Overwrite: true } }, options: [{ optionId: 'deny-id', name: 'Deny', kind: 'reject_once' }, { optionId: 'allow-id', name: 'Allow', kind: 'allow_once' }, { optionId: 'block-id', name: 'Never', kind: 'reject_always' }, { optionId: 'grant-id', name: 'Always', kind: 'allow_always' }] }];
          return;
        }
        if (method === 'respondPermission') {
          snapshot.approvals = [];
          task.state = args[1] === 'allow-id' ? 'completed' : 'cancelled';
          if (task.state === 'completed') {
            for (const [server, name] of [['arconte-lienzo-live', 'lienzo_get_document'], ['forja_123456abcdef', 'crc32'], ['externo', 'lienzo_get_document']] as const) {
              task.history.push({ id: server, kind: 'tool', turnId: 'turn', at: new Date().toISOString(),
                text: server === 'externo' ? 'Comparar instrucciones para FORJA y LIENZO'
                  : name === 'crc32' ? 'Calcular la suma de comprobación' : 'Consultar la maqueta del proyecto', data: { toolCallId: server, server, name, status: 'completed' } });
            }
          }
          if (task.state === 'completed') task.history.push({ id: 'answer', kind: 'assistant', turnId: 'turn', at: new Date().toISOString(), text: '### Resumen del resultado\n\n**7 tareas** y **20 horas**.\n\n| Estado | Tareas |\n| --- | --- |\n| Pendiente | 3 |\n\n- [resumen.md](file:///C:/Pruebas/Proyecto%20%C3%A1/resumen.md)\n- [resumen.json](resumen.json)\n\n[enlace no verificado](javascript:alert(1))\n\n![imagen externa](https://example.invalid/tracker.png)\n\n<script>alert(1)</script>\n\n~~~ts\nconst html = "<script>";\n~~~' });
          return;
        }
        if (method === 'cancel') { task.state = 'cancelled'; return; }
        throw new Error('Unexpected fixture method: ' + method);
      });
    }, fixture);
    const requests: string[] = [];
    page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Recuperar sesión' })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Modelo', exact: true })).toBeHidden();
    await page.getByText('Modelo y configuración', { exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Modelo', exact: true })).toHaveValue('orchestrator');
    await page.getByText('Modelo y configuración', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Abrir resumen del proyecto' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Abrir resumen.md', exact: true })).toHaveCount(0);
    const prompt = page.getByLabel('Instrucción para el agente', { exact: true });
    await prompt.fill('Analiza tareas.csv y crea un informe.');
    await prompt.press('Enter');
    await page.getByRole('button', { name: 'Revisar permiso', exact: true }).click();
    const permissionTitle = page.getByRole('heading', { name: 'Edición de archivos', exact: true });
    await expect(permissionTitle).toBeFocused();
    await expect(permissionTitle).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Rechazar esta vez', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Rechazar solicitud', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Permitir esta vez', exact: true })).toBeVisible();
    await expect(page.getByText('La solicitud permite reemplazar el archivo si ya existe.')).toBeVisible();
    const card = page.locator('[data-permission-id="approve"]');
    await expect(page.locator('.acp-permission-indicator')).toHaveCSS('position', 'static');
    const deny = card.locator('[data-option-id="deny-id"]');
    const allow = card.locator('[data-option-id="allow-id"]');
    await expect(deny).toHaveAttribute('data-decision', 'deny');
    await expect(allow).toHaveAttribute('data-decision', 'allow');
    await expect(card.getByRole('group', { name:'Decisiones persistentes' }).getByRole('button')).toHaveCount(2);
    for (const [theme, width] of [['light', 640], ['dark', 1440]] as const) {
      await page.setViewportSize({ width, height: 1080 });
      await page.getByLabel('Aspecto', { exact: true }).selectOption(theme);
      await card.evaluate(node => node.scrollIntoView({block:'center'}));
      expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth)).toBeTruthy();
      const buttons = await card.locator('button[data-decision]').evaluateAll(items => items.map(el => {
        const { top, bottom, left, right } = el.getBoundingClientRect();
        return { top, bottom, left, right, bg: getComputedStyle(el).backgroundColor, icon: el.querySelector('path')?.getAttribute('d') };
      }));
      expect(buttons[0]!.bg).not.toEqual(buttons[1]!.bg);
      expect(buttons[0]!.icon).not.toEqual(buttons[1]!.icon);
      for (const [i, b] of buttons.entries()) for (const a of buttons.slice(0, i)) {
        expect(a.bottom <= b.top || a.top >= b.bottom || a.right <= b.left || a.left >= b.right).toBeTruthy();
      }
      await card.screenshot({ path: info.outputPath('permiso-' + theme + '.png'), scale:'css' });
    }
    await page.emulateMedia({ forcedColors:'active' });
    await deny.focus();
    await page.keyboard.press('Tab');
    await expect(allow).toBeFocused();
    expect(await deny.evaluate(node => getComputedStyle(node).borderStyle)).toBe('double');
    await page.emulateMedia({ forcedColors:'none' });
    await page.getByText('Comparar cambios', { exact: true }).click();
    const diff = page.getByRole('region', { name: 'Diferencias de la propuesta' });
    await expect(diff).toContainText('− 3 tareas');
    await expect(diff).toContainText('+ 7 tareas y 20 horas');
    await page.screenshot({ path: info.outputPath('03-permission.png'), fullPage: true });
    await page.getByRole('button', { name: 'Permitir esta vez', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Analizar pendientes', exact: true })).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Resumen del resultado', exact: true })).toBeVisible();
    const activity = page.locator('.acp-activity-entry summary').first();
    await expect(activity.getByRole('img', { name: 'FORJA' })).toBeVisible();
    await expect(activity.getByRole('img', { name: 'LIENZO' })).toBeVisible();
    await activity.click();
    await expect(page.locator('.acp-entry-tool[data-product]')).toHaveCount(2);
    const colors = await page.locator('.acp-entry-tool[data-product]').evaluateAll(rows => rows.map(row => getComputedStyle(row).borderInlineStartColor));
    expect(colors[0]).not.toEqual(colors[1]);
    await page.locator('.acp-activity-entry').first().screenshot({ path: info.outputPath('actividad-productos.png'), scale: 'css' });
    await activity.click();
    await expect(page.locator('.acp-markdown strong').first()).toHaveText('7 tareas');
    await expect(page.getByRole('cell', { name: 'Pendiente', exact: true })).toBeVisible();
    await expect(page.locator('.acp-markdown img, .acp-markdown script, .acp-markdown a')).toHaveCount(0);
    const code = page.getByRole('region', { name: 'Bloque de código, TypeScript' });
    await expect(code.locator('code')).toHaveText('const html = "<script>";');
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (text: string) => { document.documentElement.dataset.copiedCode = text; },
      } });
    });
    await page.getByRole('button', { name: 'Copiar código' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-copied-code', 'const html = "<script>";');
    await expect(page.getByText('Copiado.', { exact: true })).toBeVisible();
    await page.getByText('Texto original', { exact: true }).click();
    await expect(page.getByRole('region', { name: 'Texto original de la respuesta' })).toContainText('~~~ts');
    await page.getByText('Texto original', { exact: true }).click();
    await page.getByRole('button', { name: 'Abrir resumen.json', exact: true }).click();
    await page.getByRole('button', { name: 'resumen.md', exact: true }).click();
    expect(await desktop.evaluate(() => (globalThis as unknown as { uxCalls: unknown[][] }).uxCalls.filter(call => call[0] === 'openOutput'))).toEqual([['openOutput', 'p', 'resumen.json'], ['openOutput', 'p', 'resumen.md']]);
    expect(requests).toEqual([]);
    for (const theme of ['light', 'dark']) {
      await page.getByRole('combobox', { name: 'Aspecto' }).selectOption(theme);
      for (const width of [1080, 640]) {
        await page.setViewportSize({ width, height: 720 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath(`04-results-${theme}-${width}.png`), fullPage: true });
      }
    }
    await prompt.fill('Prueba de cancelación');
    await page.getByRole('button', { name: 'Enviar instrucción', exact: true }).click();
    await page.getByRole('button', { name: 'Cancelar tarea', exact: true }).click();
    await expect(page.locator('.acp-conversation .acp-badge')).toHaveText('Cancelada');
    const calls = await desktop.evaluate(() => (globalThis as unknown as { uxCalls: unknown[][] }).uxCalls);
    expect(calls.filter(call => call[0] === 'respondPermission')).toEqual([['respondPermission', 'approve', 'allow-id']]);
    expect(calls.filter(call => call[0] === 'send')).toHaveLength(2);
    expect(calls.filter(call => call[0] === 'cancel')).toEqual([['cancel', 't']]);
  } finally { await desktop.close(); await cleanup(root); }
});

test('persisted results use real IPC and filesystem checks, including a file removed after discovery', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ux-e2e-'));
  const projectRoot = join(root, 'Proyecto á'); await mkdir(projectRoot);
  const now = new Date().toISOString();
  const store = new AcpWorkspaceStore(root);
  store.state.projects.push({ id: 'p', name: 'Resultados de revisión', root: projectRoot, createdAt: now, requestedModel: 'orchestrator', confirmedModel: 'orchestrator', preferences: {}, agentVersion: 'fixture', executablePath: null });
  store.state.tasks.push({ id: 't', projectId: 'p', title: 'Informe de pendientes', createdAt: now, sessionId: 'saved', state: 'completed', stopReason: 'end_turn', requestedModel: 'orchestrator', confirmedModel: 'orchestrator', history: [
    ...['resumen.md', 'resumen.json'].map((file, index) => ({ id: `tool-${index}`, at: now, kind: 'tool' as const, turnId: 'turn', text: `File ${file}`, data: { kind: 'edit', status: 'completed', rawInput: { Path: join(projectRoot, file) } } })),
    { id: 'answer', at: now, kind: 'assistant', turnId: 'turn', text: `### Resultado de la revisión\n\n**7 tareas** y **20 horas**.\n\n- [resumen.md](${pathToFileURL(join(projectRoot, 'resumen.md')).href})\n- [resumen.json](${pathToFileURL(join(projectRoot, 'resumen.json')).href})` },
  ] });
  await writeFile(join(projectRoot, 'resumen.md'), '# Resumen\n7 tareas y 20 horas.');
  await writeFile(join(projectRoot, 'resumen.json'), '{"total_tareas":7,"horas_totales":20}');
  store.save();
  const desktop = await launch(root);
  try {
    const page = await desktop.firstWindow();
    await desktop.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as unknown as { opened: string[] }).opened = opened;
      // Keep real preload, IPC and path validation; intercept only the final OS handoff.
      shell.openPath = async path => { opened.push(path); return ''; };
    });
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Abrir resumen.md', exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Detalle de la actividad del agente', exact: true })).toBeHidden();
    await page.getByText('Actividad del agente · 2 registros', { exact: true }).click();
    await expect(page.getByRole('list', { name: 'Detalle de la actividad del agente', exact: true })).toBeVisible();
    await page.getByText('Actividad del agente · 2 registros', { exact: true }).click();
    await page.getByRole('button', { name: 'Abrir resumen.json', exact: true }).click();
    await page.getByRole('button', { name: 'resumen.md', exact: true }).click();
    expect(await desktop.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual([join(projectRoot, 'resumen.json'), join(projectRoot, 'resumen.md')]);
    const blocked = await page.evaluate(async () => {
      try { await window.arconte.acp.openOutput('p', '../outside.md'); return false; } catch { return true; }
    });
    expect(blocked).toBe(true);
    await page.locator('.acp-conversation').screenshot({ path: info.outputPath('05-actual-results-panel.png') });
    await unlink(join(projectRoot, 'resumen.json'));
    await page.getByRole('button', { name: 'Abrir resumen.json', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('El archivo ya no está en esa ubicación.');
    await expect(page.getByRole('alert')).toBeFocused();
    await page.getByRole('button', { name: 'Actualizar archivos', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Abrir resumen.json', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'resumen.json', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Abrir resumen.md', exact: true })).toBeVisible();
  } finally { await desktop.close(); await cleanup(root); }
});

test('organization bridge opens project directly and first prompt auto-creates task', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ux-e2e-'));
  const projectRoot = join(root, 'Proyecto puente'); await mkdir(projectRoot);
  const desktop = await launch(join(root, 'state'));
  const snapshot: AcpWorkspaceSnapshot = {
    projects: [{ id: 'p-bridge', name: 'Proyecto Puente', root: projectRoot, createdAt: new Date().toISOString(), requestedModel: 'orchestrator', confirmedModel: 'orchestrator', preferences: {}, agentVersion: 'test-fixture', executablePath: null }],
    tasks: [],
    connections: [{ projectId: 'p-bridge', state: 'connected', sessionId: 's-bridge', activeTaskIds: [], configOptions: [{ id: 'model', name: 'Model', category: 'model', currentValue: 'orchestrator', options: [{ value: 'orchestrator', name: 'Orchestrator (Argon)' }] }] }],
    approvals: [],
  };
  try {
    const page = await desktop.firstWindow();
    await desktop.evaluate(({ ipcMain }, state) => {
      const calls: unknown[][] = [];
      (globalThis as unknown as { bridgeCalls: unknown[][] }).bridgeCalls = calls;
      ipcMain.removeHandler('arconte:acp');
      ipcMain.handle('arconte:acp', async (_event, method, ...args) => {
        if (method !== 'snapshot' && method !== 'listOutputs') calls.push([method, ...args]);
        if (method === 'snapshot') return structuredClone(state);
        if (method === 'listOutputs') return [];
        if (method === 'createTask') {
          const created = { id: 't-auto', projectId: String(args[0]), title: String(args[1]), createdAt: new Date().toISOString(), sessionId: 's-bridge', state: 'ready' as const, stopReason: null, requestedModel: 'orchestrator', confirmedModel: 'orchestrator', history: [] };
          state.tasks.push(created);
          state.connections[0]!.activeTaskIds.push(created.id);
          return structuredClone(created);
        }
        if (method === 'send') {
          const task = state.tasks.find(t => t.id === args[0])!;
          task.state = 'completed';
          task.history.push({ id: 'u-1', kind: 'user', text: String(args[1]), turnId: 'turn-1', at: new Date().toISOString() });
          return;
        }
        throw new Error('Unexpected bridge method: ' + method);
      });
    }, snapshot);
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await page.getByRole('button', { name: 'Nuevo elemento', exact: true }).click();
    await page.getByLabel('Tipo', { exact: true }).selectOption('project');
    await page.getByLabel('Nombre del elemento', { exact: true }).fill('Proyecto Puente');
    await page.getByRole('button', { name: 'Guardar elemento', exact: true }).click();
    await page.getByRole('button', { name: 'Abrir en Proyectos con agente', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Proyectos con agente', exact: true })).toBeVisible();
    await expect(page.getByLabel('Proyecto', { exact: true })).toHaveValue('p-bridge');
    const prompt = page.getByLabel('Instrucción para el agente', { exact: true });
    await prompt.fill('Primera instrucción directa');
    await page.getByRole('button', { name: 'Enviar instrucción', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Primera instrucción directa', exact: true })).toBeVisible();
    const calls = await desktop.evaluate(() => (globalThis as unknown as { bridgeCalls: unknown[][] }).bridgeCalls);
    expect(calls).toEqual([['createTask', 'p-bridge', 'Primera instrucción directa'],
      ['send', 't-auto', 'Primera instrucción directa', expect.stringMatching(/^[a-f0-9-]{36}$/i)]]);

    await page.getByLabel('Agente', { exact: true }).selectOption('claude');
    await expect(page.getByRole('heading', { name: 'Claude Code', exact: true })).toBeVisible();
    await expect(page.getByLabel('Modelo (Claude Code)', { exact: true })).toHaveValue('claude-opus-5-5');

    await page.getByLabel('Agente', { exact: true }).selectOption('kimi');
    await expect(page.getByRole('heading', { name: 'Kimi (Moonshot)', exact: true })).toBeVisible();
    await expect(page.getByLabel('Modelo (Kimi (Moonshot))', { exact: true })).toHaveValue('omniroute/cfp/moonshotai/kimi-k2.7-code');

    await page.getByLabel('Agente', { exact: true }).selectOption('deepseek');
    await expect(page.getByRole('heading', { name: 'DeepSeek', exact: true })).toBeVisible();
    await expect(page.getByLabel('Modelo (DeepSeek)', { exact: true })).toHaveValue('omniroute/cfp/deepseek-ai/deepseek-v4-pro-0813');

    await page.getByLabel('Agente', { exact: true }).selectOption('opencode');
    await expect(page.getByRole('heading', { name: 'OpenCode', exact: true })).toBeVisible();
    // Gemini se elige en el catálogo de Antigravity. El relevo manual sigue siendo independiente.
    await expect(page.locator('#project-agent option[value="gemini"]')).toHaveCount(0);
    await page.getByLabel('Agente', { exact: true }).selectOption('antigravity');
    await page.getByText('Continuar en Antigravity con supervisión', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Copiar encargo' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Ejecutar con Gemini/ })).toHaveCount(0);
  } finally { await desktop.close(); await cleanup(root); }
});
