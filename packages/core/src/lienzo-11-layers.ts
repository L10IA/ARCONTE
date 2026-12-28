import type { ProtoElement, ProtoScreen } from '../../contracts/src/lienzo-prototype.ts';

/** Metadatos de una sola pantalla. Cada grupo ocupa una secuencia de capas en el mismo orden. */
export type LayerGroups = Record<string, string[]>;
type LayerAction = 'group-next' | 'ungroup' | 'up' | 'down' | 'duplicate';
type Block = { group?: string; members: ProtoElement[] };
const limit = 64;

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,96}$/.test(value)
    && !['__proto__', 'constructor', 'prototype'].includes(value);
}

function list(value: unknown): asserts value is unknown[] {
  const message = 'Usa una lista continua de hasta 64 capas por pantalla.';
  check(Array.isArray(value) && value.length <= limit && Object.getPrototypeOf(value) === Array.prototype
    && Reflect.ownKeys(value).length === value.length + 1, message);
  for (let i = 0; i < value.length; i++) {
    const field = Object.getOwnPropertyDescriptor(value, i);
    check(field?.enumerable && 'value' in field, message);
  }
}

// El anfitrión ya ha validado el contenido del prototipo. Aquí se verifica la relación
// entre las capas de esa versión y los grupos locales, antes de construir los bloques.
function blocksFor(screen: ProtoScreen, groups: LayerGroups): Block[] {
  const elements = screen?.elements;
  list(elements);
  const indices = new Map<string, number>();
  elements.forEach((item, index) => {
    check(validId(item?.id) && !indices.has(item.id), 'Revisa los identificadores de capa. Deben ser válidos y únicos.');
    indices.set(item.id, index);
  });

  check(groups && typeof groups === 'object' && !Array.isArray(groups) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(groups)), 'Revisa el formato de los grupos de esta pantalla.');
  const handles = Reflect.ownKeys(groups);
  check(handles.length * 2 <= elements.length, 'Cada grupo necesita al menos dos capas distintas.');
  const owner = new Map<string, string>();
  for (const key of handles) {
    const entry = Object.getOwnPropertyDescriptor(groups, key);
    check(validId(key) && !indices.has(key) && entry?.enumerable && 'value' in entry,
      'Usa identificadores de grupo válidos y diferentes de los de las capas.');
    const ids: unknown = entry.value;
    list(ids);
    check(ids.length >= 2, 'Cada grupo necesita al menos dos capas distintas.');
    let next: number | undefined;
    for (const id of ids) {
      check(validId(id) && indices.has(id), 'Elige solo capas que existan en esta pantalla. Los grupos no se pueden anidar.');
      check(!owner.has(id), 'Una capa solo puede aparecer una vez y en un solo grupo.');
      const index = indices.get(id)!;
      check(next === undefined || next === index, 'Elige capas consecutivas y respeta el orden de la pantalla.');
      owner.set(id, key);
      next = index + 1;
    }
  }

  const blocks: Block[] = [];
  for (const item of elements) {
    const group = owner.get(item.id);
    const last = blocks.at(-1);
    if (group && last?.group === group) last.members.push({ ...item });
    else blocks.push({ group, members: [{ ...item }] });
  }
  return blocks;
}

export function validateGroups(screen: ProtoScreen, groups: LayerGroups): void {
  blocksFor(screen, groups);
}

/**
 * Operación pura sobre una pantalla y su conjunto de identificadores protegidos.
 * El anfitrión compara el resultado visual y solicita aprobación antes de aplicarlo.
 */
export function changeLayers(
  screen: ProtoScreen, groups: LayerGroups, locked: ReadonlySet<string>, id: string, action: LayerAction,
): { screen: ProtoScreen; groups: LayerGroups; selected: string } {
  const blocks = blocksFor(screen, groups);
  const at = blocks.findIndex(block => block.members.some(item => item.id === id));
  const current = blocks[at];
  check(current, 'Selecciona una capa de esta pantalla para continuar.');
  const available = (block: Block) => {
    check(!block.members.some(item => locked.has(item.id)),
      'La operación afecta a una capa protegida. Elige otra posición o revisa el bloqueo.');
  };
  available(current);
  let selected = id;
  const reserved = new Set([...screen.elements.map(e => e.id), ...Object.keys(groups), ...locked]);
  function fresh(prefix: string) {
    let i = 1;
    while (reserved.has(prefix + i)) i++;
    const key = prefix + i;
    reserved.add(key);
    return key;
  }

  switch (action) {
    case 'group-next': {
      const next = blocks[at + 1];
      check(!current.group && next && !next.group,
        'Elige dos capas seguidas sin grupo. Si hace falta, desagrúpalas primero.');
      available(next);
      blocks.splice(at, 2, { group: fresh('grupo-'), members: [...current.members, ...next.members] });
      break;
    }
    case 'ungroup':
      check(current.group, 'Selecciona una capa que pertenezca a un grupo.');
      blocks.splice(at, 1, ...current.members.map(item => ({ members: [item] })));
      break;
    case 'up':
    case 'down': {
      const other = at + (action === 'up' ? -1 : 1);
      const neighbor = blocks[other];
      check(neighbor, action === 'up' ? 'La selección ya está al principio.' : 'La selección ya está al final.');
      available(neighbor);
      blocks[at] = neighbor;
      blocks[other] = current;
      break;
    }
    case 'duplicate': {
      check(screen.elements.length + current.members.length <= limit,
        'Esta copia superaría el límite de 64 capas. Libera espacio en la pantalla.');
      check(!current.members.some(e => e.kind === 'email' || e.kind === 'password' || e.kind === 'input'),
        'No se pueden duplicar campos de formulario. Elige una capa o grupo sin campos.');
      // Cada capa posterior cambiaría de índice aunque su contenido se conserve.
      blocks.slice(at + 1).forEach(available);
      const members = current.members.map(({ id: original, sourceNodeId: _origin, ...content }) => {
        const newId = fresh('copia-');
        if (original === id) selected = newId;
        return { ...content, id: newId };
      });
      blocks.splice(at + 1, 0, { group: current.group ? fresh('grupo-') : undefined, members });
      break;
    }
    default:
      throw new Error('Elige una acción disponible en Capas.');
  }

  const updated: LayerGroups = {};
  for (const { group, members } of blocks) {
    if (group) updated[group] = members.map(item => item.id);
  }
  return { screen: { ...screen, elements: blocks.flatMap(block => block.members) }, groups: updated, selected };
}
