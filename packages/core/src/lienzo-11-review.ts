import type { ProtoElement, Prototype } from '../../contracts/src/lienzo-prototype.ts';

/**
 * C0.1. El anfitrión conserva el prototipo 1.0 validado y decide el permiso, las
 * mediciones y la respuesta humana. Solo la propuesta procede del solicitante.
 * El resultado siempre es una copia local. Ningún digest otorga autorización.
 */
export type Lienzo11Source = { projectId: string; revision: number } & (
  | { kind: 'prototype'; prototype: Prototype }
  | { kind: 'mockup' | 'application' }
);
export type Lienzo11Selection = {
  projectId: string;
  revision: number;
  prototypeId: string;
  screenId: string;
  elementId: string;
};
const geometry = ['x', 'y', 'width', 'height'] as const;
const properties = ['text', 'color', 'fill', 'fontSize', ...geometry] as const;
export type Lienzo11Property = typeof properties[number];
export type Lienzo11Changes = Partial<Pick<ProtoElement, Lienzo11Property>>;
export type Lienzo11Proposal = { selection: Lienzo11Selection; changes: Lienzo11Changes };
export type Lienzo11Box = { screenId: string; elementId: string } & Record<typeof geometry[number], number>;
export type Lienzo11Permit = {
  selection: Lienzo11Selection;
  allowed: readonly Lienzo11Property[];
  locked: boolean;
  active: boolean;
  version: number;
  canPreview: boolean;
  canApplyCopy: boolean;
  /** Una caja por instancia, incluidas las demás pantallas. Misma unidad en ambas medidas. */
  measure: (prototype: Prototype) => readonly Lienzo11Box[];
};
export type Lienzo11Decision = { approve: boolean; digest: string };

const reasons = {
  'read-only': 'Este origen solo permite inspección. Elige un prototipo para trabajar en una copia.',
  'invalid': 'Revisa las propiedades y los valores de la propuesta.',
  'revision': 'La revisión cambió. Vuelve a seleccionar el elemento y compara de nuevo.',
  'scope': 'El cambio no corresponde a una única instancia autorizada. Comprueba proyecto, pantalla y elemento.',
  'permission': 'El permiso no está vigente o no permite esta acción. Vuelve a comprobar el alcance.',
  'locked': 'El elemento está bloqueado. Elige otro elemento o revisa el bloqueo.',
  'property': 'La propuesta contiene propiedades que quedan fuera del permiso.',
  'bounds': 'Comprueba la posición y el tamaño. El elemento debe caber completo en la pantalla.',
  'unchanged': 'La propuesta no cambia ningún valor.',
  'measurement': 'Faltan medidas fiables para descartar cambios en otras piezas.',
  'indirect': 'El cambio afecta a otra pieza. Ajusta la propuesta y vuelve a compararla.',
  'overlap': 'La propuesta cubre otra pieza. Ajusta su posición o tamaño y vuelve a comparar.',
  'approval': 'Falta tu confirmación para esta versión exacta. Revisa la propuesta de nuevo.',
  'unavailable': 'No se pudo comprobar la copia. El original se conserva.',
} as const;
export type Lienzo11Result =
  | { ok: false; code: keyof typeof reasons; message: string }
  | { ok: true; digest: string; copy: Prototype; origin: Lienzo11Selection & {
      sourceDocumentId: string; sourceFrameId: string; sourceRevision: number; sourceNodeId?: string;
    } };
function deny(code: keyof typeof reasons): Lienzo11Result {
  return { ok: false, code, message: reasons[code] };
}

// Copiar solo propiedades propias de datos. Nunca leer un getter del mensaje.
function fields(input: unknown, names: readonly string[], partial = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const proto = Object.getPrototypeOf(input);
  if (proto !== null && proto !== Object.prototype) return null;
  const keys = Reflect.ownKeys(input);
  if (keys.length === 0 || keys.length > names.length || (!partial && keys.length !== names.length)) return null;
  const record: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string' || !names.includes(key)) return null;
    const entry = Object.getOwnPropertyDescriptor(input, key);
    if (!entry?.enumerable || !('value' in entry)) return null;
    record[key] = entry.value;
  }
  return record;
}
function cleanChanges(value: unknown): Lienzo11Changes | undefined {
  const data = fields(value, properties, true);
  if (!data) return;
  const change: Lienzo11Changes = {};
  for (const key of properties) {
    if (!Object.hasOwn(data, key)) continue;
    const v = data[key];
    if (key === 'text') {
      if (typeof v !== 'string' || v.length > 2000 || !v.trim() || !v.isWellFormed() ||
        /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(v)) return;
      change[key] = v;
    } else if (key === 'color' || key === 'fill') {
      if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) return;
      change[key] = v;
    } else {
      if (typeof v !== 'number' || !Number.isFinite(v)) return;
      if (key === 'fontSize' && (v < 12 || v > 120)) return;
      change[key] = v;
    }
  }
  return change;
}

const instance = (screenId: string, elementId: string) => JSON.stringify([screenId, elementId]);
function containsBox(item: ProtoElement) {
  const { x, y, width, height } = item;
  return x !== undefined && y !== undefined && width !== undefined && height !== undefined &&
    geometry.every(k => Number.isFinite(item[k])) && x >= 0 && y >= 0 && width >= 1 && height >= 1 &&
    x + width <= 100 && y + height <= 100;
}
function measureAll(measure: Lienzo11Permit['measure'], proto: Prototype, expected: Set<string>) {
  try {
    const measurements = measure(structuredClone(proto));
    if (!Array.isArray(measurements) || measurements.length !== expected.size) return;
    const boxes = new Map<string, Lienzo11Box>();
    for (const box of measurements) {
      const key = instance(box.screenId, box.elementId);
      if (boxes.has(key) || !expected.has(key) || box.width <= 0 || box.height <= 0 ||
        !geometry.every(k => Number.isFinite(box[k]))) return;
      const { screenId, elementId, x, y, width, height } = box;
      boxes.set(key, { screenId, elementId, x, y, width, height });
    }
    return [...expected].map(k => boxes.get(k)!);
  } catch {
    return;
  }
}

