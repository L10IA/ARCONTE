import { expectProject, pickMode, pickProject, startText, stubLiveStart } from './helpers/chat-shell.ts';
import { _electron, test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ChatWorkRequest, ChatWorkSnapshot, WorkJob } from '../../packages/contracts/src/chat-work.ts';

type State = {
  calls: string[];
  plans: Record<string, ChatWorkSnapshot>;
  lost?: boolean;
  wrongProject?: boolean;
  unavailable?: boolean;
  stage?: 'review' | 'ready';
  finishReview?: boolean;
  last?: ChatWorkRequest;
};
type Fixture = typeof globalThis & { workDemo: State };

// Only the temporary Main gets these doubles. Never invoke an installed account, task or file.
function install({ ipcMain }: Pick<typeof import('electron'), 'ipcMain'>) {
  const state: State = { calls: [], plans: {} };
  (globalThis as Fixture).workDemo = state;
  const projects = ['Atlas', 'Foro'].map(name => ({ name, id: name, root: 'C:/Ejemplo/' + name, preferences: {} }));
  for (const key of ['acp', 'codex', 'cli-agent', 'chat-work']) {
    const channel = 'arconte:' + key;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (_event, method: string, ...args: unknown[]) => {
      if (key !== 'chat-work') {
        if (key === 'acp' && method === 'snapshot' && state.unavailable) throw new Error('Proyectos no disponibles');
        if (method === 'snapshot') return key === 'acp' ? { projects, tasks: [], approvals: [], connections: [] } :
          { available: true, runs: [], busy: false, hasMore: false, dispatches: [] };
        if (method === 'listModels') return { models: [{ id: 'gpt-6.3-astra', displayName: 'Modelo de prueba' }], cliVersion: 'fixture' };
        if (method === 'listOutputs') return [];
        state.calls.push(key + '-' + method);
        throw new Error('Operación de cliente inesperada');
      }
      if (method === 'snapshot') {
        if (!args[0]) throw new Error('Consulta sin ámbito');
        const plan = state.plans[args[0] as string];
        if (plan && state.finishReview) {
          for (const job of plan.jobs) for (const action of job.actions) {
            if (action.status === 'reviewing') action.status = 'done';
          }
          state.finishReview = false;
        }
        if (state.wrongProject && plan) return { ...plan, projectId: 'Foro', prompt: 'No revelar datos de otro proyecto' };
        if (plan && state.stage && plan.status !== 'cancelled') {
          plan.status = state.stage;
          if (state.stage === 'review') {
            plan.jobs.forEach((job, i) => {
              job.status = 'done';
              job.summary = 'Informe ' + i;
              job.actions = [{ id: 'op' + i, kind: i ? 'test' : 'write', status: 'pending', path: 'src/login.js' }];
            });
          }
          state.stage = undefined;
        }
        return plan ?? null;
      }
      state.calls.push(method);
      if (method === 'prepare') {
        const req = args[0] as ChatWorkRequest;
        state.last = req;
        const jobs: WorkJob[] = req.mode === 'mentions' ? [
          { agent: 'codex', instruction: 'Comprueba el teclado' }, { agent: 'claude-code', instruction: 'Propón una prueba' },
        ] : [{ agent: req.agent, instruction: req.prompt }];
        return state.plans[req.projectId] = {
          ...req, id: req.projectId + state.calls.length, status: req.mode === 'auto' ? 'planning' : 'ready', updatedAt: new Date().toISOString(),
          jobs: jobs.map((job, i) => ({ ...job, id: 'job' + i, status: 'planned', model: 'modelo de prueba', actions: [] })),
        };
      }
      const [projectId, id] = args as [string, string];
      const current = state.plans[projectId];
      if (!current || current.id !== id) throw new Error('Identidad incorrecta');
      if (method === 'launch') {
        current.status = 'running';
        current.jobs.forEach((job, i) => Object.assign(job, (args[2] as WorkJob[])[i], { status: 'running' }));
        if (state.lost) throw new Error('Sin acuse');
      } else if (method === 'cancel') {
        if (current.status === 'running') current.error = 'No se puede confirmar el envío anterior.';
        current.status = 'cancelled';
        current.jobs.forEach(job => { job.status = 'cancelled'; });
      } else if (method === 'decide') {
        const actions = current.jobs.flatMap(job => job.actions);
        const action = actions.find(item => item.id === args[2]);
        if (!action || action.status !== 'pending') throw new Error('Acción incorrecta');
        action.status = args[3] ? 'reviewing' : 'rejected';
        if (!actions.some(item => ['pending','reviewing'].includes(item.status))) current.status = 'done';
      } else throw new Error('Operación desconocida');
      return current;
    });
  }
}

