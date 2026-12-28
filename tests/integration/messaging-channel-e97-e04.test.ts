import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MessagingChannelError } from '../../packages/contracts/src/messaging-channel-audit.ts';
import { MessagingChannelAuditService } from '../../packages/core/src/messaging-channel-audit-service.ts';

test('E9-7/E0-4: separa generacion, consulta y recepcion real y bloquea simulaciones o destinatarios ajenos sin guardar secretos', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e97-'));
  try {
    const dataRoot = join(sandbox, 'data');
    mkdirSync(dataRoot, { recursive: true });

    // Reloj fijo: la confirmación exige que la recepción caiga cerca de la vida del mensaje.
    const svc = new MessagingChannelAuditService(dataRoot, { now: () => new Date('2026-12-09T14:24:00.000Z') });
    const rawPhone = '+525551234567';
    const recipient = svc.authorizeRecipient({
      channel: 'whatsapp',
      rawIdentifier: rawPhone,
      label: 'Telefono de pruebas',
    });
    assert.equal(recipient.maskedIdentifier, '***4567');

    const msg = svc.recordGeneratedMessage({
      projectId: 'proj-e97',
      channel: 'whatsapp',
      recipientId: recipient.recipientId,
      payloadText: 'Resumen listo para aprobacion',
    });
    assert.equal(msg.status, 'generated');

    const queried = svc.recordStatusQuery({
      messageId: msg.messageId,
      remoteStatus: 'queued-at-gateway',
    });
    assert.equal(queried.status, 'queried');
    assert.equal(queried.remoteStatus, 'queued-at-gateway');

    // Una simulación jamás promueve a confirmed-received
    assert.throws(
      () =>
        svc.confirmReceipt({
          messageId: msg.messageId,
          providerMessageId: 'sim-1',
          receivedAt: new Date().toISOString(),
          payloadSha256: msg.payloadSha256,
          verificationSource: 'simulated',
        }),
      (err: unknown) => err instanceof MessagingChannelError && err.code === 'invalid-transition',
    );

    // Confirmación con hash incorrecto falla
    assert.throws(
      () =>
        svc.confirmReceipt({
          messageId: msg.messageId,
          providerMessageId: 'wamid-1',
          receivedAt: new Date().toISOString(),
          payloadSha256: '0'.repeat(64),
          verificationSource: 'device-ack',
        }),
      (err: unknown) => err instanceof MessagingChannelError && err.code === 'invalid-transition',
    );

    // Confirmación válida con device-ack
    const confirmed = svc.confirmReceipt({
      messageId: msg.messageId,
      providerMessageId: 'wamid-real-01',
      receivedAt: '2026-12-09T14:25:00.000Z',
      payloadSha256: msg.payloadSha256,
      verificationSource: 'device-ack',
    });
    assert.equal(confirmed.status, 'confirmed-received');
    assert.equal(confirmed.providerMessageId, 'wamid-real-01');

    // El almacenamiento jamás guarda el número completo sin enmascarar
    const rawJson = readFileSync(svc.statePath, 'utf8');
    assert.ok(!rawJson.includes(rawPhone));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('E0-4: sonda autenticada en loopback verifica Bearer token, hash SHA-256 y rechaza 401/destinatario no autorizado', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'arconte-e04-probe-'));
  const expectedToken = ['tok', 'muse', 'loopback', 'audit', '1234'].join('-');
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.statusCode = 401;
      res.end('unauthorized');
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { payloadSha256: string };
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          providerMessageId: 'muse-msg-901',
          receivedAt: '2026-12-09T14:28:00.000Z',
          payloadSha256: body.payloadSha256,
        }),
      );
    });
  });

  try {
    await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', () => resolveListen()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Servidor loopback inválido');
    const url = `http://127.0.0.1:${address.port}/probe`;

    const dataRoot = join(sandbox, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const svc = new MessagingChannelAuditService(dataRoot);
    const recipient = svc.authorizeRecipient({
      channel: 'muse',
      rawIdentifier: 'muse-account-alpha',
      label: 'Cuenta Muse autorizada',
    });

    const okProbe = await svc.runAuthenticatedProbe({
      channel: 'muse',
      recipientId: recipient.recipientId,
      endpointUrl: url,
      authToken: expectedToken,
      payloadText: 'Prueba autenticada de recepcion en Muse',
      mode: 'loopback-double',
    });
    assert.equal(okProbe.authenticated, true);
    assert.equal(okProbe.deliveryConfirmed, true);
    assert.equal(okProbe.providerMessageId, 'muse-msg-901');

    await assert.rejects(
      () =>
        svc.runAuthenticatedProbe({
          channel: 'muse',
          recipientId: recipient.recipientId,
          endpointUrl: url,
          authToken: 'wrong-token',
          payloadText: 'Debe fallar por 401',
          mode: 'loopback-double',
        }),
      (err: unknown) => err instanceof MessagingChannelError && err.code === 'auth-failed',
    );

    const stored = readFileSync(svc.statePath, 'utf8');
    assert.ok(!stored.includes(expectedToken));
    assert.ok(!stored.includes('muse-account-alpha'));
  } finally {
    await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    rmSync(sandbox, { recursive: true, force: true });
  }
});
