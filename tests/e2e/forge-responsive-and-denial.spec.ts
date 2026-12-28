import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';

// Ola 5 · FORJA a 640 px (sin desplazamiento horizontal y con pestañas manejables por teclado)
// y denegación de permisos: sin el permiso de procesos el semáforo lo dice y lleva a Configuración.
test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
const TABS = ['forge-tab-pdf', 'forge-tab-image', 'tab-forge-external', 'tab-workflows', 'tab-visual-studio'] as const;

test('FORJA a 640 px: cinco herramientas sin desbordar, teclado en las pestañas y permiso de procesos denegado', async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-forja-640-e2e-'));
  const projectRoot = join(root, 'proyecto');
  await mkdir(projectRoot, { recursive: true });
  const desktop = await _electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: { ...process.env, ARCONTE_DATA_DIR: join(root, 'state'), ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none' },
  });
  try {
    const page = await desktop.firstWindow();
    const project = await page.evaluate(dir => window.arconte.acp.createProject('Proyecto FORJA 640', dir), projectRoot);
    await page.setViewportSize({ width: 640, height: 800 });
    await page.getByTestId('nav-forge').click();
    await expect(page.getByRole('heading', { level: 1, name: /FORJA/ })).toBeVisible();

    // Las cinco herramientas caben y no hay desplazamiento horizontal en ninguna.
    const tablist = page.getByRole('tablist', { name: 'Herramientas reutilizables de FORJA' });
    await expect(tablist.getByRole('tab')).toHaveCount(5);
    for (const tab of TABS) {
      await page.getByTestId(tab).click();
      await expect(page.getByTestId(tab)).toHaveAttribute('aria-selected', 'true');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sin desbordar en ${tab}`).toBe(true);
    }
    await page.screenshot({ path: info.outputPath('forja-640.png'), fullPage: true });

    // Teclado: flechas entre pestañas con un solo punto de tabulación.
    await page.getByTestId('forge-tab-pdf').click();
    await page.getByTestId('forge-tab-pdf').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('forge-tab-image')).toBeFocused();
    await expect(page.getByTestId('forge-tab-image')).toHaveAttribute('tabindex', '0');
    await expect(page.getByTestId('forge-tab-pdf')).toHaveAttribute('tabindex', '-1');
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('forge-tab-pdf')).toBeFocused();

    // Denegación: sin el permiso de procesos de FORJA el semáforo lo dice y la activación externa se rechaza.
    await page.getByLabel('Proyecto de FORJA').selectOption({ label: 'Proyecto FORJA 640' });
    await page.getByTestId('tab-forge-external').click();
    await expect(page.getByTestId('forge-req-permission')).toContainText('falta autorizarlo');
    const refused = await page.evaluate(async id => {
      const review = await window.arconte.forge.reviewExternal(id);
      return window.arconte.forge.activateExternal(id, review.packageSha256).then(() => false, () => true);
    }, project.id);
    expect(refused).toBe(true);

    // «Autorizar en Configuración» lleva a Privacidad y seguridad.
    await page.getByTestId('forge-open-permissions-btn').click();
    await expect(page.getByTestId('settings-workspace')).toBeVisible();
    await expect(page.getByTestId('settings-category-select')).toHaveValue('privacy-security');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    // FORJA solicita ejecutar sin ruta. Un permiso limitado a una carpeta no cubre esa operación.
    await page.evaluate(({ id, path }) => window.arconte.policy.grantPermission({
      projectId: id, agentId: 'forja', capability: 'child-process', pathScope: path,
    }), { id: project.id, path: projectRoot });
    await page.getByTestId('nav-forge').click();
    await page.getByLabel('Proyecto de FORJA').selectOption({ label: 'Proyecto FORJA 640' });
    await page.getByTestId('tab-forge-external').click();
    await expect(page.getByTestId('forge-req-permission')).toContainText('falta autorizarlo');
    await page.getByTestId('forge-open-permissions-btn').click();
    await expect(page.getByTestId('settings-workspace')).toBeVisible();

    // El broker también admite una concesión global explícita en este perfil sintético.
    await page.evaluate(() => window.arconte.policy.grantPermission({
      projectId: 'global', agentId: 'forja', capability: 'child-process',
    }));
    await page.getByTestId('nav-forge').click();
    await page.getByLabel('Proyecto de FORJA').selectOption({ label: 'Proyecto FORJA 640' });
    await page.getByTestId('tab-forge-external').click();
    await expect(page.getByTestId('forge-req-permission')).toContainText('concedido');
    await expect(page.getByTestId('forge-open-permissions-btn')).toHaveCount(0);
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
