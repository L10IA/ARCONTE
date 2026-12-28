import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, lstatSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { LocalMcpInput, LocalServer } from '../../contracts/src/local-mcp.ts';
import { readPossiblyEncryptedJsonFile, writePossiblyEncryptedJsonFile, type StoreSecretCipher } from '../../storage/src/store-security.ts';
import { assertNoSymlinkSegments, isLocalAbsolutePath, isPathWithinRoot, isSensitiveProjectPath } from './security-primitives.ts';
import { findOutboundPrivateData, outboundPrivacyPatterns } from './outbound-privacy.ts';

import { approvalSnapshot, approved, requireReviews, type Material } from './extension-review.ts';

function packet({name,description,template}: LocalMcpInput): Material {
  return {kind:'mcp',name,description,source:'ARCONTE',content:template,scope:'global'};
}
export class LocalMcpError extends Error {}
const bad = () => new LocalMcpError('Revisa los campos del servidor MCP.');
const changed = () => new LocalMcpError('El servidor cambió o ya no existe. Actualiza la lista.');
const blocked = () => new LocalMcpError('Retira los datos privados, las credenciales o los caracteres ocultos.');
const invalidStore = () => new LocalMcpError('No se pudo validar el catálogo cifrado de servidores MCP.');
const invalidPath = () => new LocalMcpError('Elige un archivo .mjs nuevo en una carpeta local sin enlaces.');
const uid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const maxBytes = 1024 * 1024;
const marker = '{{texto}}';
type Installed = LocalServer & { generation: string };
type Tool = Pick<LocalServer, 'name' | 'description' | 'template' | 'revision'>;
type Obj = Record<string, unknown>;

function exact(value: unknown, keys: string[]): value is Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== keys.length) return false;
  return keys.every(key => {
    const prop = Object.getOwnPropertyDescriptor(value, key);
    return prop?.enumerable && 'value' in prop;
  });
}

function checkText(value: string) {
  if (!value.isWellFormed() || /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value) ||
      findOutboundPrivateData([{ source: 'MCP', text: value }]).length) throw blocked();
}

function definition(row: LocalMcpInput) {
  const { name, description, template } = row;
  if (typeof name !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/.test(name) ||
      typeof description !== 'string' || description.length > 240 || !description.trim() || /[\t\r\n\u2028\u2029]/.test(description) ||
      typeof template !== 'string' || template.length > 4000 || !template.trim()) throw bad();
  if (/\{\{|\}\}/.test(template.replace(marker, '')) || /\{\{\{|\}\}\}/.test(template)) {
    throw new LocalMcpError('Usa solo el marcador {{texto}}, como máximo una vez.');
  }
  for (const field of [name, description, template]) checkText(field);
  return { name, description, template };
}

function seal(id: string, row: LocalMcpInput, enabled: boolean, generation: string): Installed {
  // A fresh generation prevents restoring a stale grant after disabling and re-enabling.
  const data = { id, ...definition(row), enabled, generation };
  const revision = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return { ...data, revision };
}

function view({ generation: _, ...server }: Installed): LocalServer { return server; }
function scope({ name, description, template, revision }: LocalServer): Tool {
  return { name, description, template, revision };
}

