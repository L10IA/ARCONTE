import { arrange11, copy11, type Action11 } from './lienzo-11-arrange.ts';
import { auditUX11 } from './lienzo-11-audit.ts';
import { emptyContext, layerBinding, maintainPaths, styleAdditions, writeUnited, type StudioSource, type Work11 } from './lienzo-11-document.ts';
import { tidyFx11, type Fx11 } from './lienzo-11-effects.ts';
import { blankFree, clonePage, freeLayer, parseFree, removePage, wordless11, type FreeDoc, type FreeKind, type FreeLayer, type FreePage } from './lienzo-11-free.ts';
import { diff11, layer11, pageOf11, same, type Author11, type Change11, type DesignLog11 } from './lienzo-11-live.ts';
import { entrances11, presets11 } from './lienzo-11-motion.ts';

/** Lo que un agente lee y cambia del documento de LIENZO 1.1 que la persona tiene abierto. */

const kinds = ['heading', 'text', 'button', 'email', 'input', 'card', 'rect', 'ellipse', 'image', 'path'] as const satisfies FreeKind[];
const fonts = ['Segoe UI', 'Georgia', 'Arial', 'Verdana', 'Trebuchet MS', 'Courier New'];
const operations = ['add', 'set', 'remove', 'order', 'copy', 'arrange', 'add_page', 'set_page', 'copy_page', 'remove_page', 'rename'] as const;
const actions = ['left', 'center', 'right', 'top', 'middle', 'bottom', 'row', 'column'] as const satisfies Action11[];
const spots = ['front', 'back', 'forward', 'backward'] as const;
const motions = Object.keys(presets11);
export const maxDesignChanges = 80;

const words = (description: string, extra: object = {}) => ({ type: 'string', description, ...extra });
const whole = (description: string) => ({ type: 'integer', description });
const flag = (description: string) => ({ type: 'boolean', description });

/** Herramientas de una conversación en vivo sobre LIENZO. La descripción es todo lo que el agente sabe de ellas. */
export const designTools = [
  {
    name: 'lienzo_read',
    description: 'Lee el diseño que la persona tiene abierto en LIENZO 1.1: pantallas y capas, de abajo arriba. Léelo antes de cambiarlo.',
    inputSchema: { type: 'object', properties: { page: words('Id o nombre de una pantalla, para leer solo esa.') }, additionalProperties: false },
  },
  {
    name: 'lienzo_look',
    description: 'Devuelve una imagen de una pantalla del diseño, tal como se ve ahora. Úsala para revisar tu trabajo.',
    inputSchema: { type: 'object', properties: { page: words('Id o nombre de la pantalla. Sin él, la que mira la persona.') }, additionalProperties: false },
  },
  {
    name: 'lienzo_new',
    description: 'Empieza un diseño en blanco del tamaño que pidas, con una pantalla vacía para lo primero que vas a dibujar. Solo sirve mientras lo abierto sea el ejemplo de LIENZO o esté vacío. Móvil 390 × 780, tableta 768 × 1024, escritorio 1440 × 900.',
    inputSchema: { type: 'object', properties: { name: words('Título del diseño.'), w: whole('Ancho, de 280 a 1920.'), h: whole('Alto, de 320 a 2560.'), page: words('Nombre de esa pantalla.') }, required: ['name', 'w', 'h', 'page'], additionalProperties: false },
  },
  {
    name: 'lienzo_edit',
    description: `Cambia el diseño de LIENZO 1.1 al instante, a la vista de la persona, que puede estar editándolo contigo.
Medidas en píxeles enteros desde la esquina superior izquierda; cada capa debe caber en la pantalla. Colores como #rrggbb. Una capa nueva queda encima de las demás. Manda juntos los cambios que van juntos.
do: "add" (page, kind y sus datos) · "set" (id y solo lo que cambia) · "remove" (id) · "order" (id, to) · "copy" (ids, page) · "arrange" (ids, how: con una sola capa alinea con la pantalla; row y column reparten tres o más) · "add_page" (name, bg) · "set_page" (id y lo que cambia: name, bg, enter; start:true la hace inicial) · "copy_page" (id, name) · "remove_page" (id) · "rename" (name: título del diseño).
Usa "as" para poner un alias a lo que añades y citarlo en la misma llamada.`,
    inputSchema: {
      type: 'object',
      properties: {
        changes: {
          type: 'array', minItems: 1, maxItems: maxDesignChanges,
          items: {
            type: 'object',
            properties: {
              do: words('Qué hacer.', { enum: [...operations] }),
              id: words('Id de la capa o de la pantalla.'),
              ids: { type: 'array', items: { type: 'string' }, description: 'Ids de varias capas de una misma pantalla.' },
              as: words('Alias para citar lo añadido en esta misma llamada.'),
              page: words('Id o nombre de la pantalla.'),
              kind: words('Tipo de capa. rect, ellipse y path son formas; email e input, campos.', { enum: [...kinds] }),
              name: words('Nombre de la capa o de la pantalla.'),
              text: words('Texto que se lee. En image, su descripción.'),
              x: whole('Izquierda.'), y: whole('Arriba.'), w: whole('Ancho.'), h: whole('Alto.'),
              fill: words('Fondo: #rrggbb o transparent.'), color: words('Color del texto o del trazo.'),
              size: whole('Tamaño de letra, de 8 a 240.'), radius: whole('Radio de las esquinas.'),
              align: words('Alineación del texto.', { enum: ['left', 'center', 'right'] }),
              font: words('Tipo de letra. Vacío, el del diseño.', { enum: ['', ...fonts] }),
              hidden: flag('Oculta la capa.'),
              target: words('En button, id o nombre de la pantalla a la que lleva. Vacío, a ninguna.'),
              skip_validation: flag('En button, avanza sin comprobar los campos.'),
              required: flag('En email e input, obligatorio.'), secret: flag('En input, contraseña.'),
              points: { type: 'array', items: { type: 'array', items: { type: 'integer' } }, description: 'En path, puntos [x, y] de 0 a 1000 dentro de su caja.' },
              line: whole('En path, grosor de 0 a 40.'), closed: flag('En path, lo cierra.'), smooth: flag('En path, lo suaviza.'),
              file: words('En image, ruta de un PNG, JPG o WebP de tu copia del proyecto.'),
              fx: {
                type: 'object', description: 'Efectos. Sustituye a los que tenía; {} los quita.',
                properties: {
                  shadow: { type: 'object', properties: { x: whole('-80 a 80'), y: whole('-80 a 80'), blur: whole('0 a 120'), color: words('#rrggbb'), alpha: whole('5 a 100') } },
                  gradient: { type: 'object', description: 'Desde fill hasta to.', properties: { to: words('#rrggbb'), angle: whole('0 a 360'), radial: flag('Circular.') } },
                  opacity: whole('10 a 100'), rotate: whole('-180 a 180'), blur: whole('0 a 40'),
                  mask: words('Recorte de imágenes y formas.', { enum: ['circle', 'arch', 'diamond', 'fade'] }),
                },
              },
              motion: words('Movimiento de la capa. Vacío lo quita.', { enum: ['', ...motions] }),
              to: words('En order, nuevo sitio.', { enum: [...spots] }),
              how: words('En arrange, cómo.', { enum: [...actions] }),
              bg: words('Fondo de la pantalla.'), start: flag('En set_page, la hace inicial.'),
              enter: words('Entrada de la pantalla. Vacío la quita.', { enum: ['', ...entrances11] }),
            },
            required: ['do'],
          },
        },
      },
      required: ['changes'], additionalProperties: false,
    },
  },
] as const;

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw => !!value && typeof value === 'object' && !Array.isArray(value);
class Refused extends Error {}
function refuse(message: string): never { throw new Refused(message); }

