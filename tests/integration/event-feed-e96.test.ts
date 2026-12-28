import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { EventFeedError } from '../../packages/contracts/src/event-feed.ts';
import { createLoopbackEventFeedServer, EventFeedService } from '../../packages/core/src/event-feed-service.ts';

const SYNTH_SECRET = ['Evt', 'Feed', 'Secret', '3301'].join('_');

test('E9-6: cola persistente paginada por cursor con redacción, alcance y servidor loopback autenticado', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-event-feed-e96-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  mkdirSync(dataRoot, { recursive: true });

  const service = new EventFeedService(dataRoot, { now: () => new Date('2026-12-09T12:35:00.000Z') });

  const issued = service.issueToken({
    label: 'lector-alpha',
    allowedTopics: ['task.updated', 'qa.result'],
    allowedProjects: ['proj-alpha'],
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
  const storedRaw = readFileSync(service.statePath, 'utf8');
  assert.equal(storedRaw.includes(issued.token), false);

  const e1 = service.publishEvent({
    topic: 'task.updated',
    projectId: 'proj-alpha',
    severity: 'info',
    summary: `Tarea ejecutada api_key=${SYNTH_SECRET}`,
    payload: { count: 1, credential: SYNTH_SECRET },
  });
  service.publishEvent({
    topic: 'task.updated',
    projectId: 'proj-secret',
    severity: 'warning',
    summary: 'Evento de otro proyecto que no debe filtrarse',
  });
  const e3 = service.publishEvent({
    topic: 'qa.result',
    projectId: 'proj-alpha',
    severity: 'info',
    summary: 'QA aprobado',
  });
  const e4 = service.publishEvent({
    topic: 'qa.result',
    projectId: 'proj-alpha',
    severity: 'error',
    summary: 'Alerta final',
  });

  assert.equal(e1.summary.includes(SYNTH_SECRET), false);
  assert.equal(JSON.stringify(e1.payload).includes(SYNTH_SECRET), false);
  assert.match(e1.checksumSha256, /^[a-f0-9]{64}$/);
  assert.equal(readFileSync(service.statePath, 'utf8').includes(SYNTH_SECRET), false);

  // Paginación por cursor filtrada al proyecto autorizado.
  const page1 = service.queryByCursor({ token: issued.token, cursor: 0, limit: 2 });
  assert.deepEqual(page1.events.map(e => e.seq), [e1.seq, e3.seq]);
  assert.equal(page1.nextCursor, e3.seq);
  assert.equal(page1.hasMore, true);

  const page2 = service.queryByCursor({ token: issued.token, cursor: page1.nextCursor, limit: 2 });
  assert.deepEqual(page2.events.map(e => e.seq), [e4.seq]);
  assert.equal(page2.hasMore, false);

  assert.throws(
    () => service.queryByCursor({ token: issued.token, cursor: 0, projectId: 'proj-secret' }),
    (err: unknown) => err instanceof EventFeedError && err.code === 'forbidden-scope',
  );
  assert.throws(
    () => service.queryByCursor({ token: 'invalido', cursor: 0 }),
    (err: unknown) => err instanceof EventFeedError && err.code === 'unauthorized',
  );

  // Prueba HTTP real sobre loopback (127.0.0.1:0).
  const server = createLoopbackEventFeedServer(service);
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', () => resolveListen()));
  t.after(() => new Promise<void>(resolveClose => server.close(() => resolveClose())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const unauthRes = await fetch(`${baseUrl}/events?cursor=0`);
  assert.equal(unauthRes.status, 401);

  const forbiddenRes = await fetch(`${baseUrl}/events?cursor=0&projectId=proj-secret`, {
    headers: { Authorization: `Bearer ${issued.token}` },
  });
  assert.equal(forbiddenRes.status, 403);

  const okRes = await fetch(`${baseUrl}/events?cursor=0&limit=2`, {
    headers: { Authorization: `Bearer ${issued.token}` },
  });
  assert.equal(okRes.status, 200);
  const body = (await okRes.json()) as { events: Array<{ seq: number }>; hasMore: boolean };
  assert.deepEqual(body.events.map(e => e.seq), [e1.seq, e3.seq]);
  assert.equal(body.hasMore, true);

  service.revokeToken(issued.tokenId);
  const revokedRes = await fetch(`${baseUrl}/events?cursor=0`, {
    headers: { Authorization: `Bearer ${issued.token}` },
  });
  assert.equal(revokedRes.status, 401);
});
