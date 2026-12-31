import { expectProject } from './helpers/chat-shell.ts';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatWorkSnapshot } from '../../packages/contracts/src/chat-work.ts';

type Probe = typeof globalThis & { unexpected: string[]; resumeTask: () => void };

async function withProjects(run: (desktop: ElectronApplication, north: string, south: string) => Promise<void>) {
  const temp = await mkdtemp(join(tmpdir(), 'arconte-project-hub-'));
  let desktop: ElectronApplication | undefined;
  try {
    const north = join(temp, 'Norte');
    const south = join(temp, 'Sur');
    await mkdir(north);
    await mkdir(south);
    const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
    desktop = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: {
      ...process.env, ARCONTE_DATA_DIR: join(temp, 'perfil'), ARCONTE_CODEX_MEMORY_ROOT: 'none',
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_GEMINI_MEMORY_ROOT: 'none',
      ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none',
    } });
    const page = await desktop.firstWindow();
    await expect(page.getByTestId('inbox-prompt')).toBeVisible();
    await desktop.evaluate(({ ipcMain }) => {
      const calls: string[] = [];
      (globalThis as Probe).unexpected = calls;
      for (const channel of ['arconte:codex', 'arconte:cli-agent', 'arconte:chat-work']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_, method) => {
          if (method === 'snapshot') return channel.endsWith('chat-work') ? null : { runs: [] };
          if (method === 'listOutputs') return [];
          calls.push(channel + '/' + method);
          throw Error('No se permiten consultas');
        });
      }
    });
    await run(desktop, north, south);
    expect(await desktop.evaluate(() => (globalThis as Probe).unexpected)).toEqual([]);
  } finally {
    await desktop?.close();
    await rm(temp, { force: true, recursive: true, maxRetries: 5, retryDelay: 150 });
  }
}

test('Proyectos distingue carpetas homónimas, filtra por organización y abre la decisión del encargo correcto', async ({}, info) => {
  await withProjects(async (app, north, south) => {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 940 });
    page.setDefaultTimeout(4500);
    const ids = await page.evaluate(async folders => {
      const { acp, organization } = window.arconte;
      const a = await acp.createProject('Atlas', folders.north);
      const b = await acp.createProject('Atlas', folders.south);
      const { entities } = await organization.create({ kind: 'organization', name: 'Estudio Ámbar' });
      const org = entities.find(e => e.kind === 'organization')!;
      const linked = entities.find(e => e.kind === 'project' && e.source?.provider === 'acp-v1' && e.source.nativeId === a.id)!;
      await organization.relate({ parentId: org.id, childId: linked.id,
        parentRevision: org.revision, childRevision: linked.revision });
      return { a: a.id, b: b.id, group: org.id };
    }, { north, south });
    const example: ChatWorkSnapshot = {
      id: 'reparto-1', projectId: ids.a, mode: 'mentions', agent: 'codex', files: [], status: 'review',
      prompt: '@Codex prepara la ficha del norte', updatedAt: new Date().toISOString(),
      jobs: [{ id: 'tarea', agent: 'codex', instruction: 'Prepara la ficha del norte', model: 'modelo local de prueba',
        status: 'done', actions: [{ id: 'accion', kind: 'write', path: 'norte.json', status: 'pending' }] }],
    };
    await app.evaluate(({ ipcMain }, item) => {
      ipcMain.removeHandler('arconte:chat-work');
      ipcMain.handle('arconte:chat-work', (_, method, id) => {
        if (method === 'snapshot') return item.projectId === id ? item : null;
        (globalThis as Probe).unexpected.push(method);
        throw Error('La decisión corresponde al usuario');
      });
    }, example);
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    const project = page.locator('#acp-project');
    await project.selectOption(ids.b);
    const favorite = page.getByRole('button', { name: 'Proyecto favorito' });
    await favorite.click();
    await expect(favorite).toHaveAttribute('aria-pressed', 'true');
    const open = page.getByRole('button', { name: 'Buscar proyectos', exact: true });
    await open.press('Enter');
    const search = page.getByLabel('Buscar por nombre o carpeta', { exact: true });
    await expect(search).toBeFocused();
    await search.fill('nórte');
    const result = page.locator('.pd-result');
    await expect(result).toHaveCount(1);
    await expect(result).toContainText(north);
    await search.press('Escape');
    await expect(open).toBeFocused();
    await open.click();
    await page.getByRole('button', { name: 'Limpiar filtros' }).click();
    const list = page.getByRole('combobox', { name: 'Mostrar proyectos', exact: true });
    await list.selectOption('favorites');
    await expect(result).toHaveCount(1);
    await expect(result).toContainText(south);
    await list.selectOption('groups');
    await page.getByRole('combobox', { name: 'Organización del proyecto' }).selectOption(ids.group);
    await expect(result).toHaveCount(1);
    await expect(result).toContainText(north);
    await result.press('Enter');
    await expect(page.locator('#ph-project-title')).toBeFocused();
    await expect(project).toHaveValue(ids.a);
    await expect(favorite).toHaveAttribute('aria-pressed', 'false');
    const activity = page.getByRole('button', { name: 'Actividad de los agentes' });
    await activity.click();
    const work = page.getByRole('region', { name: 'Último encargo del chat' });
    await expect(work).toContainText('norte.json');
    await expect(work).toContainText('1 por decidir');
    await open.click();
    await list.selectOption('recent');
    await expect(result.first()).toContainText(north);
    await page.locator('.ph-layout').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('proyectos.png') });
    await page.setViewportSize({ width: 640, height: 810 });
    await expect(result.first()).toBeInViewport();
    expect(await page.locator('.ph-layout').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('directorio-640.png') });
    await result.nth(1).click();
    await expect(project).toHaveValue(ids.b);
    await expect(favorite).toHaveAttribute('aria-pressed', 'true');
    await activity.click();
    await expect(page.locator('.ph-overview')).not.toContainText('norte.json');
    await project.selectOption(ids.a);
    await activity.click();
    await work.getByRole('button', { name: 'Revisar encargo en el chat' }).click();
    await expectProject(page, ids.a);
    await expect(page.getByTestId('work-action')).toContainText('norte.json');
    await page.setViewportSize({ width:1440,height:940 });
    await app.evaluate(({ipcMain},item)=>{
      ipcMain.removeHandler('arconte:chat-work');
      ipcMain.handle('arconte:chat-work',(_,method,id)=>{
        if(method==='snapshot') return item.projectId===id ? item : null;
        (globalThis as Probe).unexpected.push(method);
        throw Error('No se permite ejecutar');
      });
    },{...example,status:'done',jobs:example.jobs.map(j=>({...j,actions:[],summary:'Resultado del norte'}))});
    await page.getByRole('button',{name:'Volver al borrador'}).click();
    await expect(page.getByTestId('work-plan')).toHaveCount(0);
    await page.getByRole('button',{name:'Proyectos',exact:true}).click();
    // El panel puede seguir abierto y sin su dato todavía: mirar si se ve lo cerraría.
    if(await activity.getAttribute('aria-expanded')!=='true') await activity.click();
    await work.getByRole('button',{name:'Ver resultado en el chat'}).click();
    await expect(page.getByTestId('work-plan')).toContainText('Resultado del norte');
  });
});