// This closed function also ships in the portable server. Keep all its dependencies
// in its parameters or local scope. No evaluation of templates or client arguments.
function protocol(tool: Tool, patterns: [string, string][]) {
  const valid = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
  const accepts = tool.template.includes('{{texto}}');
  const filters = patterns.map(([source, flags]) => new RegExp(source, flags));
  const safe = (text: string) => text.isWellFormed() &&
    !/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text) &&
    !filters.some(rule => { rule.lastIndex = 0; return rule.test(text); });
  const object = (value: unknown): value is Obj => !!value && typeof value === 'object' && !Array.isArray(value);
  const keys = (obj: Obj, allowed: string[]) => Object.keys(obj).every(key => allowed.includes(key));
  const metadata = (obj: Obj) => !Object.hasOwn(obj, '_meta') || object(obj._meta);
  let phase: 'new' | 'starting' | 'ready' = 'new';
  return (line: string): string | null => {
    function fail(id: unknown, code: number, message: string) {
      return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
    }
    let msg: unknown;
    try { msg = JSON.parse(line); }
    catch { return fail(null, -32700, 'Invalid JSON'); }
    if (!object(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' ||
        !keys(msg, ['jsonrpc', 'method', 'params', 'id'])) return fail(null, -32600, 'Invalid request');
    const { method, id, params = {} } = msg;
    if (!Object.hasOwn(msg, 'id')) {
      if (method === 'notifications/initialized' && phase === 'starting' &&
          object(params) && keys(params, ['_meta']) && metadata(params)) phase = 'ready';
      return null;
    }
    if (!Number.isSafeInteger(id) && !(typeof id === 'string' && id.length <= 128 && safe(id))) {
      return fail(null, -32600, 'Invalid request');
    }
    const reply = (result: unknown) => JSON.stringify({ jsonrpc: '2.0', id, result });
    const invalid = () => fail(id, -32602, 'Invalid parameters');
    if (!object(params) || !metadata(params)) return invalid();
    if (method === 'ping') return reply({});
    if (method === 'initialize') {
      const { protocolVersion, capabilities = {}, clientInfo } = params;
      if (phase !== 'new' || !keys(params, ['protocolVersion', 'capabilities', 'clientInfo', '_meta']) ||
          typeof protocolVersion !== 'string' || !protocolVersion || !object(capabilities) || !object(clientInfo) ||
          typeof clientInfo.name !== 'string' || !clientInfo.name.trim() ||
          typeof clientInfo.version !== 'string' || !clientInfo.version.trim()) return invalid();
      phase = 'starting';
      return reply({
        protocolVersion: valid.includes(protocolVersion) ? protocolVersion : valid[0],
        serverInfo: { name: tool.name, version: '1.0.0+' + tool.revision },
        capabilities: { tools: { listChanged: false } },
      });
    }
    if (phase !== 'ready') return fail(id, -32002, 'Not initialized');
    if (method === 'tools/list') {
      if (!keys(params, ['_meta'])) return invalid();
      const properties = accepts ? { texto: { type: 'string', maxLength: 4000 } } : {};
      return reply({ tools: [{ name: tool.name, description: tool.description,
        inputSchema: { type: 'object', properties, additionalProperties: false } }] });
    }
    if (method !== 'tools/call') return fail(id, -32601, 'Method not found');
    const args = params.arguments === undefined ? {} : params.arguments;
    if (!keys(params, ['name', 'arguments', '_meta']) || params.name !== tool.name ||
        !object(args) || !keys(args, accepts ? ['texto'] : [])) return invalid();
    const value = args.texto === undefined ? '' : args.texto;
    if (typeof value !== 'string' || value.length > 4000 || !safe(value)) return invalid();
    // A callback keeps replacement sequences literal, including dollar signs.
    const text = tool.template.replace('{{texto}}', () => value);
    if (!safe(text)) return invalid();
    return reply({ content: [{ type: 'text', text }], isError: false });
  };
}

function callTool(server: LocalServer, text: string) {
  const accepts = server.template.includes(marker);
  if (typeof text !== 'string' || text.length > 4000 || (!accepts && text !== '')) throw bad();
  checkText(text);
  const expected = server.template.replace(marker, () => text);
  checkText(expected);
  const send = protocol(scope(server), outboundPrivacyPatterns());
  const invoke = (id: number, method: string, params: Obj, result: Obj) => {
    const raw = send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    if (!raw || !isDeepStrictEqual(JSON.parse(raw), { jsonrpc: '2.0', id, result })) throw changed();
  };
  const protocolVersion = '2025-11-25';
  invoke(1, 'initialize', { protocolVersion, clientInfo: { name: 'arconte', version: '1.0.0' }, capabilities: {} },
    { protocolVersion, serverInfo: { name: server.name, version: '1.0.0+' + server.revision },
      capabilities: { tools: { listChanged: false } } });
  if (send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })) !== null) throw changed();
  const properties = accepts ? { texto: { type: 'string', maxLength: 4000 } } : {};
  invoke(2, 'tools/list', {}, { tools: [{ name: server.name, description: server.description,
    inputSchema: { type: 'object', properties, additionalProperties: false } }] });
  const output = send(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: server.name, arguments: accepts ? { texto: text } : {} } }));
  const result = output && JSON.parse(output);
  if (!isDeepStrictEqual(result, { jsonrpc: '2.0', id: 3,
    result: { content: [{ type: 'text', text: expected }], isError: false } })) throw changed();
  return result.result.content[0].text as string;
}

