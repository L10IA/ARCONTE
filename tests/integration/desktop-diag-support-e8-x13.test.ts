import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DiagnosticsPortableError,
  type AuthorizedRepairReceipt,
  type ExportEncryptedPortableBundleResult,
  type ImportPortableBundleResult,
  type PortableBundleVerificationResult,
  type PortableImportPreview,
} from '../../packages/contracts/src/diagnostics-portable.ts';
import {
  SupportBundleError,
  type ExportSupportBundleResult,
  type SupportBundlePreview,
  type SupportRetentionReport,
} from '../../packages/contracts/src/support-bundle.ts';
import { DiagnosticsPortableService } from '../../packages/core/src/diagnostics-portable-service.ts';
import { SupportBundleService } from '../../packages/core/src/support-bundle-service.ts';
import { createDiagnosticsPortableHandler } from '../../apps/desktop/src/main/governance/diagnostics-portable-handler.ts';
import {
  attachDesktopGlobalErrorHooks,
  createSupportBundleHandler,
  type GlobalErrorHookTarget,
} from '../../apps/desktop/src/main/governance/support-bundle-handler.ts';

test('E8-1 y E8-2 Desktop IPC: reparación autorizada con respaldo y exportación/importación portable cifrada', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e8-desktop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const dataRoot = join(root, 'state');
  const exportDir = join(root, 'exports');
  const targetDataRoot = join(root, 'target-state');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(exportDir, { recursive: true });
  mkdirSync(targetDataRoot, { recursive: true });

  // Preparar caché de diagnóstico corrupto en `service.statePath` (governance/diagnostics-portable-v1.json)
  let repairGateCalls = 0;
  let allowRepair = false;
  const service = new DiagnosticsPortableService(dataRoot, {
    authorizeRepair: async () => {
      repairGateCalls += 1;
      return allowRepair;
    },
  });
  mkdirSync(join(dataRoot, 'governance'), { recursive: true });
  writeFileSync(service.statePath, '{corrupto-json', 'utf8');
  const handler = createDiagnosticsPortableHandler(service);

  // E8-1: acción desconocida o targetStoreId se rechazan antes de invocar la compuerta del usuario
  await assert.rejects(
    () =>
      handler('executeAuthorizedRepairAction', {
        actionId: 'unknown-repair',
        authorized: true,
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'invalid-input',
  );
  assert.equal(repairGateCalls, 0);

  // E8-1: denegado cuando authorized !== true o cuando la compuerta del usuario rechaza
  await assert.rejects(
    () =>
      handler('executeAuthorizedRepairAction', {
        actionId: 'clear-corrupt-diagnostics-cache',
        authorized: false,
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'security-violation',
  );
  await assert.rejects(
    () =>
      handler('executeAuthorizedRepairAction', {
        actionId: 'clear-corrupt-diagnostics-cache',
        authorized: true,
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'security-violation',
  );

  // E8-1: aprobado por usuario -> respalda el archivo corrupto y devuelve recibo
  allowRepair = true;
  const repair = (await handler('executeAuthorizedRepairAction', {
    actionId: 'clear-corrupt-diagnostics-cache',
    authorized: true,
  })) as AuthorizedRepairReceipt;
  assert.equal(repair.authorized, true);
  assert.equal(repair.outcome, 'backed-up');
  assert.ok(repair.backupPath && existsSync(repair.backupPath));

  // E8-2: exportar cifrado -> verificar con y sin passphrase -> previsualizar -> importar con confirmación
  const bundlePath = join(exportDir, 'portable.enc.json');
  const passphrase = 'frase-prueba-segura-2026';
  const exported = (await handler('exportEncryptedPortableBundle', {
    projectId: 'proj-e82-desktop',
    projectName: 'Proyecto E8-2',
    outputPath: bundlePath,
    passphrase,
  })) as ExportEncryptedPortableBundleResult;
  assert.match(exported.ciphertextSha256, /^[0-9a-f]{64}$/i);

  await assert.rejects(
    () =>
      handler('verifyPortableBundle', {
        bundlePath,
        options: { passphrase: 'clave-incorrecta' },
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'security-violation',
  );

  const okVerify = (await handler('verifyPortableBundle', {
    bundlePath,
    options: { passphrase },
  })) as PortableBundleVerificationResult;
  assert.equal(okVerify.encrypted, true);
  assert.equal(okVerify.valid, true);
  assert.equal(okVerify.secretsClean, true);

  const preview = (await handler('previewPortableImport', {
    bundlePath,
    options: { passphrase },
  })) as PortableImportPreview;
  assert.equal(preview.canImport, true);
  assert.equal(preview.canAuthorizeActions, false);
  assert.equal(preview.authority, 'imported-untrusted');

  // Importación bloqueada sin confirmImport: true
  await assert.rejects(
    () =>
      handler('importPortableBundle', {
        bundlePath,
        targetDataRoot,
        passphrase,
        confirmImport: false,
      }),
    err => err instanceof DiagnosticsPortableError && err.code === 'security-violation',
  );

  const imported = (await handler('importPortableBundle', {
    bundlePath,
    targetDataRoot,
    passphrase,
    confirmImport: true,
  })) as ImportPortableBundleResult;
  assert.equal(imported.imported, true);
  assert.equal(imported.encrypted, true);
  assert.equal(imported.authority, 'imported-untrusted');
  assert.equal(imported.canAuthorizeActions, false);
  assert.equal(imported.agentTriggered, false);
  assert.ok(imported.revalidationRequired.length > 0);
  assert.equal(existsSync(imported.importedPath), true);
});

test('X-13 Desktop IPC y hooks globales: captura redactada, retención, vista previa y aprobación obligatoria', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-x13-desktop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const dataRoot = join(root, 'state');
  const exportDir = join(root, 'support-out');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(exportDir, { recursive: true });

  const supportService = new SupportBundleService(dataRoot, {
    defaultRetention: { maxLogFiles: 4, maxLogBytes: 512 * 1024, maxTraceAgeDays: 7, maxArtifactBytes: 512 * 1024 },
  });
  const fakeProcess = new EventEmitter() as unknown as GlobalErrorHookTarget;
  const detach = attachDesktopGlobalErrorHooks(supportService, fakeProcess);

  // Simular unhandledRejection y uncaughtExceptionMonitor con datos privados sintéticos
  (fakeProcess as unknown as EventEmitter).emit(
    'unhandledRejection',
    new Error('Fallo en /home/sandbox-user/tmp-secret para contacto.prueba@example.invalid'),
  );
  (fakeProcess as unknown as EventEmitter).emit(
    'uncaughtExceptionMonitor',
    new Error('Monitor fatal sin secuestrar proceso'),
  );
  await new Promise(resolve => setTimeout(resolve, 40));
  detach();

  // Tras detach, nuevas emisiones ya no se registran
  assert.equal((fakeProcess as unknown as EventEmitter).listenerCount('unhandledRejection'), 0);
  assert.equal((fakeProcess as unknown as EventEmitter).listenerCount('uncaughtExceptionMonitor'), 0);

  // Verificar que el log persistido por el hook global ya redactó los datos privados en disco
  const persistedLog = readFileSync(join(supportService.logsDir, 'arconte-support.jsonl'), 'utf8');
  assert.equal(persistedLog.includes('/home/sandbox-user/tmp-secret'), false);
  assert.equal(persistedLog.includes('contacto.prueba@example.invalid'), false);
  assert.match(persistedLog, /Monitor fatal sin secuestrar proceso/);

  const handler = createSupportBundleHandler(supportService);
  const retention = (await handler('applyRetention', { maxLogFiles: 4, maxTraceAgeDays: 7 })) as SupportRetentionReport;
  assert.ok(retention.remainingFiles >= 1);

  const bundleOut = join(exportDir, 'support-desktop.json');
  const preview = (await handler('previewSupportBundle', {
    outputPath: bundleOut,
    notes: 'Revisión Desktop X-13 para nota@example.invalid',
  })) as SupportBundlePreview;
  assert.ok(preview.previewId);
  assert.match(preview.previewSha256, /^[0-9a-f]{64}$/);
  assert.ok(preview.includedLogCount >= 2);
  assert.ok(preview.redactions.totalRedactions >= 1);
  assert.ok(preview.privacyDisclaimer.length > 0);

  // Exportación bloqueada sin aprobación explícita de revisión
  await assert.rejects(
    () =>
      handler('exportSupportBundle', {
        previewId: preview.previewId,
        previewSha256: preview.previewSha256,
        userReviewedAndApproved: false,
      }),
    err => err instanceof SupportBundleError && err.code === 'review-required',
  );

  const exported = (await handler('exportSupportBundle', {
    previewId: preview.previewId,
    previewSha256: preview.previewSha256,
    userReviewedAndApproved: true,
  })) as ExportSupportBundleResult;
  assert.equal(existsSync(exported.exportedPath), true);
  assert.match(exported.bundleSha256, /^[0-9a-f]{64}$/);

  const rawExported = readFileSync(exported.exportedPath, 'utf8');
  assert.equal(rawExported.includes('/home/sandbox-user/tmp-secret'), false);
  assert.equal(rawExported.includes('contacto.prueba@example.invalid'), false);
});
