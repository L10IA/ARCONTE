import { maintainPaths, type Work11 } from './lienzo-11-document.ts';
import type { FreeDoc, FreeLayer, FreePage } from './lienzo-11-free.ts';

/**
 * LIENZO 1.1 con varias manos: la persona y los agentes cambian el mismo documento a la vez.
 *
 * Un cambio se guarda por dato, con lo que había y lo que quedó. Así el trabajo de uno no pisa el de otro, y el de un
 * agente se puede quitar sin tocar lo demás.
 */

/** `after`: la pantalla anterior. */
interface PageMove { page: FreePage; after: string | null }
/** `under`: la capa que queda justo debajo. `path`: su trazo a mano, si lo tiene. */
interface LayerMove { page: string; layer: FreeLayer; under: string | null; path?: number[][] }
export type Change11 =
  | { on: 'doc'; key: 'name' | 'start'; from: string; to: string }
  | { on: 'doc'; key: 'w' | 'h'; from: number; to: number }
  | { on: 'page'; id: string; key: 'name' | 'bg' | 'enter'; from?: unknown; to?: unknown }
  | { on: 'layer'; id: string; key: string; from?: unknown; to?: unknown }
  /** Orden de las capas que siguen en la pantalla, de abajo arriba. */
  | { on: 'order'; page: string; from: string[]; to: string[] }
  | { on: 'page+' } & PageMove
  | { on: 'page-' } & PageMove
  | { on: 'layer+' } & LayerMove
  | { on: 'layer-' } & LayerMove;

const maxPages = 32, maxLayers = 120;

export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const one = Object.entries(a).filter(([, value]) => value !== undefined), two = Object.entries(b).filter(([, value]) => value !== undefined);
  return one.length === two.length && one.every(([key, value]) => same(value, (b as Record<string, unknown>)[key]));
}

export const layer11 = (doc: FreeDoc, id: string): FreeLayer | undefined => {
  for (const page of doc.pages) for (const layer of page.layers) if (layer.id === id) return layer;
};
export const pageOf11 = (doc: FreeDoc, layer: string): FreePage | undefined => doc.pages.find(page => page.layers.some(item => item.id === layer));

function comparePages(prior: FreePage, page: FreePage, paths: Record<string, number[][]>): Change11[] {
  const changes: Change11[] = [];
  for (const key of ['name', 'bg', 'enter'] as const) if (!same(prior[key], page[key])) changes.push({ on: 'page', id: page.id, key, from: prior[key], to: page[key] });
  if (prior.layers === page.layers) return changes;
  const old = new Map(prior.layers.map(layer => [layer.id, layer])), now = new Set(page.layers.map(layer => layer.id));
  // De arriba abajo: al reponerlas se recorren al revés y cada una encuentra la de debajo.
  for (let i = prior.layers.length - 1; i >= 0; i--) {
    const layer = prior.layers[i]!;
    if (!now.has(layer.id)) changes.push({ on: 'layer-', page: page.id, layer, under: prior.layers[i - 1]?.id ?? null, ...(paths[layer.id] && { path: paths[layer.id] }) });
  }
  // El orden va entre lo que se quita y lo que se añade: cada capa encuentra ya en su sitio a la que tiene debajo.
  const from = prior.layers.filter(layer => now.has(layer.id)).map(layer => layer.id), to = page.layers.filter(layer => old.has(layer.id)).map(layer => layer.id);
  if (from.some((id, i) => id !== to[i])) changes.push({ on: 'order', page: page.id, from, to });
  page.layers.forEach((layer, i) => {
    const was = old.get(layer.id);
    if (!was) changes.push({ on: 'layer+', page: page.id, layer, under: page.layers[i - 1]?.id ?? null });
    else if (was !== layer) {
      for (const key of new Set([...Object.keys(was), ...Object.keys(layer)]) as Set<keyof FreeLayer>) {
        if (!same(was[key], layer[key])) changes.push({ on: 'layer', id: layer.id, key, from: was[key], to: layer[key] });
      }
    }
  });
  return changes;
}

