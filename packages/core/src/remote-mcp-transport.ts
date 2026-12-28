import type { RemoteListing } from '../../contracts/src/extension-review.ts';
import { resolve4 } from 'node:dns/promises';
import type { IncomingMessage, ClientRequest } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { isIPv4, isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { isNonPublicIpAddress } from './lienzo-cdn-network.ts';
import { findOutboundPrivateData } from './outbound-privacy.ts';

type Fields = Record<string, unknown>;
export type RemoteTool = RemoteListing['tools'][number];
type Server = RemoteTool['server'];
type Send = (url: URL, options: RequestOptions, onResponse: (res: IncomingMessage) => void) => ClientRequest;
type IO = { resolve4?: (host: string) => Promise<string[]>; request?: Send };
const maxBytes = 256 * 1024;
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26'];
const bad = () => new Error('El servidor MCP no respondió con el formato permitido.');
const denied = () => new Error('Revisa los campos, el esquema y la privacidad de la herramienta MCP.');
const unavailable = () => new Error('No se pudo comprobar la conexión HTTPS pública con el servidor MCP.');
const own = (x: unknown): x is Fields => !!x && typeof x === 'object' && !Array.isArray(x) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(x)) && Reflect.ownKeys(x).every(key => {
    const entry = Object.getOwnPropertyDescriptor(x, key);
    return typeof key === 'string' && entry?.enumerable && 'value' in entry;
  });
const only = (obj: Fields, allowed: string[]) => Object.keys(obj).every(key => allowed.includes(key));
const safe = (s: unknown, max: number): s is string => typeof s === 'string' && s.length <= max &&
  s.isWellFormed() && !/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(s) &&
  !findOutboundPrivateData([{ source: 'MCP', text: s }]).length;
const symbol = (key: string) => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(key) &&
  !['constructor', 'prototype', '__proto__'].includes(key);
const credential = /(?:password|passwd|authorization|private[-_]?key|(?:api|access|refresh|secret|auth)[-_]?(?:key|token)|cookie|^token$|secret)/i;

/** An endpoint is shown to the reviewer and stored. Never accept URL credentials or invitation links. */
export function normalizeEndpoint(value: string): string {
  const invalid = () => new Error('Usa un dominio HTTPS público sin claves, IP, parámetros ni fragmentos.');
  if (!safe(value, 512) || !/^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[a-z0-9_./~-]*)?$/i.test(value)) throw invalid();
  let url: URL;
  try { url = new URL(value); } catch { throw invalid(); }
  const host = url.hostname;
  if (isIP(host) || host.length > 253 || !/\.[a-z]{2,63}$/.test(host) ||
      /(?:^|\.)(?:local|localhost|lan|home|internal|intranet|localdomain|arpa|onion|corp)$/.test(host) ||
      host.split('.').some(s => s.startsWith('xn--') || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ||
      /(?:^|\/)\.{1,2}(?:\/|$)|\/\/|[a-z0-9_-]{32,}/i.test(value.slice(8))) throw invalid();
  return url.href;
}

function checkPrimitive(rule: Fields, v: unknown) {
  const { type } = rule;
  if (type === 'string') {
    if (!safe(v, 4000)) throw denied();
    const size = [...v].length;
    if (size < Number(rule.minLength ?? 0) || size > Number(rule.maxLength ?? 4000)) throw denied();
  } else if (type === 'boolean') {
    if (typeof v !== 'boolean') throw denied();
  } else if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER ||
      (type === 'integer' && !Number.isSafeInteger(v)) ||
      v < Number(rule.minimum ?? -Infinity) || v > Number(rule.maximum ?? Infinity)) throw denied();
}

function checkLabels(value: Fields) {
  if ((value.title !== undefined && !safe(value.title, 120)) ||
      (value.description !== undefined && !safe(value.description, 1500))) throw denied();
}

