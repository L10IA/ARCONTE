import { createHash, randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  MessagingChannelError,
  type AuthorizedChannelRecipient,
  type ChannelMessageRecord,
  type ChannelProbeReceipt,
  type MessagingChannelId,
  type VerificationSource,
} from '../../contracts/src/messaging-channel-audit.ts';
import { clampText, serializeWithinLimit } from './bounded-json-store.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const MAX_STORE_BYTES = 4 * 1024 * 1024;

export type MessagingHostLookup = (hostname: string) => Promise<{ address: string; family: number }[]>;
const systemLookup: MessagingHostLookup = hostname => dnsLookup(hostname, { all: true });

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/** Loopback o dirección sin especificar, en IPv4, IPv6 o IPv4 mapeada en IPv6. */
function isLoopbackAddress(address: string): boolean {
  const value = address.toLowerCase();
  if (/^127(?:\.\d{1,3}){3}$/.test(value) || value === '0.0.0.0') return true;
  if (value === '::1' || value === '::') return true;
  const mapped = /^::ffff:(.+)$/.exec(value)?.[1];
  if (!mapped) return false;
  if (mapped.includes('.')) return isLoopbackAddress(mapped);
  // Forma que deja URL: ::ffff:7f00:1 equivale a 127.0.0.1.
  const high = Number.parseInt(mapped.split(':')[0] ?? '', 16);
  return mapped === '0:0' || (Number.isInteger(high) && high >> 8 === 0x7f);
}

function isIpLiteral(host: string): boolean {
  return host.includes(':') || /^[0-9.]+$/.test(host);
}

function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  return host === 'localhost' || host.endsWith('.localhost') || isLoopbackAddress(host);
}
const REAL_VERIFICATION_SOURCES = new Set<VerificationSource>(['provider-webhook', 'device-ack', 'live-probe']);
const MAX_LABEL_CHARS = 120;
const MAX_REMOTE_STATUS_CHARS = 500;
const MAX_PROVIDER_ID_CHARS = 200;
// Texto libre que llega de fuera: se redacta solo un tramo inicial acotado antes de recortarlo.
const MAX_FREE_TEXT_SCAN_CHARS = 8000;
const MAX_PROBE_RESPONSE_BYTES = 64 * 1024;
// Margen entre el reloj local y el del proveedor al validar la fecha de recepción.
const RECEIPT_CLOCK_SKEW_MS = 5 * 60_000;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function normalizeProviderMessageId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PROVIDER_ID_CHARS || CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

