import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  PowerE9Error,
  type WorkInventoryCollector,
  type WorkInventoryItem,
} from '../../packages/contracts/src/power-e9.ts';
import { runStatuses, type Run, type WorkScope } from '../../packages/contracts/src/task.ts';
import { workQueueStatuses, type WorkQueueItem } from '../../packages/contracts/src/work-queue.ts';
import {
  AuthenticatedEventQueue,
} from '../../packages/core/src/authenticated-event-queue.ts';
import {
  MockShutdownAdapter,
  WindowsShutdownAdapter,
} from '../../packages/core/src/power-adapters.ts';
import { PowerAndAlertsService } from '../../packages/core/src/power-service.ts';
import { DesktopTrayController, type TrayMenuEntry } from '../../apps/desktop/src/main/tray-controller.ts';
import {
  CompositeWorkInventory,
  createTaskRunsCollector,
  createWorkInventoryCollector,
  createWorkQueueCollector,
  ShutdownCoordinator,
  type ShutdownScheduler,
} from '../../packages/core/src/shutdown-coordinator.ts';

function makeWorkspace(t: TestContext) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-e9-drain-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  mkdirSync(dataRoot, { recursive: true });
  return { base, dataRoot };
}

function makeManualScheduler(): ShutdownScheduler & {
  pendingCount(): number;
  flushNext(): void;
} {
  let seq = 1;
  const tasks = new Map<number, () => void>();
  return {
    setTimeout(cb) {
      const id = seq++;
      tasks.set(id, cb);
      return id;
    },
    clearTimeout(handle) {
      tasks.delete(handle as number);
    },
    pendingCount() {
      return tasks.size;
    },
    flushNext() {
      const next = tasks.entries().next();
      if (next.done) return;
      const [id, cb] = next.value;
      tasks.delete(id);
      cb();
    },
  };
}

// Las pruebas rotuladas «§18.4 obligatoria» llevan el texto literal de la lista de la especificación.
// El resto cubre garantías propias del coordinador y de la cola.

// Admisión por fases (§18.2 y §18.3): lo programado se suspende al armar; el cierre total llega en finalizing.
test('E9 · admisión: arm() suspende lo programado de forma síncrona y finalizing cierra todo; cancelar la reabre', async t => {
  const w = makeWorkspace(t);
  let releaseCollector!: () => void;
  const barrier = new Promise<void>(r => { releaseCollector = r; });

  const inventory = new CompositeWorkInventory([
    createWorkInventoryCollector('slow', async () => {
      await barrier;
      return { items: [] };
    }),
  ]);
  const adapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory,
    defaultCountdownSeconds: 60,
    tickMs: 5,
  });
  t.after(() => coordinator.dispose());

  const power = new PowerAndAlertsService(w.dataRoot, { drainCoordinator: coordinator });
  assert.equal(power.isAdmissionOpen('user'), true);
  assert.equal(power.isAdmissionOpen('scheduled'), true);
  // La clase es obligatoria: no hay un valor por omisión permisivo.
  assert.throws(() => (power.isAdmissionOpen as () => boolean)(), err => err instanceof PowerE9Error && err.code === 'invalid-input');
  assert.throws(() => coordinator.assertAdmission('una tarea' as never), err => err instanceof PowerE9Error && err.code === 'invalid-input');
  assert.equal(coordinator.getSnapshot().policy, 'standard');

  const armPromise = power.armDrainShutdown({ initiator: 'user', mode: 'normal', reason: 'Mantenimiento programado' });
  // En el mismo tick, antes de que responda el inventario: lo programado ya está suspendido.
  assert.equal(coordinator.getAdmissionPhase(), 'draining');
  assert.equal(power.isAdmissionOpen('scheduled'), false);
  assert.throws(
    () => coordinator.assertAdmission({ kind: 'scheduled', what: 'una tarea programada' }),
    err => err instanceof PowerE9Error && err.code === 'admission-closed' && /una tarea programada/.test(err.message),
  );
  // Los descendientes del trabajo en curso y el trabajo del usuario siguen entrando mientras se drena.
  assert.equal(power.isAdmissionOpen('descendant'), true);
  assert.equal(power.isAdmissionOpen('user'), true);
  assert.throws(
    () => coordinator.assertAdmission({ kind: 'otra' } as never),
    err => err instanceof PowerE9Error && err.code === 'invalid-input',
  );

  releaseCollector();
  const snap = await armPromise;
  assert.equal(snap.state, 'countdown');
  assert.equal(snap.intent?.countdownTotalSeconds, 60);
  assert.equal(snap.intent?.initiator, 'user');
  // Desde finalizing no entra nada.
  assert.equal(snap.admission, 'closed');
  assert.equal(snap.admissionOpen, false);
  assert.equal(power.isAdmissionOpen('descendant'), false);
  // (Un derivado pedido aquí bloquea el apagado; lo cubre su propia prueba.)
  for (const kind of ['user', 'scheduled'] as const) {
    assert.equal(power.isAdmissionOpen(kind), false);
    assert.throws(
      () => coordinator.admit({ kind }),
      err => err instanceof PowerE9Error && err.code === 'admission-closed',
    );
  }

  await power.cancelDrainShutdown('Liberar prueba');
  assert.equal(coordinator.getAdmissionPhase(), 'open');
  assert.equal(power.isAdmissionOpen('scheduled'), true);
  assert.equal(adapter.calls, 0);
});

test('E9 §18.4 obligatoria · el mock recibe exactamente una solicitud al finalizar todas las condiciones', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const inventory = new CompositeWorkInventory([
    createWorkInventoryCollector('clean', async () => ({ items: [] })),
  ]);
  const adapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory,
    scheduler,
    defaultCountdownSeconds: 2,
    allowShortCountdownForTests: true,
  });
  t.after(() => coordinator.dispose());

  const armed = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Fin de jornada' });
  assert.equal(armed.state, 'countdown');
  assert.equal(armed.intent?.countdownRemainingSeconds, 2);
  assert.equal(adapter.calls, 0);

  scheduler.flushNext(); // -> remaining 1
  assert.equal(coordinator.getSnapshot().intent?.countdownRemainingSeconds, 1);
  scheduler.flushNext(); // -> remaining 0 -> finish -> execute
  await coordinator.settle();

  const finalSnap = coordinator.getSnapshot();
  assert.equal(finalSnap.state, 'executed');
  assert.equal(finalSnap.executionCountForCurrentIntent, 1);
  assert.equal(finalSnap.executionReceipt?.adapterId, 'mock-shutdown');
  assert.equal(adapter.calls, 1);
  assert.equal(adapter.requests[0]!.mode, 'normal');
  assert.equal(adapter.requests[0]!.intentId, finalSnap.intent!.id);
});

test('E9 §18.4 obligatoria · cancelar la cuenta regresiva impide invocar el adaptador', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const inventory = new CompositeWorkInventory([
    createWorkInventoryCollector('clean', async () => ({ items: [] })),
  ]);
  const adapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory,
    scheduler,
    defaultCountdownSeconds: 3,
    allowShortCountdownForTests: true,
  });
  t.after(() => coordinator.dispose());

  await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Apagado cancelable' });
  scheduler.flushNext(); // 3 -> 2
  assert.equal(coordinator.getSnapshot().intent?.countdownRemainingSeconds, 2);

  const cancelled = await coordinator.cancel('Usuario necesita continuar trabajando');
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.admissionOpen, true);
  assert.equal(cancelled.cancelReason, 'Usuario necesita continuar trabajando');
  assert.equal(scheduler.pendingCount(), 0);

  // Aunque se intente vaciar scheduler, no ejecuta nada.
  scheduler.flushNext();
  await coordinator.settle();
  assert.equal(adapter.calls, 0);
});

test('E9 · trabajo activo identificado mantiene el estado draining hasta quedar en 0 y entonces avanza', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  let items: WorkInventoryItem[] = [
    { id: 'run-1', source: 'agent-run', title: 'Tarea activa', state: 'running', blocking: true },
  ];
  const inventory = new CompositeWorkInventory([
    createWorkInventoryCollector('jobs', async () => ({ items })),
  ]);
  const adapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory,
    scheduler,
    defaultCountdownSeconds: 1, allowShortCountdownForTests: true,
  });
  t.after(() => coordinator.dispose());

  const first = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Esperar trabajo activo' });
  assert.equal(first.state, 'draining');
  assert.equal(first.admission, 'draining');
  assert.equal(adapter.calls, 0);

  // Al drenar el trabajo y refrescar (vía poll o refresh()), pasa a countdown y luego ejecuta 1 vez.
  items = [];
  scheduler.flushNext(); // trigger poll
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, 'countdown');
  assert.equal(coordinator.getSnapshot().admission, 'closed');

  scheduler.flushNext(); // tick 1 -> 0 -> execute
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, 'executed');
  assert.equal(adapter.calls, 1);
});

test('E9 §18.4 obligatoria · un proceso externo incierto produce blocked (modo normal) y reabre la admisión', async t => {
  const w = makeWorkspace(t);
  const adapter = new MockShutdownAdapter();

  const failingCollector = new CompositeWorkInventory([
    createWorkInventoryCollector('broken', async () => {
      throw new Error('Adaptador externo no responde');
    }),
  ]);
  const coord1 = new ShutdownCoordinator(w.dataRoot, { adapter, inventory: failingCollector });
  t.after(() => coord1.dispose());
  const blocked1 = await coord1.arm({ initiator: 'user', mode: 'normal', reason: 'Prueba fallo de observabilidad' });
  assert.equal(blocked1.state, 'blocked');
  assert.equal(blocked1.admissionOpen, true);
  assert.match(blocked1.blockedReason ?? '', /Observabilidad incierta/i);
  assert.equal(adapter.calls, 0);

  const unidentifiedInventory = new CompositeWorkInventory([
    createWorkInventoryCollector('unknown', async () => ({ items: [], unidentifiedCount: 2 })),
  ]);
  const coord2 = new ShutdownCoordinator(w.dataRoot, { adapter, inventory: unidentifiedInventory });
  t.after(() => coord2.dispose());
  const blocked2 = await coord2.arm({ initiator: 'user', mode: 'normal', reason: 'Prueba trabajo no identificado' });
  assert.equal(blocked2.state, 'blocked');
  assert.match(blocked2.blockedReason ?? '', /trabajo no identificado/i);
  assert.equal(adapter.calls, 0);
});

test('E9 §18.4 obligatoria · reiniciar no rearma el apagado: la intención previa queda como historial', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const inventory = new CompositeWorkInventory([
    createWorkInventoryCollector('clean', async () => ({ items: [] })),
  ]);
  const adapter = new MockShutdownAdapter();

  const coord1 = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory,
    scheduler,
    defaultCountdownSeconds: 30,
  });
  const armed = await coord1.arm({ initiator: 'user', mode: 'normal', reason: 'Reinicio abrupto antes de apagar' });
  assert.equal(armed.state, 'countdown');
  const armedId = armed.intent!.id;
  coord1.dispose();

  const coord2 = new ShutdownCoordinator(w.dataRoot, { adapter, inventory, scheduler });
  t.after(() => coord2.dispose());
  const restored = coord2.getSnapshot();
  assert.equal(restored.state, 'disabled');
  assert.equal(restored.intent, null);
  assert.equal(restored.admissionOpen, true);
  assert.equal(restored.history.length, 1);
  assert.equal(restored.history[0]!.intentId, armedId);
  assert.equal(restored.history[0]!.previousState, 'countdown');
  assert.equal(restored.history[0]!.restoredAs, 'restored-as-history');
  assert.equal(adapter.calls, 0);
});

