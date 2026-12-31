import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openForge } from './helpers/routes.ts';

test('FORJA · de la ficha al paquete y a la revisión sin firma, procesos ni red', async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), 'arconte-adapter-'));
  const dir = join(root, 'proyecto');
  await mkdir(dir);
  const adapter = join(dir, 'local.ps1');
  const bundle = join(dir, 'adaptador.json');
  const request = join(dir, 'solicitud.json');
  const catalog = join(dir, 'catalogo.json');
  const sample = join(dir, 'csv-json.json');
  const sampleRequest = join(dir, 'solicitud-csv.json');
  await writeFile(adapter, 'Write-Output "SALIDA-SINTETICA"');
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath, args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'state'), ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
  });
  try {
    const page = await desktop.firstWindow();
    await desktop.evaluate(({ dialog }, { adapter, outputs }) => {
      Object.assign(dialog, {
        showOpenDialog: async () => ({ canceled: false, filePaths: [adapter] }),
        showSaveDialog: async () => ({ canceled: false, filePath: outputs.shift() }),
        showMessageBox: async () => { throw new Error('No se esperaba aprobación de ejecución.'); },
      });
    }, { adapter, outputs: [bundle, request, catalog, sample, sampleRequest] });
    const project = await page.evaluate(async dir => {
      const p = await window.arconte.acp.createProject('Herramientas de prueba', dir);
      for (const capability of ['file-read', 'file-write'] as const) {
        await window.arconte.policy.grantPermission({ agentId: 'forja', projectId: p.id, pathScope: dir, capability });
      }
      return p;
    }, dir);
    await openForge(page);
    await page.getByLabel('Proyecto de FORJA').selectOption({ label: project.name });
    const form = page.getByTestId('forge-acquisition-section');
    const field = (id: string) => form.locator('#forge-acq-' + id);
    const button = (name: string) => form.getByRole('button', { name, exact: true });
    await field('name').fill('Adaptador de texto');
    await field('goal').fill('Mostrar texto de prueba');
    await field('source-kind').selectOption('local-workspace');
    await field('location').fill('Herramientas de datos');
    await field('commit').fill('revision-sintetica');
    await button('Definir pruebas y licencia').click();
    await field('example').fill('Una línea');
    await field('crit-title').fill('SALIDA-SINTETICA');
    await field('crit-method').fill('Comparación de texto');
    await field('spdx').fill('MIT');
    await field('attribution').fill('Aviso de la herramienta de prueba');
    await form.getByLabel('Compatibilidad de licencia verificada').check();
    await field('compatibility').fill('Prueba local documentada');
    await button('Comprobar ficha en local').click();
    await button('Elegir adaptador y crear paquete').click();
    const panel = page.getByTestId('forge-review-isolated-json');
    await expect(panel).toContainText('Paquete creado sin ejecutar');
    await expect(panel.getByTestId('forge-runtime-isolated-json')).toContainText('Solo revisión');
    await expect(page.getByLabel('Usar un archivo de entrada', { exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Probar otro paquete' })).toHaveCount(0);
    const bytes = await readFile(bundle, 'utf8');
    expect(JSON.parse(bytes).script).toBe('Write-Output "SALIDA-SINTETICA"');
    const exportRequest = 'Guardar solicitud de verificación';
    await panel.getByRole('button', { name: exportRequest }).click();
    await expect(panel).toContainText('Solicitud guardada');
    const contents = await readFile(request, 'utf8');
    const doc = JSON.parse(contents);
    expect(doc.target).toBe('isolated-json');
    expect(doc.evidence.capabilityId).toBe(JSON.parse(bytes).id);
    expect(contents).not.toMatch(/SALIDA-SINTETICA|local\.ps1|qaPassed/);
    await expect(page.getByRole('button', { name: 'Probar paquete revisado' })).toBeDisabled();
    await panel.getByRole('button', { name: 'Importar atestación' }).click();
    await expect(page.getByLabel('Archivo de atestación')).toBeFocused();
    const sheet = page.getByTestId('forge-review-catalog');
    await expect(sheet.getByTestId('forge-runtime-catalog')).toContainText('Compatible con la ejecución local');
    await expect(sheet.getByTestId('forge-runtime-catalog')).toContainText('WebAssembly');
    await expect(page.getByTestId('forge-external-semaphore')).not.toContainText(/VirtualBox|6 GiB|45 segundos/);
    await sheet.getByRole('button', { name: exportRequest }).click();
    await expect(sheet).toContainText('Solicitud guardada');
    const crc = JSON.parse(await readFile(catalog, 'utf8')).evidence;
    expect(crc.acquisitionId).toBe('local-wasm-v1:catalog:sheetjs-crc32');
    expect(crc.fileSha256s['adapter.wasm']).toMatch(/^[0-9a-f]{64}$/);
    expect(crc.effectivePermissions).toMatchObject({ files: [], processes: [], network: [], accounts: [] });
    await expect(page.getByRole('button', { name: 'Probar en aislamiento' })).toBeDisabled();
    for (const width of [640, 1240]) {
      await page.setViewportSize({ width, height: 810 });
      await panel.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await panel.evaluate(el => {
        const rects = [...el.querySelectorAll('button')].map(item => item.getBoundingClientRect());
        return rects.every((a, i) => a.width && a.height && rects.every((b, j) => i === j ||
          a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
      })).toBe(true);
      await page.screenshot({ path: info.outputPath('forja-revision-' + width + '.png') });
    }
    await panel.getByRole('button', { name: 'Crear ejemplo CSV a JSON' }).click();
    await expect(panel.getByTestId('forge-runtime-isolated-json')).toContainText('Compatible con la ejecución local');
    await expect(panel.getByRole('heading', { name: 'csv-json · 1.0.0' })).toBeVisible();
    const useInput = page.getByLabel('Usar un archivo de entrada', { exact: true });
    await expect(useInput).not.toBeChecked();
    await useInput.check();
    await expect(page.getByRole('button', { name: 'Probar paquete revisado' })).toBeDisabled();
    await panel.getByRole('button', { name: exportRequest }).click();
    await expect(panel).toContainText('solicitud-csv.json');
    const csv = JSON.parse(await readFile(sampleRequest, 'utf8')).evidence;
    expect(csv.acquisitionId).toBe('local-wasm-v1:isolated-json:csv-json');
    expect(csv.fileSha256s['adapter.wasm']).toMatch(/^[0-9a-f]{64}$/);
    expect(csv.fileSha256s['adapter.wasm']).not.toBe(crc.fileSha256s['adapter.wasm']);
    expect(csv.effectivePermissions).toMatchObject({ files: [], processes: [], network: [], accounts: [] });
    await page.getByLabel('Proyecto de FORJA').selectOption('');
    await expect(panel).not.toContainText(csv.packageSha256);
    await expect(useInput).not.toBeChecked();
    await expect(panel).not.toContainText(doc.evidence.packageSha256);
    await expect(panel.getByRole('button', { name: exportRequest })).toHaveCount(0);
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