/** Los identificadores largos se acortan mientras no se confundan con otro. */
function shortIds(doc: FreeDoc): Map<string, string> {
  const ids = doc.pages.flatMap(page => [page.id, ...page.layers.map(layer => layer.id)]), uses = new Map<string, number>();
  const cut = (id: string) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(id) ? id.slice(0, 8) : id;
  for (const id of ids) uses.set(cut(id), (uses.get(cut(id)) ?? 0) + 1);
  return new Map(ids.map(id => [id, uses.get(cut(id)) === 1 ? cut(id) : id]));
}

const presetOf = (layer: FreeLayer) => motions.find(key => same(presets11[key]!.motion, layer.motion)) ?? 'propio';

/** Una capa con lo que importa para diseñar. Lo que tiene su valor habitual no se menciona. */
function showLayer(layer: FreeLayer, ids: ReadonlyMap<string, string>, linked?: string): string {
  const { id, kind, name, text, x, y, w, h, fill, color, size, radius, align, locked, hidden, target, src, points, motion, skipValidation, ...rest } = layer;
  const plain = wordless11(kind);
  return JSON.stringify({
    id: ids.get(id) ?? id, kind, name, ...(text && { text }), x, y, w, h,
    ...(fill !== 'transparent' && kind !== 'image' && { fill }), ...((!plain || kind === 'path') && { color }), ...(!plain && { size }), ...(radius && { radius }), ...(!plain && align !== 'left' && { align }),
    ...(target !== undefined && { target: target && (ids.get(target) ?? target) }), ...(skipValidation && { skip_validation: true }),
    ...(kind === 'image' && !src && { image: 'sin elegir' }), ...(points && { points: points.length > 40 ? `${points.length} puntos` : points }), ...(motion && { motion: presetOf(layer) }),
    ...rest, ...(hidden && { hidden }), ...(locked && { locked }), ...(linked && { linked }),
  });
}

export interface DesignView { page: string; pick?: string }

function advice(doc: FreeDoc, wanted: (issue: { pageId: string; id?: string; level: number }) => boolean, ids: ReadonlyMap<string, string>, limit: number): string[] {
  return auditUX11(doc).filter(issue => issue.level > 1 && wanted(issue)).slice(0, limit)
    .map(issue => `- «${issue.name}»${issue.id ? ` (${ids.get(issue.id)})` : ''}: ${issue.detail} ${issue.advice}`);
}

/** Quien reparte solo conoce los nombres: los ids los pone LIENZO. Un nombre vale mientras no lo tengan dos. */
function pageCalled(pages: readonly FreePage[], wanted: string): FreePage | undefined {
  const named = pages.filter(page => page.name.toLowerCase() === wanted.toLowerCase());
  return named.length > 1 ? refuse(`Hay ${named.length} pantallas «${named[0]!.name}»: di cuál por su id.`) : named[0];
}

