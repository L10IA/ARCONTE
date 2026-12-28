import { execFile } from 'node:child_process';
import { constants, lstatSync, type BigIntStats } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createGunzip, createZstdDecompress } from 'node:zlib';
import { assertSafeForgePath } from './forge-paths.ts';
import { readBlendLayout, readBlendSchema, type BlendStruct } from './forge-blend-layout.ts';
import { blenderSocketStringBytes } from './forge-blend-text-pointers.ts';
import { assertNoSymlinkSegments, isUncOrDevicePath } from './security-primitives.ts';

const maxSceneBytes = 512n * 1024n * 1024n;
const maxExpandedBytes = 1024 * 1024 * 1024;
const maxScenes = 64;
const maxMetadata = 8 * 1024 * 1024;
const maxPathPrefix = 128 * 1024;
const maxDataBlocks = 1 << 20;
export const blenderNetworkReferenceMessage = 'La escena de Blender contiene una referencia de red. Revisa las rutas de recursos, los nombres y los destinos de salida.';
export const blenderComputedPathMessage = 'La escena calcula rutas de archivo al abrirse, con nodos Import de Geometry Nodes o con plantillas en el directorio de horneado. FORJA no puede comprobar que esas rutas sean locales.';
export const blenderProjectMessage = 'La escena está dentro de un proyecto de Blender (carpeta .blender_project), cuya configuración Blender lee al abrirla. FORJA todavía no la verifica, así que no renderiza escenas de proyectos.';
export const blenderLinkedFileMessage = 'La escena abre archivos que abren otros: capas USD o listas de reproducción HLS. FORJA no puede comprobar que esas rutas sean locales; usa cachés Alembic (.abc) y vídeos sin lista de reproducción.';
export const blenderOslMessage = 'La escena usa OSL (sombreado OSL o una cámara personalizada), que puede abrir archivos al renderizar. FORJA no lo ejecuta: desactívalo antes de renderizar.';
/** Mensajes del preflight que se muestran tal cual: explican qué impide renderizar la escena. */
export const blenderPreflightMessages: ReadonlySet<string> = new Set([
  blenderNetworkReferenceMessage, blenderComputedPathMessage, blenderProjectMessage, blenderLinkedFileMessage,
]);

// Identificador de los nodos Import de Geometry Nodes (CSV, OBJ, PLY, SPZ, STL, Text y VDB), que abren al evaluar
// la escena una ruta que otros nodos pueden calcular (`Slice String` de `x\\host\…`). Ningún texto del archivo la
// muestra, y Blender evalúa la escena al cargarla.
const importNode = Buffer.from('GeometryNodeImport', 'latin1');
// FFmpeg sigue los segmentos de una lista HLS, que pueden ser rutas UNC; solo la reconoce por estas extensiones.
const playlist = /\.(?:m3u8?|hls|mpd)$/i;

/** El nombre de archivo que abre Windows, que descarta los puntos y espacios finales. */
function openedName(value: Buffer) {
  return value.toString('latin1').replace(/[. ]+$/, '');
}

