import { expect, type Locator, type Page } from '@playwright/test';

/** Entra en LIENZO con la versión indicada. Se abre en 1.1 y recuerda en cada proyecto la que se elija. */
export async function openLienzo(page: Page, version: '1.0' | '1.1') {
  await page.getByTestId('nav-lienzo').click();
  const space = page.getByTestId('lienzo-workspace');
  await expect(space.getByLabel('Proyecto de LIENZO', { exact: true })).not.toHaveValue('');
  const current = (await space.getAttribute('class'))!.includes('is-studio-11') ? '1.1' : '1.0';
  if (current !== version) await page.getByTestId('lienzo-version').click();
}

/** Abre una herramienta de LIENZO 1.1. Las menos usadas están detrás de «Más» cuando no caben todas. */
export async function useTool(tools: Locator, name: string) {
  await expect(tools).toBeVisible();
  const tool = tools.getByRole('button', { name, exact: true }), more = tools.locator('.us-more[aria-expanded=false]');
  if (await more.isVisible() && !await tool.count()) await more.click();
  await tool.click();
}
