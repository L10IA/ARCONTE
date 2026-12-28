import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ArconteHubService } from '../../packages/core/src/arconte-hub-service.ts';
import {
  ARCONTE_HUB_ENDPOINT_FILE,
  ArconteHubTransport,
  readArconteHubEndpoint,
  type ArconteHubEndpointRecord,
} from '../../packages/core/src/arconte-hub-transport.ts';

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

function call(
  endpoint: ArconteHubEndpointRecord,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Reply> {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: endpoint.port,
        method,
        path,
        headers: {
          Authorization: `Bearer ${endpoint.token}`,
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
          ...(payload && !headers['Transfer-Encoding'] ? { 'Content-Length': String(payload.length) } : {}),
          ...headers,
        },
      },
      res => {
        const parts: Buffer[] = [];
        res.on('data', chunk => parts.push(chunk as Buffer));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(parts).toString('utf8')) });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function setup(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const dataRoot = join(root, 'data');
  const barRoot = join(root, 'bar');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(barRoot, { recursive: true });
  const projects = [{ id: 'proj-alpha', name: 'Proyecto Alpha', root: join(root, 'alpha') }];
  const service = new ArconteHubService(dataRoot, { getProjects: () => projects });
  const endpointPath = join(dataRoot, 'local-bridge', ARCONTE_HUB_ENDPOINT_FILE);
  let received = 0;
  const transport = new ArconteHubTransport({
    service,
    endpointPath,
    fileSourceRoots: [barRoot],
    onReceived: () => {
      received += 1;
    },
  });
  return { root, dataRoot, barRoot, service, endpointPath, transport, received: () => received };
}