const uriReference = /^(?:[a-z][a-z0-9+.-]*:[\\/]{2}|file:)/i;
// En un campo de ruta, dos o más caracteres sin barras antes de los dos puntos no son una letra de unidad, sino un
// protocolo que FFmpeg resuelve al abrir imágenes, películas o sonido (`subfile,,start,0,end,0,,:`, `concat:`).
// Ningún protocolo lleva llaves: `{camera_name}_{frame:####}.png` es una plantilla de salida de Blender.
const pathProtocol = /^[^\\/:{]{2,}:/;
const executeFile = promisify(execFile);

function smbReference(path: string) {
  // Blender reserva exactamente dos barras hacia adelante para rutas relativas a la escena.
  if (path.startsWith('//') && !/^[\\/]/.test(path.slice(2))) return false;
  return isUncOrDevicePath(path);
}

export function hasBlendNetworkReference(value: string): boolean {
  const path = value.trim();
  return smbReference(path) || uriReference.test(path);
}

// 2: Windows la abriría por SMB (UNC, dispositivo o unidad de red). 1: solo es una URI, que Windows no abre como
// archivo; cuenta en los campos de ruta, pero no en un texto libre como una licencia o una descripción. 0: local.
type NetworkLevel = 0 | 1 | 2;

function networkLevel(bytes: Buffer, remoteDrivePath: RegExp | null, protocols = false): NetworkLevel {
  const value = bytes.toString('latin1').trim();
  if (smbReference(value) || remoteDrivePath?.test(value) === true) return 2;
  return uriReference.test(value) || (protocols && pathProtocol.test(value)) ? 1 : 0;
}

// Una misma dirección puede repetirse en bloques de distintos ID: se conserva el nivel más alto.
function addCandidate(candidates: Map<string, NetworkLevel>, address: string, level: NetworkLevel) {
  if (!candidates.has(address) && candidates.size >= 65536) throw new Error('La escena tiene demasiados bloques de texto para inspeccionar.');
  candidates.set(address, Math.max(candidates.get(address) ?? 0, level) as NetworkLevel);
}

// Un texto con `{` en un directorio de horneado es una plantilla: Blender la completa con nombres de la escena
// (`\{modifier_name}` con el modificador `\host\share`) y la ruta resultante no se ve en los bytes del archivo.
function addTemplateCandidate(templates: Set<string>, text: Buffer, address: string) {
  if (!text.includes(0x7b)) return;
  if (!templates.has(address) && templates.size >= 65536) throw new Error('La escena tiene demasiados bloques de texto para inspeccionar.');
  templates.add(address);
}

function rejects(level: NetworkLevel | undefined, path: boolean | undefined) {
  return level === 2 || (level === 1 && path === true);
}

class BlendReader {
  private chunk = Buffer.alloc(0) as Buffer<ArrayBufferLike>;
  private offset = 0;
  private readonly input: AsyncIterator<Buffer>;
  private readonly budget: { expanded: number };
  private readonly signal: AbortSignal;

  constructor(
    input: AsyncIterator<Buffer>,
    budget: { expanded: number },
    signal: AbortSignal,
  ) {
    this.input = input;
    this.budget = budget;
    this.signal = signal;
  }

  private async fill() {
    this.signal.throwIfAborted();
    if (this.offset < this.chunk.length) return true;
    const next = await this.input.next();
    if (next.done) return false;
    this.chunk = next.value;
    this.offset = 0;
    this.budget.expanded += this.chunk.length;
    if (this.budget.expanded > maxExpandedBytes) throw new Error('La escena y sus bibliotecas superan el límite de inspección de FORJA.');
    return true;
  }

  async take(length: number, capture = true): Promise<Buffer> {
    const result = Buffer.alloc(capture ? length : 0);
    for (let read = 0; read < length;) {
      if (!(await this.fill())) throw new Error('La escena de Blender está incompleta.');
      const count = Math.min(this.chunk.length - this.offset, length - read);
      if (capture) this.chunk.copy(result, read, this.offset, this.offset + count);
      this.offset += count;
      read += count;
    }
    return result;
  }

  async end(maxZeroPadding: number) {
    let padding = 0;
    while (await this.fill()) {
      const trailing = this.chunk.subarray(this.offset);
      if (trailing.some(byte => byte !== 0) || (padding += trailing.length) > maxZeroPadding) {
        throw new Error('La escena de Blender contiene datos después del cierre del archivo.');
      }
      this.offset = this.chunk.length;
    }
  }
}

function sameSource(actual: BigIntStats, expected: BigIntStats) {
  return actual.isFile() && actual.nlink === 1n && actual.ino !== 0n && actual.dev === expected.dev && actual.ino === expected.ino
    && actual.size === expected.size && actual.mtimeNs === expected.mtimeNs;
}

function assertSource(path: string, expected?: BigIntStats) {
  assertSafeForgePath(path, { mustExist: true, allowedExtensions: ['.blend'] });
  const identity = lstatSync(path, { bigint: true });
  if (!sameSource(identity, expected ?? identity) || identity.size < 12n || identity.size > maxSceneBytes) {
    throw new Error('La escena o una biblioteca de Blender cambió o supera el límite permitido.');
  }
  return identity;
}

function isMissingLibrary(path: string) {
  if (extname(path).toLowerCase() !== '.blend') throw new Error('La biblioteca de Blender no tiene una ruta verificable.');
  assertNoSymlinkSegments(path, { allowMissingSuffix: true });
  return lstatSync(path, { throwIfNoEntry: false }) === undefined;
}

function blendStream(source: Readable, magic: Buffer) {
  const decoder = magic.readUInt32BE() === 0x28b52ffd ? createZstdDecompress()
    : magic.readUInt16BE() === 0x1f8b ? createGunzip() : null;
  if (!decoder) return { stream: source, completion: finished(source) };
  const stream = new PassThrough();
  return { stream, completion: pipeline(source, decoder, stream) };
}

interface SceneBlock {
  length: number;
  count: number;
  sdna: number;
  address: string;
}

async function* readSource(fd: Awaited<ReturnType<typeof open>>, signal: AbortSignal) {
  let position = 0;
  for (;;) {
    signal.throwIfAborted();
    const buffer = Buffer.alloc(65536);
    const { bytesRead } = await fd.read(buffer, 0, buffer.length, position);
    if (!bytesRead) return;
    position += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

function readField(data: Buffer, recordOffset: number, field: { offset: number; bytes: number }) {
  const start = recordOffset + field.offset;
  const limit = start + field.bytes;
  const end = data.subarray(start, limit).indexOf(0);
  return data.subarray(start, end >= 0 ? start + end : limit);
}

// Guarda el índice SDNA de un bloque con un solo struct, o -1 si Blender podría leerlo como `bNodeSocketValueString`
// sin serlo: sin tipo, con varios elementos o con una dirección que otro bloque distinto repite. Blender resuelve
// las direcciones dentro de cada ID y solo compara el tamaño del bloque con el del struct que espera.
function recordDataBlock(dataBlocks: Map<string, number>, block: SceneBlock) {
  const value = block.sdna !== 0 && block.count === 1 ? block.sdna : -1;
  const previous = dataBlocks.get(block.address);
  if (previous === undefined && dataBlocks.size >= maxDataBlocks) throw new Error('La escena tiene demasiados bloques de Blender para inspeccionar.');
  dataBlocks.set(block.address, previous === undefined || previous === value ? value : -1);
}

// Blender lee un nodo desde el inicio del bloque al que apunta la lista, tenga el bloque struct `bNode` o no, así que
// basta mirar el inicio de cada bloque DATA. Ningún `.blend` oficial de Blender 5.3 lleva estos bytes.
function assertNoImportNode(prefix: Buffer) {
  if (prefix.includes(importNode)) throw new Error(blenderComputedPathMessage);
}

async function inspectRawText(
  reader: BlendReader, block: SceneBlock, remoteDrivePath: RegExp | null, rawCandidates: Map<string, NetworkLevel>,
  templates: Set<string>,
) {
  const prefix = await reader.take(Math.min(block.length, maxPathPrefix));
  assertNoImportNode(prefix);
  const text = readField(prefix, 0, { offset: 0, bytes: prefix.length });
  addTemplateCandidate(templates, text, block.address);
  const level = networkLevel(text, remoteDrivePath);
  if (level) {
    // Las cadenas completas ocupan el bloque, incluido su NUL y la posible alineación. Una ruta SMB completa se
    // rechaza aquí. Un búfer que empieza como ruta SMB se rechaza si le apunta un puntero de texto, y una URI solo si
    // le apunta un puntero de ruta.
    if (level === 2 && text.length < prefix.length && block.length - text.length <= 4) throw new Error(blenderNetworkReferenceMessage);
    addCandidate(rawCandidates, block.address, level);
  }
  await reader.take(block.length - prefix.length, false);
}

// Un bloque DATA con struct puede empezar con bytes de una ruta de red. No se rechaza por sí mismo (son datos
// binarios), pero Blender lee un puntero de texto o una IDProperty sin comprobar el tipo del bloque al que apunta.
// Los punteros a struct con nombre de ruta (`*mpath`) también se cotejan: sus bloques empiezan con un puntero o un
// float, así que solo coincidirían con bytes improbables, y en ese caso se falla cerrado.
async function inspectTypedPrefix(
  reader: BlendReader, block: SceneBlock, remoteDrivePath: RegExp | null, typedCandidates: Map<string, NetworkLevel>,
  templates: Set<string>,
) {
  const prefix = await reader.take(Math.min(block.length, maxPathPrefix));
  assertNoImportNode(prefix);
  const text = readField(prefix, 0, { offset: 0, bytes: prefix.length });
  addTemplateCandidate(templates, text, block.address);
  const level = networkLevel(text, remoteDrivePath);
  if (level) addCandidate(typedCandidates, block.address, level);
  await reader.take(block.length - prefix.length, false);
}

interface SceneContext {
  remoteDrivePath: RegExp | null;
  rawCandidates: ReadonlyMap<string, NetworkLevel>;
  typedCandidates: ReadonlyMap<string, NetworkLevel>;
  /** Direcciones de bloques DATA cuyo texto lleva `{` (ver `addTemplateCandidate`). */
  templateCandidates: ReadonlySet<string>;
  /** Bloques DATA que Blender podría leer como `bNodeSocketValueString`: su índice SDNA, o -1 (ver `recordDataBlock`). */
  dataBlocks: ReadonlyMap<string, number>;
  structType(index: number): string;
}

async function inspectBlock(reader: BlendReader, block: SceneBlock, schema: BlendStruct, context: SceneContext, libraries: Set<string>) {
  if (block.count < 1 || block.length !== schema.bytes * block.count) {
    throw new Error('El tamaño de un bloque de Blender no coincide con su esquema.');
  }
  const isLibrary = schema.type === 'Library';
  if (isLibrary && (block.count !== 1 || !schema.libraryPaths.length)) {
    throw new Error('La biblioteca de Blender no tiene una ruta verificable.');
  }
  const { remoteDrivePath, rawCandidates, typedCandidates, templateCandidates, dataBlocks } = context;
  const pointers = rawCandidates.size || typedCandidates.size || templateCandidates.size ? schema.stringPointers : [];
  if (!schema.strings.length && !pointers.length && !schema.socketValues.length) {
    await reader.take(block.length, false);
    return;
  }
  const batchSize = Math.max(1, Math.floor(65536 / schema.bytes));
  for (let index = 0; index < block.count; index += batchSize) {
    const batch = await reader.take(Math.min(batchSize, block.count - index) * schema.bytes);
    for (let offset = 0; offset < batch.length; offset += schema.bytes) {
      for (const field of schema.strings) {
        const value = readField(batch, offset, field);
        if (rejects(networkLevel(value, remoteDrivePath, field.protocols), field.path)) throw new Error(blenderNetworkReferenceMessage);
        if (field.media && playlist.test(openedName(value))) throw new Error(blenderLinkedFileMessage);
        if (field.cache && value.length && !/\.abc$/i.test(openedName(value))) throw new Error(blenderLinkedFileMessage);
      }
      for (const field of pointers) {
        const address = batch.toString('hex', offset + field.offset, offset + field.offset + field.bytes);
        if (rejects(rawCandidates.get(address), field.path) || rejects(typedCandidates.get(address), field.path)) {
          throw new Error(blenderNetworkReferenceMessage);
        }
        if (field.templates && templateCandidates.has(address)) throw new Error(blenderComputedPathMessage);
      }
      // Blender escribe siempre el valor de un socket como un solo struct `bNodeSocketValue*`. Otro bloque con tamaño
      // suficiente se leería como `bNodeSocketValueString`, con la cadena fuera de su inicio.
      for (const field of schema.socketValues) {
        const target = dataBlocks.get(batch.toString('hex', offset + field.offset, offset + field.offset + field.bytes));
        if (target !== undefined && (target < 0 || !context.structType(target).startsWith('bNodeSocketValue'))) {
          throw new Error('El esquema de la escena de Blender no se pudo comprobar.');
        }
      }
    }
    if (!isLibrary) continue;
    for (const { offset, bytes } of schema.opaqueLibraryFields) {
      if (batch.subarray(offset, offset + bytes).some(byte => byte !== 0)) {
        throw new Error('Desempaqueta las bibliotecas de Blender en archivos locales y vuelve a intentarlo.');
      }
    }
    const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const paths = schema.libraryPaths.map(field => {
      const value = readField(batch, 0, field);
      if (value.length === field.bytes) throw new Error('La biblioteca de Blender no tiene una ruta verificable.');
      return value;
    }).filter(value => value.length > 0);
    if (!paths.length) throw new Error('La biblioteca de Blender no tiene una ruta verificable.');
    for (const value of paths) libraries.add(decode.decode(value));
    if (libraries.size > maxScenes) throw new Error('Hay demasiadas bibliotecas de Blender para inspeccionar.');
  }
}

async function walkBlocks(
  fd: Awaited<ReturnType<typeof open>>,
  magic: Buffer,
  budget: { expanded: number },
  signal: AbortSignal,
  visit: (reader: BlendReader, code: Buffer, block: SceneBlock, layout: ReturnType<typeof readBlendLayout>) => Promise<void>,
) {
  const source = Readable.from(readSource(fd, signal), { objectMode: false, signal });
  const { stream, completion } = blendStream(source, magic);
  // Si la lectura se interrumpe, el stream puede cerrarse antes que su consumidor.
  const closed = completion.catch(() => {});
  try {
    const reader = new BlendReader(stream[Symbol.asyncIterator](), budget, signal);
    const prefix = await reader.take(12);
    const layout = readBlendLayout(prefix, prefix[7] === 0x31 ? await reader.take(5) : undefined);
    for (;;) {
      const code = await reader.take(4);
      if (code.toString('latin1') === 'ENDB') {
        await reader.end(layout.headerBytes - 4);
        break;
      }
      const block = layout.block(await reader.take(layout.headerBytes - 4));
      await visit(reader, code, block, layout);
    }
    await completion;
  } finally {
    stream.destroy();
    source.destroy();
    await closed;
  }
}

async function scanScene(
  path: string,
  identity: BigIntStats,
  budget: { expanded: number },
  signal: AbortSignal,
  remoteDrivePath: RegExp | null,
) {
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!sameSource(await fd.stat({ bigint: true }), identity)) throw new Error('La escena de Blender cambió antes de inspeccionarla.');
    const magic = Buffer.alloc(4);
    if ((await fd.read(magic, 0, 4, 0)).bytesRead !== 4) throw new Error('Cabecera de Blender incompleta.');
    // Blender escribe el SDNA al final. La segunda pasada usa el mismo descriptor y
    // comprueba los campos declarados sin mantener la escena expandida en memoria.
    let schema: ReturnType<typeof readBlendSchema> | undefined;
    const secondPassBudget = { expanded: budget.expanded };
    const rawCandidates = new Map<string, NetworkLevel>();
    const typedCandidates = new Map<string, NetworkLevel>();
    const templateCandidates = new Set<string>();
    const dataBlocks = new Map<string, number>();
    await walkBlocks(fd, magic, budget, signal, async (reader, code, block, layout) => {
      const id = code.toString('latin1');
      if (id === 'DNA1') {
        if (schema || block.length > maxMetadata) throw new Error('El esquema de la escena de Blender no se pudo comprobar.');
        schema = readBlendSchema(await reader.take(block.length), layout);
      } else if (id === 'DATA' && block.sdna === 0) {
        // Blender copia tal cual los bloques sin tipo y compara su tamaño redondeado a 4 bytes: solo uno de este
        // tamaño pasaría por un `bNodeSocketValueString`.
        if (block.length > blenderSocketStringBytes - 4) recordDataBlock(dataBlocks, block);
        await inspectRawText(reader, block, remoteDrivePath, rawCandidates, templateCandidates);
      } else if (id === 'DATA') {
        // Un bloque con struct se reconstruye con el tamaño del struct de Blender, no con el que declara el archivo,
        // así que se registra cualquiera que sea su tamaño.
        recordDataBlock(dataBlocks, block);
        await inspectTypedPrefix(reader, block, remoteDrivePath, typedCandidates, templateCandidates);
      } else {
        await reader.take(block.length, false);
      }
    });
    if (!schema) throw new Error('El archivo de Blender carece de un esquema válido.');
    const lookup = schema;
    if (!sameSource(await fd.stat({ bigint: true }), identity)) throw new Error('La escena de Blender cambió durante la inspección.');
    const context: SceneContext = {
      remoteDrivePath, rawCandidates, typedCandidates, templateCandidates, dataBlocks,
      structType: index => index === 0 ? '' : lookup(index).type,
    };
    const libraries = new Set<string>();
    await walkBlocks(fd, magic, secondPassBudget, signal, async (reader, code, block) => {
      const id = code.toString('latin1');
      const isLibrary = id === 'LI\0\0' || id === '\0\0LI';
      if (block.sdna === 0) {
        if (id !== 'DATA' && id !== 'DNA1' && id !== 'REND' && id !== 'TEST') {
          throw new Error('Un bloque de Blender carece de un esquema verificable.');
        }
        await reader.take(block.length, false);
        return;
      }
      const struct = lookup(block.sdna);
      if (isLibrary !== (struct.type === 'Library')) throw new Error('El esquema de la biblioteca de Blender no coincide con el bloque.');
      await inspectBlock(reader, block, struct, context, libraries);
    });
    if (!sameSource(await fd.stat({ bigint: true }), identity)) throw new Error('La escena de Blender cambió durante la inspección.');
    assertSource(path, identity);
    return libraries;
  } finally {
    await fd.close();
  }
}

function localLibrary(scene: string, filepath: string) {
  if (hasBlendNetworkReference(filepath)) throw new Error(blenderNetworkReferenceMessage);
  const relativeToBlend = filepath.startsWith('//');
  const path = relativeToBlend ? filepath.slice(2) : filepath;
  if (!path || /^[\\/]{2}/.test(path) || /^[\\/]/.test(path) && !isAbsolute(path)
    || relativeToBlend && /^[\\/]/.test(path) || /^[a-z]:(?![\\/])/i.test(path)
    || /^[a-z][a-z0-9+.-]+:/i.test(path)) throw new Error(blenderNetworkReferenceMessage);
  return isAbsolute(path) ? path : resolve(dirname(scene), path);
}

async function networkDriveLetters(signal: AbortSignal): Promise<string> {
  if (process.platform !== 'win32') return '';
  const system = process.env.SystemRoot;
  if (!system || !isAbsolute(system)) throw new Error('No se pudieron comprobar las unidades de red del sistema.');
  const shell = resolve(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await executeFile(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      "[IO.DriveInfo]::GetDrives() | Where-Object DriveType -eq 'Network' | ForEach-Object { $_.Name.Substring(0,1) }"],
    { signal, windowsHide: true, timeout: 8000, maxBuffer: 4096 });
    const letters = stdout.replace(/\s/g, '');
    if (!/^[A-Z]*$/i.test(letters)) throw new Error('Respuesta de unidades inválida.');
    return letters;
  } catch {
    signal.throwIfAborted();
    throw new Error('No se pudieron comprobar las unidades de red del sistema.');
  }
}

