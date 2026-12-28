import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { openSettings } from './helpers/routes.ts';

test.describe.configure({ timeout: 90_000 });

async function withProjects(check: (fixture: {
  desktop: ElectronApplication; page: Page; first: string; second: string; file: string;
}) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'arconte-chat-bridge-ux-'));
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const paths = [join(root, 'Norte'), join(root, 'Sur'), join(root, 'state')] as const;
  let desktop: ElectronApplication | undefined;
  try {
    for (const dir of paths) await mkdir(dir);
    const file = join(paths[0], 'nota.txt');
    await writeFile(file, 'Primera línea\nSegunda línea');
    await writeFile(join(paths[1], 'nota.txt'), 'Otro contenido');
    desktop = await _electron.launch({
      executablePath, args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: paths[2], ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
    });
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    const first = await page.evaluate(async dir => (await window.arconte.acp.createProject('Norte', dir)).id, paths[0]);
    const second = await page.evaluate(async dir => (await window.arconte.acp.createProject('Sur', dir)).id, paths[1]);
    await check({ desktop, page, first, second, file });
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

test('El chat lateral conserva el borrador por proyecto y vincula el permiso a la consulta visible', async () => {
  await withProjects(async ({ page, first, second, file }) => {
    const tab = page.getByTestId('rail-tab-side-chat');
    const toggle = page.getByRole('button', { name: 'Entorno', exact: true });
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await tab.click();
    const project = page.getByTestId('side-chat-project-select');
    const path = page.getByTestId('side-chat-file-input');
    const question = page.getByTestId('side-chat-question-input');
    const pin = page.getByTestId('side-chat-pin-btn');
    const send = page.getByTestId('side-chat-send-btn');
    const thread = page.getByTestId('side-chat-thread');
    const confirm = page.getByTestId('side-chat-promote-confirm');
    await project.selectOption(first);
    await path.fill('nota.txt');
    await pin.click();
    await expect(page.getByTestId('side-chat-pinned-box')).toContainText('Primera línea');
    await question.fill('Pregunta del norte');
    await send.click();
    await expect(thread).toContainText('Pregunta del norte');
    await confirm.check();
    await question.fill('Borrador del norte');
    await project.selectOption(second);
    await expect(thread).toBeHidden();
    await expect(path).toHaveValue('');
    await expect(question).toHaveValue('');
    await expect(page.getByTestId('side-chat-pinned-box')).toBeHidden();
    await path.fill('nota.txt');
    await pin.click();
    await question.fill('Pregunta del sur');
    await send.click();
    await expect(thread).toContainText('Pregunta del sur');
    await expect(thread).not.toContainText('Pregunta del norte');
    await expect(confirm).not.toBeChecked();
    await project.selectOption(first);
    await expect(thread).toContainText('Pregunta del norte');
    await expect(question).toHaveValue('Borrador del norte');
    await expect(confirm).not.toBeChecked();
    await pin.click();
    await expect(send).toBeEnabled();
    await page.getByTestId('side-chat-end-input').fill('1');
    await expect(send).toBeDisabled();
    await pin.click();
    await send.click();
    await expect(thread).toContainText('Borrador del norte');
    await confirm.check();
    await writeFile(file, 'Versión nueva');
    await page.getByTestId('side-chat-freshness-btn').click();
    await expect(page.getByTestId('side-chat-freshness-badge')).toHaveText('Versión anterior');
    await expect(confirm).not.toBeChecked();
    await expect(page.getByTestId('side-chat-pinned-box')).toBeHidden();
    await pin.click();
    await question.fill('Consulta actualizada');
    await send.click();
    await expect(thread).toContainText('Consulta actualizada');
    await confirm.check();
    await page.getByTestId('side-chat-promote-btn').click();
    await expect(page.getByTestId('side-chat-promoted-id')).toBeAttached();
    const threads = await page.evaluate(async () => (await window.arconte.sideChat.getSnapshot()).threads);
    expect(threads.find(t => t.projectId === first)?.promotedTaskIds).toHaveLength(1);
    expect(threads.find(t => t.projectId === second)?.promotedTaskIds).toHaveLength(0);
  });
});

test('Puente local separa destinos, conserva el ID al reintentar y no lo reutiliza al reabrir', async () => {
  await withProjects(async ({ desktop, page, first, second, file }) => {
    await openSettings(page, 'integrations');
    await page.getByTestId('arcontehub-toggle-btn').click();
    const textTarget = page.getByTestId('arcontehub-project-select');
    const fileTarget = page.getByTestId('arcontehub-file-project-select');
    const textId = page.getByTestId('bridge-text-request-id');
    const fileId = page.getByTestId('bridge-file-request-id');
    const content = page.locator('#bridge-text-content');
    const save = page.getByTestId('arcontehub-receive-text-btn');
    const preview = page.getByTestId('arcontehub-last-preview');
    const items = page.getByTestId('arcontehub-items-list');
    await expect(textTarget).toHaveValue('');
    await expect(fileTarget).toHaveValue('');
    await textTarget.selectOption(first);
    await fileTarget.selectOption(second);
    const firstTextId = await textId.inputValue();
    const firstFileId = await fileId.inputValue();
    await content.fill('Antes de editar');
    await page.getByTestId('arcontehub-preview-btn').click();
    await expect(preview).toContainText('Antes de editar');
    await content.fill('Después de editar');
    await expect(preview).toBeHidden();
    await expect(textId).toHaveValue(firstTextId);
    await save.click();
    await expect(items).toContainText(firstTextId);
    await desktop.evaluate(({ dialog }, path) => {
      Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [path] }) });
    }, file);
    await page.getByTestId('arcontehub-pick-file-btn').click();
    await page.getByTestId('arcontehub-receive-file-btn').click();
    await expect(items).toContainText(firstFileId);
    const saved = await page.evaluate(async () => (await window.arconte.arconteHub.getSnapshot()).items);
    expect(saved.find(item => item.requestId === firstFileId)?.projectId).toBe(second);
    expect(saved.find(item => item.requestId === firstTextId)?.projectId).toBe(first);
    await page.reload();
    await openSettings(page, 'integrations');
    await expect(items).toContainText(firstTextId);
    await expect(textId).not.toHaveValue(firstTextId);
    await expect(fileId).not.toHaveValue(firstFileId);
    await textTarget.selectOption(first);
    await content.fill('Segundo borrador');
    await save.click();
    await expect(items.locator('li')).toHaveCount(3);
    // Simula un acuse perdido. El ID se conserva tras un conflicto y se renueva tras el acuse.
    await page.locator('details summary', { hasText: 'Identificador de solicitud automático' }).click();
    await textId.fill(firstTextId);
    await content.fill('Contenido distinto');
    await save.click();
    await expect(page.getByTestId('arcontehub-error')).toBeVisible();
    await expect(textId).toHaveValue(firstTextId);
    await content.fill('Después de editar');
    await save.click();
    await expect(textId).not.toHaveValue(firstTextId);
    await expect(items.locator('li')).toHaveCount(3);
    await page.getByTestId('arcontehub-toggle-btn').click();
    await expect(page.getByTestId('arcontehub-status-badge')).toHaveText('Deshabilitado');
  });
});
