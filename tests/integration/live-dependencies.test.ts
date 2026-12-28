import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { provideDependencies, releaseDependencies } from '../../packages/core/src/live-dependencies.ts';

function put(root: string, files: Record<string, string | Buffer>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

const access = (from: string, to: string) => { mkdirSync(dirname(from), { recursive: true }); symlinkSync(to, from, 'junction'); };

/** Un monorepo con un paquete propio enlazado en `node_modules`, como lo deja `npm install`. */
function monorepo(t: TestContext) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'arconte-deps-')));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const project = join(base, 'proyecto'), copy = join(base, 'datos', 'copia', 'proyecto'), scratch = join(base, 'datos', 'copia');
  const sources = {
    'uso.mjs': "import suma from 'suma'; import propio from '@mio/propio'; import dos from '@otro/dos'; console.log(suma(2, 3), propio, dos);",
    'paquetes/propio/package.json': '{"name":"@mio/propio","type":"module","exports":"./index.js"}',
    'paquetes/propio/index.js': "export default 'original';",
  };
  put(project, sources);
  put(copy, { ...sources, 'paquetes/propio/index.js': "export default 'de la copia';" });
  put(project, {
    'node_modules/suma/package.json': '{"name":"suma","type":"module","exports":"./index.js"}',
    'node_modules/suma/index.js': 'export default (a, b) => a + b;',
    'node_modules/@otro/dos/package.json': '{"name":"@otro/dos","type":"module","exports":"./index.js"}',
    'node_modules/@otro/dos/index.js': 'export default 2;',
    'node_modules/.bin/suma.cmd': `@SET NODE_PATH=${project}\\node_modules\\.pnpm\\node_modules`, 'node_modules/.package-lock.json': '{}', 'node_modules/.cache/x': 'caché',
    'node_modules/.prisma/client/index.js': 'cliente',
    'node_modules/.modules.yaml': JSON.stringify({ virtualStoreDir: join(project, 'node_modules', '.pnpm') }),
    'node_modules/.pnpm-workspace-state-v1.json': JSON.stringify({ projects: { [project]: {}, [join(project, 'paquetes', 'propio')]: {} } }),
    'paquetes/propio/node_modules/interno/index.js': '1',
  });
  access(join(project, 'node_modules/@mio/propio'), join(project, 'paquetes/propio'));
  const use = () => execFileSync(process.execPath, ['uso.mjs'], { cwd: copy, encoding: 'utf8' }).trim();
  return { project, copy, scratch, use };
}

for (const [name, options] of [
  ['archivos propios', {}],
  ['accesos por paquete, si no caben', { room: 0 }],
] as const) {
  test(`las dependencias llegan a la copia y borrarlas ahí no toca las de la persona: ${name}`, async t => {
    const { project, copy, scratch, use } = monorepo(t);
    const result = await provideDependencies({ projectRoot: project, copyRoot: copy, scratch, ...options });
    assert.deepEqual(result, { provided: ['node_modules', 'paquetes/propio/node_modules'], missing: [] });
    assert.equal(use(), '5 de la copia 2', 'El paquete propio es el de la copia, no el original.');
    assert.equal(lstatSync(join(copy, 'node_modules')).isSymbolicLink(), false);
    assert.equal(existsSync(join(copy, 'node_modules/.cache')), false);
    // Con las rutas del original, `pnpm test` borraría y reinstalaría todo antes de empezar.
    const state = (name: string) => JSON.parse(readFileSync(join(copy, 'node_modules', name), 'utf8')) as { virtualStoreDir: string; projects: object };
    assert.equal(state('.modules.yaml').virtualStoreDir, join(copy, 'node_modules', '.pnpm'));
    assert.deepEqual(Object.keys(state('.pnpm-workspace-state-v1.json').projects), [copy, join(copy, 'paquetes', 'propio')]);
    // Lo que generan las herramientas es siempre de la copia: `prisma generate` y `npm` lo reescriben en el sitio.
    put(copy, { 'node_modules/.prisma/client/index.js': 'otro', 'node_modules/.package-lock.json': '{"otro":1}', 'node_modules/.bin/otra.cmd': '' });
    assert.deepEqual(['node_modules/.prisma/client/index.js', 'node_modules/.package-lock.json'].map(path => readFileSync(join(project, path), 'utf8')), ['cliente', '{}']);
    if (!('room' in options)) {
      assert.equal(readFileSync(join(copy, 'node_modules/.bin/suma.cmd'), 'utf8'), `@SET NODE_PATH=${copy}\\node_modules\\.pnpm\\node_modules`);
      put(copy, { 'node_modules/suma/index.js': 'cambiado en el sitio' });
      assert.equal(readFileSync(join(project, 'node_modules/suma/index.js'), 'utf8'), 'export default (a, b) => a + b;');
    }

    // Lo que haría un `npm ci` del agente: vaciar y volver a escribir.
    rmSync(join(copy, 'node_modules'), { recursive: true });
    put(copy, { 'node_modules/suma/index.js': 'otra versión' });
    assert.equal(readFileSync(join(project, 'node_modules/suma/index.js'), 'utf8'), 'export default (a, b) => a + b;');
    assert.equal(readFileSync(join(project, 'node_modules/@otro/dos/index.js'), 'utf8'), 'export default 2;');
    assert.equal(readFileSync(join(project, 'paquetes/propio/index.js'), 'utf8'), "export default 'original';");
  });
}