// Modo forzado (§18.1 y §18.3): exige reconocimiento explícito, se identifica al armarlo y no depende de la
// política. No omite el inventario (§18.2): espera al trabajo conocido y solo entonces pide /f al adaptador.
test('E9 · modo forzado: requiere reconocimiento, lo admiten las dos políticas y espera al trabajo conocido', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const running: WorkInventoryItem[] = [
    { id: 'j1', source: 'task', title: 'Pendiente', state: 'running', blocking: true },
  ];
  let busy = true;
  const inventory = new CompositeWorkInventory([
    createWorkInventoryCollector('busy', async () => ({ items: busy ? running : [] }), { reportsOutcomes: true }),
  ]);
  const adapter = new MockShutdownAdapter();

  // La política estricta no prohíbe el modo forzado: nada en §18 lo dice.
  const strictDir = join(w.base, 'forzado-estricta');
  mkdirSync(strictDir, { recursive: true });
  const strictCoord = new ShutdownCoordinator(strictDir, { adapter, inventory, policy: 'strict', scheduler: makeManualScheduler() });
  t.after(() => strictCoord.dispose());
  const strictForced = await strictCoord.arm({ initiator: 'user', mode: 'forced', reason: 'Emergencia', acknowledgeForced: true });
  assert.equal(strictForced.state, 'draining');
  assert.equal(strictForced.intent?.policy, 'strict');
  assert.equal(strictForced.forcedModeActive, true);
  await strictCoord.cancel('Fin del caso');

  const stdCoord = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory,
    policy: 'standard',
    scheduler,
    defaultCountdownSeconds: 0, allowShortCountdownForTests: true,
  });
  t.after(() => stdCoord.dispose());
  await assert.rejects(
    () => stdCoord.arm({ initiator: 'user', mode: 'forced', reason: 'Sin reconocer' }),
    err => err instanceof PowerE9Error && err.code === 'invalid-input',
  );

  const forced = await stdCoord.arm({
    initiator: 'user',
    mode: 'forced',
    reason: 'Urgencia explícita',
    acknowledgeForced: true,
    countdownSeconds: 0,
  });
  await stdCoord.settle();
  assert.equal(forced.intent?.mode, 'forced');
  assert.equal(forced.forcedModeActive, true);
  assert.match(forced.intent?.forcedWarning ?? '', /MODO FORZADO/i);
  // Con trabajo en curso el modo forzado se queda drenando: no llama al adaptador.
  assert.equal(forced.state, 'draining');
  assert.equal(stdCoord.getSnapshot().state, 'draining');
  assert.equal(adapter.calls, 0);

  // Al terminar el trabajo conocido, el sondeo avanza y el adaptador recibe una sola solicitud forzada.
  busy = false;
  scheduler.flushNext();
  await stdCoord.settle();
  assert.equal(stdCoord.getSnapshot().state, 'executed');
  assert.equal(adapter.calls, 1);
  assert.equal(adapter.requests[0]!.mode, 'forced');
});

/** Arma con cuenta regresiva 0 y la política pedida al armar; devuelve el estado tras asentarse. */
async function armWithPolicy(
  t: TestContext,
  base: string,
  name: string,
  items: WorkInventoryItem[],
  policy: 'standard' | 'strict' | undefined,
) {
  const dataRoot = join(base, name);
  mkdirSync(dataRoot, { recursive: true });
  const adapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([createWorkInventoryCollector('resultados', async () => ({ items }), { reportsOutcomes: true })]),
    scheduler: makeManualScheduler(),
    defaultCountdownSeconds: 0, allowShortCountdownForTests: true,
  });
  t.after(() => coordinator.dispose());
  await coordinator.arm({ initiator: 'user', mode: 'normal', reason: `Prueba ${name}`, ...(policy ? { policy } : {}) });
  await coordinator.settle();
  return { adapter, final: coordinator.getSnapshot() };
}

test('E9 §18.4 obligatoria · un error terminal con informe guardado y sin trabajo pendiente permite terminar bajo la política inicial; la estricta lo bloquea', async t => {
  const w = makeWorkspace(t);
  const failedWithReport: WorkInventoryItem = {
    id: 'qa-1', source: 'task', title: 'QA del entregable', state: 'failed', blocking: false,
    outcome: 'failed', required: true, reportSaved: true,
  };

  // Política inicial («cuando todo haya terminado de trabajar»): es la predeterminada.
  const initial = await armWithPolicy(t, w.base, 'inicial', [failedWithReport], undefined);
  assert.equal(initial.final.policy, 'standard');
  assert.equal(initial.final.state, 'executed');
  assert.equal(initial.final.inventory?.activeWorkCount, 0);
  assert.equal(initial.adapter.calls, 1);

  // Política estricta («solo si los resultados requeridos fueron satisfactorios»), elegida al armar.
  const strict = await armWithPolicy(t, w.base, 'estricta', [failedWithReport], 'strict');
  assert.equal(strict.final.policy, 'strict');
  assert.equal(strict.final.state, 'blocked');
  assert.match(strict.final.blockedReason ?? '', /Política estricta/);
  assert.match(strict.final.blockedReason ?? '', /QA del entregable \(failed\)/);
  assert.equal(strict.final.admission, 'open');
  assert.equal(strict.adapter.calls, 0);

  // flaky, inconclusive y cancelled tampoco son satisfactorios para la estricta; la inicial los da por terminados.
  for (const outcome of ['flaky', 'inconclusive', 'cancelled'] as const) {
    const item: WorkInventoryItem = { ...failedWithReport, id: `r-${outcome}`, state: outcome, outcome };
    assert.equal((await armWithPolicy(t, w.base, `inicial-${outcome}`, [item], 'standard')).final.state, 'executed');
    assert.equal((await armWithPolicy(t, w.base, `estricta-${outcome}`, [item], 'strict')).final.state, 'blocked');
  }

  // Con el informe sin guardar todavía quedan acciones: retiene el apagado con las dos políticas.
  const unsaved: WorkInventoryItem = { ...failedWithReport, id: 'qa-2', reportSaved: false };
  for (const policy of ['standard', 'strict'] as const) {
    const pending = await armWithPolicy(t, w.base, `sin-informe-${policy}`, [unsaved], policy);
    assert.equal(pending.final.state, 'draining');
    assert.equal(pending.adapter.calls, 0);
  }
  // Sin `reportSaved` declarado se asume que no está guardado.
  const { reportSaved: _omitted, ...undeclared } = failedWithReport;
  assert.equal((await armWithPolicy(t, w.base, 'sin-declarar', [{ ...undeclared, id: 'qa-3' }], 'standard')).final.state, 'draining');

  // La estricta solo mira lo requerido, y un resultado satisfactorio no bloquea.
  const optionalFailed: WorkInventoryItem = { ...failedWithReport, id: 'qa-4', required: false };
  const passed: WorkInventoryItem = { ...failedWithReport, id: 'qa-5', state: 'succeeded', outcome: 'passed' };
  const strictOk = await armWithPolicy(t, w.base, 'estricta-ok', [optionalFailed, passed], 'strict');
  assert.equal(strictOk.final.state, 'executed');
  assert.equal(strictOk.adapter.calls, 1);

  // Un resultado con un valor de `outcome` desconocido no se interpreta: cuenta como trabajo no identificado.
  const bogus = { ...failedWithReport, id: 'qa-6', outcome: 'aprobado-a-medias' } as unknown as WorkInventoryItem;
  const unknown = await armWithPolicy(t, w.base, 'resultado-desconocido', [bogus], 'standard');
  assert.equal(unknown.final.state, 'blocked');
  assert.match(unknown.final.blockedReason ?? '', /trabajo no identificado/i);
});

test('E9 · lo no bloqueante (conversación inactiva, servicio de apoyo) no retiene el apagado con ninguna política', async t => {
  const w = makeWorkspace(t);
  const idle: WorkInventoryItem[] = [
    { id: 'chat-1', source: 'external-session', title: 'Conversación abierta e inactiva', state: 'idle', blocking: false },
    { id: 'dev-1', source: 'custom', title: 'Dev server', state: 'running', blocking: false },
  ];
  for (const policy of ['standard', 'strict'] as const) {
    const result = await armWithPolicy(t, w.base, `apoyo-${policy}`, idle, policy);
    assert.equal(result.final.state, 'executed');
    assert.equal(result.final.inventory?.items.length, 2);
    assert.equal(result.adapter.calls, 1);
  }
});

test('E9 · fallo del adaptador deja estado failed, motivo explícito y reabre admisión sin reintentar', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const inventory = new CompositeWorkInventory([
    createWorkInventoryCollector('clean', async () => ({ items: [] })),
  ]);
  const adapter = new MockShutdownAdapter({ failWith: 'Error simulado en adaptador Windows' });
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory,
    scheduler,
    defaultCountdownSeconds: 0, allowShortCountdownForTests: true,
  });
  t.after(() => coordinator.dispose());

  await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Probar error de adaptador' });
  await coordinator.settle();
  const snap = coordinator.getSnapshot();
  assert.equal(snap.state, 'failed');
  assert.equal(snap.admissionOpen, true);
  assert.match(snap.failureReason ?? '', /Error simulado en adaptador Windows/);
  assert.equal(adapter.calls, 1);
});

// Doble cerrojo fail-closed de WindowsShutdownAdapter.
test('E9 §18.4 obligatoria · las suites normales jamás llaman al apagado real: el adaptador de Windows lo bloquea por defecto', async t => {
  const w = makeWorkspace(t);
  let runnerCalls = 0;
  const safeReq = {
    intentId: 'drain-test',
    armSessionId: 'session-test',
    mode: 'normal' as const,
    delaySeconds: 0,
    reason: 'Prueba de cerrojo',
    requestedAt: new Date().toISOString(),
  };

  const defaultAdapter = new WindowsShutdownAdapter({
    serverAuthorized: true,
    env: { ARCONTE_ALLOW_PHYSICAL_SHUTDOWN: '1' },
    execRunner: async () => { runnerCalls++; return { exitCode: 0, detail: 'nunca' }; },
  });
  await assert.rejects(
    () => defaultAdapter.executeShutdown(safeReq),
    err => err instanceof PowerE9Error && err.code === 'real-shutdown-blocked',
  );

  const noEnvAdapter = new WindowsShutdownAdapter({
    allowRealSystemShutdown: true,
    serverAuthorized: true,
    env: {},
    execRunner: async () => { runnerCalls++; return { exitCode: 0, detail: 'nunca' }; },
  });
  await assert.rejects(
    () => noEnvAdapter.executeShutdown(safeReq),
    err => err instanceof PowerE9Error && err.code === 'real-shutdown-blocked',
  );

  // Inyectar un runner no autoriza nada: así se ocultó que la app instalada nunca podía apagar (E9-3).
  const unauthorizedAdapter = new WindowsShutdownAdapter({
    allowRealSystemShutdown: true,
    env: { ARCONTE_ALLOW_PHYSICAL_SHUTDOWN: '1' },
    execRunner: async () => { runnerCalls++; return { exitCode: 0, detail: 'nunca' }; },
  });
  await assert.rejects(
    () => unauthorizedAdapter.executeShutdown(safeReq),
    err => err instanceof PowerE9Error && err.code === 'real-shutdown-blocked',
  );
  assert.equal(runnerCalls, 0);

  // Con doble confirmación explícita e inyección de runner, construye los argumentos exactos sin shell.
  const winRoot = join(w.base, 'win');
  mkdirSync(join(winRoot, 'System32'), { recursive: true });
  writeFileSync(join(winRoot, 'System32', 'shutdown.exe'), '');
  const recordedArgs: string[][] = [];

  // Con todo autorizado y sin runner, una prueba tampoco llega al proceso (aquí sería un archivo vacío).
  const insideTests = new WindowsShutdownAdapter({
    allowRealSystemShutdown: true,
    serverAuthorized: true,
    env: { ARCONTE_ALLOW_PHYSICAL_SHUTDOWN: '1' },
    systemRoot: winRoot,
  });
  await assert.rejects(() => insideTests.executeShutdown(safeReq), /hay pruebas en ejecución/);

  const enabledAdapter = new WindowsShutdownAdapter({
    allowRealSystemShutdown: true,
    serverAuthorized: true,
    env: { ARCONTE_ALLOW_PHYSICAL_SHUTDOWN: '1' },
    systemRoot: winRoot,
    execRunner: async (_exe, args) => {
      recordedArgs.push(args);
      return { exitCode: 0, detail: 'Simulación de invocación verificada' };
    },
  });
  const receipt = await enabledAdapter.executeShutdown({ ...safeReq, mode: 'forced', delaySeconds: 15 });
  assert.equal(receipt.executed, true);
  assert.deepEqual(recordedArgs, [['/s', '/f', '/t', '15']]);
});

