import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { LienzoError, lienzoLimits, type LienzoDocument, type PrototypeRevisionInput, type SavePrototypeStudioInput } from '../../contracts/src/lienzo.ts';
import { defaultBrand, type ProtoElement, type PrototypeContent, type PrototypeStudio } from '../../contracts/src/lienzo-prototype.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, readBoundedFileByFd, writeBytesAtomic } from './security-primitives.ts';

type Source = Pick<LienzoDocument, 'projectId' | 'id' | 'revision' | 'frames' | 'nodes'>;
type History = { schemaVersion: 1; projectId: string; revision: number; cursor: number; versions: PrototypeContent[] };
const MAX_VERSION = 2 * 1024 * 1024;
const MAX_HISTORY = 16 * 1024 * 1024;
const fonts = new Set(['Segoe UI', 'Arial', 'Georgia', 'Verdana', 'Trebuchet MS', 'Courier New', 'Times New Roman']);
const kinds = new Set(['heading', 'text', 'button', 'email', 'password', 'input', 'card', 'image', 'shape']);

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new LienzoError('invalid-input', message);
}

function fields(value: unknown, keys: string[]) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)), 'Se esperaba un objeto de datos del prototipo.');
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key)!;
    check(typeof key === 'string' && keys.includes(key) && field.enumerable && 'value' in field,
      'El prototipo contiene un campo no admitido.');
  }
}

function list(value: unknown, max: number) {
  check(Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype && value.length <= max &&
    Reflect.ownKeys(value).length === value.length + 1, 'Revisa la lista de elementos del prototipo y su tamaño.');
  for (let i = 0; i < value.length; i++) {
    const field = Object.getOwnPropertyDescriptor(value, i);
    check(field && 'value' in field, 'La lista del prototipo contiene un elemento no válido.');
  }
}

function text(value: unknown, max: number, allowEmpty = false): value is string {
  return typeof value === 'string' && value.length <= max && value.isWellFormed() &&
    !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value) && (allowEmpty || !!value.trim());
}

function name(value: string) {
  check(text(value, lienzoLimits.maxNameChars), 'Escribe un nombre de entre 1 y 120 caracteres.');
}

function id(value: string, seen?: Set<string>) {
  check(typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,96}$/.test(value) &&
    !['__proto__', 'constructor', 'prototype'].includes(value), 'El identificador del prototipo no es válido.');
  if (seen) {
    check(!seen.has(value), 'Hay identificadores repetidos en el prototipo.');
    seen.add(value);
  }
}

function color(value: string) {
  check(typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value), 'Usa colores hexadecimales de seis cifras, como #204B8C.');
}

