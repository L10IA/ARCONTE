import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PowerE9Error, type ShutdownDrainSnapshot } from '../../packages/contracts/src/power-e9.ts';
import { MockShutdownAdapter } from '../../packages/core/src/power-adapters.ts';
import { PowerAndAlertsService } from '../../packages/core/src/power-service.ts';
import { ShutdownCoordinator } from '../../packages/core/src/shutdown-coordinator.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import {
  createDesktopShutdownAdapter,
  createDesktopWorkInventory,
  isAutomatedLaunch,
  shutdownConfirmationDialog,
  type ShutdownConfirmationRequest,
} from '../../apps/desktop/src/main/desktop-shutdown-collectors.ts';
import { createPowerIpcHandler } from '../../apps/desktop/src/main/governance/power-handler.ts';
import { PACKAGED_POWER_SIMULATOR_ERROR } from '../../apps/desktop/src/main/governance/lab-mode.ts';
import { DesktopTrayController, type TrayMenuEntry } from '../../apps/desktop/src/main/tray-controller.ts';

test('E1-2 y E9-4: DesktopTrayController muestra estado, aviso forzado y cancela apagado desde bandeja', async () => {
  let latestTooltip = '';
  let latestMenu: TrayMenuEntry[] = [];
  let destroyed = 0;
  let showCalls = 0;
  let cancelCalls = 0;
  let quitCalls = 0;

  const controller = new DesktopTrayController({
    tray: {
      setToolTip(tooltip) {
        latestTooltip = tooltip;
      },
      setMenu(entries) {
        latestMenu = entries;
      },
      onClick() {},
      destroy() {
        destroyed += 1;
      },
    },
    onShowWindow: () => {
      showCalls += 1;
    },
    onCancelShutdown: () => {
      cancelCalls += 1;
    },
    onQuit: () => {
      quitCalls += 1;
    },
  });

  // Estado inicial sin apagado armado: no debe ofrecer botón cancelar
  assert.match(latestTooltip, /En ejecución/);
  assert.equal(latestMenu.some(item => item.id === 'cancel-shutdown'), false);
  latestMenu.find(item => item.id === 'show-window')?.click?.();
  assert.equal(showCalls, 1);

  const forcedCountdownSnapshot: ShutdownDrainSnapshot = {
    schemaVersion: 1,
    statePath: join(tmpdir(), 'drain.json'),
    adapterId: 'mock-shutdown',
    policy: 'standard',
    admission: 'closed',
    admissionOpen: false,
    pendingAdmissions: 0,
    forcedModeActive: true,
    state: 'countdown',
    intent: {
      schemaVersion: 1,
      id: 'int-1',
      armSessionId: 'arm-1',
      initiator: 'user',
      mode: 'forced',
      policy: 'standard',
      forcedWarning: 'MODO FORZADO (/f) activo: cerrará aplicaciones abiertas sin guardar.',
      reason: 'Pruebas de bandeja',
      state: 'countdown',
      countdownTotalSeconds: 60,
      countdownRemainingSeconds: 42,
      countdownEndsAt: '2026-12-02T16:40:00.000Z',
      armedAt: '2026-12-02T16:39:00.000Z',
      updatedAt: '2026-12-02T16:39:18.000Z',
    },
    inventory: {
      collectedAt: '2026-12-02T16:39:18.000Z',
      observability: 'certain',
      activeWorkCount: 0,
      unidentifiedWorkDetected: false,
      uncertaintyReasons: [],
      items: [],
    },
    blockedReason: null,
    cancelReason: null,
    failureReason: null,
    executionReceipt: null,
    executionCountForCurrentIntent: 0,
    history: [],
    updatedAt: '2026-12-02T16:39:18.000Z',
  };

  controller.updateShutdown(forcedCountdownSnapshot);
  assert.match(latestTooltip, /MODO FORZADO.*cuenta regresiva \(42 s\)/);
  const cancelEntry = latestMenu.find(item => item.id === 'cancel-shutdown');
  assert.ok(cancelEntry && cancelEntry.enabled === true);
  cancelEntry.click?.();
  assert.equal(cancelCalls, 1);

  controller.updateShutdown({
    ...forcedCountdownSnapshot,
    forcedModeActive: false,
    state: 'cancelled',
  });
  assert.match(latestTooltip, /MODO FORZADO: cancelado/);
  assert.equal(latestMenu.some(item => item.id === 'cancel-shutdown'), false);

  latestMenu.find(item => item.id === 'quit')?.click?.();
  assert.equal(quitCalls, 1);

  controller.destroy();
  controller.destroy();
  assert.equal(destroyed, 1);
});

