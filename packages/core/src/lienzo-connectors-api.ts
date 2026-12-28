import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { lienzoLimits, type LienzoOperation } from '../../contracts/src/lienzo.ts';
import { findOutboundPrivateData } from './outbound-privacy.ts';

export type LienzoConnectorErrorCode = 'consent-required' | 'outbound-private-data' | 'host-denied' | 'missing-secret' | 'provider-error' | 'invalid-input';
export class LienzoConnectorError extends Error {
  readonly code: LienzoConnectorErrorCode;
  constructor(code: LienzoConnectorErrorCode, message: string) { super(message); this.code = code; this.name = 'LienzoConnectorError'; }
}
export interface LienzoSpendConsent { confirmed: true; estimatedCostLabel: string; maxCredits?: number; userConfirmedAt: string }
interface CommonOptions { secret: string; consent: LienzoSpendConsent; fetchImpl?: typeof fetch; baseUrl?: string; signal?: AbortSignal }
interface TextOptions extends CommonOptions { text: string }
export interface ElevenLabsSpeechOptions extends TextOptions { voiceId: string; modelId?: string }
export interface ElevenLabsSfxOptions extends TextOptions { durationSec: number }
export interface HiggsfieldSubmitOptions extends CommonOptions { prompt: string }
export interface HiggsfieldPollOptions extends CommonOptions { jobId: string }
export type HiggsfieldStatus = 'queued' | 'running' | 'completed' | 'failed';
export interface HiggsfieldJob { jobId: string; provider: 'higgsfield'; status: HiggsfieldStatus; promptHash: string; consentReceipt: { estimatedCostLabel: string; userConfirmedAt: string }; createdAt: string; remoteStatusUrl?: string }
export interface LienzoSubtitle { text: string; startSec: number; durationSec: number }
interface AudioResult {
  audioBytes: Buffer; sha256: string; mimeType: string; durationSec: number;
  /** Ruta relativa al proyecto donde quien llama debe guardar `audioBytes` antes de aplicar `operations`. */
  assetRelativePath: string;
  operations: LienzoOperation[];
}

const AUDIO_EXTENSIONS: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg' };
/** Nombre por contenido del audio generado dentro del proyecto. */
export function lienzoGeneratedAudioPath(sha256: string, mimeType: string): string {
  return `assets/lienzo/audio/${sha256}.${AUDIO_EXTENSIONS[mimeType.toLowerCase()] ?? 'mp3'}`;
}

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
function invalid(message: string): never { throw new LienzoConnectorError('invalid-input', message); }
function requireText(value: unknown, name: string, max = 2000): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid(`${name} inválido.`);
}
function prepare(options: CommonOptions, provider: 'elevenlabs' | 'higgsfield', text?: string): URL {
  const consent = options?.consent;
  if (consent?.confirmed !== true || typeof consent.estimatedCostLabel !== 'string' || !consent.estimatedCostLabel.trim()) throw new LienzoConnectorError('consent-required', 'Se requiere confirmación explícita del gasto.');
  requireText(consent.userConfirmedAt, 'userConfirmedAt', 80);
  if (!Number.isFinite(Date.parse(consent.userConfirmedAt)) || (consent.maxCredits !== undefined && (!Number.isFinite(consent.maxCredits) || consent.maxCredits < 0))) invalid('Consentimiento inválido.');
  if (text !== undefined) {
    requireText(text, 'Texto');
    if (findOutboundPrivateData([{ source: 'texto', text }]).length) throw new LienzoConnectorError('outbound-private-data', 'El texto contiene posibles datos privados.');
  }
  let url: URL;
  try { url = new URL(options.baseUrl ?? (provider === 'elevenlabs' ? 'https://api.elevenlabs.io' : 'https://api.higgsfield.ai')); }
  catch { throw new LienzoConnectorError('host-denied', 'Destino no autorizado.'); }
  const hosts = provider === 'elevenlabs' ? ['api.elevenlabs.io'] : ['api.higgsfield.ai', 'platform.higgsfield.ai'];
  if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(url.hostname.replace(/^\[|\]$/g, '')) || !hosts.includes(url.hostname) || url.pathname !== '/' || url.search || url.hash) throw new LienzoConnectorError('host-denied', 'Destino no autorizado.');
  if (typeof options.secret !== 'string' || !options.secret.trim()) throw new LienzoConnectorError('missing-secret', 'Falta la credencial del proveedor.');
  return url;
}
function identifier(value: unknown, name: string): string {
  requireText(value, name, 128);
  if (!/^[A-Za-z0-9_-]+$/.test(value)) invalid(`${name} inválido.`);
  return value;
}
async function request(url: URL, options: CommonOptions, init: RequestInit): Promise<Response> {
  try {
    const response = await (options.fetchImpl ?? globalThis.fetch)(url, { ...init, signal: options.signal, redirect: 'error' });
    if (!response.ok) throw new Error('HTTP');
    return response;
  } catch { throw new LienzoConnectorError('provider-error', 'No se pudo completar la solicitud al proveedor.'); }
}
async function json(response: Response): Promise<Record<string, unknown>> {
  try { const value: unknown = await response.json(); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return value as Record<string, unknown>; }
  catch { throw new LienzoConnectorError('provider-error', 'Respuesta del proveedor inválida.'); }
}
/**
 * Operaciones que insertan un audio generado (y, si los hay, sus subtítulos).
 * El clip apunta al archivo por ruta y por contenido: sin la ruta, el documento
 * solo guardaba una huella de un audio que no existía en ningún sitio.
 */