/** Qué cambió entre dos versiones. Lo que no cambió conserva su referencia, así que solo se mira lo tocado. */
export function diff11(before: Work11, after: Work11): Change11[] {
  if (before.doc === after.doc) return [];
  const old = new Map(before.doc.pages.map(page => [page.id, page])), now = new Set(after.doc.pages.map(page => page.id));
  const sizes = (['w', 'h'] as const).map(key => ({ on: 'doc' as const, key, from: before.doc[key], to: after.doc[key] }));
  // Crecer va antes que las capas y encoger, después: así cada paso cabe, también al recorrerlos al revés.
  const changes: Change11[] = sizes.filter(({ from, to }) => to > from);
  after.doc.pages.forEach((page, i) => {
    const prior = old.get(page.id);
    if (!prior) changes.push({ on: 'page+', page, after: after.doc.pages[i - 1]?.id ?? null });
    else if (prior !== page) changes.push(...comparePages(prior, page, before.meta.paths));
  });
  for (const key of ['name', 'start'] as const) if (before.doc[key] !== after.doc[key]) changes.push({ on: 'doc', key, from: before.doc[key], to: after.doc[key] });
  for (let i = before.doc.pages.length - 1; i >= 0; i--) {
    const page = before.doc.pages[i]!;
    if (!now.has(page.id)) changes.push({ on: 'page-', page, after: before.doc.pages[i - 1]?.id ?? null });
  }
  changes.push(...sizes.filter(({ from, to }) => to < from));
  return changes;
}

export function invert11(changes: readonly Change11[]): Change11[] {
  return changes.map((change): Change11 => {
    switch (change.on) {
      case 'page+': return { ...change, on: 'page-' };
      case 'page-': return { ...change, on: 'page+' };
      case 'layer+': return { ...change, on: 'layer-' };
      case 'layer-': return { ...change, on: 'layer+' };
      default: return { ...change, from: change.to, to: change.from } as Change11;
    }
  }).reverse();
}

const swap = (doc: FreeDoc, page: FreePage, next: FreePage): FreeDoc => ({ ...doc, pages: doc.pages.map(item => item === page ? next : item) });
/** Un botón solo puede llevar a una pantalla que exista. */
function linked(layer: FreeLayer, pages: ReadonlySet<string>): FreeLayer {
  if (!layer.target || pages.has(layer.target)) return layer;
  const { target: _, ...rest } = layer;
  return rest;
}
const idsOf = (doc: FreeDoc) => new Set(doc.pages.map(page => page.id));
const fits = (layer: FreeLayer, doc: FreeDoc) => layer.x + layer.w <= doc.w && layer.y + layer.h <= doc.h;
function into(layer: FreeLayer, doc: FreeDoc): FreeLayer {
  if (fits(layer, doc)) return layer;
  const w = Math.min(layer.w, doc.w), h = Math.min(layer.h, doc.h);
  return { ...layer, w, h, x: Math.min(layer.x, doc.w - w), y: Math.min(layer.y, doc.h - h) };
}
function assign<T extends object>(target: T, key: string, value: unknown): T {
  const next = { ...target } as Record<string, unknown>;
  if (value === undefined) delete next[key]; else next[key] = value;
  return next as T;
}

type LayerEdit = Extract<Change11, { on: 'layer' }>;
const box = new Set(['x', 'y', 'w', 'h']);

/** Los datos de una capa se cambian juntos: moverla y encogerla puede caber solo si se hace a la vez. */
function putLayer(doc: FreeDoc, changes: readonly LayerEdit[], force: boolean, pages: ReadonlySet<string>): { doc: FreeDoc; applied: LayerEdit[]; skipped: LayerEdit[] } {
  const { id } = changes[0]!, page = pageOf11(doc, id), layer = page?.layers.find(item => item.id === id);
  if (!page || !layer) return { doc, applied: [], skipped: [...changes] };
  const run = (list: readonly LayerEdit[]) => {
    const applied: LayerEdit[] = [], skipped: LayerEdit[] = [];
    let next = layer;
    for (const change of list) {
      const current = next[change.key as keyof FreeLayer];
      if (same(current, change.to)) continue;
      if (!force && (layer.locked || !same(current, change.from)) || change.key === 'target' && change.to && !pages.has(change.to as string)) { skipped.push(change); continue; }
      next = assign(next, change.key, change.to);
      applied.push(change);
    }
    return { next, applied, skipped };
  };
  let { next, applied, skipped } = run(changes);
  if (!fits(next, doc) && !force) {
    ({ next, applied, skipped } = run(changes.filter(change => !box.has(change.key))));
    skipped.push(...changes.filter(change => box.has(change.key)));
  }
  next = into(next, doc);
  return { doc: applied.length ? swap(doc, page, { ...page, layers: page.layers.map(item => item === layer ? next : item) }) : doc, applied, skipped };
}