test('E8-4: el transporte solo existe con el conector activado y revocar borra el archivo de encuentro', async () => {
  const ctx = setup('arconte-hub-transport-life-');
  try {
    await ctx.transport.sync(false);
    assert.equal(existsSync(ctx.endpointPath), false, 'desactivado no publica puerto ni llave');

    await ctx.service.setConnectorEnabled(true);
    await ctx.transport.sync(true);
    const endpoint = readArconteHubEndpoint(ctx.endpointPath);
    assert.ok(endpoint, 'activado publica el archivo de encuentro');
    assert.equal(endpoint.host, '127.0.0.1');
    assert.equal(endpoint.port, ctx.transport.port);
    assert.ok(endpoint.token.length >= 40, 'llave aleatoria de 32 bytes');
    assert.equal(endpoint.pid, process.pid);

    await ctx.transport.sync(true); // idempotente: no reabre ni cambia la llave
    assert.equal(readArconteHubEndpoint(ctx.endpointPath)?.token, endpoint.token);

    const hello = await call(endpoint, 'GET', '/v1/hello');
    assert.equal(hello.status, 200);
    assert.equal(hello.body.enabled, true);
    assert.deepEqual(hello.body.projects, [{ id: 'proj-alpha', name: 'Proyecto Alpha' }]);
    assert.ok(!JSON.stringify(hello.body).includes(ctx.root), 'no expone rutas del perfil');

    await ctx.service.setConnectorEnabled(false);
    await ctx.transport.sync(false);
    assert.equal(existsSync(ctx.endpointPath), false, 'revocar borra el archivo');
    assert.equal(ctx.transport.listening, false);
    await assert.rejects(call(endpoint, 'GET', '/v1/hello'), 'el puerto deja de responder');
  } finally {
    await ctx.transport.stop();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('E8-4: un fallo al publicar cierra el puerto, revierte la activación y permite reintentar', { timeout: 30000 }, async () => {
  const ctx = setup('arconte-hub-transport-retry-');
  try {
    await ctx.service.setConnectorEnabled(true);
    // Un directorio en lugar del archivo impide la escritura incluso con permisos elevados.
    mkdirSync(ctx.endpointPath);
    await assert.rejects(ctx.transport.sync(true));
    assert.equal(ctx.transport.listening, false);
    assert.equal(ctx.transport.port, null);
    assert.equal((await ctx.service.getSnapshot()).enabled, false);
    await ctx.transport.stop();
    rmSync(ctx.endpointPath, { recursive: true });
    await ctx.service.setConnectorEnabled(true);
    await ctx.transport.sync(true);
    assert.ok(readArconteHubEndpoint(ctx.endpointPath));
  } finally {
    ctx.transport.stopSync();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('E8-4: salir durante el arranque no publica un archivo tardío', async () => {
  const ctx = setup('arconte-hub-transport-quit-');
  try {
    const started = ctx.transport.start();
    ctx.transport.stopSync();
    await started;
    assert.equal(ctx.transport.listening, false);
    assert.equal(existsSync(ctx.endpointPath), false);
  } finally {
    await ctx.transport.stop();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('E8-4: dos envíos simultáneos se conservan y ninguno puede deshacer una revocación', async () => {
  const ctx = setup('arconte-hub-concurrent-');
  try {
    const text = { projectId: 'proj-alpha', kind: 'text', content: 'Texto' } as const;
    await ctx.service.setConnectorEnabled(true);
    await Promise.all(['a', 'b'].map(requestId => ctx.service.receiveTextTransfer({ ...text, requestId })));
    const inFlight = ctx.service.receiveTextTransfer({ ...text, requestId: 'c' });
    await Promise.all([assert.rejects(inFlight, { code: 'connector-disabled' }), ctx.service.setConnectorEnabled(false)]);
    const snapshot = await ctx.service.getSnapshot();
    assert.equal(snapshot.enabled, false);
    assert.deepEqual(snapshot.items.map(i => i.requestId).sort(), ['a', 'b']);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('E8-4: un historial lleno rechaza texto y archivos sin perder datos ni impedir la revocación', async () => {
  const ctx = setup('arconte-hub-full-');
  try {
    await ctx.service.setConnectorEnabled(true);
    const text = { projectId: 'proj-alpha', kind: 'text', content: 'á' } as const;
    await ctx.service.receiveTextTransfer({ ...text, requestId: 'original' });
    const saved = JSON.parse(readFileSync(ctx.service.statePath, 'utf8'));
    const free = 8 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(saved, null, 2) + '\n') - 1;
    saved.items[0].content += 'á'.repeat(Math.floor(free / 2)) + 'x'.repeat(free % 2);
    writeFileSync(ctx.service.statePath, JSON.stringify(saved, null, 2) + '\n');
    await ctx.transport.sync(true);
    const endpoint = readArconteHubEndpoint(ctx.endpointPath)!;
    const reply = await call(endpoint, 'POST', '/v1/text', { ...text, requestId: 'full' });
    assert.equal(reply.status, 413);
    const sourcePath = join(ctx.barRoot, 'foto.png');
    writeFileSync(sourcePath, 'foto');
    await assert.rejects(ctx.service.receiveFileTransfer({
      requestId: 'image', sourcePath, mode: 'copy', projectId: text.projectId,
    }), { code: 'payload-too-large' });
    assert.equal(existsSync(join(ctx.dataRoot, 'local-bridge', 'files', 'image-foto.png')), false);
    await ctx.service.setConnectorEnabled(false);
    const after = await ctx.service.getSnapshot();
    assert.equal(after.enabled, false);
    assert.deepEqual(after.items, saved.items);
  } finally {
    await ctx.transport.stop();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('E8-4: un identificador usado no puede confirmar otro proyecto, contenido o tipo', async () => {
  const ctx = setup('arconte-hub-reused-id-');
  try {
    const service = new ArconteHubService(ctx.dataRoot, { projects: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
    await service.setConnectorEnabled(true);
    const text = { projectId: 'a', requestId: 'retry', kind: 'text', content: 'Uno' } as const;
    await service.receiveTextTransfer(text);
    await assert.rejects(service.receiveTextTransfer({ ...text, projectId: 'b' }), { code: 'invalid-input' });
    await assert.rejects(service.receiveTextTransfer({ ...text, content: 'Dos' }), { code: 'invalid-input' });
    await assert.rejects(service.receiveFileTransfer({
      projectId: 'a', requestId: 'retry', mode: 'copy', sourcePath: join(ctx.barRoot, 'image.png'),
    }), { code: 'invalid-input' });
    assert.equal((await service.getSnapshot()).items.length, 1);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('E8-4 H1: texto del Hub entra como borrador sin agentes, con reintento idempotente y errores explícitos', async () => {
  const ctx = setup('arconte-hub-transport-text-');
  try {
    await ctx.service.setConnectorEnabled(true);
    await ctx.transport.sync(true);
    const endpoint = readArconteHubEndpoint(ctx.endpointPath)!;

    const payload = { requestId: 'hub-clip-001', projectId: 'proj-alpha', kind: 'markdown', title: 'Nota', content: '# Idea\nTexto copiado' };
    const first = await call(endpoint, 'POST', '/v1/text', payload);
    assert.equal(first.status, 200);
    assert.equal(first.body.deduplicated, false);
    const again = await call(endpoint, 'POST', '/v1/text', payload);
    assert.equal(again.status, 200);
    assert.equal(again.body.deduplicated, true, 'el reintento tras una desconexión no duplica');
    assert.equal(ctx.received(), 1, 'solo avisa a Desktop una vez');

    const snapshot = await ctx.service.getSnapshot();
    assert.equal(snapshot.items.length, 1);
    assert.equal(snapshot.items[0]!.agentTriggered, false);
    assert.equal(snapshot.items[0]!.authority, 'imported-untrusted');

    const unknown = await call(endpoint, 'POST', '/v1/text', { ...payload, requestId: 'hub-clip-002', projectId: 'no-existe' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'project-not-found');

    const unsafeLink = await call(endpoint, 'POST', '/v1/text', { ...payload, requestId: 'hub-clip-003', kind: 'link', content: 'javascript:alert(1)' });
    assert.equal(unsafeLink.status, 400);

    const tooBig = await call(endpoint, 'POST', '/v1/text', { ...payload, requestId: 'hub-clip-004', content: 'x'.repeat(300 * 1024) });
    assert.equal(tooBig.status, 413);
    const streamed = await call(endpoint, 'POST', '/v1/text',
      { ...payload, requestId: 'hub-clip-stream', content: 'x'.repeat(300 * 1024) },
      { 'Transfer-Encoding': 'chunked' });
    assert.equal(streamed.status, 413);
    assert.equal(streamed.body.code, 'payload-too-large');

    const cancel = await call(endpoint, 'POST', '/v1/cancel', { requestId: 'hub-clip-005' });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.cancelled, false);
    assert.equal((await ctx.service.getSnapshot()).items.length, 1, 'cancelar y los rechazos no escriben');

    const query = await call(endpoint, 'POST', '/v1/query', { query: 'idea' });
    assert.equal(query.status, 200);
    assert.equal((query.body.items as unknown[]).length, 1);
  } finally {
    await ctx.transport.stop();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('E8-4: rechaza llave equivocada, Origin de navegador, Host alterado, rutas desconocidas y conector revocado', async () => {
  const ctx = setup('arconte-hub-transport-auth-');
  try {
    await ctx.service.setConnectorEnabled(true);
    await ctx.transport.sync(true);
    const endpoint = readArconteHubEndpoint(ctx.endpointPath)!;
    const text = { requestId: 'hub-x', projectId: 'proj-alpha', kind: 'text', content: 'hola' };

    const wrongToken = await call({ ...endpoint, token: (endpoint.token.startsWith('A') ? 'B' : 'A') + endpoint.token.slice(1) }, 'POST', '/v1/text', text);
    assert.equal(wrongToken.status, 403);
    const fromBrowser = await call(endpoint, 'POST', '/v1/text', text, { Origin: 'https://ejemplo.test' });
    assert.equal(fromBrowser.status, 403);
    const rebinding = await call(endpoint, 'POST', '/v1/text', text, { Host: 'arconte.test:80' });
    assert.equal(rebinding.status, 403);
    const unknownRoute = await call(endpoint, 'POST', '/v1/run-agent', text);
    assert.equal(unknownRoute.status, 404);
    assert.equal((await ctx.service.getSnapshot()).items.length, 0);

    // Revocado en el servicio aunque el transporte siga vivo: el servicio cierra igual.
    await ctx.service.setConnectorEnabled(false);
    const revoked = await call(endpoint, 'POST', '/v1/text', text);
    assert.equal(revoked.status, 409);
    assert.equal(revoked.body.code, 'connector-disabled');
  } finally {
    await ctx.transport.stop();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('E8-4 H2: archivos solo desde la carpeta de datos del Hub, con copia verificada', async () => {
  const ctx = setup('arconte-hub-transport-file-');
  try {
    await ctx.service.setConnectorEnabled(true);
    await ctx.transport.sync(true);
    const endpoint = readArconteHubEndpoint(ctx.endpointPath)!;

    const inside = join(ctx.barRoot, 'clipboard-images', 'captura.png');
    mkdirSync(join(ctx.barRoot, 'clipboard-images'), { recursive: true });
    writeFileSync(inside, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const outside = join(ctx.root, 'privado.txt');
    writeFileSync(outside, 'no debe salir');

    const ok = await call(endpoint, 'POST', '/v1/file', { requestId: 'hub-img-1', projectId: 'proj-alpha', sourcePath: inside, mode: 'copy' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const stored = (await ctx.service.getSnapshot()).items[0];
    assert.equal(stored?.entryType, 'file-transfer');
    assert.deepEqual(readFileSync((stored as { storedPath: string }).storedPath), readFileSync(inside));

    const denied = await call(endpoint, 'POST', '/v1/file', { requestId: 'hub-file-2', projectId: 'proj-alpha', sourcePath: outside, mode: 'copy' });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'unsafe-source');
    const traversal = await call(endpoint, 'POST', '/v1/file', { requestId: 'hub-file-3', projectId: 'proj-alpha', sourcePath: join(ctx.barRoot, '..', 'privado.txt'), mode: 'copy' });
    assert.equal(traversal.status, 403);
    assert.equal((await ctx.service.getSnapshot()).items.length, 1);
  } finally {
    await ctx.transport.stop();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('E8-4: sin raíces del Hub, la entrega de archivos queda cerrada', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-hub-transport-noroot-'));
  try {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const service = new ArconteHubService(dataRoot, { projects: [{ id: 'p', name: 'P' }] });
    await service.setConnectorEnabled(true);
    const transport = new ArconteHubTransport({ service, endpointPath: join(dataRoot, 'local-bridge', ARCONTE_HUB_ENDPOINT_FILE) });
    await transport.sync(true);
    try {
      const endpoint = readArconteHubEndpoint(join(dataRoot, 'local-bridge', ARCONTE_HUB_ENDPOINT_FILE))!;
      const file = join(root, 'a.txt');
      writeFileSync(file, 'a');
      const reply = await call(endpoint, 'POST', '/v1/file', { requestId: 'r1', projectId: 'p', sourcePath: file, mode: 'reference' });
      assert.equal(reply.status, 403);
    } finally {
      await transport.stop();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