/** A dónde llevan los accesos de una carpeta, también siguiéndolos. */
function reach(folder: string, seen = new Set<string>()): string[] {
  const real = realpathSync.native(folder);
  if (seen.has(real)) return [];
  seen.add(real);
  return readdirSync(folder).flatMap(name => {
    const path = join(folder, name), item = lstatSync(path);
    if (item.isSymbolicLink()) return existsSync(path) ? [realpathSync.native(path), ...reach(path, seen)] : [readlinkSync(path)];
    return item.isDirectory() ? reach(path, seen) : [];
  });
}

/** Lo que se alcanza desde las dependencias de la copia sin ser suyo. Con `project`, tampoco son ajenas las dependencias de la persona. */
const reached = (copy: string, project?: string) => reach(join(copy, 'node_modules')).filter(path => relative(copy, path).startsWith('..') &&
  !(project && /^(?!\.\.)(?:.*[\\/])?node_modules[\\/]/.test(relative(project, path))));

/** Un proyecto con paquetes enlazados desde otras carpetas, unos de verdad y otros que llevan a donde no deben. */
function linked(t: TestContext) {
  const place = monorepo(t), { project } = place, base = dirname(project), others = join(base, 'otros');
  put(others, {
    'compartido/package.json': '{"name":"@mio/compartido","type":"module","exports":"./index.js"}', 'compartido/index.js': "import vecino from 'vecino'; export default 'compartido y ' + vecino;",
    'compartido/.env': 'CLAVE=1', 'compartido/.git/config': '[core]',
    'vecino/package.json': '{"name":"vecino","type":"module","exports":"./index.js"}', 'vecino/index.js': "export default 'vecino';",
    'privado/clave.txt': 'secreto', 'con-otro-nombre/package.json': '{"name":"mis-cuentas"}', 'con-otro-nombre/cuentas.txt': 'secreto',
  });
  access(join(project, 'node_modules/@mio/compartido'), join(others, 'compartido'));
  // Dos paquetes que se enlazan entre sí.
  access(join(others, 'compartido/node_modules/vecino'), join(others, 'vecino'));
  access(join(others, 'vecino/node_modules/@mio/compartido'), join(others, 'compartido'));
  access(join(project, 'node_modules/ajeno'), join(others, 'privado'));
  access(join(project, 'node_modules/disfraz'), join(others, 'con-otro-nombre'));
  access(join(project, 'node_modules/suma/dentro'), join(others, 'privado'));
  access(join(project, 'node_modules/roto'), join(others, 'no-existe'));
  // Una carpeta del proyecto que la copia no tiene, como las que ignora `.gitignore`.
  put(project, { 'generado/index.js': '' });
  access(join(project, 'node_modules/generado'), join(project, 'generado'));
  return { ...place, base, others };
}

test('ningún acceso de la copia sale del proyecto; un paquete enlazado desde otra carpeta llega con archivos propios y sin sus llaves', async t => {
  const { project, copy, scratch, others, use } = linked(t);
  const result = await provideDependencies({ projectRoot: project, copyRoot: copy, scratch });
  assert.deepEqual([...result.missing].sort(), ['node_modules/ajeno', 'node_modules/disfraz', 'node_modules/generado', 'node_modules/suma/dentro']);
  assert.equal(use(), '5 de la copia 2');
  put(copy, { 'enlazado.mjs': "import compartido from '@mio/compartido'; console.log(compartido);" });
  assert.equal(execFileSync(process.execPath, ['enlazado.mjs'], { cwd: copy, encoding: 'utf8' }).trim(), 'compartido y vecino');
  assert.deepEqual(reached(copy), []);
  assert.deepEqual(['.env', '.git'].filter(name => existsSync(join(copy, 'node_modules/@mio/compartido', name))), []);
  put(copy, { 'node_modules/@mio/compartido/index.js': 'cambiado' });
  assert.match(readFileSync(join(others, 'compartido/index.js'), 'utf8'), /compartido y/);
});