/** Lleva un cambio al documento. `null` si ya no corresponde: otra persona o agente lo cambió después. */
function put(doc: FreeDoc, change: Exclude<Change11, LayerEdit | PageGone>, force: boolean): FreeDoc | null {
  const pages = idsOf(doc);
  switch (change.on) {
    case 'doc': {
      if (doc[change.key] === change.to) return doc;
      if (!force && doc[change.key] !== change.from || change.key === 'start' && !pages.has(change.to)) return null;
      const next: FreeDoc = { ...doc, [change.key]: change.to };
      if (change.key !== 'w' && change.key !== 'h' || next.pages.every(page => page.layers.every(layer => fits(layer, next)))) return next;
      return force ? { ...next, pages: next.pages.map(page => ({ ...page, layers: page.layers.map(layer => into(layer, next)) })) } : null;
    }
    case 'page': {
      const page = doc.pages.find(item => item.id === change.id);
      if (!page) return null;
      if (same(page[change.key], change.to)) return doc;
      return force || same(page[change.key], change.from) ? swap(doc, page, assign(page, change.key, change.to)) : null;
    }
    case 'order': {
      const page = doc.pages.find(item => item.id === change.page);
      if (!page) return null;
      const here = new Set(page.layers.map(layer => layer.id)), goal = change.to.filter(id => here.has(id)), known = new Set(goal);
      const current = page.layers.filter(layer => known.has(layer.id)).map(layer => layer.id);
      if (same(current, goal)) return doc;
      if (!force && !same(current, change.from.filter(id => here.has(id)))) return null;
      // Las capas que no estaban en ese orden conservan su sitio.
      const queue = goal.map(id => page.layers.find(layer => layer.id === id)!);
      return swap(doc, page, { ...page, layers: page.layers.map(layer => known.has(layer.id) ? queue.shift()! : layer) });
    }
    case 'page+': {
      if (pages.has(change.page.id)) return doc;
      const taken = new Set(doc.pages.flatMap(page => page.layers.map(layer => layer.id)));
      if (doc.pages.length >= maxPages || change.page.layers.some(layer => taken.has(layer.id))) return null;
      const page = { ...change.page, layers: change.page.layers.map(layer => into(layer, doc)) }, at = doc.pages.findIndex(item => item.id === change.after);
      return { ...doc, pages: doc.pages.toSpliced(at < 0 && change.after !== null ? doc.pages.length : at + 1, 0, page) };
    }
    case 'layer+': {
      const page = doc.pages.find(item => item.id === change.page);
      if (!page) return null;
      if (layer11(doc, change.layer.id)) return doc;
      if (page.layers.length >= maxLayers) return null;
      const at = page.layers.findIndex(layer => layer.id === change.under);
      return swap(doc, page, { ...page, layers: page.layers.toSpliced(at < 0 && change.under !== null ? page.layers.length : at + 1, 0, into(change.layer, doc)) });
    }
    case 'layer-': {
      const page = pageOf11(doc, change.layer.id), layer = page?.layers.find(item => item.id === change.layer.id);
      if (!page || !layer) return doc;
      return force || !layer.locked && same(layer, change.layer) ? swap(doc, page, { ...page, layers: page.layers.filter(item => item !== layer) }) : null;
    }
  }
}

type PageGone = Extract<Change11, { on: 'page-' }>;

/** Quita juntas las pantallas que siguen iguales y que nadie más usa: las que se van a la vez no se estorban con sus enlaces. */
function dropPages(doc: FreeDoc, gone: readonly PageGone[], force: boolean): { doc: FreeDoc; applied: PageGone[] } {
  const out = new Map(gone.flatMap(change => {
    const page = doc.pages.find(item => item.id === change.page.id);
    return page && (force || same(page, change.page)) ? [[page.id, change] as const] : [];
  }));
  if (!force) for (let size = -1; size !== out.size;) {
    size = out.size;
    out.delete(doc.start);
    for (const page of doc.pages) if (!out.has(page.id)) for (const { target } of page.layers) if (target) out.delete(target);
  }
  const rest = doc.pages.filter(page => !out.has(page.id));
  if (!out.size || !rest.length) return { doc, applied: [] };
  // Se apuntan de la última a la primera, cada una con la que tenía delante, para poder reponerlas.
  const applied = doc.pages.flatMap((page, i): PageGone[] => out.has(page.id) ? [{ on: 'page-', page, after: doc.pages[i - 1]?.id ?? null }] : []).reverse();
  return { doc: { ...doc, pages: rest, start: out.has(doc.start) ? rest[0]!.id : doc.start }, applied };
}