test('Cambiar de proyecto durante el alta impide el envío sin mezclar borradores', async () => {
  await withProjects(async (app, north, south) => {
    const page = await app.firstWindow();
    await app.evaluate(({ ipcMain }, dirs) => {
      const ready = new Date().toISOString();
      const projects = dirs.map((root, i) => ({ id: String(i), name: i ? 'Sur' : 'Norte', root, preferences: {},
        createdAt: ready, requestedModel: 'prueba', confirmedModel: 'prueba' }));
      const tasks: unknown[] = [];
      const probe = globalThis as Probe;
      ipcMain.removeHandler('arconte:acp');
      ipcMain.handle('arconte:acp', async (_, method, projectId, title) => {
        if (method === 'snapshot') return { projects, tasks, approvals: [], connections: projects.map(p => ({
          projectId: p.id, state: 'connected', sessionId: p.id, activeTaskIds: [],
          configOptions: [{ id: 'model', name: 'Modelo', currentValue: 'prueba', options: [{ value: 'prueba', name: 'Gemini de prueba' }] }],
        })) };
        if (method === 'listOutputs') return [];
        if (method === 'createTask') {
          await new Promise<void>(resolve => { probe.resumeTask = resolve; });
          const created = { id: 't1', projectId, title, createdAt: ready, state: 'ready',
            sessionId: null, stopReason: null, requestedModel: null, confirmedModel: null, history: [] };
          tasks.push(created);
          return created;
        }
        probe.unexpected.push(method);
        throw new Error('Operación no prevista');
      });
    }, [north, south]);
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    const message = page.locator('#acp-prompt');
    await message.fill('Solo corresponde al norte');
    await page.getByRole('button', { name: 'Enviar instrucción', exact: true }).click();
    await expect.poll(() => app.evaluate(() => typeof (globalThis as Probe).resumeTask)).toBe('function');
    await page.getByRole('button', { name: 'Buscar proyectos', exact: true }).click();
    await page.locator('.pd-result').filter({ hasText: 'Sur' }).click();
    await expect(page.locator('#acp-project')).toHaveValue('1');
    await app.evaluate(() => (globalThis as Probe).resumeTask());
    await expect(page.locator('#acp-action-error')).toContainText('Confirma el destino');
    await expect(message).toHaveValue('');
    await expect(page.locator('.acp-workspace')).not.toContainText('Solo corresponde al norte');
    await message.fill('Borrador del sur');
    await page.locator('#acp-project').selectOption('0');
    await expect(message).toHaveValue('Solo corresponde al norte');
    await page.locator('#acp-project').selectOption('1');
    await expect(message).toHaveValue('Borrador del sur');
  });
});
