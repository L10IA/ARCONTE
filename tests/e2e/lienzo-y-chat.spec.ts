import { expect, test } from '@playwright/test';
import { expectProject, pickMore } from './helpers/chat-shell.ts';
import { openTeam, withLive } from './helpers/live-fixture.ts';
import { openLienzo } from './helpers/lienzo.ts';

test('LIENZO y el chat comparten conversación: del chat al diseño, de una pieza a los agentes y vuelta', async ({}, info) => {
  test.setTimeout(150_000);
  await withLive({ 'a.txt': 'a\n' }, async world => {
    const { page, project } = world;
    await openTeam(world, ['Claude']);
    const start = page.locator('.direct-workspace:not(.lienzo-team) .lc-start textarea');

    // /forja lleva lo pedido y el proyecto, sin enviar nada.
    await start.fill('/forja contar palabras de un informe');
    await start.press('Enter');
    const need = page.getByLabel('¿Qué herramienta necesitas?');
    await expect(need).toHaveValue('contar palabras de un informe');
    await expect(page.locator('#forge-isolated-project')).toHaveValue(project.id);
    expect(await page.evaluate(id => window.arconte.liveChat.list(id), project.id)).toEqual([]);
    await page.getByTestId('nav-direct-chat').click();

    // /lienzo lleva el proyecto y lo pedido. No envía nada.
    await start.fill('/lie');
    await expect(page.getByRole('listbox', { name: 'Herramientas y skills' })).toContainText('/lienzo');
    await start.fill('/lienzo Diseña la pantalla de citas');
    await start.press('Enter');
    const space = page.getByTestId('lienzo-workspace'), beside = space.locator('.lienzo-team');
    await expect(space.getByLabel('Proyecto de LIENZO', { exact: true })).toHaveValue(project.id);
    await expect(beside.locator('textarea')).toHaveValue('Diseña la pantalla de citas');
    expect(await page.evaluate(id => window.arconte.liveChat.list(id), project.id)).toEqual([]);

    // Desde una pieza se escribe de qué se habla.
    await expect(page.getByTestId('lienzo-ask')).toBeVisible();
    await page.getByTestId('lienzo-ask').click();
    await expect(beside.locator('textarea')).toHaveValue(/Diseña la pantalla de citas\n\nEn LIENZO, pantalla «.+»: $/);
    await expect(beside.locator('textarea')).toBeFocused();
    await page.screenshot({ path: info.outputPath('lienzo.png') });
    await beside.locator('textarea').fill('Diseña la pantalla de citas');
    const asked = world.app.waitForEvent('window');
    await beside.locator('textarea').press('Enter');
    const review = await asked;
    await expect(review.locator('#confirm')).toBeEnabled();
    await review.locator('#confirm').click();
    await expect(beside.locator('.lc-roster')).toBeVisible();

    // Es la misma conversación en el chat.
    await page.getByTestId('lienzo-to-chat').click();
    await expectProject(page, project.id);
    await expect(page.locator('.direct-workspace:not(.lienzo-team) .lc-thread')).toContainText('Diseña la pantalla de citas');

    // Y se vuelve al diseño desde «Más».
    await pickMore(page, 'chat-to-lienzo');
    await expect(beside.locator('.lc-thread')).toContainText('Diseña la pantalla de citas');

    // LIENZO 1.0 también ofrece trabajar con agentes.
    await openLienzo(page, '1.0');
    await page.getByTestId('lienzo-live').click();
    await expect(beside.locator('.lc-roster')).toBeVisible();
    expect(world.errors).toEqual([]);
  });
});
