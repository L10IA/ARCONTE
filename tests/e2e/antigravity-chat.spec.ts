import { pickMode, pickProject } from './helpers/chat-shell.ts';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpWorkspaceSnapshot, AcpTask } from '../../packages/contracts/src/acp-workspace.ts';

interface Fixture {
  data: AcpWorkspaceSnapshot;
  calls: string[];
  deny: boolean;
  changeBeforeSend: boolean;
  changeDuringCreate?: boolean;
  offerEffort?: boolean;
  changeEffortDuringCreate?: boolean;
  sendIds?: string[];
  withoutGemini: boolean;
}
type Runtime = typeof globalThis & { agyChat: Fixture };

// Only the isolated Electron process gets these handlers. No account, CLI or provider.
function fixture({ ipcMain }: Pick<typeof import('electron'), 'ipcMain'>) {
  const data: AcpWorkspaceSnapshot = { projects: [], tasks: [], connections: [], approvals: [] };
  const state: Fixture = { data, calls: [], deny: false, changeBeforeSend: false, withoutGemini: false };
  (globalThis as Runtime).agyChat = state;
  for (const name of ['arconte:codex', 'arconte:cli-agent', 'arconte:acp']) {
    ipcMain.removeHandler(name);
    ipcMain.handle(name, (_event, method: string, ...args: string[]) => {
      if (method !== 'snapshot' && method !== 'listOutputs') state.calls.push(name + '.' + method);
      if (name !== 'arconte:acp') {
        if (method === 'snapshot') return { runs: [], available: false, busy: false, dispatches: [] };
        if (method === 'chooseFile') return 'informe.md';
        throw new Error('Cliente equivocado');
      }
      const [id, second, third] = args as [string, string, string];
      if (method === 'snapshot') {
        if (state.changeBeforeSend) {
          data.projects[0]!.confirmedModel = 'changed';
          state.changeBeforeSend = false;
        }
        return data;
      }
      if (method === 'chooseFolder') return 'C:/Demo/Estudio';
      if (method === 'createProject') {
        const project = { id: 'uno', name: id, root: second, requestedModel: null, confirmedModel: null,
          preferences: {}, agentVersion: null, executablePath: null, createdAt: new Date().toISOString() };
        data.projects.push(project);
        return project;
      }
      const project = data.projects[0]!;
      if (method === 'connect' && id === project.id) {
        if (state.deny) throw new Error('Conexión denegada para este proyecto');
        const initial = { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' };
        const options = state.withoutGemini ? [] : [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'carbon', name: 'Gemini 4 Carbon' }];
        data.connections = [{ projectId: id, state: 'connected', sessionId: 'agent', activeTaskIds: [],
          configOptions: [{ id: 'model', name: 'Modelo', category: 'model', currentValue: initial.value,
            options: [initial, { group: 'catalog', options }, { value: 'other', name: 'Otro modelo' }] }] }];
        project.requestedModel = project.confirmedModel = initial.value;
        if (state.offerEffort) data.connections[0]!.configOptions.push({
          id: 'thinking', category: 'reasoning', name: 'Deliberación', currentValue: 'swift',
          options: [{ group: 'levels', options: [{ value: 'swift', name: 'Ágil' }, { value: 'deep', name: 'Profundo' }] }],
        });
        return;
      }
      const c = data.connections[0]!;
      if (method === 'configure' && second === 'thinking' && id === project.id) {
        if (!state.offerEffort || !['swift', 'deep'].includes(third)) throw new Error('Opción fuera del catálogo');
        c.configOptions[1]!.currentValue = project.preferences.thinking = third;
        return;
      }
      if (method === 'configure' && second === 'model' && id === project.id) {
        project.requestedModel = project.confirmedModel = c.configOptions[0]!.currentValue = third;
        return;
      }
      if (method === 'createTask' && id === project.id) {
        const task: AcpTask = { id: 'task-' + data.tasks.length, projectId: id, title: second, state: 'ready',
          requestedModel: null, confirmedModel: null, createdAt: new Date().toISOString(), stopReason: null, sessionId: null, history: [] };
        data.tasks.unshift(task);
        if (state.changeDuringCreate) {
          project.requestedModel = project.confirmedModel = c.configOptions[0]!.currentValue = 'carbon';
        }
        if (state.changeEffortDuringCreate) {
          c.configOptions[1]!.currentValue = project.preferences.thinking = 'swift';
        }
        return task;
      }
      const task = data.tasks.find(row => row.id === id)!;
      if (method === 'listOutputs') return [];
      if (method === 'cancel') { task.state = 'cancelled'; return; }
      if (method === 'recover') { c.activeTaskIds.push(task.id); return; }
      if (method === 'send') {
        (state.sendIds ??= []).push(third);
        if (state.deny) throw new Error('Envío denegado');
        if (!third || project.confirmedModel !== 'gemini-4-neon' || project.requestedModel !== project.confirmedModel)
          throw new Error('Modelo o despacho incorrecto');
        const turnId = third;
        task.requestedModel = task.confirmedModel = project.confirmedModel;
        task.sessionId ??= 'session-' + task.id;
        if (!c.activeTaskIds.includes(id)) c.activeTaskIds.push(id);
        const at = new Date().toISOString();
        task.history.push({ kind: 'user', id: 'u-' + third, at, text: second, turnId });
        if (second === 'Esperar') {
          task.history.push({ kind: 'tool', id: 't-' + third, at, turnId, text: 'Revisando el informe', data: { kind: 'read' } });
          task.state = 'running';
        } else {
          task.history.push({ kind: 'assistant', id: 'a-' + third, at, turnId, text: 'Revisé **tres entregas**. Falta comprobar el informe del viernes.',
            data: { confirmedModel: project.confirmedModel, confirmedModelName: 'Gemini 4 Neon' } });
          task.state = 'completed';
        }
        return;
      }
      throw new Error('Operación no prevista');
    });
  }
}

