import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MessagingChannelError } from '../../packages/contracts/src/messaging-channel-audit.ts';
import { NativeParityError, type ParityRunnerFn } from '../../packages/contracts/src/native-parity.ts';
import { serializeWithinLimit } from '../../packages/core/src/bounded-json-store.ts';
import { MessagingChannelAuditService } from '../../packages/core/src/messaging-channel-audit-service.ts';
import { NativeParityService } from '../../packages/core/src/native-parity-service.ts';
import { ProcessContainmentService } from '../../packages/core/src/process-containment-service.ts';

// Correcciones del dictamen independiente de la Ola 10 (9 de diciembre de 2026).
// Cada prueba reproduce un hallazgo que el código de `ae504ae` dejaba pasar.

const STORE_LIMIT_BYTES = 4 * 1024 * 1024;
const PUBLIC_LOOKUP = async () => [{ address: '203.0.113.10', family: 4 }];

function listenLoopback(handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; port: number }> {
  return new Promise((resolveListen, rejectListen) => {
    const server = createServer(handler);
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        rejectListen(new Error('Servidor loopback inválido'));
        return;
      }
      resolveListen({ server, port: address.port });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise(resolveClose => server.close(() => resolveClose()));
}

function makeSandbox(prefix: string): { sandbox: string; dataRoot: string; workspaceRoot: string } {
  const sandbox = mkdtempSync(join(tmpdir(), prefix));
  const dataRoot = join(sandbox, 'data');
  const workspaceRoot = join(sandbox, 'workspace');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(workspaceRoot, { recursive: true });
  return { sandbox, dataRoot, workspaceRoot };
}

test('almacén acotado: descarta lo más antiguo o falla antes de escribir, nunca produce un archivo ilegible', () => {
  const state = { items: ['a'.repeat(400), 'b'.repeat(400), 'c'.repeat(400)] };
  const json = serializeWithinLimit(state, 700, current => {
    if (current.items.length <= 1) return false;
    current.items.shift();
    return true;
  });
  assert.ok(Buffer.byteLength(json, 'utf8') <= 700);
  assert.deepEqual(JSON.parse(json).items, ['c'.repeat(400)]);

  assert.throws(() => serializeWithinLimit({ items: ['x'.repeat(2000)] }, 700), RangeError);
  assert.throws(
    () => serializeWithinLimit({ items: ['x'.repeat(2000)] }, 700, () => false),
    RangeError,
  );
});

test('contención: loopback-only deja alcanzable el loopback para clientes que respetan el proxy', async () => {
  const { sandbox, dataRoot, workspaceRoot } = makeSandbox('arconte-ola10-loop-');
  let hits = 0;
  const { server, port } = await listenLoopback((_req, res) => {
    hits += 1;
    res.end('ok');
  });
  try {
    const svc = new ProcessContainmentService(dataRoot);
    const envRun = await svc.runContainedProcess({
      projectId: 'proj-ola10',
      workspaceRoot,
      executable: process.execPath,
      args: ['-e', 'console.log(JSON.stringify({ noProxy: process.env.NO_PROXY || "", proxy: process.env.HTTPS_PROXY || "" }))'],
      networkPolicy: 'loopback-only',
    });
    const env = JSON.parse(envRun.stdout.trim()) as { noProxy: string; proxy: string };
    const exempt = env.noProxy.split(',').map(entry => entry.trim());
    assert.equal(env.proxy, 'http://127.0.0.1:0');
    assert.ok(exempt.includes('127.0.0.1'), 'NO_PROXY debe exceptuar 127.0.0.1');
    assert.ok(exempt.includes('localhost'), 'NO_PROXY debe exceptuar localhost');

    const denyRun = await svc.runContainedProcess({
      projectId: 'proj-ola10',
      workspaceRoot,
      executable: process.execPath,
      args: ['-e', 'console.log(JSON.stringify({ noProxy: process.env.NO_PROXY || "" }))'],
      networkPolicy: 'deny-all',
    });
    assert.equal((JSON.parse(denyRun.stdout.trim()) as { noProxy: string }).noProxy, '');

    const curlPath = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'curl.exe');
    if (process.platform === 'win32' && existsSync(curlPath)) {
      const curlRun = await svc.runContainedProcess({
        projectId: 'proj-ola10',
        workspaceRoot,
        executable: curlPath,
        args: ['-s', '-m', '5', '-o', 'NUL', '-w', '%{http_code}', `http://127.0.0.1:${port}/`],
        networkPolicy: 'loopback-only',
        timeoutMs: 10_000,
      });
      assert.equal(curlRun.stdout.trim(), '200');
      assert.equal(hits, 1);
    }
  } finally {
    await closeServer(server);
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('contención: la sonda mide al nieto, declara lo que no mide y no altera el entorno del proceso principal', async () => {
  const { sandbox, dataRoot, workspaceRoot } = makeSandbox('arconte-ola10-probe-');
  const previous = process.env.ARCONTE_TEST_PARENT_SECRET;
  process.env.ARCONTE_TEST_PARENT_SECRET = 'valor-previo-del-proceso';
  try {
    const svc = new ProcessContainmentService(dataRoot);
    const [first, second] = await Promise.all([
      svc.runContainmentProbe({ projectId: 'proj-ola10', workspaceRoot }),
      svc.runContainmentProbe({ projectId: 'proj-ola10', workspaceRoot }),
    ]);
    assert.equal(process.env.ARCONTE_TEST_PARENT_SECRET, 'valor-previo-del-proceso');
    for (const [index, probe] of [first, second].entries()) {
      const treeDetail = probe.details.find(detail => detail.startsWith('Terminación de árbol='));
      assert.equal(probe.credentialBoundaryPassed, true);
      assert.equal(probe.processTreeBoundaryPassed, true, `Sonda ${index + 1} · ${treeDetail ?? 'Sin diagnóstico del árbol de procesos'}`);
      assert.ok(
        probe.details.some(detail => /nieto \d+ terminado=true/.test(detail)),
        `la sonda debe medir al nieto por PID: ${probe.details.join(' | ')}`,
      );
      assert.ok(
        probe.declaredLimits.some(limit => /no una barrera del sistema operativo/.test(limit)),
        'la sonda debe declarar que archivos y red se comprueban como política, no como barrera',
      );
    }
  } finally {
    if (previous === undefined) delete process.env.ARCONTE_TEST_PARENT_SECRET;
    else process.env.ARCONTE_TEST_PARENT_SECRET = previous;
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('contención: salidas grandes no dejan el registro ilegible y los argumentos se guardan redactados', async () => {
  const { sandbox, dataRoot, workspaceRoot } = makeSandbox('arconte-ola10-store-');
  try {
    const svc = new ProcessContainmentService(dataRoot);
    const flood = 'const chunk = "\\n".repeat(64 * 1024); for (let i = 0; i < 20; i += 1) { process.stdout.write(chunk); process.stderr.write(chunk); }';
    let last;
    let firstRunId = '';
    for (let i = 0; i < 20; i += 1) {
      last = await svc.runContainedProcess({
        projectId: 'proj-ola10',
        workspaceRoot,
        executable: process.execPath,
        args: ['-e', flood],
        networkPolicy: 'deny-all',
        maxOutputBytes: 1024 * 1024,
      });
      assert.equal(last.status, 'completed');
      assert.equal(last.truncated, true);
      if (i === 0) firstRunId = last.runId;
    }
    assert.ok(statSync(svc.statePath).size <= STORE_LIMIT_BYTES);
    const runs = new ProcessContainmentService(dataRoot).listRuns('proj-ola10');
    assert.ok(runs.some(run => run.runId === last!.runId), 'la ejecución más reciente debe seguir registrada');
    assert.ok(runs.length < 20, `el tope obliga a rotar: quedaron ${runs.length} de 20`);
    assert.ok(!runs.some(run => run.runId === firstRunId), 'sale primero la ejecución más antigua');

    const dynamicSecret = ['sk', 'proj', 'argumentosecreto123456'].join('-');
    const withSecret = await svc.runContainedProcess({
      projectId: 'proj-ola10',
      workspaceRoot,
      executable: process.execPath,
      args: ['-e', 'process.exit(0)', '--', `--token=${dynamicSecret}`],
      networkPolicy: 'deny-all',
    });
    assert.equal(withSecret.status, 'completed');
    assert.ok(!JSON.stringify(withSecret.args).includes(dynamicSecret));
    assert.ok(!JSON.stringify(svc.listRuns('proj-ola10')).includes(dynamicSecret));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('mensajería: un estado remoto enorme se recorta y el almacén sigue legible', () => {
  const { sandbox, dataRoot } = makeSandbox('arconte-ola10-msg-store-');
  try {
    const svc = new MessagingChannelAuditService(dataRoot);
    const recipient = svc.authorizeRecipient({ channel: 'whatsapp', rawIdentifier: '+5215500000000', label: 'L'.repeat(5000) });
    assert.ok(recipient.label.length <= 120);
    const msg = svc.recordGeneratedMessage({
      projectId: 'proj-ola10',
      channel: 'whatsapp',
      recipientId: recipient.recipientId,
      payloadText: 'hola',
    });
    const queried = svc.recordStatusQuery({ messageId: msg.messageId, remoteStatus: 'x '.repeat(2_300_000) });
    assert.ok((queried.remoteStatus ?? '').length <= 500);
    assert.equal(new MessagingChannelAuditService(dataRoot).listMessages('proj-ola10').length, 1);
    assert.ok(statSync(svc.statePath).size <= STORE_LIMIT_BYTES);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('mensajería: confirmar recepción exige consulta previa, fecha creíble y no se repite', () => {
  const { sandbox, dataRoot } = makeSandbox('arconte-ola10-msg-confirm-');
  try {
    const clock = { now: new Date('2026-12-09T14:20:00.000Z') };
    const svc = new MessagingChannelAuditService(dataRoot, { now: () => clock.now });
    const recipient = svc.authorizeRecipient({ channel: 'whatsapp', rawIdentifier: '+5215500000001', label: 'Pruebas' });
    const msg = svc.recordGeneratedMessage({
      projectId: 'proj-ola10',
      channel: 'whatsapp',
      recipientId: recipient.recipientId,
      payloadText: 'Resumen listo',
    });
    const confirmWith = (overrides: Record<string, unknown>) =>
      svc.confirmReceipt({
        messageId: msg.messageId,
        providerMessageId: 'wamid-01',
        receivedAt: '2026-12-09T14:21:00.000Z',
        payloadSha256: msg.payloadSha256,
        verificationSource: 'device-ack',
        ...overrides,
      } as Parameters<MessagingChannelAuditService['confirmReceipt']>[0]);
    const isTransition = (err: unknown) => err instanceof MessagingChannelError && err.code === 'invalid-transition';
    const isInvalidInput = (err: unknown) => err instanceof MessagingChannelError && err.code === 'invalid-input';

    assert.throws(() => confirmWith({}), isTransition, 'no se confirma sin consulta previa');

    clock.now = new Date('2026-12-09T14:22:00.000Z');
    svc.recordStatusQuery({ messageId: msg.messageId, remoteStatus: 'sent' });

    assert.throws(() => confirmWith({ receivedAt: '2001' }), isInvalidInput, 'fecha sin formato ISO completo');
    assert.throws(() => confirmWith({ receivedAt: '2026-12-08T10:00:00.000Z' }), isInvalidInput, 'recepción anterior al mensaje');
    assert.throws(() => confirmWith({ receivedAt: '2026-12-10T10:00:00.000Z' }), isInvalidInput, 'recepción en el futuro');
    assert.throws(() => confirmWith({ providerMessageId: 'p'.repeat(500) }), isInvalidInput, 'identificador desmedido');
    assert.throws(() => confirmWith({ verificationSource: 'live-probe' }), isTransition, 'live-probe sin recibo de sonda');
    assert.throws(
      () => confirmWith({ verificationSource: 'live-probe', probeId: 'cpr-inexistente' }),
      isTransition,
      'live-probe con recibo desconocido',
    );

    const confirmed = confirmWith({ receivedAt: '2026-12-09T08:21:00.000-06:00' });
    assert.equal(confirmed.status, 'confirmed-received');
    assert.equal(confirmed.receivedAt, '2026-12-09T14:21:00.000Z');

    assert.throws(() => confirmWith({ providerMessageId: 'otro' }), isTransition, 'no se confirma dos veces');
    assert.equal(svc.listMessages('proj-ola10')[0]?.providerMessageId, 'wamid-01');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('mensajería: la sonda no sigue redirecciones, liga el modo al destino y acota la respuesta', async () => {
  const { sandbox, dataRoot } = makeSandbox('arconte-ola10-msg-probe-');
  let redirectedHits = 0;
  const target = await listenLoopback((req, res) => {
    redirectedHits += 1;
    req.resume();
    res.end('{}');
  });
  const origin = await listenLoopback((req, res) => {
    req.resume();
    if (req.url === '/enorme') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ providerMessageId: 'x'.repeat(300_000) }));
      return;
    }
    res.statusCode = 307;
    res.setHeader('Location', `http://127.0.0.1:${target.port}/otro`);
    res.end();
  });
  try {
    const svc = new MessagingChannelAuditService(dataRoot);
    const recipient = svc.authorizeRecipient({ channel: 'muse', rawIdentifier: 'cuenta-muse-0001', label: 'Pruebas' });
    const base = {
      channel: 'muse' as const,
      recipientId: recipient.recipientId,
      authToken: ['tok', 'sintetico', 'ola10'].join('-'),
      payloadText: 'mensaje de prueba',
    };
    const isChannelError = (err: unknown) => err instanceof MessagingChannelError;

    await assert.rejects(
      () => svc.runAuthenticatedProbe({ ...base, endpointUrl: `http://127.0.0.1:${origin.port}/sonda`, mode: 'loopback-double' }),
      isChannelError,
    );
    assert.equal(redirectedHits, 0, 'la redirección no debe seguirse');

    await assert.rejects(
      () => svc.runAuthenticatedProbe({ ...base, endpointUrl: `http://127.0.0.1:${origin.port}/sonda`, mode: 'live-connector' }),
      (err: unknown) => err instanceof MessagingChannelError && err.code === 'invalid-input',
      'un destino en loopback no puede declararse conector real',
    );
    await assert.rejects(
      () => svc.runAuthenticatedProbe({ ...base, endpointUrl: 'https://conector.ejemplo.test/sonda', mode: 'loopback-double' }),
      (err: unknown) => err instanceof MessagingChannelError && err.code === 'invalid-input',
      'un destino remoto no puede declararse doble local',
    );

    await assert.rejects(
      () => svc.runAuthenticatedProbe({ ...base, endpointUrl: `http://127.0.0.1:${origin.port}/enorme`, mode: 'loopback-double' }),
      isChannelError,
      'una respuesta desmedida se rechaza',
    );
    assert.equal(svc.listProbes('muse').length, 0);
  } finally {
    await closeServer(origin.server);
    await closeServer(target.server);
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('mensajería: live-probe solo confirma con un recibo de conector real que coincida con el mensaje', async () => {
  const { sandbox, dataRoot } = makeSandbox('arconte-ola10-msg-live-');
  try {
    const clock = { now: new Date('2026-12-09T14:20:00.000Z') };
    const liveConnector: typeof fetch = async (_input, init) => {
      assert.equal(init?.redirect, 'error');
      const body = JSON.parse(String(init?.body)) as { payloadSha256: string };
      return new Response(
        JSON.stringify({ providerMessageId: 'muse-real-77', receivedAt: '2026-12-09T14:21:00.000Z', payloadSha256: body.payloadSha256 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };
    const svc = new MessagingChannelAuditService(dataRoot, { now: () => clock.now, fetchImpl: liveConnector, lookupImpl: PUBLIC_LOOKUP });
    const recipient = svc.authorizeRecipient({ channel: 'muse', rawIdentifier: 'cuenta-muse-0002', label: 'Pruebas' });
    const other = svc.authorizeRecipient({ channel: 'muse', rawIdentifier: 'cuenta-muse-0003', label: 'Otra' });
    const payloadText = 'Entrega verificada por conector';
    const msg = svc.recordGeneratedMessage({ projectId: 'proj-ola10', channel: 'muse', recipientId: recipient.recipientId, payloadText });
    svc.recordStatusQuery({ messageId: msg.messageId, remoteStatus: 'sent' });

    const probeArgs = {
      channel: 'muse' as const,
      endpointUrl: 'https://conector.ejemplo.test/sonda',
      authToken: ['tok', 'sintetico', 'vivo'].join('-'),
      mode: 'live-connector' as const,
    };
    const foreignProbe = await svc.runAuthenticatedProbe({ ...probeArgs, recipientId: other.recipientId, payloadText });
    const otherPayloadProbe = await svc.runAuthenticatedProbe({ ...probeArgs, recipientId: recipient.recipientId, payloadText: 'otro texto' });
    const matchingProbe = await svc.runAuthenticatedProbe({ ...probeArgs, recipientId: recipient.recipientId, payloadText });
    assert.equal(matchingProbe.mode, 'live-connector');
    assert.equal(matchingProbe.endpointHost, 'conector.ejemplo.test', 'el recibo dice contra qué host se sondeó');
    assert.equal(matchingProbe.deliveryConfirmed, true);

    const confirmWith = (probeId: string) =>
      svc.confirmReceipt({
        messageId: msg.messageId,
        providerMessageId: 'muse-real-77',
        receivedAt: '2026-12-09T14:21:00.000Z',
        payloadSha256: msg.payloadSha256,
        verificationSource: 'live-probe',
        probeId,
      });
    const isTransition = (err: unknown) => err instanceof MessagingChannelError && err.code === 'invalid-transition';
    assert.throws(() => confirmWith(foreignProbe.probeId), isTransition, 'recibo de otro destinatario');
    assert.throws(() => confirmWith(otherPayloadProbe.probeId), isTransition, 'recibo de otra carga útil');

    const confirmed = confirmWith(matchingProbe.probeId);
    assert.equal(confirmed.status, 'confirmed-received');
    assert.equal(confirmed.verificationProbeId, matchingProbe.probeId);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('paridad: un espacio de trabajo que excede la instantánea se rechaza en lugar de compararse a medias', async () => {
  const { sandbox, dataRoot, workspaceRoot } = makeSandbox('arconte-ola10-parity-base-');
  try {
    for (let i = 0; i < 520; i += 1) {
      writeFileSync(join(workspaceRoot, `f${String(i).padStart(3, '0')}.txt`), `v0-${i}`);
    }
    const svc = new NativeParityService(dataRoot);
    let runnerCalls = 0;
    const runner: ParityRunnerFn = async () => {
      runnerCalls += 1;
      return { exitCode: 0, durationMs: 1, inputTokens: null, outputTokens: null, summary: 'ok' };
    };
    await assert.rejects(
      () =>
        svc.runParityComparison({
          projectId: 'proj-ola10',
          accountId: 'cuenta-sintetica',
          modelId: 'modelo',
          taskPrompt: 'tarea',
          baseWorkspaceRoot: workspaceRoot,
          executionMode: 'synthetic-double',
          checks: [{ checkId: 'c1', verify: () => ({ passed: true, detail: 'ok' }) }],
          arconteRunner: runner,
          nativeRunner: runner,
        }),
      (err: unknown) => err instanceof NativeParityError && err.code === 'path-rejected' && /500/.test(err.message),
    );
    assert.equal(runnerCalls, 0, 'no se ejecuta nada sobre una base que no se puede verificar completa');
    assert.equal(svc.listComparisons('proj-ola10').length, 0);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('paridad: marca la instantánea incompleta, no la llama equivalente y solo guarda los campos declarados', async () => {
  const { sandbox, dataRoot, workspaceRoot } = makeSandbox('arconte-ola10-parity-side-');
  try {
    writeFileSync(join(workspaceRoot, 'README.md'), 'base\n');
    const svc = new NativeParityService(dataRoot);
    const checks = [{ checkId: 'c1', verify: () => ({ passed: true, detail: 'ok' }) }];
    const flooding: ParityRunnerFn = async root => {
      for (let i = 0; i < 520; i += 1) writeFileSync(join(root, `gen-${String(i).padStart(3, '0')}.txt`), 'x');
      return { exitCode: 0, durationMs: 5, inputTokens: 10, outputTokens: 5, summary: 'ok', extra: 'campo-no-declarado' } as never;
    };
    const quiet: ParityRunnerFn = async root => {
      writeFileSync(join(root, 'gen-000.txt'), 'x');
      return { exitCode: 0, durationMs: 5, inputTokens: undefined, outputTokens: 7, summary: 'ok' } as never;
    };
    const input = {
      projectId: 'proj-ola10',
      accountId: 'cuenta-sintetica',
      modelId: 'modelo',
      taskPrompt: 'tarea',
      baseWorkspaceRoot: workspaceRoot,
      executionMode: 'synthetic-double' as const,
      checks,
    };
    const record = await svc.runParityComparison({ ...input, arconteRunner: flooding, nativeRunner: quiet });
    assert.equal(record.arconte.snapshotComplete, false);
    assert.equal(record.native.snapshotComplete, true);
    assert.notEqual(record.verdict, 'equivalent');
    assert.ok(!('extra' in record.arconte.outcome));
    assert.equal(record.native.outcome.inputTokens, null);
    assert.equal(record.tokenComparison.nativeTotalTokens, null);
    assert.equal(record.tokenComparison.deltaTokens, null);
    assert.ok(!JSON.stringify(svc.listComparisons('proj-ola10')).includes('campo-no-declarado'));

    const broken: ParityRunnerFn = async () => ({ exitCode: 'cero', durationMs: 1, inputTokens: null, outputTokens: null, summary: 'ok' }) as never;
    await assert.rejects(
      () => svc.runParityComparison({ ...input, arconteRunner: broken, nativeRunner: quiet }),
      (err: unknown) => err instanceof NativeParityError && err.code === 'invalid-input',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

// --- Segunda ronda: hallazgos de la revisión independiente de d38b9e1 (9 de diciembre de 2026) ---

test('contención: el valor de una bandera sensible se redacta aunque vaya en un argumento aparte', async () => {
  const { sandbox, dataRoot, workspaceRoot } = makeSandbox('arconte-ola10-args-');
  try {
    const svc = new ProcessContainmentService(dataRoot);
    const plainSecret = ['hunter2', 'secreto', 'aparte'].join('');
    const hexFixture = Array.from({ length: 32 }, (_, i) => (i % 16).toString(16)).join('');
    const receipt = await svc.runContainedProcess({
      projectId: 'proj-ola10',
      workspaceRoot,
      executable: process.execPath,
      args: ['-e', 'process.exit(0)', '--', '--password', plainSecret, '--api-key', hexFixture, '--nombre', 'visible', '--token'],
      networkPolicy: 'deny-all',
    });
    assert.equal(receipt.status, 'completed');
    const returned = JSON.stringify(receipt.args);
    const stored = JSON.stringify(svc.listRuns('proj-ola10'));
    for (const secret of [plainSecret, hexFixture]) {
      assert.ok(!returned.includes(secret), 'el recibo devuelto no debe llevar el secreto');
      assert.ok(!stored.includes(secret), 'el recibo guardado no debe llevar el secreto');
    }
    assert.ok(receipt.args.includes('--password') && receipt.args.includes('--api-key'), 'las banderas se conservan');
    assert.ok(receipt.args.includes('visible'), 'un argumento corriente no se toca');
    assert.equal(receipt.args.length, 10, 'no se pierde ni se añade ningún argumento');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('contención: la sonda de árbol usa un nieto que solo muere si se termina el árbol', async () => {
  // Control: un nieto corriente muere solo al morir su padre (libuv lo ata a un job en Windows),
  // así que no demuestra nada. Uno separado sobrevive y obliga a que la terminación de árbol funcione.
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const code = 'const { spawn } = require("node:child_process"); const g = spawn(process.execPath, ["-e", "setTimeout(()=>{}, 20000)"], { stdio: "ignore", detached: true, windowsHide: true }); console.log(String(g.pid)); setTimeout(()=>{}, 20000);';
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const grandchildPid = await new Promise<number>(resolvePid => child.stdout.once('data', chunk => resolvePid(Number.parseInt(String(chunk).trim(), 10))));
  try {
    child.kill();
    await new Promise(resolveWait => setTimeout(resolveWait, 1500));
    assert.equal(alive(grandchildPid), true, 'matar solo al hijo no alcanza a un nieto separado');
  } finally {
    try { process.kill(grandchildPid); } catch { /* ya terminó */ }
  }
  const service = readFileSync(new URL('../../packages/core/src/process-containment-service.ts', import.meta.url), 'utf8');
  assert.match(service, /stdio: "ignore", detached: true, windowsHide: true/, 'la sonda debe lanzar el nieto separado');
});

test('mensajería: un loopback disfrazado no se registra como conector real', async () => {
  const { sandbox, dataRoot } = makeSandbox('arconte-ola10-msg-host-');
  try {
    let fetched = 0;
    const neverFetch: typeof fetch = async () => { fetched += 1; throw new Error('no debía salir ninguna petición'); };
    const makeService = (lookupImpl: (hostname: string) => Promise<{ address: string; family: number }[]>) =>
      new MessagingChannelAuditService(dataRoot, { fetchImpl: neverFetch, lookupImpl });
    const svc = makeService(PUBLIC_LOOKUP);
    const recipient = svc.authorizeRecipient({ channel: 'muse', rawIdentifier: 'cuenta-muse-0009', label: 'Pruebas' });
    const base = {
      channel: 'muse' as const,
      recipientId: recipient.recipientId,
      authToken: ['tok', 'sintetico', 'host'].join('-'),
      payloadText: 'mensaje de prueba',
      mode: 'live-connector' as const,
    };
    const invalidInput = (err: unknown) => err instanceof MessagingChannelError && err.code === 'invalid-input';

    for (const endpointUrl of [
      'https://localhost./sonda',
      'https://interno.localhost/sonda',
      'https://127.0.0.2/sonda',
      'https://[::ffff:127.0.0.1]/sonda',
      'https://[::1]/sonda',
      'https://0.0.0.0/sonda',
    ]) {
      await assert.rejects(() => svc.runAuthenticatedProbe({ ...base, endpointUrl }), invalidInput, endpointUrl);
    }

    const resolvesToLoopback = makeService(async () => [{ address: '203.0.113.10', family: 4 }, { address: '127.0.0.1', family: 4 }]);
    await assert.rejects(
      () => resolvesToLoopback.runAuthenticatedProbe({ ...base, endpointUrl: 'https://parece-publico.ejemplo.test/sonda' }),
      (err: unknown) => invalidInput(err) && /resuelve a loopback/.test((err as Error).message),
    );
    const mappedLoopback = makeService(async () => [{ address: '::ffff:127.0.0.1', family: 6 }]);
    await assert.rejects(() => mappedLoopback.runAuthenticatedProbe({ ...base, endpointUrl: 'https://otro.ejemplo.test/sonda' }), invalidInput);

    const unresolvable = makeService(async () => { throw new Error('ENOTFOUND'); });
    await assert.rejects(
      () => unresolvable.runAuthenticatedProbe({ ...base, endpointUrl: 'https://no-existe.ejemplo.test/sonda' }),
      (err: unknown) => err instanceof MessagingChannelError && err.code === 'connector-error',
    );
    assert.equal(fetched, 0, 'ninguno de estos casos debe llegar a enviar la sonda');
    assert.equal(svc.listProbes('muse').length, 0);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('mensajería: el acuse y la confirmación exigen una fecha ISO real, y un fallo del conector no es invalid-state', async () => {
  const { sandbox, dataRoot } = makeSandbox('arconte-ola10-msg-fecha-');
  let receivedAt = '2001';
  let status = 200;
  const double = await listenLoopback((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ providerMessageId: 'doble-1', receivedAt, payloadSha256: (JSON.parse(body) as { payloadSha256: string }).payloadSha256 }));
    });
  });
  try {
    const clock = { now: new Date('2026-03-02T10:00:30.000Z') };
    const svc = new MessagingChannelAuditService(dataRoot, { now: () => clock.now });
    const recipient = svc.authorizeRecipient({ channel: 'muse', rawIdentifier: 'cuenta-muse-0010', label: 'Pruebas' });
    const probe = {
      channel: 'muse' as const,
      recipientId: recipient.recipientId,
      endpointUrl: `http://127.0.0.1:${double.port}/sonda`,
      authToken: ['tok', 'sintetico', 'fecha'].join('-'),
      payloadText: 'mensaje de prueba',
      mode: 'loopback-double' as const,
    };
    for (const bad of ['2001', '1', 'ayer', '2026-02-30T10:00:00Z']) {
      receivedAt = bad;
      assert.equal((await svc.runAuthenticatedProbe(probe)).deliveryConfirmed, false, `receivedAt=${bad}`);
    }
    receivedAt = '2026-03-02T10:00:00Z';
    assert.equal((await svc.runAuthenticatedProbe(probe)).deliveryConfirmed, true);

    status = 500;
    await assert.rejects(
      () => svc.runAuthenticatedProbe(probe),
      (err: unknown) => err instanceof MessagingChannelError && err.code === 'connector-error',
      'un HTTP 500 es un fallo del conector, no un estado inválido del registro',
    );

    const msg = svc.recordGeneratedMessage({ projectId: 'proj-ola10', channel: 'muse', recipientId: recipient.recipientId, payloadText: 'entrega' });
    svc.recordStatusQuery({ messageId: msg.messageId, remoteStatus: 'sent' });
    assert.throws(
      () => svc.confirmReceipt({
        messageId: msg.messageId,
        providerMessageId: 'muse-1',
        receivedAt: '2026-02-30T10:00:00Z',
        payloadSha256: msg.payloadSha256,
        verificationSource: 'provider-webhook',
      }),
      (err: unknown) => err instanceof MessagingChannelError && err.code === 'invalid-input',
      'el 30 de febrero no existe: no debe normalizarse al 2 de marzo',
    );
  } finally {
    await closeServer(double.server);
    rmSync(sandbox, { recursive: true, force: true });
  }
});
