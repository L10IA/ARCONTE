import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { openForge } from './helpers/routes.ts';

type Fixture = {
  attempts: string[];
  saved: { projectId: string; targetRef: string; comment: string }[];
  hold?: string;
  release?: () => void;
};
type Main = typeof globalThis & { visualIsolation: Fixture };

test('FORJA mantiene los borradores de Estudio visual por proyecto y revoca la autorización al volver', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-forge-visual-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  let desktop: ElectronApplication | undefined;
  try {
    const folders = [join(root, 'a'), join(root, 'b')];
    await Promise.all(folders.map(dir => mkdir(dir)));
    desktop = await _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'data'),
        ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none',
        ARCONTE_ANTIGRAVITY_MEMORY_ROOT: 'none', ARCONTE_GEMINI_MEMORY_ROOT: 'none', ARCONTE_OPENCODE_MEMORY_ROOT: 'none' },
    });
    const page = await desktop.firstWindow();
    const nav = page.getByTestId('nav-forge');
    await nav.waitFor();
    // El selector de proyectos y los controles son reales. Los dobles bloquean
    // tanto la generación como las consultas a cuentas y modelos.
    await desktop.evaluate(({ ipcMain }) => {
      const state: Fixture = { attempts: [], saved: [] };
      (globalThis as Main).visualIsolation = state;
      for (const channel of ['arconte:visual-studio', 'arconte:api-connections', 'arconte:codex', 'arconte:cli-agent']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (_event, method: string, input) => {
          if (channel === 'arconte:api-connections' && method === 'getSnapshot') {
            return { connections: [{ id: 'demo', label: 'Prueba', host: 'api.example.org', baseUrl: 'https://api.example.org',
              dataLeavesDevice: true, enabledModels: ['modelo-1', 'modelo-2'], hasKey: true }] };
          }
          if (channel === 'arconte:visual-studio' && (method === 'getSnapshot' || method === 'addAnnotation')) {
            const id = method === 'getSnapshot' ? input : input.projectId;
            if (method === 'addAnnotation') state.saved.push({ projectId: id, targetRef: input.targetRef, comment: input.comment });
            const delayed = !!state.hold && state.hold === id;
            if (delayed) {
              state.hold = undefined;
              await new Promise<void>(resolve => { state.release = resolve; });
            }
            return { assets: [], annotations: [], audits: [], delegatedImageGenerationStatus: {
              status: 'available-via-codex-desktop', usesBilledApi: false, reason: delayed ? 'Respuesta antigua' : 'Proyecto ' + id,
            } };
          }
          state.attempts.push(channel + '.' + method);
          throw new Error('Operación fuera del recorrido local');
        });
      }
    });
    const { a, b } = await page.evaluate(async dirs => ({
      a: (await window.arconte.acp.createProject('Taller A', dirs[0]!)).id,
      b: (await window.arconte.acp.createProject('Taller B', dirs[1]!)).id,
    }), folders);
    const header = page.locator('#forge-isolated-project');
    const control = (id: string) => page.getByTestId('vs-' + id);
    const project = control('project-select');
    const status = control('delegated-status');
    const visual = page.getByTestId('tab-visual-studio');
    const approval = control('api-billing-checkbox');
    const api = control('api-prompt-input');
    const codex = control('codex-prompt-input');
    const comment = page.locator('#vs-ann-comment');
    const target = page.locator('#vs-ann-target');
    const paths = page.locator('#vs-audit-paths');
    await openForge(page);
    await header.selectOption(a);
    await visual.click();
    await expect(status).toContainText('Proyecto ' + a);
    await comment.fill('Comentario A');
    await api.fill('Imagen A');
    await codex.fill('Dibujo A');
    await approval.check();
    await project.selectOption(b);
    await expect(status).toContainText('Proyecto ' + b);
    for (const field of [comment, api, codex]) await expect(field).toHaveValue('');
    await expect(approval).not.toBeChecked();
    await page.locator('#vs-ann-kind').selectOption('page');
    await target.fill('index.html');
    await comment.fill('Comentario B');
    await paths.fill('pagina-b.html');
    await api.fill('Imagen B');
    await codex.fill('Dibujo B');
    await approval.check();
    await control('api-model-select').selectOption('modelo-2');
    await expect(approval).not.toBeChecked();
    await approval.check();
    await api.fill('Imagen B revisada');
    await expect(approval).not.toBeChecked();
    await approval.check();
    await page.getByTestId('tab-forge-external').click();
    await visual.click();
    await expect(header).toHaveValue(a);
    await expect(project).toHaveValue(b);
    await expect(status).toContainText('Proyecto ' + b);
    await expect(approval).not.toBeChecked();
    await expect(control('api-generate-btn')).toBeDisabled();
    await expect(target).toHaveValue('index.html');
    await expect(comment).toHaveValue('Comentario B');
    await expect(api).toHaveValue('Imagen B revisada');
    await expect(codex).toHaveValue('Dibujo B');
    await control('add-annotation-btn').click();
    await expect(comment).toHaveValue('');

    // Una lectura retrasada de A no puede reemplazar el estado nuevo de B.
    await desktop.evaluate((_electron, id) => { (globalThis as Main).visualIsolation.hold = id; }, a);
    await project.selectOption(a);
    await expect.poll(() => desktop!.evaluate(() => !!(globalThis as Main).visualIsolation.release)).toBe(true);
    await expect(comment).toHaveValue('Comentario A');
    await expect(paths).toHaveValue('');
    await expect(api).toHaveValue('Imagen A');
    await expect(codex).toHaveValue('Dibujo A');
    await expect(approval).not.toBeChecked();
    await project.selectOption(b);
    await expect(status).toContainText('Proyecto ' + b);
    await desktop.evaluate(() => { (globalThis as Main).visualIsolation.release!(); });
    await expect(paths).toHaveValue('pagina-b.html');
    await expect(control('api-model-select')).toHaveValue('modelo-2');
    await expect(status).toContainText('Proyecto ' + b);
    await approval.check();
    await header.selectOption(b);
    await expect(status).toContainText('Proyecto ' + b);
    await header.selectOption(a);
    await expect(status).toContainText('Proyecto ' + a);
    await expect(comment).toHaveValue('Comentario A');
    await expect(approval).not.toBeChecked();
    await header.selectOption(b);
    await expect(status).toContainText('Proyecto ' + b);
    await expect(api).toHaveValue('Imagen B revisada');
    await expect(approval).not.toBeChecked();
    const result = await desktop.evaluate(() => {
      const { saved, attempts } = (globalThis as Main).visualIsolation;
      return { saved, attempts };
    });
    expect(result.saved).toEqual([{ projectId: b, targetRef: 'index.html', comment: 'Comentario B' }]);
    expect(result.attempts).toEqual([]);
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