/** La pantalla que nombra una lectura, si nombra alguna. */
function pageAsked(doc: FreeDoc, input: unknown): FreePage | undefined {
  const wanted = isRecord(input) && typeof input.page === 'string' ? input.page.trim() : '';
  if (!wanted) return undefined;
  const near = doc.pages.filter(page => page.id === wanted || wanted.length >= 8 && page.id.startsWith(wanted));
  return (near.length === 1 ? near[0] : pageCalled(doc.pages, wanted)) ?? refuse(`No existe la pantalla ${wanted}. Vuelve a leer el diseño completo.`);
}

/** El documento como texto y las pantallas que cuenta con detalle. Con `page`, solo esa. */
export function readDesign11(work: Work11, view: DesignView, input: unknown): { text: string; pages: string[] } {
  const { doc, meta } = work, ids = shortIds(doc), only = pageAsked(doc, input);
  const total = doc.pages.reduce((sum, page) => sum + page.layers.length, 0), brief = !only && total > 260;
  const head = `«${doc.name}» · ${doc.w} × ${doc.h} px · ${doc.pages.length === 1 ? 'una pantalla' : `${doc.pages.length} pantallas`}`;
  const pages = (only ? [only] : doc.pages).map(page => {
    const title = `Pantalla ${ids.get(page.id)} «${page.name}», fondo ${page.bg}${page.id === doc.start ? ', inicial' : ''}${page.enter ? `, entrada ${page.enter.kind}` : ''}`;
    if (brief && page.id !== view.page) return `${title}, ${page.layers.length} capas. Léela por separado.`;
    return [title + (page.layers.length ? '' : ', vacía'), ...page.layers.map(layer => showLayer(layer, ids, layerBinding(meta, layer.id)))].join('\n');
  });
  const looking = doc.pages.find(page => page.id === view.page), pick = view.pick ? layer11(doc, view.pick) : undefined;
  const hints = advice(doc, issue => !only || issue.pageId === only.id, ids, 12);
  return {
    text: [head, ...pages, ...(looking ? [`La persona mira «${looking.name}»${pick ? ` y tiene elegida «${pick.name}» (${ids.get(pick.id)})` : ''}.`] : []),
      ...(hints.length ? [`Por revisar:\n${hints.join('\n')}`] : [])].join('\n\n'),
    pages: only ? [only.id] : doc.pages.filter(page => !brief || page.id === view.page).map(page => page.id),
  };
}

/** Una sola pantalla, quieta y sin salir de ella, para tomar su imagen. */
function still(doc: FreeDoc, { enter: _, ...page }: FreePage): FreeDoc {
  return { ...doc, start: page.id, pages: [{ ...page, layers: page.layers.map(({ motion: _still, ...layer }) => layer.target ? { ...layer, target: page.id } : layer) }] };
}

const brief = (value: unknown) => {
  const text = value === undefined ? 'nada' : JSON.stringify(value);
  return text.length > 90 ? text.slice(0, 89) + '…' : text;
};

/** Lo que hicieron los demás, para que el agente siga desde lo que hay ahora. */
export function newsOf11(entries: readonly { by: Author11; changes: Change11[] }[], doc: FreeDoc): string[] {
  const ids = shortIds(doc), lines: string[] = [], edits = new Map<string, { by: string; id: string; values: Map<string, unknown> }>();
  const named = (id: string) => `«${layer11(doc, id)?.name ?? 'una capa'}» (${ids.get(id) ?? id})`;
  let resized = false;
  for (const { by, changes } of entries) for (const change of changes) {
    if (change.on === 'layer') {
      // De una capa que ya no está basta con saber que se quitó.
      if (!layer11(doc, change.id)) continue;
      const key = `${by.id} ${change.id}`, edit = edits.get(key) ?? { by: by.name, id: change.id, values: new Map() };
      edit.values.set(change.key, change.key === 'src' ? 'otra imagen' : change.to);
      edits.set(key, edit);
    } else if (change.on === 'layer+') {
      const page = pageOf11(doc, change.layer.id), layer = layer11(doc, change.layer.id);
      if (page && layer) lines.push(`${by.name} añadió en «${page.name}»: ${showLayer(layer, ids)}`);
    } else if (change.on === 'layer-') { if (!layer11(doc, change.layer.id)) lines.push(`${by.name} quitó «${change.layer.name}» (${change.layer.id.slice(0, 8)}).`); }
    else if (change.on === 'page+') lines.push(`${by.name} añadió la pantalla «${change.page.name}» (${ids.get(change.page.id) ?? change.page.id}) con ${change.page.layers.length} capas.`);
    else if (change.on === 'page-') lines.push(`${by.name} quitó la pantalla «${change.page.name}».`);
    else if (change.on === 'order') lines.push(`${by.name} cambió el orden de las capas de «${doc.pages.find(page => page.id === change.page)?.name ?? 'una pantalla'}».`);
    else if (change.on === 'page') lines.push(`${by.name} cambió la pantalla «${doc.pages.find(page => page.id === change.id)?.name ?? ''}»: ${change.key}=${brief(change.to)}.`);
    else if (change.key === 'name' || change.key === 'start') lines.push(change.key === 'name' ? `${by.name} llamó «${change.to}» al diseño.` : `${by.name} cambió la pantalla inicial.`);
    else if (!resized) {
      resized = true;
      lines.push(`${by.name} cambió el tamaño del diseño: ahora mide ${doc.w} × ${doc.h} px.`);
    }
  }
  for (const { by, id, values } of edits.values()) lines.push(`${by} cambió ${named(id)}: ${[...values].map(([key, value]) => `${key}=${brief(value)}`).join(', ')}.`);
  return lines;
}