// Cola persistente de eventos con cursor, bloqueadas y anti-replay sin estado simulado (E9-6, §15).
test('E9 · AuthenticatedEventQueue persiste en disco, pagina por cursor y aplica anti-replay por nonce', async t => {
  const w = makeWorkspace(t);
  const queue = new AuthenticatedEventQueue(w.dataRoot);

  const e1 = queue.enqueue({
    projectId: 'proj-1',
    kind: 'summary',
    title: 'Resumen inicial',
    message: 'Todo compiló sin errores.',
    links: ['https://example.org/report'],
    provenance: 'e9-test',
  });
  const e2 = queue.enqueue({
    projectId: 'proj-1',
    kind: 'blocked',
    title: 'Permiso pendiente',
    message: 'Se requiere aprobación manual para red.',
    blocked: true,
    blockingReason: 'Permiso de red faltante',
    links: ['arconte://projects/proj-1'],
    provenance: 'e9-test',
  });

  assert.equal(e1.status, 'accessible');
  assert.equal(e2.cursor, 2);
  assert.ok(existsSync(queue.statePath));

  const reloaded = new AuthenticatedEventQueue(w.dataRoot);
  const pageFrom1 = reloaded.listSince(1);
  assert.equal(pageFrom1.events.length, 1);
  assert.equal(pageFrom1.events[0]!.id, e2.id);

  assert.equal(reloaded.listBlocked().length, 1);
  const consulted = reloaded.markConsulted(e2.id, 'nonce_abc_12345');
  assert.equal(consulted.status, 'consulted');

  assert.throws(
    () => reloaded.markConsulted(e2.id, 'nonce_abc_12345'),
    err => err instanceof PowerE9Error && err.code === 'invalid-transition',
  );

  const diskRaw = readFileSync(queue.statePath, 'utf8');
  assert.doesNotMatch(diskRaw, /delivered-simulated/);
});

test('E9 §15 · las tareas bloqueadas dejan de listarse al resolverse el bloqueo', async t => {
  const w = makeWorkspace(t);
  const queue = new AuthenticatedEventQueue(w.dataRoot);
  const power = new PowerAndAlertsService(w.dataRoot, { eventQueue: queue });
  const block = (title: string) =>
    queue.enqueue({ projectId: 'proj-1', kind: 'blocked', title, message: 'Hace falta una decisión.', blockingReason: title, provenance: 'e9-test' });
  const first = block('Permiso de red pendiente');
  const second = block('Revisión humana pendiente');
  const milestone = queue.enqueue({ projectId: 'proj-1', kind: 'milestone', title: 'Compilación lista', message: 'Sin errores.', provenance: 'e9-test' });
  assert.equal(first.resolvedAt, null);
  assert.equal(milestone.resolvedAt, null);
  assert.deepEqual(queue.listBlocked().map(event => event.id), [first.id, second.id]);
  assert.equal(queue.getSummary().blockedCount, 2);
  assert.equal(queue.getSummary().resolvedBlockedCount, 0);

  const readToken = AuthenticatedEventQueue.generateToken();
  const endpoint = await queue.startEndpoint({ tokens: [{ token: readToken, scopes: ['read:summary', 'read:blocked', 'read:feed'] }] });
  t.after(async () => { await endpoint.close(); });
  const get = async (path: string) => {
    const response = await fetch(`${endpoint.url}${path}`, { headers: { Authorization: `Bearer ${readToken}` } });
    assert.equal(response.status, 200);
    return response.json() as Promise<Record<string, any>>;
  };

  // Se resuelve desde el servicio; el endpoint solo lee y no ofrece ninguna ruta para resolver.
  const resolved = power.resolveBlockedEvent(first.id);
  assert.ok(resolved.resolvedAt);
  assert.equal(resolved.blocked, true);
  const post = await fetch(`${endpoint.url}/v1/events/${second.id}/resolved`, { method: 'POST', headers: { Authorization: `Bearer ${readToken}` } });
  assert.equal(post.status, 404);

  assert.deepEqual((await get('/v1/blocked')).events.map((event: { id: string }) => event.id), [second.id]);
  const summary = (await get('/v1/summary')).summary;
  assert.equal(summary.blockedCount, 1);
  assert.equal(summary.resolvedBlockedCount, 1);
  assert.equal(summary.totalEvents, 3);
  // El evento resuelto sigue en el historial y en las novedades, con su fecha de resolución.
  assert.deepEqual(queue.listBlocked({ includeResolved: true }).map(event => event.id), [first.id, second.id]);
  const feed = (await get('/v1/events?since=0')).events as Array<{ id: string; resolvedAt: string | null }>;
  assert.equal(feed.find(event => event.id === first.id)?.resolvedAt, resolved.resolvedAt);
  assert.equal(feed.find(event => event.id === second.id)?.resolvedAt, null);

  // Resolver dos veces no cambia la fecha; lo que no es un bloqueo o no existe se rechaza.
  assert.equal(queue.resolveBlocked(first.id).resolvedAt, resolved.resolvedAt);
  assert.throws(() => queue.resolveBlocked(milestone.id), err => err instanceof PowerE9Error && err.code === 'invalid-transition');
  assert.throws(() => queue.resolveBlocked('evt-inexistente'), err => err instanceof PowerE9Error && err.code === 'not-found');

  // Una cola guardada antes de existir `resolvedAt` se carga: sus bloqueos cuentan como no resueltos.
  const legacyRoot = join(w.base, 'cola-antigua');
  mkdirSync(join(legacyRoot, 'governance'), { recursive: true });
  const stored = JSON.parse(readFileSync(queue.statePath, 'utf8')) as { events: Array<Record<string, unknown>> };
  for (const event of stored.events) delete event.resolvedAt;
  writeFileSync(join(legacyRoot, 'governance', 'event-queue-v1.json'), JSON.stringify(stored));
  const legacy = new AuthenticatedEventQueue(legacyRoot);
  assert.deepEqual(legacy.listBlocked().map(event => event.id), [first.id, second.id]);
  assert.equal(legacy.resolveBlocked(second.id).blocked, true);
  assert.deepEqual(new AuthenticatedEventQueue(legacyRoot).listBlocked().map(event => event.id), [first.id]);
});

