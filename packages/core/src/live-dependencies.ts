import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rename, statfs, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pool, removeTree } from './live-copies.ts';
import { isPrivateLivePath } from './live-paths.ts';

/**
 * Da a la copia de un agente las dependencias ya instaladas en la carpeta de la persona, sin volver a descargarlas.
 *
 * Son archivos propios: lo que el agente instale, genere o corrija ahí no cambia los de la persona. Los enlaces duros
 * ahorrarían disco, pero son el mismo archivo: editarlo en la copia cambiaría un programa que la persona ejecuta.
 * Si no caben, cada paquete de Node es un acceso al de la persona, y cambiarlo se pregunta como lo de cualquier otra carpeta.
 *
 * Ningún acceso de la copia lleva a otra carpeta de la persona: lo que se lee dentro de la copia no se pregunta.
 */

const kinds = ['node_modules', '.venv', 'venv', 'vendor'] as const;
/** Cachés que las herramientas vuelven a crear solas. */
const caches = new Set(['.cache', '.tmp', '.vite', '.vite-temp', '.vitest', '__pycache__']);
/** Lo que deja un instalador en lo suyo. */
const traces = new Set(['.package-lock.json', '.yarn-integrity', '.modules.yaml', '.bin', 'pyvenv.cfg', 'autoload.php', 'modules.txt']);
/** Carpetas que solo agrupan paquetes: las de un ámbito y los almacenes de pnpm, Bun, Yarn, npm y Deno, con una por versión. */
const groups = /^(?:@[^\\/]+|\.(?:pnpm|bun|store|deno)(?:[\\/]node_modules(?:[\\/]@[^\\/]+)?)?)$/;
/** Lo que hay dentro lo puso un instalador y llega entero: un paquete puede necesitar sus certificados. */
const packaged = /[\\/](?:node_modules|site-packages)[\\/]/i;
/** Guardan la ruta de su carpeta. Sin corregirla, la copia usaría las dependencias o el código de la persona, o pnpm lo reinstalaría todo. */
const placed = /[\\/](?:activate(?:\.\w+)?|__editable__[^\\/]*\.py|[^\\/]+\.(?:pth|egg-link)|\.modules\.yaml|\.pnpm-workspace-state[^\\/]*\.json|\.bin[\\/][^\\/]+)$/i;
const folderLimit = 5000, readable = 1024 * 1024;
/** Lo deja ARCONTE en las dependencias que da, con lo que había instalado al darlas. */
const mark = '.arconte';

export interface DependenciesOptions {
  projectRoot: string;
  copyRoot: string;
  /** Carpeta de paso en el mismo disco que la copia y fuera de ella. */
  scratch: string;
  signal?: AbortSignal;
  /** Lo que se puede copiar, en bytes. Si no se indica, una vigésima parte de lo que quede libre en el disco. */
  room?: number;
}

export interface DependenciesResult {
  /** Rutas relativas que la copia ya puede usar. */
  provided: string[];
  /** Existen en la carpeta de la persona y no se pudieron dar a la copia: enteras, o los paquetes sueltos que falten. */
  missing: string[];
}

const isFolder = (path: string) => lstat(path).then(item => item.isDirectory() || item.isSymbolicLink(), () => false);

/** Carpetas de la copia que podrían tener dependencias propias, como los paquetes de un monorepo. */
async function foldersOf(root: string): Promise<string[]> {
  const found = [''];
  for (let i = 0; i < found.length && found.length < folderLimit; i++) {
    const entries = await readdir(join(root, found[i]!), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) if (entry.isDirectory() && entry.name !== '.git' && !kinds.includes(entry.name as never)) found.push(join(found[i]!, entry.name));
  }
  return found;
}

function within(root: string, path: string): string | null {
  const rel = relative(root, path);
  return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) ? null : rel;
}

