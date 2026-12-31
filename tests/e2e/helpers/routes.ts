import { expect, type Page } from '@playwright/test';

// Rutas de la Ola UI-4 (docs/plans/ola-ui-4-migracion-e2e.md):
// - Los paneles de gobierno viven en Configuración, cada uno en su categoría.
// - Entregables, flujos de producción, calidad y colaboración viven en Proyectos → «Producción y calidad»,
//   con el proyecto fijado.

export type SettingsCategory =
  | 'appearance-a11y'
  | 'models'
  | 'privacy-security'
  | 'backups-data'
  | 'bar-shortcuts'
  | 'integrations'
  | 'local-extensions'
  | 'team'
  | 'updates';

export async function openSettings(page: Page, category: SettingsCategory): Promise<void> {
  await page.getByTestId('nav-settings').click();
  await page.getByTestId(`settings-nav-${category}`).click();
  await expect(page.getByTestId(`settings-nav-${category}`)).toHaveAttribute('aria-current', 'true');
}

export type ProductionTab = 'deliverables' | 'workflows' | 'qa' | 'collaboration' | 'editor';

/** Abre «Producción y calidad» de un proyecto en una pestaña. `projectId` es el id que devuelve `acp.createProject`. */
export async function openProjectProduction(page: Page, projectId: string, tab: ProductionTab): Promise<void> {
  await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
  const select = page.locator('#acp-project');
  await expect(select).toBeEnabled();
  await select.selectOption(projectId);
  await page.getByTestId('project-nav-production').click();
  await expect(page.getByTestId('project-production-view')).toBeVisible();
  await page.getByTestId(`project-prod-tab-${tab}`).click();
  await expect(page.getByTestId(`project-prod-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
}

/** Despliega «Avanzado» en FORJA, donde vive todo lo que no es el cuadro de entrada. */
export async function openForgeAdvanced(page: Page): Promise<void> {
  const advanced = page.getByTestId('forge-advanced');
  if (await advanced.getAttribute('open') === null) await advanced.locator('> summary').click();
  await expect(advanced).toHaveAttribute('open');
}

/** Abre FORJA con «Avanzado» desplegado. */
export async function openForge(page: Page): Promise<void> {
  await page.getByTestId('nav-forge').click();
  await openForgeAdvanced(page);
}

/** Abre una herramienta de FORJA por su pestaña. */
export async function openForgeTab(
  page: Page,
  tab: 'forge-tab-pdf' | 'forge-tab-image' | 'tab-forge-external' | 'tab-workflows' | 'tab-visual-studio',
): Promise<void> {
  await openForge(page);
  await page.getByTestId(tab).click();
  await expect(page.getByTestId(tab)).toHaveAttribute('aria-selected', 'true');
}
