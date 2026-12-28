import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { seedProjectWithResults } from './helpers/seed.ts';

// Ola 5 · Encuadre: abrir un resultado del proyecto en el visor de solo lectura, ceder y recuperar el control
// y cerrar, sin modificar el archivo.
test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

test('Encuadre abre el visor de un resultado, cede y recupera el control y no toca el archivo', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-encuadre-e2e-'));
  const projectRoot = join(root, 'Proyecto Ola 5');
  const seed = await seedProjectWithResults(root, projectRoot);
  const before = sha256(await readFile(join(projectRoot, 'informe.md')));
  const desktop = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env: { ...process.env, ARCONTE_DATA_DIR: root } });
  try {
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(page.locator('#acp-project')).toHaveValue(seed.projectId);
    await page.getByRole('button', { name: 'Encuadre', exact: true }).click();

    const panel = page.getByRole('region', { name: 'Revisión en pantalla' });
    await expect(panel).toBeVisible();
    const status = panel.getByRole('status');
    await expect(status).toContainText('Sin revisión abierta');
    const open = panel.getByRole('button', { name: 'Abrir visor de revisión' });
    await expect(open).toHaveAttribute('aria-disabled', 'true');

    const select = panel.getByLabel('Resultado del proyecto');
    await expect(select.locator('option')).toContainText([`${seed.projectName} · ${seed.taskTitle} · informe.md`]);
    await select.selectOption({ label: `${seed.projectName} · ${seed.taskTitle} · informe.md` });
    await expect(open).toHaveAttribute('aria-disabled', 'false');

    const viewer = desktop.waitForEvent('window');
    await open.click();
    await viewer;
    await expect(status).toContainText('Visor listo · tienes el control');
    await expect(status).toContainText(`${seed.projectName} · informe.md`);
    await expect(status).toContainText('Responsable: Tú');

    await panel.getByRole('button', { name: 'Iniciar lectura guiada' }).click();
    await expect(status).toContainText(/ARCONTE está desplazando el visor|Ciclo de lectura completado/);
    const takeControl = panel.getByRole('button', { name: 'Tomar control' });
    if ((await takeControl.getAttribute('aria-disabled')) === 'false') {
      await takeControl.click();
      await expect(status).toContainText(/Tienes el control|Pausa confirmada/);
    }
    await page.screenshot({ path: info.outputPath('encuadre.png'), fullPage: true });

    await panel.getByRole('button', { name: 'Cancelar revisión' }).click();
    await expect(status).toContainText('Revisión cancelada');
    await panel.getByRole('button', { name: 'Cerrar visor' }).click();
    await expect(status).toContainText('Sin revisión abierta');

    expect(sha256(await readFile(join(projectRoot, 'informe.md')))).toBe(before);
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
