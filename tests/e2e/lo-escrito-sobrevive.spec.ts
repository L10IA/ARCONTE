import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

async function open(dir: string) {
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const app = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: dir, ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
  });
  try {
    const page = await app.firstWindow();
    // Ningún cliente real recibe nada. Los borradores, el cifrado y la ventana son los de siempre.
    await app.evaluate(({ ipcMain }) => {
      for (const channel of ['arconte:codex', 'arconte:cli-agent']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, method: string) => {
          if (method === 'snapshot') return { available: true, busy: false, runs: [], dispatches: [], hasMore: false };
          if (method === 'listModels') return { models: [], cliVersion: 'prueba' };
          if (method === 'listOutputs') return [];
          throw Error('Cliente deshabilitado en la prueba.');
        });
      }
    });
    await page.setViewportSize({ width: 1440, height: 940 });
    return { app, page };
  } catch (error) { await app.close(); throw error; }
}

/** Una carpeta de proyecto y un perfil que duran varios arranques. */
async function sessions(run: (start: (check: (page: Page, app: ElectronApplication) => Promise<void>) => Promise<void>, folder: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'arconte-escrito-'));
  try {
    const folder = join(root, 'Norte');
    await mkdir(folder);
    await run(async check => {
      const { app, page } = await open(join(root, 'perfil'));
      try { await check(page, app); } finally { if (app.process().exitCode === null) await app.close(); }
    }, folder);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
}
const project = (page: Page, folder: string) => page.evaluate(async path => (await window.arconte.acp.createProject('Norte', path)).id, folder);

async function sideChat(page: Page) {
  await page.getByRole('button', { name: 'Inicio', exact: true }).click();
  const toggle = page.getByRole('button', { name: 'Entorno', exact: true });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await page.getByTestId('rail-tab-side-chat').click();
  return page.getByTestId('side-chat-question-input');
}

test.describe.configure({ timeout: 120_000 });

test('El mensaje a medias acompaña al cambiar de cliente y sigue ahí al reabrir ARCONTE', async () => {
  await sessions(async (start, folder) => {
    let id = '';
    await start(async page => {
      id = await project(page, folder);
      await page.getByTestId('nav-direct-chat').click();
      await page.getByTestId('chat-project').selectOption(id);
      const prompt = page.getByTestId('chat-prompt'), provider = page.getByTestId('chat-provider');
      await prompt.fill('Compara las dos rutas');
      for (const client of ['claude', 'gemini', 'codex', 'claude']) {
        await provider.selectOption(client);
        await expect(prompt).toHaveValue('Compara las dos rutas');
      }
    });
    await start(async page => {
      await expect(page.getByTestId('chat-project')).toHaveValue(id);
      await expect(page.getByTestId('chat-provider')).toHaveValue('claude');
      const prompt = page.getByTestId('chat-prompt');
      await expect(prompt).toHaveValue('Compara las dos rutas');
      // Sin nada pendiente, ARCONTE vuelve a empezar en un chat nuevo.
      await prompt.fill('');
    });
    await start(async page => {
      await expect(page.getByTestId('inbox-prompt')).toBeEditable();
      await expect(page.getByTestId('chat-project')).toHaveValue('');
    });
  });
});

test('Un corte repentino no se lleva lo escrito en el chat libre', async () => {
  await sessions(async start => {
    await start(async (page, app) => {
      await page.getByTestId('inbox-prompt').fill('Una idea para el sábado');
      await page.waitForTimeout(2000);
      const closed = once(app.process(), 'exit');
      app.process().kill();
      await closed;
    });
    await start(async page => {
      await expect(page.getByTestId('inbox-prompt')).toHaveValue('Una idea para el sábado');
      await page.reload();
      await expect(page.getByTestId('inbox-prompt')).toHaveValue('Una idea para el sábado');
    });
  });
});

test('Encargos, Proyectos, chat lateral y tareas conservan su texto al cerrar', async () => {
  await sessions(async (start, folder) => {
    const agents = { antigravity: '#acp-prompt', codex: '#codex-prompt', claude: '#cli-agent-prompt' };
    let id = '';
    await start(async page => {
      id = await project(page, folder);
      await (await sideChat(page)).fill('¿Qué hace esta línea?');
      await page.locator('#task-title').fill('Llamar al taller');
      await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
      for (const [agent, field] of Object.entries(agents)) {
        await page.locator('#project-agent').selectOption(agent);
        await page.locator(field).fill('Pendiente para ' + agent);
      }
      await page.getByTestId('nav-direct-chat').click();
      await page.getByTestId('chat-project').selectOption(id);
      await page.getByTestId('chat-mode-auto').click();
      await page.getByTestId('work-prompt').fill('Reparte la revisión del catálogo');
    });
    await start(async page => {
      await expect(page.getByTestId('chat-project')).toHaveValue(id);
      await expect(page.getByTestId('work-prompt')).toHaveValue('Reparte la revisión del catálogo');
      await expect(await sideChat(page)).toHaveValue('¿Qué hace esta línea?');
      await expect(page.locator('#task-title')).toHaveValue('Llamar al taller');
      await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
      for (const [agent, field] of Object.entries(agents)) {
        await page.locator('#project-agent').selectOption(agent);
        await expect(page.locator(field)).toHaveValue('Pendiente para ' + agent);
      }
    });
  });
});

test('Un reparto preparado sigue ahí al reabrir ARCONTE, con sus cambios y sin enviarse', async () => {
  await sessions(async (start, folder) => {
    let id = '';
    await writeFile(join(folder, 'nota.md'), 'Título provisional');
    await start(async page => {
      id = await project(page, folder);
      await page.getByTestId('nav-direct-chat').click();
      await page.getByTestId('chat-project').selectOption(id);
      await page.getByTestId('chat-mode-mentions').click();
      await page.getByTestId('work-prompt').fill('@Codex Revisa el título @Claude Propón otro');
      await page.locator('.cw-sources summary').first().click();
      await page.getByTestId('work-files').fill('nota.md');
      await page.getByTestId('work-prepare').click();
      await expect(page.getByTestId('work-job')).toHaveCount(2);
      await page.getByTestId('work-edit').click();
      await page.getByLabel('Trabajo 2', { exact: true }).fill('Propón tres títulos');
      await page.getByRole('button', { name: 'Guardar reparto' }).click();
    });
    await start(async page => {
      await expect(page.getByTestId('chat-project')).toHaveValue(id);
      await expect(page.getByTestId('work-job')).toHaveCount(2);
      await expect(page.getByTestId('work-job').nth(1)).toContainText('Propón tres títulos');
      await expect(page.getByTestId('work-launch')).toBeEnabled();
      const saved = await page.evaluate(projectId => window.arconte.chatWork.snapshot(projectId), id);
      expect([saved!.status, saved!.files, saved!.jobs.map(job => job.status)]).toEqual(['ready', ['nota.md'], ['planned', 'planned']]);
      await page.getByTestId('work-cancel').click();
      await page.getByTestId('work-confirm-cancel').click();
      await expect(page.getByTestId('work-launch')).toHaveCount(0);
    });
    await start(async page => {
      const saved = await page.evaluate(projectId => window.arconte.chatWork.snapshot(projectId), id);
      expect(saved!.status).toBe('cancelled');
    });
  });
});
