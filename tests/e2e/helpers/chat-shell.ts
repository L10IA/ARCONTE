import { expect, type ElectronApplication, type Page } from '@playwright/test';

type ChatMode = 'direct' | 'live' | 'individual' | 'mentions' | 'auto';

/** Elige la carpeta del chat como lo hace la persona. Vacío deja el chat sin proyecto. */
export async function pickProject(page: Page, id: string, mode?: ChatMode) {
  await page.getByTestId('chat-project').click();
  await page.locator(`.project-choices [data-choice="${id}"]`).click();
  await expect(page.getByTestId('chat-project')).toHaveAttribute('data-project', id);
  if (mode && id) await pickMode(page, mode);
}
export const expectProject = (page: Page, id: string) => expect(page.getByTestId('chat-project')).toHaveAttribute('data-project', id);

/** Los proyectos que ofrece el selector, sin contar «Sin proyecto». */
export async function expectProjects(page: Page, count: number) {
  await page.getByTestId('chat-project').click();
  await expect(page.locator('.project-choices .project-choice')).toHaveCount(count);
  await page.keyboard.press('Escape');
}

/** Abre «Más» y devuelve su panel. */
export async function openMore(page: Page) {
  await page.getByTestId('chat-more').click();
  const panel = page.getByRole('dialog', { name: 'Más opciones del chat', exact: true });
  await expect(panel).toBeVisible();
  return panel;
}
/** Pulsa una opción de «Más». */
export async function pickMore(page: Page, testId: string) {
  await (await openMore(page)).getByTestId(testId).click();
}
export const pickMode = (page: Page, mode: ChatMode) => pickMore(page, 'chat-mode-' + mode);

/** El texto por enviar en la pantalla de inicio del chat del proyecto. */
export const startText = (page: Page) => page.locator('.lc-start textarea');

/** La pantalla de inicio del chat del proyecto sin clientes reales. Cualquier otra operación falla. */
export const stubLiveStart = (app: ElectronApplication) => app.evaluate(({ ipcMain }) => {
  ipcMain.removeHandler('arconte:live-chat');
  ipcMain.handle('arconte:live-chat', (_event, method: string) => {
    if (method === 'setup') return { installed: ['codex'], check: null, freeMemory: 8 * 1024 ** 3 };
    if (method === 'client') return { models: [] };
    if (['list', 'recent', 'remembered', 'skills'].includes(method)) return [];
    throw new Error('Operación del chat del proyecto no prevista: ' + method);
  });
});