// En un marco libre una vecina puede quedar tapada aunque su caja no se mueva.
function coversNewArea(prev: Lienzo11Box, next: Lienzo11Box, other: Lienzo11Box) {
  if (next.screenId !== other.screenId || next.elementId === other.elementId) return false;
  const x = Math.max(other.x, next.x), y = Math.max(other.y, next.y);
  const right = Math.min(other.x + other.width, next.x + next.width);
  const bottom = Math.min(other.y + other.height, next.y + next.height);
  return right > x && bottom > y &&
    (x < prev.x || y < prev.y || right > prev.x + prev.width || bottom > prev.y + prev.height);
}

async function review(
  source: Lienzo11Source, permit: Lienzo11Permit, proposal: unknown,
  mode: 'preview' | 'apply', decision?: Lienzo11Decision,
): Promise<Lienzo11Result> {
  try {
    if (source.kind !== 'prototype') return deny('read-only');
    if (permit.locked !== false) return deny('locked');
    if (permit.active !== true || permit.canPreview !== true || !Number.isSafeInteger(permit.version) ||
      permit.version < 0 || (mode === 'apply' && permit.canApplyCopy !== true)) return deny('permission');

    const message = fields(proposal, ['selection', 'changes']);
    const selection = fields(message?.selection, ['projectId', 'revision', 'prototypeId', 'screenId', 'elementId']);
    if (!selection) return deny('invalid');
    const { projectId, revision } = source;
    const grant = permit.selection;
    if (!Number.isSafeInteger(revision) || revision < 0 ||
      revision !== grant.revision || revision !== selection.revision) return deny('revision');
    const { screenId, elementId } = grant;
    const { id: prototypeId } = source.prototype;
    if (![projectId, prototypeId, screenId, elementId].every(id => typeof id === 'string' && id.length > 0) ||
      grant.projectId !== projectId || selection.projectId !== projectId ||
      grant.prototypeId !== prototypeId || selection.prototypeId !== prototypeId ||
      selection.screenId !== screenId || selection.elementId !== elementId) return deny('scope');

    const changes = cleanChanges(message?.changes);
    if (!changes) return deny('invalid');
    const allowed = [...permit.allowed].sort();
    const keys = properties.filter(k => Object.hasOwn(changes, k));
    if (!keys.every(k => allowed.includes(k))) return deny('property');

    const original = structuredClone(source.prototype);
    const ids = new Set<string>();
    const screens = new Set<string>();
    for (const screen of original.screens) {
      if (screens.has(screen.id)) return deny('scope');
      screens.add(screen.id);
      for (const item of screen.elements) {
        const key = instance(screen.id, item.id);
        if (ids.has(key)) return deny('scope');
        ids.add(key);
      }
    }
    const copy = structuredClone(original);
    const screen = copy.screens.find(s => s.id === screenId);
    if (!screen) return deny('scope');
    const index = screen.elements.findIndex(item => item.id === elementId);
    const item = screen.elements[index];
    if (!item) return deny('scope');
    if (keys.every(key => item[key] === changes[key])) return deny('unchanged');
    // Reemplazar solo esta posición, incluso si dos pantallas compartían el mismo objeto.
    const updated = { ...item, ...changes };
    if (geometry.some(k => Object.hasOwn(changes, k)) &&
      (!containsBox(item) || !containsBox(updated))) return deny('bounds');
    screen.elements = screen.elements.with(index, updated);
    const origin = {
      projectId, revision, prototypeId, screenId, elementId, sourceDocumentId: screen.sourceDocumentId,
      sourceFrameId: screen.sourceFrameId, sourceRevision: screen.sourceRevision, sourceNodeId: item.sourceNodeId,
    };
    const policy = { allowed, version: permit.version, canApplyCopy: permit.canApplyCopy };
    const approval = fields(decision, ['approve', 'digest']);
    const measure = permit.measure;
    const before = measureAll(measure, original, ids);
    const after = measureAll(measure, copy, ids);
    if (!before || !after) return deny('measurement');
    const target = [...ids].indexOf(instance(screenId, elementId));
    if (before.some((box, i) => i !== target && geometry.some(k => box[k] !== after[i]![k]))) return deny('indirect');
    if (after.some(box => coversNewArea(before[target]!, after[target]!, box))) return deny('overlap');

    // La huella cubre todo el original, incluso las ediciones humanas sin cambio de revisión.
    // Tras el await no se vuelve a leer la propuesta, el permiso, la fuente ni la decisión.
    const bytes = new TextEncoder().encode(JSON.stringify({
      schema: 'lienzo-1.1/prototype-copy/1', origin, original, changes, policy, before, after,
    }));
    const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    if (mode === 'apply' && (approval?.approve !== true || approval.digest !== digest)) return deny('approval');
    return { ok: true, copy, origin, digest };
  } catch {
    return deny('unavailable');
  }
}

/** Comparación sin autorización para aplicar. */
export function previewLienzo11(source: Lienzo11Source, permit: Lienzo11Permit, proposal: unknown) {
  return review(source, permit, proposal, 'preview');
}

/** Reconstruye desde la fuente vigente. El anfitrión descarta resultados tardíos si cambió la vigencia. */
export function applyLienzo11Copy(
  source: Lienzo11Source, permit: Lienzo11Permit, proposal: unknown, decision: Lienzo11Decision,
) {
  return review(source, permit, proposal, 'apply', decision);
}