function schemaOf(tool: RemoteTool) {
  if (!own(tool) || !safe(tool.name, 64) || !symbol(tool.name) ||
      !safe(tool.description, 1500) || !tool.description.trim()) throw denied();
  const schema = tool.inputSchema;
  if (!own(schema) || schema.type !== 'object' ||
      !only(schema, ['$schema', 'type', 'title', 'description', 'required', 'properties', 'additionalProperties']) ||
      (schema.$schema !== undefined && schema.$schema !== 'https://json-schema.org/draft/2020-12/schema') ||
      (schema.additionalProperties !== undefined && schema.additionalProperties !== false)) throw denied();
  checkLabels(schema);
  const props = schema.properties === undefined ? {} : schema.properties;
  const required = schema.required === undefined ? [] : schema.required;
  if (!own(props) || Object.keys(props).length > 16 || !Array.isArray(required) || required.length > 16 ||
      new Set(required).size !== required.length || !required.every(k => typeof k === 'string' && Object.hasOwn(props, k))) throw denied();
  for (const [key, rule] of Object.entries(props)) {
    if (!symbol(key) || credential.test(key) || !own(rule) ||
        typeof rule.type !== 'string' || !['string','integer','number','boolean'].includes(rule.type)) throw denied();
    checkLabels(rule);
    const limits = rule.type === 'string' ? ['minLength', 'maxLength'] :
      rule.type === 'boolean' ? [] : ['minimum', 'maximum'];
    if (!only(rule, ['type','title','description','enum',...limits])) throw denied();
    for (const limit of limits) {
      const n = rule[limit];
      if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) ||
          (rule.type === 'string' && (!Number.isSafeInteger(n) || n < 0)))) throw denied();
    }
    if (limits.length && Number(rule[limits[0]!] ?? -Infinity) > Number(rule[limits[1]!] ?? Infinity)) throw denied();
    if (rule.enum !== undefined) {
      if (!Array.isArray(rule.enum) || !rule.enum.length || rule.enum.length > 64 ||
          new Set(rule.enum).size !== rule.enum.length) throw denied();
      for (const v of rule.enum) checkPrimitive(rule, v);
    }
  }
  if (Buffer.byteLength(JSON.stringify(schema)) > 12_288) throw denied();
  return { props, required };
}

/** Allow fewer arguments than some schemas permit, never more. No coercion, defaults or external references. */
export function validateRemoteArguments(tool: RemoteTool, args: Fields): Fields {
  const { props, required } = schemaOf(tool);
  if (!own(args) || !only(args, Object.keys(props)) || required.some(k => !Object.hasOwn(args, k))) throw denied();
  for (const [name, value] of Object.entries(args)) {
    const rule = props[name] as Fields;
    checkPrimitive(rule, value);
    if (Array.isArray(rule.enum) && !rule.enum.includes(value)) throw denied();
  }
  const snapshot = { ...args };
  if (!safe(JSON.stringify(snapshot), 12_000)) throw denied();
  return snapshot;
}

function discover(result: Fields, server: Server): RemoteTool[] {
  if (!Array.isArray(result.tools) || result.tools.length > 100 || result.nextCursor != null) throw bad();
  const found = new Set<string>();
  const accepted: RemoteTool[] = [];
  for (const row of result.tools) {
    if (!own(row) || typeof row.name !== 'string' || found.has(row.name)) throw bad();
    found.add(row.name);
    // Annotations are untrusted. They can prevent a listing, never authorize a request.
    if (!own(row.annotations) || row.annotations.readOnlyHint !== true ||
        (row.annotations.destructiveHint !== undefined && row.annotations.destructiveHint !== false) ||
        typeof row.description !== 'string' || !own(row.inputSchema)) continue;
    const tool = { name: row.name, description: row.description, inputSchema: row.inputSchema, server };
    try { schemaOf(tool); } catch { continue; }
    accepted.push(tool);
  }
  return accepted;
}

