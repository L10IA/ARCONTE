import { expectProject, expectProjects, pickMode, pickProject } from './helpers/chat-shell.ts';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InboxRequest } from '../../packages/contracts/src/chat-inbox.ts';
import type { ChatWorkRequest } from '../../packages/contracts/src/chat-work.ts';
import type { CodexProjectRequest } from '../../packages/contracts/src/codex-project.ts';
import type { CliAgentRequest } from '../../packages/contracts/src/cli-agent-project.ts';

type State = { turns: InboxRequest[]; native: (CodexProjectRequest | CliAgentRequest)[]; work: ChatWorkRequest[] };
type Fixture = typeof globalThis & { effortTest: State };

// Replace every provider before selecting a project, loading models or sending text.
function install({ ipcMain }: Pick<typeof import('electron'), 'ipcMain'>) {
  const state: State = { turns: [], native: [], work: [] };
  (globalThis as Fixture).effortTest = state;
  const projects = ['Atlas', 'Oeste'].map(id => ({ id, name: id, root: 'C:/Ejemplo/' + id, preferences: {} }));
  for (const key of ['acp', 'codex', 'cli-agent', 'chat-inbox', 'chat-work']) {
    const channel = 'arconte:' + key;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (_event, method: string, arg) => {
      if (key === 'chat-inbox') {
        if (method === 'list') return [];
        if (method === 'send') {
          state.turns.push(arg);
          const now = new Date().toISOString();
          return { id: arg.id, projectId: arg.projectId, title: arg.text, updatedAt: now,
            turns: arg.text.startsWith('@all ') ? arg.members.map((p:InboxRequest,i:number)=>({
              ...arg,...p,groupId:arg.dispatchId,dispatchId:i===0?arg.dispatchId:'sibling',status:'completed',output:'Respuesta de '+p.model,createdAt:now,
              ...(arg.text==='@all Denegado' && {status:'failed',notSent:true,output:'',error:'Envío rechazado.'}),
            })) : [{ ...arg, status: 'completed', output: 'Confirmado', createdAt: now }] };
        }
      }
      if (key === 'chat-work') {
        if (method === 'snapshot') return null;
        if (method === 'prepare') {
          state.work.push(arg);
          return { ...arg, id: 'ejemplo', updatedAt: new Date().toISOString(), status: 'done', jobs: [] };
        }
      }
      if (method === 'snapshot') return key === 'acp' ? { projects, tasks: [], connections: [], approvals: [] }
        : { available: true, busy: false, runs: [], dispatches: [], hasMore: false };
      if (method === 'listModels') return { effectiveDefaultModel: 'gpt-6.2-astra', models: [
        { id: 'gpt-6.2-astra', efforts: ['low', 'high'] }, { id: 'otro', efforts: [] }, { id: 'gpt-6.3-astra' },
      ] };
      if (method === 'listOutputs') return [];
      if ((key === 'codex' || key === 'cli-agent') && method === 'run') {
        state.native.push(arg);
        throw new Error('Falta el acuse de prueba');
      }
      throw new Error('Método inesperado en el perfil de prueba');
    });
  }
}

