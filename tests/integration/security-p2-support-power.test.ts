import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiagnosticsPortableError } from '../../packages/contracts/src/diagnostics-portable.ts';
import { PowerE9Error } from '../../packages/contracts/src/power-e9.ts';
import { SupportBundleError } from '../../packages/contracts/src/support-bundle.ts';
import { DiagnosticsPortableService } from '../../packages/core/src/diagnostics-portable-service.ts';
import { WindowsShutdownAdapter } from '../../packages/core/src/power-adapters.ts';
import { PowerAndAlertsService } from '../../packages/core/src/power-service.ts';
import { ShutdownCoordinator } from '../../packages/core/src/shutdown-coordinator.ts';
import { SupportBundleService } from '../../packages/core/src/support-bundle-service.ts';
import { registerDiagnosticsPortable } from '../../apps/desktop/src/main/governance/diagnostics-portable.ts';
import { registerPower } from '../../apps/desktop/src/main/governance/power.ts';
import { registerSupportBundle } from '../../apps/desktop/src/main/governance/support-bundle.ts';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';

function withEnv(fn: (ctx: { dataRoot: string; exportDir: string }) => Promise<void> | void) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-p2-sec-'));
  const dataRoot = join(base, 'data');
  const exportDir = join(base, 'export');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(exportDir, { recursive: true });
  return Promise.resolve()
    .then(() => fn({ dataRoot, exportDir }))
    .finally(() => rmSync(base, { recursive: true, force: true }));
}

test('P2 M1: assertSender bloquea registerPower, registerDiagnosticsPortable y registerSupportBundle antes de tocar el servicio', async () => withEnv(async ({ dataRoot }) => {
  const deny = () => { throw new Error('sender no autorizado'); };
  let touched = false;
  const guard = <T extends object>(svc: T) =>
    new Proxy(svc, { get(target, prop, receiver) { touched = true; return Reflect.get(target, prop, receiver); } });

  const power = new PowerAndAlertsService(dataRoot);
  const diag = new DiagnosticsPortableService(dataRoot);
  const bundle = new SupportBundleService(dataRoot);

  const listeners = new Map<string, (...args: any[]) => Promise<any>>();
  const fakeIpc = {
    handle(ch: string, fn: (...args: any[]) => Promise<any>) {
      listeners.set(ch, fn);
    },
  };

  registerPower(deny, guard(power), fakeIpc as any);
  registerDiagnosticsPortable(deny, guard(diag), fakeIpc as any);
  registerSupportBundle(deny, guard(bundle), fakeIpc as any);

  await assert.rejects(() => listeners.get(desktopChannels.power)!({}, 'getSnapshot'), /sender no autorizado/);
  await assert.rejects(() => listeners.get(desktopChannels.diagnosticsPortable)!({}, 'getSnapshot'), /sender no autorizado/);
  await assert.rejects(() => listeners.get(desktopChannels.supportBundle)!({}, 'applyRetention'), /sender no autorizado/);
  assert.equal(touched, false);
}));

test('P2: exportPortableBundle solo admite .json/.arconte y rechaza sobrescribir destino existente', async () => withEnv(async ({ dataRoot, exportDir }) => {
  const diag = new DiagnosticsPortableService(dataRoot);
  for (const ext of ['.bat', '.cmd', '.ps1', '.exe']) {
    await assert.rejects(
      () => diag.exportPortableBundle({
        projectId: 'p1',
        projectName: 'Proyecto',
        outputPath: join(exportDir, `bad${ext}`),
      }),
      err => err instanceof DiagnosticsPortableError && err.code === 'invalid-input',
    );
  }

  const outJson = join(exportDir, 'diag.json');
  writeFileSync(outJson, '{"keep":true}', 'utf8');
  await assert.rejects(
    () => diag.exportPortableBundle({ projectId: 'p1', projectName: 'Proyecto', outputPath: outJson }),
    err => err instanceof DiagnosticsPortableError && err.code === 'invalid-input',
  );
  assert.equal(readFileSync(outJson, 'utf8'), '{"keep":true}');
}));

