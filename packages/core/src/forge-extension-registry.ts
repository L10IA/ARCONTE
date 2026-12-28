import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { AGENT_IDS } from '../../contracts/src/agent.ts';
import {
  capabilityUiExtensionPoints,
  type CapabilityActionSpec,
  type CapabilityReleaseRecord,
} from '../../contracts/src/capability.ts';
import {
  FORGE_ACTION_ID_RE,
  FORGE_MCP_MAX_ACTIONS_PER_CAPABILITY,
  FORGE_MCP_MAX_CAPABILITY_CATALOG_BYTES,
  FORGE_MCP_MAX_CATALOG_BYTES,
  FORGE_MCP_MAX_DESCRIPTION_BYTES,
  FORGE_MCP_MAX_SCHEMA_BYTES,
  FORGE_MCP_MAX_VERSION_LENGTH,
  FORGE_MCP_TOOL_NAME_MAX_LENGTH,
  FORGE_MCP_TOOL_PREFIX,
  FORGE_MCP_UNTRUSTED_TEXT_LABEL,
  ForgeExtensionError,
  type DeclarativeUiExtensionDescriptor,
  type ForgeAgentSessionContext,
  type ForgeExtensionRegistrySnapshot,
  type ForgeExtensionRejection,
  type ForgeExtensionRejectionReason,
  type ForgeGatewayDenialReason,
  type ForgeGatewayDenialRecord,
  type ForgeMcpInvocationBinding,
  type ForgeMcpInvocationReceipt,
  type ForgeMcpSessionToolsReport,
  type ForgeMcpToolDescriptor,
  type ForgeMcpToolsReport,
  type ForgeUiExtensionsReport,
} from '../../contracts/src/forge-extensions.ts';
import type { ForgeManifestRegistry } from './forge-manifest-registry.ts';
import type { ForgeModuleHost } from './forge-module-host.ts';
import { compileModuleSchema } from './forge-module-schema.ts';
import { findOutboundPrivateData } from './outbound-privacy.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';

const VALID_AGENT_IDS = new Set<string>(AGENT_IDS);
const VALID_UI_POINTS = new Set<string>(capabilityUiExtensionPoints);
const SAFE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const CAPABILITY_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const MAX_PRIVACY_SCAN_STRINGS = 4096;
const MAX_HTTP_BODY_BYTES = 256 * 1024;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Texto que un agente no ve o que cambia de línea: controles, formato (incluidas las
 * marcas bidi y el bloque Tags, que codifica ASCII invisible), separadores de línea,
 * sustitutos sueltos, uso privado, puntos sin asignar, ignorables por omisión y
 * selectores de variación (F3).
 */
const INVISIBLE_TEXT_CLASS = String.raw`\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Variation_Selector}\p{Noncharacter_Code_Point}`;
const INVISIBLE_OR_SPACE_RUN_RE = new RegExp(`(?:[${INVISIBLE_TEXT_CLASS}]|\\p{White_Space})+`, 'gu');
/** En esquemas solo se admite el espacio llano: ni invisibles ni otros espacios. */
const UNSAFE_SCHEMA_TEXT_RE = new RegExp(`[${INVISIBLE_TEXT_CLASS}]|[^\\P{White_Space} ]`, 'u');

function hasUnsafeText(text: string): boolean {
  return UNSAFE_SCHEMA_TEXT_RE.test(text);
}

/** Palabras clave del perfil JSON Schema del host (`compileModuleSchema`). */
const SCHEMA_TYPE_NAMES = new Set(['null', 'boolean', 'object', 'array', 'string', 'number', 'integer']);
const SCHEMA_NUMERIC_KEYS = new Set(['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems']);
const SCHEMA_PROPERTY_NAME_RE = /^[\p{L}\p{N}_$.-]{1,64}$/u;
const MAX_SCHEMA_DEPTH = 32;
const MAX_SCHEMA_NODES = 4000;
const MAX_SCHEMA_STRING_LENGTH = 256;
const MAX_SCHEMA_PATTERN_LENGTH = 128;

/** F3: deja el texto declarado por la capacidad en una sola línea, sin caracteres invisibles. */
export function toSingleLine(text: string): string {
  return text.replace(INVISIBLE_OR_SPACE_RUN_RE, ' ').trim();
}

/**
 * F3: toda descripción que llega a un agente va marcada como texto externo no confiable.
 * Los corchetes del texto declarado se cambian por paréntesis para que no pueda fingir el
 * cierre del marco ni abrir otro con apariencia de instrucción del sistema.
 */
export function describeForAgent(capabilityId: string, version: string, description: string): string {
  const line = toSingleLine(description).replace(/\[/g, '(').replace(/\]/g, ')');
  return `[${FORGE_MCP_UNTRUSTED_TEXT_LABEL}] ${capabilityId} ${version}: ${line || '(sin descripción)'}`;
}

/**
 * F3: copia de un esquema JSON apta para mostrarse a un agente. Primero exige que el
 * host pueda compilarlo: un esquema que el host nunca ejecutaría no se publica. Después
 * lo reconstruye con la lista blanca del perfil del host, sin las anotaciones de texto
 * libre (`title`, `description`). Los valores de `const` y `enum` se copian como datos.
 * Exige nombres de propiedad llanos (también en `required`), cadenas cortas sin
 * caracteres invisibles y patrones acotados. Devuelve `null` si el esquema no cumple.
 *
 * Por omisión trata el esquema como el de los argumentos: rechaza las claves
 * `constructor` y `prototype`, que el puente HTTP no admite en una llamada. Con
 * `allowReservedKeys` (esquema de salida, que nunca viaja como argumento) las admite.
 * `__proto__` se rechaza siempre.
 */
export function sanitizeSchemaForAgent(
  schema: unknown,
  options: { allowReservedKeys?: boolean } = {},
): Record<string, unknown> | null {
  const reservedKey = (key: string) => key === '__proto__' || (!options.allowReservedKeys && FORBIDDEN_KEYS.has(key));
  if (!isPlainRecord(schema)) return null;
  try {
    compileModuleSchema(schema);
  } catch {
    return null;
  }
  let nodes = 0;
  const count = (depth: number) => {
    if (++nodes > MAX_SCHEMA_NODES || depth > MAX_SCHEMA_DEPTH) throw new Error('limit');
  };
  const text = (value: unknown, max: number): string => {
    if (typeof value !== 'string' || value.length > max || hasUnsafeText(value)) throw new Error('string');
    return value;
  };
  // Un nombre de propiedad es letra Unicode, pero no puede ser invisible (U+3164, U+115F…).
  // Las claves que el puente HTTP rechaza en los argumentos no se publican en la entrada.
  const propertyName = (value: unknown): string => {
    if (
      typeof value !== 'string' ||
      !SCHEMA_PROPERTY_NAME_RE.test(value) ||
      hasUnsafeText(value) ||
      reservedKey(value)
    ) {
      throw new Error('name');
    }
    return value;
  };
  const define = (target: Record<string, unknown>, key: string, value: unknown) => {
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  };
  const data = (value: unknown, depth: number): unknown => {
    count(depth);
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('number');
      return value;
    }
    if (typeof value === 'string') return text(value, MAX_SCHEMA_STRING_LENGTH);
    if (Array.isArray(value)) return value.map(item => data(item, depth + 1));
    if (!isPlainRecord(value)) throw new Error('type');
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (reservedKey(key)) throw new Error('key');
      define(out, text(key, 64), data(item, depth + 1));
    }
    return out;
  };
  const walk = (value: unknown, depth: number): unknown => {
    count(depth);
    if (typeof value === 'boolean') return value;
    if (!isPlainRecord(value)) throw new Error('type');
    const out: Record<string, unknown> = {};
    for (const [key, rule] of Object.entries(value)) {
      if (key === 'title' || key === 'description') continue;
      if (key === 'type') {
        const names = Array.isArray(rule) ? rule : [rule];
        if (!names.every(name => typeof name === 'string' && SCHEMA_TYPE_NAMES.has(name))) throw new Error('type');
        out.type = Array.isArray(rule) ? [...names] : rule;
      } else if (key === 'const') {
        out.const = data(rule, depth + 1);
      } else if (key === 'enum') {
        if (!Array.isArray(rule)) throw new Error('enum');
        out.enum = rule.map(item => data(item, depth + 1));
      } else if (key === 'required') {
        if (!Array.isArray(rule)) throw new Error('required');
        out.required = rule.map(propertyName);
      } else if (key === 'properties') {
        if (!isPlainRecord(rule)) throw new Error('properties');
        const properties: Record<string, unknown> = {};
        for (const [name, child] of Object.entries(rule)) define(properties, propertyName(name), walk(child, depth + 1));
        out.properties = properties;
      } else if (key === 'additionalProperties' || key === 'items') {
        out[key] = walk(rule, depth + 1);
      } else if (key === 'pattern') {
        out.pattern = text(rule, MAX_SCHEMA_PATTERN_LENGTH);
      } else if (SCHEMA_NUMERIC_KEYS.has(key)) {
        if (typeof rule !== 'number' || !Number.isFinite(rule)) throw new Error('number');
        out[key] = rule;
      } else {
        // Cualquier otra palabra clave la rechaza también el host; aquí no se publica.
        throw new Error('keyword');
      }
    }
    return out;
  };
  try {
    const result = walk(schema, 0);
    return isPlainRecord(result) ? result : null;
  } catch {
    return null;
  }
}