/** Cambia una carpeta por otra en un texto, la escriba como la escriba: `C:\a`, `C:\\a`, `C:/a` o `/c/a`. */
function moved(text: string, from: string, to: string): string {
  for (const write of [
    (path: string) => path, (path: string) => path.replaceAll('\\', '\\\\'), (path: string) => path.replaceAll('\\', '/'),
    (path: string) => path.replace(/^([a-z]):/i, (_, drive: string) => '/' + drive.toLowerCase()).replaceAll('\\', '/'),
  ]) {
    text = text.replace(new RegExp(write(from).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&') + '(?=[\\\\/\'":;\\s)]|$)', 'gi'), () => write(to));
  }
  return text;
}

/**
 * Los programas de un entorno de Python llevan dentro la ruta del original y no se dejan cambiar: `pip` instalaría en el
 * de la persona. En la copia se abren con su propio Python.
 */
async function pythonPrograms(folder: string) {
  const packages = join(folder, 'Lib', 'site-packages'), scripts = join(folder, 'Scripts');
  for (const name of await readdir(packages).catch(() => [])) {
    if (!name.endsWith('.dist-info')) continue;
    const entries = await readFile(join(packages, name, 'entry_points.txt'), 'utf8').catch(() => '');
    for (const section of entries.split(/^(?=\[)/m)) {
      if (!/^\[(?:console|gui)_scripts\]/.test(section)) continue;
      for (const [, program, module, call] of section.matchAll(/^\s*([\w.-]+)\s*=\s*([\w.]+)\s*:\s*([\w.]+)/gm)) {
        const run = `import sys; from ${module} import ${call!.split('.')[0]}; sys.argv[0] = '${program}'; sys.exit(${call}())`;
        await writeFile(join(scripts, program + '.cmd'), `@"%~dp0python.exe" -c "${run}" %*\r\n`);
        await writeFile(join(scripts, program!), `#!/bin/sh\nexec "$(dirname "$0")/python.exe" -c "${run}" "$@"\n`);
      }
    }
  }
}

/** Qué hay instalado. Cambia al instalar, actualizar o quitar algo; no al usarlo ni al crear cachés. */
async function installed(folder: string): Promise<string> {
  const list = async (at: string): Promise<string[]> => (await Promise.all((await readdir(join(folder, at), { withFileTypes: true }).catch(() => [])).map(async entry => {
    if (caches.has(entry.name) || entry.name === mark) return [];
    const path = join(at, entry.name);
    // `.package-lock.json` y los que lo imitan cambian de fecha con cada instalación.
    if (entry.isFile()) return [`${path} ${(await lstat(join(folder, path))).mtimeMs}`];
    return [path, ...(at || !/^(?:@.*|composer)$/.test(entry.name) ? [] : await list(path))];
  }))).flat();
  // En un entorno de Python basta con los nombres: cada paquete lleva su versión en el suyo.
  const packages = (await readdir(join(folder, 'Lib', 'site-packages')).catch(() => [])).filter(name => !caches.has(name));
  return createHash('sha256').update([...await list(''), ...packages].sort().join('\n')).digest('hex');
}

/** Si se cambió o se añadió algún archivo después de `since`, aunque diga tener otra fecha, como los que salen de un paquete comprimido. */
async function newer(folder: string, since: number): Promise<boolean> {
  for (const name of await readdir(folder)) {
    if (caches.has(name) || name === mark) continue;
    const path = join(folder, name), item = await lstat(path);
    if (item.isDirectory() ? await newer(path, since) : item.isFile() && item.ctimeMs > since) return true;
  }
  return false;
}

const isNamed = (folder: string, kind: string) => basename(folder).toLowerCase() === kind;
/** `node_modules` puede ser un acceso al de otro árbol de trabajo. Con otro nombre y sin rastro de un instalador, sería cualquier carpeta. */
const isInstalled = async (folder: string, kind: string) => isNamed(folder, kind) || (await readdir(folder)).some(name => traces.has(name));

const packageName = (folder: string): Promise<unknown> => readFile(join(folder, 'package.json'), 'utf8').then(text => (JSON.parse(text) as { name?: unknown }).name).catch(() => undefined);

class NoRoom extends Error {}
interface Job { source: string; target: string; size: number }
/** Un acceso que sale del proyecto: su sitio en las dependencias y la carpeta que hay detrás. */
interface Exit { path: string; real: string }
/** Un acceso de la copia y a dónde lleva. */
interface Access { path: string; home: string }

export async function provideDependencies(options: DependenciesOptions): Promise<DependenciesResult> {
  const { copyRoot, scratch, signal } = options;
  const projectRoot = await realpath(options.projectRoot);
  const result: DependenciesResult = { provided: [], missing: [] };
  let room = options.room, step = 0, workplace = '', given: Access[] = [];

  /** Monta en `temporary` las dependencias de `origin`, que acabarán en `target`. En `left`, las que no llegan a la copia. */
  async function assemble(kind: string, origin: string, temporary: string, target: string): Promise<{ left: string[]; accesses: Access[] }> {
    const left: string[] = [];
    let stored = 0, accesses: Access[] = [];
    /** Carpetas de la persona cuyo contenido tiene la copia, y dónde. */
    const homes: [string, string][] = [[projectRoot, copyRoot]];
    // En otro árbol de trabajo, los paquetes propios están al lado de las dependencias, como en la copia.
    if (within(projectRoot, origin) === null) homes.push([origin, target], [dirname(origin), dirname(target)]);

    function homeOf(path: string): string | undefined {
      for (const [root, home] of homes) {
        const inside = within(root, path);
        if (inside !== null) return join(home, inside);
      }
    }

    async function access(path: string, home: string) {
      await symlink(home, join(temporary, path), 'junction');
      accesses.push({ path: join(target, path), home });
    }

    /** Un acceso interno, como el de un paquete del propio monorepo, apunta en la copia a su sitio y no a la carpeta original. */
    async function relink(from: string, path: string): Promise<Exit[]> {
      const real = await realpath(from).catch(() => undefined);
      // Roto también para la persona.
      if (!real) return [];
      const home = homeOf(real);
      if (!home) return [{ path, real }];
      await access(path, home);
      return [];
    }

    async function copyOne({ source, target: place, size }: Job): Promise<void> {
      if (size < readable) {
        if (/[\\/]Scripts[\\/][^\\/]+\.exe$/i.test(source)) {
          const program = (await readFile(source, 'utf8')).toLowerCase();
          // No se copia: `pythonPrograms` pone otro en su lugar.
          if ([projectRoot, origin].some(root => program.includes(root.toLowerCase()))) return;
        } else if (placed.test(source)) {
          const bytes = await readFile(source), encoding = isUtf8(bytes) ? 'utf8' : 'latin1', text = bytes.toString(encoding);
          const mended = moved(moved(text, projectRoot, copyRoot), origin, target);
          if (mended !== text) return writeFile(place, mended, encoding);
        }
      }
      await copyFile(source, place);
    }

    /** Copia `from` en ese sitio de las dependencias. No empieza si pesa más de lo que se puede gastar, salvo `always`. */
    async function copyTree(from: string, path: string, always = false): Promise<Exit[]> {
      const jobs: Job[] = [], exits: Exit[] = [], foreign = !isNamed(origin, kind) || within(origin, from) === null;
      let total = 0;
      async function walk(at: string) {
        signal?.throwIfAborted();
        await mkdir(join(temporary, path, at), { recursive: true });
        for (const name of await readdir(join(from, at))) {
          const part = join(at, name), source = join(from, part);
          // De una carpeta de otro sitio, como la de un paquete enlazado, no llegan ni su historial ni sus llaves.
          if (caches.has(name) || name === mark || foreign && !packaged.test(source) && isPrivateLivePath(part)) continue;
          const item = await lstat(source);
          if (item.isDirectory()) await walk(part);
          else if (item.isSymbolicLink()) exits.push(...await relink(source, join(path, part)));
          else if (item.isFile()) {
            jobs.push({ source, target: join(temporary, path, part), size: item.size });
            total += item.size;
            if (total > room! && !always) throw new NoRoom();
          }
        }
      }
      await walk('');
      room! -= total;
      // Más a la vez no va más rápido, y el resto de ARCONTE esperaría su turno en el disco.
      await pool(jobs, 4, async job => {
        signal?.throwIfAborted();
        await copyOne(job);
      });
      return exits;
    }

    /** Los accesos que hay al lado de un paquete. */
    async function beside(shelf: string, at: string): Promise<Exit[]> {
      const exits: Exit[] = [];
      await mkdir(join(temporary, at), { recursive: true });
      for (const name of await readdir(shelf)) {
        const from = join(shelf, name), path = join(at, name), item = await lstat(from);
        if (item.isSymbolicLink()) exits.push(...await relink(from, path));
        else if (name.startsWith('@') && item.isDirectory()) exits.push(...await beside(from, path));
      }
      return exits;
    }

    /** Lo enlazado desde otra carpeta con `npm link` o `file:../otro` llega con archivos propios. Lo que no sea ese paquete no llega. */
    async function adopt(exits: Exit[]) {
      for (const { path, real } of exits) {
        const name = path.split(/(?:^|[\\/])node_modules[\\/]/).at(-1)!;
        // Una carpeta que contiene la de paso se copiaría dentro de sí misma sin fin.
        if (!homeOf(real) && within(real, workplace) === null && await packageName(real) === name.replaceAll('\\', '/')) {
          // En el almacén común de pnpm, lo que usa un paquete está a su lado: se guarda igual que cuando no es común.
          const shelf = real.slice(0, -name.length - 1), shared = basename(shelf) === 'node_modules';
          const at = join('.pnpm', String(++stored), 'node_modules'), place = shared ? join(at, name) : path;
          homes.push([real, join(target, place)]);
          try {
            await adopt([...await copyTree(real, place), ...shared ? await beside(shelf, at) : []]);
            if (!shared) continue;
          } catch (error) {
            if (!(error instanceof NoRoom)) throw error;
            homes.pop();
            await removeTree(join(temporary, place));
          }
        }
        const home = homeOf(real);
        if (home) await access(path, home);
        else left.push(path);
      }
    }

    /** Si dentro de un paquete de la persona hay un acceso que sale de sus dependencias, aunque sea a otra parte del proyecto. */
    async function leadsOut(folder: string): Promise<boolean> {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        // En OneDrive, todo parece un enlace hasta que se mira de cerca.
        const path = join(folder, entry.name), item = entry.isSymbolicLink() ? await lstat(path) : entry;
        if (item.isDirectory() ? await leadsOut(path) : item.isSymbolicLink() && within(origin, await realpath(path).catch(() => path)) === null) return true;
      }
      return false;
    }

    /** Cada paquete es un acceso: instalar o borrar en la copia retira el acceso y no lo que hay detrás. */
    async function linkPackages(at: string): Promise<Exit[]> {
      signal?.throwIfAborted();
      await mkdir(join(temporary, at));
      const exits: Exit[] = [];
      for (const name of await readdir(join(origin, at))) {
        if (caches.has(name) || name === mark) continue;
        const path = join(at, name), source = join(origin, path), item = await lstat(source);
        if (item.isSymbolicLink()) exits.push(...await relink(source, path));
        else if (item.isFile()) await copyOne({ source, target: join(temporary, path), size: item.size });
        else if (groups.test(path)) exits.push(...await linkPackages(path));
        // `.prisma` o `.bin`: lo que empieza por un punto lo generan las herramientas, que lo reescriben en el sitio.
        else if (!at && name.startsWith('.')) exits.push(...await copyTree(source, path, true));
        else if (item.isDirectory()) {
          if (await leadsOut(source)) exits.push({ path, real: source });
          else await symlink(source, join(temporary, path), 'junction');
        }
      }
      return exits;
    }

    try {
      await adopt(await copyTree(origin, ''));
      if (kind === '.venv' || kind === 'venv') await pythonPrograms(temporary);
      await writeFile(join(temporary, mark), await installed(temporary));
    } catch (error) {
      // Un entorno de Python guarda rutas propias: compartido por acceso, instalar en la copia tocaría el original.
      // Con otro nombre, la carpeta puede tener algo más que paquetes, y los accesos llevarían a ello.
      if (!(error instanceof NoRoom) || kind !== 'node_modules' || !isNamed(origin, kind)) throw error;
      await removeTree(temporary);
      accesses = [];
      left.push(...(await linkPackages('')).map(({ path }) => path));
    }
    return { left, accesses };
  }

  for (const folder of await foldersOf(copyRoot)) {
    for (const kind of kinds) {
      const place = join(folder, kind), named = (path: string) => join(place, path).replaceAll('\\', '/');
      const source = join(projectRoot, place), target = join(copyRoot, place);
      if (!await isFolder(source) || await isFolder(target)) continue;
      const temporary = join(scratch, 'dependencias-' + step++);
      try {
        await mkdir(scratch, { recursive: true });
        await removeTree(temporary);
        workplace ||= await realpath(scratch);
        room ??= await statfs(scratch).then(disk => disk.bavail * disk.bsize / 20);
        const origin = await realpath(source);
        if (!await isInstalled(origin, kind)) { result.missing.push(named('')); continue; }
        const { left, accesses } = await assemble(kind, origin, temporary, target);
        signal?.throwIfAborted();
        // Aparece completa o no aparece: a medias, una prueba fallaría sin motivo.
        await rename(temporary, target);
        result.provided.push(named(''));
        result.missing.push(...left.map(named));
        given = given.concat(accesses);
      } catch {
        await removeTree(temporary).catch(() => {});
        if (signal?.aborted) return result;
        result.missing.push(named(''));
      }
    }
  }
  // Un acceso puede llevar a una carpeta del proyecto que la copia no tiene, como las que ignora `.gitignore`.
  const absent = await Promise.all(given.map(async ({ path, home }) => await isFolder(home) ? [] : [relative(copyRoot, path).replaceAll('\\', '/')]));
  result.missing.push(...absent.flat());
  return result;
}

/**
 * Quita de una copia que nadie usa las dependencias que dio ARCONTE y siguen como se dieron: `provideDependencies` las
 * vuelve a poner. Lo que instaló o cambió el agente se queda.
 */
export async function releaseDependencies({ copyRoot, scratch }: Pick<DependenciesOptions, 'copyRoot' | 'scratch'>): Promise<void> {
  let step = 0;
  for (const folder of await foldersOf(copyRoot)) {
    for (const kind of kinds) {
      const place = join(copyRoot, folder, kind);
      if (!await lstat(place).then(item => item.isDirectory(), () => false)) continue;
      const given = await readFile(join(place, mark), 'utf8').catch(() => '');
      if (!given || given !== await installed(place) || await newer(place, (await lstat(join(place, mark))).ctimeMs)) continue;
      // Desaparece entera o no desaparece: a medias, la copia parecería tenerlas.
      const temporary = join(scratch, 'retiradas-' + step++);
      await mkdir(scratch, { recursive: true });
      await removeTree(temporary);
      await rename(place, temporary);
      await removeTree(temporary);
    }
  }
}