test('si las dependencias no caben, tampoco se llega a otra carpeta a través de los paquetes de la persona', async t => {
  const { project, copy, scratch, others, use } = linked(t);
  rmSync(join(project, 'node_modules/suma/dentro'));
  put(project, { 'node_modules/@otro/tres/index.js': '', 'node_modules/@otro/cuatro/index.js': '' });
  access(join(project, 'node_modules/@otro/tres/dentro'), join(others, 'privado'));
  // Al original se llegaría con sus archivos privados, que la copia no lleva.
  access(join(project, 'node_modules/@otro/cuatro/dentro'), join(project, 'paquetes/propio'));
  const result = await provideDependencies({ projectRoot: project, copyRoot: copy, scratch, room: 0 });
  assert.deepEqual([...result.missing].sort(), ['node_modules/@mio/compartido', 'node_modules/@otro/cuatro', 'node_modules/@otro/tres', 'node_modules/ajeno', 'node_modules/disfraz', 'node_modules/generado']);
  assert.equal(use(), '5 de la copia 2');
  assert.deepEqual(reached(copy, project), []);
});

test('si no caben los paquetes de un almacén propio del proyecto, como el de pnpm, cada uno es un acceso', async t => {
  const { project, copy, scratch, use } = monorepo(t), stored = join(project, 'node_modules/.pnpm');
  cpSync(join(project, 'node_modules/suma'), join(stored, 'suma@1.0.0/node_modules/suma'), { recursive: true });
  rmSync(join(project, 'node_modules/suma'), { recursive: true });
  access(join(project, 'node_modules/suma'), join(stored, 'suma@1.0.0/node_modules/suma'));
  access(join(stored, 'node_modules/suma'), join(stored, 'suma@1.0.0/node_modules/suma'));
  access(join(stored, 'node_modules/@mio/propio'), join(project, 'paquetes/propio'));
  put(stored, { 'lock.yaml': 'original' });
  assert.deepEqual((await provideDependencies({ projectRoot: project, copyRoot: copy, scratch, room: 0 })).missing, []);
  assert.equal(use(), '5 de la copia 2');
  assert.deepEqual(reached(copy, project), []);
  assert.equal(lstatSync(join(copy, 'node_modules/.pnpm/suma@1.0.0')).isSymbolicLink(), true, 'Lo que pesa no se copia.');
  put(copy, { 'node_modules/.pnpm/lock.yaml': 'otro' });
  rmSync(join(copy, 'node_modules'), { recursive: true });
  assert.deepEqual(['lock.yaml', 'suma@1.0.0/node_modules/suma/index.js'].map(path => readFileSync(join(stored, path), 'utf8')), ['original', 'export default (a, b) => a + b;']);
});

test('un paquete enlazado que no cabe se dice y las demás dependencias llegan igual', async t => {
  const { project, copy, scratch, others, use } = linked(t);
  put(others, { 'compartido/datos.bin': Buffer.alloc(300_000) });
  const result = await provideDependencies({ projectRoot: project, copyRoot: copy, scratch, room: 200_000 });
  assert.deepEqual([...result.missing].sort(), ['node_modules/@mio/compartido', 'node_modules/ajeno', 'node_modules/disfraz', 'node_modules/generado', 'node_modules/suma/dentro']);
  assert.equal(use(), '5 de la copia 2');
  assert.equal(existsSync(join(copy, 'node_modules/@mio/compartido')), false);
  assert.equal(lstatSync(join(copy, 'node_modules/suma')).isSymbolicLink(), false);
});