test('E9-4: inventario Desktop, handler IPC en build empaquetado, aviso forzado, cancelación por bandeja y adaptador fail-closed', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e94-tray-'));
  const tasks = new TaskService(join(root, 'arconte.sqlite'));
  t.after(() => {
    tasks.close();
    rmSync(root, { recursive: true, force: true });
  });

  let activeDesktopAgents = true;
  const inventory = createDesktopWorkInventory({
    tasks,
    workQueue: {
      getSnapshot: async () => ({ items: [] }),
    },
    getActiveDesktopWork: () =>
      activeDesktopAgents
        ? [{ id: 'desktop:codex', source: 'agent-run', title: 'Proyecto Codex', state: 'running' }]
        : [],
  });

  const busySnapshot = await inventory.collect();
  assert.equal(busySnapshot.observability, 'certain');
  assert.equal(busySnapshot.activeWorkCount, 1);

  const mockAdapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(root, {
    adapter: mockAdapter,
    inventory,
    allowShortCountdownForTests: true,
    tickMs: 5_000,
    drainPollMs: 5_000,
  });
  t.after(() => coordinator.dispose());

  const powerService = new PowerAndAlertsService(root, { drainCoordinator: coordinator });
  const handler = createPowerIpcHandler(powerService, {
    assertLegacyAllowed: () => {
      throw new Error(PACKAGED_POWER_SIMULATOR_ERROR);
    },
    confirmArm: async () => true,
  });

  // 1. Métodos heredados de simulador siguen bloqueados cuando isPackaged=true
  await assert.rejects(
    () => handler('armShutdown', { mode: 'normal', reason: 'Sim', activeWorkCount: 0 }),
    new RegExp(PACKAGED_POWER_SIMULATOR_ERROR),
  );

  // 2. Modo forzado sin acknowledgeForced=true queda rechazado incluso con initiator falso en carga IPC
  await assert.rejects(
    () =>
      handler('armDrainShutdown', {
        initiator: 'agent',
        mode: 'forced',
        reason: 'Sin confirmación',
        countdownSeconds: 15,
      }),
    err => err instanceof PowerE9Error && err.code === 'invalid-input',
  );

  // 3. Con acknowledgeForced=true, IPC fuerza initiator='user', identifica modo forzado y entra a draining
  const armed = (await handler('armDrainShutdown', {
    initiator: 'plugin',
    mode: 'forced',
    acknowledgeForced: true,
    reason: 'Cierre de jornada',
    countdownSeconds: 15,
  })) as ShutdownDrainSnapshot;
  assert.equal(armed.forcedModeActive, true);
  assert.equal(armed.intent?.initiator, 'user');
  assert.ok(armed.intent?.forcedWarning);
  assert.equal(armed.state, 'draining');

  // 4. Tray reflejada por suscripción cancela limpiamente la intención armada
  let cancelCallback: (() => Promise<void> | void) | undefined;
  let trayMenu: TrayMenuEntry[] = [];
  const trayCtrl = new DesktopTrayController({
    tray: {
      setToolTip() {},
      setMenu(entries) {
        trayMenu = entries;
      },
      onClick() {},
      destroy() {},
    },
    onShowWindow() {},
    onCancelShutdown: async () => {
      await handler('cancelDrainShutdown', 'Cancelado desde bandeja del sistema');
    },
    onQuit() {},
  });
  const unsub = coordinator.subscribe(snap => trayCtrl.updateShutdown(snap));
  trayCtrl.updateShutdown(armed);
  cancelCallback = trayMenu.find(item => item.id === 'cancel-shutdown')?.click;
  assert.ok(cancelCallback);
  cancelCallback();

  // Esperar un microtúnel para completar la cancelación asíncrona de bandeja
  await new Promise(resolve => setTimeout(resolve, 30));
  const afterCancel = (await handler('getDrainSnapshot', undefined)) as ShutdownDrainSnapshot;
  assert.equal(afterCancel.state, 'cancelled');
  assert.equal(afterCancel.forcedModeActive, false);
  assert.equal(mockAdapter.calls, 0);

  unsub();
  trayCtrl.destroy();

  // 5. Sin trabajo activo, el inventario confirma 0 activos
  activeDesktopAgents = false;
  const idleSnapshot = await inventory.collect();
  assert.equal(idleSnapshot.observability, 'certain');
  assert.equal(idleSnapshot.activeWorkCount, 0);

  // 6. Sin declarar que es la aplicación instalada, el adaptador falla cerrado
  const safeDefaultAdapter = createDesktopShutdownAdapter();
  await assert.rejects(
    () =>
      safeDefaultAdapter.executeShutdown({
        intentId: 'int-test',
        armSessionId: 'arm-test',
        mode: 'normal',
        delaySeconds: 30,
        reason: 'Prueba fail-closed',
        requestedAt: '2026-12-02T16:40:00.000Z',
      }),
    err => err instanceof PowerE9Error && err.code === 'real-shutdown-blocked',
  );
});