// Blender 5.3 busca `.blender_project/project.toml` en las carpetas superiores de la escena que abre y, al cargarla,
// lee de ahí rutas que el archivo no contiene (la configuración de OpenColorIO, variables de las plantillas).
function assertOutsideBlenderProject(scene: string) {
  for (let directory = dirname(scene); ; directory = dirname(directory)) {
    if (lstatSync(join(directory, '.blender_project'), { throwIfNoEntry: false })) throw new Error(blenderProjectMessage);
    if (dirname(directory) === directory) return;
  }
}

export function mappedBlendDrivePattern(letters: string) {
  if (!/^[A-Z]*$/i.test(letters)) throw new Error('Respuesta de unidades inválida.');
  // Una unidad mapeada también puede aparecer en forma relativa a su unidad (Z:nombre).
  return letters ? new RegExp(`^[${letters}]:`, 'i') : null;
}

/**
 * Inspecciona la escena y sus bibliotecas mediante archivos locales, sin arrancar Blender.
 *
 * Rechaza además lo que calcula una ruta al abrir la escena: los nodos Import de Geometry Nodes, las plantillas en los
 * directorios de horneado y las escenas dentro de un proyecto de Blender. También los archivos que abren otros: las
 * cachés que no son Alembic (USD con subcapas, referencias y payloads) y las listas HLS. El script de render rechaza OSL.
 *
 * Límite conocido: Blender interpreta el bloque al que apunta un puntero según su propio código y solo compara el
 * tamaño, sin comprobar el tipo del bloque. Pasa con los punteros genéricos (`void *`, las listas como `bNode.inputs`
 * o los modificadores) y también con punteros con tipo como `Scene.rigidbody_world` o `FluidModifierData.domain`. Un
 * bloque así puede llevar una ruta lejos de su inicio, donde solo la encontraría un emulador del lector de Blender, y
 * el preflight no lo emula. Solo el valor de los sockets se exige con su struct. El
 * cierre estructural es que el proceso de Blender no pueda usar las credenciales de red del usuario.
 */