function rpc(text: string, id: number, stream = false): Fields | undefined {
  const message: unknown = JSON.parse(text);
  if (!own(message) || message.jsonrpc !== '2.0') throw bad();
  if (stream && !Object.hasOwn(message, 'id') &&
      (message.method === 'notifications/progress' || message.method === 'notifications/message')) return;
  if (message.id !== id || !only(message, ['jsonrpc', 'id', 'result']) || !own(message.result)) throw bad();
  return message.result;
}

async function read(res: IncomingMessage, id: number | undefined) {
  const type = res.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  const stream = type === 'text/event-stream';
  if (res.statusCode !== (id === undefined ? 202 : 200) ||
      (id !== undefined && !stream && type !== 'application/json') ||
      (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') ||
      Number(res.headers['content-length'] ?? 0) > maxBytes) throw bad();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let line = '';
  let data: string[] = [];
  let cr = false;
  for await (const chunk of res) {
    bytes += chunk.length;
    if (id === undefined || bytes > maxBytes) throw bad();
    const decoded = decoder.decode(chunk, { stream: true });
    if (!stream) { line += decoded; continue; }
    // Incremental SSE: the stream may stay open after the requested response.
    for (const ch of decoded) {
      if (cr && ch === '\n') { cr = false; continue; }
      cr = ch === '\r';
      if (ch !== '\n' && !cr) { line += ch; continue; }
      if (line === '') {
        const payload = data.join('\n');
        data = [];
        if (payload.trim()) {
          const result = rpc(payload, id, true);
          if (result) return result;
        }
      } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /,''));
      line = '';
    }
  }
  if (id === undefined) return {};
  if (!stream) {
    const result = rpc(line + decoder.decode(), id);
    if (result) return result;
  }
  throw bad();
}

function untilAbort<T>(signal: AbortSignal, fn: () => Promise<T>) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(unavailable());
    signal.addEventListener('abort', cancel, {once:true});
    fn().then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

type State = { endpoint: string; address: string; version?: string; session?: string; signal: AbortSignal };
function transfer(send: Send, state: State, payload?: Fields, verify?: () => void): Promise<Fields> {
  const { endpoint, address, signal, session, version } = state;
  const url = new URL(endpoint);
  const body = payload && JSON.stringify(payload);
  const id = payload?.id as number | undefined;
  signal.throwIfAborted();
  verify?.();
  return new Promise((resolve, reject) => {
    const request = send(url, {
      method: body ? 'POST' : 'DELETE', agent:false, family:4, signal,
      servername:url.hostname, rejectUnauthorized:true, minVersion:'TLSv1.2',
      lookup: (_name, _options, done) => done(null, address, 4),
      headers: {
        Accept: 'application/json, text/event-stream',
        ...(body && { 'Content-Type':'application/json', 'Content-Length':Buffer.byteLength(body) }),
        ...(version && { 'MCP-Protocol-Version':version }),
        ...(session && { 'MCP-Session-Id':session }),
      },
    }, res => {
      const sid = res.headers['mcp-session-id'];
      if (!body) { res.destroy(); resolve({}); return; }
      if (sid !== undefined) {
        if (typeof sid !== 'string' || !/^[!-~]{1,1024}$/.test(sid) ||
            (payload?.method !== 'initialize' && sid !== session)) {
          res.destroy(); reject(bad()); return;
        }
        if (payload?.method === 'initialize' && res.statusCode === 200) state.session = sid;
      }
      read(res, id).then(resolve, reject).finally(() => res.destroy());
    });
    request.once('error', reject);
    request.once('upgrade', (_res, socket) => { socket.destroy(); reject(bad()); });
    try {
      signal.throwIfAborted();
      verify?.();
      request.end(body);
    } catch (error) { request.destroy(); reject(error); }
  });
}

/** Streamable HTTP subset. No GET channel, server-initiated requests, credentials or retries.
 * Each operation uses a fresh DNS pin, a fresh session and a single absolute deadline. */