/**
 * Reglas del detector `containsPrivateData` de `mcp-stdio.mjs`, que la pasarela stdio
 * aplica a cada descriptor. El registro las aplica al descriptor final para que lo que
 * publica por HTTP sea exactamente lo que stdio deja pasar (F2). Una prueba de paridad
 * compara ambos detectores.
 */
const AGENT_BRIDGE_PRIVATE_TEXT: readonly RegExp[] = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/i,
  /\b(?:sk-(?:[a-z]+-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{10,})/,
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9_+/=.-]{8,}/i,
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret(?:_?access_?key)?|private[-_]?key|password|passwd|contrase(?:ñ|n)a|passphrase|token|cookie)["']?\s*(?:=\s*["']?[^\s"',;}]+|:\s*(?!(?:string|number|boolean|unknown|never|null|undefined|void|any)\b(?:\s*(?:[|&,;})\[\r\n]|\/\/)|$))["']?[^\s"',;}]+)/i,
  /\b[a-z][a-z0-9+.-]{0,24}:\/\/[^/\s@]+:[^/\s@]+@/i,
  /(?:[A-Z]:[\\/]+(?:Users|Documents and Settings)[\\/]|\/(?:Users|home)\/|\\\\[^\\/\s]+\\)[^\\/\s]+/i,
];