function portable(server: LocalServer) {
  // Only the fixed protocol implementation is executable. Parameters are embedded as
  // serialized JSON data, never interpolated into source as expressions or patterns.
  const values = JSON.stringify(JSON.stringify([scope(server), outboundPrivacyPatterns()]));
  return '// ARCONTE MCP · Node.js 22+ · stdio · plantilla de texto sin permisos externos.\n' +
    'const [definition, filters] = JSON.parse(' + values + ');\n' +
    'const respond = (' + protocol.toString() + ')(definition, filters);\n' + String.raw`
const decode = new TextDecoder('utf-8', { fatal: true });
const frame = Buffer.alloc(65536);
let offset = 0, overflow = false;
for await (const chunk of process.stdin) {
  let start = 0;
  while (start < chunk.length) {
    const newline = chunk.indexOf(10, start);
    const end = newline < 0 ? chunk.length : newline;
    if (offset + end - start > frame.length) overflow = true;
    if (!overflow) offset += chunk.copy(frame, offset, start, end);
    if (newline < 0) break;
    let line = '';
    if (!overflow) {
      try { line = decode.decode(frame.subarray(0, offset)); } catch {}
    }
    offset = 0;
    overflow = false;
    start = end + 1;
    const response = respond(line);
    if (response !== null) await new Promise(done => process.stdout.write(response + '\n', done));
  }
}
`;
}

function destination(root: string, path: string) {
  if (!isLocalAbsolutePath(path) || path !== resolve(path) || isSensitiveProjectPath(path) ||
      !/^[\p{L}\p{N}_-][\p{L}\p{N}_ .-]{0,118}\.mjs$/u.test(basename(path)) ||
      /[\p{Cc}\p{Cf}<>:"|?*]/u.test(path.slice(parse(path).root.length)) ||
      path.split(sep).some(part => /[ .]$|^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part) ||
        /^(?:\.agents|\.config|\.gemini|\.mcp|startup|node_modules)$/i.test(part))) throw invalidPath();
  const parent = dirname(path);
  assertNoSymlinkSegments(parent);
  const actual = realpathSync.native(parent);
  if ((process.platform === 'win32' ? actual.toLowerCase() !== parent.toLowerCase() : actual !== parent) ||
      isPathWithinRoot(root, actual, { allowRoot: true })) throw invalidPath();
  const dir = lstatSync(parent, { bigint: true });
  if (!dir.isDirectory() || !dir.ino) throw invalidPath();
  return [dir.dev, dir.ino].join('/');
}

function match(rows: Installed[], id: string, revision: string) {
  const found = rows.find(row => row.id === id);
  if (!found || found.revision !== revision) throw changed();
  return found;
}

function validate(value: unknown): Installed[] {
  if (!exact(value, ['format', 'servers']) || value.format !== 'arconte-local-mcp-v1' ||
      !Array.isArray(value.servers) || value.servers.length > 24) throw invalidStore();
  const ids = new Set(), names = new Set();
  return value.servers.map((entry: unknown) => {
    if (!exact(entry, ['id', 'name', 'description', 'template', 'revision', 'enabled', 'generation']) ||
        typeof entry.id !== 'string' || !uid.test(entry.id) || ids.has(entry.id) || names.has(entry.name) ||
        typeof entry.enabled !== 'boolean' || typeof entry.generation !== 'string' || !uid.test(entry.generation)) throw invalidStore();
    const row = seal(entry.id, entry as unknown as LocalMcpInput, entry.enabled, entry.generation);
    if (row.revision !== entry.revision) throw invalidStore();
    ids.add(row.id);
    names.add(row.name);
    return row;
  });
}

export class LocalMcpService {
  private readonly file: string;
  private readonly cipher: StoreSecretCipher;
  constructor(dataRoot: string, cipher: StoreSecretCipher) {
    this.file = join(dataRoot, 'local-mcp-v1.json');
    this.cipher = {
      isAvailable() {
        if (!cipher.isAvailable()) throw new LocalMcpError('Se necesita el cifrado del equipo para guardar los servidores MCP.');
        return true;
      },
      encrypt: value => cipher.encrypt(value),
      decrypt: value => cipher.decrypt(value),
    };
  }