export async function inspectBlendReferences(
  scene: string,
  identity: BigIntStats,
  signal: AbortSignal,
  readNetworkDrives = networkDriveLetters,
) {
  const seen = new Map<string, { path: string; identity: BigIntStats }>();
  const active = new Set<string>();
  const missing = new Set<string>();
  const budget = { expanded: 0 };
  const drives = await readNetworkDrives(signal);
  const remoteDrivePath = mappedBlendDrivePattern(drives);
  async function checkScene(path: string, expected?: BigIntStats) {
    signal.throwIfAborted();
    if (remoteDrivePath?.test(path)) throw new Error(blenderNetworkReferenceMessage);
    if (missing.has(path)) return;
    if (!expected && isMissingLibrary(path)) {
      if (seen.size + missing.size >= maxScenes) throw new Error('La escena tiene demasiadas bibliotecas de Blender para inspeccionar.');
      missing.add(path);
      return;
    }
    const before = assertSource(path, expected);
    const key = [before.dev, before.ino].join(':');
    if (active.has(key)) throw new Error('La escena contiene bibliotecas de Blender que se referencian en ciclo.');
    const previous = seen.get(key);
    if (previous) {
      if (!sameSource(before, previous.identity)) throw new Error('Una biblioteca de Blender cambió durante la inspección.');
      return;
    }
    if (seen.size + missing.size >= maxScenes) throw new Error('La escena tiene demasiadas bibliotecas de Blender para inspeccionar.');
    seen.set(key, { path, identity: before });
    active.add(key);
    const references = await scanScene(path, before, budget, signal, remoteDrivePath);
    for (const reference of references) await checkScene(localLibrary(path, reference));
    active.delete(key);
  }
  assertOutsideBlenderProject(scene);
  await checkScene(scene, identity);
  return {
    networkDrives: drives,
    verifyUnchanged() {
      assertOutsideBlenderProject(scene);
      for (const { path, identity } of seen.values()) assertSource(path, identity);
      for (const path of missing) {
        if (!isMissingLibrary(path)) throw new Error('Una biblioteca de Blender apareció después de la inspección.');
      }
    },
  };
}