async function withChat(check: (page: Page, app: ElectronApplication) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'arconte-direct-agy-'));
  let app: ElectronApplication | undefined;
  try {
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    app = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: { ...process.env, ARCONTE_DATA_DIR: dir,
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none' } });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('nav-direct-chat').waitFor();
    await app.evaluate(fixture);
    await page.getByTestId('nav-direct-chat').click();
    await page.getByTestId('chat-project').click(); await page.getByTestId('chat-create-project').click();
    await page.getByRole('dialog', { name: 'Crear proyecto' }).getByRole('button', { name: 'Elegir carpeta', exact: true }).click();
    await expect(page.getByLabel('Nombre del proyecto', { exact: true })).toHaveValue('Estudio');
    await page.getByTestId('chat-project-confirm').click();
    await pickMode(page, 'direct');
    await page.getByTestId('chat-provider').selectOption('gemini');
    await expect(page.getByTestId('chat-provider')).toHaveAccessibleDescription(/Chat supervisado.*fuera del proyecto/);
    await expect(page.getByTestId('chat-prompt')).toHaveAccessibleDescription(/Chat supervisado.*fuera del proyecto/);
    await check(page, app);
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

test('Chat directo · Gemini usa el catálogo ACP, continúa y cancela el hilo del proyecto', async ({}, info) => {
  await withChat(async (page, app) => {
    const field = page.getByTestId('chat-prompt');
    const model = page.getByTestId('chat-model');
    const transcript = page.getByTestId('chat-transcript');
    const send = page.getByTestId('chat-send');
    await field.fill('¿Qué entregas siguen pendientes?');
    await expect(model).toBeDisabled();
    await page.getByTestId('chat-agy-connect').click();
    await expect(model.locator('option')).toHaveText(['Elige un modelo', 'Gemini 4 Neon', 'Gemini 4 Carbon']);
    await expect(send).toBeDisabled();
    await model.selectOption('gemini-4-neon');
    await expect(send).toBeEnabled();
    await expect(page.getByTestId('chat-agy-effort')).toHaveCount(0);
    await field.press('Enter');
    await expect(transcript).toContainText('tres entregas');
    await expect(field).toHaveValue('');
    await page.screenshot({ path: info.outputPath('gemini-turno.png') });
    await field.fill('Borrador del hilo');
    await pickProject(page, '', 'direct');
    await expect(page.getByTestId('inbox-prompt')).toHaveValue('');
    await pickProject(page, 'uno', 'direct');
    await expect(field).toHaveValue('Borrador del hilo');
    await page.getByRole('button', { name: 'Ver en Proyectos', exact: true }).click();
    await expect(page.locator('#acp-active-task')).toContainText('¿Qué entregas siguen pendientes?');
    await expect(page.locator('#acp-prompt')).toHaveValue('');
    await page.getByRole('button', { name: 'Abrir en el chat', exact: true }).click();
    await expect(transcript).toContainText('tres entregas');
    await expect(field).toHaveValue('Borrador del hilo');
    await page.getByTestId('chat-new').click();
    await expect(field).toHaveValue('');
    await field.fill('Borrador nuevo');
    await app.evaluate(() => { (globalThis as Runtime).agyChat.data.connections[0]!.activeTaskIds = []; });
    await page.getByTestId('chat-provider').selectOption('claude');
    await expect(page.getByTestId('chat-provider')).toHaveAccessibleDescription('Solo lectura');
    await expect(field).toHaveValue('Borrador nuevo');
    await page.getByTestId('chat-provider').selectOption('antigravity');
    await expect(field).toHaveValue('Borrador nuevo');
    await expect(model.locator('option')).toHaveCount(4);
    const historyButton = page.getByRole('button', { name: 'Hilos del agente', exact: true });
    if (await historyButton.isVisible()) await historyButton.click();
    await page.locator('.chat-history button').first().click();
    await expect(field).toHaveValue('Borrador del hilo');
    await app.evaluate(() => { (globalThis as Runtime).agyChat.data.connections = []; });
    await page.getByTestId('chat-provider').selectOption('gemini');
    await page.getByTestId('chat-agy-connect').click();
    await expect(page.getByRole('button', { name: 'Recuperar sesión', exact: true })).toBeDisabled();
    await model.selectOption('gemini-4-neon');
    await page.getByRole('button', { name: 'Recuperar sesión', exact: true }).click();
    await field.fill('Esperar');
    await send.click();
    await expect(page.getByTestId('chat-phase')).toContainText('Revisando el informe');
    await page.getByLabel('Aspecto', { exact: true }).selectOption('dark');
    await page.screenshot({ path: info.outputPath('gemini-actividad.png') });
    await app.evaluate(() => { (globalThis as Runtime).agyChat.data.tasks[0]!.state = 'waiting-permission'; });
    await expect(page.getByTestId('chat-phase')).toContainText('diálogo de permisos de ARCONTE');
    await expect(page.getByRole('button', { name: 'Revisar permiso', exact: true })).toHaveCount(0);
    for (const width of [1440, 1024, 720, 460]) {
      await page.setViewportSize({ width, height: 900 });
      const fits = await page.locator('.agy-chat').evaluate(chat => {
        // El botón interno de un select personalizable es inerte y forma parte del mismo control.
        const controls = Array.from(chat.querySelectorAll('.chat-composer :is(button:not(select > button),textarea,select)'));
        const rects = controls.map(el => el.getBoundingClientRect());
        return chat.scrollWidth <= chat.clientWidth + 1 && rects.every((r, i) => r.width > 0 && r.height > 0 &&
          rects.slice(i + 1).every(s => r.bottom <= s.top || s.bottom <= r.top || r.right <= s.left || s.right <= r.left));
      });
      expect(fits, 'Controles separados en ' + width).toBe(true);
    }
    await page.getByTestId('chat-cancel').click();
    await expect(page.getByTestId('chat-phase')).toHaveText('Cancelada');
    const actual = await app.evaluate(() => (globalThis as Runtime).agyChat);
    expect(actual.data.tasks).toHaveLength(1);
    expect(actual.calls.filter(x => x.endsWith('.send'))).toHaveLength(2);
    expect(actual.calls.every(x => x.startsWith('arconte:acp.'))).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Ver en Proyectos', exact: true }).click();
    await expect(page.locator('#acp-active-task')).toContainText('¿Qué entregas siguen pendientes?');
    await page.locator('#acp-prompt').fill('Borrador privado de este hilo');
    await app.evaluate(() => {
      const state = (globalThis as Runtime).agyChat;
      state.data.tasks[0]!.id = 'otra';
      state.data.tasks[0]!.title = 'Otra conversación';
    });
    await expect(page.locator('#acp-active-task')).toHaveText('Conversación no disponible');
    await expect(page.locator('#acp-prompt')).not.toBeEditable();
    await expect(page.getByRole('button', { name: 'Enviar instrucción', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Nueva conversación', exact: true }).click();
    await expect(page.locator('#acp-prompt')).toBeEditable();
    await expect(page.locator('#acp-prompt')).toHaveValue('');
  });
});

test('Chat directo · una tarea que termina no cambia el destino del borrador', async () => {
  await withChat(async (page, app) => {
    const provider = page.getByTestId('chat-provider');
    await page.getByTestId('chat-agy-connect').click();
    await page.getByTestId('chat-model').selectOption('gemini-4-neon');
    await expect(page.getByTestId('chat-model')).toHaveValue('gemini-4-neon');
    await provider.selectOption('claude');
    await app.evaluate(() => {
      const data = (globalThis as Runtime).agyChat.data;
      const project = { ...data.projects[0]!, id: 'dos', name: 'Segundo', root: 'C:/Demo/Segundo' };
      data.projects.push(project);
      data.connections.push({ ...data.connections[0]!, projectId: 'dos', activeTaskIds: ['otro'] });
      const at = new Date().toISOString();
      data.tasks.push({ projectId: 'dos', id: 'otro', sessionId: 'hilo', title: 'Seguimiento',
        requestedModel: project.requestedModel, confirmedModel: project.confirmedModel, state: 'running',
        createdAt: at, stopReason: null, history: [{ id: 'u', turnId: 'v', text: 'Verifica el pedido', kind: 'user', at }] });
    });
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await page.getByTestId('nav-direct-chat').click();
    await pickProject(page, 'dos', 'direct');
    await provider.selectOption('antigravity');
    await expect(page.getByTestId('chat-transcript')).toContainText('Verifica el pedido');
    const prompt = page.getByTestId('chat-prompt');
    await prompt.fill('¿Y el envío?');
    await app.evaluate(() => { (globalThis as Runtime).agyChat.data.tasks[0]!.state = 'completed'; });
    await expect(page.getByTestId('chat-send')).toBeEnabled();
    await expect(prompt).toHaveValue('¿Y el envío?');
    await expect(page.getByTestId('chat-transcript')).toContainText('Verifica el pedido');
    await pickProject(page, 'uno', 'direct');
    await expect(prompt).toHaveValue('');
    await pickProject(page, 'dos', 'direct');
    await expect(prompt).toHaveValue('¿Y el envío?');
  });
});

test('Gemini · si no llega a recibir el primer mensaje, el texto vuelve a su cliente con el archivo', async () => {
  await withChat(async (page, app) => {
    const field = page.getByTestId('chat-prompt'), client = page.getByTestId('chat-provider'), file = page.locator('.chat-file');
    await client.selectOption('codex');
    await page.getByTestId('chat-attach').click();
    await expect(file).toContainText('informe.md');
    await field.fill('Resume este informe');
    await client.selectOption('gemini');
    await expect(field).toHaveValue('Resume este informe');
    await page.getByTestId('chat-agy-connect').click();
    await page.getByTestId('chat-model').selectOption('gemini-4-neon');
    await expect(page.getByTestId('chat-send')).toBeEnabled();
    await app.evaluate(() => { (globalThis as Runtime).agyChat.deny = true; });
    await page.getByTestId('chat-send').click();
    await expect(page.locator('.agy-chat [role=alert]')).toContainText('Envío denegado');
    await expect(field).toHaveValue('Resume este informe');
    await client.selectOption('codex');
    await expect(field).toHaveValue('Resume este informe');
    await expect(file).toContainText('informe.md');
  });
});

test('Gemini · denegar o cambiar de modelo nunca envía a otro destino ni pierde el texto', async () => {
  await withChat(async (page, app) => {
    const field = page.getByTestId('chat-prompt');
    const connect = page.getByTestId('chat-agy-connect');
    await field.fill('Conservar este mensaje');
    await app.evaluate(() => { (globalThis as Runtime).agyChat.deny = true; });
    await connect.click();
    await expect(page.locator('.agy-chat [role=alert]')).toContainText('Conexión denegada');
    await expect(field).toHaveValue('Conservar este mensaje');
    await app.evaluate(() => { (globalThis as Runtime).agyChat.deny = false; });
    await connect.click();
    await page.getByTestId('chat-model').selectOption('gemini-4-neon');
    await expect(page.getByTestId('chat-send')).toBeEnabled();
    await app.evaluate(() => { (globalThis as Runtime).agyChat.deny = true; });
    await page.getByTestId('chat-send').click();
    await expect(page.locator('.agy-chat [role=alert]')).toContainText('Envío denegado');
    await expect(field).toHaveValue('Conservar este mensaje');
    await app.evaluate(() => {
      (globalThis as Runtime).agyChat.deny = false;
      (globalThis as Runtime).agyChat.changeBeforeSend = true;
    });
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-send')).toBeDisabled();
    await expect(field).toHaveValue('Conservar este mensaje');
    const actual = await app.evaluate(() => (globalThis as Runtime).agyChat);
    expect(actual.calls.filter(call => call.endsWith('.send'))).toHaveLength(1);
    expect(actual.data.tasks).toHaveLength(1);
    expect(actual.data.tasks[0]!.history).toHaveLength(0);
  });
});

test('Gemini · cambiar el modelo durante el alta conserva el borrador en la tarea creada sin enviar', async () => {
  await withChat(async (page, app) => {
    await page.getByTestId('chat-agy-connect').click();
    await page.getByTestId('chat-model').selectOption('gemini-4-neon');
    const prompt = page.getByTestId('chat-prompt');
    await prompt.fill('Solo para Neon');
    await app.evaluate(() => { (globalThis as Runtime).agyChat.changeDuringCreate = true; });
    await page.getByTestId('chat-send').click();
    await expect(page.locator('.agy-chat [role=alert]')).toContainText('Revisa el destino');
    await expect(page.getByTestId('chat-model')).toHaveValue('carbon');
    await expect(prompt).toHaveValue('Solo para Neon');
    const state = await app.evaluate(() => (globalThis as Runtime).agyChat);
    expect(state.calls.filter(call => call.endsWith('.send'))).toHaveLength(0);
    expect(state.data.tasks).toHaveLength(1);
    expect(state.data.tasks[0]!.history).toHaveLength(0);
  });
});

test('Gemini · esfuerzo publicado por la sesión, confirmación y cambio durante el alta', async () => {
  await withChat(async (page, app) => {
    const effort = page.getByTestId('chat-agy-effort');
    const prompt = page.getByTestId('chat-prompt');
    const send = page.getByTestId('chat-send');
    const state = () => app.evaluate(() => (globalThis as Runtime).agyChat);
    await expect(effort).toHaveCount(0);
    await app.evaluate(() => { (globalThis as Runtime).agyChat.offerEffort = true; });
    await page.getByTestId('chat-agy-connect').click();
    await expect(effort).toHaveCount(0);
    await page.getByTestId('chat-model').selectOption('gemini-4-neon');
    await expect(effort.locator('option')).toHaveText(['Ágil', 'Profundo']);
    await expect(effort).toHaveValue('swift');
    await prompt.fill('Solo para esfuerzo profundo');
    await effort.selectOption('deep');
    await expect.poll(async () => (await state()).data.projects[0]?.preferences.thinking).toBe('deep');
    await expect(effort).toHaveValue('deep');
    await app.evaluate(() => { (globalThis as Runtime).agyChat.changeEffortDuringCreate = true; });
    await send.click();
    await expect(page.locator('.agy-chat [role=alert]')).toContainText('Cambió el esfuerzo');
    await expect(effort).toHaveValue('swift');
    await expect(prompt).toHaveValue('Solo para esfuerzo profundo');
    expect((await state()).calls.filter(call => call.endsWith('.send'))).toHaveLength(0);
    await app.evaluate(() => { (globalThis as Runtime).agyChat.deny = true; });
    await send.click();
    await expect(page.locator('.agy-chat [role=alert]')).toContainText('Envío denegado');
    await send.click();
    await expect.poll(async () => (await state()).sendIds?.length).toBe(2);
    await effort.selectOption('deep');
    await expect.poll(async () => (await state()).data.projects[0]?.preferences.thinking).toBe('deep');
    await expect(effort).toHaveValue('deep');
    await send.click();
    await expect.poll(async () => (await state()).sendIds?.length).toBe(3);
    const ids = (await state()).sendIds!;
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });
});

test('Gemini · no usa Orchestrator ni otro cliente como sustituto si el catálogo está vacío', async () => {
  await withChat(async (page, app) => {
    await app.evaluate(() => { (globalThis as Runtime).agyChat.withoutGemini = true; });
    await page.getByTestId('chat-prompt').fill('Solo para Gemini');
    await page.getByTestId('chat-agy-connect').click();
    await expect(page.getByText(/Esta sesión no ofrece variantes/)).toBeVisible();
    await expect(page.getByTestId('chat-model')).toBeDisabled();
    await expect(page.getByTestId('chat-send')).toBeDisabled();
    await page.getByTestId('chat-prompt').press('Enter');
    expect((await app.evaluate(() => (globalThis as Runtime).agyChat)).calls).toEqual([
      'arconte:acp.chooseFolder', 'arconte:acp.createProject', 'arconte:acp.connect',
    ]);
  });
});