/** Raíz de Windows ficticia: si algo fallara, lo que se ejecutaría es un archivo vacío. */
function fakeSystemRoot(base: string): string {
  const systemRoot = join(base, 'win');
  mkdirSync(join(systemRoot, 'System32'), { recursive: true });
  writeFileSync(join(systemRoot, 'System32', 'shutdown.exe'), '');
  return systemRoot;
}

test('E9-3: la app instalada pide confirmación nativa y fuerza el apagado exactamente una vez', { skip: process.platform !== 'win32' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e93-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const systemRoot = fakeSystemRoot(root);
  const runs: Array<[string, string[]]> = [];
  const coordinator = new ShutdownCoordinator(root, {
    adapter: createDesktopShutdownAdapter({
      packaged: true,
      automated: false,
      env: { SystemRoot: systemRoot },
      execRunner: async (exe, args) => {
        runs.push([exe, args]);
        return { exitCode: 0, detail: 'sustituto de prueba' };
      },
    }),
    inventory: createDesktopWorkInventory({ getActiveDesktopWork: () => [] }),
  });
  t.after(() => coordinator.dispose());

  const asked: ShutdownConfirmationRequest[] = [];
  let answer: (accepted: boolean) => void = () => {};
  const handler = createPowerIpcHandler(new PowerAndAlertsService(root, { drainCoordinator: coordinator }), {
    assertLegacyAllowed: () => {},
    confirmArm: request => {
      asked.push(request);
      return new Promise(resolve => {
        answer = resolve;
      });
    },
  });
  const input = { mode: 'forced', acknowledgeForced: true, reason: 'Fin de jornada', countdownSeconds: 10 };

  // Sin confirmar no se arma nada, y no se acumulan diálogos.
  const declined = handler('armDrainShutdown', input);
  await assert.rejects(
    handler('armDrainShutdown', input),
    err => err instanceof PowerE9Error && err.code === 'invalid-transition',
  );
  answer(false);
  await assert.rejects(declined, err => err instanceof PowerE9Error && err.code === 'power-control-denied');
  assert.equal(coordinator.getSnapshot().state, 'disabled');
  assert.deepEqual(asked, [{ mode: 'forced', countdownSeconds: 10 }]);

  // Confirmado: cuenta regresiva completa y un único apagado forzado. El coordinador no admite un
  // reloj inyectado con el adaptador real, así que se adelantan los temporizadores del proceso.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const armed = handler('armDrainShutdown', input);
  answer(true);
  await armed;
  assert.equal(coordinator.getSnapshot().state, 'countdown');
  for (let second = 1; second <= 10; second++) {
    assert.deepEqual(runs, [], `se adelantó en el segundo ${second}`);
    t.mock.timers.tick(1_000);
    await coordinator.settle();
  }
  const done = coordinator.getSnapshot();
  assert.equal(done.state, 'executed', done.failureReason ?? done.blockedReason ?? '');
  assert.equal(done.executionCountForCurrentIntent, 1);
  assert.deepEqual(runs, [[join(systemRoot, 'System32', 'shutdown.exe'), ['/s', '/f', '/t', '0']]]);
});

