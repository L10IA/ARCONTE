import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SecretCipher } from '../../packages/core/src/api-connection-service.ts';
import { LienzoConnectorVault } from '../../packages/core/src/lienzo-connectors-vault.ts';
import { generateElevenLabsSfx, LienzoConnectorError, pollHiggsfieldVideoJob, submitHiggsfieldVideoJob, synthesizeElevenLabsSpeech } from '../../packages/core/src/lienzo-connectors-api.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';
import { createLienzoHandler } from '../../apps/desktop/src/main/governance/lienzo-handler.ts';

const secret = ['synthetic', 'credential', 'example'].join('-');
const transform = (value: Buffer): Buffer => Buffer.from(value.map(b => b ^ 0xa5));
const cipher: SecretCipher = { isAvailable: () => true, encrypt: value => transform(Buffer.from(value, 'utf8')), decrypt: blob => transform(blob).toString('utf8') };
const consent = { confirmed: true as const, estimatedCostLabel: 'Hasta 2 créditos', userConfirmedAt: '2026-12-07T12:00:00Z' };
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const isCode = (code: string) => (error: unknown) => error instanceof LienzoConnectorError && error.code === code;

test('bóveda: cifrado, recuperación, metadatos y borrado', () => {
  const root = mkdtempSync(join(tmpdir(), 'lienzo-l4-'));
  try {
    const vault = new LienzoConnectorVault(root, cipher);
    vault.setSecret({ provider: 'elevenlabs', authMode: 'api-key', secret, label: 'Voz', scopes: ['speech'] });
    assert.equal(readFileSync(join(root, 'lienzo-connectors', 'elevenlabs.bin')).includes(Buffer.from(secret)), false);
    assert.equal(readFileSync(join(root, 'lienzo-connectors', 'metadata.json'), 'utf8').includes(secret), false);
    assert.equal(vault.getSecret('elevenlabs'), secret);
    const list = vault.listConnectors(); assert.equal(list[0]?.hasSecret, true);
    assert.equal(JSON.stringify(list).includes(secret), false);
    assert.equal(JSON.stringify(list).includes(secret.slice(0, 9)), false);
    assert.throws(() => vault.setSecret({ provider: 'figma', authMode: 'pat', secret, label: secret.slice(0, 9) }));
    assert.throws(() => vault.setSecret({ provider: 'figma', authMode: 'pat', secret, label: `Cuenta ${secret.slice(0, 4)}` }));
    assert.throws(() => vault.setSecret({ provider: 'figma', authMode: 'pat', secret: 'á'.repeat(2049) }));
    assert.throws(() => new LienzoConnectorVault(root, { ...cipher, isAvailable: () => false }).setSecret({ provider: 'figma', authMode: 'pat', secret }));
    assert.equal(vault.deleteSecret('elevenlabs'), true); assert.equal(vault.getSecret('elevenlabs'), null);
    assert.equal(vault.deleteSecret('elevenlabs'), false);
    vault.setSecret({ provider: 'canva', authMode: 'oauth-pkce', secret }); vault.clearAll(); assert.deepEqual(vault.listConnectors(), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ElevenLabs: timestamps aplicables a LIENZO y SFX con hash', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lienzo-l4-')); const audio = Buffer.from('audio sintético'); let count = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    count++; assert.equal(init?.redirect, 'error'); assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('xi-api-key'), secret);
    if (String(url).includes('with-timestamps')) return Response.json({ audio_base64: audio.toString('base64'), alignment: { characters: ['H', 'o', 'l', 'a', ' ', 'm', 'u', 'n', 'd', 'o'], character_start_times_seconds: [0, .1, .2, .3, .4, .5, .6, .7, .8, .9], character_end_times_seconds: [.1, .2, .3, .4, .5, .6, .7, .8, .9, 1] } });
    return new Response(audio, { headers: { 'content-type': 'audio/mpeg' } });
  };
  try {
    const result = await synthesizeElevenLabsSpeech({ text: 'Hola mundo', voiceId: 'voice1', secret, consent, fetchImpl });
    assert.equal(result.sha256, hash(audio)); assert.equal(result.durationSec, 1);
    assert.deepEqual(result.subtitles.map(s => s.text), ['Hola', 'mundo']);
    const service = new LienzoService(root); const doc = await service.createDocument({ projectId: 'l4', name: 'Audio' });
    const updated = await service.applyOperations({ projectId: 'l4', documentId: doc.id, actor: 'user', operations: result.operations });
    assert.ok(updated.tracks.some(t => t.kind === 'audio')); assert.ok(updated.tracks.some(t => t.kind === 'text'));
    assert.equal(updated.clips.filter(c => c.text).length, 2);
    const sfx = await generateElevenLabsSfx({ text: 'Viento suave', durationSec: 3, secret, consent, fetchImpl });
    assert.deepEqual(sfx.audioBytes, audio); assert.equal(sfx.sha256, hash(audio)); assert.equal(sfx.durationSec, 3); assert.equal(count, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Higgsfield: envío y consulta separados, sin reintentos incluso ante 500', async () => {
  let count = 0;
  const fetchImpl: typeof fetch = async (_url, init) => {
    count++; assert.equal(init?.redirect, 'error'); assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${secret}`);
    return Response.json(init?.method === 'POST' ? { id: 'job_1', status: 'queued' } : { status: 'completed', output_url: 'https://cdn.example/video.mp4', duration_seconds: 5 });
  };
  const job = await submitHiggsfieldVideoJob({ prompt: 'Una montaña al amanecer', secret, consent, fetchImpl });
  assert.equal(count, 1); assert.equal(job.status, 'queued'); assert.equal(job.promptHash, hash(Buffer.from('Una montaña al amanecer')));
  assert.equal(JSON.stringify(job).includes(secret), false);
  count = 0; const polled = await pollHiggsfieldVideoJob({ jobId: job.jobId, secret, consent, fetchImpl });
  assert.equal(count, 1); assert.equal(polled.status, 'completed'); assert.equal(polled.durationSec, 5);
  count = 0; const failure: typeof fetch = async () => { count++; return new Response(null, { status: 500 }); };
  await assert.rejects(submitHiggsfieldVideoJob({ prompt: 'Montaña', secret, consent, fetchImpl: failure }), isCode('provider-error')); assert.equal(count, 1);
  count = 0; await assert.rejects(pollHiggsfieldVideoJob({ jobId: job.jobId, secret, consent, fetchImpl: failure }), isCode('provider-error')); assert.equal(count, 1);
});

test('guardas bloquean antes de red y rechazan redirecciones', async () => {
  let count = 0; const fetchImpl: typeof fetch = async () => { count++; throw new Error('red inesperada'); };
  const common = { secret, consent, fetchImpl, text: 'Hola', voiceId: 'voice1' };
  await assert.rejects(synthesizeElevenLabsSpeech({ ...common, consent: { ...consent, estimatedCostLabel: ' ' } }), isCode('consent-required'));
  await assert.rejects(synthesizeElevenLabsSpeech({ ...common, text: 'Escribe a persona@example.com' }), isCode('outbound-private-data'));
  for (const baseUrl of ['http://api.elevenlabs.io', 'https://user:pass@api.elevenlabs.io', 'https://127.0.0.1', 'https://evil.example', 'https://api.elevenlabs.io.evil.example']) {
    await assert.rejects(synthesizeElevenLabsSpeech({ ...common, baseUrl }), isCode('host-denied'));
  }
  await assert.rejects(submitHiggsfieldVideoJob({ prompt: 'Texto', secret, consent, fetchImpl, baseUrl: 'https://evil.example' }), isCode('host-denied'));
  assert.equal(count, 0);
  const redirect: typeof fetch = async (_url, init) => { count++; assert.equal(init?.redirect, 'error'); return new Response(null, { status: 302, headers: { location: 'https://evil.example' } }); };
  await assert.rejects(synthesizeElevenLabsSpeech({ ...common, fetchImpl: redirect }), isCode('provider-error')); assert.equal(count, 1);
});

test('IPC arconte:lienzo conecta la bóveda DPAPI sin exponer secretos al renderer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-l4-ipc-'));
  try {
    const service = new LienzoService(root);
    const vault = new LienzoConnectorVault(root, cipher);
    const handle = createLienzoHandler(service, () => ['proj-1'], vault);
    const saved = await handle('setConnectorSecret', {
      provider: 'elevenlabs',
      label: 'ElevenLabs',
      authMode: 'api-key',
      secret,
    });
    assert.equal(JSON.stringify(saved).includes(secret), false);
    const listed = await handle('listConnectors');
    assert.equal(Array.isArray(listed), true);
    assert.equal(JSON.stringify(listed).includes(secret), false);
    assert.equal((listed as Array<{ provider: string; hasSecret: boolean }>)[0]?.hasSecret, true);
    const deleted = await handle('deleteConnectorSecret', 'elevenlabs');
    assert.deepEqual(deleted, { deleted: true, provider: 'elevenlabs' });
    await assert.rejects(handle('deleteConnectorSecret', 'desconocido'), /inválido/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
