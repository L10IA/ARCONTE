import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
// @ts-expect-error build/perf-benchmark.mjs is an untyped ESM helper.
import * as rawPerfBenchmark from '../../build/perf-benchmark.mjs';
import { openProjectProduction, openSettings, type ProductionTab, type SettingsCategory } from './helpers/routes.ts';

interface PerfHelper {
  collectHostMetadata(opts?: { electronVersion?: string | null }): Record<string, unknown>;
  buildBenchmarkReport(input: {
    coldStartupMs: number;
    warmStartupMs: number;
    interactions: Array<{ name: string; category: string; durationMs: number }>;
    host: Record<string, unknown>;
  }): {
    interactions: { count: number; p50: number; p95: number; p99: number };
    startup: { coldMs: number; warmMs: number };
    evaluation: { status: 'PASS' | 'GAP' };
  };
  writeBenchmarkReport(outputPath: string, report: unknown): string;
}

const perf = rawPerfBenchmark as unknown as PerfHelper;

test.describe.configure({ timeout: 120_000 });

test('X-8 baseline: measures cold/warm startup and >= 30 real local UI interactions without hangs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-perf-x8-'));
  const dataDir = join(root, 'data');
  const projectDirA = join(root, 'project-a');
  const projectDirB = join(root, 'project-b');
  await mkdir(dataDir, { recursive: true });
  await mkdir(projectDirA, { recursive: true });
  await mkdir(projectDirB, { recursive: true });

  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const launchDesktop = () =>
    _electron.launch({
      executablePath,
      args: executablePath ? [] : ['.'],
      env: { ...process.env, ARCONTE_DATA_DIR: dataDir },
    });

  let desktop: ElectronApplication | undefined;
  const interactions: Array<{ name: string; category: string; durationMs: number }> = [];

  async function measure(name: string, category: string, fn: () => Promise<void>): Promise<void> {
    const start = performance.now();
    await fn();
    const durationMs = performance.now() - start;
    expect(Number.isFinite(durationMs)).toBe(true);
    expect(durationMs).toBeGreaterThanOrEqual(0);
    interactions.push({ name, category, durationMs });
  }

  try {
    // 1. Cold useful startup: launch -> window visible + local snapshot hydrated (action button enabled)
    const coldStart = performance.now();
    desktop = await launchDesktop();
    const coldWindow = await desktop.firstWindow();
    await expect(coldWindow.getByTestId('inbox-prompt')).toBeEditable();
    await expect(coldWindow.getByRole('button', { name: 'Nueva tarea local' })).toBeEnabled();
    const coldStartupMs = performance.now() - coldStart;

    const electronVersion = await desktop.evaluate(() => process.versions.electron);
    await desktop.close();
    desktop = undefined;

    // 2. Warm useful startup on the same populated data directory
    const warmStart = performance.now();
    desktop = await launchDesktop();
    const page = await desktop.firstWindow();
    await expect(page.getByTestId('inbox-prompt')).toBeEditable();
    await expect(page.getByRole('button', { name: 'Nueva tarea local' })).toBeEnabled();
    const warmStartupMs = performance.now() - warmStart;
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();

    // 3. Aspect toggles (6 interactions)
    const aspectSelect = page.getByRole('combobox', { name: 'Aspecto' });
    for (const [cycle, theme] of ['light', 'dark', 'system', 'light', 'dark', 'system'].entries()) {
      await measure(`aspect-select-${theme}-${cycle + 1}`, 'aspect-toggle', async () => {
        await aspectSelect.selectOption(theme);
        if (theme === 'system') {
          await expect(aspectSelect).toHaveValue('system');
        } else {
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        }
      });
    }

    // 4. Context rail visibility & right-rail tab switches (6 interactions)
    const contextBtn = page.getByRole('button', { name: 'Entorno', exact: true });
    const initiallyOpen = (await contextBtn.getAttribute('aria-expanded')) === 'true';
    if (initiallyOpen) {
      await measure('rail-close-1', 'rail-toggle', async () => {
        await contextBtn.click();
        await expect(contextBtn).toHaveAttribute('aria-expanded', 'false');
      });
    }
    await measure('rail-open', 'rail-toggle', async () => {
      await contextBtn.click();
      await expect(contextBtn).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByTestId('rail-tab-env')).toBeVisible();
    });
    for (let i = 1; i <= 2; i += 1) {
      await measure(`rail-tab-side-chat-${i}`, 'rail-tabs', async () => {
        await page.getByTestId('rail-tab-side-chat').click();
        await expect(page.getByTestId('rail-tab-side-chat')).toHaveAttribute('aria-selected', 'true');
      });
      await measure(`rail-tab-env-${i}`, 'rail-tabs', async () => {
        await page.getByTestId('rail-tab-env').click();
        await expect(page.getByTestId('rail-tab-env')).toHaveAttribute('aria-selected', 'true');
      });
    }
    if (!initiallyOpen) {
      await measure('rail-close-restore', 'rail-toggle', async () => {
        await contextBtn.click();
        await expect(contextBtn).toHaveAttribute('aria-expanded', 'false');
      });
    }

    // 5. Local task creation & search (4 interactions)
    await measure('task-create-home', 'tasks', async () => {
      await page.getByLabel('Título', { exact: true }).fill('Tarea de referencia X-8');
      await page.getByRole('button', { name: 'Guardar tarea', exact: true }).click();
      await expect(page.getByRole('list', { name: 'Tareas recientes' })).toContainText('Tarea de referencia X-8');
    });
    await measure('nav-tasks-view', 'navigation', async () => {
      await page.getByRole('button', { name: 'Tareas locales', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Tareas locales', exact: true })).toBeVisible();
    });
    await measure('task-search-miss', 'tasks', async () => {
      await page.getByRole('searchbox', { name: 'Buscar tareas' }).fill('sin-coincidencia-x8');
      await expect(page.getByText('Ninguna tarea coincide con la búsqueda.')).toBeVisible();
    });
    await measure('task-search-hit', 'tasks', async () => {
      await page.getByRole('searchbox', { name: 'Buscar tareas' }).fill('referencia X-8');
      await expect(page.getByRole('list', { name: 'Tareas guardadas' })).toContainText('Tarea de referencia X-8');
    });

    // 6. Top-level sidebar navigation switches (6 interactions)
    await measure('nav-projects', 'navigation', async () => {
      await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Proyectos con agente' })).toBeVisible();
    });
    await measure('nav-organization', 'navigation', async () => {
      await page.getByRole('button', { name: 'Organización', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Organización', exact: true })).toBeVisible();
    });
    await measure('nav-lienzo', 'navigation', async () => {
      await page.getByTestId('nav-lienzo').click();
      await expect(page.getByTestId('lienzo-workspace')).toBeVisible();
    });
    await measure('nav-forge', 'navigation', async () => {
      await page.getByTestId('nav-forge').click();
      await expect(page.locator('#forge-title')).toBeVisible();
    });
    await measure('nav-settings', 'navigation', async () => {
      await page.getByTestId('nav-settings').click();
      await expect(page.getByTestId('settings-workspace')).toBeVisible();
    });
    await measure('nav-home', 'navigation', async () => {
      await page.getByRole('button', { name: 'Inicio', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Tu espacio de trabajo' })).toBeVisible();
    });

    // 7. Settings category tab switches (7 interactions)
    await openSettings(page, 'appearance-a11y');
    const settingsCategories: SettingsCategory[] = [
      'models',
      'privacy-security',
      'backups-data',
      'bar-shortcuts',
      'integrations',
      'team',
      'appearance-a11y',
    ];
    for (const category of settingsCategories) {
      await measure(`settings-tab-${category}`, 'settings-tabs', async () => {
        await page.getByTestId(`settings-nav-${category}`).click();
        await expect(page.getByTestId(`settings-nav-${category}`)).toHaveAttribute('aria-current', 'true');
      });
    }

    // 8. Project creation & selection in Proyectos (5 interactions)
    await page.getByRole('button', { name: 'Proyectos', exact: true }).click();
    await expect(page.locator('#acp-project-name')).toBeVisible();

    await measure('project-create-a', 'projects', async () => {
      await page.locator('#acp-project-name').fill('Proyecto Perf A');
      await page.locator('#acp-project-root').fill(projectDirA);
      await page.getByRole('button', { name: 'Guardar proyecto', exact: true }).click();
      await expect(page.locator('#acp-project')).toBeEnabled();
      await expect(page.getByRole('region', { name: 'Agente del proyecto' }).locator('.acp-project-path')).toContainText('project-a');
    });

    await measure('project-create-b', 'projects', async () => {
      await page.getByRole('button', { name: 'Nuevo proyecto', exact: true }).click();
      await page.locator('#acp-project-name').fill('Proyecto Perf B');
      await page.locator('#acp-project-root').fill(projectDirB);
      await page.getByRole('button', { name: 'Guardar proyecto', exact: true }).click();
      await expect(page.locator('#acp-project option')).toHaveCount(2);
    });

    const projectOptions = await page.locator('#acp-project option').evaluateAll(options =>
      options.map(option => ({
        value: (option as HTMLOptionElement).value,
        label: option.textContent ?? '',
      })),
    );
    const projectA = projectOptions.find(item => item.label === 'Proyecto Perf A');
    const projectB = projectOptions.find(item => item.label === 'Proyecto Perf B');
    expect(projectA?.value).toBeTruthy();
    expect(projectB?.value).toBeTruthy();

    await measure('project-select-a-1', 'projects', async () => {
      await page.locator('#acp-project').selectOption(projectA!.value);
      await expect(page.getByRole('region', { name: 'Agente del proyecto' }).locator('.acp-project-path')).toContainText('project-a');
    });
    await measure('project-select-b-1', 'projects', async () => {
      await page.locator('#acp-project').selectOption(projectB!.value);
      await expect(page.getByRole('region', { name: 'Agente del proyecto' }).locator('.acp-project-path')).toContainText('project-b');
    });
    await measure('project-select-a-2', 'projects', async () => {
      await page.locator('#acp-project').selectOption(projectA!.value);
      await expect(page.getByRole('region', { name: 'Agente del proyecto' }).locator('.acp-project-path')).toContainText('project-a');
    });

    // 9. Project production sub-tab switches (6 interactions)
    await measure('project-open-production', 'project-tabs', async () => {
      await openProjectProduction(page, projectA!.value, 'deliverables');
    });
    const productionTabs: ProductionTab[] = ['workflows', 'qa', 'collaboration', 'editor', 'deliverables'];
    for (const tab of productionTabs) {
      await measure(`project-prod-tab-${tab}`, 'project-tabs', async () => {
        await page.getByTestId(`project-prod-tab-${tab}`).click();
        await expect(page.getByTestId(`project-prod-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
      });
    }

    expect(interactions.length).toBeGreaterThanOrEqual(30);

    const host = perf.collectHostMetadata({ electronVersion });
    const report = perf.buildBenchmarkReport({
      coldStartupMs,
      warmStartupMs,
      interactions,
      host,
    });

    const reportPath = resolve('test-results', 'perf-x8-baseline.json');
    perf.writeBenchmarkReport(reportPath, report);

    expect(report.interactions.count).toBeGreaterThanOrEqual(30);
    expect(Number.isFinite(report.interactions.p50)).toBe(true);
    expect(Number.isFinite(report.interactions.p95)).toBe(true);
    expect(Number.isFinite(report.interactions.p99)).toBe(true);
    expect(Number.isFinite(report.startup.coldMs)).toBe(true);
    expect(Number.isFinite(report.startup.warmMs)).toBe(true);
  } finally {
    await desktop?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
