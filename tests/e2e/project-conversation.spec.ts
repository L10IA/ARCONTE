import { _electron, expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpWorkspaceSnapshot } from '../../packages/contracts/src/acp-workspace.ts';

test('Proyectos separa borradores y refleja tres actividades del mismo proyecto sin iniciar consultas al mirar', async ({}, info) => {
  const profile = await mkdtemp(join(tmpdir(), 'arconte-project-conversation-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: profile, ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none' },
  });
  try {
    const at = new Date().toISOString();
    const model = 'gemini-4-neon';
    const snapshot: AcpWorkspaceSnapshot = {
      projects: ['uno', 'dos'].map(id => ({
        id, name: 'Proyecto ' + id, root: 'C:/Pruebas/' + id, createdAt: at, requestedModel: model, confirmedModel: model,
        preferences: {}, agentVersion: 'fixture', executablePath: null,
      })),
      connections: [{ projectId: 'uno', state: 'connected', sessionId: 'sesion', activeTaskIds: ['activa'],
        configOptions: [{ id: 'model', category: 'model', name: 'Modelo', currentValue: model, options: [{ name: 'Gemini 4 Neon', value: model }] }] }],
      tasks: [{ id: 'activa', projectId: 'uno', sessionId: 'sesion', createdAt: at, title: 'Revisar índice',
        state: 'running', requestedModel: model, confirmedModel: model, stopReason: null, history: [
          { id: '1', at, kind: 'user', turnId: 'a', text: 'Revisa el índice del manual.' },
          { id: '2', at, kind: 'tool', turnId: 'a', text: 'Consultar índice', data: { kind: 'read', status: 'in_progress' } },
        ] }],
      approvals: [],
    };
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Tu espacio de trabajo' })).toBeVisible();
    await desktop.evaluate(({ ipcMain }, state) => {
      const calls: string[] = [];
      (globalThis as unknown as { projectCalls: string[] }).projectCalls = calls;
      for (const channel of ['arconte:acp', 'arconte:cli-agent', 'arconte:codex']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, method, projectId, provider) => {
          if (method !== 'snapshot' && method !== 'listOutputs') calls.push(channel + '/' + method);
          if (method === 'listOutputs') return [];
          if (method === 'listModels' && channel === 'arconte:codex') return { models: [], effectiveDefaultModel: null };
          if (method !== 'snapshot') throw new Error('Operación inesperada');
          if (channel === 'arconte:acp') return state;
          const claude = channel === 'arconte:cli-agent';
          return { available: true, busy: true, hasMore: false, activeSessionId: null, provider,
            runs: projectId === 'uno' ? [{ id: channel, projectId, provider, status: 'running', model: claude ? 'claude-opus-5-5' : 'gpt-test',
              startedAt: new Date().toISOString(), prompt: claude ? 'Revisar ortografía' : 'Localizar referencias', file: claude ? '' : 'docs/informes/cierre-de-diciembre.md', output: 'Procesando el documento.' }] : [] };
        });
      }
    }, snapshot);
    const calls = () => desktop.evaluate(() => (globalThis as unknown as { projectCalls: string[] }).projectCalls);
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(page.locator('.agent-list').getByText(/Puedes hacerlo sin Gemini CLI/)).toBeVisible();
    const activity = page.getByRole('region', { name: 'Actividad de los agentes' });
    await expect(page.locator('#project-agent-help')).toContainText('Gemini');
    await expect(page.locator('.project-progress')).toContainText('Lectura de archivos');
    await page.getByText('Modelo y configuración', { exact: true }).click();
    await expect(page.getByLabel('Modelo', { exact: true })).toHaveValue(model);
    await expect(page.getByText(/Si tu sesión ofrece un modelo Gemini.*Orchestrator.*No envía tareas a otros clientes.*otros modelos compatibles para coordinar/)).toBeVisible();
    await page.getByText('Modelo y configuración', { exact: true }).click();
    const prompt = page.locator('#acp-prompt');
    await page.getByRole('button', { name: 'Ir al mensaje' }).click();
    await expect(prompt).toBeFocused();
    await prompt.fill('Conservar al cambiar');
    await page.getByRole('button', { name: 'Actividad de los agentes' }).click();
    await expect(activity).toContainText('La continuidad del hilo depende del cliente.');
    await expect(activity.getByText('En curso', { exact: true })).toHaveCount(3);
    await expect(activity).toContainText('Revisar índice');
    await expect(activity).toContainText('Revisar ortografía');
    await expect(activity).toContainText('Localizar referencias');
    expect(await calls()).toEqual([]);
    await page.locator('.acp-workspace').evaluate(el => el.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: info.outputPath('actividad-proyecto.png') });
    await page.locator('.acp-workspace').screenshot({ path: info.outputPath('agentes.png') });
    await activity.getByRole('button', { name: /Claude Code/ }).press('Enter');
    await expect(page.locator('#cli-agent-heading')).toBeFocused();
    await expect(page.locator('.codex-project:visible .project-messages')).toContainText('Revisar ortografía');
    await page.locator('#cli-agent-prompt').fill('Borrador de Claude');
    await activity.getByRole('button', { name: /Codex/ }).click();
    await expect(page.locator('#codex-project-heading')).toBeFocused();
    await expect(page.locator('.codex-project:visible .project-messages')).toContainText('Localizar referencias');
    for (const width of [1440, 720, 460]) {
      await page.setViewportSize({ width, height: 920 });
      await expect(page.locator('#codex-prompt')).toBeVisible();
      await expect.poll(() => page.locator('#codex-model').evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(230);
      expect(await page.locator('.acp-workspace').evaluate(root => {
        // El botón interno de un select personalizable es inerte y forma parte del mismo control.
        const controls = [...root.querySelectorAll<HTMLElement>('button:not(select > button),input,select,textarea')].filter(
          element => element.checkVisibility() && !element.closest('.project-messages'));
        const problems: string[] = [];
        if (root.scrollWidth > root.clientWidth + 1) problems.push('Ancho ' + root.scrollWidth + '/' + root.clientWidth);
        const boxes = controls.map(el => ({ key: el.id || el.getAttribute('aria-labelledby') || el.textContent?.slice(0, 32),
          box: el.getBoundingClientRect() })).filter(({box}) => box.width && box.height);
        for (const [i, {key, box: a}] of boxes.entries()) {
          if (a.left < -1 || a.right > window.innerWidth + 1) problems.push('Fuera de ventana ' + key);
          for (const {key: other, box: b} of boxes.slice(i + 1)) {
            if (a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top) {
              problems.push(key + ' / ' + other + ' ' + JSON.stringify([a,b]));
            }
          }
        }
        return problems;
      }), 'Controles separados a ' + width).toEqual([]);
      const status = page.locator('.codex-project:visible .project-progress');
      await expect(status).toContainText('Respuesta en curso · docs/informes/cierre-de-diciembre.md');
      expect(await status.evaluate(line => line.querySelector('span')!.getBoundingClientRect().top
        - line.getBoundingClientRect().top - parseFloat(getComputedStyle(line).paddingTop)), 'El estado empieza junto a su punto a ' + width).toBeLessThan(2);
      await page.locator('#codex-prompt').evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: info.outputPath('codex-' + width + '.png') });
    }
    await activity.getByRole('button', { name: /Antigravity/ }).click();
    await expect(prompt).toHaveValue('Conservar al cambiar');
    await page.getByLabel('Proyecto', { exact: true }).selectOption('dos');
    await expect(activity).toBeHidden();
    await page.getByRole('button', { name: 'Actividad de los agentes' }).click();
    await expect(activity.getByText('Sin tareas', { exact: true })).toHaveCount(3);
    await expect(activity).not.toContainText('Revisar índice');
    await page.getByLabel('Proyecto', { exact: true }).selectOption('uno');
    await page.getByLabel('Agente', { exact: true }).selectOption('claude');
    await expect(page.locator('#cli-agent-prompt')).toHaveValue('Borrador de Claude');
    expect(await calls()).toEqual(['arconte:codex/listModels']);
  } finally {
    await desktop.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('Proyectos confirma el modelo de Antigravity antes y después de crear la tarea y conserva el borrador', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'arconte-project-destination-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: profile, ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none' },
  });
  try {
    const snapshot: AcpWorkspaceSnapshot = {
      projects: [{ id: 'p', name: 'Manual', root: profile, createdAt: new Date().toISOString(),
        requestedModel: 'a', confirmedModel: 'a', preferences: {}, agentVersion: 'fixture', executablePath: null }],
      connections: [{ projectId: 'p', state: 'connected', sessionId: 's', activeTaskIds: [],
        configOptions: [{ id: 'model', name: 'Modelo', currentValue: 'a', options: [
          { value: 'a', name: 'Gemini A' }, { value: 'b', name: 'Gemini B' },
        ] }] }],
      tasks: [], approvals: [],
    };
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Tu espacio de trabajo' })).toBeVisible();
    await desktop.evaluate(({ ipcMain }, state) => {
      const calls: string[] = [];
      const model = state.connections[0]!.configOptions[0]!;
      Object.assign(globalThis, { projectCalls: calls, projectModel: model });
      ipcMain.removeHandler('arconte:acp');
      ipcMain.handle('arconte:acp', (_event, method, projectId, title) => {
        if (method === 'snapshot') return structuredClone(state);
        if (method === 'listOutputs') return [];
        calls.push(method);
        if (method === 'createTask') {
          const created = { id: 't', projectId, title, createdAt: new Date().toISOString(), state: 'ready' as const,
            sessionId: null, stopReason: null, requestedModel: null, confirmedModel: null, history: [] };
          state.tasks.push(created);
          // Simula la selección desde Chat directo mientras se crea la tarea.
          model.currentValue = 'b';
          state.projects[0]!.requestedModel = state.projects[0]!.confirmedModel = 'b';
          return structuredClone(created);
        }
        if (method !== 'send') throw new Error('Operación inesperada');
      });
    }, snapshot);
    const calls = () => desktop.evaluate(() => (globalThis as unknown as { projectCalls: string[] }).projectCalls);
    const changeCatalog = (value: string) => desktop.evaluate((_, next) => {
      (globalThis as unknown as { projectModel: { currentValue: string } }).projectModel.currentValue = next;
    }, value);
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    const prompt = page.locator('#acp-prompt');
    const alert = page.locator('#acp-action-error');
    const send = page.getByRole('button', { name: 'Enviar instrucción', exact: true });
    const draft = 'Recopila las referencias del manual';
    await prompt.fill(draft);
    await changeCatalog('b');
    await send.click();
    await expect(alert).toContainText('Confirma el destino');
    await expect(prompt).toHaveValue(draft);
    expect(await calls()).toEqual([]);
    await changeCatalog('a');
    await send.click();
    await expect(page.locator('#acp-active-task')).toHaveText(draft);
    await expect(alert).toContainText('Se conservó tu borrador');
    await expect(prompt).toHaveValue(draft);
    expect(await calls()).toEqual(['createTask']);
    await changeCatalog('a');
    await alert.getByRole('button', { name: 'Ocultar mensaje' }).click();
    await send.click();
    await expect(alert).toContainText('Confirma el destino');
    await expect(prompt).toHaveValue(draft);
    expect(await calls()).toEqual(['createTask']);
    await changeCatalog('b');
    await send.click();
    await expect(prompt).toHaveValue('');
    expect(await calls()).toEqual(['createTask', 'send']);
  } finally {
    await desktop.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