  private read(): Installed[] {
    try {
      assertNoSymlinkSegments(this.file, { allowMissingSuffix: true });
      if (!lstatSync(this.file, { throwIfNoEntry: false })) return [];
      const { raw, wasEncrypted } = readPossiblyEncryptedJsonFile(this.file, { cipher: this.cipher, maxBytes });
      if (!wasEncrypted || Buffer.byteLength(raw) > maxBytes) throw invalidStore();
      return validate(JSON.parse(raw));
    } catch { throw invalidStore(); }
  }

  private save(servers: Installed[]) {
    try {
      writePossiblyEncryptedJsonFile(this.file, { format: 'arconte-local-mcp-v1', servers },
        { cipher: this.cipher, maxBytes, keepBackups: 0 });
    } catch (error) {
      if (error instanceof LocalMcpError) throw error;
      throw invalidStore();
    }
  }

  list() {
    const ok=approvalSnapshot(dirname(this.file));
    return this.read().map(row=>view({...row,enabled:row.enabled && ok(packet(row))}));
  }

  install(input: LocalMcpInput) {
    const fields = ['name', 'description', 'template'];
    const create: boolean = !!exact(input as unknown, fields);
    if (!create && !exact(input, [...fields, 'id', 'revision'])) throw bad();
    const args = definition(input);
    const rows = this.read();
    const original = create ? undefined : match(rows, input.id!, input.revision!);
    if (rows.length >= 24 && create) throw new LocalMcpError('Puedes instalar hasta 24 servidores de texto.');
    if (rows.some(row => row.name === args.name && row !== original)) throw new LocalMcpError('Ya existe una herramienta con ese nombre.');
    requireReviews(dirname(this.file),[packet(args)],true);
    const row = seal(original?.id ?? randomUUID(), args, !original, randomUUID());
    this.save(original ? rows.map(other => other === original ? row : other) : [...rows, row]);
    return view(row);
  }

  enable(id: string, revision: string, enabled: boolean) {
    if (typeof enabled !== 'boolean') throw bad();
    const rows = this.read();
    const original = match(rows, id, revision);
    if (enabled) requireReviews(dirname(this.file),[packet(original)]);
    if (enabled === original.enabled) return view(original);
    const row = seal(id, original, enabled, randomUUID());
    this.save(rows.map(other => other === original ? row : other));
    return view(row);
  }

  remove(id: string, revision: string) {
    const rows = this.read();
    const original = match(rows, id, revision);
    this.save(rows.filter(other => other !== original));
  }

  active(id: string, revision: string) {
    const server = match(this.read(), id, revision);
    if (!server.enabled || !approved(dirname(this.file),packet(server))) throw new LocalMcpError('Activa este servidor para probarlo o exportarlo.');
    return view(server);
  }

  call(id: string, revision: string, text: string) {
    return callTool(this.active(id, revision), text);
  }

  /** Called only after the native picker. Revalidate both identities after confirmation. */
  prepareExport(id: string, revision: string, path: string) {
    const root = dirname(this.file);
    const before = this.active(id, revision);
    const parent = destination(root, path);
    if (lstatSync(path, { throwIfNoEntry: false })) throw invalidPath();
    return () => {
      const server = this.active(id, revision);
      if (!isDeepStrictEqual(before, server) || destination(root, path) !== parent) throw changed();
      const bytes = portable(server);
      const fd = openSync(path, 'wx', 0o600);
      try {
        const verify = () => {
          if (destination(root, path) !== parent) throw changed();
          const stat = fstatSync(fd, { bigint: true });
          const disk = lstatSync(path, { bigint: true });
          if (!stat.isFile() || !stat.ino || stat.nlink !== 1n || !disk.isFile() ||
              disk.dev !== stat.dev || disk.ino !== stat.ino) throw changed();
        };
        verify();
        writeFileSync(fd, bytes, 'utf8');
        fsyncSync(fd);
        verify();
      } finally { closeSync(fd); }
    };
  }
}