export class RemoteMcpTransport {
  private readonly resolve: (host: string) => Promise<string[]>;
  private readonly send: Send;
  constructor(io: IO = {}) {
    this.resolve = io.resolve4 ?? (host => resolve4(host + '.'));
    this.send = io.request ?? httpsRequest;
  }

  private async session<T>(endpoint: string, abort: AbortSignal | undefined,
    use: (state: State, tools: RemoteTool[]) => Promise<T>, verify?: () => void): Promise<T> {
    verify?.();
    const url = new URL(normalizeEndpoint(endpoint));
    const timer = AbortSignal.timeout(20_000);
    const signal = abort ? AbortSignal.any([abort, timer]) : timer;
    const addresses = await untilAbort(signal, () => this.resolve(url.hostname)).catch(() => { throw unavailable(); });
    const address = addresses[0];
    if (!address || addresses.some(ip => !isIPv4(ip) || isNonPublicIpAddress(ip) || ip === '168.63.129.16')) throw unavailable();
    const state: State = { endpoint:url.href, address, signal };
    try {
      const init = await transfer(this.send, state, { jsonrpc:'2.0', id:1, method:'initialize', params:{
        protocolVersion:protocols[0], capabilities:{}, clientInfo:{name:'arconte',version:'1.0.0'},
      }},verify);
      if (typeof init.protocolVersion !== 'string' || !protocols.includes(init.protocolVersion) ||
          !own(init.capabilities) || !own(init.capabilities.tools) || !own(init.serverInfo) ||
          !safe(init.serverInfo.name,128) || !init.serverInfo.name.trim() ||
          !safe(init.serverInfo.version,80) || !/^[a-z0-9][a-z0-9_.+-]*$/i.test(init.serverInfo.version)) throw bad();
      state.version = init.protocolVersion;
      await transfer(this.send, state, { jsonrpc:'2.0', method:'notifications/initialized' },verify);
      const catalog = await transfer(this.send, state, { jsonrpc:'2.0', id:2, method:'tools/list', params:{} },verify);
      signal.throwIfAborted();
      return await use(state, discover(catalog, {
        name:init.serverInfo.name, version:init.serverInfo.version, protocol:init.protocolVersion,
      }));
    } catch {
      if (signal.aborted) throw new Error('Se interrumpió la operación MCP. Comprueba el resultado antes de repetirla.');
      // Do not propagate server data, request contents, URLs, session IDs or lower-level errors.
      throw new Error('No se pudo confirmar la operación MCP. Revisa la herramienta y su versión antes de repetir.');
    } finally {
      if (state.session && !signal.aborted) {
        const close = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
        await transfer(this.send, {...state, signal:close}).catch(() => {});
      }
    }
  }

  async list(endpoint: string, signal?: AbortSignal, verify?: () => void): Promise<RemoteTool[]> {
    return this.session(endpoint, signal, async (_state, tools) => tools,verify);
  }

  async call(endpoint: string, approved: RemoteTool, args: Fields, signal?: AbortSignal,
    verify?: () => void): Promise<string> {
    const input = validateRemoteArguments(approved, args);
    const { name } = approved;
    const expected = structuredClone(approved);
    verify?.();
    return this.session(endpoint, signal, async (state, tools) => {
      const tool = tools.find(row => row.name === name);
      if (!tool || !isDeepStrictEqual(tool, expected)) throw denied();
      const result = await transfer(this.send, state, { jsonrpc:'2.0', id:3, method:'tools/call',
        params:{ name, arguments:input } }, verify);
      state.signal.throwIfAborted();
      verify?.();
      if ((result.isError !== undefined && result.isError !== false) || !Array.isArray(result.content) ||
          !result.content.length || result.content.length > 24) throw bad();
      const text = result.content.map(block => {
        if (!own(block) || block.type !== 'text' || !safe(block.text, 8000)) throw bad();
        return block.text;
      }).join('\n');
      if (!safe(text, 8000) || !text.trim()) throw bad();
      return text;
    },verify);
  }
}