async function scenario(run: (page: Page, state: () => Promise<State>) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'arconte-effort-'));
  let app: ElectronApplication | undefined;
  try {
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    app = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: { ...process.env,
      ARCONTE_DATA_DIR: dir, ARCONTE_CODEX_MEMORY_ROOT: 'none', ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
      ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none' } });
    const page = await app.firstWindow();
    await page.getByTestId('nav-direct-chat').waitFor();
    await app.evaluate(install);
    await page.getByTestId('nav-direct-chat').click();
    await expectProjects(page, 2);
    await run(page, () => app!.evaluate(() => (globalThis as Fixture).effortTest));
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

test('Chat · Enter envía una vez y Ctrl + Enter sustituye la selección sin salir del editor', async () => {
  await scenario(async (page,state) => {
    const input=page.getByTestId('inbox-prompt');
    await input.fill('Norte y sur');
    await input.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(5,8));
    await input.press('Control+Enter');
    await expect(input).toHaveValue('Norte\nsur');
    expect(await input.evaluate(el => (el as HTMLTextAreaElement).selectionStart)).toBe(6);
    await input.press('Shift+Enter');
    await expect(input).toHaveValue('Norte\n\nsur');
    await input.dispatchEvent('keydown',{key:'Enter',isComposing:true});
    await input.dispatchEvent('keydown',{key:'Enter',repeat:true});
    expect((await state()).turns).toHaveLength(0);
    await input.press('Enter');
    await expect.poll(async () => (await state()).turns.length).toBe(1);
    expect((await state()).turns[0]?.text).toBe('Norte\n\nsur');
  });
});

test('Modelo · al cambiar de cliente coinciden marca, modelo visible y envío de Opus 5.6', async ({}, info) => {
  await scenario(async (page, state) => {
    const model = page.getByLabel('Modelo de la conversación', { exact: true });
    const shown = model.locator('selectedcontent');
    const provider = page.getByLabel('Agente del chat', { exact: true });
    await expect(shown.locator('[data-brand=openai]')).toBeVisible();
    await provider.selectOption('claude');
    await expect(model).toHaveValue('');
    await expect(shown).toHaveText('Claude Opus 5.5');
    await expect(shown.locator('[data-brand=claude]')).toBeVisible();
    await expect.poll(() => shown.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await model.selectOption('claude-opus-5-6');
    await expect(shown).toHaveText('Claude Opus 5.6');
    await page.getByTestId('inbox-effort').selectOption('high');
    await page.getByTestId('inbox-prompt').fill('Revisa el alcance del proyecto y señala qué queda por comprobar.');
    await page.screenshot({ path: info.outputPath('opus-56.png') });
    await page.getByTestId('inbox-send').click();
    await expect.poll(async () => (await state()).turns[0]).toMatchObject({
      client: 'claude', model: 'claude-opus-5-6', effort: 'high',
    });
    await expect(page.locator('.chat-byline [data-brand=claude]')).toBeVisible();
    await provider.selectOption('codex');
    await expect(shown.locator('[data-brand=openai]')).toBeVisible();
  });
});

test('Esfuerzo · catálogo de la sesión, persistencia por modelo, cliente y proyecto', async () => {
  await scenario(async (page, state) => {
    const effort = page.getByTestId('inbox-effort');
    const model = page.getByLabel('Modelo de la conversación');
    const provider = page.getByLabel('Agente del chat');
    await page.getByRole('button', { name: 'Ver modelos', exact: true }).click();
    await expect(effort.locator('option')).toHaveCount(3);
    await expect(effort).toHaveAccessibleName('Esfuerzo de Codex');
    await effort.selectOption('high');
    for (const id of ['otro', 'gpt-6.3-astra']) {
      await model.selectOption(id);
      await expect(effort).toBeDisabled();
      await expect(effort).toHaveValue('');
    }
    await provider.selectOption('claude');
    await expect(effort).toHaveValue('');
    await effort.selectOption('low');
    await model.selectOption('claude-haiku-4-5');
    await expect(effort).toBeDisabled();
    await model.selectOption('claude-opus-5-5');
    await expect(effort).toHaveValue('low');
    await page.getByTestId('inbox-prompt').fill('Hola');
    await page.getByTestId('inbox-send').click();
    await expect(page.getByText('Esfuerzo solicitado · Bajo')).toBeVisible();
    expect((await state()).turns[0]).toMatchObject({ client: 'claude', effort: 'low', projectId: null });
    await page.reload();
    await expect(effort).toHaveValue('high');
    await effort.selectOption('');
    await page.getByTestId('inbox-prompt').fill('Otro saludo');
    await page.getByTestId('inbox-send').click();
    await expect.poll(async () => (await state()).turns.length).toBe(2);
    expect((await state()).turns[1]).not.toHaveProperty('effort');
    await page.getByTestId('new-free-chat').click();
    await pickProject(page, 'Atlas', 'direct');
    await page.getByTestId('chat-provider').selectOption('claude');
    await expect(page.getByTestId('chat-effort')).toBeEnabled();
    await expect(page.getByTestId('chat-effort')).toHaveValue('');
  });
});

test('Esfuerzo · reintento nativo, separación entre proyectos y reparto por agente', async () => {
  await scenario(async (page, state) => {
    const id = (key: string) => page.getByTestId(key);
    await pickProject(page, 'Atlas', 'direct');
    await id('chat-effort').selectOption('high');
    await id('chat-prompt').fill('Explica el objetivo');
    for (const level of ['high', 'high', 'low']) {
      await id('chat-effort').selectOption(level);
      await id('chat-send').click();
      await expect(id('chat-send')).toBeEnabled();
    }
    const native = (await state()).native;
    expect(native.map(r => r.effort)).toEqual(['high', 'high', 'low']);
    expect(native[0]).toMatchObject({ projectId: 'Atlas', model: 'gpt-6.2-astra' });
    expect(native[0]!.dispatchId).toBeTruthy();
    expect(native[0]!.dispatchId).toBe(native[1]!.dispatchId);
    expect(native[1]!.dispatchId).not.toBe(native[2]!.dispatchId);
    await pickProject(page, 'Oeste', 'direct');
    await expect(id('chat-effort')).toHaveValue('');
    await pickProject(page, 'Atlas', 'direct');
    await expect(id('chat-effort')).toHaveValue('low');
    await expect(id('chat-prompt')).toHaveValue('Explica el objetivo');
    await id('chat-provider').selectOption('opencode');
    await expect(id('chat-effort')).toHaveCount(0);
    await pickMode(page, 'mentions');
    await page.locator('.cw-sources summary').filter({ hasText: 'Modelos' }).click();
    await expect(id('work-effort-codex')).toHaveValue('low');
    await id('work-effort-claude').selectOption('high');
    await id('work-prompt').fill('@Codex investiga. @Claude verifica.');
    await id('work-prepare').click();
    await expect.poll(async () => (await state()).work.length).toBe(1);
    expect((await state()).work[0]).toMatchObject({ mode: 'mentions', projectId: 'Atlas',
      efforts: { codex: 'low', 'claude-code': 'high' } });
    await pickMode(page, 'auto');
    await page.getByLabel('Coordinador', { exact: true }).selectOption('claude-code');
    await id('work-prompt').fill('Organiza dos tareas');
    await id('work-prepare').click();
    await expect.poll(async () => (await state()).work.length).toBe(2);
    expect((await state()).work[1]).toMatchObject({ mode: 'auto', agent: 'claude-code',
      efforts: { codex: 'low', 'claude-code': 'high' } });
    await pickMode(page, 'individual');
    await page.getByRole('combobox', { name: 'Agente', exact: true }).selectOption('codex');
    await id('work-prompt').fill('Prepara una propuesta');
    await id('work-prepare').click();
    await expect.poll(async () => (await state()).work.length).toBe(3);
    expect((await state()).work[2]).toMatchObject({ mode: 'individual', agent: 'codex', efforts: { codex: 'low' } });
  });
});

test('Chat · @all identifica a cada participante y mantiene disponible la respuesta individual',async({},info)=>{
  await scenario(async(page,state)=>{
    const input=page.getByTestId('inbox-prompt');
    const button=page.getByTestId('inbox-send');
    await input.fill('@all ¿Qué opinan?');
    await expect(button).toBeDisabled();
    await page.getByTestId('group-toggle').click();
    await page.getByTestId('group-codex-gpt-6.3-astra').click();
    await page.getByTestId('group-claude-claude-opus-5-5').click();
    await expect(button).toBeEnabled();
    await page.screenshot({path:info.outputPath('grupo.png')});
    await page.getByTestId('group-toggle').click();
    await input.press('Enter');
    await expect(page.locator('.ci-main .chat-question')).toHaveCount(1);
    await expect(page.locator('.ci-main .chat-reply')).toHaveCount(2);
    const first=(await state()).turns[0]!;
    expect(first.members?.map(m=>m.model)).toEqual(['gpt-6.3-astra','claude-opus-5-5']);
    expect(first.effort).toBeUndefined();
    await page.screenshot({path:info.outputPath('respuestas.png')});
    await page.getByLabel('Agente del chat',{exact:true}).selectOption('claude');
    await input.fill('Ahora responde solo tú.');
    await input.press('Enter');
    await expect.poll(async()=>(await state()).turns.length).toBe(2);
    const last=(await state()).turns[1]!;
    expect(last.client).toBe('claude');
    expect(last.id).toBe(first.id);
    await expect(input).toHaveValue('');
    await input.fill('@all Denegado');
    await input.press('Enter');
    await expect(page.getByText('Envío rechazado.',{exact:true})).toHaveCount(2);
    await expect(input).toHaveValue('@all Denegado');
    expect((await state()).turns.length).toBe(3);
  });
});

test('Chat de proyecto · menú, ayuda y paso a grupo sin entregar datos al cliente',async()=>{
  await scenario(async(page,state)=>{
    await pickProject(page, 'Atlas', 'direct');
    const field=page.getByTestId('chat-prompt');
    await field.fill('/ayuda');
    await expect(page.getByTestId('chat-command-ayuda')).toBeVisible();
    await field.press('Enter');
    await expect(page.getByText('ARCONTE · Ayuda local · 0 tokens')).toBeVisible();
    await field.fill('@all Revisad esta idea.');
    await page.getByRole('button',{name:'Preparar grupo'}).click();
    await expect(page.getByTestId('inbox-prompt')).toHaveValue('@all Revisad esta idea.');
    await expectProject(page, 'Atlas');
    await expect(page.getByTestId('inbox-send')).toBeDisabled();
    expect((await state()).native).toEqual([]);
    expect((await state()).turns).toEqual([]);
  });
});