export function buildLienzoAudioOperations(sha256: string, durationSec: number, assetRelativePath: string, subtitles: LienzoSubtitle[] = []): LienzoOperation[] {
  const id = randomUUID(); const audioTrack = `audio-${id}`; const textTrack = `text-${id}`;
  return [
    { type: 'add-track', track: { id: audioTrack, kind: 'audio', name: 'Audio generado' } },
    { type: 'add-clip', clip: { trackId: audioTrack, label: 'Audio generado', startSec: 0, durationSec, assetSha256: sha256, assetRelativePath } },
    ...(subtitles.length ? [{ type: 'add-track' as const, track: { id: textTrack, kind: 'text' as const, name: 'Subtítulos' } }] : []),
    ...subtitles.map((s): LienzoOperation => ({ type: 'add-clip', clip: { trackId: textTrack, label: 'Subtítulo', text: s.text, startSec: s.startSec, durationSec: s.durationSec } })),
  ];
}
function alignmentToSubtitles(raw: unknown): { subtitles: LienzoSubtitle[]; durationSec: number } {
  if (!raw || typeof raw !== 'object') throw new LienzoConnectorError('provider-error', 'Faltan timestamps del proveedor.');
  const a = raw as Record<string, unknown>; const chars = a.characters; const starts = a.character_start_times_seconds; const ends = a.character_end_times_seconds;
  if (!Array.isArray(chars) || !Array.isArray(starts) || !Array.isArray(ends) || !chars.length || chars.length !== starts.length || chars.length !== ends.length) throw new LienzoConnectorError('provider-error', 'Timestamps inválidos.');
  const words: LienzoSubtitle[] = []; let word = ''; let start = 0; let end = 0; let previous = 0;
  for (let i = 0; i < chars.length; i++) {
    const c: unknown = chars[i]; const s: unknown = starts[i]; const e: unknown = ends[i];
    if (typeof c !== 'string' || typeof s !== 'number' || typeof e !== 'number' || !Number.isFinite(s) || !Number.isFinite(e) || s < previous || e < s || e > 3600) throw new LienzoConnectorError('provider-error', 'Timestamps inválidos.');
    previous = e;
    if (/^\s+$/.test(c)) { if (word) { words.push({ text: word, startSec: start, durationSec: Math.max(0.05, end - start) }); word = ''; } }
    else { if (!word) start = s; word += c; end = e; }
  }
  if (word) words.push({ text: word, startSec: start, durationSec: Math.max(0.05, end - start) });
  if (!words.length || words.some(w => w.text.length > lienzoLimits.maxTextChars) || previous < 0.05) throw new LienzoConnectorError('provider-error', 'Timestamps inválidos.');
  // Agrupar si es necesario para respetar el máximo de operaciones por lote.
  while (words.length > lienzoLimits.maxOpsPerBatch - 3) {
    const merged: LienzoSubtitle[] = [];
    for (let i = 0; i < words.length; i += 2) {
      const first = words[i]!; const next = words[i + 1];
      if (next && first.text.length + next.text.length + 1 <= lienzoLimits.maxTextChars) merged.push({ text: `${first.text} ${next.text}`, startSec: first.startSec, durationSec: next.startSec + next.durationSec - first.startSec });
      else { merged.push(first); if (next) merged.push(next); }
    }
    if (merged.length === words.length) throw new LienzoConnectorError('provider-error', 'Demasiados subtítulos.');
    words.splice(0, words.length, ...merged);
  }
  return { subtitles: words, durationSec: previous };
}
export async function synthesizeElevenLabsSpeech(options: ElevenLabsSpeechOptions): Promise<AudioResult & { subtitles: LienzoSubtitle[] }> {
  const base = prepare(options, 'elevenlabs', options?.text); requireText(options.text, 'Texto');
  const voice = identifier(options.voiceId, 'voiceId');
  if (options.modelId !== undefined) identifier(options.modelId, 'modelId');
  const response = await request(new URL(`/v1/text-to-speech/${voice}/with-timestamps`, base), options, { method: 'POST', headers: { 'xi-api-key': options.secret, 'content-type': 'application/json' }, body: JSON.stringify({ text: options.text, ...(options.modelId ? { model_id: options.modelId } : {}) }) });
  const body = await json(response); const encoded = body.audio_base64;
  if (typeof encoded !== 'string' || !encoded || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new LienzoConnectorError('provider-error', 'Audio inválido.');
  const audioBytes = Buffer.from(encoded, 'base64'); const sha256 = hash(audioBytes);
  const { subtitles, durationSec } = alignmentToSubtitles(body.alignment ?? body.normalized_alignment);
  const assetRelativePath = lienzoGeneratedAudioPath(sha256, 'audio/mpeg');
  return { audioBytes, sha256, mimeType: 'audio/mpeg', durationSec, subtitles, assetRelativePath, operations: buildLienzoAudioOperations(sha256, durationSec, assetRelativePath, subtitles) };
}
export async function generateElevenLabsSfx(options: ElevenLabsSfxOptions): Promise<AudioResult> {
  const base = prepare(options, 'elevenlabs', options?.text); requireText(options.text, 'Texto');
  if (!Number.isFinite(options.durationSec) || options.durationSec < 0.5 || options.durationSec > 22) invalid('Duración inválida.');
  const response = await request(new URL('/v1/sound-generation', base), options, { method: 'POST', headers: { 'xi-api-key': options.secret, 'content-type': 'application/json' }, body: JSON.stringify({ text: options.text, duration_seconds: options.durationSec }) });
  let audioBytes: Buffer; try { audioBytes = Buffer.from(await response.arrayBuffer()); } catch { throw new LienzoConnectorError('provider-error', 'Audio inválido.'); }
  if (!audioBytes.length) throw new LienzoConnectorError('provider-error', 'Audio vacío.');
  const sha256 = hash(audioBytes); const durationSec = options.durationSec;
  const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim() || 'audio/mpeg';
  const assetRelativePath = lienzoGeneratedAudioPath(sha256, mimeType);
  return { audioBytes, sha256, mimeType, durationSec, assetRelativePath, operations: buildLienzoAudioOperations(sha256, durationSec, assetRelativePath) };
}
function status(value: unknown): HiggsfieldStatus {
  if (value === 'queued' || value === 'running' || value === 'completed' || value === 'failed') return value;
  throw new LienzoConnectorError('provider-error', 'Estado remoto inválido.');
}
export async function submitHiggsfieldVideoJob(options: HiggsfieldSubmitOptions): Promise<HiggsfieldJob> {
  const base = prepare(options, 'higgsfield', options?.prompt); requireText(options.prompt, 'Prompt');
  const response = await request(new URL('/v1/video/generations', base), options, { method: 'POST', headers: { authorization: `Bearer ${options.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: options.prompt }) });
  const body = await json(response); let jobId: string;
  try { jobId = identifier(body.job_id ?? body.id, 'jobId'); } catch { throw new LienzoConnectorError('provider-error', 'Identificador remoto inválido.'); }
  return { jobId, provider: 'higgsfield', status: status(body.status), promptHash: hash(options.prompt), consentReceipt: { estimatedCostLabel: options.consent.estimatedCostLabel, userConfirmedAt: options.consent.userConfirmedAt }, createdAt: new Date().toISOString(), remoteStatusUrl: new URL(`/v1/video/generations/${jobId}`, base).toString() };
}
export async function pollHiggsfieldVideoJob(options: HiggsfieldPollOptions): Promise<{ jobId: string; status: HiggsfieldStatus; outputUrl?: string; durationSec?: number; errorMessage?: string }> {
  const base = prepare(options, 'higgsfield'); const jobId = identifier(options.jobId, 'jobId');
  const response = await request(new URL(`/v1/video/generations/${jobId}`, base), options, { method: 'GET', headers: { authorization: `Bearer ${options.secret}` } });
  const body = await json(response); const result: { jobId: string; status: HiggsfieldStatus; outputUrl?: string; durationSec?: number; errorMessage?: string } = { jobId, status: status(body.status) };
  if (typeof body.output_url === 'string') result.outputUrl = body.output_url;
  if (typeof body.duration_seconds === 'number' && Number.isFinite(body.duration_seconds) && body.duration_seconds > 0) result.durationSec = body.duration_seconds;
  // No propagar mensajes arbitrarios que puedan incluir credenciales.
  if (result.status === 'failed') result.errorMessage = 'El proveedor informó un fallo.';
  return result;
}