test('los paquetes del almacén común de pnpm llegan con lo que usa cada uno, y el almacén no se toca', async t => {
  const { project, copy, scratch, use } = monorepo(t);
  // Con `enableGlobalVirtualStore`, cada paquete vive fuera del proyecto y tiene al lado los accesos a lo que usa.
  const stored = (name: string, path = name) => join(dirname(project), 'almacén/links', name.startsWith('@') ? name : '@/' + name, '1.0.0/0a1b/node_modules', path);
  for (const [name, uses] of [['tres', 'cuatro'], ['cuatro', '@letra/cinco'], ['@letra/cinco', 'tres']] as const) {
    put(stored(name), {
      'package.json': `{"name":"${name}","type":"module","exports":"./index.js"}`,
      'index.js': `import { cadena as sigue } from '${uses}'; export const cadena = pasos => pasos ? '${name} ' + sigue(pasos - 1) : 'fin';`,
    });
    access(stored(name, uses), stored(uses));
  }
  // Un paquete instalado llega entero, también con los certificados que usa.
  put(stored('tres'), { 'raices.pem': 'certificado público' });
  access(join(project, 'node_modules/tres'), stored('tres'));
  put(copy, { 'cadena.mjs': "import { cadena } from 'tres'; console.log(cadena(4));" });
  const chain = () => execFileSync(process.execPath, ['cadena.mjs'], { cwd: copy, encoding: 'utf8' }).trim();

  assert.deepEqual(await provideDependencies({ projectRoot: project, copyRoot: copy, scratch }), { provided: ['node_modules', 'paquetes/propio/node_modules'], missing: [] });
  assert.deepEqual([use(), chain()], ['5 de la copia 2', 'tres cuatro @letra/cinco tres fin']);
  assert.deepEqual(reached(copy), []);
  assert.ok(existsSync(join(copy, 'node_modules/tres/raices.pem')));
  const original = readFileSync(join(stored('tres'), 'index.js'), 'utf8');
  put(copy, { 'node_modules/tres/index.js': 'cambiado' });
  assert.equal(readFileSync(join(stored('tres'), 'index.js'), 'utf8'), original);

  // Uno que no cabe se dice, y los demás llegan.
  rmSync(join(copy, 'node_modules'), { recursive: true });
  put(stored('cuatro'), { 'datos.bin': Buffer.alloc(300_000) });
  const tight = await provideDependencies({ projectRoot: project, copyRoot: copy, scratch, room: 200_000 });
  assert.deepEqual([tight.missing.length, /cuatro$/.test(tight.missing[0]!)], [1, true]);
  assert.equal(use(), '5 de la copia 2');
  assert.equal(readFileSync(join(copy, 'node_modules/tres/index.js'), 'utf8'), original);
});

test('`node_modules` puede ser un acceso a las dependencias de otra carpeta, pero no a cualquier carpeta', async t => {
  const { project, copy, scratch, use, base, others } = linked(t);
  // Dos árboles de trabajo del mismo repositorio que comparten las dependencias.
  const second = join(base, 'segundo');
  put(second, { 'uso.mjs': '', 'paquetes/propio/index.js': '' });
  access(join(second, 'node_modules'), join(project, 'node_modules'));
  const give = () => provideDependencies({ projectRoot: second, copyRoot: copy, scratch });
  assert.deepEqual((await give()).provided, ['node_modules']);
  assert.equal(use(), '5 de la copia 2', 'El paquete propio es el de la copia, no el del otro árbol.');
  assert.deepEqual(reached(copy), []);

  const again = async (to: string) => {
    rmSync(join(copy, 'node_modules'), { recursive: true, force: true });
    rmSync(join(second, 'node_modules'));
    access(join(second, 'node_modules'), to);
    return give();
  };
  assert.deepEqual(await again(join(others, 'privado')), { provided: [], missing: ['node_modules'] });
  assert.equal(existsSync(join(copy, 'node_modules')), false);
  // Con otro nombre, pero con lo que deja un instalador. Puede ser además la carpeta de otro proyecto, con sus llaves.
  put(base, { 'fuera/.package-lock.json': '{}', 'fuera/suma/index.js': '1', 'fuera/.env': 'CLAVE=1', 'fuera/ajustes/.env.local': 'CLAVE=2', 'fuera/.git/config': '' });
  access(join(base, 'fuera/otra'), join(base, 'fuera/suma'));
  assert.deepEqual(await again(join(base, 'fuera')), { provided: ['node_modules'], missing: [] });
  assert.equal(realpathSync.native(join(copy, 'node_modules/otra')), join(copy, 'node_modules/suma'));
  assert.deepEqual(['.env', 'ajustes/.env.local', '.git/config'].filter(path => existsSync(join(copy, 'node_modules', path))), []);
  // Los accesos llevarían a esas llaves, así que si no caben no se dan.
  rmSync(join(copy, 'node_modules'), { recursive: true });
  assert.deepEqual(await provideDependencies({ projectRoot: second, copyRoot: copy, scratch, room: 0 }), { provided: [], missing: ['node_modules'] });
  assert.equal(existsSync(join(copy, 'node_modules')), false);
});

