import { colors, fontOptions, validateDesign, type Design11, type Palette } from './lienzo-11-design.ts';

type Links = Record<string, string>;
type Mode = 'light' | 'dark';
type Source = 'lienzo-variables/1' | 'lienzo-variables/2';
export type Library11 = {
  schema: Source;
  sha256: string;
  base: Design11;
  baseAliases: Links;
  aliases: Links;
};
export type Imported11 = { library: Library11; warnings: string[] };
const modes: Mode[] = ['light', 'dark'];
const tokens = modes.flatMap(mode => (Object.keys(colors) as (keyof Palette)[]).map(key => ({
  mode, key, id: mode + '.' + key, label: (mode === 'light' ? 'Claro' : 'Oscuro') + ' · ' + colors[key],
})));
export function label11(id: string) {
  return tokens.find(t => t.id === id)?.label ?? '';
}
function ensure(ok: unknown, message = 'Revisa la estructura del JSON de variables.'): asserts ok {
  if (!ok) throw Error(message);
}
function record(value: unknown): asserts value is Record<string, unknown> {
  ensure(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype);
  const keys = Reflect.ownKeys(value);
  ensure(keys.length <= 32 && keys.every(k => {
    const d = Object.getOwnPropertyDescriptor(value, k)!;
    return typeof k === 'string' && !Object.hasOwn(Object.prototype, k) && d.enumerable && 'value' in d;
  }));
}
function schema(s: unknown): asserts s is Source {
  ensure(s === 'lienzo-variables/1' || s === 'lienzo-variables/2',
    'Elige un JSON de variables de LIENZO versión 1 o 2.');
}
function leaf(id: string, links: Links) {
  const seen = new Set<string>();
  while (Object.hasOwn(links, id)) {
    ensure(!seen.has(id), 'Dos colores forman un ciclo. Dale un valor directo a uno de ellos.');
    seen.add(id);
    id = links[id]!;
  }
  return id;
}
function values(d: Design11): Links {
  return Object.fromEntries(tokens.map(t => [t.id, d[t.mode][t.key].toLowerCase()]));
}
function checkAliases(input: unknown, design?: Design11) {
  record(input);
  for (const [from, to] of Object.entries(input)) {
    ensure(label11(from) && typeof to === 'string' && label11(to), 'El alias debe apuntar a un color de Claro u Oscuro.');
  }
  const palette = design && values(design);
  for (const id of Object.keys(input)) {
    const root = leaf(id, input as Links);
    ensure(!palette || palette[id] === palette[root], 'Hay un alias incompatible con el valor del color.');
  }
}
export function validateLibrary(value: unknown, design: Design11): asserts value is Library11 {
  record(value);
  ensure(Object.keys(value).length === 5 &&
    ['schema', 'sha256', 'base', 'baseAliases', 'aliases'].every(k => Object.hasOwn(value, k)));
  schema(value.schema);
  ensure(typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256));
  validateDesign(design);
  validateDesign(value.base);
  checkAliases(value.baseAliases, value.base);
  checkAliases(value.aliases, design);
}

// Una edición manual manda. Al separarse dos colores se corta solo su enlace directo.
export function syncLibrary(library: Library11, design: Design11): Library11 {
  validateDesign(design);
  checkAliases(library.aliases);
  const palette = values(design);
  const aliases = Object.fromEntries(Object.entries(library.aliases).filter(([a, b]) => palette[a] === palette[b]));
  const next = { ...library, aliases };
  validateLibrary(next, design);
  return next;
}
export function exportLibrary(design: Design11, library: Library11): string {
  validateLibrary(library, design);
  const output = structuredClone(design);
  for (const { id, mode, key } of tokens) {
    if (library.aliases[id]) output[mode][key] = '{' + library.aliases[id] + '}';
  }
  return JSON.stringify({ schema: 'lienzo-variables/2', ...output, units: 'px', compactMax: 570 }, null, 2) + '\n';
}

export function example11(second = false) {
  return JSON.stringify({
    schema: 'lienzo-variables/2', mode: 'light',
    light: { primary: second ? '#8B4E31' : '#275B91', accent: '{light.primary}', ink: '#1A2944', background: '#F7FAFD' },
    dark: { primary: '#A8D8FF', accent: '{dark.primary}', ink: '#F8FCFF', background: '#132139' },
    font: 'Segoe UI', headingFont: 'Georgia', radius: second ? 16 : 12, units: 'px', compactMax: 570,
  }, null, 2) + '\n';
}