async function withWork(run: (page: Page, app: ElectronApplication) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'arconte-chat-work-'));
  let app: ElectronApplication | undefined;
  try {
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    app = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: { ...process.env,
      ARCONTE_DATA_DIR: dir, ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
      ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none' } });
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByTestId('nav-direct-chat').waitFor();
    page.setDefaultTimeout(5000);
    await app.evaluate(install);
    await stubLiveStart(app);
    await page.getByTestId('nav-direct-chat').click();
    await pickProject(page, 'Atlas', 'direct');
    await run(page, app);
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

const state = (app: ElectronApplication) => app.evaluate(() => (globalThis as Fixture).workDemo);
const change = (app: ElectronApplication, patch: Partial<State>) => app.evaluate((_, next) => {
  Object.assign((globalThis as Fixture).workDemo, next);
}, patch);

async function checkPlacement(page: Page) {
  const problems = await page.locator('.direct-workspace').evaluate(root => {
    // El botón interno de un select personalizable es inerte y forma parte del mismo control.
    const list = Array.from(root.querySelectorAll<HTMLElement>('button:not(select > button), input, select, textarea, summary'))
      .filter(e => e.getClientRects().length);
    const errors: string[] = [];
    for (const [i, a] of list.entries()) {
      const r = a.getBoundingClientRect();
      if (r.right > innerWidth + 1 || r.left < -1) errors.push('fuera ' + a.outerHTML.slice(0, 80));
      for (const b of list.slice(0, i)) {
        const s = b.getBoundingClientRect();
        if (Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 1 &&
          Math.min(r.right, s.right) - Math.max(r.left, s.left) > 1) errors.push('solape ' + a.outerHTML.slice(0, 70) + ' / ' + b.outerHTML.slice(0, 85) + JSON.stringify([r, s]));
      }
    }
    return errors;
  });
  expect(problems).toEqual([]);
}
test('Chat · mención explícita, edición y una decisión por propuesta', async ({}, info) => {
  await withWork(async (page, app) => {
    const control = (key: string) => page.getByTestId(key);
    const chat = control('chat-prompt');
    await chat.fill('Escribe a equipo@ejemplo.test');
    await expect(control('chat-mention-suggestion')).toHaveCount(0);
    const text = 'Acceso en móvil:@Codex comprueba el teclado,@Claude propón una prueba';
    await chat.fill(text);
    await chat.press('Control+Enter');
    await expect(chat).toHaveValue(text + '\n');
    await chat.fill(text);
    await chat.press('Enter');
    await expect(control('chat-send')).toBeDisabled();
    await page.getByRole('button', { name: 'Mantener como texto' }).click();
    await expect(control('chat-send')).toBeEnabled();
    await pickMode(page, 'mentions');
    await control('work-prompt').fill(text);
    await page.getByText('Fuentes del proyecto', { exact: false }).first().click();
    await control('work-files').fill('../otro');
    await expect(control('work-prepare')).toBeDisabled();
    await control('work-files').fill('src/login.js');
    await pickMode(page, 'individual');
    await pickMode(page, 'mentions');
    await expect(control('work-prompt')).toHaveValue(text);
    await page.getByText('Modelos · Predeterminados', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Modelo de Codex', exact: true }).selectOption('gpt-6.3-astra');
    await page.getByRole('combobox', { name: 'Modelo de Claude Code', exact: true }).selectOption('claude-opus-5-5');
    await checkPlacement(page);
    expect((await state(app)).calls).toEqual([]);
    await control('work-prepare').click();
    await expect(control('work-job')).toHaveCount(2);
    expect((await state(app)).last).toMatchObject({ files: ['src/login.js'], models: { codex: 'gpt-6.3-astra', 'claude-code': 'claude-opus-5-5' } });
    await checkPlacement(page);
    await page.screenshot({ path: info.outputPath('reparto.png') });
    await page.getByRole('button', { name: 'Editar reparto' }).click();
    await page.getByRole('textbox', {name: 'Trabajo 2', exact: true}).fill('Prepara las pruebas de acceso');
    await page.getByRole('button', { name: 'Guardar reparto' }).click();
    await page.getByRole('button', { name: 'Editar reparto' }).click();
    await page.getByRole('textbox', { name: 'Trabajo 2', exact: true }).fill('Otro cambio sin guardar');
    await pickProject(page, 'Foro', 'direct');
    await pickProject(page, 'Atlas');
    await expect(page.getByRole('textbox', { name: 'Trabajo 2', exact: true })).toHaveValue('Otro cambio sin guardar');
    await expect(control('work-launch')).toHaveCount(0);
    await page.getByRole('button', { name: 'Descartar edición' }).click();
    await expect(control('work-job').nth(1)).toContainText('Prepara las pruebas');
    await control('work-launch').click();
    await expect(control('work-plan')).toContainText('Trabajo en curso');
    expect((await state(app)).plans.Atlas?.jobs[1]?.instruction).toBe('Prepara las pruebas de acceso');
    await change(app, { stage: 'review' });
    await pickMode(page, 'direct');
    await expect(control('work-notice')).toContainText('Revisa las propuestas');
    await control('work-notice').getByRole('button', { name: 'Ver encargo' }).click();
    await expect(control('work-action')).toHaveCount(2);
    await checkPlacement(page);
    await page.screenshot({ path: info.outputPath('propuestas.png') });
    await control('work-action').nth(1).getByRole('button', { name: 'Revisar y decidir' }).click();
    await expect(control('work-action').nth(1)).toContainText('En revisión');
    const reject = control('work-action').first().getByRole('button', { name: 'Rechazar' });
    await expect(reject).toBeDisabled();
    await expect(control('work-action').first().getByRole('button', {name:'Revisar y decidir'})).toBeDisabled();
    await expect(control('work-cancel')).toBeEnabled();
    await expect(control('work-plan').getByRole('heading', {name:'Revisa las propuestas'})).toBeFocused();
    await change(app, {finishReview:true});
    await expect(reject).toBeEnabled();
    await reject.click();
    await expect(control('work-action').first()).toContainText('Rechazada');
    await expect(control('work-plan')).toContainText('Encargo terminado');
    await pickMode(page, 'direct');
    await expect(chat).toHaveValue(text);
    expect((await state(app)).calls).toEqual(['prepare', 'launch', 'decide', 'decide']);
  });
});

test('Chat · borradores independientes, falta de acuse y cancelación', async ({}, info) => {
  await withWork(async (page, app) => {
    const control = (key: string) => page.getByTestId(key);
    await pickMode(page, 'individual');
    await control('work-prompt').fill('Comprueba el acceso');
    await control('work-conversation').getByRole('combobox', {name: 'Agente', exact: true}).selectOption('claude-code');
    await pickProject(page, 'Foro', 'direct');
    await pickMode(page, 'individual');
    await expect(control('work-prompt')).toHaveValue('');
    await pickProject(page, 'Atlas');
    await expect(control('work-prompt')).toHaveValue('Comprueba el acceso');
    const environment=page.getByRole('button',{name:'Entorno',exact:true});
    if(await environment.getAttribute('aria-expanded')!=='true') await environment.click();
    await page.setViewportSize({ width: 460, height: 820 });
    await page.screenshot({path:info.outputPath('estrecha.png'),fullPage:true});
    await checkPlacement(page);
    await page.getByRole('button', {name:'Ver actividad', exact:true}).click();
    await expect(page.getByRole('heading', { name: 'Actividad', exact: true })).toBeFocused();
    await page.setViewportSize({ width: 390, height: 750 });
    await page.getByText('Fuentes del proyecto', { exact: false }).first().click();
    await page.getByText('Modelos · Predeterminados', { exact: true }).click();
    await checkPlacement(page);
    await control('work-prepare').click();
    expect((await state(app)).last?.agent).toBe('claude-code');
    await change(app, { lost: true });
    await control('work-launch').click();
    await expect(control('work-launch')).toBeDisabled();
    await change(app, { wrongProject: true });
    await page.getByRole('button', { name: 'Consultar estado', exact: true }).click();
    await expect(control('work-conversation')).toContainText('Estado no disponible');
    await expect(control('work-conversation')).not.toContainText('No revelar datos');
    await change(app, { wrongProject: false });
    await page.getByRole('button', {name:'Consultar estado', exact:true}).click();
    await expect(control('work-plan')).toContainText('Trabajo en curso');
    await control('work-cancel').click();
    await expect(control('work-keep')).toBeFocused();
    await control('work-keep').press('Escape');
    await expect(control('work-cancel')).toBeFocused();
    await control('work-cancel').press('Enter');
    await expect(control('work-keep')).toBeFocused();
    await checkPlacement(page);
    await control('work-confirm-cancel').click();
    await expect(control('work-plan')).toContainText('Encargo cancelado');
    await expect(control('work-plan')).toContainText('No se puede confirmar el envío anterior.');
    expect((await state(app)).calls).toEqual(['prepare', 'launch', 'cancel']);
  });
});

test('Chat · un fallo al abrir Proyectos bloquea el destino anterior hasta comprobar el nuevo', async () => {
  await withWork(async (page, app) => {
    await pickProject(page, 'Foro', 'direct');
    await page.getByTestId('chat-prompt').fill('Borrador de Foro');
    await page.getByRole('button',{name:'Proyectos',exact:true}).click();
    await page.locator('#project-agent').selectOption('codex');
    await change(app,{unavailable:true});
    await page.getByRole('button',{name:'Abrir en el chat',exact:true}).click();
    await expect(page.getByTestId('chat-project')).toBeDisabled();
    await expect(page.getByTestId('chat-library')).toBeDisabled();
    await expect(page.getByTestId('chat-prompt')).toBeHidden();
    await expect(page.getByTestId('work-prompt')).toBeHidden();
    await expect(startText(page)).toBeHidden();
    await change(app,{unavailable:false});
    await page.getByRole('button',{name:'Reintentar',exact:true}).click();
    await expectProject(page, 'Atlas');
    await expect(startText(page)).toHaveValue('');
    expect((await state(app)).calls).toEqual([]);
  });
});

test('Chat · abrir desde Proyectos lleva al chat del proyecto con el cliente elegido y conserva lo escrito para el otro', async () => {
  await withWork(async (page, app) => {
    const control = (key: string) => page.getByTestId(key);
    await control('chat-provider').selectOption('claude');
    await control('chat-prompt').fill('@Claude revisa los mensajes');
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await page.locator('#project-agent').selectOption('codex');
    await page.getByRole('button', { name: 'Abrir en el chat', exact: true }).click();
    await expect(startText(page)).toHaveValue('');
    await pickMode(page, 'direct');
    // El botón abre con el agente elegido en Proyectos; el borrador de Claude sigue en Claude.
    await expect(control('chat-provider')).toHaveValue('codex');
    await expect(control('chat-prompt')).toHaveValue('');
    await control('chat-provider').selectOption('claude');
    await expect(control('chat-prompt')).toHaveValue('@Claude revisa los mensajes');
    expect((await state(app)).calls).toEqual([]);
  });
});

test('Chat · las menciones pasan al chat del proyecto sin enviarse ni tocar un encargo anterior', async () => {
  await withWork(async (page, app) => {
    const control = (key: string) => page.getByTestId(key);
    await control('chat-provider').selectOption('claude');
    await control('chat-prompt').fill('@Claude revisa los mensajes');
    await pickMode(page, 'mentions');
    await page.getByText('Fuentes del proyecto', { exact: false }).first().click();
    await control('work-files').fill('anterior.md');
    await pickMode(page, 'direct');
    await expect(control('chat-provider')).toHaveValue('claude');
    await expect(control('chat-prompt')).toHaveValue('@Claude revisa los mensajes');
    await page.getByRole('button', { name: 'Trabajar con agentes' }).click();
    // Lo que promete el aviso: el texto queda escrito en el chat del proyecto y nada más se mueve.
    await expect(startText(page)).toHaveValue('@Claude revisa los mensajes');
    await pickMode(page, 'mentions');
    await expect(control('work-prompt')).toHaveValue('');
    await expect(control('work-files')).toHaveValue('anterior.md');
    expect((await state(app)).calls).toEqual([]);
  });
});

test('Chat · planificación automática, alcance por proyecto y descarte antes del envío', async ({}, info) => {
  await withWork(async (page, app) => {
    const control = (key: string) => page.getByTestId(key);
    await pickMode(page, 'auto');
    await control('work-prompt').fill('Mejora el formulario');
    await control('work-conversation').getByRole('combobox', {name: 'Coordinador', exact: true}).selectOption('claude-code');
    await expect(control('work-prepare')).toBeEnabled();
    await page.screenshot({ path: info.outputPath('automatico.png') });
    await control('work-prepare').click();
    await expect(control('work-plan')).toContainText('Preparando el reparto');
    expect((await state(app)).last).toMatchObject({ projectId: 'Atlas', mode:'auto', agent:'claude-code' });
    await change(app, { stage: 'ready' });
    await expect(control('work-launch')).toBeEnabled();
    await pickMode(page, 'individual');
    await expect(control('work-prepare')).toBeDisabled();
    await page.getByRole('button', { name: 'Ver encargo', exact: true }).click();
    await control('work-cancel').click();
    await control('work-confirm-cancel').click();
    await expect(control('work-plan')).toContainText('Encargo cancelado');
    expect((await state(app)).calls).toEqual(['prepare', 'cancel']);
  });
});