function image(path?: string, sha?: string) {
  if (path === undefined && sha === undefined) return;
  check(text(path, lienzoLimits.maxPathChars) && !/[:*?"<>|#%\x00-\x1F]/.test(path) &&
    path.split(/[/\\]/).every(part => part && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) &&
    typeof sha === 'string' && /^[a-f0-9]{64}$/i.test(sha),
    'Selecciona una imagen del proyecto con una ruta relativa y una huella SHA-256 válida.');
}

function element(item: ProtoElement, ids: Set<string>, screens: Set<string>) {
  fields(item, ['id', 'kind', 'text', 'sourceNodeId', 'required', 'targetId', 'color', 'fill', 'fontSize',
    'imagePath', 'imageSha256', 'x', 'y', 'width', 'height']);
  id(item.id, ids);
  if (item.sourceNodeId !== undefined) id(item.sourceNodeId);
  check(kinds.has(item.kind) && text(item.text, lienzoLimits.maxTextChars, true), 'Revisa el tipo de elemento y su texto de hasta 2000 caracteres.');
  if (item.required !== undefined) check(typeof item.required === 'boolean', 'Indica si el campo es obligatorio.');
  if (item.targetId !== undefined) {
    check(item.kind === 'button' && screens.has(item.targetId), 'El botón debe ir a una pantalla del mismo prototipo.');
  }
  if (item.color !== undefined) color(item.color);
  if (item.fill !== undefined) color(item.fill);
  if (item.fontSize !== undefined) {
    check(Number.isFinite(item.fontSize) && item.fontSize >= 10 && item.fontSize <= 120, 'Elige un tamaño de letra entre 10 y 120.');
  }
  image(item.imagePath, item.imageSha256);
  for (const value of [item.x, item.y, item.width, item.height]) {
    if (value !== undefined) check(Number.isFinite(value) && value >= 0 && value <= 100, 'Usa porcentajes de 0 a 100 para posición y tamaño.');
  }
}

export function validatePrototypeContent(content: PrototypeContent) {
  fields(content, ['brand', 'prototypes']);
  const { brand, prototypes } = content;
  fields(brand, ['name', 'primary', 'accent', 'background', 'ink', 'font', 'headingFont', 'radius', 'buttonStyle', 'logoPath', 'logoSha256']);
  name(brand.name);
  for (const value of [brand.primary, brand.accent, brand.background, brand.ink]) color(value);
  check(fonts.has(brand.font) && fonts.has(brand.headingFont), 'Elige una de las fuentes disponibles para la marca.');
  check(Number.isInteger(brand.radius) && brand.radius >= 0 && brand.radius <= 32, 'El radio debe ser un entero de 0 a 32.');
  check(brand.buttonStyle === 'solid' || brand.buttonStyle === 'outline', 'Elige un botón relleno o con contorno.');
  image(brand.logoPath, brand.logoSha256);
  list(prototypes, lienzoLimits.maxDocumentsPerProject);
  const ids = new Set<string>();
  let elementBytes = 0;
  for (const proto of prototypes) {
    fields(proto, ['id', 'name', 'startId', 'screens']);
    id(proto.id, ids);
    name(proto.name);
    list(proto.screens, lienzoLimits.maxFramesPerDocument);
    const screens = new Set<string>();
    for (const screen of proto.screens) {
      fields(screen, ['id', 'name', 'kind', 'sourceDocumentId', 'sourceFrameId', 'sourceRevision', 'elements']);
      id(screen.id, screens);
    }
    check(screens.has(proto.startId), 'Elige una pantalla inicial del prototipo.');
    for (const screen of proto.screens) {
      name(screen.name);
      check(['login', 'dashboard', 'custom'].includes(screen.kind), 'El tipo de pantalla no es válido.');
      id(screen.sourceDocumentId);
      id(screen.sourceFrameId);
      check(Number.isSafeInteger(screen.sourceRevision) && screen.sourceRevision > 0, 'La versión de la maqueta no es válida.');
      list(screen.elements, lienzoLimits.maxNodesPerDocument);
      const elements = new Set<string>();
      for (const item of screen.elements) {
        element(item, elements, screens);
        // Acotar también las referencias compartidas de IPC antes de expandirlas a JSON.
        elementBytes += Buffer.byteLength(JSON.stringify(item));
        if (elementBytes > MAX_VERSION) throw new LienzoError('limit-exceeded', 'Los prototipos del proyecto superan los 2 MiB.');
      }
    }
  }
  const encoded = JSON.stringify(content);
  if (Buffer.byteLength(encoded) > MAX_VERSION) {
    throw new LienzoError('limit-exceeded', 'Los prototipos del proyecto superan los 2 MiB.');
  }
  return encoded;
}

// Las pantallas ya convertidas sobreviven a la eliminación del original. Solo al
// incorporar o actualizar un origen hay que volver a contrastarlo con la maqueta.
function verifySources(next: PrototypeContent, current: PrototypeContent, projectId: string, documents: () => Source[]) {
  let sources: Map<string, Source> | undefined;
  for (const proto of next.prototypes) {
    const previous = current.prototypes.find(item => item.id === proto.id);
    for (const screen of proto.screens) {
      const old = previous?.screens.find(item => item.id === screen.id);
      const nodeIds = screen.elements.flatMap(item => item.sourceNodeId ? [item.sourceNodeId] : []);
      if (old && old.sourceDocumentId === screen.sourceDocumentId && old.sourceFrameId === screen.sourceFrameId &&
          old.sourceRevision === screen.sourceRevision) {
        const known = new Set(old.elements.map(item => item.sourceNodeId));
        if (nodeIds.every(value => known.has(value))) continue;
      }
      sources ??= new Map(documents().filter(doc => doc.projectId === projectId).map(doc => [doc.id, doc]));
      const doc = sources.get(screen.sourceDocumentId);
      if (!doc || doc.revision !== screen.sourceRevision || !doc.frames.some(frame => frame.id === screen.sourceFrameId)) {
        throw new LienzoError('conflict', 'La maqueta o el marco cambió. Abre la versión actual de este proyecto y vuelve a convertirla.');
      }
      const nodes = new Set(doc.nodes.filter(node => node.frameId === screen.sourceFrameId).map(node => node.id));
      check(nodeIds.every(value => nodes.has(value)), 'Hay elementos que no pertenecen al marco seleccionado.');
    }
  }
}

function snapshot(state: History): PrototypeStudio {
  return {
    ...state.versions[state.cursor]!,
    projectId: state.projectId,
    revision: state.revision,
    canUndo: state.cursor > 0,
    canRedo: state.cursor < state.versions.length - 1,
  };
}

/** Operaciones síncronas bajo el mismo bloqueo que las maquetas de LienzoService. */
export class LienzoPrototypeStore {
  private readonly directory: string;

  constructor(dataRoot: string) {
    this.directory = join(dataRoot, 'lienzo', 'prototypes-v1');
  }

  private path(projectId: string) {
    check(text(projectId, 1000) && projectId.trim() === projectId, 'Selecciona un proyecto válido.');
    const path = join(this.directory, createHash('sha256').update(projectId).digest('hex') + '.json');
    assertNoSymlinkSegments(path, { allowMissingSuffix: true });
    return path;
  }

  private read(projectId: string): History {
    const path = this.path(projectId);
    if (!existsSync(path)) {
      return { schemaVersion: 1, projectId, revision: 0, cursor: 0, versions: [{ brand: { ...defaultBrand }, prototypes: [] }] };
    }
    try {
      const raw = readBoundedFileByFd(path, MAX_HISTORY);
      const state: History = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      fields(state, ['schemaVersion', 'projectId', 'revision', 'cursor', 'versions']);
      list(state.versions, lienzoLimits.maxUndoEntries + 1);
      check(state.schemaVersion === 1 && state.projectId === projectId &&
        Number.isSafeInteger(state.revision) && state.revision >= state.versions.length - 1 &&
        Number.isSafeInteger(state.cursor) && state.cursor >= 0 && state.cursor < state.versions.length,
      'El historial del prototipo no es válido.');
      for (const version of state.versions) validatePrototypeContent(version);
      return state;
    } catch {
      throw new LienzoError('incompatible-store', 'No se pudo verificar el historial de prototipos del proyecto. Se conservó el archivo original.');
    }
  }

  get(projectId: string) {
    return snapshot(this.read(projectId));
  }

  change(action: 'save' | 'undo' | 'redo', input: PrototypeRevisionInput | SavePrototypeStudioInput, documents: () => Source[]) {
    fields(input, action === 'save' ? ['projectId', 'expectedRevision', 'content'] : ['projectId', 'expectedRevision']);
    const { projectId, expectedRevision } = input;
    check(Number.isSafeInteger(expectedRevision) && expectedRevision >= 0 && expectedRevision < Number.MAX_SAFE_INTEGER,
      'Revisa la versión del prototipo antes de guardar.');
    const state = this.read(projectId);
    if (expectedRevision !== state.revision) {
      throw new LienzoError('conflict', 'El proyecto tiene otra versión de los prototipos. Vuelve a abrirlos antes de guardar.');
    }
    if (action === 'save') {
      check('content' in input, 'Falta el contenido del prototipo.');
      const next: PrototypeContent = JSON.parse(validatePrototypeContent(input.content));
      const current = state.versions[state.cursor]!;
      if (isDeepStrictEqual(next, current)) return snapshot(state);
      verifySources(next, current, projectId, documents);
      // Un cambio tras deshacer sustituye solo la rama que se podía rehacer.
      state.versions.splice(state.cursor + 1, state.versions.length, next);
      if (state.versions.length > lienzoLimits.maxUndoEntries + 1) state.versions.shift();
      const bytes = state.versions.map(version => Buffer.byteLength(JSON.stringify(version)));
      let total = bytes.reduce((a, b) => a + b, 0);
      // Margen para metadatos, separadores y el identificador del proyecto.
      while (total > MAX_HISTORY - 16 * 1024) {
        total -= bytes.shift()!;
        state.versions.shift();
      }
      state.cursor = state.versions.length - 1;
    } else {
      state.cursor += action === 'undo' ? -1 : 1;
      check(state.cursor >= 0 && state.cursor < state.versions.length,
        action === 'undo' ? 'No quedan cambios por deshacer.' : 'No quedan cambios por rehacer.');
    }
    state.revision++;
    const encoded = JSON.stringify(state);
    if (Buffer.byteLength(encoded) > MAX_HISTORY) throw new LienzoError('limit-exceeded', 'El historial supera los 16 MiB.');
    const path = this.path(projectId);
    ensurePlainDirectory(this.directory);
    writeBytesAtomic(path, encoded);
    return snapshot(state);
  }
}