test('ni los programas que más pesan son los de la persona: cambiar uno en la copia no cambia el suyo', async t => {
  const { project, copy, scratch } = monorepo(t), big = Buffer.alloc(2 * 1024 * 1024, 1), path = 'node_modules/grande/compilador.exe';
  put(project, { [path]: big });
  await provideDependencies({ projectRoot: project, copyRoot: copy, scratch });
  assert.equal(lstatSync(join(copy, path)).nlink, 1);
  // Escribe en el mismo archivo, como hacen las herramientas de edición de los clientes.
  writeFileSync(join(copy, path), 'otro');
  assert.ok(readFileSync(join(project, path)).equals(big));
});

test('una copia sin usar suelta las dependencias que se le dieron y las recibe otra vez; lo que instaló su agente se queda', async t => {
  const { project, copy, scratch, use } = monorepo(t), site = '.venv/Lib/site-packages';
  put(project, { '.venv/pyvenv.cfg': 'home = C:\\Python', [`${site}/uno/__init__.py`]: '', [`${site}/uno-1.dist-info/METADATA`]: '', 'vendor/composer/installed.json': '{}' });
  // La fecha de un archivo avanza a saltos de unos 16 ms: se espera a que un cambio posterior tenga otra.
  const give = async () => { await provideDependencies({ projectRoot: project, copyRoot: copy, scratch }); await delay(50); }, release = () => releaseDependencies({ copyRoot: copy, scratch });
  const there = () => ['node_modules', 'paquetes/propio/node_modules', '.venv', 'vendor'].filter(path => existsSync(join(copy, path)));
  await give();
  // Usarlas no cuenta como cambiarlas.
  assert.equal(use(), '5 de la copia 2');
  put(copy, { 'node_modules/.vite/deps/x.js': '', 'node_modules/.tmp/tsconfig.tsbuildinfo': '', [`${site}/__pycache__/x.pyc`]: '', [`${site}/uno/__pycache__/x.pyc`]: '' });
  await release();
  assert.deepEqual(there(), []);
  assert.equal(existsSync(join(scratch, 'retiradas-0')), false);
  // El paquete propio del monorepo era un acceso: lo que hay detrás sigue ahí, y en la carpeta de la persona no cambia nada.
  assert.equal(readFileSync(join(copy, 'paquetes/propio/index.js'), 'utf8'), "export default 'de la copia';");
  assert.equal(readFileSync(join(project, 'node_modules/suma/index.js'), 'utf8'), 'export default (a, b) => a + b;');
  await give();
  assert.equal(use(), '5 de la copia 2');

  put(copy, { 'node_modules/@otro/nuevo/index.js': '', [`${site}/dos-2.dist-info/METADATA`]: '', 'vendor/composer/installed.json': '{"dos":2}' });
  await release();
  assert.deepEqual(there(), ['node_modules', '.venv', 'vendor']);
  // Un arreglo del agente dentro de un paquete no cambia nada de lo instalado, y también es suyo.
  rmSync(join(copy, 'node_modules'), { recursive: true });
  await give();
  put(copy, { 'node_modules/suma/index.js': 'export default () => 0;' });
  await release();
  assert.equal(readFileSync(join(copy, 'node_modules/suma/index.js'), 'utf8'), 'export default () => 0;');
  // Tampoco si lo sacó de un paquete comprimido, que conserva fechas antiguas.
  rmSync(join(copy, 'node_modules'), { recursive: true });
  await give();
  put(copy, { 'node_modules/suma/extra.js': '' });
  utimesSync(join(copy, 'node_modules/suma/extra.js'), new Date('1985-10-26'), new Date('1985-10-26'));
  await release();
  assert.ok(existsSync(join(copy, 'node_modules/suma/extra.js')));
  // Actualizar un paquete no cambia los nombres, pero sí la lista de lo instalado.
  rmSync(join(copy, 'node_modules'), { recursive: true });
  await give();
  put(copy, { 'node_modules/.package-lock.json': '{}' });
  await release();
  assert.ok(existsSync(join(copy, 'node_modules')));
  // Las que no dio ARCONTE no se tocan, y un acceso puesto en su lugar tampoco se sigue.
  rmSync(join(copy, 'node_modules'), { recursive: true });
  symlinkSync(join(project, 'node_modules'), join(copy, 'node_modules'), 'junction');
  await release();
  assert.ok(existsSync(join(copy, 'node_modules')) && existsSync(join(project, 'node_modules/suma/index.js')));
});

