import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expectProject, pickMode, pickMore, pickProject } from './helpers/chat-shell.ts';
import { withLive } from './helpers/live-fixture.ts';

test('Un solo chat: de los primeros pasos a una tarea hecha en la carpeta, sin elegir modo', async ({}, info) => {
  test.setTimeout(180_000);
  await withLive({ 'agenda.txt': 'lunes\n' }, async world => {
    const { page, project } = world;
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png') });
    await page.reload();
    await page.getByTestId('nav-direct-chat').click();
    await expectProject(page, '');
    await expect(page.getByTestId('first-steps')).toBeVisible();
    await expect(page.locator('.first-steps [data-state=ready]').first()).toBeVisible();
    await shot('1-primeros-pasos');

    // Lo escrito sin carpeta pasa al chat del proyecto al elegirla.
    await page.getByTestId('inbox-prompt').fill('Ordena la agenda');
    await page.getByTestId('chat-project').click();
    await shot('2-selector');
    await page.locator(`.project-choices [data-choice="${project.id}"]`).click();
    const start = page.locator('.lc-start');
    await expect(start.locator('textarea')).toHaveValue('Ordena la agenda');
    await expect(start.locator('.lc-team > li')).toHaveCount(1);
    await shot('3-inicio');
    await page.getByTestId('chat-more').click();
    await shot('4-mas');
    await page.keyboard.press('Escape');

    await world.start('Ordena la agenda');
    await expect(page.locator('.lc-roster .lc-chip')).toHaveCount(1);
    await expect(page.getByTestId('sidebar-conversations')).toContainText('Ordena la agenda');
    await shot('5-conversacion');

    // «Nuevo chat» sigue en la misma carpeta y la barra lateral devuelve a la conversación.
    await page.getByTestId('new-free-chat').click();
    await expect(start).toBeVisible();
    await expectProject(page, project.id);
    await page.getByTestId('sidebar-conversations').getByRole('button').first().click();
    await expect(page.locator('.lc-roster')).toBeVisible();

    // Los modos anteriores siguen en «Más», con un camino de vuelta.
    await pickMode(page, 'individual');
    await page.getByTestId('back-to-chat').click();
    await expect(page.locator('.lc-roster')).toBeVisible();
    await pickMore(page, 'chat-savings');
    await expect(page.getByTestId('live-permissions')).toBeVisible();
    expect(world.errors).toEqual([]);
  });
});

test('Ordenar proyectos: ocultar varios, recuperarlos, renombrar y fijar', async ({}, info) => {
  test.setTimeout(120_000);
  await withLive({ 'agenda.txt': 'lunes\n' }, async world => {
    const { page, project } = world;
    const ids = await page.evaluate(async roots => Promise.all(roots.map(async root => (await window.arconte.acp.createProject(root.split('\\').at(-1)!, root)).id)),
      ['Boceto', 'Cuentas', 'Diario', 'Envíos', 'Fotos'].map(name => { const root = join(world.project.folder, '..', name); mkdirSync(root); return root; }));
    await page.reload();
    await page.getByTestId('nav-direct-chat').click();
    await page.getByTestId('chat-project').click();
    await page.getByTestId('manage-projects').click();
    const panel = page.getByTestId('project-manager'), row = (id: string) => panel.locator(`li[data-project="${id}"]`);
    await expect(panel.locator('li')).toHaveCount(6);
    await page.screenshot({ path: info.outputPath('ordenar.png') });
    for (const id of ids.slice(0, 3)) await row(id).getByRole('checkbox').check();
    await panel.getByTestId('projects-bulk').click();
    await expect(panel.getByRole('status')).toContainText('Se ocultaron 3 proyectos');
    await expect(panel.locator('li')).toHaveCount(3);
    await panel.getByRole('button', { name: /^Ocultos/ }).click();
    await expect(panel.locator('li')).toHaveCount(3);
    await row(ids[0]!).getByRole('checkbox').check();
    await panel.getByTestId('projects-bulk').click();
    await panel.getByRole('button', { name: /^En la lista/ }).click();
    await expect(panel.locator('li')).toHaveCount(4);
    await row(project.id).getByRole('button', { name: /^Renombrar/ }).click();
    await row(project.id).getByRole('textbox').fill('Agenda nueva');
    await row(project.id).getByRole('button', { name: 'Guardar' }).click();
    await expect(row(project.id)).toContainText('Agenda nueva');
    await row(ids[4]!).getByRole('button', { name: /^Fijar/ }).click();
    await page.getByRole('dialog', { name: 'Ordenar proyectos' }).getByRole('button', { name: 'Cerrar' }).click();
    await page.getByTestId('chat-project').click();
    await expect(page.getByRole('region', { name: 'Fijados' })).toContainText('Fotos');
    await expect(page.locator('.project-choices .project-choice')).toHaveCount(4);
    await page.keyboard.press('Escape');
    await pickProject(page, project.id);
    await expect(page.getByTestId('chat-project')).toContainText('Agenda nueva');
    expect(world.errors).toEqual([]);
  });
});