/** Lo que se hizo de verdad: dónde estaba lo que se quitó y cómo quedó lo que se puso. Con eso se puede volver atrás. */
function asDone(change: Change11, before: FreeDoc, after: FreeDoc): Change11 {
  if (change.on === 'page+') return { ...change, page: after.pages.find(page => page.id === change.page.id)! };
  if (change.on === 'layer+') return { ...change, layer: layer11(after, change.layer.id)! };
  if (change.on !== 'layer-') return change;
  const { id, layers } = pageOf11(before, change.layer.id)!, at = layers.findIndex(layer => layer.id === change.layer.id);
  return { ...change, page: id, layer: layers[at]!, under: layers[at - 1]?.id ?? null };
}

export interface Merge11 { work: Work11; applied: Change11[]; skipped: Change11[] }

/**
 * Lleva unos cambios a otra versión del documento.
 *
 * Sin `force` solo toca lo que sigue como los cambios lo esperan: lo que alguien cambió después se conserva y se
 * devuelve en `skipped`. Con `force` gana el cambio, por ejemplo para que el historial de la persona incluya lo que
 * hizo un agente y Ctrl + Z quite solo lo de ella.
 */
export function merge11(work: Work11, changes: readonly Change11[], force = false): Merge11 {
  let { doc } = work;
  let applied: Change11[] = [];
  const skipped: Change11[] = [], gone: PageGone[] = [], smaller: Exclude<Change11, LayerEdit | PageGone>[] = [], paths: Record<string, number[][]> = {};
  // Un botón puede llegar antes que la pantalla a la que lleva: los enlaces se revisan al final.
  const coming = changes.flatMap(change => change.on === 'page+' ? [change.page.id] : []);
  const run = (change: Exclude<Change11, LayerEdit | PageGone>) => {
    const next = put(doc, change, force);
    if (!next) { skipped.push(change); return; }
    if (next === doc) return;
    applied.push(asDone(change, doc, next));
    doc = next;
    if (change.on === 'layer+' && change.path) paths[change.layer.id] = change.path;
  };
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i]!;
    if (change.on === 'page-') gone.push(change);
    // Encoger espera a que se hayan ido las pantallas: lo que ya no está no tiene que caber.
    else if (change.on === 'doc' && (change.key === 'w' || change.key === 'h') && change.to < change.from) smaller.push(change);
    else if (change.on === 'layer') {
      const together: LayerEdit[] = [change];
      for (let next = changes[i + 1]; next?.on === 'layer' && next.id === change.id; next = changes[i + 1]) { together.push(next); i++; }
      const result = putLayer(doc, together, force, new Set([...idsOf(doc), ...coming]));
      doc = result.doc;
      applied.push(...result.applied);
      skipped.push(...result.skipped);
    } else run(change);
  }
  const drop = (list: readonly PageGone[]) => {
    const result = dropPages(doc, list, force);
    doc = result.doc;
    applied.push(...result.applied);
    return list.filter(({ page }) => doc.pages.some(({ id }) => id === page.id));
  };
  // De una pantalla que alguien usa salen las piezas que siguen iguales, y ella solo si así ya no la necesita nadie.
  const used = drop(gone);
  if (!force) for (const { page } of used) {
    const own = new Map(page.layers.map(layer => [layer.id, layer]));
    for (const { id } of doc.pages.find(item => item.id === page.id)!.layers.toReversed()) {
      const layer = own.get(id);
      if (layer) run({ on: 'layer-', page: page.id, layer, under: null, ...(work.meta.paths[id] && { path: work.meta.paths[id] }) });
    }
  }
  skipped.push(...drop(used.map(change => ({ ...change, page: { ...change.page, layers: [] } }))));
  smaller.forEach(run);
  if (!applied.length) return { work, applied, skipped };
  const pages = idsOf(doc), loose = new Set(doc.pages.flatMap(page => page.layers.filter(layer => linked(layer, pages) !== layer).map(({ id }) => id)));
  if (loose.size) {
    const loosen = (layer: FreeLayer) => loose.has(layer.id) ? linked(layer, pages) : layer, over = (page: FreePage) => ({ ...page, layers: page.layers.map(loosen) });
    doc = { ...doc, pages: doc.pages.map(page => page.layers.some(({ id }) => loose.has(id)) ? over(page) : page) };
    applied = applied.map(change => change.on === 'page+' ? { ...change, page: over(change.page) } : change.on === 'layer+' ? { ...change, layer: loosen(change.layer) } : change);
  }
  const meta = maintainPaths(work.meta, doc);
  return { work: { doc, meta: Object.keys(paths).length ? { ...meta, paths: { ...meta.paths, ...paths } } : meta }, applied, skipped };
}

