import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { openLienzo } from './helpers/lienzo.ts';

test('M12b: vistas previas declarativas de LIENZO y ventana aislada E4-4 aplican sus estilos sin violar CSP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-lienzo-csp-'));
  const projectRoot = join(root, 'proyecto');
  await mkdir(projectRoot);
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const desktop = await _electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: {
      ...process.env,
      ARCONTE_DATA_DIR: join(root, 'data'),
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
      ARCONTE_CODEX_MEMORY_ROOT: 'none',
    },
  });

  const cspViolations: Array<{ blockedURI: string; violatedDirective: string; effectiveDirective: string }> = [];
  const styleConsoleErrors: string[] = [];

  try {
    const page = await desktop.firstWindow();
    await page.setViewportSize({ width: 1440, height: 950 });
    await page.evaluate(() => {
      (window as unknown as { __arconteCspViolations?: unknown[] }).__arconteCspViolations = [];
      document.addEventListener('securitypolicyviolation', event => {
        (window as unknown as { __arconteCspViolations: unknown[] }).__arconteCspViolations.push({
          blockedURI: event.blockedURI,
          violatedDirective: event.violatedDirective,
          effectiveDirective: event.effectiveDirective,
        });
      });
    });
    page.on('console', msg => {
      if (msg.type() === 'error' && /style|Content Security Policy/i.test(msg.text())) {
        styleConsoleErrors.push(msg.text());
      }
    });

    await page.evaluate(dir => window.arconte.acp.createProject('Proyecto CSP LIENZO', dir), projectRoot);
    await openLienzo(page, '1.0');
    await page.getByRole('button', { name: 'Crear documento', exact: true }).click();

    const toolbar = page.getByRole('group', { name: 'Insertar en Maqueta' });
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole('button', { name: 'Rectángulo', exact: true }).click();
    await expect(page.locator('[data-node-kind="rect"]')).toHaveCount(1);

    await expect(page.getByRole('button', { name: 'Maqueta', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('1 marco · 1 capa', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Código y vista previa', exact: true })).toHaveCount(0);

    // 1. Superficie embebida Código y vista previa (estilizada con lienzo-workspace.css bajo style-src 'self')
    await page.getByRole('tab', { name: 'Código y vista previa' }).click();
    const embeddedPreview = page.getByTestId('lienzo-embedded-preview');
    await expect(embeddedPreview).toBeVisible();
    const embeddedRect = embeddedPreview.locator('.lz-preview-rect').first();
    await expect(embeddedRect).toBeVisible();

    const codeStyles = await embeddedPreview.evaluate(preview => {
      const rect = preview.querySelector('.lz-preview-rect') as HTMLElement | null;
      const previewCs = getComputedStyle(preview);
      const rectCs = rect ? getComputedStyle(rect) : null;
      return {
        bg: previewCs.backgroundColor,
        padding: previewCs.paddingTop,
        rectBg: rectCs?.backgroundColor ?? '',
        rectBorderRadius: rectCs?.borderRadius ?? '',
      };
    });
    expect(codeStyles.bg).toBe('rgb(27, 24, 21)');
    expect(codeStyles.padding).toBe('24px');
    expect(codeStyles.rectBg).toBe('rgb(46, 43, 39)');
    // El nodo Rectángulo por defecto define radius: 2 (style={{ borderRadius: '2px' }} sobre .lz-preview-rect)
    expect(codeStyles.rectBorderRadius).toBe('2px');

    // 2. Ventana aislada separada E4-4 (`data:text/html` en partición `arconte-untrusted-preview`, sin herencia de index.html)
    const isolatedPromise = desktop.waitForEvent('window');
    await page.getByRole('button', { name: 'Abrir vista aislada', exact: true }).click();
    const isolatedWindow = await isolatedPromise;
    const isolatedConsoleErrors: string[] = [];
    isolatedWindow.on('console', msg => {
      const txt = msg.text();
      if (msg.type() === 'error' && /style|Content Security Policy/i.test(txt) && !/frame-ancestors/i.test(txt)) {
        isolatedConsoleErrors.push(txt);
      }
    });
    await isolatedWindow.waitForLoadState('domcontentloaded');

    await expect(isolatedWindow.locator('.lz-shape.lz-rect').first()).toBeVisible();
    const isolatedStyles = await isolatedWindow.evaluate(() => {
      const body = document.body;
      const rect = document.querySelector('.lz-shape.lz-rect') as HTMLElement | null;
      const bodyCs = getComputedStyle(body);
      const rectCs = rect ? getComputedStyle(rect) : null;
      return {
        bodyBg: bodyCs.backgroundColor,
        bodyPadding: bodyCs.paddingTop,
        rectBg: rectCs?.backgroundColor ?? '',
        rectBorderRadius: rectCs?.borderRadius ?? '',
      };
    });
    expect(isolatedStyles.bodyBg).toBe('rgb(27, 24, 21)');
    expect(isolatedStyles.bodyPadding).toBe('24px');
    expect(isolatedStyles.rectBg).toBe('rgb(46, 43, 39)');
    expect(isolatedStyles.rectBorderRadius).toBe('2px');
    expect(isolatedConsoleErrors).toEqual([]);
    const viewport = () => isolatedWindow.evaluate(() => window.innerWidth);
    // Windows recorta una ventana nueva al ancho de la pantalla (1024 en la CI), pero no al cambiarle el tamaño después.
    const frame = await isolatedWindow.evaluate(() => window.outerWidth - window.innerWidth);
    const screenWidth = await desktop.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize.width);
    await expect.poll(viewport).toBe(Math.min(1120, screenWidth - frame));
    for (const [button, width] of [['Móvil 390px', 390], ['Escritorio', 1120]] as const) {
      await page.getByRole('button', { name: button, exact: true }).click();
      await Promise.all([
        isolatedWindow.waitForEvent('domcontentloaded'),
        page.getByRole('button', { name: 'Abrir vista aislada', exact: true }).click(),
      ]);
      await expect.poll(viewport).toBe(width);
      await expect(isolatedWindow.locator('.lz-shape.lz-rect').first()).toBeVisible();
      expect(await isolatedWindow.evaluate(() => typeof window.arconte === 'undefined' && typeof require === 'undefined')).toBe(true);
    }
    await isolatedWindow.close();

    // 3. Superficie embebida Video (estilizada con lienzo-workspace.css bajo style-src 'self')
    await page.getByRole('tab', { name: 'Video' }).click();
    const videoStage = page.getByTestId('lienzo-video-preview-stage');
    await expect(videoStage).toBeVisible();
    const videoStyles = await videoStage.evaluate(stage => {
      const cs = getComputedStyle(stage);
      return {
        bg: cs.backgroundColor,
        padding: cs.paddingTop,
      };
    });
    expect(videoStyles.bg).toBe('rgb(20, 18, 16)');
    expect(videoStyles.padding).toBe('20px');

    const label = page.getByLabel('Etiqueta del clip', { exact: true });
    await page.getByLabel('Duración en segundos').fill('1');
    const addClip = page.getByRole('button', { name: '+ Añadir clip', exact: true });
    const activeClip = videoStage.locator('[data-clip-id].is-active');
    await label.fill('Inicio');
    await addClip.click();
    await expect(activeClip).toHaveText(/Inicio/);
    await label.fill('Cierre');
    await addClip.click();
    await expect(videoStage.locator('[data-clip-id]')).toHaveCount(2);

    const scrubber = page.getByRole('slider', { name: 'Scrubber de tiempo' });
    await scrubber.press('End');
    await expect(activeClip).toHaveCount(0);
    await scrubber.press('ArrowLeft');
    await expect(videoStage).toHaveAttribute('data-time', '1.90');
    await expect(activeClip).toHaveText(/Cierre/);
    await scrubber.press('Home');
    await expect(videoStage).toHaveAttribute('data-time', '0.00');
    await expect(activeClip).toHaveText(/Inicio/);

    const pageViolations = await page.evaluate(
      () => (window as unknown as { __arconteCspViolations?: typeof cspViolations }).__arconteCspViolations ?? [],
    );
    cspViolations.push(...pageViolations);

    const styleViolations = cspViolations.filter(v => /style/i.test(v.effectiveDirective || v.violatedDirective));
    expect(styleViolations).toEqual([]);
    expect(styleConsoleErrors).toEqual([]);
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