function agentBridgeFlags(value: unknown, seen = new Set<object>()): boolean {
  if (typeof value === 'string') {
    if (value.includes('@') && /[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}/i.test(value)) return true;
    return AGENT_BRIDGE_PRIVATE_TEXT.some(pattern => pattern.test(value));
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.entries(value).some(([key, item]) => agentBridgeFlags(key, seen) || agentBridgeFlags(item, seen));
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function jsonBytes(value: unknown): number {
  try {
    return utf8Bytes(JSON.stringify(value) ?? '');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * Recoge claves y valores de texto para el filtro de privacidad. Devuelve `false` si
 * hay más de las que se examinan: entonces la acción no se publica (falla cerrado).
 */
function collectStrings(value: unknown, out: string[], seen = new Set<object>()): boolean {
  if (typeof value === 'string') {
    out.push(value);
    return out.length <= MAX_PRIVACY_SCAN_STRINGS;
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) return true;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) if (!collectStrings(item, out, seen)) return false;
    return true;
  }
  for (const [key, item] of Object.entries(value)) {
    out.push(key);
    if (out.length > MAX_PRIVACY_SCAN_STRINGS || !collectStrings(item, out, seen)) return false;
  }
  return true;
}

/**
 * Divide `forge.<capabilityId>.<actionId>` por el último punto. Como el id de acción
 * no admite puntos, cada nombre tiene un único dueño posible (F1).
 */
export function parseForgeMcpToolName(toolName: unknown): { capabilityId: string; actionId: string } | null {
  if (
    typeof toolName !== 'string' ||
    toolName.length > FORGE_MCP_TOOL_NAME_MAX_LENGTH ||
    !toolName.startsWith(FORGE_MCP_TOOL_PREFIX)
  ) {
    return null;
  }
  const rest = toolName.slice(FORGE_MCP_TOOL_PREFIX.length);
  const cut = rest.lastIndexOf('.');
  if (cut <= 0) return null;
  const capabilityId = rest.slice(0, cut);
  const actionId = rest.slice(cut + 1);
  if (!CAPABILITY_ID_RE.test(capabilityId) || !FORGE_ACTION_ID_RE.test(actionId)) return null;
  return { capabilityId, actionId };
}

type CapabilityToolsResult = { tools: ForgeMcpToolDescriptor[]; rejected: ForgeExtensionRejection[] };

function mcpRejection(
  release: CapabilityReleaseRecord,
  reason: ForgeExtensionRejectionReason,
  message: string,
  extra: Partial<ForgeExtensionRejection> = {},
): ForgeExtensionRejection {
  return {
    surface: 'mcp-tool',
    capabilityId: String(release.manifest?.identity?.id ?? ''),
    version: String(release.manifest?.identity?.version ?? ''),
    reason,
    message,
    ...extra,
  };
}

function validateActionForMcp(
  release: CapabilityReleaseRecord,
  action: CapabilityActionSpec,
): { tool: ForgeMcpToolDescriptor } | { rejection: ForgeExtensionRejection } {
  const { manifest } = release;
  const capabilityId = manifest.identity.id;
  if (!isPlainRecord(action) || typeof action.id !== 'string' || !FORGE_ACTION_ID_RE.test(action.id)) {
    return {
      rejection: mcpRejection(
        release,
        'invalid-action-id',
        'Identificador de acción no exponible por MCP: solo se admiten [A-Za-z0-9_-], sin puntos.',
      ),
    };
  }
  const actionId = action.id;
  const toolName = `${FORGE_MCP_TOOL_PREFIX}${capabilityId}.${actionId}`;
  // Antes de cualquier rechazo que cite actionId o toolName en el informe: si el nombre trae
  // algo con forma de dato sensible, se rechaza sin repetirlo.
  if (findOutboundPrivateData([{ source: 'campo-0', text: toolName }]).length > 0 || agentBridgeFlags({ name: toolName })) {
    return {
      rejection: mcpRejection(release, 'private-data', 'La acción declara datos potencialmente sensibles.'),
    };
  }
  if (toolName.length > FORGE_MCP_TOOL_NAME_MAX_LENGTH) {
    return {
      rejection: mcpRejection(release, 'tool-name-too-long', `El nombre MCP supera ${FORGE_MCP_TOOL_NAME_MAX_LENGTH} caracteres.`, { actionId }),
    };
  }
  if (typeof action.description !== 'string' || utf8Bytes(action.description) > FORGE_MCP_MAX_DESCRIPTION_BYTES) {
    return {
      rejection: mcpRejection(release, 'description-too-large', `La descripción falta o supera ${FORGE_MCP_MAX_DESCRIPTION_BYTES} bytes.`, { actionId, toolName }),
    };
  }
  for (const schema of [action.inputSchema, action.outputSchema]) {
    if (!isPlainRecord(schema)) {
      return { rejection: mcpRejection(release, 'invalid-schema', 'Esquema de acción inválido.', { actionId, toolName }) };
    }
    if (jsonBytes(schema) > FORGE_MCP_MAX_SCHEMA_BYTES) {
      return {
        rejection: mcpRejection(release, 'schema-too-large', `Un esquema supera ${FORGE_MCP_MAX_SCHEMA_BYTES} bytes.`, { actionId, toolName }),
      };
    }
  }
  // F3: lo que llega al agente es la versión saneada y marcada, no el texto del plugin.
  // Los argumentos MCP son siempre un objeto: otra raíz no sería invocable.
  const inputSchema = action.inputSchema.type === 'object' ? sanitizeSchemaForAgent(action.inputSchema) : null;
  const outputSchema = sanitizeSchemaForAgent(action.outputSchema, { allowReservedKeys: true });
  if (!inputSchema || !outputSchema) {
    return {
      rejection: mcpRejection(release, 'invalid-schema', 'Un esquema de la acción no es exponible a agentes.', { actionId, toolName }),
    };
  }
  const line = toSingleLine(action.description);
  const description = describeForAgent(capabilityId, manifest.identity.version, line);
  // El nombre de la herramienta también llega al agente: pasa por el mismo filtro.
  const texts: string[] = [toolName, description];
  if (!collectStrings(inputSchema, texts) || !collectStrings(outputSchema, texts)) {
    return {
      rejection: mcpRejection(release, 'schema-too-large', 'Los esquemas tienen más textos de los que se examinan.', { actionId, toolName }),
    };
  }
  const hits = findOutboundPrivateData(texts.map((text, i) => ({ source: `campo-${i}`, text })));
  // F2: mismo detector que la pasarela stdio, sobre el descriptor tal como lo recibe.
  const bridgeHit =
    agentBridgeFlags({ name: toolName, description, inputSchema }) || agentBridgeFlags(outputSchema);
  if (hits.length > 0 || bridgeHit) {
    // Sin acción ni nombre: el dato sensible puede estar en ellos y el informe no lo repite.
    return {
      rejection: mcpRejection(release, 'private-data', 'La acción declara datos potencialmente sensibles.'),
    };
  }
  return {
    tool: {
      toolName,
      capabilityId,
      version: manifest.identity.version,
      packageSha256: manifest.distribution.packageSha256,
      activationSha256: release.activationSha256 ?? '',
      actionId,
      description,
      inputSchema,
      outputSchema,
    },
  };
}

/**
 * Valida una capacidad de forma aislada (F2). Si alguna acción es defectuosa se
 * aparta la capacidad completa y se reporta; las demás capacidades no se ven afectadas.
 */
function buildCapabilityMcpTools(release: CapabilityReleaseRecord): CapabilityToolsResult {
  try {
    const capabilityId = release.manifest?.identity?.id;
    if (typeof capabilityId !== 'string' || !CAPABILITY_ID_RE.test(capabilityId)) {
      return { tools: [], rejected: [mcpRejection(release, 'invalid-manifest', 'Identificador de capacidad no exponible por MCP.')] };
    }
    const actions = release.manifest.actions;
    if (!Array.isArray(actions)) {
      return { tools: [], rejected: [mcpRejection(release, 'invalid-manifest', 'La capacidad no declara acciones válidas.')] };
    }
    // La ligadura de cada llamada repite la versión: una que la pasarela no aceptaría no se publica.
    const version = release.manifest.identity?.version;
    if (typeof version !== 'string' || version.length > FORGE_MCP_MAX_VERSION_LENGTH) {
      return {
        tools: [],
        rejected: [mcpRejection(release, 'invalid-manifest', `La versión supera ${FORGE_MCP_MAX_VERSION_LENGTH} caracteres.`, { version: '' })],
      };
    }
    // Una sola entrada por capacidad desmesurada: sus diagnósticos tampoco crecen sin límite.
    if (actions.length > FORGE_MCP_MAX_ACTIONS_PER_CAPABILITY) {
      return {
        tools: [],
        rejected: [
          mcpRejection(release, 'catalog-too-large', `La capacidad declara más de ${FORGE_MCP_MAX_ACTIONS_PER_CAPABILITY} acciones.`),
        ],
      };
    }
    const tools: ForgeMcpToolDescriptor[] = [];
    const rejected: ForgeExtensionRejection[] = [];
    const seen = new Set<string>();
    for (const action of actions) {
      const result = validateActionForMcp(release, action);
      if ('rejection' in result) {
        rejected.push(result.rejection);
        continue;
      }
      // Dos acciones que solo difieren en mayúsculas chocan en clientes que no distinguen.
      const key = result.tool.toolName.toLowerCase();
      if (seen.has(key)) {
        rejected.push(
          mcpRejection(release, 'tool-name-collision', 'Acción duplicada dentro de la capacidad.', {
            actionId: result.tool.actionId,
            toolName: result.tool.toolName,
          }),
        );
        continue;
      }
      seen.add(key);
      tools.push(result.tool);
    }
    if (rejected.length > 0) return { tools: [], rejected };
    if (jsonBytes(tools) > FORGE_MCP_MAX_CAPABILITY_CATALOG_BYTES) {
      return {
        tools: [],
        rejected: [
          mcpRejection(
            release,
            'catalog-too-large',
            `Las herramientas de la capacidad superan ${FORGE_MCP_MAX_CAPABILITY_CATALOG_BYTES} bytes.`,
          ),
        ],
      };
    }
    return { tools, rejected };
  } catch {
    return { tools: [], rejected: [mcpRejection(release, 'invalid-manifest', 'Manifiesto ilegible para la pasarela MCP.')] };
  }
}

const UI_DOCUMENT_EXTENSIONS = new Set(['.md', '.txt', '.json', '.pdf', '.png', '.jpg', '.jpeg', '.webp']);
const UI_DOCUMENT_BARE_NAMES = new Set(['LICENSE', 'NOTICE', 'COPYING', 'README']);
const UI_DOCUMENT_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/;
const MAX_UI_DOCUMENTS = 32;

/**
 * F9: un documento asociado solo se publica si es un archivo del paquete sellado,
 * con nombre llano y de un tipo que la interfaz muestra como dato (nunca HTML ni guiones).
 */
function normalizeUiDocument(doc: unknown, packageFiles: ReadonlySet<string>): string | null {
  if (typeof doc !== 'string') return null;
  const normalized = doc.replaceAll('\\', '/');
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (!UI_DOCUMENT_SEGMENT_RE.test(segment) || segment.endsWith('.') || segment.endsWith(' ')) return null;
  }
  const last = segments[segments.length - 1]!;
  const dot = last.lastIndexOf('.');
  const allowedType = dot > 0
    ? UI_DOCUMENT_EXTENSIONS.has(last.slice(dot).toLowerCase())
    : UI_DOCUMENT_BARE_NAMES.has(last);
  if (!allowedType || !packageFiles.has(normalized)) return null;
  return normalized;
}

function buildCapabilityUiExtensions(
  release: CapabilityReleaseRecord,
): { uiExtensions: DeclarativeUiExtensionDescriptor[]; rejected: ForgeExtensionRejection[] } {
  const base = {
    surface: 'ui-extension' as const,
    capabilityId: String(release.manifest?.identity?.id ?? ''),
    version: String(release.manifest?.identity?.version ?? ''),
  };
  const reject = (reason: ForgeExtensionRejectionReason, message: string) => ({
    uiExtensions: [],
    rejected: [{ ...base, reason, message }],
  });
  try {
    const { manifest } = release;
    const ui = manifest.uiExtensions;
    if (!isPlainRecord(ui) || ui.injectsIntoPrivilegedRenderer !== false) {
      return reject('unsafe-ui-extension', 'La capacidad no declara una extensión estrictamente declarativa.');
    }
    if (!Array.isArray(ui.extensionPoints) || !Array.isArray(ui.associatedDocuments)) {
      return reject('invalid-manifest', 'Extensión UI ilegible.');
    }
    for (const point of ui.extensionPoints) {
      if (typeof point !== 'string' || !VALID_UI_POINTS.has(point)) {
        return reject('invalid-extension-point', 'Punto de extensión UI no autorizado.');
      }
    }
    if (ui.associatedDocuments.length > MAX_UI_DOCUMENTS) {
      return reject('unsafe-document', `La extensión declara más de ${MAX_UI_DOCUMENTS} documentos.`);
    }
    const packageFiles = new Set(
      Array.isArray(manifest.distribution?.packageFiles)
        ? manifest.distribution.packageFiles.filter((file): file is string => typeof file === 'string')
        : [],
    );
    const documents: string[] = [];
    for (const doc of ui.associatedDocuments) {
      const normalized = normalizeUiDocument(doc, packageFiles);
      if (normalized === null) {
        return reject(
          'unsafe-document',
          'Un documento asociado no pertenece al paquete sellado o no es de un tipo publicable.',
        );
      }
      if (!documents.includes(normalized)) documents.push(normalized);
    }
    if (manifest.actions.length > FORGE_MCP_MAX_ACTIONS_PER_CAPABILITY) {
      return reject('catalog-too-large', `La capacidad declara más de ${FORGE_MCP_MAX_ACTIONS_PER_CAPABILITY} acciones.`);
    }
    // Lo que muestra la interfaz pasa por el mismo filtro de datos privados que lo que llega al agente.
    if (findOutboundPrivateData(documents.map((text, i) => ({ source: `doc-${i}`, text }))).length > 0 || agentBridgeFlags(documents)) {
      return reject('private-data', 'La extensión declara datos potencialmente sensibles.');
    }
    const actions: DeclarativeUiExtensionDescriptor['actions'] = [];
    for (const action of manifest.actions) {
      const inputSchema = sanitizeSchemaForAgent(action.inputSchema);
      const outputSchema = sanitizeSchemaForAgent(action.outputSchema);
      if (
        typeof action.id !== 'string' ||
        !SAFE_ID_RE.test(action.id) ||
        typeof action.description !== 'string' ||
        utf8Bytes(action.description) > FORGE_MCP_MAX_DESCRIPTION_BYTES ||
        !inputSchema ||
        !outputSchema
      ) {
        return reject('invalid-manifest', 'Una acción de la capacidad no es publicable en la interfaz.');
      }
      const texts: string[] = [action.id, action.description];
      if (!collectStrings(inputSchema, texts) || !collectStrings(outputSchema, texts)) {
        return reject('schema-too-large', 'Los esquemas tienen más textos de los que se examinan.');
      }
      if (findOutboundPrivateData(texts.map((text, i) => ({ source: `campo-${i}`, text }))).length > 0 || agentBridgeFlags(texts)) {
        return reject('private-data', 'La extensión declara datos potencialmente sensibles.');
      }
      actions.push({
        id: action.id,
        description: toSingleLine(action.description),
        inputSchema,
        outputSchema,
        effects: [...action.effects],
      });
    }
    const points = [...new Set(ui.extensionPoints)];
    return {
      uiExtensions: points.map(point => ({
        capabilityId: manifest.identity.id,
        version: manifest.identity.version,
        packageSha256: manifest.distribution.packageSha256,
        extensionPoint: point,
        associatedDocuments: [...documents],
        actions: structuredClone(actions),
        declarativeOnly: true as const,
      })),
      rejected: [],
    };
  } catch {
    return reject('invalid-manifest', 'Manifiesto ilegible para extensiones UI.');
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptySafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_RE.test(value.trim());
}

function validateSession(session: ForgeAgentSessionContext): ForgeAgentSessionContext {
  if (!isPlainRecord(session)) {
    throw new ForgeExtensionError('unauthorized-session', 'La sesión del agente es obligatoria.');
  }
  if (!isNonEmptySafeId(session.sessionId)) {
    throw new ForgeExtensionError('unauthorized-session', 'sessionId de agente inválido.');
  }
  if (!isNonEmptySafeId(session.projectId) || session.projectId.trim() === 'global') {
    throw new ForgeExtensionError('unauthorized-session', 'projectId de proyecto inválido para invocar FORJA.');
  }
  if (typeof session.agentId !== 'string' || !VALID_AGENT_IDS.has(session.agentId)) {
    throw new ForgeExtensionError('unauthorized-session', 'agentId no autorizado.');
  }
  if (session.actorAuthority !== undefined && session.actorAuthority !== 'imported-untrusted') {
    throw new ForgeExtensionError('unauthorized-session', 'actorAuthority inválido.');
  }
  return {
    sessionId: session.sessionId.trim(),
    projectId: session.projectId.trim(),
    agentId: session.agentId,
    ...(session.actorAuthority ? { actorAuthority: session.actorAuthority } : {}),
  };
}

/** Consulta de política sin efectos: decide qué ve una sesión al listar (F4). */
export type ForgeExtensionAccessInspector = Pick<PolicyBrokerService, 'inspectAccess'>;

export interface ForgeExtensionRegistryOptions {
  now?: () => Date;
  /**
   * Broker de política. Sin él, ninguna sesión ve herramientas al listar y el
   * puente HTTP no se puede crear: el catálogo por sesión falla cerrado.
   */
  accessInspector?: ForgeExtensionAccessInspector;
  /**
   * Destino duradero de las denegaciones (F7). Sus fallos, síncronos o asíncronos,
   * no afectan a la pasarela.
   */
  onDenial?: (record: ForgeGatewayDenialRecord) => unknown;
}

const MAX_DENIAL_RECORDS = 256;
/** Denegaciones previas a la autenticación: anillo propio y agrupadas por ventana (F7). */
const MAX_PRE_AUTH_DENIAL_RECORDS = 64;
const PRE_AUTH_DENIAL_WINDOW_MS = 1000;
const PRE_AUTH_DENIAL_REASONS = new Set<ForgeGatewayDenialReason>(['bad-origin', 'bad-credential']);

type SequencedDenial = { seq: number; record: ForgeGatewayDenialRecord };

type SealedActive = { releases: CapabilityReleaseRecord[]; invalid: Array<{ capabilityId: string; version: string }> };

export class ForgeExtensionRegistry {
  private readonly registry: ForgeManifestRegistry;
  private readonly host: Pick<ForgeModuleHost, 'invoke'>;
  private readonly now: () => Date;
  private readonly accessInspector: ForgeExtensionAccessInspector | undefined;
  private readonly onDenial: ((record: ForgeGatewayDenialRecord) => unknown) | undefined;
  private readonly denials: SequencedDenial[] = [];
  private readonly preAuthDenials: SequencedDenial[] = [];
  private readonly preAuthWindows = new Map<
    ForgeGatewayDenialReason,
    { startMs: number; suppressed: number; flush?: ReturnType<typeof setTimeout> }
  >();
  private denialSeq = 0;

  constructor(
    registry: ForgeManifestRegistry,
    host: Pick<ForgeModuleHost, 'invoke'>,
    options: ForgeExtensionRegistryOptions = {},
  ) {
    this.registry = registry;
    this.host = host;
    this.now = options.now ?? (() => new Date());
    this.accessInspector = options.accessInspector;
    this.onDenial = options.onDenial;
  }

  /** `true` si el registro puede decidir qué ve cada sesión. */
  get canAuthorizeSessions(): boolean {
    return this.accessInspector !== undefined;
  }

  /**
   * F6: el catálogo pasa por la misma compuerta que la invocación. Una versión
   * activa cuyo sello ya no coincide con lo aprobado se aparta y se reporta.
   */
  private async getSealedActiveReleases(): Promise<SealedActive> {
    const snap = await this.registry.getSnapshot();
    const releases: CapabilityReleaseRecord[] = [];
    const invalid: SealedActive['invalid'] = [];
    for (const entry of snap.capabilities) {
      if (!entry.activeVersion || entry.status !== 'active') continue;
      try {
        releases.push(this.registry.getActiveReleaseForInvocation(entry.id));
      } catch {
        invalid.push({ capabilityId: String(entry.id), version: String(entry.activeVersion) });
      }
    }
    releases.sort((a, b) => a.manifest.identity.id.localeCompare(b.manifest.identity.id));
    return { releases, invalid };
  }

  private static sealRejections(
    surface: ForgeExtensionRejection['surface'],
    invalid: SealedActive['invalid'],
  ): ForgeExtensionRejection[] {
    return invalid.map(item => ({
      surface,
      capabilityId: item.capabilityId,
      version: item.version,
      reason: 'seal-invalid' as const,
      message: 'La versión activa no coincide con su aprobación; no se publica.',
    }));
  }

  /** F10: cada capacidad se valida por separado; una insegura no oculta a las demás. */
  async listActiveUiExtensionsReport(): Promise<ForgeUiExtensionsReport> {
    const active = await this.getSealedActiveReleases();
    const uiExtensions: DeclarativeUiExtensionDescriptor[] = [];
    const rejected = ForgeExtensionRegistry.sealRejections('ui-extension', active.invalid);
    for (const release of active.releases) {
      const result = buildCapabilityUiExtensions(release);
      uiExtensions.push(...result.uiExtensions);
      rejected.push(...result.rejected);
    }
    uiExtensions.sort(
      (a, b) =>
        a.capabilityId.localeCompare(b.capabilityId) || a.extensionPoint.localeCompare(b.extensionPoint),
    );
    return { uiExtensions, rejected };
  }

  async listActiveUiExtensions(): Promise<DeclarativeUiExtensionDescriptor[]> {
    return (await this.listActiveUiExtensionsReport()).uiExtensions;
  }

  /**
   * F1 + F2: catálogo MCP con aislamiento por capacidad. Las defectuosas se apartan
   * y se reportan en `rejected`; las sanas siguen publicándose.
   */
  async listActiveMcpToolsReport(): Promise<ForgeMcpToolsReport> {
    const { tools, rejected } = await this.buildMcpCatalog();
    return { tools, rejected };
  }

  /**
   * Catálogo y huella de una misma lectura del registro: la huella siempre describe
   * exactamente las herramientas que la acompañan.
   */
  private async buildMcpCatalog(): Promise<ForgeMcpToolsReport & { revision: string }> {
    const active = await this.getSealedActiveReleases();
    const tools: ForgeMcpToolDescriptor[] = [];
    const rejected = ForgeExtensionRegistry.sealRejections('mcp-tool', active.invalid);
    let catalogBytes = 0;
    // Orden estable por id: el presupuesto total aparta siempre las mismas capacidades.
    for (const release of active.releases) {
      const result = buildCapabilityMcpTools(release);
      for (const item of result.rejected) rejected.push(item);
      if (result.tools.length === 0) continue;
      const bytes = jsonBytes(result.tools);
      if (catalogBytes + bytes > FORGE_MCP_MAX_CATALOG_BYTES) {
        rejected.push(
          mcpRejection(release, 'catalog-too-large', `El catálogo superaría ${FORGE_MCP_MAX_CATALOG_BYTES} bytes; la capacidad no se publica.`),
        );
        continue;
      }
      catalogBytes += bytes;
      for (const tool of result.tools) tools.push(tool);
    }
    tools.sort((a, b) => a.toolName.localeCompare(b.toolName));
    return { tools, rejected, revision: ForgeExtensionRegistry.revisionOf(active.releases) };
  }

  private static revisionOf(releases: readonly CapabilityReleaseRecord[]): string {
    const hash = createHash('sha256');
    for (const release of releases) {
      hash.update(
        `${release.manifest.identity.id}\u0000${release.manifest.identity.version}\u0000${release.manifest.distribution.packageSha256}\u0000${release.activationSha256 ?? ''}\n`,
      );
    }
    return hash.digest('hex');
  }

  async listActiveMcpTools(): Promise<ForgeMcpToolDescriptor[]> {
    return (await this.listActiveMcpToolsReport()).tools;
  }

  /** ¿El broker concede a esta sesión invocar capacidades? Sin efectos ni registro. */
  private sessionMayInvoke(session: ForgeAgentSessionContext): boolean {
    if (!this.accessInspector || session.actorAuthority === 'imported-untrusted') return false;
    try {
      const decision = this.accessInspector.inspectAccess({
        projectId: session.projectId,
        agentId: session.agentId,
        capability: 'child-process',
        ...(session.actorAuthority ? { authority: session.actorAuthority } : {}),
      });
      return decision.allowed === true;
    } catch {
      return false;
    }
  }

  /**
   * F4: catálogo visto por una sesión. Solo lista lo que esa sesión puede invocar;
   * una sesión sin concesión recibe una lista vacía. La decisión vinculante sigue
   * siendo la del host en cada llamada.
   */
  async listMcpToolsForSession(session: ForgeAgentSessionContext): Promise<ForgeMcpSessionToolsReport> {
    const safeSession = validateSession(session);
    // Una sesión sin concesión no recibe ni la huella: delataría activaciones y revocaciones.
    if (!this.sessionMayInvoke(safeSession)) {
      return { authorized: false, revision: '', tools: [], rejected: [] };
    }
    const { revision, tools, rejected } = await this.buildMcpCatalog();
    return { authorized: true, revision, tools, rejected };
  }

  /**
   * Resuelve una herramienta tal como la publicaría el catálogo: misma validación por
   * capacidad y mismo presupuesto total. Una capacidad defectuosa no afecta a las demás.
   * `null` si no es exponible.
   */
  async resolveActiveMcpTool(toolName: string): Promise<ForgeMcpToolDescriptor | null> {
    if (!parseForgeMcpToolName(toolName)) return null;
    const { tools } = await this.listActiveMcpToolsReport();
    return tools.find(tool => tool.toolName === toolName) ?? null;
  }

  /** Igual que `resolveActiveMcpTool`, pero `null` si la sesión no puede invocar (F4). */
  async resolveMcpToolForSession(
    session: ForgeAgentSessionContext,
    toolName: string,
  ): Promise<ForgeMcpToolDescriptor | null> {
    const safeSession = validateSession(session);
    if (!this.sessionMayInvoke(safeSession)) return null;
    return this.resolveActiveMcpTool(toolName);
  }

  /**
   * Huella del catálogo activo (id, versión y sello de cada capacidad activa). Cambia
   * cuando se activa, revoca o revierte algo.
   */
  async getCatalogRevision(): Promise<string> {
    return ForgeExtensionRegistry.revisionOf((await this.getSealedActiveReleases()).releases);
  }

  async getSnapshot(): Promise<ForgeExtensionRegistrySnapshot> {
    const [ui, mcp] = await Promise.all([this.listActiveUiExtensionsReport(), this.listActiveMcpToolsReport()]);
    return {
      schemaVersion: 1,
      generatedAt: this.now().toISOString(),
      uiExtensions: ui.uiExtensions,
      mcpTools: mcp.tools,
      rejected: [...ui.rejected, ...mcp.rejected],
    };
  }

  /** F7: denegaciones recientes de la pasarela (copia; las más nuevas al final). */
  listDenials(): ForgeGatewayDenialRecord[] {
    return [...this.preAuthDenials, ...this.denials]
      .sort((a, b) => a.seq - b.seq)
      .map(item => ({ ...item.record }));
  }

  /**
   * F7: registra una denegación. Solo guarda identificadores ya validados; nunca
   * entradas, texto libre del cliente ni credenciales.
   */
  recordDenial(
    reason: ForgeGatewayDenialReason,
    context: {
      session?: Partial<ForgeAgentSessionContext> | null;
      capabilityId?: string | null;
      actionId?: string | null;
      hostErrorCode?: string;
    } = {},
  ): void {
    // Un identificador con forma de dato sensible (credencial, correo, ruta) no se guarda.
    const safe = (value: unknown): string | null =>
      isNonEmptySafeId(value) &&
      !agentBridgeFlags(value) &&
      findOutboundPrivateData([{ source: 'id', text: value }]).length === 0
        ? value.trim()
        : null;
    // Sin credencial no se puede inundar el registro: una entrada por motivo y ventana,
    // en un anillo aparte que nunca desplaza las denegaciones de la sesión autenticada.
    const preAuth = PRE_AUTH_DENIAL_REASONS.has(reason);
    let suppressed = 0;
    if (preAuth) {
      const nowMs = Date.now();
      const window = this.preAuthWindows.get(reason);
      if (window && nowMs - window.startMs < PRE_AUTH_DENIAL_WINDOW_MS) {
        window.suppressed++;
        // Si no llega otra denegación, el recuento se emite igualmente al cerrar la ventana.
        window.flush ??= setTimeout(() => {
          window.flush = undefined;
          if (this.preAuthWindows.get(reason) !== window || window.suppressed === 0) return;
          const count = window.suppressed;
          window.suppressed = 0;
          this.storeDenial(true, this.buildDenialRecord(reason, {}, safe, count));
        }, Math.max(0, window.startMs + PRE_AUTH_DENIAL_WINDOW_MS - nowMs));
        window.flush.unref?.();
        return;
      }
      suppressed = window?.suppressed ?? 0;
      if (window?.flush) clearTimeout(window.flush);
      this.preAuthWindows.set(reason, { startMs: nowMs, suppressed: 0 });
    }
    this.storeDenial(preAuth, this.buildDenialRecord(reason, context, safe, suppressed));
  }

  private buildDenialRecord(
    reason: ForgeGatewayDenialReason,
    context: {
      session?: Partial<ForgeAgentSessionContext> | null;
      capabilityId?: string | null;
      actionId?: string | null;
      hostErrorCode?: string;
    },
    safe: (value: unknown) => string | null,
    suppressed: number,
  ): ForgeGatewayDenialRecord {
    return {
      at: this.now().toISOString(),
      reason,
      sessionId: safe(context.session?.sessionId),
      projectId: safe(context.session?.projectId),
      agentId:
        typeof context.session?.agentId === 'string' && VALID_AGENT_IDS.has(context.session.agentId)
          ? context.session.agentId
          : null,
      capabilityId: safe(context.capabilityId),
      actionId: safe(context.actionId),
      ...(typeof context.hostErrorCode === 'string' && SAFE_ID_RE.test(context.hostErrorCode)
        ? { hostErrorCode: context.hostErrorCode }
        : {}),
      ...(suppressed > 0 ? { suppressed } : {}),
    };
  }

  private storeDenial(preAuth: boolean, record: ForgeGatewayDenialRecord): void {
    const ring = preAuth ? this.preAuthDenials : this.denials;
    const limit = preAuth ? MAX_PRE_AUTH_DENIAL_RECORDS : MAX_DENIAL_RECORDS;
    ring.push({ seq: ++this.denialSeq, record });
    if (ring.length > limit) ring.splice(0, ring.length - limit);
    try {
      const pending: unknown = this.onDenial?.({ ...record });
      // El destino externo no puede tumbar la pasarela, tampoco con una promesa rechazada.
      if (pending && typeof (pending as Promise<void>).then === 'function') {
        (pending as Promise<void>).then(undefined, () => {});
      }
    } catch {
      // Ídem para un fallo síncrono.
    }
  }

  async invokeMcpTool(
    session: ForgeAgentSessionContext,
    toolName: string,
    input: unknown,
    signal?: AbortSignal,
    binding: ForgeMcpInvocationBinding = {},
  ): Promise<ForgeMcpInvocationReceipt> {
    let safeSession: ForgeAgentSessionContext;
    try {
      safeSession = validateSession(session);
    } catch (error) {
      this.recordDenial('unauthorized-session', { session: isPlainRecord(session) ? session : null });
      throw error;
    }

    // F4: una sesión sin concesión recibe siempre la misma respuesta, antes de mirar el
    // nombre, para no delatar qué capacidades, acciones o versiones están activas.
    if (!this.sessionMayInvoke(safeSession)) {
      this.recordDenial('not-authorized', { session: safeSession });
      throw new ForgeExtensionError('unauthorized-session', 'La sesión no tiene concesión para invocar capacidades FORJA.');
    }

    const parsed = parseForgeMcpToolName(toolName);
    if (!parsed) {
      this.recordDenial('unknown-tool', { session: safeSession });
      throw new ForgeExtensionError('unknown-tool', 'Herramienta MCP FORJA inválida o no exponible.');
    }
    const { capabilityId, actionId } = parsed;

    let liveRelease: CapabilityReleaseRecord;
    try {
      liveRelease = this.registry.getActiveReleaseForInvocation(capabilityId);
    } catch {
      this.recordDenial('inactive-capability', { session: safeSession, capabilityId, actionId });
      throw new ForgeExtensionError(
        'inactive-capability',
        `La capacidad "${capabilityId}" no está activa o fue revocada en esta sesión.`,
      );
    }

    // Solo se invoca lo que la pasarela publicaría: misma validación y presupuesto que al listar.
    const published = await this.resolveActiveMcpTool(toolName);
    const exposable =
      published &&
      published.version === liveRelease.manifest.identity.version &&
      published.packageSha256 === liveRelease.manifest.distribution.packageSha256 &&
      published.activationSha256 === (liveRelease.activationSha256 ?? '')
        ? published
        : null;
    if (!exposable) {
      this.recordDenial('unknown-tool', { session: safeSession, capabilityId, actionId });
      throw new ForgeExtensionError(
        'unknown-tool',
        `La acción "${actionId}" no existe o no es exponible en la versión activa de "${capabilityId}".`,
      );
    }

    // F4: la llamada queda ligada a la versión que el cliente vio al listar.
    const versionStale =
      binding.expectedVersion !== undefined && binding.expectedVersion !== exposable.version;
    const hashStale =
      binding.expectedPackageSha256 !== undefined && binding.expectedPackageSha256 !== exposable.packageSha256;
    const activationStale =
      binding.expectedActivationSha256 !== undefined && binding.expectedActivationSha256 !== exposable.activationSha256;
    const staleTool = () => {
      this.recordDenial('stale-tool', { session: safeSession, capabilityId, actionId });
      return new ForgeExtensionError(
        'stale-tool',
        `La versión activa de "${capabilityId}" cambió desde que se listó; vuelve a listar las herramientas.`,
      );
    };
    if (versionStale || hashStale || activationStale) throw staleTool();

    // Una llamada cancelada (sesión revocada, caducada o cerrada) no llega a despacharse.
    if (signal?.aborted) {
      throw new ForgeExtensionError('invocation-failed', 'La invocación se canceló antes de ejecutarse.');
    }

    const hostResponse = await this.host.invoke(
      {
        schemaVersion: 1,
        projectId: safeSession.projectId,
        capabilityId,
        actionId,
        actor: {
          id: safeSession.sessionId,
          agentId: safeSession.agentId,
          ...(safeSession.actorAuthority ? { authority: safeSession.actorAuthority } : {}),
        },
        input,
        // El host vuelve a leer la versión activa: solo ejecuta si sigue siendo la publicada.
        expectedRelease: {
          version: exposable.version,
          packageSha256: exposable.packageSha256,
          activationSha256: exposable.activationSha256,
        },
      },
      signal,
    );

    if (!hostResponse.ok && hostResponse.error.code === 'inactive-release') throw staleTool();

    if (!hostResponse.ok && hostResponse.error.code === 'operation-denied') {
      this.recordDenial('host-denied', {
        session: safeSession,
        capabilityId,
        actionId,
        hostErrorCode: hostResponse.error.code,
      });
    }

    // F8: el recibo informa lo que el host ejecutó, no lo que se consultó antes.
    const executedVersion = hostResponse.invocation.version ?? exposable.version;
    const executedSha256 = hostResponse.invocation.packageSha256 ?? exposable.packageSha256;

    return {
      invocationId: hostResponse.invocation.id,
      sessionId: safeSession.sessionId,
      projectId: safeSession.projectId,
      agentId: safeSession.agentId,
      capabilityId,
      version: executedVersion,
      packageSha256: executedSha256,
      actionId,
      ok: hostResponse.ok,
      ...(hostResponse.ok
        ? { output: hostResponse.output }
        : {
            errorCode: hostResponse.error.code,
            errorMessage: hostResponse.error.message,
          }),
      artifactIds: [...hostResponse.invocation.artifactIds],
      durationMs: hostResponse.invocation.durationMs,
      recordedAt: this.now().toISOString(),
    };
  }
}

export interface ForgeCapabilitiesHttpBridge {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  /** Instante ISO en que la credencial deja de valer. */
  readonly expiresAt: string;
  /** Invalida la credencial de inmediato sin cerrar el servidor. */
  revoke(): void;
  close(): Promise<void>;
}

export interface ForgeCapabilitiesHttpBridgeOptions {
  session: ForgeAgentSessionContext;
  /** Vida de la credencial en milisegundos. Obligatoria: la sesión siempre caduca (F4). */
  sessionTtlMs: number;
  /** Consulta viva del dueño de la sesión; si devuelve `false`, la credencial deja de valer. */
  isSessionActive?: () => boolean;
  host?: '127.0.0.1';
  port?: number;
  /** Llamadas simultáneas admitidas (1–16; 4 por omisión). */
  maxConcurrentCalls?: number;
}

const MAX_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const HTTP_MAX_CONNECTIONS = 8;
const SESSION_MONITOR_INTERVAL_MS = 250;
const DEFAULT_MAX_CONCURRENT_CALLS = 4;

function findForbiddenKeyRecursive(value: unknown, seen = new Set<object>()): string | null {
  if (typeof value !== 'object' || value === null) return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenKeyRecursive(item, seen);
      if (hit) return hit;
    }
    return null;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) return key;
    const hit = findForbiddenKeyRecursive((value as Record<string, unknown>)[key], seen);
    if (hit) return hit;
  }
  return null;
}