const clean = (text: string) => text.toWellFormed().replaceAll('\r\n', '\n').replace(/[\u0000-\u0008\u000b\u000c\u000d\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
function title(value: unknown): string {
  const name = typeof value === 'string' ? clean(value).replace(/\s+/g, ' ').trim().slice(0, 120).toWellFormed() : '';
  return name || refuse('Escribe un nombre.');
}
function tint(value: unknown, clear = false): string {
  const color = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (clear && (color === 'transparent' || color === 'none' || color === '')) return 'transparent';
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(color);
  if (short) return `#${short[1]!.repeat(2)}${short[2]!.repeat(2)}${short[3]!.repeat(2)}`;
  return /^#[0-9a-f]{6}$/.test(color) ? color : refuse(`Usa un color como #1d4ed8, no ${brief(value)}. Para la transparencia, fx.opacity.`);
}
function number(value: unknown, key: string, min: number, max: number): number {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) refuse(`${key} debe ser un número.`);
  return Math.min(max, Math.max(min, Math.round(n as number)));
}
const truth = (value: unknown, key: string) => typeof value === 'boolean' ? value : refuse(`${key} debe ser true o false.`);
function pick<T extends string>(value: unknown, list: readonly T[], key: string): T {
  return list.includes(value as T) ? value as T : refuse(`${key} debe ser uno de: ${list.filter(Boolean).join(', ')}.`);
}

/** Datos que cada tipo de capa admite además de los comunes. */
const only: Partial<Record<string, readonly FreeKind[]>> = {
  target: ['button'], skipValidation: ['button'], required: ['email', 'input'], secret: ['input'], points: ['path'], line: ['path'], closed: ['path'], smooth: ['path'], file: ['image'],
};
const control = new Set(['do', 'id', 'ids', 'as', 'page', 'kind', 'to', 'how', 'bg', 'start', 'enter']);

export interface DesignWorld {
  source: StudioSource;
  log: DesignLog11;
  /** Lo que la persona está moviendo o escribiendo en este momento. */
  held?(layer: string, key: string): boolean;
  /** Nadie ha trabajado en lo que hay abierto: es el ejemplo de LIENZO o está vacío. */
  unused?: 'example' | 'empty';
  /** Quién acaba de empezar este diseño y sigue en él, si es otro agente. */
  begun?: string;
  /** Imagen ya preparada de un archivo del agente. Falla con el motivo si no se puede usar. */
  photo?(file: string): string;
}

export interface DesignEdit {
  work: Work11;
  changes: Change11[];
  /** Respuesta para el agente. */
  text: string;
  /** Dónde trabajó, para enseñárselo a la persona. */
  page?: string;
  layers: string[];
  done: number;
  refused: number;
}

/** Aplica los cambios de un agente, uno a uno: los que no proceden se explican y no frenan a los demás. */
export function editDesign11(work: Work11, agent: Author11, input: unknown, { source, log, held, photo }: DesignWorld): DesignEdit {
  const nothing = (text: string, refused = 0): DesignEdit => ({ work, changes: [], text, layers: [], done: 0, refused });
  const list = isRecord(input) ? input.changes : undefined;
  if (!Array.isArray(list) || !list.length || list.length > maxDesignChanges) return nothing(`Manda entre 1 y ${maxDesignChanges} cambios en «changes».`, 1);
  const unseen = log.unseen(agent.id);
  if (!unseen) return nothing('Lee antes el diseño con lienzo_read: la persona abrió otro o ha cambiado mucho.', 1);
  // Lo que otros cambiaron y este agente aún no sabe. Pisarlo sería deshacer su trabajo sin querer.
  const moved = new Map<string, { by: string; to: unknown }>(), touched = new Map<string, string>();
  for (const { by, changes } of unseen) for (const change of changes) {
    if (change.on === 'layer') { moved.set(`${change.id} ${change.key}`, { by: by.name, to: change.to }); touched.set(change.id, by.name); }
    if (change.on === 'page') { moved.set(`${change.id} ${change.key}`, { by: by.name, to: change.to }); touched.set(change.id, by.name); }
    if (change.on === 'order' || change.on === 'layer+' || change.on === 'layer-') touched.set(change.page, by.name);
    if (change.on === 'order') moved.set(`${change.page} orden`, { by: by.name, to: 'otro' });
    if (change.on === 'doc') moved.set(change.key, { by: by.name, to: change.to });
    if (change.on === 'doc' && change.key === 'start') touched.set(change.to, by.name);
  }

  let current = work;
  const alias = new Map<string, string>(), layers = new Set<string>(), results: string[] = [], refusals: string[] = [];
  let lastPage: string | undefined;

  const seek = (value: unknown, among: readonly string[]): string | undefined => {
    const wanted = typeof value === 'string' ? value.trim() : '', known = alias.get(wanted);
    if (known && among.includes(known)) return known;
    const near = among.filter(id => id === wanted || wanted.length >= 8 && id.startsWith(wanted));
    return near.length === 1 ? near[0] : undefined;
  };
  const find = (value: unknown, among: readonly string[], what: string): string =>
    seek(value, among) ?? refuse(typeof value === 'string' && value.trim() ? `No existe ${what} ${value.trim()}.` : `Falta el id de ${what}.`);
  const pageRef = (value: unknown): FreePage => {
    const { pages } = current.doc;
    if (value === undefined && pages.length === 1) return pages[0]!;
    const ids = pages.map(page => page.id), named = typeof value === 'string' && !seek(value, ids) ? pageCalled(pages, value.trim()) : undefined;
    if (named) return named;
    const id = find(value, ids, 'la pantalla');
    return pages.find(page => page.id === id)!;
  };
  const layerRef = (value: unknown): { page: FreePage; layer: FreeLayer } => {
    const id = find(value, current.doc.pages.flatMap(page => page.layers.map(layer => layer.id)), 'la capa');
    return { page: pageOf11(current.doc, id)!, layer: layer11(current.doc, id)! };
  };
  const group = (value: unknown): { page: FreePage; ids: string[] } => {
    if (!Array.isArray(value) || !value.length) refuse('Falta la lista «ids».');
    const found = (value as unknown[]).map(layerRef), page = found[0]!.page;
    if (found.some(item => item.page !== page)) refuse('Las capas deben ser de la misma pantalla.');
    const ids = [...new Set(found.map(item => item.layer.id))];
    if (ids.some(id => held?.(id, 'x'))) refuse('La persona está moviendo una de esas capas.');
    return { page, ids };
  };
  const call = (op: Raw, id: string) => { if (typeof op.as === 'string' && op.as.trim()) alias.set(op.as.trim(), id); };
  const show = (doc: FreeDoc, page: string, ...touchedLayers: string[]) => { current = { doc, meta: maintainPaths(current.meta, doc) }; lastPage = page; for (const id of touchedLayers) layers.add(id); };
  const replace = (page: FreePage, next: Partial<FreePage>): FreeDoc => ({ ...current.doc, pages: current.doc.pages.map(item => item === page ? { ...item, ...next } : item) });

  /** Lee los datos de una capa. Lo que ese tipo no admite se dice y no impide lo demás. */
  function values(op: Raw, kind: FreeKind, notes: string[]): Partial<FreeLayer> {
    const set: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(op)) {
      if (control.has(name) || value === undefined || value === null) continue;
      const key = name === 'skip_validation' ? 'skipValidation' : name, allowed = only[key];
      if (allowed && !allowed.includes(kind)) { notes.push(`${name} no se aplica a ${kind}`); continue; }
      switch (key) {
        case 'name': set.name = title(value); break;
        case 'text': {
          const text = typeof value === 'string' ? clean(value) : refuse('text debe ser texto.');
          set.text = text.length <= 2000 ? text : refuse('El texto supera los 2000 caracteres.');
          break;
        }
        case 'x': case 'y': set[key] = number(value, key, 0, 2560); break;
        case 'w': case 'h': set[key] = number(value, key, 12, 2560); break;
        case 'size': set.size = number(value, key, 8, 240); break;
        case 'radius': set.radius = number(value, key, 0, 2560); break;
        case 'line': set.line = number(value, key, 0, 40); break;
        case 'fill': set.fill = tint(value, true); break;
        case 'color': set.color = tint(value); break;
        case 'align': set.align = pick(value, ['left', 'center', 'right'], key); break;
        case 'font': set.font = pick(value, ['', ...fonts], key) || undefined; break;
        case 'hidden': case 'required': case 'secret': case 'skipValidation': case 'closed': case 'smooth': set[key] = truth(value, name); break;
        case 'target': set.target = value === '' ? '' : pageRef(value).id; break;
        case 'points': set.points = Array.isArray(value) ? value.map(point => Array.isArray(point) ? point.map(n => number(n, 'points', 0, 1000)) : refuse('points es una lista de pares [x, y].')) : refuse('points es una lista de pares [x, y].'); break;
        case 'fx': set.fx = isRecord(value) ? tidyFx11(value as Fx11) : refuse('fx debe ser un objeto.'); break;
        case 'motion': set.motion = value === '' ? undefined : structuredClone(presets11[pick(value, motions, key)]!.motion); break;
        case 'file': {
          const file = typeof value === 'string' ? value.trim() : refuse('file debe ser la ruta de una imagen.');
          set.src = file ? photo?.(file) ?? refuse('No se pudo leer esa imagen.') : undefined;
          break;
        }
        default: notes.push(`«${name}» no existe`);
      }
    }
    return set as Partial<FreeLayer>;
  }
  /** Encaja la capa en la pantalla y comprueba el resultado con las mismas reglas que un archivo. */
  function settle(layer: FreeLayer, set: Partial<FreeLayer>, notes: string[]): FreeLayer {
    const { doc } = current, next = { ...layer, ...set };
    for (const key of Object.keys(next) as (keyof FreeLayer)[]) if (next[key] === undefined) delete next[key];
    for (const [at, size, max] of [['x', 'w', doc.w], ['y', 'h', doc.h]] as const) {
      const asked = next[at], wide = next[size];
      next[size] = Math.min(next[size], max);
      if (next[at] + next[size] > max) {
        // Quien solo cambia el tamaño no espera que la capa se mueva.
        if (set[at] === undefined && max - next[at] >= 12) next[size] = max - next[at];
        else next[at] = max - next[size];
      }
      if (next[at] !== asked || next[size] !== wide) notes.push(`para caber quedó en ${at}=${next[at]}, ${size}=${next[size]}`);
    }
    const { target: _, ...alone } = next, page = doc.pages[0]!;
    parseFree(JSON.stringify({ ...doc, start: page.id, pages: [{ id: page.id, name: page.name, bg: page.bg, layers: [alone] }] }));
    return next;
  }

  const run: Record<typeof operations[number], (op: Raw, notes: string[]) => string> = {
    add(op, notes) {
      const page = pageRef(op.page), kind = pick(op.kind, kinds, 'kind'), blank = freeLayer(kind, page, current.doc);
      const styled = styleAdditions(current, replace(page, { layers: [...page.layers, blank] }), source);
      const layer = settle(layer11(styled, blank.id)!, values(op, kind, notes), notes);
      call(op, layer.id);
      show(replace(page, { layers: [...page.layers, layer] }), page.id, layer.id);
      return layer.id;
    },
    set(op, notes) {
      const { page, layer } = layerRef(op.id);
      if (layer.locked) refuse(`«${layer.name}» tiene candado. Solo la persona puede quitárselo.`);
      const set = values(op, layer.kind, notes) as Raw, linked = layerBinding(current.meta, layer.id), kept: string[] = [];
      let asked = 0;
      for (const key of Object.keys(set)) {
        if (same(set[key], layer[key as keyof FreeLayer])) { delete set[key]; continue; }
        asked++;
        const other = moved.get(`${layer.id} ${key}`);
        if (key === linked) kept.push(`«${key}» viene de los datos de Bruma y se cambia allí`);
        else if (held?.(layer.id, key)) kept.push(`la persona está cambiando «${key}» ahora mismo`);
        else if (other) kept.push(`${other.by} cambió «${key}» a ${brief(key === 'src' ? 'otra imagen' : other.to)} después de tu lectura`);
        else continue;
        delete set[key];
      }
      if (asked && !Object.keys(set).length) refuse(`Se conserva «${layer.name}»: ${kept.join('; ')}.`);
      notes.push(...kept);
      if (!Object.keys(set).length) { notes.push('ya estaba así'); return layer.id; }
      const next = settle(layer, set as Partial<FreeLayer>, notes);
      show(replace(page, { layers: page.layers.map(item => item === layer ? next : item) }), page.id, layer.id);
      return layer.id;
    },
    remove(op) {
      const { page, layer } = layerRef(op.id);
      if (layer.locked) refuse(`«${layer.name}» tiene candado. Solo la persona puede quitárselo.`);
      const other = touched.get(layer.id);
      if (other) refuse(`${other} cambió «${layer.name}» después de tu lectura. Decide de nuevo si sobra.`);
      if (['x', 'text'].some(key => held?.(layer.id, key))) refuse(`La persona está cambiando «${layer.name}» ahora mismo.`);
      show(replace(page, { layers: page.layers.filter(item => item !== layer) }), page.id);
      layers.delete(layer.id);
      return '';
    },
    order(op, notes) {
      const { page, layer } = layerRef(op.id), to = pick(op.to, spots, 'to'), other = moved.get(`${page.id} orden`);
      if (layer.locked) refuse(`«${layer.name}» tiene candado. Solo la persona puede quitárselo.`);
      if (other) refuse(`${other.by} cambió el orden de «${page.name}» después de tu lectura.`);
      const rest = page.layers.filter(item => item !== layer), at = page.layers.indexOf(layer);
      // Una capa con candado conserva su sitio: las demás se mueven hasta ella, no a través de ella.
      const above = rest.findIndex((item, i) => i >= at && item.locked), below = rest.findLastIndex((item, i) => i < at && item.locked);
      const lowest = below + 1, highest = above < 0 ? rest.length : above;
      const spot = { front: highest, back: lowest, forward: Math.min(highest, at + 1), backward: Math.max(lowest, at - 1) }[to];
      const barrier = to === 'front' || to === 'forward' ? rest[above] : rest[below];
      if (spot === at && barrier) refuse(`«${layer.name}» no puede pasar de «${barrier.name}», que tiene candado.`);
      if (barrier && (to === 'front' || to === 'back')) notes.push(`quedó junto a «${barrier.name}», que tiene candado`);
      show(replace(page, { layers: rest.toSpliced(spot, 0, layer) }), page.id, layer.id);
      return layer.id;
    },
    copy(op, notes) {
      const { page, ids } = group(op.ids), target = op.page === undefined ? page : pageRef(op.page), result = copy11(current.doc, page.id, ids, target.id);
      current = { doc: result.doc, meta: maintainPaths(current.meta, result.doc, result.copies) };
      lastPage = target.id;
      for (const id of result.ids) layers.add(id);
      if (result.skipped.length) notes.push(`con candado: ${result.skipped.join(', ')}`);
      if (result.unlinked.length) notes.push(`sin destino: ${result.unlinked.join(', ')}`);
      if (result.ids.length === 1) call(op, result.ids[0]!);
      return result.ids.join(' ');
    },
    arrange(op, notes) {
      const { page, ids } = group(op.ids), result = arrange11(page, ids, pick(op.how, actions, 'how'), current.doc);
      result.layers.forEach((layer, i) => {
        const was = page.layers[i]!, other = (['x', 'y'] as const).map(key => layer[key] !== was[key] ? moved.get(`${layer.id} ${key}`) : undefined).find(Boolean);
        if (other) refuse(`${other.by} movió «${layer.name}» después de tu lectura.`);
      });
      if (result.skipped.length) notes.push(`con candado: ${result.skipped.join(', ')}`);
      if (result.changed) show(replace(page, { layers: result.layers }), page.id, ...ids);
      return ids.join(' ');
    },
    add_page(op, notes) {
      const { doc } = current, empty = doc.pages.find(page => !page.layers.length && page.name === op.name);
      if (empty) {
        notes.push('ya estaba, vacía');
        call(op, empty.id);
        return run.set_page({ ...op, id: empty.id, name: undefined }, notes);
      }
      if (doc.pages.length >= 32) refuse('El diseño ya tiene 32 pantallas.');
      const page: FreePage = { id: crypto.randomUUID(), name: op.name === undefined ? `Pantalla ${doc.pages.length + 1}` : title(op.name), bg: op.bg === undefined ? doc.pages[0]!.bg : tint(op.bg), layers: [],
        ...(op.enter ? { enter: { kind: pick(op.enter, entrances11, 'enter'), duration: 320 } } : {}) };
      call(op, page.id);
      show({ ...doc, pages: [...doc.pages, page] }, page.id);
      return page.id;
    },
    set_page(op) {
      const page = pageRef(op.id ?? op.page), next = { ...page };
      for (const key of ['name', 'bg', 'enter'] as const) {
        if (op[key] === undefined) continue;
        const other = moved.get(`${page.id} ${key}`);
        if (other) refuse(`${other.by} cambió ${key} de «${page.name}» después de tu lectura.`);
        if (key === 'name') next.name = title(op.name);
        else if (key === 'bg') next.bg = tint(op.bg);
        else if (op.enter) next.enter = { kind: pick(op.enter, entrances11, 'enter'), duration: 320 };
        else delete next.enter;
      }
      const doc = { ...current.doc, pages: current.doc.pages.map(item => item === page ? next : item) }, first = op.start === true && page.id !== doc.start && moved.get('start');
      if (first) refuse(`${first.by} cambió la pantalla inicial después de tu lectura.`);
      show(op.start === true ? { ...doc, start: page.id } : doc, page.id);
      return page.id;
    },
    copy_page(op) {
      const page = pageRef(op.id ?? op.page), doc = clonePage(current.doc, page.id), added = doc.pages.at(-1)!;
      const named = op.name === undefined ? doc : { ...doc, pages: doc.pages.map(item => item === added ? { ...added, name: title(op.name) } : item) };
      current = { doc: named, meta: maintainPaths(current.meta, named, Object.fromEntries(added.layers.map((layer, i) => [layer.id, page.layers[i]!.id]))) };
      lastPage = added.id;
      call(op, added.id);
      return added.id;
    },
    remove_page(op) {
      const page = pageRef(op.id ?? op.page), other = touched.get(page.id) ?? page.layers.map(layer => touched.get(layer.id)).find(Boolean);
      if (other) refuse(`${other} trabajó en «${page.name}» después de tu lectura. Decide de nuevo si sobra.`);
      const locked = page.layers.find(layer => layer.locked);
      if (locked) refuse(`«${page.name}» tiene capas con candado, como «${locked.name}». Solo la persona puede quitarla.`);
      if (page.layers.some(layer => ['x', 'text'].some(key => held?.(layer.id, key)))) refuse(`La persona está trabajando en «${page.name}» ahora mismo.`);
      const doc = removePage(current.doc, page.id);
      show(doc, doc.start);
      return '';
    },
    rename(op) {
      const other = moved.get('name');
      if (other) refuse(`${other.by} llamó «${other.to}» al diseño después de tu lectura.`);
      show({ ...current.doc, name: title(op.name) }, lastPage ?? current.doc.start);
      return '';
    },
  };

  let done = 0;
  list.forEach((op, i) => {
    const before = current, notes: string[] = [], label = isRecord(op) ? [op.do, op.as ?? op.id].filter(value => typeof value === 'string').join(' ') : '';
    try {
      const what = pick(isRecord(op) ? op.do : undefined, operations, 'do');
      const page = !!seek((op as Raw).id, current.doc.pages.map(({ id }) => id));
      // «set», «rename» o «remove» con el id de una pantalla solo pueden querer decir una cosa.
      const id = run[page && what === 'remove' ? 'remove_page' : page && (what === 'set' || what === 'rename') ? 'set_page' : what](op as Raw, notes);
      done++;
      // Solo hace falta contar los identificadores nuevos y lo que no quedó como se pidió.
      const born = /^(add|copy)/.test(label) ? id : '';
      if (born || notes.length) results.push(`${label || i + 1}${born && ` → ${born}`}${notes.length ? ` (${notes.join('; ')})` : ''}`);
    } catch (error) {
      current = before;
      // Los avisos de LIENZO son `Error` con un texto para la persona. Lo demás sería un fallo de este programa.
      refusals.push(`${i + 1}. ${label}: ${error instanceof Error && (error.constructor === Error || error instanceof Refused) ? error.message : 'Hay valores que LIENZO no admite.'}`);
    }
  });
  try { writeUnited(current, source); }
  catch (error) { return nothing(`No se aplicó nada: ${error instanceof Error ? error.message : 'el diseño no sería válido.'}`, list.length); }

  const changes = diff11(work, current), { doc } = current, ids = shortIds(doc);
  const shortened = (line: string) => line.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => ids.get(id) ?? id);
  const news = newsOf11(unseen, doc), told = news.slice(0, 25), hints = advice(doc, issue => !!issue.id && layers.has(issue.id), ids, 8);
  log.note(agent, changes);
  // Con demasiadas novedades no se cuenta todo: seguirá sin poder pisar lo que no sabe.
  if (told.length === news.length) log.saw(agent.id);
  return {
    work: current, changes, done, refused: refusals.length, layers: [...layers].filter(id => layer11(doc, id)), ...(lastPage && { page: lastPage }),
    text: [
      refusals.length ? `Hecho: ${done} de ${list.length}.` : 'Hecho.', ...results.map(shortened),
      ...(refusals.length ? ['', 'No se aplicó:', ...refusals.map(shortened)] : []),
      ...(told.length ? ['', 'Mientras tanto:', ...told, ...(news.length > told.length ? ['Hay más cambios: vuelve a leer el diseño.'] : [])] : []),
      ...(hints.length ? ['', 'Por revisar en lo que tocaste:', ...hints] : []),
    ].join('\n'),
  };
}

