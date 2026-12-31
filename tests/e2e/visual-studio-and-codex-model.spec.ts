import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';
import { openForge } from './helpers/routes.ts';

test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;

test('Fase 2D: VisualStudioPanel (#6/#4/#12), escape XSS sin file:// y selector #codex-model en Electron real', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-visual-studio-e2e-'));
  const dataDir = join(root, 'state');
  const workDir = join(root, 'repo-visual');
  const assetsDir = join(workDir, 'assets');
  const outsideDir = join(root, 'outside');
  await mkdir(dataDir, { recursive: true });
  await mkdir(assetsDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });

  const samplePngPath = join(assetsDir, 'sample.png');
  await writeFile(samplePngPath, createSolidPngBuffer(32, 24, [20, 80, 160, 255]));
  await writeFile(
    join(workDir, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="es">',
      '<head><meta charset="utf-8"><title>Demo Visual</title></head>',
      '<body>',
      '  <h1>Encabezado principal</h1>',
      '  <h3>Salto de nivel</h3>',
      '  <img src="assets/sample.png">',
      '  <button type="button"></button>',
      '</body>',
      '</html>',
    ].join('\n'),
    'utf8',
  );

  await writeFile(
    join(workDir, 'clean.html'),
    [
      '<!doctype html>',
      '<html lang="es">',
      '<head><meta charset="utf-8"><title>Demo Limpia</title></head>',
      '<body>',
      '  <h1>Encabezado limpio</h1>',
      '  <button type="button">Aceptar</button>',
      '</body>',
      '</html>',
    ].join('\n'),
    'utf8',
  );

  const desktop = await _electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: {
      ...process.env,
      ARCONTE_DATA_DIR: dataDir,
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
      ARCONTE_CODEX_MEMORY_ROOT: 'none',
    },
  });

  try {
    const page = await desktop.firstWindow();
    const guardCheck = await page.evaluate(
      async ({ dir, extDir }) => {
        const proj = await window.arconte.acp.createProject('Proyecto-Visual', dir);
        let rejectedVisualRoot = false;
        try {
          await window.arconte.visualStudio.scanProjectImages({
            projectId: proj.id,
            // @ts-expect-error verificando rechazo de projectRoot inyectado por IPC
            projectRoot: extDir,
          });
        } catch (err) {
          rejectedVisualRoot = String(err).includes('unsafe-project-root');
        }

        let rejectedImpactRoot = false;
        try {
          await window.arconte.workflowStudio.analyzeFileImpact({
            projectId: proj.id,
            projectRoot: extDir,
          });
        } catch (err) {
          rejectedImpactRoot = String(err).includes('unsafe-project-root');
        }

        let rejectedEmptyCodexModel = false;
        try {
          await window.arconte.codex.run({
            projectId: proj.id,
            file: '',
            prompt: 'Validar rechazo de modelo vacío',
            model: '   ',
          });
        } catch (err) {
          rejectedEmptyCodexModel = String(err).includes('vacío');
        }

        return {
          projectId: proj.id,
          rejectedVisualRoot,
          rejectedImpactRoot,
          rejectedEmptyCodexModel,
        };
      },
      { dir: workDir, extDir: outsideDir },
    );
    expect(guardCheck.rejectedVisualRoot).toBe(true);
    expect(guardCheck.rejectedImpactRoot).toBe(true);
    expect(guardCheck.rejectedEmptyCodexModel).toBe(true);

    // Abrir directamente Visual y A11y SIN aprobar FORJA image-optimizer (usa getAssetThumbnail)
    await openForge(page);
    await page.getByTestId('tab-visual-studio').click();
    await expect(page.getByTestId('visual-studio-panel')).toBeVisible();
    await expect(page.locator('#vs-project-select')).toContainText('Proyecto-Visual');
    await expect(page.getByTestId('vs-delegated-status')).toContainText('API facturada: No');

    // Escanear imágenes (#6) y validar miniatura vía data:image/* sin file://
    await page.getByTestId('vs-scan-btn').click();
    const gallery = page.getByTestId('vs-gallery');
    await expect(gallery).toContainText('assets/sample.png');
    await expect(gallery).toContainText('v1');
    await expect(gallery).toContainText('32×24');

    const thumb = gallery.locator('img').first();
    await expect(thumb).toBeVisible();
    await expect(thumb).toHaveAttribute('src', /^data:image\//);
    await expect(page.locator('img[src^="file://"]')).toHaveCount(0);

    // Añadir anotación visual (#4) con carga literal <img onerror=1> y teclado en lienzo
    await page.locator('[data-testid^="vs-select-asset-"]').first().click();
    const canvas = page.getByTestId('vs-annotation-canvas');
    await canvas.focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.locator('#vs-ann-x')).toHaveValue('55');
    const overlay = canvas.getByRole('button', { name: 'Seleccionar coordenadas sobre la imagen' });
    const x = page.locator('#vs-ann-x');
    const y = page.locator('#vs-ann-y');
    await overlay.press('ArrowDown');
    await overlay.press('Enter');
    await expect(x).toHaveValue('55');
    await expect(y).toHaveValue('51');
    await expect(page.getByTestId('vs-pin-announcement')).toContainText('Posición confirmada');
    await overlay.press('ArrowUp');
    await overlay.press('Space');
    await expect(x).toHaveValue('55');
    await expect(y).toHaveValue('50');
    await expect(overlay).toBeFocused();
    await overlay.click({ position: { x: 8, y: 6 } });
    await expect(x).not.toHaveValue('55');
    await expect(y).not.toHaveValue('50');
    await x.fill('55');
    await y.fill('50');
    await overlay.press('Enter');
    await expect(x).toHaveValue('55');
    await expect(y).toHaveValue('50');

    await page.locator('#vs-ann-comment').fill('<img onerror=1> Revisar alineación');
    await page.getByTestId('vs-add-annotation-btn').click();

    const annList = page.getByTestId('vs-annotations-list');
    await expect(annList).toContainText('<img onerror=1> Revisar alineación');
    await expect(annList).toContainText('(55%, 50%)');
    await expect(annList).toContainText('Abierta');
    await expect(annList.locator('img')).toHaveCount(0);

    // Verificar pin accesible como <button> clicable dentro del lienzo
    const pinButton = canvas.locator('button[data-testid^="vs-pin-"]').first();
    await expect(pinButton).toBeVisible();
    await page.locator('#vs-ann-x').fill('10');
    await pinButton.click();
    await expect(page.locator('#vs-ann-x')).toHaveValue('55');

    // Resolver y reabrir anotación
    await annList.locator('[data-testid^="vs-resolve-"]').first().click();
    await expect(annList).toContainText('Resuelta');
    await annList.locator('[data-testid^="vs-reopen-"]').first().click();
    await expect(annList).toContainText('Abierta');

    // Modificar imagen en disco, registrar v2 SHA-256 y verificar marca stale en anotación v1
    await writeFile(samplePngPath, createSolidPngBuffer(48, 32, [210, 60, 40, 255]));
    await page.locator('#vs-version-path').fill('assets/sample.png');
    await page.locator('#vs-version-provenance').fill('Iteración 2 E2E');
    await page.getByTestId('vs-register-version-btn').click();

    await expect(gallery).toContainText('v2');
    await expect(gallery).toContainText('48×32');
    await expect(annList).toContainText('Desactualizada');

    // Inspector WCAG en vivo (captura error hex sin romper UI) + Auditoría A11y (#12)
    await page.locator('#vs-audit-fg').fill('no-es-hex');
    await expect(page.getByTestId('vs-wcag-preview')).toContainText('Error WCAG');

    await page.locator('#vs-audit-fg').fill('#111827');
    await page.locator('#vs-audit-bg').fill('#ffffff');
    await expect(page.getByTestId('vs-wcag-preview')).toContainText('AA normal: Sí');

    await page.locator('#vs-audit-paths').fill('index.html');
    await page.getByTestId('vs-run-audit-btn').click();
    const auditResults = page.getByTestId('vs-audit-results');
    await expect(auditResults).toContainText('needs-fixes');
    await expect(auditResults).toContainText('img-missing-alt');
    await expect(auditResults).toContainText('button-empty-label');
    await expect(auditResults).toContainText('heading-order-skip');

    // Ejecutar 2a auditoría limpia y confirmar que audits.at(-1) prevalece tras recargar la pestaña
    await page.locator('#vs-audit-paths').fill('clean.html');
    await page.getByTestId('vs-run-audit-btn').click();
    await expect(auditResults).toContainText('Aprobada (pass)');

    await page.getByTestId('tab-workflows').click();
    await page.getByTestId('tab-visual-studio').click();
    await expect(auditResults).toContainText('Aprobada (pass)');

    // Comprobar selector #codex-model en Proyectos -> Codex
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await page.getByLabel('Agente', { exact: true }).selectOption('codex');

    const codexAvailable = await page.evaluate(async () => {
      const acpSnap = await window.arconte.acp.snapshot();
      const projId = acpSnap.projects[0]?.id;
      if (!projId) return false;
      const snap = await window.arconte.codex.snapshot(projId, 1);
      return snap.available;
    });
    const modelSelect = page.locator('#codex-model');
    if (codexAvailable) {
      await expect(modelSelect).toBeVisible();
      await expect(modelSelect.locator('option').first()).toContainText('Predeterminado de Codex');
      await expect(page.getByRole('button', { name: 'Actualizar modelos' })).toBeVisible();
      await page.getByRole('button', { name: 'Actualizar modelos' }).click();
      await expect(modelSelect).toBeEnabled({ timeout: 25_000 });
    } else {
      await expect(page.getByText(/Abre Codex Desktop/)).toBeVisible();
    }
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