/** Lo que hizo alguien, para contarlo de un vistazo: piezas añadidas, cambiadas y quitadas. */
export interface Tally11 { added: number; changed: number; removed: number }
export function tally11(changes: readonly Change11[]): Tally11 {
  const added = new Set<string>(), changed = new Set<string>(), removed = new Set<string>();
  const drop = (id: string) => { if (!added.delete(id)) removed.add(id); changed.delete(id); };
  const put = (id: string) => { if (removed.delete(id)) changed.add(id); else added.add(id); };
  for (const change of changes) {
    if (change.on === 'page+') change.page.layers.forEach(layer => put(layer.id));
    else if (change.on === 'page-') change.page.layers.forEach(layer => drop(layer.id));
    else if (change.on === 'layer+') put(change.layer.id);
    else if (change.on === 'layer-') drop(change.layer.id);
    else if (change.on === 'layer' && !added.has(change.id)) changed.add(change.id);
  }
  return { added: added.size, changed: changed.size, removed: removed.size };
}

/** Cuántas cosas distintas toca: capas, pantallas y el propio diseño. */
export const touched11 = (changes: readonly Change11[]): number => new Set(changes.map(change => {
  switch (change.on) {
    case 'doc': return '';
    case 'page': case 'layer': return change.id;
    case 'page+': case 'page-': return change.page.id;
    case 'order': return change.page;
    default: return change.layer.id;
  }
})).size;

/** Pantalla en la que ocurrió un cambio, si todavía se sabe. */
const placeOf = (change: Change11, doc: FreeDoc): string | undefined => {
  switch (change.on) {
    case 'doc': return undefined;
    case 'page': return change.id;
    case 'layer': return pageOf11(doc, change.id)?.id;
    case 'page+': case 'page-': return change.page.id;
    default: return change.page;
  }
};

/** Pantallas que siguen en el diseño y en las que se trabajó: identificador y nombre. */
export function pagesOf11(changes: readonly Change11[], doc: FreeDoc): Record<string, string> {
  const places = new Set(changes.map(change => placeOf(change, doc)));
  return Object.fromEntries(doc.pages.filter(page => places.has(page.id)).map(page => [page.id, page.name]));
}

export interface Author11 { id: string; name: string }

interface Entry { rev: number; by: Author11; changes: Change11[] }

/**
 * Quién cambió qué mientras el documento está abierto. Sirve para no pisar algo que un agente todavía no ha visto y
 * para contarle qué hicieron los demás.
 */
export class DesignLog11 {
  private rev = 0;
  private entries: Entry[] = [];
  private readonly seen = new Map<string, number>();
  /** Lo anterior a esta revisión ya no se recuerda. */
  private floor = 0;

  note(by: Author11, changes: Change11[]): void {
    if (!changes.length) return;
    this.rev++;
    const last = this.entries.at(-1), [change] = changes, previous = last?.changes[0];
    // Escribir en un campo produce un cambio por tecla: cuenta como uno.
    if (last?.by.id === by.id && changes.length === 1 && last.changes.length === 1 && change?.on === 'layer' && previous?.on === 'layer' &&
        change.id === previous.id && change.key === previous.key) {
      this.entries[this.entries.length - 1] = { rev: this.rev, by, changes: [{ ...change, from: previous.from }] };
      return;
    }
    this.entries.push({ rev: this.rev, by, changes });
    if (this.entries.length > 400) this.floor = this.entries.shift()!.rev;
  }

  /** Cambios de los demás que ese agente no ha visto. `null` si tiene que volver a leer el documento. */
  unseen(agent: string): { by: Author11; changes: Change11[] }[] | null {
    const seen = this.seen.get(agent);
    if (seen === undefined || seen < this.floor) return null;
    return this.entries.filter(entry => entry.rev > seen && entry.by.id !== agent);
  }

  /** El agente ya conoce el diseño. Si solo leyó unas pantallas, sigue pendiente lo que otros hicieron en las demás. */
  saw(agent: string, partial?: { doc: FreeDoc; pages: readonly string[] }): void {
    const seen = this.seen.get(agent);
    if (partial && seen !== undefined) {
      const read = (change: Change11) => change.on === 'doc' || partial.pages.includes(placeOf(change, partial.doc) ?? '');
      if (seen < this.floor || this.entries.some(entry => entry.rev > seen && entry.by.id !== agent && !entry.changes.every(read))) return;
    }
    this.seen.set(agent, this.rev);
  }

  /** Se abrió otro documento: todos vuelven a leer. */
  reset(): void {
    this.entries = [];
    this.seen.clear();
    this.floor = this.rev;
  }
}
