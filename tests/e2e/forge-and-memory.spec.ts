import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openForgeTab, openProjectProduction, openSettings } from './helpers/routes.ts';
import { _electron, expect, test, type ElectronApplication, type Locator } from '@playwright/test';
import { createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';
import { createSimplePdfBuffer } from '../../packages/core/src/pdf-capability.ts';

test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

// Main solo acepta, sin proyecto, rutas elegidas en su diálogo nativo: la prueba sustituye
// el diálogo en Main por uno que devuelve las rutas dadas y pulsa el botón «Elegir…».
async function stubNativeDialogs(desktop: ElectronApplication, picks: { open?: string[]; save?: string }) {
  await desktop.evaluate(({ dialog }, next) => {
    Object.assign(dialog, {
      showOpenDialog: async () => ({ canceled: false, filePaths: next.open ?? [] }),
      showSaveDialog: async () => ({ canceled: !next.save, filePath: next.save }),
    });
  }, picks);
}

test('FORJA M5 local checks, approval, PDF compose, image optimization and disable/rollback in Electron', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-forge-e2e-'));
  const dataDir = join(root, 'state');
  const workDir = join(root, 'work');
  await mkdir(dataDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  const pdfA = join(workDir, 'a.pdf');
  const pdfB = join(workDir, 'b.pdf');
  const pdfOut = join(workDir, 'combined.pdf');
  await writeFile(pdfA, createSimplePdfBuffer([{ text: 'E2E Page One', widthPt: 612, heightPt: 792, rotate: 90 }]));
  await writeFile(pdfB, createSimplePdfBuffer([{ text: 'E2E Page Two', widthPt: 595, heightPt: 842, rotate: 0 }]));
  const hashA = sha256(await readFile(pdfA));
  const hashB = sha256(await readFile(pdfB));

  const pngSrc = join(workDir, 'sample.png');
  const webpOut = join(workDir, 'sample.webp');
  await writeFile(pngSrc, createSolidPngBuffer(40, 20, [20, 120, 190, 128]));
  const hashPng = sha256(await readFile(pngSrc));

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
    await page.getByTestId('nav-forge').click();
    await expect(page.getByRole('heading', { name: 'FORJA · Taller de capacidades', level: 1 })).toBeVisible();

    await page.getByTestId('forge-tab-pdf').click();
    // Built-in capabilities start locked before local checks and approval.
    await expect(page.getByTestId('forge-status-pdf-composer')).toHaveText(/Borrador/);
    await expect(page.getByTestId('forge-btn-approve-pdf-composer')).toBeDisabled();

    // Run local checks, approve, and activate pdf-composer.
    await page.getByTestId('forge-btn-sandbox-pdf-composer').click();
    await expect(page.getByTestId('forge-status-pdf-composer')).toHaveText(/Pruebas locales superadas/);
    await expect(page.getByTestId('forge-btn-approve-pdf-composer')).toBeEnabled();
    await page.getByTestId('forge-btn-approve-pdf-composer').click();
    await expect(page.getByTestId('forge-status-pdf-composer')).toHaveText('Activa');

    // Merge PDFs in FORJA UI & verify input SHA-256 unchanged
    await stubNativeDialogs(desktop, { open: [pdfA, pdfB], save: pdfOut });
    await page.getByRole('button', { name: 'Elegir PDF(s)' }).click();
    await expect(page.locator('#forge-pdf-inputs')).toHaveValue(`${pdfA}\n${pdfB}`);
    await page.locator('#forge-pdf-output').locator('..').getByRole('button', { name: 'Elegir destino' }).click();
    await expect(page.locator('#forge-pdf-output')).toHaveValue(pdfOut);
    await page.getByTestId('forge-pdf-inspect-btn').click();
    await expect(page.getByTestId('forge-pdf-inspect-result')).toContainText('Rotación 90°');

    await page.getByTestId('forge-pdf-compose-btn').click();
    await expect(page.getByTestId('forge-pdf-compose-result')).toContainText('2 páginas');
    await expect(page.getByTestId('forge-pdf-compose-result')).toContainText('Sí (100%)');
    expect(sha256(await readFile(pdfA))).toBe(hashA);
    expect(sha256(await readFile(pdfB))).toBe(hashB);

    // Run checks, approve image-optimizer, and test WebP preview and conversion.
    await page.getByTestId('forge-tab-image').click();
    await page.getByTestId('forge-btn-sandbox-image-optimizer').click();
    await expect(page.getByTestId('forge-status-image-optimizer')).toHaveText(/Pruebas locales superadas/);
    await page.getByTestId('forge-btn-approve-image-optimizer').click();
    await expect(page.getByTestId('forge-status-image-optimizer')).toHaveText('Activa');

    await stubNativeDialogs(desktop, { open: [pngSrc], save: webpOut });
    await page.locator('#forge-img-input').locator('..').getByRole('button', { name: 'Elegir imagen' }).click();
    await expect(page.locator('#forge-img-input')).toHaveValue(pngSrc);
    await page.locator('#forge-img-format').selectOption('webp');
    await page.locator('#forge-img-maxw').fill('20');
    await page.locator('#forge-img-output').locator('..').getByRole('button', { name: 'Elegir destino' }).click();
    await expect(page.locator('#forge-img-output')).toHaveValue(webpOut);

    await page.getByTestId('forge-img-preview-btn').click();
    await expect(page.getByTestId('forge-img-compare')).toContainText('20×10 px');

    await page.getByTestId('forge-img-optimize-btn').click();
    await expect(page.getByTestId('forge-img-compare')).toContainText('Origen intacto: Sí');
    expect(sha256(await readFile(pngSrc))).toBe(hashPng);

    // Disable stops execution immediately
    await page.getByTestId('forge-tab-pdf').click();
    await page.getByTestId('forge-btn-disable-pdf-composer').click();
    await expect(page.getByTestId('forge-status-pdf-composer')).toHaveText('Deshabilitada');
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('M2 Memoria de Contexto en Organización importa historiales sin alterar fuentes, separa hechos de propuestas y cita búsqueda', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-memory-e2e-'));
  const dataDir = join(root, 'state');
  const claudeRoot = join(root, 'claude-home');
  const codexRoot = join(root, 'codex-home');
  const projectDir = join(root, 'repo-arconte');

  await mkdir(dataDir, { recursive: true });
  await mkdir(join(claudeRoot, 'projects', 'repo-arconte'), { recursive: true });
  await mkdir(join(codexRoot, 'sessions', '2026', '11', '19'), { recursive: true });
  await mkdir(projectDir, { recursive: true });

  const claudeLog = join(claudeRoot, 'projects', 'repo-arconte', 'sess-claude-1.jsonl');
  const claudeContent = [
    JSON.stringify({
      type: 'user',
      uuid: 'c1',
      sessionId: 'sess-claude-1',
      cwd: projectDir,
      timestamp: '2026-11-19T12:00:00.000Z',
      message: { role: 'user', content: 'Revisa qué quedó implementado y qué es propuesta pendiente.' },
    }),
    JSON.stringify({
      type: 'assistant',
      uuid: 'c2',
      sessionId: 'sess-claude-1',
      cwd: projectDir,
      timestamp: '2026-11-19T12:01:00.000Z',
      message: {
        role: 'assistant',
        content: 'Ya quedó implementado el almacén SQLite local. Propongo añadir exportación a PDF en la siguiente fase.',
      },
    }),
  ].join('\n') + '\n';
  await writeFile(claudeLog, claudeContent, 'utf8');
  const claudeHash = sha256(await readFile(claudeLog));

  const codexLog = join(codexRoot, 'sessions', '2026', '11', '19', 'rollout-codex-1.jsonl');
  const codexContent = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'sess-codex-1', cwd: projectDir, timestamp: '2026-11-19T13:00:00.000Z' } }),
    JSON.stringify({
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        id: 'x1',
        content: [{ type: 'output_text', text: 'Decidimos conservar writeProjectState para escrituras atómicas.' }],
      },
    }),
  ].join('\n') + '\n';
  await writeFile(codexLog, codexContent, 'utf8');
  const codexHash = sha256(await readFile(codexLog));

  const desktop = await _electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: {
      ...process.env,
      ARCONTE_DATA_DIR: dataDir,
      ARCONTE_CLAUDE_MEMORY_ROOT: claudeRoot,
      ARCONTE_CODEX_MEMORY_ROOT: codexRoot,
    },
  });

  try {
    const page = await desktop.firstWindow();
    await page.evaluate(dir => window.arconte.acp.createProject('Repo Arconte', dir), projectDir);
    await page.getByRole('button', { name: 'Organización', exact: true }).click();
    await page
      .locator('.org-item')
      .filter({ has: page.locator('.org-kind', { hasText: /^Proyecto$/ }) })
      .filter({ hasText: 'Repo Arconte' })
      .click();

    await expect(page.getByTestId('memory-authority-notice')).toContainText('imported-untrusted');
    await page.getByTestId('memory-import-btn').click();
    await expect(page.getByTestId('memory-import-receipt')).toContainText('mensajes nuevos');
    await expect(page.getByTestId('memory-totals')).toContainText('2 conversaciones');

    // Original source JSONL SHA-256 hashes must remain identical
    expect(sha256(await readFile(claudeLog))).toBe(claudeHash);
    expect(sha256(await readFile(codexLog))).toBe(codexHash);

    await expect(page.getByTestId('memory-resume-facts')).toContainText('almacén SQLite local');
    await expect(page.getByTestId('memory-resume-proposals')).toContainText('exportación a PDF');

    await page.locator('#memory-search-input').fill('decisiones implementadas SQLite');
    await page.getByTestId('memory-search-btn').click();
    await expect(page.getByTestId('memory-search-results')).toContainText('sess-claude-1.jsonl');
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('M3 permisos/flujo/cuotas y M6 respaldos verificados con reconciliacion en Electron', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-gov-e2e-'));
  const dataDir = join(root, 'state');
  const workDir = join(root, 'repo');
  await mkdir(dataDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  const trackedFile = join(workDir, 'modulo.ts');
  await writeFile(trackedFile, 'export const version = 1;\n', 'utf8');

  const launchDesktop = () => _electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: {
      ...process.env,
      ARCONTE_DATA_DIR: dataDir,
      ARCONTE_CLAUDE_MEMORY_ROOT: 'none',
      ARCONTE_CODEX_MEMORY_ROOT: 'none',
    },
  });

  let desktop = await launchDesktop();
  async function restoreAndReopen(button: Locator, marker: string) {
    // Playwright owns each process. Let Electron quit normally and capture its relaunch request,
    // then open the same profile exactly once under Playwright for the startup/receipt assertions.
    const path = join(root, marker);
    await desktop.evaluate(({ app }, file) => {
      app.relaunch = () => { process.getBuiltinModule('node:fs')!.writeFileSync(file, 'relaunch'); };
    }, path);
    const exited = once(desktop.process(), 'exit');
    const closed = desktop.waitForEvent('close');
    await button.click();
    const confirmDialog = button.page().getByTestId('continuity-restore-confirm-dialog');
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByTestId('continuity-restore-confirm-btn').click();
    await Promise.all([exited, closed]);
    expect(await readFile(path, 'utf8')).toBe('relaunch');
    desktop = await launchDesktop();
    const next = await desktop.firstWindow();
    await openSettings(next, 'backups-data');
    return next;
  }
  try {
    const page = await desktop.firstWindow();
    // M3 Permisos y flujo (Ola UI-4: Configuración → Privacidad y seguridad)
    await openSettings(page, 'privacy-security');
    await page.locator('#policy-scope').fill(workDir);
    await page.getByTestId('policy-grant-btn').click();
    await expect(page.getByTestId('policy-grants-list')).toContainText('claude-code · Lectura de archivos');

    await page.locator('#policy-scope').fill(trackedFile);
    await page.getByTestId('policy-eval-btn').click();
    await expect(page.getByTestId('policy-eval-result')).toContainText('Permitido');

    // Desde Ola 1 (S-10), sellar exige un proyecto registrado con raíz local: «global» falla cerrado.
    const workflowProjectId = await page.evaluate(
      async dir => (await window.arconte.acp.createProject('Proyecto-M3', dir)).id,
      workDir,
    );
    await page.locator('#policy-project').fill(workflowProjectId);
    await page.locator('#wf-title').fill('Validación M3 E2E');
    await page.getByTestId('wf-create-btn').click();
    await expect(page.getByTestId('policy-workflows-list')).toContainText('Validación M3 E2E');
    await page.locator('#wf-tracked-file').fill(trackedFile);
    await page.locator('[data-testid^="wf-seal-"]').first().click();
    await expect(page.getByTestId('policy-workflows-list')).toContainText('(review');
    await page.locator('[data-testid^="wf-review-"]').first().click();
    await expect(page.getByTestId('wf-review-outcome')).toContainText('Revisión confirmada');

    await expect(page.getByTestId('quota-record-btn')).toBeDisabled();
    await page.locator('#quota-provider').selectOption('claude-code');
    await page.locator('#quota-state').selectOption('active');
    await page.locator('#quota-prov').fill('Dato de prueba E2E · cuota activa');
    await page.getByTestId('quota-record-btn').click();
    await expect(page.getByTestId('policy-quotas-list')).toContainText('claude-code: active');

    // M6 Continuidad y respaldos
    await page.getByTestId('settings-nav-backups-data').click();
    await page.getByTestId('continuity-create-btn').click();
    await expect(page.getByTestId('continuity-status')).toContainText('archivos con SHA-256');
    await page.locator('[data-testid^="continuity-verify-"]').first().click();
    await expect(page.getByTestId('continuity-verification')).toContainText('Íntegro');
    const next = await restoreAndReopen(page.locator('[data-testid^="continuity-restore-"]').first(), 'reinicio-completo');
    await expect(next.getByTestId('continuity-status')).toContainText('Restaurados');
    await next.getByTestId('settings-nav-privacy-security').click();
    await expect(next.getByTestId('policy-grants-list')).toContainText('Revocado');

    // A v1 gate recorded the hash but had no evidence directory.
    const backupId = 'bkp-e2e-anterior', digest = 'a'.repeat(64);
    const index = 'workflows/workflow-studio-v1.json';
    const raw = JSON.stringify({ runs: [{ id: 'hist', steps: [{ gateRequiresApproval: true,
      trackedFiles: [{ path: join(workDir, 'anterior.txt'), sha256AtImplementation: digest }] }] }] });
    const dir = join(dataDir, 'backups', backupId);
    await mkdir(join(dir, 'files', 'workflows'), { recursive: true });
    await writeFile(join(dir, 'files', index), raw);
    const manifest = { backupId, schemaVersion: 1, appVersion: '0.1.14', createdAt: new Date().toISOString(),
      label: 'Histórico de prueba', files: [{ relativePath: index, sha256: sha256(Buffer.from(raw)), sizeBytes: Buffer.byteLength(raw) }] };
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, manifestSha256: sha256(Buffer.from(JSON.stringify(manifest))) }));
    await next.getByTestId('settings-nav-backups-data').click();
    await next.getByTestId('continuity-verify-' + backupId).click();
    await expect(next.getByTestId('continuity-verification')).toContainText('1 referencia sin archivo');
    const partial = await restoreAndReopen(next.getByTestId('continuity-restore-' + backupId), 'reinicio-parcial');
    await expect(partial.getByTestId('continuity-status')).toContainText('Restauración parcial');
    await expect(partial.getByTestId('continuity-status')).toContainText('workflows/evidence/' + digest + '.json');
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('E8 Arconte Hub (H0-H3) y E9 Energía/Avisos Muse en Electron real', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ihub-power-e2e-'));
  const dataDir = join(root, 'state');
  const workDir = join(root, 'repo-arcontehub');
  await mkdir(dataDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  const samplePng = join(workDir, 'e2e-sample.png');
  await writeFile(samplePng, createSolidPngBuffer(16, 16, [50, 140, 220, 255]));
  const sampleHash = sha256(await readFile(samplePng));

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
    await page.evaluate(dir => window.arconte.acp.createProject('Arconte-Desktop', dir), workDir);
    // E8: Arconte Hub (Ola UI-4: Configuración → Integraciones)
    await openSettings(page, 'integrations');
    await expect(page.getByTestId('arcontehub-panel')).toBeVisible();
    await expect(page.getByTestId('arcontehub-status-badge')).toHaveText('Deshabilitado');
    await expect(page.getByTestId('arcontehub-authority-badge')).toContainText(
      'Borrador de referencia externa (sin autoridad operativa)',
    );
    await expect(page.getByTestId('arcontehub-project-select')).toContainText('Arconte-Desktop');

    await page.getByTestId('arcontehub-toggle-btn').click();
    await expect(page.getByTestId('arcontehub-status-badge')).toHaveText('Habilitado');

    await page.locator('details summary', { hasText: 'Identificador de solicitud automático' }).click();
    await page.locator('#bridge-request-id').fill('e2e-req-1');
    await page.locator('#bridge-text-content').fill('# Borrador E2E\nValidar recepción sin agentes.');
    await page.getByTestId('arcontehub-preview-btn').click();
    await expect(page.getByTestId('arcontehub-last-preview')).toContainText('No (solo memoria)');
    await expect(page.getByTestId('arcontehub-pending-list')).toContainText('e2e-req-1');

    await page.getByTestId('arcontehub-cancel-e2e-req-1').click();
    await expect(page.getByTestId('arcontehub-notice')).toContainText('cancelada sin escribir en disco');

    await page.getByTestId('arcontehub-receive-text-btn').click();
    await expect(page.getByTestId('arcontehub-items-list')).toContainText('e2e-req-1');
    await expect(page.getByTestId('arcontehub-items-list')).toContainText('referencia externa');

    await page.locator('#bridge-file-mode').selectOption('copy');
    await stubNativeDialogs(desktop, { open: [samplePng] });
    await page.getByTestId('arcontehub-pick-file-btn').click();
    await expect(page.locator('#bridge-file-path')).toHaveValue(samplePng);
    await page.getByTestId('arcontehub-receive-file-btn').click();
    await expect(page.getByTestId('arcontehub-items-list')).toContainText('e2e-sample.png');
    expect(sha256(await readFile(samplePng))).toBe(sampleHash);

    await page.getByTestId('arcontehub-query-btn').click();
    await expect(page.getByTestId('arcontehub-query-result')).toContainText('Proyectos: 1');
    await expect(page.getByTestId('arcontehub-query-result')).toContainText('Elementos: 2');

    await page.getByTestId('arcontehub-toggle-btn').click();
    await expect(page.getByTestId('arcontehub-status-badge')).toHaveText('Deshabilitado');

    // E9: Energía y avisos, en la sección de laboratorio de Integraciones (solo sin empaquetar)
    await expect(page.getByTestId('settings-dev-lab-section')).toBeVisible();
    await expect(page.getByTestId('power-panel')).toBeVisible();
    await expect(page.getByTestId('power-adapter-badge')).toContainText('simulated-safe');
    await expect(page.getByTestId('power-state-badge')).toContainText('disabled');

    await page.getByTestId('power-arm-btn').click();
    await expect(page.getByTestId('power-state-badge')).toContainText('draining');

    await page.locator('#power-active-work').fill('0');
    await page.getByTestId('power-advance-btn').click();
    await expect(page.getByTestId('power-state-badge')).toContainText('finalizing');
    await page.getByTestId('power-advance-btn').click();
    await expect(page.getByTestId('power-state-badge')).toContainText('countdown');
    await page.getByTestId('power-advance-btn').click();
    await expect(page.getByTestId('power-state-badge')).toContainText('executing');
    await expect(page.getByTestId('power-intent-info')).toContainText('SIMULATED-SAFE');

    await page.getByTestId('power-arm-btn').click();
    await expect(page.getByTestId('power-state-badge')).toContainText('armed');
    await page.getByTestId('power-cancel-btn').click();
    await expect(page.getByTestId('power-state-badge')).toContainText('cancelled');

    await page.getByTestId('power-alert-send-btn').click();
    await expect(page.getByTestId('power-alerts-list')).toContainText('muse-verified');
    await expect(page.getByTestId('power-alerts-list')).toContainText('delivered-simulated');
    await expect(page.getByTestId('power-notice')).toContainText('SHA-256');
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('Ola 2 (E7, M4, E10, E11): Flujos/Impacto, Entregables versionados y Perfiles/Supply-Chain en Electron real', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ola2-e2e-'));
  const dataDir = join(root, 'state');
  const workDir = join(root, 'repo-ola2');
  await mkdir(dataDir, { recursive: true });
  await mkdir(join(workDir, 'src'), { recursive: true });
  await writeFile(join(workDir, 'src', 'core.ts'), 'export const version = 1;\n', 'utf8');
  await writeFile(
    join(workDir, 'src', 'entry.ts'),
    "import { version } from './core';\nexport const out = version;\n",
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
    await desktop.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('arconte:codex');
      ipcMain.handle('arconte:codex', (_event, method: string) => {
        if (method === 'listModels') return { models: [], catalogError: 'Prueba local sin proveedor' };
        if (method === 'snapshot') return { available: false, busy: false, runs: [], dispatches: [], hasMore: false };
        throw new Error('Sin proveedor en esta prueba local.');
      });
    });
    const projectId = await page.evaluate(async dir => {
      const proj = await window.arconte.acp.createProject('Proyecto-Ola2', dir);
      for (const agentId of ['antigravity', 'claude-code', 'codex'] as const) {
        await window.arconte.policy.grantPermission({
          projectId: proj.id,
          agentId,
          capability: 'file-read',
          pathScope: dir,
        });
      }
      await window.arconte.policy.grantPermission({
        projectId: proj.id,
        agentId: 'claude-code',
        capability: 'file-write',
        pathScope: dir,
      });
      await window.arconte.policy.recordQuotaObservation({
        provider: 'codex',
        state: 'unreported',
        provenance: 'e2e:codex-unreported',
      });
      return proj.id;
    }, workDir);

    // E7: Flujos DAG e impacto en Proyectos → «Producción y calidad» (Ola UI-4); la comparación queda en FORJA.
    await openProjectProduction(page, projectId, 'workflows');
    await expect(page.getByTestId('workflow-studio-panel')).toBeVisible();
    await expect(page.getByTestId('wfstudio-project-select-fixed')).toContainText('Proyecto-Ola2');

    await page.getByTestId('wfstudio-instantiate-btn').click();
    await expect(page.getByTestId('wfstudio-runs-list')).toContainText('Flujo multiagente de proyecto');

    await page.locator('#wfstudio-tracked-files').fill('src/core.ts');
    await page.locator('[data-testid^="wfstudio-complete-"][data-testid$="-plan"]').first().click();
    await expect(page.getByTestId('wfstudio-runs-list')).toContainText('Flujo multiagente de proyecto · Implementación');

    await page.locator('[data-testid^="wfstudio-complete-"][data-testid$="-implementation"]').first().click();
    await expect(page.getByTestId('wfstudio-runs-list')).toContainText('Flujo multiagente de proyecto · Revisión');

    await page.locator('[data-testid^="wfstudio-complete-"][data-testid$="-review"]').first().click();
    await expect(page.getByTestId('wfstudio-runs-list')).toContainText('Flujo multiagente de proyecto · Flujo completado');

    await page.locator('#wfstudio-impact-paths').fill('src/core.ts');
    await page.getByTestId('wfstudio-impact-btn').click();
    await expect(page.getByTestId('wfstudio-impact-result')).toContainText('Escaneados: 2 archivos');
    await expect(page.getByTestId('wfstudio-impact-result')).toContainText('Dependientes inversos: 1');

    await openForgeTab(page, 'tab-workflows');
    await expect(page.getByTestId('wfstudio-project-select')).toContainText('Proyecto-Ola2');
    await page.getByTestId('wfstudio-compare-btn').click();
    await expect(page.getByTestId('wfstudio-comparisons-list')).toContainText('Simulación con ejecutor determinista');
    await expect(page.getByTestId('wfstudio-comparisons-list')).toContainText('Pendiente de elección');
    await page.locator('[data-testid^="wfstudio-choose-b-"]').first().click();
    await expect(page.getByTestId('wfstudio-comparisons-list')).toContainText('Ganadora: Rama B');

    // M4: Entregables vinculados y edición acotada
    await openProjectProduction(page, projectId, 'deliverables');
    await expect(page.getByTestId('deliverables-panel')).toBeVisible();
    await expect(page.getByTestId('deliverables-project-select-fixed')).toContainText('Proyecto-Ola2');

    await page.getByTestId('deliverables-create-btn').click();
    await expect(page.getByTestId('deliverables-list')).toContainText('docs/entregable-local.md');
    await expect(page.getByTestId('deliverables-editor')).toContainText('Disco sincronizado');

    // Ola UI-4: el contenido inicial es «# Entregable\n- Línea inicial\n»; se cambia una sola línea.
    await page.locator('#deliv-edit-content').fill('# Entregable\n- Línea editada en E2E\n');
    await page.getByTestId('deliverables-save-btn').click();
    await expect(page.getByTestId('deliverables-editor')).toContainText('(v2)');
    await expect(page.getByTestId('deliverables-last-diff')).toContainText('+1 / -1');

    await page.getByTestId('deliverables-cmp-1').click();
    await expect(page.getByTestId('deliverables-compare-diff')).toContainText('+1 / -1');

    await page.getByTestId('deliverables-restore-1').click();
    await page.getByTestId('deliverables-restore-confirm-1').click();
    await expect(page.getByTestId('deliverables-editor')).toContainText('(v3)');
    await expect(page.getByTestId('deliverables-notice')).toContainText('Restaurado desde v1');

    // E10 + E11: Perfiles, demostraciones, eficiencia real y auditoría Supply-Chain
    // Ola UI-4: perfiles y demostraciones en Configuración → Modelos; auditoría en Privacidad y seguridad.
    await page.locator('#deliv-edit-mode').selectOption('patch-range');
    await page.locator('#deliv-end-line').fill('2');
    await page.locator('#deliv-start-line').fill('2');
    await expect(page.locator('#deliv-edit-content')).toHaveValue('- Línea inicial');
    await page.locator('#deliv-edit-content').fill('- Solo la segunda línea');
    await expect(page.locator('#deliv-edit-mode')).toBeDisabled();
    await page.getByTestId('deliverables-save-btn').click();
    await expect(page.getByTestId('deliverables-editor')).toContainText('(v4)');
    await expect(page.locator('#deliv-edit-content')).toHaveValue('# Entregable\n- Solo la segunda línea\n');
    await openSettings(page, 'models');
    await expect(page.getByTestId('profiles-security-panel')).toBeVisible();

    await page.locator('#prof-id').selectOption('science');
    await page.locator('#prof-custom-rules').fill('Verificar SHA-256 en entradas');
    await page.getByTestId('profiles-assign-btn').click();
    await expect(page.getByTestId('profiles-assignments-list')).toContainText('global → science');

    await expect(page.getByTestId('profiles-record-demo-btn')).toBeDisabled();
    await page.locator('#demo-title').fill('Asignación del perfil de ciencia');
    await page.locator('#demo-provenance').fill('Prueba E2E de perfiles');
    await page.locator('#demo-step-kind').selectOption('review-check');
    await page.locator('#demo-step-summary').fill('Se comprobó la asignación global a science.');
    await page.getByTestId('profiles-record-demo-btn').click();
    await expect(page.getByTestId('profiles-demos-list')).toContainText('Asignación del perfil de ciencia');
    await expect(page.getByTestId('profiles-demos-list')).toContainText('Aprobación explícita requerida');

    await page.locator('#eff-sample-prompt').fill('Analizar el módulo actual de gobernanza.');
    await page.getByTestId('profiles-analyze-btn').click();
    await expect(page.getByTestId('profiles-efficiency-report')).toContainText(
      'sin reporte del proveedor',
    );

    await page.getByTestId('settings-nav-privacy-security').click();
    await page.locator('#audit-repo-root').fill(resolve('.'));
    await page.getByTestId('profiles-audit-btn').click();
    // El clic termina sin esperar a que Main haya recorrido el repositorio completo.
    await expect(page.getByTestId('profiles-audit-report')).toContainText('Aprobada', { timeout: 60_000 });
    await expect(page.getByTestId('profiles-audit-report')).toContainText('Licencias copyleft: 0');
    await expect(page.getByTestId('profiles-audit-report')).toContainText('Hallazgos de secretos: 0');
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('Ola 3 (0.1.15): Endurecimiento IPC, Factoría QA, Cola/RestorePoint, Atajo Global y Diagnóstico Portable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-ola3-e2e-'));
  const dataDir = join(root, 'state');
  const workDir = join(root, 'repo-ola3');
  const docsDir = join(workDir, 'docs');
  const outsideDir = join(root, 'outside');
  const bundleOut = join(root, 'ola3-portable.json');
  await mkdir(dataDir, { recursive: true });
  await mkdir(docsDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });

  await writeFile(
    join(docsDir, 'indice.md'),
    '- **Versión:** 0.1.15\nVer [spec](./spec.md) y [roto](./inexistente.md).\n',
    'utf8',
  );
  await writeFile(join(docsDir, 'spec.md'), '- **Versión:** 0.1.15\nEspecificación base.\n', 'utf8');
  await writeFile(join(docsDir, 'nota-cola.txt'), 'Contenido inicial intacto\n', 'utf8');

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
    const ipcGuard = await page.evaluate(
      async ({ dir, extDir }) => {
        const proj = await window.arconte.acp.createProject('Proyecto-Ola3', dir);

        let rejectedProjectRoot = false;
        try {
          await window.arconte.deliverables.createDeliverable({
            projectId: proj.id,
            projectRoot: extDir,
            title: 'Bypass Root',
            relativePath: 'docs/escape.md',
            content: 'no debe escribirse',
            provenance: {
              kind: 'user-authored',
              agentId: null,
              model: null,
              sourceRunId: null,
              sourceNote: 'e2e test root guard',
              authority: 'local-authored',
            },
          });
        } catch (err) {
          rejectedProjectRoot = String(err).includes('unsafe-project-root');
        }

        let rejectedUntrusted = false;
        try {
          await window.arconte.deliverables.createDeliverable({
            projectId: proj.id,
            title: 'Untrusted',
            relativePath: 'docs/untrusted.md',
            content: 'no debe escribirse',
            provenance: {
              kind: 'imported-untrusted',
              agentId: null,
              model: null,
              sourceRunId: null,
              sourceNote: 'e2e untrusted test',
              authority: 'imported-untrusted',
            },
          });
        } catch (err) {
          rejectedUntrusted = String(err).includes('untrusted-rejected');
        }

        const shortcut = await window.arconte.globalShortcutStatus();
        return { projectId: proj.id, rejectedProjectRoot, rejectedUntrusted, accelerator: shortcut.accelerator };
      },
      { dir: workDir, extDir: outsideDir },
    );

    expect(ipcGuard.rejectedProjectRoot).toBe(true);
    expect(ipcGuard.rejectedUntrusted).toBe(true);
    expect(ipcGuard.accelerator).toBe('CommandOrControl+Shift+A');

    // Ola UI-4: la cola global vive en FORJA → «Estudio visual y cola global».
    await openForgeTab(page, 'tab-visual-studio');
    await expect(page.getByTestId('qa-queue-panel')).toBeVisible();
    await expect(page.getByTestId('qa-project-select')).toContainText('Proyecto-Ola3');

    // Plan QA y regla estricta: skipped NO aprueba, passed SÍ aprueba
    await page.getByTestId('qa-create-plan-btn').click();
    await expect(page.getByTestId('qa-plans-list')).toContainText('pending · 0/1');

    await expect(page.getByTestId('qa-record-evidence-btn')).toBeDisabled();
    await page.locator('#qa-ev-run-id').fill('qa-run-skip');
    await page.locator('#qa-ev-snapshot').fill('Proyecto-Ola3 · fixture E2E');
    await page.locator('#qa-ev-command').fill('Sin ejecución · escenario omitido');
    await page.locator('#qa-ev-excerpt').fill('Caso de prueba sintético · omitido');
    await page.getByTestId('qa-ev-outcome').selectOption('skipped');
    await page.getByTestId('qa-record-evidence-btn').click();
    await expect(page.getByTestId('qa-plans-list')).toContainText('No satisfecho');
    await expect(page.getByTestId('qa-plans-list')).toContainText('incomplete · 0/1');

    await page.locator('#qa-ev-run-id').fill('qa-run-pass');
    await page.locator('#qa-ev-snapshot').fill('Proyecto-Ola3 · fixture E2E');
    await page.locator('#qa-ev-command').fill('npm run check');
    await page.locator('#qa-ev-excerpt').fill('Caso de prueba sintético · aprobado');
    await page.getByTestId('qa-ev-outcome').selectOption('passed');
    await page.getByTestId('qa-record-evidence-btn').click();
    await expect(page.getByTestId('qa-plans-list')).toContainText('Satisfecho');
    await expect(page.getByTestId('qa-plans-list')).toContainText('satisfied · 1/1');

    // Coherencia entre entregables (detecta enlace roto sin tocar archivos)
    await page.getByTestId('qa-check-coherence-btn').click();
    await expect(page.getByTestId('qa-coherence-list')).toContainText('Inconsistente');
    await expect(page.getByTestId('qa-coherence-list')).toContainText('broken-markdown-link');

    // Desacuerdos resueltos con evidencia QA registrada
    await page.getByTestId('qa-open-disagreement-btn').click();
    await expect(page.getByTestId('qa-disagreements-list')).toContainText('open');
    const passRecord = page.locator('#qa-resolve-run-id option').filter({ hasText: 'qa-run-pass' });
    await expect(passRecord).toHaveCount(1);
    const evidenceId = await passRecord.getAttribute('value');
    expect(evidenceId).toBeTruthy();
    await page.locator('#qa-resolve-run-id').selectOption(evidenceId!);
    await page.locator('#qa-resolve-winner').selectOption('A');
    await page.locator('#qa-resolve-summary').fill('La ejecución qa-run-pass respalda la postura A.');
    await page.locator('[data-testid^="qa-resolve-disagreement-"]').first().click();
    await expect(page.getByTestId('qa-disagreements-list')).toContainText('resolved');
    await expect(page.getByTestId('qa-disagreements-list')).toContainText('qa-run-pass');
    await expect(page.getByTestId('qa-disagreements-list')).toContainText(evidenceId!);

    // Cola inteligente: bloqueo por worktree y prioridad
    await page.locator('#queue-title').fill('Tarea A en worktree compartido');
    await page.locator('#queue-priority').selectOption('high');
    await page.locator('#queue-worktree').fill('wt-ola3');
    await page.getByTestId('queue-enqueue-btn').click();
    await expect(page.getByTestId('queue-items-list')).toContainText('Tarea A en worktree compartido');

    await page.getByTestId('queue-claim-btn').click();
    await expect(page.getByTestId('queue-claim-result')).toContainText('Tarea A en worktree compartido');
    await expect(page.getByTestId('queue-claim-result')).toContainText('Bloqueado por worktree: No');

    await page.locator('#queue-title').fill('Tarea B bloqueada por worktree');
    await page.locator('#queue-priority').selectOption('urgent');
    await page.getByTestId('queue-enqueue-btn').click();

    await page.getByTestId('queue-claim-btn').click();
    await expect(page.getByTestId('queue-claim-result')).toContainText('Bloqueado por worktree: Sí');

    await page.locator('[data-testid^="queue-complete-"]').first().click();
    await page.getByTestId('queue-claim-btn').click();
    await expect(page.getByTestId('queue-claim-result')).toContainText('Tarea B bloqueada por worktree');

    // Punto de restauración por tarea + respaldo previo al restaurar
    await page.getByTestId('rp-create-btn').click();
    await expect(page.getByTestId('rp-list')).toContainText('1 archivo(s)');

    await writeFile(join(docsDir, 'nota-cola.txt'), 'Modificado externamente\n', 'utf8');
    await page.locator('[data-testid^="rp-restore-"]').first().click();
    await page.getByTestId('rp-confirm-restore').click();
    await expect(page.getByTestId('rp-last-restore')).toContainText('1 archivo(s)');
    expect(await readFile(join(docsDir, 'nota-cola.txt'), 'utf8')).toBe('Contenido inicial intacto\n');

    // Diagnóstico portable, atajo global y exportación con revisión de patrones conocidos (G / H / #15)
    // Ola UI-4: atajo en «Barra ARCONTE y atajos», diagnóstico en Integraciones y continuidad portable en «Datos y respaldos».
    await openSettings(page, 'bar-shortcuts');
    await expect(page.getByTestId('diagnostics-portable-panel')).toBeVisible();
    await expect(page.getByTestId('diag-shortcut-badge')).toContainText('CommandOrControl+Shift+A');

    await page.getByTestId('settings-nav-integrations').click();

    await page.locator('#diag-repo-root').fill(resolve('.'));
    await page.getByTestId('diag-run-btn').click();
    await expect(page.getByTestId('diag-report')).toContainText('Solo lectura: Sí');
    await expect(page.getByTestId('diag-tools-list')).toContainText('node');

    await page.getByTestId('settings-nav-backups-data').click();
    await expect(page.getByTestId('portable-export-btn')).toBeDisabled();
    await page.getByTestId('portable-project-select').selectOption(ipcGuard.projectId);
    await expect(page.getByTestId('portable-project-select').locator('option:checked')).toContainText('Proyecto-Ola3 · Proyectos');
    await page.locator('#portable-output-path').fill(bundleOut);
    await page.getByTestId('portable-export-btn').click();
    await expect(page.getByTestId('portable-export-result')).toContainText('Exportado:');
    await expect(page.getByTestId('portable-export-result')).toContainText('SHA-256:');

    await page.getByTestId('portable-verify-btn').click();
    await expect(page.getByTestId('portable-verify-result')).toContainText('Válido: Sí');
    await expect(page.getByTestId('portable-verify-result')).toContainText('Sin patrones conocidos de secretos: Limpio');

    await page.getByTestId('portable-preview-btn').click();
    await expect(page.getByTestId('portable-preview-result')).toContainText('Importable: Sí');
    await expect(page.getByTestId('portable-preview-result')).toContainText('Autoriza acciones: No');
    await expect(page.getByTestId('portable-preview-result')).toContainText('Dispara agentes: No');

    const confirm = page.getByTestId('portable-import-confirm');
    const importBtn = page.getByTestId('portable-import-btn');
    const passphrase = page.getByTestId('portable-inspect-passphrase');
    await confirm.check();
    await page.getByTestId('portable-import-target').fill(join(root, 'destino'));
    await expect(confirm).not.toBeChecked();
    await expect(page.getByTestId('portable-preview-result')).toHaveCount(0);
    await confirm.check();
    await expect(importBtn).toBeEnabled();
    await passphrase.fill('prueba sintética');
    await expect(confirm).not.toBeChecked();
    await expect(importBtn).toBeDisabled();
    await expect(page.getByTestId('portable-verify-result')).toHaveCount(0);
    await confirm.check();
    await page.locator('#portable-inspect-path').fill(join(root, 'otro-paquete.json'));
    await expect(passphrase).toHaveValue('');
    await expect(confirm).not.toBeChecked();
    await expect(importBtn).toBeDisabled();
    await confirm.check();
    await page.locator('#portable-output-path').fill(join(root, 'nueva-exportacion.json'));
    await page.getByTestId('portable-export-btn').click();
    await expect(page.locator('#portable-inspect-path')).toHaveValue(join(root, 'nueva-exportacion.json'));
    await expect(confirm).not.toBeChecked();
    await expect(importBtn).toBeDisabled();
  } finally {
    await desktop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
