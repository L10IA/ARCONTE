import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';

test('Codex evaluates a project CSV with ChatGPT and saves the result across reopen', async ({}, evidence) => {
  test.skip(process.env.ARCONTE_LIVE_CODEX !== '1', 'Requires an authenticated Codex CLI and sends one real task.');
  test.setTimeout(350_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-m3-e2e-'));
  const folder = join(root, 'Seguimiento de operación');
  const file = 'Avance de operación.csv';
  const input = [
    'id,título,estado,horas', 'M3-01,Catálogo,completada,2', 'M3-02,Revisión,en curso,3',
    'M3-03,Proyección,pendiente,5', 'M3-04,Conciliación,bloqueada,4', 'M3-05,Índices,completada,1',
    'M3-06,Contratos,en curso,2', 'M3-07,Validación,pendiente,3',
  ].join('\n') + '\n';
  await mkdir(folder);
  await writeFile(join(folder, file), input, 'utf8');
  await writeFile(join(root, 'fuera.csv'), 'Documento fuera del proyecto');
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const launch = () => _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'profile') },
  });
  let desktop: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    desktop = await launch();
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await page.getByLabel('Nombre del proyecto').fill('Seguimiento de operación');
    await page.getByLabel('Carpeta del proyecto', { exact: true }).fill(folder);
    await page.getByRole('button', { name: 'Guardar proyecto' }).click();
    await page.getByLabel('Agente', { exact: true }).selectOption('codex');
    const description = page.getByLabel('Instrucción para Codex');
    const instruction = 'Procesa el CSV real adjunto. Cuenta solo las filas de datos, suma todas las horas e indica el ID con estado bloqueada. Responde en una línea con el formato TOTAL=n; HORAS=n; BLOQUEADA=id.';
    await page.getByLabel('Archivo del proyecto', { exact: true }).fill('../fuera.csv');
    await description.fill(instruction);
    await page.getByLabel('Agente', { exact: true }).selectOption('antigravity');
    await page.getByLabel('Agente', { exact: true }).selectOption('codex');
    await expect(description).toHaveValue(instruction);
    await page.getByRole('button', { name: 'Ejecutar con Codex' }).click();
    await expect(page.getByRole('alert')).toContainText('dentro del proyecto');
    await expect(description).toHaveValue(instruction);

    await desktop.evaluate(({ dialog }, name) => {
      const original = dialog.showMessageBox;
      dialog.showMessageBox = async (parent: Electron.BaseWindow | Electron.MessageBoxOptions, modal?: Electron.MessageBoxOptions) => {
        const options = modal ?? parent as Electron.MessageBoxOptions;
        if (options.title !== 'Permisos de delegación') return modal ? original(parent as Electron.BaseWindow, modal) : original(options);
        if (!options.detail?.includes(name) || options.defaultId !== 0) throw new Error('Alcance de delegación incorrecto.');
        return { response: 1, checkboxChecked: false };
      };
    }, file);
    await page.getByLabel('Archivo del proyecto', { exact: true }).fill(file);
    await page.getByRole('button', { name: 'Ejecutar con Codex' }).click();
    const last = page.getByRole('region', { name: 'Última tarea de Codex' });
    await expect(last.getByRole('status')).toHaveText('Completada', { timeout: 285_000 });
    const result = await page.getByLabel('Resultado de Codex').textContent();
    expect(result).toMatch(/TOTAL\s*=\s*7\b.*HORAS\s*=\s*20\b.*BLOQUEADA\s*=\s*M3-04/i);
    expect(await readFile(join(folder, file), 'utf8')).toBe(input);
    const snapshot = await page.evaluate(async () => {
      const projects = await window.arconte.acp.snapshot();
      return window.arconte.codex.snapshot(projects.projects[0]!.id, 12);
    });
    expect(snapshot.runs).toHaveLength(1);
    expect(snapshot.runs[0]?.model).toBeTruthy();
    expect(snapshot.runs[0]?.serverVersion).toMatch(/^(?:0\.(?:16[3-9]|1[7-9]\d|[2-9]\d\d)|[1-9]\d*\.\d+)\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    await desktop.close();
    desktop = await launch();
    const reopened = await desktop.firstWindow();
    await reopened.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(reopened.getByLabel('Agente', { exact: true })).toHaveValue('codex');
    await expect(reopened.getByLabel('Resultado de Codex')).toHaveText(result!);
    await evidence.attach('resultado-m3.json', { body: JSON.stringify(snapshot.runs[0], null, 2), contentType: 'application/json' });
    await evidence.attach('resultado-m3.png', { body: await reopened.screenshot(), contentType: 'image/png' });
  } finally {
    try { await desktop?.close(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
  }
});