// Endpoint HTTP en 127.0.0.1 autenticado con Bearer y protección por alcance (E9-6, §15).
test('E9 · AuthenticatedEventQueueEndpoint sirve summary/blocked/events con token válido y rechaza 401/403', async t => {
  const w = makeWorkspace(t);
  const queue = new AuthenticatedEventQueue(w.dataRoot);
  const evt = queue.enqueue({
    projectId: 'proj-1',
    kind: 'blocked',
    title: 'Falta revisión',
    message: 'Bloqueo antes de exportar paquete.',
    blocked: true,
    blockingReason: 'Esperando revisión humana',
    links: ['arconte://projects/proj-1'],
    provenance: 'e9-endpoint',
  });

  const readToken = AuthenticatedEventQueue.generateToken();
  const fullToken = AuthenticatedEventQueue.generateToken();
  const endpoint = await queue.startEndpoint({
    tokens: [
      { token: readToken, scopes: ['read:summary', 'read:blocked', 'read:feed'] },
      { token: fullToken, scopes: ['read:summary', 'read:blocked', 'read:feed', 'ack:consulted'] },
    ],
  });
  t.after(async () => {
    await endpoint.close();
  });

  // Sin token -> 401
  const unauth = await fetch(`${endpoint.url}/v1/summary`);
  assert.equal(unauth.status, 401);

  // Token inválido -> 401
  const invalidCredential = 'token-incorrecto-1234567890abcdef';
  const wrongToken = await fetch(`${endpoint.url}/v1/summary`, {
    headers: { Authorization: ['Bearer', invalidCredential].join(' ') },
  });
  assert.equal(wrongToken.status, 401);

  // Token solo lectura en ACK -> 403
  const forbiddenAck = await fetch(`${endpoint.url}/v1/events/${evt.id}/consulted`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${readToken}`,
      'X-Arconte-Nonce': 'nonce_scope_test_1',
      'X-Arconte-Timestamp': String(Date.now()),
    },
  });
  assert.equal(forbiddenAck.status, 403);

  // Lectura autorizada: summary, blocked, feed desde cursor 0.
  const sumRes = await fetch(`${endpoint.url}/v1/summary`, {
    headers: { Authorization: `Bearer ${readToken}` },
  });
  assert.equal(sumRes.status, 200);
  const sumBody = (await sumRes.json()) as { summary: { totalEvents: number; blockedCount: number } };
  assert.equal(sumBody.summary.totalEvents, 1);
  assert.equal(sumBody.summary.blockedCount, 1);

  const feedRes = await fetch(`${endpoint.url}/v1/events?since=0`, {
    headers: { Authorization: `Bearer ${readToken}` },
  });
  assert.equal(feedRes.status, 200);
  const feedBody = (await feedRes.json()) as { events: Array<{ id: string }> };
  assert.equal(feedBody.events[0]!.id, evt.id);

  // ACK válido con fullToken -> 200; replay del mismo nonce -> 409.
  const ackHeaders = {
    Authorization: `Bearer ${fullToken}`,
    'X-Arconte-Nonce': 'nonce_ack_valid_001',
    'X-Arconte-Timestamp': String(Date.now()),
  };
  const ackRes = await fetch(`${endpoint.url}/v1/events/${evt.id}/consulted`, {
    method: 'POST',
    headers: ackHeaders,
  });
  assert.equal(ackRes.status, 200);
  const ackReplay = await fetch(`${endpoint.url}/v1/events/${evt.id}/consulted`, {
    method: 'POST',
    headers: ackHeaders,
  });
  assert.equal(ackReplay.status, 409);

  // P2-6: validar defensas adicionales del endpoint (Host -> 403, timestamp expirado -> 400, 404, 405).
  const badHostStatus = await new Promise<number>((resolveStatus, rejectStatus) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port: endpoint.port,
        path: '/v1/summary',
        method: 'GET',
        headers: {
          Authorization: `Bearer ${readToken}`,
          Host: 'evil.example',
        },
      },
      res => {
        res.resume();
        resolveStatus(res.statusCode ?? 0);
      },
    );
    req.once('error', rejectStatus);
    req.end();
  });
  assert.equal(badHostStatus, 403);

  const staleTimestamp = await fetch(`${endpoint.url}/v1/events/${evt.id}/consulted`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${fullToken}`,
      'X-Arconte-Nonce': 'nonce_expired_ts_001',
      'X-Arconte-Timestamp': String(Date.now() - 60 * 60_000),
    },
  });
  assert.equal(staleTimestamp.status, 400);

  const notFoundRoute = await fetch(`${endpoint.url}/v1/unknown`, {
    headers: { Authorization: `Bearer ${readToken}` },
  });
  assert.equal(notFoundRoute.status, 404);

  const methodNotAllowed = await fetch(`${endpoint.url}/v1/events`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${readToken}` },
  });
  assert.equal(methodNotAllowed.status, 405);
});

test('E9 · cancelación durante collect(), markNotified sin consulta previa, poda de nonces y PowerService con eventQueue', async t => {
  const w = makeWorkspace(t);

  // 1) Cancelar mientras finish() está esperando inventory.collect() detiene ejecución.
  //    Inventarios: 1.º al armar, 2.º en finalizing con la admisión cerrada, 3.º la comprobación final.
  let releaseFinalCollect!: () => void;
  let collectCount = 0;
  const finishBarrier = new Promise<void>(r => { releaseFinalCollect = r; });
  const scheduler = makeManualScheduler();
  const deferredInventory = new CompositeWorkInventory([
    createWorkInventoryCollector('deferred-finish', async () => {
      collectCount += 1;
      if (collectCount === 3) await finishBarrier;
      return { items: [] };
    }),
  ]);
  const adapter = new MockShutdownAdapter();
  const coord = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory: deferredInventory,
    scheduler,
    defaultCountdownSeconds: 1, allowShortCountdownForTests: true,
  });
  t.after(() => coord.dispose());

  await coord.arm({ initiator: 'user', mode: 'normal', reason: 'Cancelar en finish' });
  scheduler.flushNext(); // 1 -> 0, inicia finish() y queda esperando finishBarrier
  const cancelledInFlight = await coord.cancel('Cancelado mientras finalizaba inventario');
  releaseFinalCollect();
  await coord.settle();
  assert.equal(cancelledInFlight.state, 'cancelled');
  assert.equal(coord.getSnapshot().state, 'cancelled');
  assert.equal(coord.getSnapshot().admissionOpen, true);
  assert.equal(adapter.calls, 0);

  // 2) markNotified sin markConsulted previo conserva consultedAt = null (P2-4) y nonces caducan tras nonceRetentionMs (P2-5).
  let currentTimeMs = Date.UTC(2026, 11, 1, 12, 0, 0);
  const clockQueue = new AuthenticatedEventQueue(w.dataRoot, {
    now: () => new Date(currentTimeMs),
    nonceRetentionMs: 5_000,
  });
  const power = new PowerAndAlertsService(w.dataRoot, { eventQueue: clockQueue });
  const queued = power.enqueueEvent({
    projectId: 'proj-e9',
    kind: 'milestone',
    title: 'Cola real desde PowerAndAlertsService',
    message: 'Evento encolado sin simulación.',
    provenance: 'e9-p2-test',
  });
  assert.equal(queued.status, 'accessible');

  const notified = clockQueue.markNotified(queued.id);
  assert.equal(notified.status, 'notified');
  assert.equal(notified.consultedAt, null);
  assert.ok(notified.notifiedAt);

  const evt2 = clockQueue.enqueue({
    projectId: 'proj-e9',
    kind: 'summary',
    title: 'Segundo evento para prueba de poda',
    message: 'Prueba de expiración de nonce.',
    provenance: 'e9-p2-test',
  });
  clockQueue.markConsulted(evt2.id, 'nonce_expirable_001');
  assert.throws(
    () => clockQueue.markConsulted(evt2.id, 'nonce_expirable_001'),
    err => err instanceof PowerE9Error && err.code === 'invalid-transition',
  );
  currentTimeMs += 6_000;
  const afterExpiry = clockQueue.markConsulted(evt2.id, 'nonce_expirable_001');
  assert.equal(afterExpiry.status, 'consulted');
});

// ---------------------------------------------------------------------------
// Pruebas obligatorias de §18.4 que faltaban (auditoría del 1 de diciembre de 2026, P1-1 y P1-2).
// Se rotulan con el texto de la especificación, no con la numeración local de arriba.
// ---------------------------------------------------------------------------

/** Arma con política `standard` y cuenta regresiva 0: si nada retiene el apagado, termina en `executed`. */
async function armStandard(
  t: TestContext,
  base: string,
  name: string,
  collector: WorkInventoryCollector,
  mode: 'normal' | 'forced' = 'normal',
) {
  const dataRoot = join(base, name);
  mkdirSync(dataRoot, { recursive: true });
  const adapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([collector]),
    policy: 'standard',
    scheduler: makeManualScheduler(),
    defaultCountdownSeconds: 0, allowShortCountdownForTests: true,
  });
  t.after(() => coordinator.dispose());
  const armed = await coordinator.arm({
    initiator: 'user',
    mode,
    reason: `Prueba ${name}`,
    acknowledgeForced: mode === 'forced' ? true : undefined,
  });
  await coordinator.settle();
  return { adapter, armed, final: coordinator.getSnapshot() };
}

test('E9 §18.4 obligatoria · una espera de permiso, entrada o cuota impide el apagado también con política standard', async t => {
  const w = makeWorkspace(t);

  // Las listas salen de los contratos; se añade un estado inventado porque uno desconocido también bloquea.
  const finalRunStates: string[] = ['succeeded', 'failed', 'interrupted', 'cancelled'];
  const pendingRunStates: string[] = runStatuses.filter(status => !finalRunStates.includes(status));
  for (const waiting of ['waiting-input', 'waiting-approval', 'waiting-quota']) {
    assert.ok(pendingRunStates.includes(waiting), `el contrato debe conservar ${waiting}`);
  }
  const finalQueueStates: string[] = ['completed', 'failed', 'cancelled'];
  const pendingQueueStates: string[] = workQueueStatuses.filter(status => !finalQueueStates.includes(status));
  for (const waiting of ['waiting-permission', 'waiting-input', 'waiting-quota']) {
    assert.ok(pendingQueueStates.includes(waiting), `el contrato debe conservar ${waiting}`);
  }

  for (const status of [...pendingRunStates, 'estado-futuro']) {
    const tasks = {
      listPendingWork: () => [{ id: `run-${status}`, taskId: 'task-1', status }] as unknown as Run[],
    };
    const { adapter, final } = await armStandard(t, w.base, `run-${status}`, createTaskRunsCollector(tasks));
    assert.equal(final.state, 'draining', `una ejecución en ${status} debe retener el apagado`);
    assert.equal(final.inventory?.items[0]?.state, status);
    assert.equal(final.inventory?.items[0]?.blocking, true);
    assert.equal(adapter.calls, 0);
  }

  for (const status of [...pendingQueueStates, 'estado-futuro']) {
    const queue = {
      getSnapshot: async () => ({
        items: [{ id: `item-${status}`, title: 'Elemento de cola', status }] as unknown as WorkQueueItem[],
      }),
    };
    const { adapter, final } = await armStandard(t, w.base, `cola-${status}`, createWorkQueueCollector(queue));
    assert.equal(final.state, 'draining', `un elemento de cola en ${status} debe retener el apagado`);
    assert.equal(final.inventory?.items[0]?.blocking, true);
    assert.equal(adapter.calls, 0);
  }

  // Los estados terminales no son trabajo pendiente: no retienen el apagado.
  const finishedRuns = {
    listPendingWork: () =>
      finalRunStates.map((status, index) => ({
        id: `run-final-${index}`,
        taskId: 'task-1',
        status,
      })) as unknown as Run[],
  };
  const runsDone = await armStandard(t, w.base, 'run-terminales', createTaskRunsCollector(finishedRuns));
  assert.equal(runsDone.final.inventory?.activeWorkCount, 0);
  assert.equal(runsDone.final.state, 'executed');
  assert.equal(runsDone.adapter.calls, 1);

  const finishedQueue = {
    getSnapshot: async () => ({
      items: finalQueueStates.map((status, index) => ({
        id: `item-final-${index}`,
        title: 'Elemento terminado',
        status,
      })) as unknown as WorkQueueItem[],
    }),
  };
  const queueDone = await armStandard(t, w.base, 'cola-terminales', createWorkQueueCollector(finishedQueue));
  assert.equal(queueDone.final.inventory?.activeWorkCount, 0);
  assert.equal(queueDone.final.state, 'executed');
  assert.equal(queueDone.adapter.calls, 1);
});

test('E9 §18.4 obligatoria · trabajo activo conocido de otro proyecto bloquea también en modo forzado', async t => {
  const w = makeWorkspace(t);
  // El doble filtra por espacio de trabajo igual que `TaskService.listPendingWork`: si el colector
  // pidiera solo el proyecto seleccionado, la ejecución del otro cliente quedaría fuera del inventario.
  const runs = [{ id: 'run-cliente-b', taskId: 'task-b', status: 'running', workspaceId: 'cliente-b' }];
  const requestedScopes: WorkScope[] = [];
  const tasks = {
    listPendingWork: (scope: WorkScope) => {
      requestedScopes.push(scope);
      return runs.filter(
        run => scope.workspaceId === undefined || run.workspaceId === scope.workspaceId,
      ) as unknown as Run[];
    },
  };

  const { adapter, armed, final } = await armStandard(
    t,
    w.base,
    'forzado-otro-proyecto',
    createTaskRunsCollector(tasks),
    'forced',
  );
  assert.ok(requestedScopes.length > 0);
  assert.ok(
    requestedScopes.every(scope => scope.workspaceId === undefined),
    'el inventario de apagado nunca se limita a un espacio de trabajo',
  );
  assert.equal(armed.intent?.mode, 'forced');
  assert.equal(final.forcedModeActive, true);
  assert.equal(final.state, 'draining');
  assert.equal(final.inventory?.items[0]?.id, 'run-cliente-b');
  assert.equal(adapter.calls, 0);
});

test('E9 §18.3 · en modo forzado, trabajo nuevo u observabilidad perdida durante la cuenta regresiva impiden ejecutar', async t => {
  const w = makeWorkspace(t);
  const late: WorkInventoryItem[] = [
    { id: 'run-tardio', source: 'agent-run', title: 'Sesión hija iniciada durante la cuenta', state: 'running', blocking: true },
  ];

  for (const scenario of ['trabajo-nuevo', 'observabilidad-perdida'] as const) {
    const dataRoot = join(w.base, scenario);
    mkdirSync(dataRoot, { recursive: true });
    const scheduler = makeManualScheduler();
    const adapter = new MockShutdownAdapter();
    let changed = false;
    const coordinator = new ShutdownCoordinator(dataRoot, {
      adapter,
      inventory: new CompositeWorkInventory([
        createWorkInventoryCollector('cambia-en-la-cuenta', async () => {
          if (changed && scenario === 'observabilidad-perdida') throw new Error('Sesión externa dejó de responder');
          return { items: changed ? late : [] };
        }),
      ]),
      policy: 'standard',
      scheduler,
      defaultCountdownSeconds: 1, allowShortCountdownForTests: true,
    });
    t.after(() => coordinator.dispose());

    const armed = await coordinator.arm({ initiator: 'user', mode: 'forced', reason: `Prueba ${scenario}`, acknowledgeForced: true });
    assert.equal(armed.state, 'countdown');

    changed = true;
    scheduler.flushNext(); // 1 -> 0: comprobación final antes de pedir el apagado
    await coordinator.settle();
    const after = coordinator.getSnapshot();
    assert.equal(after.state, scenario === 'trabajo-nuevo' ? 'draining' : 'blocked');
    assert.equal(after.intent?.mode, 'forced');
    assert.equal(adapter.calls, 0);
  }
});

test('E9 §18.4 obligatoria · un proceso externo incierto produce blocked también en modo forzado', async t => {
  const w = makeWorkspace(t);

  const unobservable = createWorkInventoryCollector('sesion-externa', async () => {
    throw new Error('Sesión externa no observable');
  });
  const uncertain = await armStandard(t, w.base, 'forzado-incierto', unobservable, 'forced');
  assert.equal(uncertain.final.state, 'blocked');
  assert.equal(uncertain.final.admissionOpen, true);
  assert.match(uncertain.final.blockedReason ?? '', /Observabilidad incierta/i);
  assert.equal(uncertain.adapter.calls, 0);

  const unknownWork = createWorkInventoryCollector('sin-identificar', async () => ({ items: [], unidentifiedCount: 1 }));
  const unidentified = await armStandard(t, w.base, 'forzado-no-identificado', unknownWork, 'forced');
  assert.equal(unidentified.final.state, 'blocked');
  assert.equal(unidentified.final.admissionOpen, true);
  assert.match(unidentified.final.blockedReason ?? '', /trabajo no identificado/i);
  assert.equal(unidentified.adapter.calls, 0);
});

// ---------------------------------------------------------------------------
// Cierre de P2 del dictamen del 1 de diciembre de 2026: obligatorias de §18.4 que faltaban
// (sesiones hijas, carrera entre finalización y tarea nueva, guardado pendiente, plugins) y §18.3.
// ---------------------------------------------------------------------------

test('E9 §18.4 obligatoria · nuevas sesiones hijas se incorporan al alcance', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const adapter = new MockShutdownAdapter();
  const sessions = new Map<string, WorkInventoryItem>([
    ['madre', { id: 'madre', source: 'agent-run', title: 'Sesión madre', state: 'running', blocking: true }],
  ]);
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([
      createWorkInventoryCollector('sesiones', async () => ({ items: [...sessions.values()] })),
    ]),
    scheduler,
    defaultCountdownSeconds: 1, allowShortCountdownForTests: true,
  });
  t.after(() => coordinator.dispose());

  const armed = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Apagar al terminar' });
  assert.equal(armed.state, 'draining');
  assert.equal(armed.admission, 'draining');

  // La sesión madre lanza una hija mientras se drena: se admite. Una tarea programada, no.
  const ticket = coordinator.admit({ kind: 'descendant', parentId: 'madre', what: 'una sesión hija' });
  assert.equal(ticket.kind, 'descendant');
  assert.throws(
    () => coordinator.admit({ kind: 'scheduled' }),
    err => err instanceof PowerE9Error && err.code === 'admission-closed',
  );
  assert.equal(coordinator.getSnapshot().pendingAdmissions, 1);

  // La madre termina antes de que la hija figure en su servicio: la reserva sola retiene el apagado.
  sessions.delete('madre');
  await coordinator.refresh();
  assert.equal(coordinator.getSnapshot().state, 'draining');
  assert.equal(coordinator.getSnapshot().inventory?.activeWorkCount, 0);
  assert.equal(adapter.calls, 0);

  // La hija ya es visible para el inventario; al liberar la reserva se reinventaría sin esperar al sondeo.
  sessions.set('hija', { id: 'hija', source: 'agent-run', title: 'Sesión hija', state: 'running', blocking: true });
  ticket.release();
  ticket.release(); // liberar dos veces no tiene efecto
  await coordinator.settle();
  const withChild = coordinator.getSnapshot();
  assert.equal(withChild.state, 'draining');
  assert.equal(withChild.pendingAdmissions, 0);
  assert.deepEqual(withChild.inventory?.items.map(item => item.id), ['hija']);
  assert.equal(adapter.calls, 0);

  // Solo cuando la hija termina avanza, y el adaptador recibe una única solicitud.
  sessions.delete('hija');
  await coordinator.refresh();
  assert.equal(coordinator.getSnapshot().state, 'countdown');
  scheduler.flushNext(); // 1 -> 0
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, 'executed');
  assert.equal(adapter.calls, 1);
});

test('E9 §18.4 obligatoria · una finalización y una nueva tarea simultáneas no crean una carrera', async t => {
  const w = makeWorkspace(t);

  // Caso A, con reserva: la tarea se admite mientras el inventario que iba a cerrar está en vuelo
  // y su servicio todavía no la ha registrado.
  {
    const dataRoot = join(w.base, 'con-reserva');
    mkdirSync(dataRoot, { recursive: true });
    const scheduler = makeManualScheduler();
    const adapter = new MockShutdownAdapter();
    const tasks: WorkInventoryItem[] = [];
    const gates: Array<() => void> = [];
    let gated = true;
    const coordinator = new ShutdownCoordinator(dataRoot, {
      adapter,
      inventory: new CompositeWorkInventory([
        createWorkInventoryCollector('tareas', async () => {
          const seen = [...tasks]; // instantánea tomada antes de esperar, como un servicio real
          if (gated) await new Promise<void>(resolveGate => gates.push(resolveGate));
          return { items: seen };
        }),
      ]),
      scheduler,
      defaultCountdownSeconds: 1, allowShortCountdownForTests: true,
    });
    t.after(() => coordinator.dispose());
    const closedAdmissionInLateStates: boolean[] = [];
    coordinator.subscribe(snapshot => {
      if (['finalizing', 'countdown', 'executing', 'executed'].includes(snapshot.state)) {
        closedAdmissionInLateStates.push(snapshot.admission === 'closed');
      }
    });

    const armPromise = coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Carrera con reserva' });
    // El primer inventario (vacío) está en vuelo. Entra una tarea nueva del usuario.
    await new Promise<void>(resolveTick => setImmediate(resolveTick));
    assert.equal(gates.length, 1, 'el primer inventario está esperando');
    const ticket = coordinator.admit({ kind: 'user', what: 'una tarea nueva' });
    gates.shift()!();
    const afterArm = await armPromise;
    // El inventario vacío no basta para cerrar: la reserva retiene el apagado.
    assert.equal(afterArm.state, 'draining');
    assert.equal(afterArm.admission, 'draining');
    assert.equal(afterArm.pendingAdmissions, 1);
    assert.equal(adapter.calls, 0);

    // El servicio registra la tarea y libera la reserva: el siguiente inventario ya la ve.
    gated = false;
    tasks.push({ id: 'tarea-nueva', source: 'task', title: 'Tarea nueva', state: 'running', blocking: true });
    ticket.release();
    await coordinator.settle();
    assert.equal(coordinator.getSnapshot().state, 'draining');
    assert.deepEqual(coordinator.getSnapshot().inventory?.items.map(item => item.id), ['tarea-nueva']);

    tasks.length = 0;
    await coordinator.refresh();
    assert.equal(coordinator.getSnapshot().state, 'countdown');
    // Con la admisión cerrada ya no entra trabajo nuevo.
    assert.throws(() => coordinator.admit({ kind: 'user' }), err => err instanceof PowerE9Error && err.code === 'admission-closed');
    scheduler.flushNext();
    await coordinator.settle();
    assert.equal(coordinator.getSnapshot().state, 'executed');
    assert.equal(adapter.calls, 1);
    // En ningún momento hubo un estado posterior a draining con la admisión sin cerrar.
    assert.ok(closedAdmissionInLateStates.length >= 3);
    assert.ok(closedAdmissionInLateStates.every(Boolean));
  }

  // Caso B, sin reserva: `assertAdmission` durante el inventario invalida ese inventario; el
  // coordinador vuelve a inventariar antes de cerrar y ve la tarea.
  {
    const dataRoot = join(w.base, 'sin-reserva');
    mkdirSync(dataRoot, { recursive: true });
    const scheduler = makeManualScheduler();
    const adapter = new MockShutdownAdapter();
    const tasks: WorkInventoryItem[] = [];
    let collects = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>(resolveGate => { releaseFirst = resolveGate; });
    const coordinator = new ShutdownCoordinator(dataRoot, {
      adapter,
      inventory: new CompositeWorkInventory([
        createWorkInventoryCollector('tareas', async () => {
          collects += 1;
          const seen = [...tasks];
          if (collects === 1) await firstGate;
          return { items: seen };
        }),
      ]),
      scheduler,
      defaultCountdownSeconds: 1, allowShortCountdownForTests: true,
    });
    t.after(() => coordinator.dispose());

    const seenStates: string[] = [];
    const seenAdmissions: string[] = [];
    coordinator.subscribe(snapshot => { seenStates.push(snapshot.state); seenAdmissions.push(snapshot.admission); });

    const armPromise = coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Carrera sin reserva' });
    await new Promise<void>(resolveTick => setImmediate(resolveTick));
    assert.equal(collects, 1, 'el primer inventario está esperando');
    coordinator.assertAdmission({ kind: 'user', what: 'una tarea nueva' });
    tasks.push({ id: 'tarea-sincrona', source: 'task', title: 'Tarea registrada en el mismo tick', state: 'running', blocking: true });
    releaseFirst();
    const afterArm = await armPromise;
    assert.equal(collects, 2, 'el inventario viejo no se usa para cerrar: se toma otro');
    assert.equal(afterArm.state, 'draining');
    assert.deepEqual(afterArm.inventory?.items.map(item => item.id), ['tarea-sincrona']);
    assert.equal(adapter.calls, 0);
    // Lo que distingue «no cerró con el inventario viejo» de «cerró y lo deshizo»: nunca pasó por
    // finalizing ni cerró la admisión.
    assert.ok(!seenStates.includes('finalizing'), `estados: ${seenStates.join(',')}`);
    assert.ok(!seenAdmissions.includes('closed'));
  }

  // Caso C: una reserva que nadie libera y caduca con el apagado en curso es trabajo admitido que
  // nunca se pudo observar: bloquea e indica por qué (§18.2). No se olvida en silencio.
  {
    const dataRoot = join(w.base, 'reserva-caducada');
    mkdirSync(dataRoot, { recursive: true });
    let nowMs = Date.UTC(2026, 11, 1, 12, 0, 0);
    const adapter = new MockShutdownAdapter();
    const coordinator = new ShutdownCoordinator(dataRoot, {
      adapter,
      inventory: new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]),
      scheduler: makeManualScheduler(),
      now: () => new Date(nowMs),
      admissionTicketTtlMs: 30_000,
      defaultCountdownSeconds: 30,
    });
    t.after(() => coordinator.dispose());
    // Sin apagado en curso, una reserva vieja que caduca se descarta sin efecto.
    coordinator.admit({ kind: 'user', what: 'una tarea de hace un rato' });
    nowMs += 30_001;
    assert.equal(coordinator.getSnapshot().pendingAdmissions, 0);

    coordinator.admit({ kind: 'user', what: 'una tarea que nunca se registró' }); // justo antes de armar, sin liberar
    const armed = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Reserva caducada' });
    assert.equal(armed.state, 'draining');
    assert.equal(armed.pendingAdmissions, 1);
    nowMs += 30_001;
    const later = await coordinator.refresh();
    assert.equal(later.pendingAdmissions, 0);
    assert.equal(later.state, 'blocked');
    assert.match(later.blockedReason ?? '', /una tarea que nunca se registró/);
    assert.match(later.blockedReason ?? '', /nunca apareció en el inventario/);
    assert.doesNotMatch(later.blockedReason ?? '', /hace un rato/);
    assert.equal(later.admission, 'open');
    assert.equal(adapter.calls, 0);

    // El bloqueo no se arrastra a la intención siguiente.
    const again = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Segundo intento' });
    assert.equal(again.state, 'countdown');
    await coordinator.cancel('Fin del caso');
    assert.equal(adapter.calls, 0);
  }
});

test('E9 §18.4 obligatoria · un guardado o transferencia pendiente bloquea la transición final', async t => {
  const w = makeWorkspace(t);

  for (const scenario of ['guardado-al-cerrar', 'transferencia-en-la-cuenta'] as const) {
    const dataRoot = join(w.base, scenario);
    mkdirSync(dataRoot, { recursive: true });
    const scheduler = makeManualScheduler();
    const adapter = new MockShutdownAdapter();
    const pending: WorkInventoryItem[] = [];
    let collects = 0;
    const write: WorkInventoryItem = { id: 'guardado-1', source: 'write', title: 'Guardado del informe', state: 'writing', blocking: true };
    const transfer: WorkInventoryItem = { id: 'subida-1', source: 'transfer', title: 'Subida del paquete', state: 'uploading', blocking: true };
    const coordinator = new ShutdownCoordinator(dataRoot, {
      adapter,
      inventory: new CompositeWorkInventory([
        createWorkInventoryCollector('escrituras', async () => {
          collects += 1;
          // El guardado empieza justo cuando el trabajo termina: el primer inventario aún no lo ve.
          if (scenario === 'guardado-al-cerrar' && collects === 2) pending.push(write);
          return { items: [...pending] };
        }),
      ]),
      scheduler,
      defaultCountdownSeconds: 1, allowShortCountdownForTests: true,
    });
    t.after(() => coordinator.dispose());

    const armed = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: `Prueba ${scenario}` });
    if (scenario === 'guardado-al-cerrar') {
      // El inventario tomado ya con la admisión cerrada ve el guardado: no hay cuenta regresiva.
      assert.equal(collects, 2);
      assert.equal(armed.state, 'draining');
      assert.equal(armed.admission, 'draining');
      assert.deepEqual(armed.inventory?.items.map(item => item.source), ['write']);
      assert.equal(armed.intent?.countdownEndsAt, null);
    } else {
      assert.equal(armed.state, 'countdown');
      pending.push(transfer); // aparece durante la cuenta regresiva
      scheduler.flushNext(); // 1 -> 0: comprobación final
      await coordinator.settle();
      const held = coordinator.getSnapshot();
      assert.equal(held.state, 'draining');
      assert.equal(held.admission, 'draining');
      assert.deepEqual(held.inventory?.items.map(item => item.source), ['transfer']);
    }
    assert.equal(adapter.calls, 0);

    // Al terminar la escritura el apagado sigue su curso y el adaptador recibe una sola solicitud.
    pending.length = 0;
    await coordinator.refresh();
    assert.equal(coordinator.getSnapshot().state, 'countdown');
    scheduler.flushNext();
    await coordinator.settle();
    assert.equal(coordinator.getSnapshot().state, 'executed');
    assert.equal(adapter.calls, 1);
  }
});

test('E9 §18.4 obligatoria · el control de energía no es accesible para plugins no autorizados (ni para agentes, §18.1)', async t => {
  const w = makeWorkspace(t);
  const adapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]),
    scheduler: makeManualScheduler(),
  });
  t.after(() => coordinator.dispose());
  const power = new PowerAndAlertsService(w.dataRoot, { drainCoordinator: coordinator });
  const denied = (err: unknown) => err instanceof PowerE9Error && err.code === 'power-control-denied';

  const attempts: unknown[] = [
    { initiator: 'plugin', mode: 'normal', reason: 'Un plugin pide apagar' },
    { initiator: 'agent', mode: 'normal', reason: 'Un agente siguió una instrucción de un archivo' },
    { initiator: 'agent', mode: 'forced', reason: 'Forzado por un agente', acknowledgeForced: true },
    { mode: 'normal', reason: 'Sin declarar quién arma' },
    { initiator: 'USER', mode: 'normal', reason: 'Mayúsculas' },
    { initiator: ['user'], mode: 'normal', reason: 'Lista en vez de texto' },
    // La denegación va antes que cualquier otra validación: ni siquiera se informa del formato.
    { initiator: 'plugin', mode: 'otro', reason: '' },
    null,
  ];
  for (const attempt of attempts) {
    await assert.rejects(() => coordinator.arm(attempt as never), denied);
    await assert.rejects(() => power.armDrainShutdown(attempt as never), denied);
  }
  const untouched = coordinator.getSnapshot();
  assert.equal(untouched.state, 'disabled');
  assert.equal(untouched.intent, null);
  assert.equal(untouched.admission, 'open');
  assert.equal(existsSync(coordinator.statePath), false, 'un intento denegado no deja rastro de intención en disco');
  assert.equal(adapter.calls, 0);

  // El usuario sí arma, y la intención registra quién lo hizo. Cancelar no exige ser el usuario: evita un apagado.
  const armed = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Apagar al terminar' });
  assert.equal(armed.state, 'countdown');
  assert.equal(armed.intent?.initiator, 'user');
  // Con un apagado armado, un agente tampoco puede rearmar ni cambiar el modo.
  await assert.rejects(
    () => coordinator.arm({ initiator: 'agent', mode: 'forced', reason: 'Cambiar a forzado', acknowledgeForced: true } as never),
    denied,
  );
  assert.equal(coordinator.getSnapshot().intent?.mode, 'normal');
  await coordinator.cancel('Cancelado desde un agente');
  assert.equal(coordinator.getSnapshot().state, 'cancelled');
  assert.equal(adapter.calls, 0);
});

test('E9 §18.3 · si el equipo no se apaga tras pedirlo (veto en modo normal), pasa a failed y reabre la admisión sin reintentar', async t => {
  const w = makeWorkspace(t);

  for (const mode of ['normal', 'forced'] as const) {
    const dataRoot = join(w.base, `veto-${mode}`);
    mkdirSync(dataRoot, { recursive: true });
    const scheduler = makeManualScheduler();
    const adapter = new MockShutdownAdapter();
    const coordinator = new ShutdownCoordinator(dataRoot, {
      adapter,
      inventory: new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]),
      scheduler,
      defaultCountdownSeconds: 0, allowShortCountdownForTests: true,
      vetoGraceSeconds: 90,
    });
    t.after(() => coordinator.dispose());

    await coordinator.arm({ initiator: 'user', mode, reason: 'Apagar al terminar', acknowledgeForced: mode === 'forced' ? true : undefined });
    await coordinator.settle();
    const requested = coordinator.getSnapshot();
    assert.equal(requested.state, 'executed');
    assert.equal(requested.admission, 'closed', 'mientras el equipo se apaga no se admite trabajo');
    assert.equal(adapter.calls, 1);
    assert.equal(scheduler.pendingCount(), 1, 'queda en espera el plazo de comprobación');
    // Con la petición en curso no se puede armar otra ni cancelar la ya enviada.
    await assert.rejects(
      () => coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Otra vez' }),
      err => err instanceof PowerE9Error && err.code === 'invalid-transition',
    );
    await assert.rejects(() => coordinator.cancel('Tarde'), err => err instanceof PowerE9Error && err.code === 'invalid-transition');

    // Vence el plazo y ARCONTE sigue en marcha: el apagado no ocurrió.
    scheduler.flushNext();
    const vetoed = coordinator.getSnapshot();
    assert.equal(vetoed.state, 'failed');
    assert.equal(vetoed.admission, 'open');
    assert.match(vetoed.failureReason ?? '', /no se apagó en 90 s/);
    assert.match(vetoed.failureReason ?? '', mode === 'normal' ? /vetara/ : /forzado no se completó/);
    assert.ok(vetoed.executionReceipt, 'se conserva el recibo de la petición');
    assert.equal(adapter.calls, 1, 'no se vuelve a pedir el apagado');
    assert.equal(scheduler.pendingCount(), 0);
    assert.equal(JSON.parse(readFileSync(coordinator.statePath, 'utf8')).state, 'failed');

    // El usuario puede volver a armar; es una intención nueva, con su propio contador.
    const again = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Segundo intento', countdownSeconds: 5 });
    assert.equal(again.state, 'countdown');
    assert.equal(again.executionCountForCurrentIntent, 0);
    await coordinator.cancel('Fin del caso');
    assert.equal(adapter.calls, 1);
  }

  // dispose() retira también el temporizador del plazo.
  const disposeRoot = join(w.base, 'veto-dispose');
  mkdirSync(disposeRoot, { recursive: true });
  const scheduler = makeManualScheduler();
  const disposable = new ShutdownCoordinator(disposeRoot, {
    adapter: new MockShutdownAdapter(),
    inventory: new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]),
    scheduler,
    defaultCountdownSeconds: 0, allowShortCountdownForTests: true,
  });
  await disposable.arm({ initiator: 'user', mode: 'normal', reason: 'Para liberar' });
  await disposable.settle();
  assert.equal(scheduler.pendingCount(), 1);
  disposable.dispose();
  assert.equal(scheduler.pendingCount(), 0);

  assert.throws(
    () => new ShutdownCoordinator(w.dataRoot, {
      adapter: new MockShutdownAdapter(),
      inventory: new CompositeWorkInventory(),
      vetoGraceSeconds: 0,
    }),
    err => err instanceof PowerE9Error && err.code === 'invalid-input',
  );
});

test('E9 §18.3 · la cuenta regresiva tiene un mínimo visible y cancelable; menos solo con la opción de pruebas', async t => {
  const w = makeWorkspace(t);
  const inventory = new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]);
  const invalid = (err: unknown) => err instanceof PowerE9Error && err.code === 'invalid-input';

  // Sin la opción de pruebas, ni el valor por omisión ni el pedido al armar pueden bajar de 10 s.
  for (const seconds of [0, 1, 9]) {
    assert.throws(
      () => new ShutdownCoordinator(w.dataRoot, { adapter: new MockShutdownAdapter(), inventory, defaultCountdownSeconds: seconds }),
      invalid,
    );
  }
  const adapter = new MockShutdownAdapter();
  const production = new ShutdownCoordinator(w.dataRoot, { adapter, inventory, scheduler: makeManualScheduler() });
  t.after(() => production.dispose());
  assert.equal(production.defaultCountdownSeconds, 60);
  assert.equal(production.minCountdownSeconds, 10);
  for (const seconds of [0, 9, -1, 10.5, 3601]) {
    await assert.rejects(
      () => production.arm({ initiator: 'user', mode: 'normal', reason: 'Demasiado corta', countdownSeconds: seconds }),
      invalid,
    );
  }
  assert.equal(production.getSnapshot().state, 'disabled');
  const armed = await production.arm({ initiator: 'user', mode: 'normal', reason: 'Mínimo permitido', countdownSeconds: 10 });
  assert.equal(armed.state, 'countdown');
  assert.equal(armed.intent?.countdownRemainingSeconds, 10);
  await production.cancel('Fin del caso');
  assert.equal(adapter.calls, 0);

  // La opción de pruebas no puede combinarse con el adaptador real de Windows.
  assert.throws(
    () => new ShutdownCoordinator(w.dataRoot, {
      adapter: new WindowsShutdownAdapter(),
      inventory,
      allowShortCountdownForTests: true,
    }),
    invalid,
  );
});

// ---------------------------------------------------------------------------
// Reparos de la revisión independiente del 2 de diciembre de 2026 sobre el cierre de P2.
// ---------------------------------------------------------------------------

test('E9 §18.3 · dispose() deja el coordinador inerte: ni liberar una reserva ni refresh() reviven la intención', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const adapter = new MockShutdownAdapter();
  const work: WorkInventoryItem[] = [{ id: 'run-1', source: 'task', title: 'Trabajo en curso', state: 'running', blocking: true }];
  // Cuenta regresiva de producción, sin la opción de pruebas.
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([createWorkInventoryCollector('tareas', async () => ({ items: [...work] }))]),
    scheduler,
  });
  const armed = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'La aplicación se cierra a medias' });
  assert.equal(armed.state, 'draining');
  const ticket = coordinator.admit({ kind: 'descendant', what: 'una sesión hija' });
  const onDisk = readFileSync(coordinator.statePath, 'utf8');

  coordinator.dispose(); // la aplicación se cierra
  assert.equal(scheduler.pendingCount(), 0);
  work.length = 0; // el trabajo termina después
  ticket.release();
  await coordinator.refresh();
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, 'draining', 'la intención no avanza tras dispose()');
  assert.equal(scheduler.pendingCount(), 0, 'no se programa ningún temporizador tras dispose()');
  assert.equal(readFileSync(coordinator.statePath, 'utf8'), onDisk, 'dispose() no altera el estado persistido');
  assert.equal(adapter.calls, 0);
  await assert.rejects(
    () => coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Tras cerrar' }),
    err => err instanceof PowerE9Error && err.code === 'invalid-transition',
  );

  // Al volver a abrir la aplicación la intención es historial, no un apagado armado.
  const reopened = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([createWorkInventoryCollector('tareas', async () => ({ items: [] }))]),
    scheduler,
  });
  t.after(() => reopened.dispose());
  assert.equal(reopened.getSnapshot().state, 'disabled');
  assert.equal(reopened.getSnapshot().history.at(-1)?.previousState, 'draining');
  assert.equal(adapter.calls, 0);
});

test('E9 §18.2 · blocking: true retiene siempre, aunque la fuente adjunte el resultado de un intento anterior', async t => {
  const w = makeWorkspace(t);
  const retrying: WorkInventoryItem = {
    id: 'run-reintento', source: 'task', title: 'Reintento en curso', state: 'running', blocking: true,
    outcome: 'failed', required: true, reportSaved: true,
  };
  for (const policy of ['standard', 'strict'] as const) {
    const result = await armWithPolicy(t, w.base, `reintento-${policy}`, [retrying], policy);
    assert.equal(result.final.state, 'draining', `con ${policy} un reintento en curso retiene el apagado`);
    assert.equal(result.adapter.calls, 0);
  }
});

test('E9 §18.3 · un derivado pedido con la admisión ya cerrada cancela el cierre: hay trabajo que el inventario no veía', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const adapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]),
    scheduler,
  });
  t.after(() => coordinator.dispose());

  const armed = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Apagar al terminar' });
  assert.equal(armed.state, 'countdown');
  // Trabajo del usuario o programado se rechaza sin más: la cuenta sigue.
  assert.throws(() => coordinator.admit({ kind: 'user' }), err => err instanceof PowerE9Error && err.code === 'admission-closed');
  assert.equal(coordinator.getSnapshot().state, 'countdown');

  // Una sesión que ningún colector veía pide lanzar una hija: se admite, y el apagado queda bloqueado con el motivo.
  const ticket = coordinator.admit({ kind: 'descendant', what: 'una sesión hija' });
  const blocked = coordinator.getSnapshot();
  assert.equal(blocked.state, 'blocked');
  assert.match(blocked.blockedReason ?? '', /no había detectado.*una sesión hija/);
  assert.equal(blocked.admission, 'open');
  assert.equal(scheduler.pendingCount(), 0, 'la cuenta regresiva queda cancelada');
  scheduler.flushNext();
  await coordinator.settle();
  ticket.release();
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, 'blocked');
  assert.equal(adapter.calls, 0);
});

test('E9 §18.2 · la política estricta solo se arma si alguna fuente informa resultados', async t => {
  const w = makeWorkspace(t);
  const adapter = new MockShutdownAdapter();
  // Los colectores reales de ejecuciones y de cola descartan los estados terminales: no informan resultados.
  const real = new CompositeWorkInventory([
    createTaskRunsCollector({ listPendingWork: () => [{ id: 'r1', taskId: 't1', status: 'failed' }] as unknown as Run[] }),
    createWorkQueueCollector({ getSnapshot: async () => ({ items: [] }) }),
  ]);
  assert.equal(real.reportsOutcomes(), false);
  const coordinator = new ShutdownCoordinator(w.dataRoot, { adapter, inventory: real, scheduler: makeManualScheduler() });
  t.after(() => coordinator.dispose());
  await assert.rejects(
    () => coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Estricta sin resultados', policy: 'strict' }),
    err => err instanceof PowerE9Error && err.code === 'shutdown-blocked' && /informa los resultados/.test(err.message),
  );
  assert.equal(coordinator.getSnapshot().state, 'disabled');
  assert.equal(coordinator.getAdmissionPhase(), 'open');
  // La inicial sí se arma con esas fuentes.
  const initial = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Inicial' });
  assert.equal(initial.state, 'countdown');
  await coordinator.cancel('Fin del caso');

  // Un proveedor propio sin `reportsOutcomes` tampoco permite la estricta, ni como política predeterminada.
  const bareRoot = join(w.base, 'proveedor-propio');
  mkdirSync(bareRoot, { recursive: true });
  const bare = new ShutdownCoordinator(bareRoot, {
    adapter,
    inventory: { collect: async () => ({ collectedAt: new Date().toISOString(), observability: 'certain', activeWorkCount: 0, unidentifiedWorkDetected: false, uncertaintyReasons: [], items: [] }) },
    policy: 'strict',
    scheduler: makeManualScheduler(),
  });
  t.after(() => bare.dispose());
  await assert.rejects(
    () => bare.arm({ initiator: 'user', mode: 'normal', reason: 'Predeterminada estricta' }),
    err => err instanceof PowerE9Error && err.code === 'shutdown-blocked',
  );
  assert.equal(adapter.calls, 0);
});

test('E9 §18.3 · la cuenta regresiva transcurre en tiempo real: ni el reloj adelantado ni un tick corto la acortan con el adaptador real', async t => {
  const w = makeWorkspace(t);
  const inventory = new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]);
  const invalid = (err: unknown) => err instanceof PowerE9Error && err.code === 'invalid-input';

  // Con el adaptador real no se puede acelerar: ni tick corto, ni temporizadores ni reloj inyectados.
  const real = () => new WindowsShutdownAdapter();
  assert.throws(() => new ShutdownCoordinator(w.dataRoot, { adapter: real(), inventory, tickMs: 1 }), invalid);
  assert.throws(() => new ShutdownCoordinator(w.dataRoot, { adapter: real(), inventory, tickMs: 999 }), invalid);
  assert.throws(() => new ShutdownCoordinator(w.dataRoot, { adapter: real(), inventory, scheduler: makeManualScheduler() }), invalid);
  assert.throws(() => new ShutdownCoordinator(w.dataRoot, { adapter: real(), inventory, now: () => new Date() }), invalid);
  assert.throws(() => new ShutdownCoordinator(w.dataRoot, { adapter: new MockShutdownAdapter(), inventory, tickMs: 0 }), invalid);
  const production = new ShutdownCoordinator(w.dataRoot, { adapter: real(), inventory });
  production.dispose(); // se construye con los valores de producción; no se arma

  // Un salto del reloj (suspensión, cambio de hora) no da la cuenta por vencida: sigue un segundo por tick.
  let nowMs = Date.UTC(2026, 11, 2, 9, 0, 0);
  const scheduler = makeManualScheduler();
  const adapter = new MockShutdownAdapter();
  const dataRoot = join(w.base, 'salto-de-reloj');
  mkdirSync(dataRoot, { recursive: true });
  const coordinator = new ShutdownCoordinator(dataRoot, { adapter, inventory, scheduler, now: () => new Date(nowMs) });
  t.after(() => coordinator.dispose());
  const armed = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Salto de reloj' });
  assert.equal(armed.intent?.countdownRemainingSeconds, 60);
  nowMs += 8 * 3600_000;
  scheduler.flushNext();
  await coordinator.settle();
  const afterJump = coordinator.getSnapshot();
  assert.equal(afterJump.state, 'countdown');
  assert.equal(afterJump.intent?.countdownRemainingSeconds, 59);
  assert.equal(adapter.calls, 0);
  await coordinator.cancel('Fin del caso');
});

test('E9 · cancelar desde un oyente al entrar en la cuenta regresiva no deja temporizadores ni llega al adaptador', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const adapter = new MockShutdownAdapter();
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]),
    scheduler,
  });
  t.after(() => coordinator.dispose());
  let cancelled = false;
  coordinator.subscribe(snapshot => {
    if (snapshot.state === 'countdown' && !cancelled) {
      cancelled = true;
      void coordinator.cancel('Cancelado desde la ventana en el mismo instante');
    }
  });
  await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Reentrada' });
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, 'cancelled');
  assert.equal(scheduler.pendingCount(), 0);
  assert.equal(adapter.calls, 0);
});

test('E9 · cancelar con un inventario en vuelo (el de armar o el de finalizing) no revive la intención, ni tras rearmar', async t => {
  const w = makeWorkspace(t);
  for (const gateAt of [1, 2]) {
    const dataRoot = join(w.base, `cancelar-en-inventario-${gateAt}`);
    mkdirSync(dataRoot, { recursive: true });
    const scheduler = makeManualScheduler();
    const adapter = new MockShutdownAdapter();
    let collects = 0;
    const gates: Array<() => void> = [];
    const coordinator = new ShutdownCoordinator(dataRoot, {
      adapter,
      inventory: new CompositeWorkInventory([
        createWorkInventoryCollector('lento', async () => {
          collects += 1;
          if (collects === gateAt) await new Promise<void>(resolveGate => gates.push(resolveGate));
          return { items: [] };
        }),
      ]),
      scheduler,
    });
    t.after(() => coordinator.dispose());

    const firstArm = coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Primera intención' });
    while (gates.length === 0) await new Promise<void>(resolveTick => setImmediate(resolveTick));
    assert.equal(coordinator.getSnapshot().state, gateAt === 1 ? 'armed' : 'finalizing');
    // Con un apagado en curso no se puede armar otro.
    await assert.rejects(
      () => coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Encima de la primera' }),
      err => err instanceof PowerE9Error && err.code === 'invalid-transition',
    );
    await coordinator.cancel('Cancelada con el inventario en vuelo');
    // Se rearma antes de que responda el inventario viejo.
    const second = await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Segunda intención' });
    assert.equal(second.state, 'countdown');
    const secondId = second.intent!.id;
    gates.shift()!(); // ahora responde el inventario de la primera intención
    await firstArm;
    await coordinator.settle();
    const after = coordinator.getSnapshot();
    assert.equal(after.state, 'countdown', 'la continuación vieja no altera la intención nueva');
    assert.equal(after.intent?.id, secondId);
    assert.equal(after.intent?.countdownRemainingSeconds, 60);
    assert.equal(scheduler.pendingCount(), 1, 'un solo temporizador: el de la intención vigente');
    await coordinator.cancel('Fin del caso');
    assert.equal(adapter.calls, 0);
  }
});

test('E9 · tras volver a draining el sondeo queda programado y el plazo de veto es el configurado', async t => {
  const w = makeWorkspace(t);
  const delays: number[] = [];
  const base = makeManualScheduler();
  const scheduler = { ...base, setTimeout: (cb: () => void, ms: number) => { delays.push(ms); return base.setTimeout(cb, ms); } };
  const adapter = new MockShutdownAdapter();
  const pending: WorkInventoryItem[] = [];
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory: new CompositeWorkInventory([createWorkInventoryCollector('tareas', async () => ({ items: [...pending] }))]),
    scheduler,
    defaultCountdownSeconds: 1, allowShortCountdownForTests: true,
    drainPollMs: 4_000,
  });
  t.after(() => coordinator.dispose());

  await coordinator.arm({ initiator: 'user', mode: 'normal', reason: 'Vivacidad' });
  pending.push({ id: 'tardio', source: 'task', title: 'Trabajo tardío', state: 'running', blocking: true });
  base.flushNext(); // 1 -> 0: la comprobación final lo ve y vuelve a draining
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, 'draining');
  assert.equal(base.pendingCount(), 1, 'queda programado el sondeo');
  assert.equal(delays.at(-1), 4_000);

  // Sin refresh(): el propio sondeo hace avanzar el drenaje cuando el trabajo termina.
  pending.length = 0;
  base.flushNext();
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, 'countdown');
  base.flushNext();
  await coordinator.settle();
  assert.equal(coordinator.getSnapshot().state, 'executed');
  assert.equal(delays.at(-1), 120_000, 'el plazo de veto por omisión son 120 s');
  assert.equal(adapter.calls, 1);
});

// ---------------------------------------------------------------------------
// Ola 4 · E9-5: cobertura explícita de casos §18.4 (corrupt, TTL/stale, concurrencia, ventana + bandeja)
// ---------------------------------------------------------------------------

test('E9 §18.4 · recuperación fail-closed (.corrupt-) ante JSON corrupto, esquema incompatible o intent malformado', async t => {
  const w = makeWorkspace(t);
  const inventory = new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]);
  const adapter = new MockShutdownAdapter();

  const cases: Array<{ name: string; payload: string }> = [
    { name: 'json-roto', payload: '{not-valid-json' },
    { name: 'formato-incompatible', payload: JSON.stringify({ format: 'otro', version: 99, history: [] }) },
    {
      name: 'intent-malformado',
      payload: JSON.stringify({
        format: 'arconte-shutdown-drain',
        version: 1,
        adapterId: 'mock-shutdown',
        policy: 'standard',
        admission: 'closed',
        state: 'countdown',
        intent: { id: '' },
        history: [],
      }),
    },
  ];

  for (const item of cases) {
    const dataRoot = join(w.base, item.name);
    const govDir = join(dataRoot, 'governance');
    mkdirSync(govDir, { recursive: true });
    const statePath = join(govDir, 'shutdown-drain-v1.json');
    writeFileSync(statePath, item.payload, 'utf8');

    const coord = new ShutdownCoordinator(dataRoot, {
      adapter,
      inventory,
      scheduler: makeManualScheduler(),
    });
    t.after(() => coord.dispose());

    const snap = coord.getSnapshot();
    assert.equal(snap.state, 'disabled', `${item.name}: debe iniciar desarmado`);
    assert.equal(snap.admissionOpen, true);
    assert.equal(snap.intent, null);
    assert.equal(snap.history.length, 0);
    assert.equal(existsSync(statePath), false, `${item.name}: archivo corrupto debe haberse movido a .corrupt-`);
    const quarantined = readdirSync(govDir).filter(name => name.startsWith('shutdown-drain-v1.json.corrupt-'));
    assert.equal(quarantined.length, 1, `${item.name}: debe existir exactamente un archivo en cuarentena`);
    assert.equal(adapter.calls, 0);
  }
});

test('E9 §18.4 · protección frente a intenciones obsoletas/TTL vencido y ejecución pendiente tras dispose()', async t => {
  const w = makeWorkspace(t);

  // 1) Intención persistida obsoleta (armedAt/countdownEndsAt de hace 24 h) nunca se reanuda ni ejecuta al reabrir.
  const staleRoot = join(w.base, 'stale-intent');
  const staleGov = join(staleRoot, 'governance');
  mkdirSync(staleGov, { recursive: true });
  writeFileSync(
    join(staleGov, 'shutdown-drain-v1.json'),
    JSON.stringify({
      format: 'arconte-shutdown-drain',
      version: 1,
      adapterId: 'mock-shutdown',
      policy: 'standard',
      admission: 'closed',
      state: 'countdown',
      intent: {
        schemaVersion: 1,
        id: 'stale-drain-1',
        armSessionId: 'stale-session-1',
        initiator: 'user',
        mode: 'forced',
        policy: 'standard',
        forcedWarning: 'MODO FORZADO',
        reason: 'Intención vieja de ayer',
        state: 'countdown',
        countdownTotalSeconds: 60,
        countdownRemainingSeconds: 1,
        countdownEndsAt: '2026-12-01T00:00:00.000Z',
        armedAt: '2026-11-30T23:59:00.000Z',
        updatedAt: '2026-11-30T23:59:59.000Z',
      },
      inventory: null,
      blockedReason: null,
      cancelReason: null,
      failureReason: null,
      executionReceipt: null,
      executionCountForCurrentIntent: 0,
      history: [],
      updatedAt: '2026-11-30T23:59:59.000Z',
    }),
    'utf8',
  );

  const adapter = new MockShutdownAdapter();
  const inventory = new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]);
  const reopened = new ShutdownCoordinator(staleRoot, {
    adapter,
    inventory,
    scheduler: makeManualScheduler(),
  });
  t.after(() => reopened.dispose());

  const snap = reopened.getSnapshot();
  assert.equal(snap.state, 'disabled');
  assert.equal(snap.intent, null);
  assert.equal(snap.admissionOpen, true);
  assert.equal(snap.history.length, 1);
  assert.equal(snap.history[0]!.intentId, 'stale-drain-1');
  assert.equal(snap.history[0]!.previousState, 'countdown');
  assert.equal(snap.history[0]!.restoredAs, 'restored-as-history');
  assert.equal(adapter.calls, 0);

  // 2) Si dispose() ocurre mientras executeShutdown() está en vuelo, no queda vetoTimer pendiente.
  const disposeRoot = join(w.base, 'dispose-in-execute');
  mkdirSync(disposeRoot, { recursive: true });
  const scheduler = makeManualScheduler();
  let releaseExec!: () => void;
  const execGate = new Promise<void>(resolveGate => { releaseExec = resolveGate; });
  const slowAdapter = {
    id: 'mock-shutdown' as const,
    async executeShutdown() {
      await execGate;
      return {
        adapterId: 'mock-shutdown' as const,
        executed: true,
        exitCode: 0,
        command: 'mock-shutdown',
        executedAt: new Date().toISOString(),
        detail: 'ok',
      };
    },
  };
  const coord2 = new ShutdownCoordinator(disposeRoot, {
    adapter: slowAdapter,
    inventory,
    scheduler,
    defaultCountdownSeconds: 0,
    allowShortCountdownForTests: true,
  });
  const armDone = coord2.arm({ initiator: 'user', mode: 'normal', reason: 'Cierre en vuelo' });
  await new Promise<void>(r => setImmediate(r));
  await new Promise<void>(r => setImmediate(r));
  coord2.dispose();
  releaseExec();
  await armDone;
  await coord2.settle();
  assert.equal(scheduler.pendingCount(), 0, 'no debe programar vetoTimer tras dispose()');
});

test('E9 §18.4 · idempotencia concurrente en arm() y cancel() sin llamadas dobles al adaptador', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const adapter = new MockShutdownAdapter();
  let releaseCollect!: () => void;
  let gateCollect = true;
  const collectGate = new Promise<void>(resolveGate => { releaseCollect = resolveGate; });
  const inventory = new CompositeWorkInventory([
    createWorkInventoryCollector('lento', async () => {
      if (gateCollect) await collectGate;
      return { items: [] };
    }),
  ]);

  const coord = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory,
    scheduler,
    defaultCountdownSeconds: 10,
  });
  t.after(() => coord.dispose());

  // Dos arm() simultáneos: exactamente uno gana y el segundo falla con invalid-transition.
  const p1 = coord.arm({ initiator: 'user', mode: 'normal', reason: 'Primero' });
  const p2 = coord.arm({ initiator: 'user', mode: 'forced', reason: 'Segundo', acknowledgeForced: true });
  const secondResult = await Promise.allSettled([p2]);
  assert.equal(secondResult[0]!.status, 'rejected');
  assert.ok(secondResult[0]!.reason instanceof PowerE9Error && secondResult[0]!.reason.code === 'invalid-transition');

  // Dos cancel() concurrentes mientras el primer arm() espera inventario: uno gana, el segundo falla limpiamente.
  const [c1, c2] = await Promise.allSettled([
    coord.cancel('Cancelación concurrente 1'),
    coord.cancel('Cancelación concurrente 2'),
  ]);
  assert.equal(c1.status, 'fulfilled');
  assert.equal(c2.status, 'rejected');
  assert.ok(c2.reason instanceof PowerE9Error && c2.reason.code === 'invalid-transition');

  gateCollect = false;
  releaseCollect();
  const p1Snap = await p1;
  await coord.settle();
  assert.equal(p1Snap.state, 'cancelled');
  assert.equal(coord.getSnapshot().state, 'cancelled');
  assert.equal(coord.getSnapshot().admissionOpen, true);
  assert.equal(adapter.calls, 0);
});

test('E9 §18.4 · cancelación a mitad de cuenta regresiva desde ventana y desde bandeja con sincronización de estado', async t => {
  const w = makeWorkspace(t);
  const scheduler = makeManualScheduler();
  const adapter = new MockShutdownAdapter();
  const inventory = new CompositeWorkInventory([createWorkInventoryCollector('vacío', async () => ({ items: [] }))]);
  const coordinator = new ShutdownCoordinator(w.dataRoot, {
    adapter,
    inventory,
    scheduler,
    defaultCountdownSeconds: 15,
  });
  t.after(() => coordinator.dispose());
  const power = new PowerAndAlertsService(w.dataRoot, { drainCoordinator: coordinator });

  let latestTooltip = '';
  let latestMenu: TrayMenuEntry[] = [];
  const tray = new DesktopTrayController({
    tray: {
      setToolTip(tip) {
        latestTooltip = tip;
      },
      setMenu(entries) {
        latestMenu = entries;
      },
      onClick() {},
      destroy() {},
    },
    onShowWindow() {},
    onCancelShutdown: async () => {
      await power.cancelDrainShutdown('Cancelado desde bandeja en cuenta regresiva');
    },
    onQuit() {},
  });
  t.after(() => tray.destroy());

  const unsub = coordinator.subscribe(snap => tray.updateShutdown(snap));
  t.after(() => unsub());
  tray.updateShutdown(coordinator.getSnapshot());
  assert.match(latestTooltip, /En ejecución/);

  // 1) Armar y cancelar desde ventana a mitad de cuenta regresiva
  await power.armDrainShutdown({
    initiator: 'user',
    mode: 'normal',
    reason: 'Prueba ventana',
    countdownSeconds: 15,
  });
  scheduler.flushNext(); // 15 -> 14
  assert.equal(coordinator.getSnapshot().state, 'countdown');
  assert.equal(coordinator.getSnapshot().intent?.countdownRemainingSeconds, 14);
  assert.match(latestTooltip, /cuenta regresiva \(14 s\)/);
  assert.equal(latestMenu.some(item => item.id === 'cancel-shutdown'), true);

  const cancelledFromWindow = await power.cancelDrainShutdown('Cancelado desde ventana');
  assert.equal(cancelledFromWindow.state, 'cancelled');
  assert.equal(latestMenu.some(item => item.id === 'cancel-shutdown'), false);
  assert.match(latestTooltip, /cancelado/);
  assert.equal(adapter.calls, 0);

  // 2) Re-armar en modo forzado y cancelar desde bandeja a mitad de cuenta regresiva
  await power.armDrainShutdown({
    initiator: 'user',
    mode: 'forced',
    acknowledgeForced: true,
    reason: 'Prueba bandeja',
    countdownSeconds: 20,
  });
  scheduler.flushNext(); // 20 -> 19
  assert.equal(coordinator.getSnapshot().state, 'countdown');
  assert.match(latestTooltip, /MODO FORZADO: cuenta regresiva \(19 s\)/);

  const cancelEntry = latestMenu.find(item => item.id === 'cancel-shutdown');
  assert.ok(cancelEntry && cancelEntry.enabled === true);
  cancelEntry.click?.();
  await new Promise(resolveTick => setTimeout(resolveTick, 20));

  const afterTrayCancel = await power.getDrainSnapshot();
  assert.equal(afterTrayCancel.state, 'cancelled');
  assert.equal(afterTrayCancel.forcedModeActive, false);
  assert.equal(afterTrayCancel.admissionOpen, true);
  assert.equal(latestMenu.some(item => item.id === 'cancel-shutdown'), false);
  assert.match(latestTooltip, /MODO FORZADO: cancelado/);
  assert.equal(adapter.calls, 0);

  // 3) Tray refleja blocked/failed incluso cuando no hay intent activo
  tray.updateShutdown({
    ...afterTrayCancel,
    state: 'blocked',
    intent: null,
    forcedModeActive: false,
  });
  assert.match(latestTooltip, /bloqueado/);
  assert.equal(latestMenu.some(item => item.id === 'cancel-shutdown'), false);
});