export interface DesignReply {
  /** Respuesta para el agente. */
  text: string;
  isError?: boolean;
  /** Pantalla de la que quiere la imagen. */
  look?: FreeDoc;
  /** Diseño nuevo que sustituye al abierto. */
  blank?: FreeDoc;
  edit?: DesignEdit;
}

const unusedNotes = {
  example: 'Este es el ejemplo de LIENZO, sin tocar. Si el encargo es otro diseño, empiézalo con lienzo_new.',
  empty: 'El diseño está vacío. Aprovecha su pantalla: ponle nombre con set_page. Si el encargo pide otro tamaño, empiézalo con lienzo_new.',
};
const begunNote = (name: string, { pages }: FreeDoc) => `${name} acaba de empezar este diseño y está con «${pages[0]!.name}». Añade tu pantalla con lienzo_edit.`;

/** Atiende una petición de un agente sobre el documento abierto. */
export function answerDesign11(work: Work11, view: DesignView, agent: Author11, tool: string, input: unknown, world: DesignWorld): DesignReply {
  try {
    if (tool === 'lienzo_read') {
      const { text, pages } = readDesign11(work, view, input);
      world.log.saw(agent.id, pages.length < work.doc.pages.length ? { doc: work.doc, pages } : undefined);
      return { text: world.unused ? `${text}\n\n${world.begun ? begunNote(world.begun, work.doc) : unusedNotes[world.unused]}` : text };
    }
    if (tool === 'lienzo_new') {
      if (!world.unused) refuse('En este diseño ya hay trabajo y no se sustituye desde aquí. Añade pantallas con lienzo_edit, o pide a la persona que pulse Nuevo si hace falta otro tamaño.');
      if (world.begun) {
        world.log.saw(agent.id);
        return { text: `${begunNote(world.begun, work.doc)}\n\n${readDesign11(work, view, {}).text}` };
      }
      const asked = isRecord(input) ? input : {}, blank = { ...blankFree(number(asked.w, 'w', 280, 1920), number(asked.h, 'h', 320, 2560)), name: title(asked.name) };
      if (asked.page !== undefined) blank.pages[0]!.name = title(asked.page);
      return { text: readDesign11({ doc: blank, meta: emptyContext() }, { page: blank.start }, {}).text, blank };
    }
    if (tool === 'lienzo_look') {
      const page = pageAsked(work.doc, input) ?? work.doc.pages.find(item => item.id === view.page) ?? work.doc.pages[0]!;
      return { text: `«${page.name}», ${work.doc.w} × ${work.doc.h} px.`, look: still(work.doc, page) };
    }
    if (tool === 'lienzo_edit') {
      const edit = editDesign11(work, agent, input, world);
      return { text: edit.text, ...(!edit.done && { isError: true }), edit };
    }
    return { text: `LIENZO no tiene la herramienta ${tool}.`, isError: true };
  } catch (error) {
    return { text: error instanceof Refused ? error.message : 'LIENZO no pudo completar la petición. Vuelve a leer el diseño.', isError: true };
  }
}
