import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { openSettings } from './helpers/routes.ts';

test.describe.configure({ timeout: 120_000 });

const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;

function buildSafeE2eEnv(dataDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && key !== 'ARCONTE_ALLOW_PHYSICAL_SHUTDOWN') {
      env[key] = value;
    }
  }
  env.ARCONTE_DATA_DIR = dataDir;
  env.ARCONTE_CLAUDE_MEMORY_ROOT = 'none';
  env.ARCONTE_CODEX_MEMORY_ROOT = 'none';
  // Veto expreso: ni con el ejecutable instalado puede esta prueba apagar el equipo.
  env.ARCONTE_ALLOW_PHYSICAL_SHUTDOWN = '0';
  return env;
}

/** Responde al diálogo nativo del apagado y comprueba que cancelar es la respuesta por omisión. */
async function answerShutdownDialog(desktop: ElectronApplication, response: 0 | 1): Promise<void> {
  await desktop.evaluate(({ dialog }, answer) => {
    dialog.showMessageBox = (async (_owner: unknown, options: Electron.MessageBoxOptions) => {
      if (options?.title !== 'Apagado automático' || options.defaultId !== 0 || options.cancelId !== 0) {
        throw new Error('Diálogo inesperado.');
      }
      return { response: answer, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, response);
}

test('E1-2 y E9-4: armar apagado seguro, aviso de modo forzado, cancelación en ventana y recuperación desarmada al reiniciar', async ({}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'arconte-power-tray-e2e-'));
  const dataDir = join(root, 'state');
  let desktop: ElectronApplication | undefined;

  const launch = () =>
    _electron.launch({
      executablePath,
      args: executablePath ? [] : ['.'],
      env: buildSafeE2eEnv(dataDir),
    });

  try {
    desktop = await launch();
    const page = await desktop.firstWindow();

    await openSettings(page, 'integrations');
    const panel = page.getByTestId('shutdown-drain-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('drain-state-badge')).toContainText('disabled');
    await expect(panel.getByTestId('drain-cancel-btn')).toBeDisabled();

    // El modo forzado es el predeterminado, con su aviso a la vista; si se rechaza el diálogo, no se arma.
    await expect(panel.getByTestId('drain-mode-select')).toHaveValue('forced');
    await expect(panel.getByTestId('drain-forced-warning')).toBeVisible();
    await answerShutdownDialog(desktop, 0);
    await panel.getByTestId('drain-arm-btn').click();
    await expect(panel.getByTestId('drain-error')).toContainText('No confirmaste el apagado');
    await expect(panel.getByTestId('drain-state-badge')).toContainText('disabled');
    await answerShutdownDialog(desktop, 1);

    // 1. Modo normal: armar con cuenta regresiva larga (>= 120 s), verificar countdown y cancelar desde ventana.
    await panel.getByTestId('drain-mode-select').selectOption('normal');
    await expect(panel.getByTestId('drain-forced-warning')).toHaveCount(0);
    await panel.getByTestId('drain-reason-input').fill('Prueba E2E apagado normal');
    await panel.getByTestId('drain-countdown-input').fill('120');
    await panel.getByTestId('drain-arm-btn').click();

    await expect(panel.getByTestId('drain-state-badge')).toContainText('countdown');
    await expect(panel.getByTestId('drain-summary-info')).toContainText('Admisión: closed');
    await expect(panel.getByTestId('drain-active-forced-warning')).toHaveCount(0);
    await expect(panel.getByTestId('drain-cancel-btn')).toBeEnabled();
    await expect(panel.getByTestId('drain-arm-btn')).toBeDisabled();

    await panel.getByTestId('drain-cancel-btn').click();
    await expect(panel.getByTestId('drain-state-badge')).toContainText('cancelled');
    await expect(panel.getByTestId('drain-summary-info')).toContainText('Admisión: open');
    await expect(panel.getByTestId('drain-cancel-btn')).toBeDisabled();
    await expect(panel.getByTestId('drain-arm-btn')).toBeEnabled();

    // 2. Modo forzado: aviso visible, rechazo IPC sin acknowledgeForced y cancelación limpia.
    await panel.getByTestId('drain-mode-select').selectOption('forced');
    const forcedWarning = panel.getByTestId('drain-forced-warning');
    await expect(forcedWarning).toBeVisible();
    await expect(forcedWarning).toContainText('AVISO DE MODO FORZADO');
    await expect(forcedWarning).toContainText('a la fuerza');

    const ipcRejectedWithoutAck = await page.evaluate(async () => {
      try {
        await window.arconte.power.armDrainShutdown({
          mode: 'forced',
          reason: 'Intento sin confirmación explícita',
          countdownSeconds: 120,
        });
        return false;
      } catch (err) {
        return String(err).includes('confirmación explícita');
      }
    });
    expect(ipcRejectedWithoutAck).toBe(true);

    await panel.getByTestId('drain-reason-input').fill('Prueba E2E modo forzado');
    await panel.getByTestId('drain-countdown-input').fill('120');
    await panel.getByTestId('drain-arm-btn').click();

    await expect(panel.getByTestId('drain-state-badge')).toContainText('countdown');
    const activeForcedBanner = panel.getByTestId('drain-active-forced-warning');
    await expect(activeForcedBanner).toBeVisible();
    await expect(activeForcedBanner).toContainText('MODO FORZADO ACTIVO');
    await page.screenshot({ path: testInfo.outputPath('power-forced-countdown.png'), fullPage: true });

    await panel.getByTestId('drain-cancel-btn').click();
    await expect(panel.getByTestId('drain-state-badge')).toContainText('cancelled');
    await expect(panel.getByTestId('drain-active-forced-warning')).toHaveCount(0);
    await expect(panel.getByTestId('drain-summary-info')).toContainText('Admisión: open');

    // 3. Armar de nuevo y cerrar Electron sin cancelar: al reabrir debe restaurarse desarmado como historial.
    await panel.getByTestId('drain-mode-select').selectOption('normal');
    await panel.getByTestId('drain-reason-input').fill('Prueba E2E recuperación tras reinicio');
    await panel.getByTestId('drain-countdown-input').fill('120');
    await panel.getByTestId('drain-arm-btn').click();
    await expect(panel.getByTestId('drain-state-badge')).toContainText('countdown');

    await desktop.close();
    desktop = undefined;

    desktop = await launch();
    const reopened = await desktop.firstWindow();
    await openSettings(reopened, 'integrations');
    const reopenedPanel = reopened.getByTestId('shutdown-drain-panel');
    await expect(reopenedPanel).toBeVisible();
    await expect(reopenedPanel.getByTestId('drain-state-badge')).toContainText('disabled');
    await expect(reopenedPanel.getByTestId('drain-summary-info')).toContainText('Admisión: open');

    const snapshotAfterRestart = await reopened.evaluate(() => window.arconte.power.getDrainSnapshot());
    expect(snapshotAfterRestart.state).toBe('disabled');
    expect(snapshotAfterRestart.intent).toBeNull();
    expect(snapshotAfterRestart.admissionOpen).toBe(true);
    expect(snapshotAfterRestart.executionCountForCurrentIntent).toBe(0);
    expect(snapshotAfterRestart.history.length).toBeGreaterThanOrEqual(1);
    expect(snapshotAfterRestart.history.at(-1)?.previousState).toBe('countdown');
    expect(snapshotAfterRestart.history.at(-1)?.restoredAs).toBe('restored-as-history');
    await reopened.screenshot({ path: testInfo.outputPath('power-reopened-disarmed.png'), fullPage: true });
  } finally {
    await desktop?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