function parseIsoInstant(raw: unknown): number | null {
  if (typeof raw !== 'string' || !ISO_INSTANT.test(raw.trim())) return null;
  const text = raw.trim();
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return null;
  // V8 normaliza fechas imposibles (30 de febrero → 2 de marzo): se exige que el día exista.
  const [year, month, day] = text.slice(0, 10).split('-').map(Number) as [number, number, number];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  return ms;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  const reader = response.body?.getReader();
  if (!reader) return '';
  if (Number.isFinite(declared) && declared > maxBytes) {
    await reader.cancel().catch(() => undefined);
    throw new RangeError('Respuesta del conector demasiado grande.');
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new RangeError('Respuesta del conector demasiado grande.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

interface MessagingChannelStoreState {
  schemaVersion: 1;
  recipients: AuthorizedChannelRecipient[];
  messages: ChannelMessageRecord[];
  probes: ChannelProbeReceipt[];
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function maskIdentifier(raw: string): string {
  const trimmed = raw.trim();
  const visible = trimmed.slice(-4);
  return `***${visible || '****'}`;
}

function assertValidEndpointUrl(endpointUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(endpointUrl.trim());
  } catch {
    throw new MessagingChannelError('invalid-input', 'endpointUrl inválida.');
  }
  if (parsed.username || parsed.password) {
    throw new MessagingChannelError('invalid-input', 'endpointUrl no debe incluir credenciales.');
  }
  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) return parsed;
  throw new MessagingChannelError('invalid-input', 'Solo se permite HTTPS o loopback HTTP (127.0.0.1/localhost/::1).');
}

export class MessagingChannelAuditService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly statePath: string;
  private readonly now: () => Date;
  private readonly fetchImpl: typeof fetch;
  private readonly lookupImpl: MessagingHostLookup;

  constructor(dataRoot: string, options: { now?: () => Date; fetchImpl?: typeof fetch; lookupImpl?: MessagingHostLookup } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new MessagingChannelError('invalid-input', 'MessagingChannelAuditService requiere dataRoot local absoluto.');
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.lookupImpl = options.lookupImpl ?? systemLookup;
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'messaging-channel');
    this.statePath = join(this.baseDir, 'audit-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): MessagingChannelStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, recipients: [], messages: [], probes: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as MessagingChannelStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.recipients) || !Array.isArray(parsed.messages) || !Array.isArray(parsed.probes)) {
      throw new MessagingChannelError('invalid-state', 'Estado de MessagingChannelAuditService corrupto.');
    }
    return parsed;
  }

  private saveState(state: MessagingChannelStoreState): void {
    ensurePlainDirectory(this.baseDir);
    let json: string;
    try {
      // Es un registro de auditoría: no se retira nada en silencio. Si no cabe, no se escribe
      // y el archivo anterior sigue legible.
      json = serializeWithinLimit(state, MAX_STORE_BYTES);
    } catch {
      throw new MessagingChannelError('invalid-state', 'El registro de auditoría de mensajería alcanzó su tope; no se escribió nada.');
    }
    writeBytesAtomic(this.statePath, json);
  }

  authorizeRecipient(input: {
    channel: MessagingChannelId;
    rawIdentifier: string;
    label: string;
  }): AuthorizedChannelRecipient {
    const cleanRaw = input.rawIdentifier.trim();
    const label = clampText(redactSensitiveText(input.label.trim().slice(0, MAX_FREE_TEXT_SCAN_CHARS)), MAX_LABEL_CHARS);
    if (!cleanRaw || !label) {
      throw new MessagingChannelError('invalid-input', 'rawIdentifier y label son obligatorios.');
    }
    const identifierSha256 = sha256Hex(`${input.channel}:${cleanRaw.toLowerCase()}`);
    const state = this.loadState();
    const existing = state.recipients.find(r => r.channel === input.channel && r.identifierSha256 === identifierSha256);
    if (existing) {
      return structuredClone(existing);
    }
    const record: AuthorizedChannelRecipient = {
      recipientId: `rcp-${randomUUID().slice(0, 12)}`,
      channel: input.channel,
      identifierSha256,
      maskedIdentifier: maskIdentifier(cleanRaw),
      label,
      createdAt: this.now().toISOString(),
    };
    state.recipients.push(record);
    this.saveState(state);
    return structuredClone(record);
  }

  recordGeneratedMessage(input: {
    projectId: string;
    channel: MessagingChannelId;
    recipientId: string;
    payloadText: string;
  }): ChannelMessageRecord {
    if (!input.projectId.trim() || !input.payloadText.trim()) {
      throw new MessagingChannelError('invalid-input', 'projectId y payloadText son obligatorios.');
    }
    const state = this.loadState();
    const recipient = state.recipients.find(r => r.recipientId === input.recipientId);
    if (!recipient || recipient.channel !== input.channel) {
      throw new MessagingChannelError('unauthorized-recipient', `Destinatario no autorizado para ${input.channel}: ${input.recipientId}`);
    }
    const nowIso = this.now().toISOString();
    const record: ChannelMessageRecord = {
      messageId: `msg-${randomUUID().slice(0, 12)}`,
      projectId: input.projectId,
      channel: input.channel,
      recipientId: recipient.recipientId,
      status: 'generated',
      payloadPreview: redactSensitiveText(input.payloadText.trim()).slice(0, 240),
      payloadSha256: sha256Hex(input.payloadText),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    state.messages.push(record);
    this.saveState(state);
    return structuredClone(record);
  }

  recordStatusQuery(input: { messageId: string; remoteStatus: string }): ChannelMessageRecord {
    const remoteStatus = clampText(
      redactSensitiveText(input.remoteStatus.trim().slice(0, MAX_FREE_TEXT_SCAN_CHARS)),
      MAX_REMOTE_STATUS_CHARS,
    );
    if (!remoteStatus) {
      throw new MessagingChannelError('invalid-input', 'remoteStatus es obligatorio.');
    }
    const state = this.loadState();
    const msg = state.messages.find(m => m.messageId === input.messageId);
    if (!msg) {
      throw new MessagingChannelError('not-found', `Mensaje no encontrado: ${input.messageId}`);
    }
    if (msg.status === 'confirmed-received') {
      throw new MessagingChannelError('invalid-transition', 'El mensaje ya fue confirmado en destino.');
    }
    msg.status = 'queried';
    msg.remoteStatus = remoteStatus;
    msg.updatedAt = this.now().toISOString();
    this.saveState(state);
    return structuredClone(msg);
  }

  confirmReceipt(input: {
    messageId: string;
    providerMessageId: string;
    receivedAt: string;
    payloadSha256: string;
    verificationSource: VerificationSource;
    /** Obligatorio con `live-probe`: el recibo de sonda contra conector real que respalda la confirmación. */
    probeId?: string;
  }): ChannelMessageRecord {
    if (!REAL_VERIFICATION_SOURCES.has(input.verificationSource)) {
      throw new MessagingChannelError(
        'invalid-transition',
        'Solo una verificación real (provider-webhook, device-ack o live-probe) puede confirmar recepción.',
      );
    }
    const providerMessageId = normalizeProviderMessageId(input.providerMessageId);
    const receivedMs = parseIsoInstant(input.receivedAt);
    if (providerMessageId === null || receivedMs === null) {
      throw new MessagingChannelError(
        'invalid-input',
        `Se requieren providerMessageId (hasta ${MAX_PROVIDER_ID_CHARS} caracteres) y receivedAt ISO válidos, con fecha, hora y zona.`,
      );
    }
    const state = this.loadState();
    const msg = state.messages.find(m => m.messageId === input.messageId);
    if (!msg) {
      throw new MessagingChannelError('not-found', `Mensaje no encontrado: ${input.messageId}`);
    }
    if (msg.status === 'confirmed-received') {
      throw new MessagingChannelError('invalid-transition', 'El mensaje ya fue confirmado en destino; la confirmación no se repite ni se reescribe.');
    }
    if (msg.status !== 'queried') {
      throw new MessagingChannelError('invalid-transition', 'Solo un mensaje cuyo estado ya se consultó puede confirmarse como recibido.');
    }
    if (msg.payloadSha256 !== input.payloadSha256) {
      throw new MessagingChannelError('invalid-transition', 'El hash de carga útil recibido no coincide con el enviado.');
    }
    const nowMs = this.now().getTime();
    if (receivedMs < Date.parse(msg.createdAt) - RECEIPT_CLOCK_SKEW_MS || receivedMs > nowMs + RECEIPT_CLOCK_SKEW_MS) {
      throw new MessagingChannelError('invalid-input', 'receivedAt no puede ser anterior al mensaje ni posterior al momento actual.');
    }
    if (input.verificationSource === 'live-probe') {
      const probe = state.probes.find(p => p.probeId === input.probeId);
      if (
        !probe ||
        probe.mode !== 'live-connector' ||
        !probe.deliveryConfirmed ||
        probe.payloadSha256 !== msg.payloadSha256 ||
        probe.recipientId !== msg.recipientId ||
        probe.channel !== msg.channel
      ) {
        throw new MessagingChannelError(
          'invalid-transition',
          'live-probe exige el recibo de una sonda contra conector real, confirmada, del mismo destinatario y la misma carga útil.',
        );
      }
      msg.verificationProbeId = probe.probeId;
    }
    msg.status = 'confirmed-received';
    msg.providerMessageId = providerMessageId;
    msg.verificationSource = input.verificationSource;
    msg.receivedAt = new Date(receivedMs).toISOString();
    msg.updatedAt = this.now().toISOString();
    this.saveState(state);
    return structuredClone(msg);
  }

  async runAuthenticatedProbe(input: {
    channel: MessagingChannelId;
    recipientId: string;
    endpointUrl: string;
    authToken: string;
    payloadText: string;
    mode: 'loopback-double' | 'live-connector';
  }): Promise<ChannelProbeReceipt> {
    if (!input.authToken.trim() || !input.payloadText.trim()) {
      throw new MessagingChannelError('invalid-input', 'authToken y payloadText son obligatorios.');
    }
    const endpoint = assertValidEndpointUrl(input.endpointUrl);
    // El modo del recibo se liga al destino: un doble local no puede quedar registrado como conector real.
    const endpointIsLoopback = isLoopbackHost(endpoint.hostname);
    if (endpointIsLoopback !== (input.mode === 'loopback-double')) {
      throw new MessagingChannelError(
        'invalid-input',
        endpointIsLoopback
          ? 'Un destino en loopback solo admite el modo loopback-double.'
          : 'Un destino remoto solo admite el modo live-connector.',
      );
    }
    const state = this.loadState();
    const recipient = state.recipients.find(r => r.recipientId === input.recipientId);
    if (!recipient || recipient.channel !== input.channel) {
      throw new MessagingChannelError('unauthorized-recipient', `Destinatario no autorizado para ${input.channel}.`);
    }

    // Un nombre público que resuelve a loopback sería un doble local registrado como conector real.
    // Límite declarado: la petición vuelve a resolver el nombre; esta comprobación no ata la conexión
    // a la dirección validada (un DNS que cambie entre ambas consultas la eludiría).
    const endpointHost = normalizeHost(endpoint.hostname);
    if (!endpointIsLoopback && !isIpLiteral(endpointHost)) {
      let addresses: { address: string; family: number }[];
      try {
        addresses = await this.lookupImpl(endpointHost);
      } catch {
        throw new MessagingChannelError('connector-error', `No se pudo resolver el nombre del conector ${input.channel}.`);
      }
      if (addresses.length === 0 || addresses.some(entry => isLoopbackAddress(entry.address))) {
        throw new MessagingChannelError('invalid-input', 'El nombre del conector resuelve a loopback: no puede registrarse como conector real.');
      }
    }

    const payloadSha256 = sha256Hex(input.payloadText);
    const payloadPreview = redactSensitiveText(input.payloadText).slice(0, 240);
    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${input.authToken.trim()}`,
        },
        body: JSON.stringify({
          channel: input.channel,
          recipientHash: recipient.identifierSha256,
          payloadSha256,
          payloadPreview,
        }),
        // Una redirección llevaría la carga a un destino que nadie validó.
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new MessagingChannelError(
        'connector-error',
        `El conector ${input.channel} no respondió a tiempo, no fue alcanzable o intentó redirigir la sonda.`,
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new MessagingChannelError('auth-failed', `Autenticación rechazada por conector ${input.channel} (${response.status}).`);
    }
    if (!response.ok) {
      throw new MessagingChannelError('connector-error', `Respuesta inesperada del conector ${input.channel}: HTTP ${response.status}.`);
    }

    let ack: { providerMessageId?: unknown; receivedAt?: unknown; payloadSha256?: unknown };
    try {
      const parsed: unknown = JSON.parse(await readBoundedText(response, MAX_PROBE_RESPONSE_BYTES));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError('acuse sin forma de objeto');
      ack = parsed as typeof ack;
    } catch {
      throw new MessagingChannelError(
        'connector-error',
        `El conector ${input.channel} devolvió un acuse ilegible o mayor de ${MAX_PROBE_RESPONSE_BYTES} bytes.`,
      );
    }
    const ackProviderMessageId = normalizeProviderMessageId(ack.providerMessageId);
    const deliveryConfirmed =
      ackProviderMessageId !== null &&
      parseIsoInstant(ack.receivedAt) !== null &&
      ack.payloadSha256 === payloadSha256;

    const receipt: ChannelProbeReceipt = {
      probeId: `cpr-${randomUUID().slice(0, 12)}`,
      channel: input.channel,
      recipientId: recipient.recipientId,
      mode: input.mode,
      endpointHost: endpoint.host,
      authenticated: true,
      deliveryConfirmed,
      ...(ackProviderMessageId !== null ? { providerMessageId: ackProviderMessageId } : {}),
      httpStatus: response.status,
      payloadSha256,
      detail: redactSensitiveText(`HTTP ${response.status}; confirmado=${deliveryConfirmed}`),
      createdAt: this.now().toISOString(),
    };

    const nextState = this.loadState();
    nextState.probes.push(receipt);
    this.saveState(nextState);
    return structuredClone(receipt);
  }

  listRecipients(channel?: MessagingChannelId): AuthorizedChannelRecipient[] {
    return structuredClone(this.loadState().recipients.filter(r => !channel || r.channel === channel));
  }

  listMessages(projectId?: string): ChannelMessageRecord[] {
    return structuredClone(this.loadState().messages.filter(m => !projectId || m.projectId === projectId));
  }

  listProbes(channel?: MessagingChannelId): ChannelProbeReceipt[] {
    return structuredClone(this.loadState().probes.filter(p => !channel || p.channel === channel));
  }
}