test('P2: ShutdownCoordinator no rompe el constructor ante estado corrupto y lo aisla en fail-closed', async () => withEnv(async ({ dataRoot }) => {
  const govDir = join(dataRoot, 'governance');
  mkdirSync(govDir, { recursive: true });
  const statePath = join(govDir, 'shutdown-drain-v1.json');
  writeFileSync(statePath, '{corrupt json', 'utf8');

  const coord = new ShutdownCoordinator(dataRoot, {
    inventory: { reportsOutcomes: () => true, collect: async () => ({ observability: 'certain', activeWorkCount: 0, unidentifiedWorkDetected: false, items: [], uncertaintyReasons: [], collectedAt: new Date().toISOString() }) },
    adapter: { id: 'mock-shutdown', executeShutdown: async () => ({ adapterId: 'mock-shutdown', executed: false, exitCode: 0, command: 'sim', executedAt: '', detail: 'ok' }) },
  });
  try {
    assert.equal(coord.getSnapshot().history.length, 0);
    assert.equal(existsSync(statePath), false);
    const quarantined = readdirSync(govDir).filter((name) => name.includes('.corrupt-'));
    assert.equal(quarantined.length, 1);
  } finally {
    coord.dispose();
  }
}));

test('P2: WindowsShutdownAdapter exige autorización programática explícita y handlers rechazan __proto__ y campos extra', async () => withEnv(async ({ dataRoot }) => {
  const adapterNoAuth = new WindowsShutdownAdapter({
    allowRealSystemShutdown: true,
    platform: 'win32',
    env: { ARCONTE_ALLOW_PHYSICAL_SHUTDOWN: '1' },
  });
  await assert.rejects(
    () => adapterNoAuth.executeShutdown({ intentId: 'i1', armSessionId: 's1', mode: 'normal', delaySeconds: 30, reason: 'test', requestedAt: '2026-12-03T11:30:00.000Z' }),
    err => err instanceof PowerE9Error && err.code === 'real-shutdown-blocked',
  );

  const diag = new DiagnosticsPortableService(dataRoot);
  const bundle = new SupportBundleService(dataRoot);
  const power = new PowerAndAlertsService(dataRoot);

  const diagListeners = new Map<string, (...args: any[]) => Promise<any>>();
  const powerListeners = new Map<string, (...args: any[]) => Promise<any>>();
  const bundleListeners = new Map<string, (...args: any[]) => Promise<any>>();

  registerDiagnosticsPortable(() => {}, diag, { handle: (c: string, fn: any) => diagListeners.set(c, fn) } as any);
  registerPower(() => {}, power, { handle: (c: string, fn: any) => powerListeners.set(c, fn) } as any);
  registerSupportBundle(() => {}, bundle, { handle: (c: string, fn: any) => bundleListeners.set(c, fn) } as any);

  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');
  await assert.rejects(() => diagListeners.get(desktopChannels.diagnosticsPortable)!({}, 'exportPortableBundle', protoPayload), DiagnosticsPortableError);
  await assert.rejects(() => powerListeners.get(desktopChannels.power)!({}, 'armDrainShutdown', protoPayload), PowerE9Error);
  await assert.rejects(() => bundleListeners.get(desktopChannels.supportBundle)!({}, 'applyRetention', protoPayload), SupportBundleError);

  await assert.rejects(
    () => diagListeners.get(desktopChannels.diagnosticsPortable)!({}, 'importPortableBundle', { bundlePath: 'a.json', confirmImport: false }),
    err => err instanceof DiagnosticsPortableError && err.code === 'security-violation',
  );
  await assert.rejects(
    () => bundleListeners.get(desktopChannels.supportBundle)!({}, 'previewSupportBundle', { outputPath: join(tmpdir(), 'out.json'), extraField: 1 }),
    SupportBundleError,
  );
}));
