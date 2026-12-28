import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SupportBundleError } from '../../packages/contracts/src/support-bundle.ts';
import { PRIVACY_PATTERNS_DISCLAIMER } from '../../packages/core/src/privacy-redaction.ts';
import { SupportBundleService } from '../../packages/core/src/support-bundle-service.ts';

function makeWorkspace(t: TestContext) {
  const sysTmp = resolve(tmpdir());
  const base = mkdtempSync(join(sysTmp, 'arconte-x13-support-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), sysTmp);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  const exportDir = join(base, 'exports');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(exportDir, { recursive: true });
  return { base, dataRoot, exportDir };
}

test('X-13: una línea cortada en el límite de lectura se omite de la previsualización', async t => {
  const w = makeWorkspace(t);
  const service = new SupportBundleService(w.dataRoot);
  const completeLine = 'Diagnóstico completo\n';
  const limit = 4 * 1024 * 1024;
  writeFileSync(join(service.diagnosticsDir, 'grande.txt'),
    completeLine + 'x'.repeat(limit - Buffer.byteLength(completeLine)) + 'línea incompleta');

  const preview = await service.previewSupportBundle({ outputPath: join(w.exportDir, 'soporte.json') });
  assert.equal(preview.fileExcerpts.find(file => file.relativePath === 'diagnostics/grande.txt')?.previewText, completeLine);
  assert.equal(preview.files.find(file => file.relativePath === 'diagnostics/grande.txt')?.sizeBytes, Buffer.byteLength(completeLine));
});

test('X-13: recordLog y captureUnhandledError redactan rutas privadas y secretos ampliados antes de persistir', async t => {
  const w = makeWorkspace(t);
  const syntheticKey = ['nv', 'api-', 'test', '0123456789abcdef'.repeat(2)].join('');
  const syntheticHeader = ['Bea', 'rer ', 'secreto_sintetico_12345678'].join('');
  const syntheticJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJzaW50In0', 'c2lnbmF0dXJhX3NpbnRldGljYQ'].join('.');
  const syntheticUrl = ['postgres://usu_sint:', 'ClaveSint99', '@db.ejemplo.test:5432/app'].join('');
  const syntheticHf = ['hf_', 'SinteticoAbCdEfGhIjKlMnOpQrStUvWxYz01'].join('');
  const service = new SupportBundleService(w.dataRoot);

  const recorded = await service.recordLog({
    level: 'warn',
    source: 'worker-runner',
    message: `Fallo en C:\\Users\\persona_sint\\secretos llave ${syntheticKey} jwt=${syntheticJwt} hf=${syntheticHf} ${syntheticUrl}`,
    metadata: {
      auth: syntheticHeader,
      linuxPath: '/Users/persona_sint/project',
      envStyle: ['DB_PASSWORD=', 'SecretoEnv99'].join(''),
      'C:\\Users\\persona_sint\\repo': 'ruta-en-clave',
    },
  });

  assert.doesNotMatch(recorded.message, /persona_sint|test0123456789|c2lnbmF0dXJhX3NpbnRldGljYQ|ClaveSint99|SinteticoAbCd/);
  assert.match(recorded.message, /<PRIVATE_PATH>|<USER_HOME>/);

  const errWithCause = new Error(`Error en /home/privado/arconte con ${syntheticUrl}`);
  (errWithCause as { cause?: unknown }).cause = { accessToken: 'secreto-cause-x13' };
  await service.captureUnhandledError('unhandledRejection', errWithCause);

  // Tipos no serializables por JSON estándar no deben lanzar en recordLog
  const circular: Record<string, unknown> = { ok: 1 };
  circular.self = circular;
  await service.recordLog({
    level: 'info',
    source: 'resilience',
    message: 'Objetos especiales en metadata',
    metadata: {
      dateOk: new Date('2026-12-02T12:00:00.000Z'),
      dateInvalid: new Date('bad-date'),
      mapVal: new Map([['password', 'secreto-en-map']]),
      bigIntVal: 9876543210987654321n,
      circular,
    },
  });

  const logRaw = readFileSync(join(service.logsDir, 'arconte-support.jsonl'), 'utf8');
  assert.doesNotMatch(
    logRaw,
    /persona_sint|test0123456789|secreto_sintetico_12345678|privado|SecretoEnv99|secreto-cause-x13|secreto-en-map/,
  );
  assert.match(logRaw, /unhandledRejection/);
});

test('X-13: applyRetention rota logs, aplica retención en diagnostics/previews/traces/artifacts y sobrevive a líneas JSONL truncadas y > maxLogBytes', async t => {
  const w = makeWorkspace(t);
  let clockMs = Date.UTC(2026, 11, 1, 12, 0, 0);
  const service = new SupportBundleService(w.dataRoot, {
    now: () => new Date(clockMs),
    defaultRetention: {
      maxLogFiles: 2,
      maxLogBytes: 1024,
      maxTraceAgeDays: 7,
      maxArtifactBytes: 2048,
      maxEntryBytes: 768,
    },
  });

  await assert.rejects(
    () => service.applyRetention({ maxLogFiles: 0 }),
    err => err instanceof SupportBundleError && err.code === 'invalid-input',
  );
  await assert.rejects(
    () => service.applyRetention({ maxLogBytes: 512 }),
    err => err instanceof SupportBundleError && err.code === 'invalid-input',
  );

  // Entrada sobredimensionada se acota en vez de bloquear; pre-rotación evita superar maxLogBytes
  const oversized = await service.recordLog({
    level: 'warn',
    source: 'oversized-test',
    message: 'Z'.repeat(5000),
  });
  assert.ok(oversized.metadata && oversized.metadata.truncated === true);

  for (let i = 0; i < 6; i++) {
    clockMs += 1_000;
    await service.recordLog({
      level: 'info',
      source: 'retention-test',
      message: `entrada-${i}-` + 'x'.repeat(300),
    });
  }

  // Simular línea JSONL truncada sin salto de línea al final: el siguiente recordLog no debe perderse
  const activeLog = join(service.logsDir, 'arconte-support.jsonl');
  writeFileSync(activeLog, readFileSync(activeLog, 'utf8') + '{"level":"info","broken":', 'utf8');
  await service.recordLog({
    level: 'info',
    source: 'after-crash',
    message: 'registro-valido-posterior',
  });

  const previewCheck = await service.previewSupportBundle({ outputPath: join(w.exportDir, 'recover.json') });
  assert.ok(previewCheck.logExcerpt.some(entry => entry.message === 'registro-valido-posterior'));

  // Trazas, diagnósticos y artefactos antiguos/sobredimensionados se podan
  const oldTrace = join(service.tracesDir, 'old-trace.json');
  writeFileSync(oldTrace, '{"trace":true}', 'utf8');
  const oldDiag = join(service.diagnosticsDir, 'old-diag.json');
  writeFileSync(oldDiag, '{"diag":true}', 'utf8');
  const oldTime = new Date(clockMs - 30 * 24 * 60 * 60 * 1000);
  utimesSync(oldTrace, oldTime, oldTime);
  utimesSync(oldDiag, oldTime, oldTime);

  const bigArtifact = join(service.testArtifactsDir, 'oversized-video.bin');
  writeFileSync(bigArtifact, Buffer.alloc(4096, 1));

  const keptArtifact = join(service.testArtifactsDir, 'small-video.bin');
  writeFileSync(keptArtifact, Buffer.alloc(128, 2));

  const report = await service.applyRetention();
  assert.ok(report.removedFiles >= 3);
  assert.ok(report.removedBytes >= 4096);
  assert.equal(existsSync(oldTrace), false);
  assert.equal(existsSync(oldDiag), false);
  assert.equal(existsSync(bigArtifact), false);
  assert.equal(existsSync(keptArtifact), true);

  // Verificar límites efectivos en logsDir (<= maxLogFiles rotados y activo <= maxLogBytes)
  const rotatedLogs = readdirSync(service.logsDir).filter(
    name => name.startsWith('arconte-support.') && name !== 'arconte-support.jsonl' && name.endsWith('.jsonl'),
  );
  assert.ok(rotatedLogs.length >= 1, 'debe haberse rotado al menos un archivo de log');
  assert.ok(rotatedLogs.length <= 2, `rotados excede maxLogFiles: ${rotatedLogs.length}`);
  assert.ok(statSync(activeLog).size <= 1024, 'el log activo debe quedar <= maxLogBytes');

  // Expiración automática también en previewsDir y poda por maxTotalBytes al rotar
  const expiredPreview = join(service.previewsDir, 'sb_oldexpired1234.json');
  writeFileSync(expiredPreview, '{}', 'utf8');
  utimesSync(expiredPreview, oldTime, oldTime);
  await service.applyRetention({ maxTotalBytes: 2048 });
  assert.equal(existsSync(expiredPreview), false);
  const totalBytesAfter = [service.logsDir, service.tracesDir, service.testArtifactsDir, service.diagnosticsDir, service.previewsDir]
    .flatMap(dir => readdirSync(dir).map(f => statSync(join(dir, f)).size))
    .reduce((acc, s) => acc + s, 0);
  assert.ok(totalBytesAfter <= 2048, `presupuesto global maxTotalBytes superado: ${totalBytesAfter}`);
});

test('X-13 P2-5/P2-8: arconte-support.jsonl > 32 MiB rota antes de fallar y captureUnhandledError soporta undefined', async t => {
  const w = makeWorkspace(t);
  const service = new SupportBundleService(w.dataRoot);
  const activeLog = join(service.logsDir, 'arconte-support.jsonl');
  const hugeLine = '{"timestamp":"2026-12-01T00:00:00.000Z","level":"info","source":"pre","message":"ok"}\n';
  writeFileSync(activeLog, Buffer.alloc(32 * 1024 * 1024 + 128, 0x20));
  writeFileSync(activeLog, readFileSync(activeLog).subarray(0, 32 * 1024 * 1024).toString('latin1') + '\n' + hugeLine, 'utf8');

  // recordLog y captureUnhandledError(undefined) no deben fallar por superar 32 MiB
  const afterHuge = await service.recordLog({ level: 'info', source: 'recovery', message: 'tras-32mb' });
  assert.equal(afterHuge.message, 'tras-32mb');
  const undefErr = await service.captureUnhandledError('unhandledRejection', undefined);
  assert.equal(undefErr.level, 'error');
  const rotatedCount = readdirSync(service.logsDir).filter(
    n => n.startsWith('arconte-support.') && n !== 'arconte-support.jsonl',
  ).length;
  assert.ok(rotatedCount >= 1);
  assert.ok(statSync(activeLog).size < 1024 * 1024);
});

test('X-13: previewSupportBundle incluye contenido revisable sanitizado (§14.3), redacta notes antes de truncar y detecta adulteración post-preview o cambio de destino', async t => {
  const w = makeWorkspace(t);
  const service = new SupportBundleService(w.dataRoot);
  await service.recordLog({
    level: 'info',
    source: 'diag',
    message: 'Inicio limpio desde C:\\Users\\usuario_demo\\proyecto',
  });
  writeFileSync(
    join(service.diagnosticsDir, 'diag.json'),
    '{"status":"ok","origin":"C:\\\\Users\\\\usuario_demo\\\\workspace"}',
    'utf8',
  );

  const secretAtTail = ['nv', 'api-', 'colaLarga', 'Secre', 'to0123456789abcdef'].join('');
  const outPath = join(w.exportDir, 'soporte-arconte.json');
  const preview = await service.previewSupportBundle({
    outputPath: outPath,
    notes: 'x'.repeat(1985) + ' ' + secretAtTail + ' C:\\Users\\usuario_demo\\nota',
  });

  assert.equal(preview.requiresUserReview, true);
  assert.equal(preview.privacyDisclaimer, PRIVACY_PATTERNS_DISCLAIMER);
  assert.equal(preview.files.length, 2);
  assert.ok(preview.includedLogCount >= 1);
  assert.ok(preview.logExcerpt.some(item => item.source === 'diag'));
  assert.ok(preview.fileExcerpts.some(item => item.relativePath === 'diagnostics/diag.json' && !item.previewText.includes('usuario_demo')));
  assert.ok(preview.notes && !preview.notes.includes('colaLargaSecreto'));
  assert.ok(preview.redactions.totalRedactions >= 3);
  assert.equal(existsSync(outPath), false, 'preview no debe escribir el archivo final');

  await assert.rejects(
    () =>
      service.exportSupportBundle({
        previewId: preview.previewId,
        previewSha256: preview.previewSha256,
        userReviewedAndApproved: false,
      }),
    err => err instanceof SupportBundleError && err.code === 'review-required',
  );

  // Cambiar destinationPath respecto al previsualizado se rechaza
  await assert.rejects(
    () =>
      service.exportSupportBundle({
        previewId: preview.previewId,
        previewSha256: preview.previewSha256,
        userReviewedAndApproved: true,
        destinationPath: join(w.exportDir, 'otro-destino.json'),
      }),
    err => err instanceof SupportBundleError && err.code === 'security-violation',
  );

  await assert.rejects(
    () =>
      service.exportSupportBundle({
        previewId: preview.previewId,
        previewSha256: '0'.repeat(64),
        userReviewedAndApproved: true,
      }),
    err => err instanceof SupportBundleError && err.code === 'security-violation',
  );

  // Adulterar archivo de vista previa pendiente en disco falla recalculando canonical SHA-256
  const pendingPath = join(service.previewsDir, `${preview.previewId}.json`);
  const originalPendingText = readFileSync(pendingPath, 'utf8');
  const parsedPending = JSON.parse(originalPendingText) as { payload: { notes: string | null } };
  parsedPending.payload.notes = 'adulterado-en-disco';
  writeFileSync(pendingPath, JSON.stringify(parsedPending), 'utf8');
  await assert.rejects(
    () =>
      service.exportSupportBundle({
        previewId: preview.previewId,
        previewSha256: preview.previewSha256,
        userReviewedAndApproved: true,
      }),
    err => err instanceof SupportBundleError && err.code === 'security-violation',
  );
  writeFileSync(pendingPath, originalPendingText, 'utf8');

  const exported = await service.exportSupportBundle({
    previewId: preview.previewId,
    previewSha256: preview.previewSha256,
    userReviewedAndApproved: true,
  });
  assert.equal(existsSync(exported.exportedPath), true);
  assert.equal(exported.payload.approvedByUser, true);
  const raw = readFileSync(exported.exportedPath, 'utf8');
  assert.doesNotMatch(raw, /usuario_demo|colaLargaSecreto/);

  // Reutilizar preview consumido falla limpiamente
  await assert.rejects(
    () =>
      service.exportSupportBundle({
        previewId: preview.previewId,
        previewSha256: preview.previewSha256,
        userReviewedAndApproved: true,
      }),
    err => err instanceof SupportBundleError && err.code === 'not-found',
  );
});

test('X-13 seguridad: rechaza rutas relativas, traversal .., UNC, dataRoot, sobrescritura existente y enlaces simbólicos', async t => {
  const w = makeWorkspace(t);
  const service = new SupportBundleService(w.dataRoot);

  await assert.rejects(
    () => service.previewSupportBundle({ outputPath: 'relativo/soporte.json' }),
    err => err instanceof SupportBundleError && err.code === 'unsafe-path',
  );
  await assert.rejects(
    () => service.previewSupportBundle({ outputPath: `${w.exportDir}\\..\\escape.json` }),
    err => err instanceof SupportBundleError && err.code === 'unsafe-path',
  );
  await assert.rejects(
    () => service.previewSupportBundle({ outputPath: '\\\\servidor\\recurso\\soporte.json' }),
    err => err instanceof SupportBundleError && err.code === 'unsafe-path',
  );
  await assert.rejects(
    () => service.previewSupportBundle({ outputPath: join(w.dataRoot, 'interno.json') }),
    err => err instanceof SupportBundleError && err.code === 'unsafe-path',
  );

  const existingFile = join(w.exportDir, 'ya-existe.json');
  writeFileSync(existingFile, '{}', 'utf8');
  await assert.rejects(
    () => service.previewSupportBundle({ outputPath: existingFile }),
    err => err instanceof SupportBundleError && err.code === 'unsafe-path',
  );

  const outsideTarget = join(w.base, 'outside-link.json');
  writeFileSync(outsideTarget, '{}', 'utf8');
  const linkedOut = join(w.exportDir, 'linked.json');
  try {
    symlinkSync(outsideTarget, linkedOut);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
    throw error;
  }
  await assert.rejects(
    () => service.previewSupportBundle({ outputPath: linkedOut }),
    err => err instanceof SupportBundleError && err.code === 'unsafe-path',
  );
});