test('E9-3: con un apagado en curso no se abre otro diálogo y el primero sigue cancelable', { skip: process.platform !== 'win32' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e93-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let runs = 0;
  let asked = 0;
  const coordinator = new ShutdownCoordinator(root, {
    adapter: createDesktopShutdownAdapter({
      packaged: true,
      automated: false,
      env: { SystemRoot: fakeSystemRoot(root) },
      execRunner: async () => {
        runs += 1;
        return { exitCode: 0, detail: 'sustituto de prueba' };
      },
    }),
    inventory: createDesktopWorkInventory({ getActiveDesktopWork: () => [] }),
  });
  t.after(() => coordinator.dispose());
  const handler = createPowerIpcHandler(new PowerAndAlertsService(root, { drainCoordinator: coordinator }), {
    assertLegacyAllowed: () => {},
    confirmArm: async () => {
      asked += 1;
      return true;
    },
  });
  const input = { mode: 'forced', acknowledgeForced: true, reason: 'Fin de jornada', countdownSeconds: 10 };

  t.mock.timers.enable({ apis: ['setTimeout'] });
  await handler('armDrainShutdown', input);
  assert.equal(coordinator.getSnapshot().state, 'countdown');
  const intentId = coordinator.getSnapshot().intent?.id;

  // El diálogo es modal: si se abriera, taparía «Cancelar» mientras corre la cuenta regresiva.
  await assert.rejects(
    handler('armDrainShutdown', input),
    err => err instanceof PowerE9Error && err.code === 'invalid-transition',
  );
  assert.equal(asked, 1);
  assert.equal(coordinator.getSnapshot().state, 'countdown');
  assert.equal(coordinator.getSnapshot().intent?.id, intentId);

  await handler('cancelDrainShutdown', 'Cancelado por el usuario');
  for (let second = 0; second < 20; second++) {
    t.mock.timers.tick(1_000);
    await coordinator.settle();
  }
  assert.equal(coordinator.getSnapshot().state, 'cancelled');
  assert.equal(runs, 0);
});

test('E9-3: ni el desarrollo, ni una app automatizada, ni el veto por entorno pueden apagar el equipo', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e93-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const SystemRoot = fakeSystemRoot(root);
  let runs = 0;
  const execRunner = async () => {
    runs += 1;
    return { exitCode: 0, detail: 'nunca' };
  };
  for (const host of [
    { packaged: false, automated: false, env: { SystemRoot } },
    { packaged: false, automated: false, env: { SystemRoot, ARCONTE_ALLOW_PHYSICAL_SHUTDOWN: '1' } },
    { packaged: true, automated: true, env: { SystemRoot } },
    { packaged: true, automated: false, env: { SystemRoot, ARCONTE_ALLOW_PHYSICAL_SHUTDOWN: '0' } },
  ]) {
    await assert.rejects(
      () => createDesktopShutdownAdapter({ ...host, execRunner }).executeShutdown({
        intentId: 'i', armSessionId: 'a', mode: 'forced', delaySeconds: 0, reason: 'x', requestedAt: '2026-12-10T12:00:00.000Z',
      }),
      err => err instanceof PowerE9Error && err.code === 'real-shutdown-blocked',
    );
  }
  assert.equal(runs, 0);

  assert.equal(isAutomatedLaunch(() => false), false);
  assert.equal(isAutomatedLaunch(name => name === 'remote-debugging-port'), true);
  assert.equal(isAutomatedLaunch(name => name === 'inspect'), true);
});

test('E9-3: el diálogo nativo cancela por omisión y el arranque lo conecta con la aplicación instalada', () => {
  const forced = shutdownConfirmationDialog({ mode: 'forced', countdownSeconds: 45 });
  assert.equal(forced.defaultId, 0);
  assert.equal(forced.cancelId, 0);
  assert.equal(forced.buttons?.[0], 'Cancelar');
  assert.match(forced.detail ?? '', /45 segundos/);
  assert.match(forced.detail ?? '', /a la fuerza/);
  assert.match(forced.detail ?? '', /no ve ni espera el trabajo de otras aplicaciones/);
  assert.doesNotMatch(shutdownConfirmationDialog({ mode: 'normal', countdownSeconds: 45 }).detail ?? '', /a la fuerza/);

  const main = (name: string) => readFileSync(new URL(`../../apps/desktop/src/main/${name}`, import.meta.url), 'utf8');
  assert.match(main('index.ts'), /shutdownAdapter: createDesktopShutdownAdapter\(\{\s*packaged: app\.isPackaged,\s*automated: isAutomatedLaunch\(/);
  assert.match(main('index.ts'), /authorizeShutdown: async request => \{[^}]*\}[^}]*/);
  assert.match(main('governance.ts'), /registerPower\(assertSender, power, undefined, deps\.authorizeShutdown\)/);
});