class BodyTooLargeError extends ForgeExtensionError {
  constructor() {
    super('invalid-input', 'El cuerpo HTTP excede 256 KiB.');
  }
}

function readBoundedJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_HTTP_BODY_BYTES) {
        settled = true;
        // No se drena el resto: quien responde cierra la conexión.
        req.pause();
        rejectBody(new BodyTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks, total).toString('utf8');
        const parsed: unknown = text.trim() ? JSON.parse(text) : {};
        if (!isPlainRecord(parsed)) {
          rejectBody(new ForgeExtensionError('invalid-input', 'Se esperaba un objeto JSON.'));
          return;
        }
        if (findForbiddenKeyRecursive(parsed)) {
          rejectBody(new ForgeExtensionError('invalid-input', 'Clave prohibida en carga HTTP.'));
          return;
        }
        resolveBody(parsed);
      } catch {
        rejectBody(new ForgeExtensionError('invalid-input', 'JSON inválido en solicitud HTTP.'));
      }
    });
    req.on('error', () => {
      if (!settled) {
        settled = true;
        rejectBody(new ForgeExtensionError('invocation-failed', 'Error leyendo solicitud HTTP local.'));
      }
    });
    // Un cliente que corta a mitad del cuerpo no deja la promesa pendiente para siempre.
    req.once('close', () => {
      if (!settled && !req.complete) {
        settled = true;
        rejectBody(new ForgeExtensionError('invocation-failed', 'La conexión se cerró antes de terminar la solicitud.'));
      }
    });
  });
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  if (res.headersSent || res.destroyed) return;
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'close',
  });
  res.end(json);
}