// Solo se admiten dos modos, ocho colores y referencias de la forma {light.primary}.
export async function readVariables11(text: string, current: Design11, available: readonly string[] = fontOptions): Promise<Imported11> {
  ensure(typeof text === 'string' && text.length <= 131072 && text.isWellFormed(), 'Usa un JSON de hasta 128 KiB.');
  const bytes = new TextEncoder().encode(text);
  ensure(bytes.length <= 131072, 'Usa un JSON de hasta 128 KiB.');
  validateDesign(current);
  let raw: unknown;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw Error('El archivo no contiene JSON válido.'); }
  record(raw);
  const source = raw.schema;
  schema(source);
  ensure(raw.mode === 'light' || raw.mode === 'dark', 'Indica el tema activo, light o dark.');
  const base: Design11 = { ...structuredClone(current), mode: raw.mode };
  const links: Links = {}, literals: Links = {};
  const warnings: string[] = [];
  const accepted = ['schema', 'mode', 'light', 'dark', 'font', 'headingFont', 'radius', 'units', 'compactMax'];
  if (Object.keys(raw).some(k => !accepted.includes(k))) warnings.push('Se omiten las propiedades adicionales del archivo.');
  for (const mode of modes) {
    const palette = raw[mode];
    record(palette);
    if (Object.keys(palette).some(k => !Object.hasOwn(colors, k))) warnings.push('Se omiten colores ajenos a la paleta de cuatro colores.');
    for (const t of tokens.filter(t => t.mode === mode)) {
      const entry = palette[t.key];
      ensure(typeof entry === 'string', 'Falta un color en ' + t.label + '.');
      if (/^#[a-f0-9]{6}$/i.test(entry)) literals[t.id] = entry;
      else {
        const match = /^\{([a-z]+\.[a-z]+)\}$/.exec(entry);
        ensure(source === 'lienzo-variables/2' && match?.[1] && label11(match[1]),
          'Revisa ' + t.label + '. Usa un color hexadecimal de seis cifras o un alias válido de la versión 2.');
        links[t.id] = match[1];
      }
    }
  }
  for (const t of tokens) base[t.mode][t.key] = literals[leaf(t.id, links)]!;
  for (const field of ['font', 'headingFont'] as const) {
    const font = raw[field];
    if (typeof font === 'string' && fontOptions.includes(font) && available.includes(font)) base[field] = font;
    else warnings.push('Fuente ausente o incompatible en ' + (field === 'font' ? 'Cuerpo' : 'Títulos') +
      '. Se conserva ' + current[field] + '.');
  }
  if (raw.units !== 'px') warnings.push('Unidad incompatible. Se conserva el radio actual en px.');
  else {
    ensure(typeof raw.radius === 'number', 'Indica un radio de 0 a 32 px.');
    base.radius = raw.radius;
  }
  if (raw.compactMax !== 570) warnings.push('La vista compacta conserva su límite de 570 px.');
  validateDesign(base);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  const library = { schema: source, sha256, base, baseAliases: links, aliases: { ...links } };
  return { library, warnings: [...new Set(warnings)] };
}

export type Choice11 = 'local' | 'file';
export function combine11(current: Design11, prior: Library11 | undefined, incoming: Imported11, choice?: Choice11) {
  validateDesign(current);
  if (prior) validateLibrary(prior, current);
  const source = incoming.library;
  validateLibrary(source, source.base);
  const design = structuredClone(source.base);
  const aliases = { ...source.baseAliases };
  const conflicts: string[] = [], changes: string[] = [], retained: string[] = [];
  const warnings = [...incoming.warnings];
  function keep(name: string, old: unknown, local: unknown, file: unknown) {
    if (local === file) return false;
    if (prior && old !== local) {
      if (old === file) { retained.push(name); return true; }
      conflicts.push(name + ' · ' + local + ' / ' + file);
      if (choice !== 'file') return true;
    }
    changes.push(name + ' · ' + local + ' → ' + file);
    return false;
  }
  for (const t of tokens) {
    const repr = (d: Design11, links: Links) => d[t.mode][t.key].toUpperCase() +
      (links[t.id] ? ' (' + label11(links[t.id]!) + ')' : '');
    if (keep(t.label, prior && repr(prior.base, prior.baseAliases), repr(current, prior?.aliases ?? {}), repr(design, aliases))) {
      design[t.mode][t.key] = current[t.mode][t.key];
      const link = prior?.aliases[t.id];
      if (link) aliases[t.id] = link;
      else delete aliases[t.id];
    }
  }
  function merge<K extends 'font' | 'headingFont' | 'radius' | 'mode'>(k: K, label: string) {
    const show = (d: Design11) => k === 'mode' ? (d.mode === 'light' ? 'Claro' : 'Oscuro') : d[k];
    if (keep(label, prior && show(prior.base), show(current), show(design))) design[k] = current[k];
  }
  merge('mode', 'Tema');
  merge('font', 'Cuerpo');
  merge('headingFont', 'Títulos');
  merge('radius', 'Radio');
  let error = '';
  let library = { ...source, aliases };
  try {
    library = syncLibrary(library, design);
    if (Object.keys(aliases).length !== Object.keys(library.aliases).length) {
      warnings.push('Se desvinculan los alias que ya no coinciden con el color elegido.');
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.message : 'No se pueden combinar los estilos.';
  }
  if (conflicts.length && !choice) error = 'Elige cómo resolver los cambios en conflicto.';
  return { design, library, changes, retained, warnings, conflicts, error };
}

export function inventory11(files: readonly { name: string; size: number }[]) {
  ensure(files.length > 0 && files.length <= 256, 'Elige una carpeta con entre 1 y 256 archivos.');
  return files.map(({ name, size }) => {
    ensure(typeof name === 'string' && name.length <= 255 && !/[/\\\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(name) &&
      Number.isSafeInteger(size) && size >= 0, 'Hay un nombre o tamaño incompatible en la carpeta.');
    const image = /\.(?:png|jpe?g|webp|gif|avif)$/i.test(name);
    const icon = /\.(?:ico|svg)$/i.test(name) || (image && /icon|logo|marca/i.test(name));
    const kind = icon ? 'Icono' : image ? 'Imagen' : /\.(?:ttf|otf|woff2?)$/i.test(name) ? 'Fuente' : 'Otro';
    return { name, size, kind, visual: icon || image };
  });
}
