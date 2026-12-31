import type { LiveAction } from '../../contracts/src/live-chat.ts';

/** Qué se pregunta a la persona cuando un agente pide permiso, y qué se recuerda de su respuesta. */

interface Order {
  words: string[];
  /** Recibe por una tubería lo que escribe la anterior. */
  piped: boolean;
  /** Un comodín sin comillas puede convertirse en el nombre de un archivo que empiece por un guion, y leerse como una opción. */
  mayAddOptions: boolean;
}

/** Separa una línea en órdenes, cada una con sus palabras. `null` si contiene algo que los intérpretes no leen igual. */
function orders(line: string): Order[] | null {
  const found: Order[] = [];
  let words: string[] = [], word = '', open = false, piped = false, loose = false, mayAddOptions = false;
  const close = () => {
    if (open) words.push(word);
    if (loose && /^[-*?[]/.test(word)) mayAddOptions = true;
    word = ''; open = loose = false;
  };
  const finish = () => { close(); if (words.length) { found.push({ words, piped, mayAddOptions }); piped = false; } words = []; mayAddOptions = false; };
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (char === '"' || char === "'") {
      const end = line.indexOf(char, i + 1), inner = line.slice(i + 1, end);
      // `cmd` no entiende las comillas simples: lo que hay dentro podría ser otra orden, y una doble suelta cambia dónde acaban las demás.
      if (end < 0 || /[\r\n]/.test(inner) || char === "'" && /[;&|"]/.test(inner)) return null;
      word += inner;
      open = true;
      i = end;
    } else if (/[;|&\r\n]/.test(char)) {
      const double = line[i + 1] === char;
      if (char === '&' && !double) return null;
      finish();
      if (char === '|') piped = !double;
      if (double && char !== ';') i++;
    } else if (/\s/.test(char)) close();
    else { word += char; open = true; loose ||= /[*?[]/.test(char); }
  }
  finish();
  return found;
}

/** `root` es la carpeta del agente: sus rutas completas se leen como rutas dentro de ella. */
function parse(command: string, root?: string): Order[] | null {
  if (command.length > 2000) return null;
  let line = command.replace(/\s2>\s?(?:\/dev\/null|\$null|&1)(?=[\s;|]|$)/g, ' ').replace(/\$(?:\?|LASTEXITCODE\b)/g, '0');
  if (root) {
    const drive = /^([a-z]):/i.exec(root)?.[1], parts = root.replace(/^[a-z]:/i, '').split(/[\\/]+/).filter(Boolean).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const home = (drive ? `(?:${drive}:|[\\\\/]${drive})` : '') + parts.map(part => '[\\\\/]' + part).join('');
    // Una ruta con espacios sin comillas, o seguida de otro texto entre comillas, sería otra ruta.
    line = line.replace(new RegExp(`(?<=${/\s/.test(root) ? '' : '^|[\\s=]|'}["'])${home}(?=[\\\\/]|["']?(?:[\\s;|&]|$))`, 'gi'), '.');
  }
  // PowerShell admite comillas y guiones tipográficos. Lo invisible tampoco se da por bueno.
  if (/[$`%^<>(){}@!~\u2010-\u201f\u2028\u2029]|(?![\t\r\n])[\p{Cc}\p{Cf}]/u.test(line) || /(?<![\w.-])\\|\\(?![\w.*-])/.test(line)) return null;
  const list = orders(line);
  return list?.length ? list : null;
}

const readers = new Set(['ls', 'dir', 'pwd', 'cat', 'type', 'head', 'tail', 'wc', 'echo', 'rg', 'grep', 'findstr', 'cut', 'nl', 'basename', 'dirname', 'true',
  'get-childitem', 'gci', 'get-content', 'gc', 'get-location', 'get-item', 'test-path', 'select-string', 'sls', 'select-object', 'measure-object',
  'write-output', 'write-host', 'format-list', 'format-table']);
/** Los que en PowerShell aceptan además sus unidades: `env:` son las variables de entorno y `HKCU:` el registro. */
const drives = /^(?:ls|dir|cat|type|cd|gci|gc|sls|get-childitem|get-content|get-item|test-path|select-string|set-location)$/;
/** Los que en PowerShell toman como ruta cada texto que les llega por la tubería. Un archivo de la copia puede traer escrita una de fuera. */
const takesPaths = /^(?:ls|dir|cd|gci|get-childitem|get-item|test-path|set-location)$/;
/** Una opción de más les hace ejecutar un programa, seguir enlaces, leer una lista o cambiar de carpeta. */
const obeysOptions = /^(?:rg|grep|find|findstr|tail|wc|cd|set-location)$/;
const finders = new Set(['-name', '-iname', '-type', '-maxdepth', '-mindepth', '-path', '-not', '-o', '-a', '-size', '-print']);
/** Opciones con las que un lector ejecuta un programa, sale de la copia por un enlace o no termina nunca. */
const risky = new Map([
  ['rg', /^--(?:pre|hostname-bin|search-zip|follow)|^-[^-]*[zL]/], ['grep', /^--der|^-[^-]*R/], ['tail', /^-[^-]*f|^--[fr]/i],
  // Con una lista leen los archivos que nombre, también los de fuera.
  ['findstr', /^-/], ['wc', /^--f/],
  ...['get-content', 'gc', 'cat', 'type'].map(name => [name, /^-w/i] as const), ...['get-childitem', 'gci', 'ls', 'dir'].map(name => [name, /^-fol/i] as const),
]);

/**
 * Si todos los intérpretes leen la palabra como algo de dentro de la copia: ni una ruta absoluta, ni de otra unidad,
 * ni que suba de carpeta, tampoco pegada a una opción o dentro de una lista.
 */
function inside(word: string): boolean {
  // En bash la barra invertida desaparece y `.\.` acaba siendo `..`: solo vale en una ruta sencilla de Windows.
  if (word.includes('\\')) return /^(?:\.\\)?[\w*][\w.*-]*(?:\\[\w*][\w.*-]*)*$/.test(word);
  return !/(?<![\w.*?\]-])\/|^-[\w-]*\/|^[a-z]:|[=:,]\s*[a-z]:|[a-z]:\/|\.\.(?![\w.])|(?:^|[/=:,])\.[^/]*[*?[]/i.test(word);
}

/** Solo lee, y dentro de la copia. `git` queda fuera porque su configuración, que un agente puede editar, ejecuta programas. */
function reads({ words: [tool, ...args], piped, mayAddOptions }: Order): boolean {
  const name = tool!.toLowerCase().replace(/\.exe$/, '');
  if (!args.every(inside) || piped && takesPaths.test(name) || mayAddOptions && obeysOptions.test(name) || drives.test(name) && args.some(arg => arg.includes(':')) || args.some(arg => risky.get(name)?.test(arg))) return false;
  if (readers.has(name)) return true;
  // Sin carpeta, `cd` va a la del usuario; con `-`, a la anterior.
  if (name === 'cd' || name === 'set-location') return args.length === 1 && /^[^-]/.test(args[0]!);
  if (name === 'find') return args.every(arg => !arg.startsWith('-') || finders.has(arg));
  // `yarn`, `pnpm` o `cargo` no están: hasta para decir su versión cargan el programa que nombre un archivo del proyecto.
  return /^(?:node|npm|npx|python|python3|py|git|java)$/.test(name) && args.length === 1 && /^--?version$|^-v$/i.test(args[0]!);
}

/** La herramienta de desarrollo conocida que se usa, sin sus opciones. Instalar, publicar, descargar o salir de la copia nunca se resume. */
function tool([first = '', ...args]: string[]): string | undefined {
  if (!args.every(inside)) return;
  const [sub = '', name = ''] = args;
  const plain = (word: string) => /^[\w@][\w@./:-]*$/.test(word);
  const known = first.toLowerCase().replace(/\.(?:exe|cmd)$/, '');
  if (/^(?:tsc|eslint|prettier|vitest|jest|mocha|pytest|ruff|mypy)$/.test(known)) return known;
  if (known === 'node' && sub === '--test') return 'node --test';
  if (/^(?:python|python3|py)$/.test(known) && sub === '-m' && plain(name)) return name === 'pip' ? undefined : `${known} -m ${name}`;
  if (/^(?:npm|pnpm|yarn|bun)$/.test(known) && /^(?:run|exec|x)$/.test(sub)) return plain(name) ? `${known} ${sub} ${name}` : undefined;
  if (known === 'npx' ? plain(sub) : known === 'git' ? /^(?:status|diff|log|show|add|commit)$/.test(sub)
    : /^(?:npm|pnpm|yarn|bun|cargo|go|dotnet|make|gradle|mvn|flutter|dart|composer|deno)$/.test(known) && /^(?:test|t|build|check|clippy|fmt|format|vet|lint|analyze)$/.test(sub)) return `${known} ${sub}`;
}

/** Buscar vale para cualquier búsqueda; abrir una página, solo para su sitio: una dirección puede llevar datos a quien la recibe. */
const searching = 'web search';
function webTool(title: string): string | undefined {
  // Solo Claude Code dice que busca, y ARCONTE lo escribe entre comillas. Codex pide el sitio sin más.
  if (/^«[^»]*»$/.test(title)) return searching;
  const host = /^https?:\/\/\S+$/i.test(title) ? URL.parse(title)?.host : /^[\w-]+(?:\.[\w-]+)+(?::\d+)?$/.exec(title)?.[0];
  return host ? 'web ' + host.toLowerCase() : undefined;
}
/** Cómo se le dice a la persona. */
export const coverName = (cover: string) => cover === searching ? 'buscar en internet' : cover.startsWith('web ') ? `consultar ${cover.slice(4)}` : cover;

/**
 * Lo que la persona tiene que haber permitido para no volver a preguntarle: en herramientas de desarrollo conocidas,
 * `tool` con su nombre y su suborden; en lo demás, esa petición exacta. Vacío si solo lee dentro de la copia.
 */
export function permissionKeys(action: LiveAction, title: string, root?: string): string[] {
  const exact = [`${action}: ${title}`];
  if (action === 'web') { const web = webTool(title); return web ? ['tool ' + web] : exact; }
  if (action !== 'command') return exact;
  const list = parse(title, root);
  if (!list) {
    // Una sola orden, aunque lleve signos que algún intérprete lee a su manera. Las comillas se quitan antes de mirar las rutas,
    // porque `"."."` acaba siendo `..`, y `~` al empezar una palabra es la carpeta de la persona.
    const bare = title.trim().replace(/["']/g, '');
    const alone = /[;&|<>`$%^(){}\u2010-\u201f\u2028\u2029]|(?![\t ])[\p{Cc}\p{Cf}]|(?:^|[\s=:,])~/u.test(bare) ? undefined : tool(bare.split(/\s+/));
    return alone ? ['tool ' + alone] : exact;
  }
  const keys = list.filter(order => !reads(order)).map(order => tool(order.words));
  // Una orden desconocida puede depender de las que la acompañan: se recuerda la línea entera.
  return keys.includes(undefined) ? exact : [...new Set(keys)].map(key => 'tool ' + key);
}