const HTTP_STATUS_BY_CODE: Record<string, number> = {
  'inactive-capability': 403,
  'unknown-tool': 404,
  'unauthorized-session': 401,
  'stale-tool': 409,
  busy: 429,
};

export async function createForgeCapabilitiesHttpBridge(
  extensionRegistry: ForgeExtensionRegistry,
  options: ForgeCapabilitiesHttpBridgeOptions,
): Promise<ForgeCapabilitiesHttpBridge> {
  const safeSession = validateSession(options.session);
  if (!extensionRegistry.canAuthorizeSessions) {
    throw new ForgeExtensionError(
      'invalid-input',
      'El puente de capacidades requiere un registro con broker de política (accessInspector).',
    );
  }
  const host = options.host ?? '127.0.0.1';
  if (host !== '127.0.0.1') {
    throw new ForgeExtensionError('unsafe-extension', 'El puente HTTP de capacidades solo admite loopback 127.0.0.1.');
  }
  const requestedPort = options.port ?? 0;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new ForgeExtensionError('invalid-input', 'Puerto inválido para el puente HTTP local.');
  }
  const ttlMs = options.sessionTtlMs;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_SESSION_TTL_MS) {
    throw new ForgeExtensionError('invalid-input', 'sessionTtlMs debe estar entre 1 ms y 24 horas.');
  }
  const maxConcurrentCalls = options.maxConcurrentCalls ?? DEFAULT_MAX_CONCURRENT_CALLS;
  if (!Number.isInteger(maxConcurrentCalls) || maxConcurrentCalls < 1 || maxConcurrentCalls > 16) {
    throw new ForgeExtensionError('invalid-input', 'maxConcurrentCalls debe estar entre 1 y 16.');
  }
  if (options.isSessionActive !== undefined && typeof options.isSessionActive !== 'function') {
    throw new ForgeExtensionError('invalid-input', 'isSessionActive debe ser una función.');
  }

  const token = randomBytes(32).toString('base64url');
  const expectedAuth = Buffer.from(`Bearer ${token}`, 'utf8');
  const expiresAtMs = Date.now() + ttlMs;
  let revoked = false;
  let activeCalls = 0;
  let expectedHostHeader = '';

  // Perder al dueño es definitivo: la credencial no vuelve a valer aunque reaparezca.
  const sessionState = (): 'ok' | 'session-expired' | 'session-revoked' => {
    if (revoked) return 'session-revoked';
    if (Date.now() >= expiresAtMs) return 'session-expired';
    let ownerActive = false;
    try {
      ownerActive = !options.isSessionActive || options.isSessionActive() === true;
    } catch {
      ownerActive = false;
    }
    if (!ownerActive) {
      revoked = true;
      return 'session-revoked';
    }
    return 'ok';
  };
  const rejectEndedSession = (res: ServerResponse): boolean => {
    const state = sessionState();
    if (state === 'ok') return false;
    extensionRegistry.recordDenial(state, { session: safeSession });
    writeJson(res, 401, {
      ok: false,
      errorCode: 'unauthorized-session',
      errorMessage: 'La sesión de la pasarela caducó o fue revocada.',
    });
    return true;
  };

  // F4: revocar, caducar o perder la sesión del dueño cancela también lo que está en curso.
  const inFlight = new Set<AbortController>();
  let sessionMonitor: ReturnType<typeof setInterval> | undefined;
  const abortInFlight = (reason: string) => {
    for (const controller of inFlight) controller.abort(new Error(reason));
  };
  const watchSession = () => {
    if (sessionMonitor || inFlight.size === 0) return;
    sessionMonitor = setInterval(() => {
      if (inFlight.size === 0) {
        clearInterval(sessionMonitor);
        sessionMonitor = undefined;
        return;
      }
      if (sessionState() !== 'ok') abortInFlight('La sesión de la pasarela caducó o fue revocada.');
    }, SESSION_MONITOR_INTERVAL_MS);
    sessionMonitor.unref();
  };

  const server = createServer(
    {
      maxHeaderSize: 8192,
      requestTimeout: 10_000,
      // F11: un proceso local sin credencial no puede retener conexiones ociosas.
      headersTimeout: 1_000,
      keepAliveTimeout: 1_000,
      connectionsCheckingInterval: 250,
    },
    async (req, res) => {
      // Un navegador siempre envía Origin en POST entre orígenes; la pasarela MCP nunca.
      if (req.headers.origin !== undefined || req.headers.host !== expectedHostHeader) {
        extensionRegistry.recordDenial('bad-origin');
        writeJson(res, 403, { ok: false, errorCode: 'unauthorized-session', errorMessage: 'Origen rechazado.' });
        return;
      }
      const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const authBuf = Buffer.from(authHeader, 'utf8');
      if (authBuf.length !== expectedAuth.length || !timingSafeEqual(authBuf, expectedAuth)) {
        extensionRegistry.recordDenial('bad-credential');
        writeJson(res, 401, { ok: false, errorCode: 'unauthorized-session', errorMessage: 'Autorización rechazada.' });
        return;
      }
      if (rejectEndedSession(res)) return;
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, errorCode: 'invalid-input', errorMessage: 'Solo se admite POST.' });
        return;
      }

      try {
        const body = await readBoundedJsonBody(req);
        // La sesión pudo terminar mientras llegaba el cuerpo.
        if (rejectEndedSession(res)) return;
        if (req.url === '/tools/list') {
          const report = await extensionRegistry.listMcpToolsForSession(safeSession);
          if (rejectEndedSession(res)) return;
          writeJson(res, 200, {
            ok: true,
            authorized: report.authorized,
            revision: report.revision,
            tools: report.tools,
            rejectedCount: report.rejected.length,
          });
          return;
        }
        if (req.url === '/tools/resolve') {
          const toolName = body.toolName;
          if (typeof toolName !== 'string' || !toolName.trim()) {
            writeJson(res, 400, { ok: false, errorCode: 'invalid-input', errorMessage: 'toolName obligatorio.' });
            return;
          }
          const tool = await extensionRegistry.resolveMcpToolForSession(safeSession, toolName);
          if (rejectEndedSession(res)) return;
          writeJson(res, 200, { ok: true, tool });
          return;
        }
        if (req.url === '/tools/call') {
          const toolName = body.toolName;
          if (typeof toolName !== 'string' || !toolName.trim()) {
            writeJson(res, 400, { ok: false, errorCode: 'invalid-input', errorMessage: 'toolName obligatorio.' });
            return;
          }
          const binding: ForgeMcpInvocationBinding = {};
          for (const field of ['expectedVersion', 'expectedPackageSha256', 'expectedActivationSha256'] as const) {
            const value = body[field];
            if (value === undefined) continue;
            // La activación puede no tener sello (cadena vacía); versión y paquete, no.
            const empty = field === 'expectedActivationSha256' ? false : !value;
            if (typeof value !== 'string' || empty || value.length > FORGE_MCP_MAX_VERSION_LENGTH) {
              writeJson(res, 400, { ok: false, errorCode: 'invalid-input', errorMessage: `${field} inválido.` });
              return;
            }
            binding[field] = value;
          }
          if (activeCalls >= maxConcurrentCalls) {
            extensionRegistry.recordDenial('busy', { session: safeSession });
            writeJson(res, 429, { ok: false, errorCode: 'busy', errorMessage: 'Pasarela ocupada. Reintenta después.' });
            return;
          }
          activeCalls++;
          const disconnected = new AbortController();
          const onClose = () => {
            if (!res.writableEnded) disconnected.abort(new Error('El cliente cerró la conexión.'));
          };
          res.once('close', onClose);
          // Primero queda en curso y después se comprueba la sesión: una revocación
          // posterior siempre encuentra esta llamada y la cancela.
          inFlight.add(disconnected);
          watchSession();
          try {
            if (rejectEndedSession(res)) return;
            const receipt = await extensionRegistry.invokeMcpTool(
              safeSession,
              toolName,
              body.arguments ?? {},
              disconnected.signal,
              binding,
            );
            // El anfitrión resuelve (no lanza) cuando se cancela en vuelo: si la sesión terminó
            // mientras tanto, la respuesta es 401 y queda registrada como denegación.
            if (rejectEndedSession(res)) return;
            writeJson(res, 200, { ok: true, receipt });
          } catch (error) {
            if (rejectEndedSession(res)) return;
            throw error;
          } finally {
            activeCalls--;
            inFlight.delete(disconnected);
            res.removeListener('close', onClose);
          }
          return;
        }
        writeJson(res, 404, { ok: false, errorCode: 'unknown-tool', errorMessage: 'Ruta no encontrada.' });
      } catch (error) {
        if (error instanceof BodyTooLargeError) {
          res.once('finish', () => req.destroy());
          writeJson(res, 413, { ok: false, errorCode: error.code, errorMessage: error.message });
          return;
        }
        if (error instanceof ForgeExtensionError) {
          const status = HTTP_STATUS_BY_CODE[error.code] ?? 400;
          writeJson(res, status, { ok: false, errorCode: error.code, errorMessage: error.message });
          return;
        }
        writeJson(res, 500, { ok: false, errorCode: 'invocation-failed', errorMessage: 'Error interno al invocar capacidad FORJA.' });
      }
    },
  );
  // Hueco para listar y para responder 429 aunque todas las llamadas permitidas estén en curso.
  server.maxConnections = Math.max(HTTP_MAX_CONNECTIONS, maxConcurrentCalls + 4);

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(requestedPort, host, () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new ForgeExtensionError('invocation-failed', 'No se pudo obtener el puerto del puente FORJA.');
  }
  expectedHostHeader = `${host}:${addr.port}`;

  let closing: Promise<void> | null = null;
  return {
    url: `http://${host}:${addr.port}`,
    port: addr.port,
    token,
    expiresAt: new Date(expiresAtMs).toISOString(),
    revoke() {
      revoked = true;
      abortInFlight('La sesión de la pasarela fue revocada.');
    },
    close: () => {
      closing ??= new Promise<void>((resolveClose, rejectClose) => {
        revoked = true;
        abortInFlight('La pasarela se cerró.');
        if (sessionMonitor) clearInterval(sessionMonitor);
        server.close(err => (err ? rejectClose(err) : resolveClose()));
        server.closeAllConnections();
      });
      return closing;
    },
  };
}