test('un entorno de Python trabaja con la copia, y sus programas no instalan en el de la persona', async t => {
  const { project, copy, scratch } = monorepo(t), site = '.venv/Lib/site-packages';
  put(project, {
    '.venv/pyvenv.cfg': 'home = C:\\Python', '.venv/Scripts/python.exe': 'MZ', '.venv/Scripts/ruff.exe': 'MZ',
    '.venv/Scripts/pip.exe': `MZ#!${project}\\.venv\\Scripts\\python.exe\nPK`,
    // Una terminal puede haber escrito la unidad en minúscula.
    '.venv/Scripts/pip3.exe': `MZ#!${project[0]!.toLowerCase() + project.slice(1)}\\.venv\\Scripts\\python.exe\nPK`, '.venv/Scripts/activate': `VIRTUAL_ENV='${project}\\.venv'\n`,
    [`${site}/pip-1.dist-info/entry_points.txt`]: '[console_scripts]\npip = pip._internal.cli.main:main\n\n[otra]\nno = no:no\n',
    [`${site}/__editable__.mio.pth`]: `${project}\\src\n${project}-otro\\src\n`,
    [`${site}/__editable___mio_finder.py`]: `MAPPING = {'mio': '${project.replaceAll('\\', '\\\\')}\\\\mio'}`,
  });
  assert.deepEqual((await provideDependencies({ projectRoot: project, copyRoot: copy, scratch })).missing, []);
  const read = (path: string) => readFileSync(join(copy, path), 'utf8');
  assert.deepEqual(readdirSync(join(copy, '.venv/Scripts')).sort(), ['activate', 'pip', 'pip.cmd', 'python.exe', 'ruff.exe']);
  assert.match(read('.venv/Scripts/pip.cmd'), /^@"%~dp0python\.exe" -c "import sys; from pip\._internal\.cli\.main import main; [^"]+" %\*\r\n$/);
  assert.equal(read('.venv/Scripts/activate'), `VIRTUAL_ENV='${copy}\\.venv'\n`);
  assert.equal(read(`${site}/__editable__.mio.pth`), `${copy}\\src\n${project}-otro\\src\n`);
  assert.equal(read(`${site}/__editable___mio_finder.py`), `MAPPING = {'mio': '${copy.replaceAll('\\', '\\\\')}\\\\mio'}`);
});

test('un entorno de Python puede vivir en otra carpeta: llega con los certificados de sus paquetes y sin las llaves de esa carpeta', async t => {
  const { project, copy, scratch } = monorepo(t), other = join(dirname(project), 'entornos', 'mio');
  put(other, { 'pyvenv.cfg': 'home = C:\\Python', 'Lib/site-packages/certifi/cacert.pem': 'certificado público', '.env': 'CLAVE=1', 'src/id_rsa': 'CLAVE=2' });
  access(join(project, '.venv'), other);
  const { provided } = await provideDependencies({ projectRoot: project, copyRoot: copy, scratch });
  assert.ok(provided.includes('.venv'));
  assert.deepEqual(['Lib/site-packages/certifi/cacert.pem', '.env', 'src/id_rsa'].map(path => existsSync(join(copy, '.venv', path))), [true, false, false]);
});

test('un entorno de Python que no cabe se dice, y cancelar no deja restos', async t => {
  const { project, copy, scratch } = monorepo(t);
  put(project, { '.venv/pyvenv.cfg': 'home = x' });
  const result = await provideDependencies({ projectRoot: project, copyRoot: copy, scratch, room: 0 });
  assert.deepEqual(result.missing, ['.venv']);
  rmSync(join(copy, 'node_modules'), { recursive: true });
  let steps = 0;
  const signal = { get aborted() { return steps > 12; }, throwIfAborted() { if (++steps > 12) throw new Error('Cancelado.'); } } as AbortSignal;
  const stopped = await provideDependencies({ projectRoot: project, copyRoot: copy, scratch, signal });
  assert.deepEqual(stopped, { provided: [], missing: [] });
  assert.equal(existsSync(join(copy, 'node_modules')), false);
  assert.equal(existsSync(join(scratch, 'dependencias-0')), false);
});
