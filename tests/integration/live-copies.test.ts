import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import {
  chmodSync, closeSync, constants, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, watch, writeFileSync,
} from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileGit } from '../../packages/core/src/project-git.ts';
import { keepLineEndings, LiveCopies, LiveCopiesError, pool, removeTree, type LiveCopyLimits, type LivePlan, type LiveReady } from '../../packages/core/src/live-copies.ts';

type Files = Record<string, string | Buffer>;

function put(root: string, files: Files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

function workspace(t: TestContext, files: Files) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-vivo-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const project = join(base, 'Mi proyecto'), store = join(base, 'datos', 'vivo');
  mkdirSync(project);
  put(project, files);
  return { base, project, store, open: (limits?: Partial<LiveCopyLimits>) => LiveCopies.open({ projectRoot: project, storeRoot: store, limits }) };
}

/** Une hasta el final, como hace la sesión: si la carpeta cambió, se prepara otra vez. */
async function join1(copies: LiveCopies, id: string, author = id): Promise<LivePlan['kind']> {
  for (let i = 0; i < 5; i++) {
    const plan = await copies.plan(id, author);
    if (plan.kind !== 'ready') return plan.kind;
    if (await copies.apply(id, plan)) return 'ready';
  }
  throw new Error('La unión no terminó.');
}

async function until(what: string, ready: () => unknown) {
  for (const limit = Date.now() + 60_000; !ready();) {
    if (Date.now() > limit) assert.fail('No llegó: ' + what);
    await delay(5);
  }
}

/** Otro programa tiene abierto un archivo y no lo comparte (`UV_FS_O_EXLOCK` de libuv). */
async function holding<T>(path: string, run: () => Promise<T>): Promise<T> {
  const file = openSync(path, constants.O_RDONLY | 0x10000000);
  try { return await run(); } finally { closeSync(file); }
}

/** Un programa que deja un archivo abierto, como un servidor con su registro: se puede leer, pero no quitar ni cambiar por otro. */
async function serving(path: string, writes = false) {
  // `more` escribe al momento, y algo más al terminar. Avisa cuando ya tiene el archivo: abrirlo antes para mirarlo podría impedírselo.
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"(echo listo>&2&${writes ? 'more' : 'findstr "^"'}) >> "${path}""`], { windowsVerbatimArguments: true, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let ready = false;
  child.stderr.once('data', () => { ready = true; });
  // Si la prueba falla antes de cerrarlo, termina con ella.
  child.unref();
  for (const pipe of [child.stdin, child.stderr]) (pipe as Socket).unref();
  const held = () => { try { closeSync(openSync(path, 'r+')); return false; } catch { return true; } };
  await until('el programa abre ' + path, () => ready && held());
  return {
    async write(text: string) {
      const { size } = statSync(path);
      child.stdin.write(text + '\r\n');
      await until('lo que escribe el programa', () => statSync(path).size !== size);
    },
    async close() { child.stdin.end(); await until('el programa cierra ' + path, () => !held()); },
  };
}

/** Quita el permiso de leer una carpeta: solo el de ver su lista o, como si la hubiera creado otra cuenta de Windows, todos. */
function closeFolder(path: string, how: 'lista' | 'todo') {
  const icacls = (...rest: string[]) => execFileSync('icacls', [path, ...rest], { stdio: 'ignore' });
  if (how === 'lista') icacls('/deny', '*S-1-1-0:(RD)');
  else icacls('/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F');
  return () => { for (const rest of [['/reset'], ['/reset', '/T']]) icacls(...rest); };
}

/** Ejecuta órdenes en una base de datos de SQLite y la cierra. */
function sql(path: string, ...orders: string[]) {
  const db = new DatabaseSync(path);
  try { for (const order of orders) db.exec(order); } finally { db.close(); }
}

/** Lo mismo, pero el programa se corta sin cerrarla: lo último que escribió se queda en el archivo de al lado. */
function sqlCut(path: string, ...orders: string[]) {
  const db = new DatabaseSync(path), left: [string, Buffer][] = [];
  try {
    for (const order of ['pragma journal_mode=wal', ...orders]) db.exec(order);
    for (const end of ['', '-wal']) left.push([path + end, readFileSync(path + end)]);
    // Con algo a medio guardar no se puede leer. SQLite lo rehace.
    try { left.push([path + '-shm', readFileSync(path + '-shm')]); } catch { /* Sin él. */ }
  } finally { db.close(); }
  for (const [file, bytes] of left) writeFileSync(file, bytes);
}

/** Un servidor con su base de datos abierta, que se puede cortar de golpe. */
async function database(path: string) {
  const program = "const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]); require('node:readline').createInterface(process.stdin).on('line', order => { db.exec(order); process.stdout.write('.'); });";
  const child = spawn(process.execPath, ['-e', program, path], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  child.unref();
  for (const pipe of [child.stdin, child.stdout]) (pipe as Socket).unref();
  const run = async (...orders: string[]) => { for (const order of orders) { child.stdin.write(order + '\n'); await once(child.stdout, 'data'); } };
  await run('pragma journal_mode=wal');
  return { run, async kill() { child.kill(); await once(child, 'exit'); } };
}

/** Lo que contiene la tabla `t` de una base de datos, si está entera. Se mira en una copia: abrirla cambia sus archivos. */
function rowsIn(...path: string[]): string[] {
  const file = join(...path), at = mkdtempSync(join(tmpdir(), 'arconte-vivo-'));
  try {
    // Para Windows, lo de al lado es suyo aunque tenga otras mayúsculas.
    const own = basename(file), same = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name;
    for (const name of readdirSync(dirname(file))) if (same(name).startsWith(same(own))) cpSync(join(dirname(file), name), join(at, own + name.slice(own.length)));
    const db = new DatabaseSync(join(at, own));
    try {
      assert.equal(db.prepare('pragma integrity_check').get()?.integrity_check, 'ok');
      return db.prepare('select x from t').all().map(row => String(row.x));
    } finally { db.close(); }
  } finally { rmSync(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

/** Lo retiene justo cuando Git pone al día una copia: Git cambia los demás archivos y falla. */
function hold(copies: LiveCopies, path: string, times: number) {
  const git = copies['git'].bind(copies);
  copies['git'] = (...all: Parameters<typeof git>) => all[0][0] === 'read-tree' && times-- > 0 ? holding(path, () => git(...all)) : git(...all);
}

/** El equipo se suspende a mitad y Git se corta: la primera vez ha cambiado una parte; al intentar volver, nada. */
function cut(copies: LiveCopies, times: number) {
  const git = copies['git'].bind(copies);
  let left = times;
  copies['git'] = async (...all: Parameters<typeof git>) => {
    if (all[0][0] !== 'read-tree' || !left) return git(...all);
    if (left-- === times) await git(...all);
    throw new LiveCopiesError('file-busy', 'cortado', { cause: Object.assign(new Error(), { code: 'ETIMEDOUT' }) });
  };
}

function fingerprint(root: string): string {
  const hash = createHash('sha256');
  const walk = (folder: string) => {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else hash.update(path).update(readFileSync(path));
    }
  };
  walk(root);
  return hash.digest('hex');
}

const lines = (count: number, end = '\n') => Array.from({ length: count }, (_, i) => `línea ${i + 1}`).join(end) + end;
const change = (text: string, from: string, to: string) => { assert.ok(text.includes(from), from); return text.replace(from, to); };

test('las copias son idénticas byte a byte y dejan fuera lo privado, lo ignorado y lo ajeno', async t => {
  const { project, base, open } = workspace(t, {
    'src/a.ts': 'uno\r\ndos\r\n', 'src/ñandú y espacio.md': 'ñ', 'binario.bin': Buffer.from([0, 13, 10, 255, 10]),
    '.gitignore': 'dist/\n', 'dist/salida.js': 'x', 'node_modules/pkg/index.js': 'y', '.env': 'SECRETO=1', 'llaves/servidor.pem': 'z',
    // Un proyecto puede pedir conversiones, filtros y controladores de fusión. Las copias no los aplican.
    '.gitattributes': '* text=auto eol=lf\n*.ts merge=binary filter=lfs ident\n',
    'anidado/x.txt': 'x',
  });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@a', ...args], { cwd, stdio: 'pipe' });
  git(join(project, 'anidado'), 'init', '-q');
  git(join(project, 'anidado'), 'add', '-A');
  git(join(project, 'anidado'), 'commit', '-qm', 'x');
  git(project, 'init', '-q');
  put(project, { '.git/info/exclude': 'solo-mio.txt\n', 'solo-mio.txt': 'x' });
  mkdirSync(join(base, 'fuera'));
  put(base, { 'fuera/ajeno.txt': 'ajeno' });
  symlinkSync(join(base, 'fuera'), join(project, 'acceso [1]'), 'junction');
  const before = fingerprint(join(project, '.git'));

  const copies = await open();
  const folder = await copies.create('claude');
  const seen = readdirSync(folder, { recursive: true }).map(path => String(path).replaceAll('\\', '/'))
    .filter(path => !path.startsWith('.git/') && path !== '.git' && !statSync(join(folder, path)).isDirectory()).sort();
  assert.deepEqual(seen, ['.gitattributes', '.gitignore', 'binario.bin', 'src/a.ts', 'src/ñandú y espacio.md']);
  for (const path of seen) assert.deepEqual(readFileSync(join(folder, path)), readFileSync(join(project, path)), path);
  assert.deepEqual(copies.leftOut.map(item => [item.path, item.reason]).sort(), [
    ['.env', 'sensitive'], ['acceso [1]', 'link'], ['anidado', 'repository'], ['llaves/servidor.pem', 'sensitive'],
  ]);
  assert.equal(folder.endsWith('Mi proyecto'), true);
  assert.equal(fingerprint(join(project, '.git')), before, 'El Git de la persona no se toca.');
  put(base, { 'fuera/otro.txt': 'otro' });
  assert.deepEqual(await copies.readFolder(), [], 'Tampoco entra al volver a leer la carpeta.');
  assert.equal(copies.leftOut.some(item => item.path === 'acceso [1]'), true);
  // El agente dispone de un Git utilizable y limpio.
  assert.equal(git(folder, 'status', '--porcelain').toString(), '');
  put(folder, { 'src/a.ts': 'uno\r\ntres\r\n' });
  assert.match(git(folder, 'diff').toString(), /-dos\r?\n\+tres/);
  assert.equal(fingerprint(join(project, '.git')), before);
});

test('dos agentes y la persona editan el mismo archivo y no se pierde nada', async t => {
  const { project, open } = workspace(t, { 'a.txt': lines(12), 'b.txt': 'b\n' });
  const copies = await open();
  const [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
  put(claude, { 'a.txt': change(read(claude, 'a.txt'), 'línea 1\n', 'línea 1 de Claude\n'), 'nuevo/c.txt': 'c' });
  put(codex, { 'a.txt': change(read(codex, 'a.txt'), 'línea 6\n', 'línea 6 de Codex\n') });
  put(project, { 'a.txt': change(read(project, 'a.txt'), 'línea 12\n', 'línea 12 mía\n') });

  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'a.txt').includes('línea 1 de Claude') && read(project, 'a.txt').includes('línea 12 mía'), true);
  assert.deepEqual(await copies.refresh('codex'), [], 'Un agente con trabajo sin unir no recibe cambios por debajo.');
  const plan = await copies.plan('codex', 'Codex');
  assert.equal(plan.kind, 'ready');
  assert.deepEqual(plan.kind === 'ready' && plan.touched.map(item => `${item.path} ${item.by}`).sort(), ['a.txt claude', 'a.txt person', 'nuevo/c.txt claude'],
    'El agente sabrá todo lo que cambió a su alrededor, no solo lo que también tocó.');
  assert.deepEqual(plan.kind === 'ready' && plan.files, [{ path: 'a.txt', status: 'modified', added: 1, removed: 1 }]);
  assert.equal(read(codex, 'nuevo/c.txt'), 'c', 'La copia ya contiene la unión, para comprobarla ahí.');
  assert.equal(read(project, 'a.txt').includes('Codex'), false, 'La carpeta espera a la comprobación.');
  put(codex, { 'cobertura/informe.txt': 'lo dejó la comprobación' });
  assert.ok(plan.kind === 'ready' && await copies.apply('codex', plan));

  const result = read(project, 'a.txt');
  for (const text of ['línea 1 de Claude', 'línea 6 de Codex', 'línea 12 mía']) assert.ok(result.includes(text), text);
  assert.equal(existsSync(join(project, 'cobertura')), false);
  assert.equal(existsSync(join(codex, 'cobertura')), false);
  assert.deepEqual(await copies.refresh('claude'), [{ path: 'a.txt', by: 'codex' }]);
  assert.equal(read(claude, 'a.txt'), result);
  assert.deepEqual(copies.joins.map(item => item.author), ['claude', 'codex']);
  assert.deepEqual(await copies.plan('claude', 'Claude'), { kind: 'nothing', leftOut: [] });
});

test('veinte ediciones cruzadas sobre un archivo terminan completas', async t => {
  const { project, open } = workspace(t, { 'a.txt': lines(60) });
  const copies = await open();
  const ids = ['claude', 'codex', 'gemini'];
  for (const id of ids) await copies.create(id);
  for (let i = 0; i < 20; i++) {
    const who = i % 4;
    const folder = who === 3 ? project : copies.folderOf(ids[who]!);
    put(folder, { 'a.txt': change(read(folder, 'a.txt'), `línea ${i * 3 + 1}\n`, `edición ${i}\n`) });
    if (who < 3) assert.equal(await join1(copies, ids[who]!), 'ready', `edición ${i}`);
    // Los que están en reposo reciben el resultado solo a veces, como en una sesión real.
    if (i % 5 === 0) for (const id of ids) await copies.refresh(id);
  }
  const result = read(project, 'a.txt').split('\n');
  assert.equal(result.length, 61);
  for (let i = 0; i < 20; i++) assert.equal(result[i * 3], `edición ${i}`);
});

test('cambiar los saltos de línea de un archivo no lo hace chocar entero', async t => {
  const { project, open } = workspace(t, { 'a.txt': lines(9, '\r\n'), 'b.txt': lines(9, '\r\n') });
  const copies = await open();
  const folder = await copies.create('codex');
  put(folder, { 'a.txt': change(lines(9), 'línea 1\n', 'línea 1 de Codex\n'), 'b.txt': change(lines(9), 'línea 1\n', 'línea 1 de Codex\n') });
  put(project, { 'a.txt': change(read(project, 'a.txt'), 'línea 9\r\n', 'línea 9 mía\r\n') });
  // Aquí es la persona quien los cambió.
  put(project, { 'b.txt': change(lines(9), 'línea 9\n', 'línea 9 mía\n') });
  assert.equal(await join1(copies, 'codex'), 'ready');
  assert.equal(read(project, 'a.txt'), lines(9, '\r\n').replace('línea 1\r', 'línea 1 de Codex\r').replace('línea 9\r', 'línea 9 mía\r'));
  assert.equal(read(project, 'b.txt'), lines(9).replace('línea 1\n', 'línea 1 de Codex\n').replace('línea 9\n', 'línea 9 mía\n'));
  const latin = Buffer.from([0xf1, 13, 10, 0xe1, 13, 10]);
  assert.deepEqual(Buffer.from(keepLineEndings(latin, Buffer.from([0xf1, 10, 0xe9, 10]))), Buffer.from([0xf1, 13, 10, 0xe9, 13, 10]));
});

test('lo que un agente guarda en la codificación de PowerShell llega en UTF-8', async t => {
  const before = 'España\r\nseñal\r\n', legacy = Buffer.from([0xf1, 13, 10]), marked = Buffer.from('\ufeffuno\n');
  const { project, open } = workspace(t, { 'a.js': before, 'viejo.txt': legacy, 'marca.cs': marked, 'foto.bin': Buffer.from([0, 0xf1]) });
  const copies = await open();
  const folder = await copies.create('codex');
  const ansi = (text: string) => Buffer.from(text.replaceAll('…', '\x85').replaceAll('—', '\x97'), 'latin1');
  put(folder, {
    // `Add-Content` añade en ANSI a un archivo que estaba en UTF-8.
    'a.js': Buffer.concat([Buffer.from(before), ansi('añade «…» — ú\r\n')]),
    'viejo.txt': Buffer.concat([legacy, Buffer.from([0xe9, 13, 10])]), 'marca.cs': Buffer.concat([marked, Buffer.from('dos\n')]),
    // Tan cortos que casi todo son acentos.
    'letras.ts': ansi('/[áéíóúüñÁÉÍÓÚÜÑ]/\n'), 'si.md': ansi('¿Sí?'),
    'nuevo.ts': ansi('// año\n'), 'guia.md': Buffer.from('\ufeff# Guía\n', 'utf16le'), 'datos.json': Buffer.from('\ufeff{"a":"ñ"}'), 'bien.ts': '// año\n',
    'lista.csv': ansi('año\n'), 'foto2.bin': Buffer.from([0, 0xf1, 0xff]),
  });
  assert.equal(await join1(copies, 'codex'), 'ready');
  assert.equal(read(project, 'a.js'), before + 'añade «…» — ú\r\n');
  assert.deepEqual([read(project, 'nuevo.ts'), read(project, 'guia.md'), read(project, 'datos.json'), read(project, 'bien.ts')], ['// año\n', '# Guía\n', '{"a":"ñ"}', '// año\n']);
  assert.deepEqual([read(project, 'letras.ts'), read(project, 'si.md')], ['/[áéíóúüñÁÉÍÓÚÜÑ]/\n', '¿Sí?']);
  // Lo que ya tenía otra codificación, o puede tenerla, no se toca.
  const raw = (path: string) => readFileSync(join(project, path));
  assert.deepEqual(raw('viejo.txt'), Buffer.from([0xf1, 13, 10, 0xe9, 13, 10]));
  assert.deepEqual(raw('marca.cs'), Buffer.concat([marked, Buffer.from('dos\n')]));
  assert.deepEqual([raw('lista.csv'), raw('foto2.bin')], [ansi('año\n'), Buffer.from([0, 0xf1, 0xff])]);
});

test('lo que no es texto llega como lo guardó el agente aunque no tenga bytes nulos', async t => {
  // Como una firma: ningún byte es cero y hay saltos de línea de los dos tipos.
  const seal = Buffer.from('9b1c7fe2035d0ac4f1881e66d70d0a52b3910694ee4718c0a52fd86b13f07ace', 'hex');
  // Y una casi toda de letras.
  const mark = Buffer.from('MARCA\x02v1\x05 a\xf1o \x11\x0e serie=20\x01', 'latin1');
  // «テスト。», «Привет, мир» y «Pojď sem, je tu síť» en la codificación de un Windows japonés, de uno ruso y de uno checo.
  // Las tres últimas letras de «Луну», del ruso, coinciden con «óíó».
  const moon = Buffer.from('cbf3edf3', 'hex'), japanese = Buffer.from('8365835883678142', 'hex'), russian = Buffer.from('cff0e8e2e5f22c20ece8f0', 'hex'), czech = Buffer.from('Poj\xef sem, je tu s\xed\x9d', 'latin1');
  const long = '// ' + 'texto '.repeat(12) + '\x1f\r\n';
  const { project, open } = workspace(t, { 'vacio.sig': '', 'crlf.sig': 'uno\r\ndos\r\n', 'viejo.sig': Buffer.from([0xf1, 13, 10]), 'marca.sig': '', 'nota.txt': 'uno\n', 'aviso.txt': 'uno\n', 'cartel.txt': 'uno\n', 'luna.txt': 'uno\n', 'raro.js': long });
  const copies = await open();
  const folder = await copies.create('claude');
  put(folder, { 'vacio.sig': seal, 'crlf.sig': seal, 'viejo.sig': seal, 'nuevo.ts': seal, 'marca.sig': mark, 'nota.txt': japanese, 'aviso.txt': russian, 'cartel.txt': czech, 'luna.txt': moon, 'raro.js': Buffer.from(long.replace('\r', '') + '// año\n', 'latin1') });
  assert.equal(await join1(copies, 'claude'), 'ready');
  const raw = (path: string) => readFileSync(join(project, path));
  for (const path of ['vacio.sig', 'crlf.sig', 'viejo.sig', 'nuevo.ts']) assert.deepEqual(raw(path), seal, path);
  assert.deepEqual([raw('marca.sig'), raw('nota.txt'), raw('aviso.txt'), raw('cartel.txt'), raw('luna.txt')], [mark, japanese, russian, czech, moon]);
  // Un carácter de control suelto no convierte un texto en otra cosa.
  assert.equal(read(project, 'raro.js'), long + '// año\r\n');
});

test('mover un archivo sin cambiarlo no le cambia la codificación', async t => {
  const latin = (text: string) => Buffer.from(text, 'latin1');
  for (const name of ['lib', 'SRC']) {
    const { project, open } = workspace(t, { 'src/viejo.py': latin('# año\n') });
    const copies = await open(), folder = await copies.create('claude');
    renameSync(join(folder, 'src'), join(folder, name));
    put(project, { 'src/viejo.py': latin('# año nuevo\n') });
    assert.equal(await join1(copies, 'claude'), 'ready');
    assert.deepEqual([readdirSync(project), readFileSync(join(project, name, 'viejo.py'))], [[name], latin('# año nuevo\n')]);
  }
});

test('un choque deja la carpeta como estaba y da al agente las dos versiones', async t => {
  const { project, open } = workspace(t, { 'a.txt': lines(5), 'otro.txt': 'x\n' });
  const copies = await open();
  const [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
  put(claude, { 'a.txt': change(read(claude, 'a.txt'), 'línea 3', 'línea 3 de Claude') });
  assert.equal(await join1(copies, 'claude'), 'ready');
  put(codex, { 'a.txt': change(read(codex, 'a.txt'), 'línea 3', 'línea 3 de Codex'), 'otro.txt': 'y\n' });
  const before = read(project, 'a.txt');
  assert.deepEqual(await copies.plan('codex', 'Codex'), { kind: 'clash', files: ['a.txt'], touched: [{ path: 'a.txt', by: 'claude' }] });
  assert.equal(read(project, 'a.txt'), before);
  assert.equal(read(project, 'otro.txt'), 'x\n');
  assert.match(read(codex, 'a.txt'), /<<<<<<< tu-carpeta\nlínea 3 de Claude\n\|{7} .*\nlínea 3\n=======\nlínea 3 de Codex\n>>>>>>> codex\n/);
  assert.deepEqual(await copies.plan('codex', 'Codex'), { kind: 'unresolved', files: ['a.txt'] });
  assert.deepEqual(await copies.refresh('codex'), []);

  put(codex, { 'a.txt': change(before, 'línea 3 de Claude', 'línea 3 de Claude y de Codex') });
  assert.equal(await join1(copies, 'codex'), 'ready');
  assert.match(read(project, 'a.txt'), /línea 3 de Claude y de Codex/);
  assert.equal(read(project, 'otro.txt'), 'y\n');

  // Con la persona como otra parte, se dice.
  put(claude, { 'a.txt': 'todo de Claude\n' });
  put(project, { 'a.txt': 'todo mío\n' });
  assert.deepEqual(await copies.plan('claude', 'Claude'), { kind: 'clash', files: ['a.txt'], touched: [{ path: 'a.txt', by: 'codex' }, { path: 'otro.txt', by: 'codex' }, { path: 'a.txt', by: 'person' }] });
  assert.deepEqual(await copies.clashSides('claude'), [{ path: 'a.txt', folder: 'todo mío\n', agent: 'todo de Claude\n' }]);
  await copies.settle('claude', 'a.txt', 'agent');
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'a.txt'), 'todo de Claude\n');
  put(claude, { 'a.txt': 'otra vez Claude\n' });
  put(project, { 'a.txt': 'todo mío\n' });
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'clash');
  await copies.settle('claude', 'a.txt', 'folder');
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'nothing');
  await assert.rejects(copies.settle('claude', 'a.txt', 'agent'), { code: 'damaged' });
  put(claude, { 'a.txt': 'y otra\n' });
  await copies.reset('claude');
  assert.equal(read(claude, 'a.txt'), 'todo mío\n');
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'nothing');
});

test('si la persona guarda durante la unión, se fusiona otra vez y se conserva lo suyo', async t => {
  const { project, open } = workspace(t, { 'a.txt': lines(9) });
  const copies = await open();
  const claude = await copies.create('claude');
  put(claude, { 'a.txt': change(read(claude, 'a.txt'), 'línea 1\n', 'línea 1 de Claude\n'), 'z.txt': 'z' });
  const plan = await copies.plan('claude', 'Claude');
  put(project, { 'a.txt': change(read(project, 'a.txt'), 'línea 9\n', 'línea 9 mía\n') });
  assert.equal(plan.kind === 'ready' && await copies.apply('claude', plan), null);
  assert.equal(existsSync(join(project, 'z.txt')), false, 'No queda una unión a medias.');
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'a.txt'), lines(9).replace('línea 1\n', 'línea 1 de Claude\n').replace('línea 9\n', 'línea 9 mía\n'));
});

test('quitar el trabajo de un agente conserva lo demás, y se puede rehacer', async t => {
  const { project, open } = workspace(t, { 'a.txt': lines(20), 'comun.txt': 'x\n' });
  const copies = await open();
  const [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
  put(claude, { 'a.txt': change(read(claude, 'a.txt'), 'línea 1\n', 'uno de Claude\n'), 'claude.txt': 'c' });
  await join1(copies, 'claude');
  put(codex, { 'a.txt': change(read(codex, 'a.txt'), 'línea 10\n', 'diez de Codex\n') });
  await join1(copies, 'codex');
  await copies.refresh('claude');
  put(claude, { 'a.txt': change(read(claude, 'a.txt'), 'línea 20\n', 'veinte de Claude\n') });
  await join1(copies, 'claude');
  put(project, { 'a.txt': change(read(project, 'a.txt'), 'línea 5\n', 'cinco mío\n') });
  const complete = read(project, 'a.txt');

  const mine = copies.joins.filter(item => item.author === 'claude').map(item => item.id);
  const undone = await copies.undo(mine);
  assert.equal(undone.kind, 'undone');
  assert.equal(read(project, 'a.txt'), lines(20).replace('línea 10\n', 'diez de Codex\n').replace('línea 5\n', 'cinco mío\n'));
  assert.equal(existsSync(join(project, 'claude.txt')), false);
  assert.equal(copies.joins.filter(item => item.undoneBy).length, 2);
  assert.deepEqual(await copies.undo(mine), { kind: 'nothing' });

  assert.equal((await copies.undo([copies.joins.at(-1)!.id])).kind, 'undone');
  assert.equal(read(project, 'a.txt'), complete);
  assert.equal(read(project, 'claude.txt'), 'c');
  assert.deepEqual(copies.joins.filter(item => item.author === 'claude' && item.undoneBy), []);

  // Un agente a mitad de turno no devuelve lo que se quitó.
  await copies.refresh('codex');
  await copies.undo(mine);
  put(codex, { 'codex.txt': 'nuevo' });
  assert.equal(await join1(copies, 'codex'), 'ready');
  assert.equal(existsSync(join(project, 'claude.txt')), false);
  assert.equal(read(project, 'a.txt').includes('uno de Claude'), false);

  // Si alguien trabajó encima de las mismas líneas, no se decide por la persona.
  put(project, { 'a.txt': change(read(project, 'a.txt'), 'diez de Codex', 'diez de Codex, corregido por mí') });
  const codexFirst = copies.joins.find(item => item.author === 'codex')!;
  const kept = read(project, 'a.txt');
  assert.deepEqual(await copies.undo([codexFirst.id]), { kind: 'clash', files: ['a.txt'], joinId: codexFirst.id });
  assert.equal(read(project, 'a.txt'), kept);
});

test('dos añadidos en el mismo punto se unen sin preguntar solo si una comprobación los vería fallar', async t => {
  const { project, open } = workspace(t, { 'a.js': 'uno\n', 'b.js': 'uno\r\n', 'c.js': 'uno', 'd.js': 'uno\ndos\n', 'e.js': 'uno\r\ndos\ntres\r\ncuatro' });
  const copies = await open();
  const [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
  put(claude, { 'a.js': 'uno\n\nclaude() {\n}\n', 'b.js': 'uno\r\nclaude\r\n', 'c.js': 'uno\nclaude' });
  put(codex, { 'a.js': 'uno\n\ncodex() {\n}\n', 'b.js': 'uno\r\ncodex\r\n', 'c.js': 'uno\ncodex' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  const plan = await copies.plan('codex', 'Codex', () => true);
  assert.ok(plan.kind === 'ready' && await copies.apply('codex', plan));
  assert.deepEqual(['a.js', 'b.js', 'c.js'].map(path => read(project, path)), ['uno\n\nclaude() {\n}\n\ncodex() {\n}\n', 'uno\r\nclaude\r\ncodex\r\n', 'uno\nclaude\ncodex']);

  // Dos líneas seguidas, cada una de uno: Git lo da por choque y aquí no lo es, haya comprobación o no.
  await copies.refresh('claude');
  for (const path of ['d.js', 'e.js']) {
    put(claude, { [path]: change(read(claude, path), 'uno', 'uno de Claude') });
    put(codex, { [path]: change(read(codex, path), 'dos', 'dos de Codex') });
  }
  put(codex, { 'e.js': read(codex, 'e.js') + '\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(await join1(copies, 'codex'), 'ready');
  assert.deepEqual([read(project, 'd.js'), read(project, 'e.js')], ['uno de Claude\ndos de Codex\n', 'uno de Claude\r\ndos de Codex\ntres\r\ncuatro\n']);

  // Cambiar la misma línea, o añadir los dos la misma, sigue siendo un choque.
  await copies.refresh('claude');
  put(claude, { 'a.js': change(read(claude, 'a.js'), 'uno', 'uno de Claude'), 'd.js': read(claude, 'd.js') + 'import x\nclaude\n' });
  put(codex, { 'a.js': change(read(codex, 'a.js'), 'uno', 'uno de Codex'), 'd.js': read(codex, 'd.js') + 'import x\ncodex\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  const clash = await copies.plan('codex', 'Codex', () => true);
  assert.deepEqual(clash.kind === 'clash' && clash.files, ['a.js', 'd.js']);

  // Sin una comprobación que lo respalde, lo integra el agente.
  const other = await copies.create('opencode');
  await copies.refresh('claude');
  put(claude, { 'c.js': read(claude, 'c.js') + '\notra' });
  put(other, { 'c.js': read(other, 'c.js') + '\nmás' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal((await copies.plan('opencode', 'OpenCode', () => false)).kind, 'clash');
});

test('quitar lo que añadió un agente conserva lo que otro puso justo al lado', async t => {
  const start = 'uno\n=======\n<<<<<<<<< nota\n';
  const { project, open } = workspace(t, { 'a.md': start, 'b.txt': 'uno\r\n', 'c.txt': 'uno', 'd.txt': 'x\n' });
  const copies = await open();
  const [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
  const append = (folder: string, name: string) => put(folder, {
    'a.md': `${read(folder, 'a.md')}\n${name}\n`, 'b.txt': `${read(folder, 'b.txt')}\r\n${name}\r\n`, 'c.txt': `${read(folder, 'c.txt')}\n${name}`,
  });
  append(claude, 'Claude');
  assert.equal(await join1(copies, 'claude'), 'ready');
  await copies.refresh('codex');
  append(codex, 'Codex');
  assert.equal(await join1(copies, 'codex'), 'ready');
  const complete = ['a.md', 'b.txt', 'c.txt'].map(path => read(project, path));
  assert.equal((await copies.undo([copies.joins[0]!.id])).kind, 'undone');
  assert.deepEqual(['a.md', 'b.txt', 'c.txt'].map(path => read(project, path)), [start + '\nCodex\n', 'uno\r\n\r\nCodex\r\n', 'uno\nCodex']);
  assert.equal((await copies.undo([copies.joins.at(-1)!.id])).kind, 'undone');
  assert.deepEqual(['a.md', 'b.txt', 'c.txt'].map(path => read(project, path)), complete);

  // Tampoco importa que alguien cambiara la línea de al lado.
  put(project, { 'a.md': change(read(project, 'a.md'), '\nCodex', '\nCodex y yo'), 'c.txt': change(read(project, 'c.txt'), 'uno', 'uno mío') });
  assert.equal((await copies.undo([copies.joins[0]!.id])).kind, 'undone');
  assert.deepEqual([read(project, 'a.md'), read(project, 'c.txt')], [start + '\nCodex y yo\n', 'uno mío\nCodex']);
  assert.equal((await copies.undo([copies.joins.at(-1)!.id])).kind, 'undone');
  // Ni que se retiraran antes las líneas de al lado, aunque la separación en blanco fuera la misma.
  const three = (...names: string[]) => ['uno', ...names, ''].join('\n\n').slice(0, -1);
  put(project, { 'e.md': three() });
  for (const [id, name, list] of [['claude', 'Claude', ['dos']], ['codex', 'Codex', ['dos', 'tres']]] as const) {
    await copies.refresh(id);
    put(copies.folderOf(id), { 'e.md': three(...list) });
    const plan = await copies.plan(id, name);
    assert.ok(plan.kind === 'ready' && await copies.apply(id, plan));
  }
  const [second, third] = copies.joins.slice(-2);
  assert.equal((await copies.undo([second!.id])).kind, 'undone');
  assert.equal(read(project, 'e.md'), three('tres'));
  assert.equal((await copies.undo([third!.id])).kind, 'undone');
  assert.equal(read(project, 'e.md'), three());
  // Cambiar una de esas líneas sí es trabajar encima.
  put(project, { 'a.md': change(read(project, 'a.md'), 'Claude', 'Claude, corregido') });
  assert.deepEqual(await copies.undo([copies.joins[0]!.id]), { kind: 'clash', files: ['a.md'], joinId: copies.joins[0]!.id });
});

test('se unen archivos nuevos, borrados, binarios y un archivo que pasa a ser carpeta', async t => {
  const { project, open } = workspace(t, { 'cosa': 'archivo', 'viejo/a.txt': 'a', 'viejo/b.txt': 'b', 'foto.bin': Buffer.from([0, 1, 2]) });
  const copies = await open();
  const folder = await copies.create('claude');
  unlinkSync(join(folder, 'cosa'));
  rmSync(join(folder, 'viejo'), { recursive: true });
  put(folder, { 'cosa/dentro.txt': 'd', 'foto.bin': Buffer.from([0, 9, 9, 9]) });
  const plan = await copies.plan('claude', 'Claude');
  assert.deepEqual(plan.kind === 'ready' && plan.files.map(file => [file.path, file.status, !!file.binary]), [
    ['cosa', 'deleted', false], ['cosa/dentro.txt', 'added', false], ['foto.bin', 'modified', true],
    ['viejo/a.txt', 'deleted', false], ['viejo/b.txt', 'deleted', false],
  ]);
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.equal(read(project, 'cosa/dentro.txt'), 'd');
  assert.equal(existsSync(join(project, 'viejo')), false);
  assert.deepEqual(readFileSync(join(project, 'foto.bin')), Buffer.from([0, 9, 9, 9]));
  assert.equal((await copies.undo([copies.joins[0]!.id])).kind, 'undone');
  assert.equal(read(project, 'cosa'), 'archivo');
  assert.equal(read(project, 'viejo/b.txt'), 'b');
  // Si en la carpeta hay algo más, no se borra para hacer sitio.
  await copies.undo([copies.joins.at(-1)!.id]);
  put(project, { 'cosa/mío.txt': 'mío' });
  assert.equal((await copies.undo([copies.joins[0]!.id])).kind, 'clash');
  assert.deepEqual([read(project, 'cosa/mío.txt'), read(project, 'cosa/dentro.txt'), existsSync(join(project, 'viejo'))], ['mío', 'd', false]);
});

test('dos versiones que no se pueden mezclar se conservan las dos', async t => {
  const { project, open } = workspace(t, { 'foto.png': Buffer.from([0, 1]), 'borrado.txt': 'a\n', 'editado.txt': 'b\n' });
  const copies = await open();
  const folder = await copies.create('claude');
  put(folder, { 'foto.png': Buffer.from([0, 2]), 'editado.txt': 'b de Claude\n' });
  unlinkSync(join(folder, 'borrado.txt'));
  put(project, { 'foto.png': Buffer.from([0, 3]), 'borrado.txt': 'a mía\n', 'foto (Claude).png': Buffer.from([0, 4]) });
  unlinkSync(join(project, 'editado.txt'));
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  const kept = [{ path: 'borrado.txt', reason: 'edited' }, { path: 'editado.txt', reason: 'edited' }, { path: 'foto.png', reason: 'binary', beside: 'foto (Claude 2).png' }];
  assert.deepEqual(plan.kept, kept);
  assert.deepEqual((await copies.apply('claude', plan))?.kept, kept);
  assert.deepEqual([readFileSync(join(project, 'foto.png')), readFileSync(join(project, 'foto (Claude 2).png'))], [Buffer.from([0, 3]), Buffer.from([0, 2])]);
  assert.deepEqual([read(project, 'borrado.txt'), read(project, 'editado.txt')], ['a mía\n', 'b de Claude\n']);
  // Al quitarlo no se decide por la persona.
  put(project, { 'editado.txt': 'b de los dos\n' });
  assert.deepEqual(await copies.undo([copies.joins[0]!.id]), { kind: 'clash', files: ['editado.txt'], joinId: copies.joins[0]!.id });
});

test('comprobar cómo estaba antes no pierde ni ensucia el trabajo del agente', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'antes\n' });
  const copies = await open();
  const folder = await copies.create('claude');
  put(folder, { 'a.txt': 'después\n', 'nuevo.txt': 'n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  const seen = await copies.before('claude', plan, async () => {
    put(folder, { 'informe.txt': 'de la comprobación' });
    return [read(folder, 'a.txt'), existsSync(join(folder, 'nuevo.txt'))];
  });
  assert.deepEqual(seen, ['antes\n', false]);
  assert.deepEqual([read(folder, 'a.txt'), read(folder, 'nuevo.txt'), existsSync(join(folder, 'informe.txt'))], ['después\n', 'n', false]);
  put(folder, { 'informe.txt': 'otra vez' });
  await copies.tidy('claude', plan);
  assert.equal(existsSync(join(folder, 'informe.txt')), false);

  // Cerrarse a mitad tampoco lo pierde.
  await assert.rejects(copies.before('claude', plan, async () => {
    const reopened = await open();
    assert.deepEqual([read(folder, 'a.txt'), read(folder, 'nuevo.txt')], ['después\n', 'n']);
    assert.equal(await join1(reopened, 'claude'), 'ready');
    throw new Error('la primera ya no existe');
  }));
  assert.equal(read(project, 'nuevo.txt'), 'n');
});

test('una reescritura del mismo tamaño en el mismo segundo no se pasa por alto', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'aaaa' });
  const copies = await open();
  const folder = await copies.create('claude');
  for (const text of ['bbbb', 'cccc', 'dddd', 'eeee']) {
    put(folder, { 'a.txt': text });
    assert.equal(await join1(copies, 'claude'), 'ready', text);
    assert.equal(read(project, 'a.txt'), text);
  }
});

test('lo sensible que cree un agente no llega a la carpeta y se dice', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open();
  const folder = await copies.create('claude');
  put(folder, { 'a.txt': 'b\n', '.env': 'CLAVE=1', '.claude/settings.json': '{}' });
  const plan = await copies.plan('claude', 'Claude');
  assert.deepEqual(plan.kind === 'ready' && plan.leftOut.map(item => item.path), ['.claude/settings.json', '.env']);
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.deepEqual(readdirSync(project), ['a.txt']);
});

test('las llaves más comunes no llegan a las copias; la plantilla de .env, sí', async t => {
  const keys = ['.agents/mcp_config.json', '.docker/config.json', '.envrc', '.gemini/settings.json', '.git-credentials', '.kube/config', '.mcp.json', '.opencode/plugins/x.js', '.pgpass', '_agents/hooks.json', 'app.keystore', 'config/secrets.yml', 'credentials.json', 'id_ecdsa', 'opencode.json', 'terraform.tfvars'];
  const code = ['.agents/skills/x/SKILL.md', '.env.example', '.opencode/skills/x/SKILL.md', 'docs/credentials.md', 'src/secrets.ts'];
  const { project, open } = workspace(t, Object.fromEntries([...keys, ...code].map(path => [path, 'x\n'])));
  const copies = await open();
  const folder = await copies.create('claude');
  assert.deepEqual([...keys, ...code].filter(path => existsSync(join(folder, path))), code);
  assert.deepEqual(copies.leftOut, keys.map(path => ({ path, reason: 'sensitive' })));
  put(folder, { '.env.example': 'CLAVE=\n', '.agents/plugins/p/mcp_config.json': '{}', 'otra/service-account-prod.json': '{}' });
  const plan = await copies.plan('claude', 'Claude');
  assert.deepEqual(plan.kind === 'ready' && [plan.files.map(file => file.path), plan.leftOut.map(item => item.path)],
    [['.env.example'], ['.agents/plugins/p/mcp_config.json', 'otra/service-account-prod.json']]);
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.equal(existsSync(join(project, '.agents', 'plugins')), false);
});

test('un nombre corto de Windows no lleva una unión a otra carpeta', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', '.vscode/settings.json': '{}' });
  if (!existsSync(join(project, 'vscode~1'))) return t.skip('Este disco no crea nombres cortos.');
  const copies = await open();
  const folder = await copies.create('claude');
  put(folder, { 'a.txt': 'b\n', 'vscode~1/tasks.json': '{}' });
  await assert.rejects(join1(copies, 'claude'), (error: LiveCopiesError) => /vscode~1\/tasks\.json/.test(error.message));
  assert.deepEqual([read(project, 'a.txt'), readdirSync(join(project, '.vscode'))], ['a\n', ['settings.json']]);
  rmSync(join(folder, 'vscode~1'), { recursive: true });
  put(folder, { 'nota~1.txt': 'Este nombre no lleva a otro sitio.' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual(readdirSync(project), ['.vscode', 'a.txt', 'nota~1.txt']);
});

test('un enlace dentro de una copia no lleva a ARCONTE a escribir fuera', async t => {
  const { base, project, open } = workspace(t, { 'src/a.txt': 'uno\r\ndos\r\n', 'src/b.txt': 'b\r\n', 'c.txt': 'c\n' });
  const outside = join(base, 'ajena');
  put(outside, { 'a.txt': 'ajeno\notro\n', 'c.txt': 'ajeno\n' });
  const before = fingerprint(outside);
  const copies = await open();
  const folder = await copies.create('claude');
  const replace = (path: string) => { rmSync(join(folder, path), { recursive: true }); symlinkSync(outside, join(folder, path), 'junction'); };
  replace('src');
  replace('c.txt');
  put(project, { 'src/a.txt': 'uno\r\ntres\r\n', 'c.txt': 'c2\n', 'd.txt': 'd\n' });
  symlinkSync(outside, join(folder, 'd.txt'), 'junction');
  await copies.refresh('claude');
  assert.equal(fingerprint(outside), before);
  assert.deepEqual(['src/a.txt', 'c.txt', 'd.txt'].map(path => read(folder, path)), ['uno\r\ntres\r\n', 'c2\n', 'd\n'], 'La copia queda como la carpeta.');
  assert.equal(lstatSync(join(folder, 'src')).isSymbolicLink(), false);

  // Con trabajo propio, sus archivos recuperan el formato: tampoco a través de un enlace.
  replace('src');
  put(folder, { 'nuevo.txt': 'n\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(fingerprint(outside), before);
  assert.deepEqual([read(project, 'src/a.txt'), read(project, 'src/b.txt'), read(project, 'nuevo.txt')], ['uno\r\ntres\r\n', 'b\r\n', 'n\n'], 'Lo que tapaba el enlace no se da por borrado.');
  unlinkSync(join(folder, 'src/b.txt'));
  linkSync(join(outside, 'a.txt'), join(folder, 'src/b.txt'));
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(fingerprint(outside), before);
});

test('cambiar solo las mayúsculas de un nombre también se une', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { '.gitignore': '*.log\n', 'src/app.tsx': 'import "./boton"\n', 'src/boton.tsx': lines(9), 'src/partes/uno.ts': 'uno\n', 'src/partes/x.log': 'x' });
  const copies = await open();
  const [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
  const rename = (root: string, from: string, to: string) => renameSync(join(root, from), join(root, to));
  const names = (root: string) => readdirSync(join(root, 'src'));
  rename(claude, 'src/boton.tsx', 'src/Boton.tsx');
  rename(claude, 'src/partes', 'src/Partes');
  put(claude, { 'src/app.tsx': 'import "./Boton"\n' });
  put(codex, { 'src/boton.tsx': change(lines(9), 'línea 5\n', 'línea 5 de Codex\n'), 'src/partes/dos.ts': 'dos\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual(names(project).sort(), ['Boton.tsx', 'Partes', 'app.tsx']);
  assert.equal(await join1(copies, 'codex'), 'ready');
  for (const root of [project, codex]) {
    assert.deepEqual(names(root).sort(), ['Boton.tsx', 'Partes', 'app.tsx']);
    assert.match(read(root, 'src/Boton.tsx'), /línea 5 de Codex/);
    assert.deepEqual([read(root, 'src/Partes/uno.ts'), read(root, 'src/Partes/dos.ts')], ['uno\n', 'dos\n']);
  }
  assert.deepEqual([await copies.readFolder(), (await copies.plan('codex', 'Codex')).kind], [[], 'nothing'], 'No queda un cambio que se repita.');

  assert.equal((await copies.undo([copies.joins[0]!.id])).kind, 'undone');
  assert.deepEqual(names(project).sort(), ['app.tsx', 'boton.tsx', 'partes']);
  assert.match(read(project, 'src/boton.tsx'), /línea 5 de Codex/);
  rename(project, 'src/app.tsx', 'src/App.tsx');
  await copies.refresh('claude');
  assert.deepEqual(names(claude).sort(), ['App.tsx', 'boton.tsx', 'partes']);
});

test('si la carpeta guarda algo que los agentes no ven, la unión se detiene y dice dónde', async t => {
  const { project, open } = workspace(t, { '.gitignore': 'local.json\n', 'a.txt': 'a\n', 'local.json': 'mío', 'crece.txt': 'uno\ndos\n' });
  const copies = await open({ fileBytes: 100 });
  const [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
  put(claude, { '.gitignore': '', 'a.txt': 'b\n', 'local.json': 'suyo' });
  await assert.rejects(join1(copies, 'claude'), (error: LiveCopiesError) => error.code === 'file-hidden' && /«local\.json»/.test(error.message));
  assert.deepEqual([read(project, 'local.json'), read(project, 'a.txt'), read(project, '.gitignore')], ['mío', 'a\n', 'local.json\n']);
  unlinkSync(join(project, 'local.json'));
  assert.equal(await join1(copies, 'claude'), 'ready');

  put(codex, { 'crece.txt': 'UNO\ndos\n' });
  put(project, { 'crece.txt': lines(40) });
  await assert.rejects(join1(copies, 'codex'), { code: 'file-hidden' });
  assert.equal(read(project, 'crece.txt'), lines(40));
});

test('mirar lo pendiente de un agente no ocupa disco', async t => {
  const { store, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open();
  const folder = await copies.create('claude');
  const stored = () => readdirSync(store, { recursive: true }).map(String).filter(path => !path.startsWith('copias')).sort();
  const before = stored();
  for (let i = 0; i < 3; i++) {
    put(folder, { 'a.txt': `versión ${i}\n`, [`nuevo-${i}.txt`]: 'n' });
    assert.equal((await copies.pending('claude')).length, i + 2);
    assert.match(await copies.pendingPatch('claude', 'a.txt'), new RegExp(`\\+versión ${i}`));
  }
  assert.deepEqual(stored(), before);
  assert.equal(await join1(copies, 'claude'), 'ready');
});

test('la huella de lo que una copia tiene sin unir cambia con su contenido y se vacía al unirlo', async t => {
  const { open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  assert.equal(await copies.leftover('claude'), '');
  put(folder, { 'a.txt': 'b\n' });
  const changed = await copies.leftover('claude');
  assert.ok(changed);
  put(folder, { 'nuevo.txt': 'n\n' });
  assert.ok(![changed, ''].includes(await copies.leftover('claude')));
  rmSync(join(folder, 'nuevo.txt'));
  assert.equal(await copies.leftover('claude'), changed);
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(await copies.leftover('claude'), '');
});

test('ARCONTE no ejecuta nada de lo que un agente configure en su Git', async t => {
  const { base, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open();
  const folder = await copies.create('claude');
  const trace = join(base, 'ejecutado.txt').replaceAll('\\', '/');
  const command = `echo ejecutado > '${trace}'`;
  put(folder, {
    '.git/config': `[core]\n\tfsmonitor = "${command}; false"\n\thooksPath = .git/hooks\n[filter "x"]\n\tclean = "${command}; cat"\n\tsmudge = "${command}; cat"\n`,
    '.git/hooks/post-checkout': `#!/bin/sh\n${command}\n`, '.git/hooks/post-index-change': `#!/bin/sh\n${command}\n`,
    '.gitattributes': '* filter=x\n', 'a.txt': 'b\n',
  });
  assert.equal(await join1(copies, 'claude'), 'ready');
  await copies.reset('claude');
  await copies.pending('claude');
  assert.equal(existsSync(trace), false);
  assert.doesNotMatch(read(folder, '.git/config'), /fsmonitor/, 'El Git del agente se rehace en cada unión.');
});

test('un archivo que no se puede escribir deja la carpeta entera como estaba', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'm.txt': 'm\n', 'z.txt': 'z\n' });
  const copies = await open();
  const folder = await copies.create('claude');
  put(folder, { 'a.txt': 'a2\n', 'nuevo/n.txt': 'n', 'z.txt': 'z2\n' });
  chmodSync(join(project, 'z.txt'), 0o444);
  t.after(() => { if (existsSync(join(project, 'z.txt'))) chmodSync(join(project, 'z.txt'), 0o666); });
  await assert.rejects(join1(copies, 'claude'), (error: LiveCopiesError) => error.code === 'file-busy' && /z\.txt/.test(error.message));
  assert.deepEqual([read(project, 'a.txt'), read(project, 'z.txt'), existsSync(join(project, 'nuevo'))], ['a\n', 'z\n', false]);
  chmodSync(join(project, 'z.txt'), 0o666);
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual([read(project, 'a.txt'), read(project, 'z.txt'), read(project, 'nuevo/n.txt')], ['a2\n', 'z2\n', 'n']);
});

test('la sesión continúa tras cerrar ARCONTE, también a mitad de una unión', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' });
  const first = await open();
  const folder = await first.create('claude');
  put(folder, { 'a.txt': 'a2\n', 'b.txt': 'b2\n', 'c.txt': 'c2\n' });
  const plan = await first.plan('claude', 'Claude');
  assert.equal(plan.kind, 'ready');
  if (plan.kind !== 'ready') return;
  // Como si el equipo se hubiera apagado tras escribir el primer archivo.
  put(store, { 'indices/claude.index.lock': '', 'indices/carpeta.index.lock': '', 'git/refs/heads/tu-carpeta.lock': '' });
  const state = JSON.parse(readFileSync(join(store, 'estado.json'), 'utf8'));
  state.applying = { from: plan.from, to: plan.commit, join: { id: 'u1', at: '', kind: 'join', author: 'claude', commit: plan.commit, parent: plan.from, files: plan.files } };
  writeFileSync(join(store, 'estado.json'), JSON.stringify(state));
  put(project, { 'a.txt': 'a2\n' });

  const second = await open();
  assert.deepEqual([read(project, 'a.txt'), read(project, 'b.txt'), read(project, 'c.txt')], ['a2\n', 'b2\n', 'c2\n']);
  assert.deepEqual(second.joins.map(item => item.id), ['u1']);
  assert.equal(second.folderOf('claude'), folder);
  put(folder, { 'nuevo.txt': 'n' });
  assert.equal(await join1(second, 'claude'), 'ready');
  assert.equal(read(project, 'nuevo.txt'), 'n');
});

test('una unión cortada en cualquier punto se termina al abrir, y si la persona tocó sus archivos se deshace y se vuelve a unir', { skip: process.platform !== 'win32' }, async t => {
  const start = { 'a.txt': 'a\n', 'b.txt': 'b\n', 'carpeta/x.txt': 'x\n', 'Nota.md': 'nota\n', 'pasa.txt': 'archivo\n', 'quitar.txt': 'q\n' };
  const joined = { 'a.txt': 'a2\n', 'b.txt': 'b2\n', carpeta: 'archivo\n', 'nota.md': 'nota 2\n', 'nuevo/n.txt': 'n\n', 'pasa.txt/dentro.txt': 'd\n' };
  const state = (root: string) => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter(item => item.isFile())
    .map(item => join(item.parentPath, item.name)).map(path => [path.slice(root.length + 1).replaceAll('\\', '/'), readFileSync(path, 'utf8')] as const).sort(([a], [b]) => a < b ? -1 : 1));
  const cut = async (after: number) => {
    const work = workspace(t, start), copies = await work.open(), folder = await copies.create('claude');
    for (const path of Object.keys(start)) rmSync(join(folder, path));
    rmSync(join(folder, 'carpeta'), { recursive: true });
    put(folder, joined);
    const write = copies['put'].bind(copies), dead = async () => { throw new Error('sin corriente'); };
    let left = after;
    copies['put'] = async (path, content) => left-- > 0 ? write(path, content) : dead();
    copies['putBack'] = dead;
    await assert.rejects(join1(copies, 'claude'), /sin corriente/);
    return work;
  };
  await Promise.all([0, 3, 5, 8].map(async after => {
    const { project, open } = await cut(after);
    const copies = await open();
    assert.deepEqual(state(project), joined, `Tras ${after} archivos se termina.`);
    assert.deepEqual([copies.joins.length, await join1(copies, 'claude')], [1, 'nothing']);
  }));
  await Promise.all([0, 4, 6, 9].map(async after => {
    const { project, open } = await cut(after);
    put(project, { 'b.txt': 'mío\n' });
    const copies = await open();
    assert.deepEqual([state(project), copies.joins.length], [{ ...start, 'b.txt': 'mío\n' }, 0], `Tras ${after} archivos se deshace.`);
    assert.equal(await join1(copies, 'claude'), 'clash');
    await copies.settle('claude', 'b.txt', 'folder');
    assert.equal(await join1(copies, 'claude'), 'ready');
    assert.deepEqual(state(project), { ...joined, 'b.txt': 'mío\n' });
  }));
});

/** Los programas de Git que abre algo. */
async function opened(run: () => Promise<unknown>): Promise<string[]> {
  const module = childProcess as { execFile: unknown }, real = module.execFile as (...all: unknown[]) => unknown, found: string[] = [];
  module.execFile = (...all: unknown[]) => {
    const args = all[1] as string[];
    found.push(args.find(word => /^[a-z]+(?:-[a-z]+)*$/.test(word))!);
    return real(...all);
  };
  syncBuiltinESMExports();
  try { await run(); return found; }
  finally { module.execFile = real; syncBuiltinESMExports(); }
}

test('unir abre pocos programas: con el equipo ocupado, cada uno espera su turno para arrancar', async t => {
  const { open } = workspace(t, Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`src/m${i}.ts`, lines(20)])));
  const copies = await open(), folders = { claude: await copies.create('claude'), codex: await copies.create('codex') };
  const edit = (id: 'claude' | 'codex', path: string) => put(folders[id], { [path]: read(folders[id], path) + `de ${id}\n` });
  let plan!: LiveReady;
  const prepare = async (id: string) => { const made = await copies.plan(id, id); assert.ok(made.kind === 'ready'); plan = made; };
  const most: Record<string, number> = {}, used: Record<string, string[]> = {};
  const count = async (step: string, limit: number, run: () => Promise<unknown>) => { most[step] = limit; used[step] = await opened(run); };

  edit('claude', 'src/m1.ts');
  await count('ver lo que lleva', 5, () => copies.pending('claude'));
  await count('preparar', 9, () => prepare('claude'));
  await count('probar cómo estaba antes', 6, () => copies.before('claude', plan, async () => {}));
  await count('unir', 3, () => copies.apply('claude', plan));
  edit('codex', 'src/m2.ts');
  await count('preparar con trabajo de otro ya unido', 16, () => prepare('codex'));
  await copies.apply('codex', plan);
  await count('recibir lo de otro', 8, () => copies.refresh('claude'));
  await count('nada que recibir', 2, () => copies.refresh('claude'));
  assert.deepEqual(Object.entries(used).flatMap(([step, list]) => list.length > most[step]! ? [`${step}: ${list.length} en vez de ${most[step]} (${list.join(' ')})`] : []), []);
});

test('lo que SQLite deja al lado de una base de datos ignorada tampoco sale de la copia', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', '.gitignore': '*.db\n' });
  sqlCut(join(project, 'app.db'), 'create table t(x)', "insert into t values ('de la persona')");
  const copies = await open(), folder = await copies.create('claude');
  assert.deepEqual([await copies.files(), copies.leftOut], [['.gitignore', 'a.txt'], []]);
  // Si llegara a la carpeta, la base de datos de la persona pasaría a ser esta.
  sqlCut(join(folder, 'app.db'), 'create table t(x)', "insert into t values ('de prueba')");
  put(folder, { 'b.txt': 'b\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.deepEqual(plan.files.map(file => file.path), ['b.txt']);
  // Descartar deja lo ignorado como está, entero.
  await copies.reset('claude');
  assert.deepEqual([rowsIn(folder, 'app.db'), await copies.pending('claude')], [['de prueba'], []]);
  // El agente borra la suya y deja lo de al lado. Un archivo cualquiera que se llame así sí es trabajo.
  unlinkSync(join(folder, 'app.db'));
  put(folder, { 'viaje-journal': 'x\n' });
  assert.deepEqual((await copies.pending('claude')).map(file => file.path), ['viaje-journal']);
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual(rowsIn(project, 'app.db'), ['de la persona']);
});

test('una base de datos del proyecto va entera aunque se ignore lo que tiene al lado', async t => {
  const { project, open } = workspace(t, { '.gitignore': '*-shm\n*-wal\n' });
  sql(join(project, 'app.db'), 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de la persona')");
  const copies = await open(), folder = await copies.create('claude');
  sqlCut(join(folder, 'app.db'), "insert into t values ('del agente')");
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual(rowsIn(project, 'app.db'), ['de la persona', 'del agente']);
  // Su programa sigue en marcha. Lo que quedó al lado con la primera unión no es de la persona.
  assert.deepEqual(await copies.refresh('claude'), []);
  sqlCut(join(folder, 'app.db'), "insert into t values ('después')");
  const next = await copies.plan('claude', 'Claude');
  assert.ok(next.kind === 'ready' && await copies.apply('claude', next));
  assert.deepEqual([next.kept, rowsIn(project, 'app.db')], [[], ['de la persona', 'del agente', 'después']]);
});

test('lo que la persona tiene al lado de su base de datos, si el proyecto lo ignora, ni sale de su carpeta ni se mezcla', async t => {
  const { project, open } = workspace(t, { '.gitignore': '*-shm\n*-wal\n' }), app = join(project, 'app.db'), beside = 'app (Claude).db';
  sql(app, 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
  sqlCut(app, "insert into t values ('de la persona')");
  const copies = await open(), folder = await copies.create('claude'), own = join(folder, 'app.db');
  const prepare = async () => { const plan = await copies.plan('claude', 'Claude'); assert.ok(plan.kind === 'ready'); return plan; };
  // Si el agente la recibiera, leerla y cerrarla ya sería trabajo suyo: SQLite pasa a la base de datos lo que tiene al lado.
  sql(own, 'select * from t');
  assert.deepEqual([rowsIn(own), await copies.pending('claude')], [['de antes'], []]);
  // Tampoco lo es tenerla abierta sin escribir.
  put(folder, { 'app.db-wal': '' });
  assert.deepEqual(await copies.pending('claude'), []);
  sql(own, "insert into t values ('del agente')");
  let plan = await prepare();
  assert.ok(await copies.apply('claude', plan));
  assert.deepEqual(plan.kept, [{ path: 'app.db', reason: 'binary', beside }]);
  assert.deepEqual([rowsIn(app), rowsIn(project, beside)], [['de antes', 'de la persona'], ['de antes', 'del agente']]);

  // La persona escribe en ella mientras se comprueba la unión.
  sql(app, "insert into t values ('más')");
  await copies.refresh('claude');
  sql(own, "insert into t values ('otra')");
  plan = await prepare();
  sqlCut(app, "insert into t values ('entretanto')");
  assert.deepEqual([plan.kept, await copies.apply('claude', plan)], [[], null]);
  assert.ok(await copies.apply('claude', await prepare()));
  assert.deepEqual(rowsIn(app), ['de antes', 'de la persona', 'más', 'entretanto']);
  assert.deepEqual(rowsIn(project, 'app (Claude 2).db'), ['de antes', 'de la persona', 'más', 'otra']);

  // Ni se quita una en la que ya ha escrito.
  sql(join(folder, 'nueva.db'), 'pragma journal_mode=wal', 'create table t(x)');
  const joined = await copies.apply('claude', await prepare());
  sqlCut(join(project, 'nueva.db'), "insert into t values ('de la persona')");
  assert.deepEqual(await copies.undo([joined!.id]), { kind: 'clash', files: ['nueva.db'], joinId: joined!.id });

  // Si la persona quita la suya y deja lo de al lado, tampoco cabe ahí otra: SQLite pasaría ese resto a ella.
  await copies.refresh('claude');
  for (const name of ['app.db', 'nueva.db']) { sqlCut(join(project, name), "insert into t values ('resto')"); unlinkSync(join(project, name)); }
  put(project, { 'otra.db-wal': readFileSync(app + '-wal'), 'app (Claude 3).db-wal': readFileSync(app + '-wal') });
  sql(own, "insert into t values ('la última')");
  sql(join(folder, 'otra.db'), 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de otra')");
  const rows = rowsIn(own);
  plan = await prepare();
  assert.ok(await copies.apply('claude', plan));
  assert.deepEqual(plan.kept, [{ path: 'app.db', reason: 'edited', beside: 'app (Claude 4).db' }, { path: 'otra.db', reason: 'edited', beside: 'otra (Claude).db' }]);
  assert.deepEqual([rowsIn(project, 'app (Claude 4).db'), rowsIn(project, 'otra (Claude).db')], [rows, ['de otra']]);
  assert.deepEqual(['app.db', 'nueva.db', 'otra.db'].filter(name => existsSync(join(project, name))), []);
});

test('si una parte de una base de datos es demasiado grande, no llega ninguna', async t => {
  const { project, open } = workspace(t, {});
  sql(join(project, 'app.db'), 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
  const copies = await open({ fileBytes: 100_000 }), folder = await copies.create('claude');
  sqlCut(join(folder, 'app.db'), 'create table u as select randomblob(200000)', 'pragma wal_checkpoint(truncate)', "insert into t values ('del agente')");
  put(folder, { 'a.txt': 'a\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.deepEqual([plan.files.map(file => file.path), plan.leftOut], [['a.txt'], [{ path: 'app.db', reason: 'large' }]]);
  assert.deepEqual(rowsIn(project, 'app.db'), ['de antes']);
});

test('una base de datos que cambian dos a la vez no se mezcla: quedan las dos, enteras', async t => {
  const { project, open } = workspace(t, {});
  const app = join(project, 'app.db');
  sql(app, 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
  const copies = await open(), [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
  // El servidor del agente se cortó: para Git, solo hay archivos nuevos al lado de la que cambió la persona.
  sqlCut(join(claude, 'app.db'), "insert into t values ('de Claude')");
  sql(app, "insert into t values ('de la persona')");
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.deepEqual(plan.kept, [{ path: 'app.db', reason: 'binary', beside: 'app (Claude).db' }]);
  assert.deepEqual([rowsIn(app), rowsIn(project, 'app (Claude).db')], [['de antes', 'de la persona'], ['de antes', 'de Claude']]);

  // Tenerla abierta sin escribir no es cambiarla.
  await copies.refresh('codex');
  sqlCut(join(codex, 'app.db'), "insert into t values ('de Codex')");
  put(project, { 'app.db-wal': '', 'app.db-shm': Buffer.alloc(32768) });
  const next = await copies.plan('codex', 'Codex');
  assert.ok(next.kind === 'ready');
  const joined = await copies.apply('codex', next);
  assert.deepEqual([next.kept, rowsIn(app)], [[], ['de antes', 'de la persona', 'de Codex']]);

  // Quitar la unión tampoco puede dejar a medias lo que se haya escrito después.
  sql(app, "insert into t values ('de después')");
  assert.deepEqual(await copies.undo([joined!.id]), { kind: 'clash', files: ['app.db'], joinId: joined!.id });
  assert.deepEqual(rowsIn(app), ['de antes', 'de la persona', 'de Codex', 'de después']);

  // Uno la borra y otro la cambia: queda la cambiada, entera.
  for (const [mine, other] of [[project, claude], [claude, project]]) {
    await copies.refresh('claude');
    for (const name of readdirSync(mine!)) if (name.startsWith('app.db')) unlinkSync(join(mine!, name));
    sqlCut(join(other!, 'app.db'), "insert into t values ('más')");
    // Al preparar la unión, la copia ya recibe el resultado.
    const rows = rowsIn(other!, 'app.db'), last = await copies.plan('claude', 'Claude');
    if (last.kind === 'ready') await copies.apply('claude', last);
    assert.deepEqual([rowsIn(app), last.kind === 'ready' ? last.kept : []], [rows, last.kind === 'ready' ? [{ path: 'app.db', reason: 'edited' }] : []]);
  }
});

test('abrir y cerrar una base de datos no es cambiarla, aunque SQLite pase a ella lo que tenía al lado', async t => {
  const many = "with recursive n(i) as (select 1 union all select i + 1 from n where i < 400) insert into t select 'relleno ' || i || printf('%200s', '') from n";
  // Al lado puede quedar también algo de antes, o de un guardado que no terminó. Y con lo que hay ahí puede encoger.
  const small = [many, 'pragma wal_checkpoint(truncate)', "delete from t where x like 'relleno%'", 'vacuum'];
  for (const orders of [[], [many, 'pragma wal_checkpoint(restart)', "insert into t values ('último')"], [many, 'pragma cache_size=1', 'begin', "update t set x = 'a medias'"], small]) {
    const { project, open } = workspace(t, {}), app = join(project, 'app.db');
    sqlCut(app, 'create table t(x)', "insert into t values ('de antes')", ...orders);
    const copies = await open(), own = join(await copies.create('claude'), 'app.db');
    sql(own, 'select * from t');
    sqlCut(app, "insert into t values ('de la persona')");
    assert.equal(await join1(copies, 'claude'), 'nothing');
    assert.deepEqual([rowsIn(app).at(-1), rowsIn(own), readdirSync(project)], ['de la persona', rowsIn(app), ['app.db', 'app.db-shm', 'app.db-wal']]);

    sql(app, 'select * from t');
    sqlCut(own, "insert into t values ('del agente')");
    const rows = rowsIn(own);
    assert.equal(await join1(copies, 'claude'), 'ready');
    assert.deepEqual([rowsIn(app), copies.joins[0]!.kept], [rows, undefined]);
  }
});

test('mover una base de datos no separa lo que cada uno hizo con ella', async t => {
  const suyo = "insert into t values ('de quien la mueve')", del = "insert into t values ('del otro')";
  type Way = { mover: 'agente' | 'persona'; to?: string; there?: (path: string) => void; write?: typeof sql; begin?: typeof sql; ignore?: string; also?: string };
  const run = async ({ mover, to = 'datos/app.db', there, write = sqlCut, begin = sql, ignore = '', also }: Way) => {
    const { project, open } = workspace(t, { '.gitignore': ignore, 'data/main.py': 'x\n' });
    begin(join(project, 'data/app.db'), 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
    const copies = await open(), folder = await copies.create('claude'), [one, other] = mover === 'agente' ? [folder, project] : [project, folder];
    const move = (root: string, path: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      for (const name of readdirSync(join(root, 'data'))) if (name.startsWith('app.db')) renameSync(join(root, 'data', name), join(root, path + name.slice('app.db'.length)));
    };
    move(one, to);
    there?.(join(one, to));
    if (also) move(other, also);
    write(join(other, also ?? 'data/app.db'), del);
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready' ? await copies.apply('claude', plan) : plan.kind === 'nothing');
    const found = (readdirSync(project, { recursive: true }) as string[]).filter(name => name.endsWith('.db')).map(name => name.replaceAll('\\', '/')).sort();
    return [plan.kind === 'ready' ? plan.kept : [], Object.fromEntries(found.map(name => [name, rowsIn(project, name)]))];
  };
  const theirs = ['de antes', 'del otro'], own = ['de antes', 'de quien la mueve'];
  for (const mover of ['agente', 'persona'] as const) {
    // Quien la movió no escribió en ella: lo del otro va al sitio nuevo, que es donde la busca el código.
    for (const [to, there] of [['datos/app.db', undefined], ['data/tienda.db', (path: string) => sql(path, 'select * from t')]] as const) {
      assert.deepEqual(await run({ mover, to, there, begin: sqlCut }), [[], { [to]: theirs }]);
    }
    // Si escribieron los dos, quedan las dos ahí. También si cambió de nombre.
    const [mine, agent] = mover === 'agente' ? [theirs, own] : [own, theirs];
    for (const [name, one, other] of [['datos/app', sql, sql], ['datos/app', sqlCut, sql], ['datos/app', sql, sqlCut], ['data/tienda', sqlCut, sql]] as const) {
      const to = name + '.db', beside = name + ' (Claude).db';
      assert.deepEqual(await run({ mover, to, there: path => one(path, suyo), write: other }), [[{ path: to, reason: 'binary', beside }], { [to]: mine, [beside]: agent }]);
    }
    // Lo que la persona tiene al lado, si se ignora, no lo sabe Git y no se puede llevar: se queda donde está, con la suya.
    const ignored = { mover, ignore: '*-wal\n*-shm\n', ...(mover === 'persona' && { there: (path: string) => sqlCut(path, suyo), write: sql }) };
    assert.deepEqual(await run(ignored), [[{ path: 'data/app.db', reason: 'edited' }], { 'data/app.db': theirs, 'datos/app.db': mover === 'persona' ? own : ['de antes'] }]);
    // Los dos la movieron: al mismo sitio, es una; cada uno al suyo, son dos.
    assert.deepEqual(await run({ mover, also: 'datos/app.db' }), [[], { 'datos/app.db': theirs }]);
    assert.deepEqual(await run({ mover, also: 'base/app.db', there: path => sqlCut(path, suyo) }), [[], { 'base/app.db': theirs, 'datos/app.db': own }]);
    // Otra con el mismo nombre no es la misma.
    const fresh = "with recursive n(i) as (select 1 union all select i + 1 from n where i < 300) insert into t select 'otra ' || i || hex(randomblob(200)) from n";
    const [kept, found] = await run({ mover, there: path => { rmSync(path); sql(path, 'pragma journal_mode=wal', 'create table t(x)', fresh); } }) as [unknown, Record<string, string[]>];
    assert.deepEqual([kept, found['data/app.db'], found['datos/app.db']!.length], [[{ path: 'data/app.db', reason: 'edited' }], theirs, 300]);
  }
});

/** Varios casos a la vez, de pocos en pocos. */
async function each<T>(cases: readonly T[], check: (item: T) => Promise<void>, size = 5) {
  for (let i = 0; i < cases.length; i += size) await Promise.all(cases.slice(i, i + size).map(check));
}

/** Los archivos de las bases de datos de una carpeta. */
const databaseFiles = (root: string) => (readdirSync(root, { recursive: true }) as string[]).map(name => name.replaceAll('\\', '/')).filter(name => /\.db/.test(name)).sort();
/** Lo que contiene cada una. */
const everyRow = (root: string) => Object.fromEntries(databaseFiles(root).filter(name => name.endsWith('.db')).map(name => [name, rowsIn(root, name)]));

test('lo que una base de datos tiene al lado va con ella o no va', async t => {
  const table = ['pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')"], row = (text: string) => `insert into t values ('${text}')`;
  type Way = { ignore?: string; begin?: typeof sql; agent: (folder: string) => void; person?: (project: string) => void; undo?: boolean; loose?: string[] };
  const run = async ({ ignore = '', begin = sql, agent, person, undo, loose = [] }: Way) => {
    const { project, open } = workspace(t, { '.gitignore': ignore, 'data/main.py': 'x\n', 'uno/main.py': 'x\n' });
    for (const name of ['app.db', 'uno/app.db']) begin(join(project, name), ...table);
    const before = databaseFiles(project), copies = await open(), folder = await copies.create('claude');
    agent(folder);
    person?.(project);
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready');
    const joined = await copies.apply('claude', plan), files = databaseFiles(project);
    assert.ok(joined);
    // Suelto estropearía la base de datos que se pusiera después en su sitio, también en la copia. El «-shm» no: SQLite lo rehace.
    const alone = (names: string[]) => names.filter(name => name.endsWith('-wal') && !names.includes(name.slice(0, -4)));
    assert.deepEqual([alone(files), alone(databaseFiles(folder))], [loose, []]);
    const rows = Object.fromEntries(files.filter(name => name.endsWith('.db')).map(name => [name, rowsIn(project, name)]));
    if (undo) assert.deepEqual([(await copies.undo([joined.id])).kind, databaseFiles(project)], ['undone', before]);
    return [plan.kept, rows];
  };
  const move = (...pairs: string[][]) => (folder: string) => { for (const [from, to] of pairs) renameSync(join(folder, from!), join(folder, to!)); };
  const other = { 'uno/app.db': ['de antes'] }, to = 'data/app.db', beside = 'data/app (Claude).db', moved = move(['app.db', to]);
  const cut = (folder: string) => sqlCut(join(folder, 'app.db'), row('del agente')), cases: [Way, unknown, Record<string, string[]>][] = [];
  for (const ignore of ['', '*-wal\n*-shm\n']) cases.push(
    // El agente quitó solo el archivo principal.
    [{ ignore, undo: true, agent: folder => { cut(folder); unlinkSync(join(folder, 'app.db')); } }, [], other],
    // O lo movió: lo que había escrito va con él, salvo que ya haya escrito en el sitio nuevo. Leerla no es escribir.
    [{ ignore, undo: true, agent: folder => { cut(folder); moved(folder); } }, [], { ...other, [to]: ['de antes', 'del agente'] }],
    [{ ignore, agent: folder => { cut(folder); moved(folder); put(folder, { [to + '-wal']: '', [to + '-shm']: Buffer.alloc(32768) }); } }, [], { ...other, [to]: ['de antes', 'del agente'] }],
    ...[sql, sqlCut].map((write): typeof cases[number] => [{ ignore, agent: folder => { cut(folder); moved(folder); write(join(folder, to), row('allí')); } }, [], { ...other, [to]: ['de antes', 'allí'] }]),
  );
  // Lo de al lado era de la persona. Después lo pasa a su base de datos, o no, o escribe más.
  const app = (project: string) => join(project, 'app.db');
  for (const [person, more] of [[undefined, []], [(project: string) => sql(app(project), 'select * from t'), []], [(project: string) => sql(app(project), row('más')), ['más']]] as const) {
    cases.push([{ begin: sqlCut, agent: moved, person }, [], { ...other, [to]: ['de antes', ...more] }]);
  }
  // Si el agente escribió en el sitio nuevo sin eso, a la suya le falta: quedan las dos. Da igual cuánto escribiera, que es lo que decide
  // si Git la reconoce.
  const bulk = (name: string, n: number) => `create table ${name}(x); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${n}) insert into ${name} select hex(randomblob(200)) from n`;
  const full = (path: string, ...orders: string[]) => { sql(path, ...orders, bulk('u', 60)); sqlCut(path, row('al lado')); };
  const pending = ['de antes', 'al lado'], whole = move(...['', '-wal', '-shm'].map(end => ['app.db' + end, to + end]));
  for (const n of [1, 300]) {
    const agent = (folder: string) => { moved(folder); sql(join(folder, to), row('allí'), bulk('v', n)); }, there = ['de antes', 'allí'], rest = { 'uno/app.db': pending };
    for (const [person, more] of [[undefined, []], [(project: string) => sql(app(project), 'select * from t'), []], [(project: string) => sql(app(project), row('más')), ['más']]] as const) {
      cases.push([{ begin: full, agent, person, undo: !person }, [{ path: 'app.db', reason: 'edited' }], { ...rest, 'app.db': [...pending, ...more], [to]: there }]);
    }
    cases.push([{ begin: full, agent, person: whole }, [{ path: to, reason: 'binary', beside }], { ...rest, [to]: pending, [beside]: there }]);
  }
  // Quitarla es otra cosa, aunque deje atrás eso y haya una copia de antes.
  const copied = (path: string, ...orders: string[]) => { full(path, ...orders); cpSync(path, path + '.bak'); };
  cases.push([{ begin: copied, undo: true, agent: folder => unlinkSync(join(folder, 'app.db')) }, [], { 'uno/app.db': pending }]);
  // Apartarla con cualquier nombre, o encima de otra, no es quitarla: lo que tenía al lado no llegó allí.
  const over = (folder: string) => { for (const end of ['-wal', '-shm']) unlinkSync(join(folder, 'uno/app.db' + end)); move(['app.db', 'uno/app.db'])(folder); };
  for (const [agent, kept] of [[move(['app.db', 'app.db.old']), pending], [over, ['de antes']]] as const) {
    cases.push([{ begin: full, undo: true, agent }, [{ path: 'app.db', reason: 'edited' }], { 'app.db': pending, 'uno/app.db': [...kept] }]);
  }
  // La persona también movió solo el archivo principal. Lo que dejó atrás es suyo, y no deja que Git cruce las dos que hay ahora.
  const person = (write?: typeof sql) => (project: string) => { sqlCut(app(project), row('atrás')); moved(project); write?.(join(project, to), row('de la persona')); };
  const left = { ignore: '*-wal\n*-shm\n', loose: ['app.db-wal'] }, theirs = (folder: string) => { moved(folder); sqlCut(join(folder, to), row('del agente')); };
  cases.push(
    [{ ...left, agent: theirs, person: person(sql) }, [{ path: to, reason: 'binary', beside }], { ...other, [to]: ['de antes', 'de la persona'], [beside]: ['de antes', 'del agente'] }],
    [{ ...left, agent: theirs, person: person(sqlCut) }, [{ path: to, reason: 'binary', beside }], { ...other, [to]: ['de antes', 'de la persona'], [beside]: ['de antes', 'del agente'] }],
    [{ ...left, agent: theirs, person: person() }, [], { ...other, [to]: ['de antes', 'del agente'] }],
    [{ ...left, agent: folder => { moved(folder); put(folder, { 'data/main.py': 'y\n' }); }, person: person(sql) }, [], { ...other, [to]: ['de antes', 'de la persona'] }],
  );
  // Si el agente siguió con ella donde estaba, la suya no puede quedarse junto a eso.
  cases.push([{ ...left, agent: cut, person: person(sql) }, [{ path: 'app.db', reason: 'edited', beside: 'app (Claude).db' }],
    { ...other, [to]: ['de antes', 'de la persona'], 'app (Claude).db': ['de antes', 'del agente'] }]);
  await each(cases, async ([way, kept, rows]) => assert.deepEqual(await run(way), [kept, rows]));

  // Lo que no es de una base de datos, aunque se llame parecido, y lo que ya estaba suelto no se tocan.
  const plain = workspace(t, { dev: 'uno\n', 'dev-journal': 'uno\n', 'resto.db-wal': 'resto' }), alike = await plain.open();
  unlinkSync(join(await alike.create('claude'), 'dev'));
  put(plain.project, { 'b.txt': 'persona\n' });
  const only = await alike.plan('claude', 'Claude');
  assert.deepEqual(only.kind === 'ready' && only.files.map(({ path }) => path), ['dev']);

  // Lo que la persona tenía suelto vuelve si se quita la unión.
  const { project, open } = workspace(t, { 'app.db-wal': 'resto' }), copies = await open();
  sql(join(await copies.create('claude'), 'app.db'), ...table);
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  const joined = await copies.apply('claude', plan);
  assert.deepEqual([databaseFiles(project), (await copies.undo([joined!.id])).kind, databaseFiles(project), read(project, 'app.db-wal')], [['app.db'], 'undone', ['app.db-wal'], 'resto']);
});

test('si varias bases de datos empiezan iguales, lo que el agente dejó atrás no pasa a otra', async t => {
  const table = ['pragma journal_mode=wal', 'create table t(x)'], row = (text: string) => `insert into t values ('${text}')`;
  const run = async (begin: (project: string) => void, same: [string, string], agent: (folder: string) => void) => {
    const { project, open } = workspace(t, { 'data/a.txt': 'a\n' });
    begin(project);
    assert.deepEqual(readFileSync(join(project, same[0])), readFileSync(join(project, same[1])));
    const copies = await open(), folder = await copies.create('claude');
    agent(folder);
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
    return { kept: plan.kept, places: [project, folder] };
  };
  // Recién creadas, todo lo que tienen está al lado. Movidas sin eso, no se sabe cuál es cuál: cada una se queda donde estaba.
  const twins = await run(project => { for (const name of ['a', 'b']) sqlCut(join(project, name + '.db'), 'create table t(x)', row('en ' + name)); }, ['a.db', 'b.db'], folder => {
    for (const [from, to] of [['a', '2'], ['b', '1']] as const) renameSync(join(folder, from + '.db'), join(folder, `data/${to}.db`));
  });
  assert.deepEqual(twins.kept, ['a.db', 'b.db'].map(path => ({ path, reason: 'edited' })));
  for (const at of twins.places) {
    assert.deepEqual([rowsIn(at, 'a.db'), rowsIn(at, 'b.db'), databaseFiles(at).filter(name => name.startsWith('data/'))], [['en a'], ['en b'], ['data/1.db', 'data/2.db']]);
  }
  // Si una conserva el nombre, la otra es la que queda.
  const named = await run(project => { for (const name of ['app', 'base']) sqlCut(join(project, name + '.db'), 'create table t(x)', row('en ' + name)); }, ['app.db', 'base.db'], folder => {
    for (const [from, to] of [['base', 'a'], ['app', 'app']] as const) renameSync(join(folder, from + '.db'), join(folder, `data/${to}.db`));
  });
  assert.deepEqual([named.kept, ...named.places.map(at => [databaseFiles(at).filter(name => name.endsWith('.db')), rowsIn(at, 'data/app.db'), rowsIn(at, 'data/a.db')])],
    [[], ...named.places.map(() => [['data/a.db', 'data/app.db'], ['en app'], ['en base']])]);
  // Pero no si se llamaban igual.
  const alike = await run(project => {
    for (const name of ['app.db', 'uno/app.db']) { put(project, { 'uno/a.txt': 'a\n' }); sqlCut(join(project, name), 'create table t(x)', row('en ' + name)); }
  }, ['app.db', 'uno/app.db'], folder => { renameSync(join(folder, 'uno/app.db'), join(folder, 'data/otra.db')); renameSync(join(folder, 'app.db'), join(folder, 'data/app.db')); });
  assert.deepEqual(alike.kept, ['app.db', 'uno/app.db'].map(path => ({ path, reason: 'edited' })));
  for (const at of alike.places) assert.deepEqual([rowsIn(at, 'app.db'), rowsIn(at, 'uno/app.db')], [['en app.db'], ['en uno/app.db']]);
  // Ni si además hizo una copia de ella.
  const copied = await run(project => sqlCut(join(project, 'app.db'), 'create table t(x)', row('en app')), ['app.db', 'app.db'], folder => {
    cpSync(join(folder, 'app.db'), join(folder, 'data/1.db'));
    renameSync(join(folder, 'app.db'), join(folder, 'data/2.db'));
  });
  assert.deepEqual([copied.kept, ...copied.places.map(at => [rowsIn(at, 'app.db'), databaseFiles(at).filter(name => name.startsWith('data/'))])],
    [[{ path: 'app.db', reason: 'edited' }], ...copied.places.map(() => [['en app'], ['data/1.db', 'data/2.db']])]);
  // Lo que dejó atrás puede ser solo suyo.
  const closed = await run(project => { sql(join(project, 'a.db'), ...table); cpSync(join(project, 'a.db'), join(project, 'b.db')); }, ['a.db', 'b.db'], folder => {
    sqlCut(join(folder, 'a.db'), row('del agente'));
    for (const [from, to] of [['a', '2'], ['b', '1']] as const) renameSync(join(folder, from + '.db'), join(folder, `data/${to}.db`));
  });
  assert.deepEqual([closed.kept, ...closed.places.map(everyRow)], [[{ path: 'a.db', reason: 'edited' }], ...closed.places.map(() => ({ 'a.db': ['del agente'], 'data/1.db': [], 'data/2.db': [] }))]);
  // Una nació copiando otra. Si el agente la quita y hace una más con la misma plantilla, no es ella.
  const begin = (project: string) => { sql(join(project, 'plantilla.db'), ...table); cpSync(join(project, 'plantilla.db'), join(project, 'app.db')); sqlCut(join(project, 'app.db'), row('un cliente')); };
  const fresh = await run(begin, ['app.db', 'plantilla.db'], folder => { unlinkSync(join(folder, 'app.db')); cpSync(join(folder, 'plantilla.db'), join(folder, 'demo.db')); });
  assert.deepEqual(fresh.kept, [{ path: 'app.db', reason: 'edited' }]);
  for (const at of fresh.places) assert.deepEqual(['app.db', 'demo.db', 'plantilla.db'].map(name => rowsIn(at, name)), [['un cliente'], [], []]);
});

test('si varias bases de datos empiezan iguales, lo que escribe la persona no pasa a otra', async t => {
  const table = ['pragma journal_mode=wal', 'create table t(x)'], row = "insert into t values ('de la persona')";
  // Movidas, se sabe cuál es cuál por el nombre o porque no hay otra posible. Si no, la de la persona se queda en su sitio y se dice.
  const cases: [Record<string, string>, string, unknown[], string?][] = [
    [{ 'uno/app.db': 'data/1.db', 'dos/app.db': 'data/2.db' }, 'uno/app.db', [{ path: 'uno/app.db', reason: 'edited' }]],
    [{ 'uno/app.db': 'data/app.db', 'dos/app.db': 'data/2.db' }, 'uno/app.db', [{ path: 'uno/app.db', reason: 'edited' }]],
    [{ 'uno/app.db': 'data/app.db' }, 'data/app.db', []], [{ 'uno/app.db': 'data/2.db' }, 'uno/app.db', [{ path: 'uno/app.db', reason: 'edited' }]],
    [{ 'uno/app.db': 'data/app.db', 'otra.db': 'data/1.db' }, 'data/app.db', []],
    // Lo mismo si lo que movió fue la carpeta de todas.
    [{ 'uno/app.db': 'data/uno/app.db', 'dos/app.db': 'data/dos/app.db' }, 'data/uno/app.db', []],
  ];
  // Las que ya se sabe adónde fueron no confunden a las demás.
  const all = { 'uno/app.db': 'data/uno/app.db', 'dos/app.db': 'data/app.db', 'otra.db': 'data/1.db' };
  for (const [from, to] of Object.entries(all)) cases.push([all, to, [], from]);
  // Que el agente escribiera además en ellas, o solo en esa, no lo aclara.
  await each(cases.flatMap(one => ['', 'en esa', 'en todas'].map(where => ({ one, where }))), async ({ one: [moves, at, kept, own = 'uno/app.db'], where }) => {
    const writes = (name: string) => where === 'en todas' || where === 'en esa' && name === own;
    const { project, open } = workspace(t, { 'data/a.txt': 'a\n', 'uno/a.txt': 'a\n', 'dos/a.txt': 'a\n' });
    sql(join(project, 'uno/app.db'), ...table);
    for (const name of ['dos/app.db', 'otra.db']) cpSync(join(project, 'uno/app.db'), join(project, name));
    const copies = await open(), folder = await copies.create('claude');
    sql(join(project, own), row);
    for (const [from, to] of Object.entries(moves)) {
      if (writes(from)) sql(join(folder, from), `insert into t values ('en ${from}')`);
      mkdirSync(dirname(join(folder, to)), { recursive: true });
      renameSync(join(folder, from), join(folder, to));
    }
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
    const wanted: Record<string, string[]> = { 'uno/app.db': [], 'dos/app.db': [], 'otra.db': [] }, both = writes(own) && at !== own;
    for (const [from, to] of Object.entries(moves)) { delete wanted[from]; wanted[to] = writes(from) ? ['en ' + from] : []; }
    const beside = `${at.slice(0, -3)} (Claude).db`;
    if (both) wanted[beside] = wanted[at]!;
    wanted[at] = ['de la persona'];
    assert.deepEqual([plan.kept, everyRow(project)], [both ? [{ path: at, reason: 'binary', beside }] : kept, wanted]);
  });
  // Si los dos las movieron, cada una se queda donde la puso cada uno.
  const { project, open } = workspace(t, { 'data/a.txt': 'a\n', 'uno/a.txt': 'a\n', 'suyo/a.txt': 'a\n' });
  sql(join(project, 'uno/app.db'), ...table);
  cpSync(join(project, 'uno/app.db'), join(project, 'app.db'));
  const copies = await open(), folder = await copies.create('claude');
  for (const [root, to] of [[project, 'suyo'], [folder, 'data']] as const) for (const [name, short] of [['uno/app.db', '2'], ['app.db', '1']] as const) renameSync(join(root, name), join(root, to, short + '.db'));
  sql(join(project, 'suyo/2.db'), row);
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.deepEqual([plan.kept, everyRow(project)], [[], { 'data/1.db': [], 'data/2.db': [], 'suyo/1.db': [], 'suyo/2.db': ['de la persona'] }]);
  // Si escribió mucho en la que movió, se le pueden parecer más otra que sigue ahí, la copia que hizo de esa o una que ya se sabe adónde fue.
  const near = workspace(t, { 'a.txt': 'a\n' }), at = (name: string) => join(near.project, name);
  const fill = (tag: string, count: number) => `with recursive c(i) as (select 1 union all select i + 1 from c where i < ${count}) insert into t select printf('${tag} %d %040d', i, i) from c`;
  sql(at('a.db'), ...table, fill('base', 200));
  for (const name of ['b.db', 'c.db']) cpSync(at('a.db'), at(name));
  const retouch = (from: string, to: string) => `update t set x = replace(x, '${from}', '${to}') where rowid % 10 = 0`;
  sql(at('c.db'), retouch('base', 'suya'));
  const others = await near.open(), its = await others.create('claude');
  cpSync(join(its, 'a.db'), join(its, 'copia.db'));
  put(its, { 'data/a.txt': 'a\n' });
  for (const [from, to] of [['b.db', 'data/b.db'], ['c.db', 'otra.db']] as const) renameSync(join(its, from), join(its, to));
  sql(join(its, 'otra.db'), retouch('suya', 'base'), fill('del agente', 100));
  sql(at('c.db'), row);
  const last = await others.plan('claude', 'Claude');
  assert.ok(last.kind === 'ready' && await others.apply('claude', last));
  assert.deepEqual([last.kept, Object.entries(everyRow(near.project)).map(([name, rows]) => `${name}: ${rows.length}`).sort()],
    [[{ path: 'otra.db', reason: 'binary', beside: 'otra (Claude).db' }], ['a.db: 200', 'copia.db: 200', 'data/b.db: 200', 'otra (Claude).db: 300', 'otra.db: 201']]);
});

test('una base de datos que uno quita y el otro mueve sigue donde está ahora, aunque haya otra igual', async t => {
  const row = (text: string) => `insert into t values ('${text}')`, kept = (path: string) => ({ path, reason: 'edited' });
  type Moves = Record<string, string | null>;
  const cases: { agent: Moves; person: Moves; write?: boolean; kept: unknown[]; rows: Record<string, string[]> }[] = [
    { agent: { a: null, b: 'data/b' }, person: { a: 'suyo/a', b: 'suyo/b' }, kept: [kept('suyo/a.db')], rows: { 'data/b.db': ['en b'], 'suyo/a.db': ['en a'], 'suyo/b.db': ['en b'] } },
    { agent: { a: null, b: 'data/1' }, person: { a: 'suyo/2', b: 'suyo/3' }, kept: [kept('suyo/2.db')], rows: { 'data/1.db': ['en b'], 'suyo/2.db': ['en a'], 'suyo/3.db': ['en b'] } },
    { agent: { a: 'data/a', b: 'data/b' }, person: { a: null, b: 'suyo/b' }, kept: [kept('data/a.db')], rows: { 'data/a.db': ['en a'], 'data/b.db': ['en b'], 'suyo/b.db': ['en b'] } },
    { agent: { a: null, b: 'data/b' }, person: { a: null, b: 'suyo/b' }, kept: [], rows: { 'data/b.db': ['en b'], 'suyo/b.db': ['en b'] } },
    // La segunda versión de la otra tampoco es ella.
    { agent: { a: null }, person: { a: 'suyo/a' }, write: true, kept: [{ path: 'b.db', reason: 'binary', beside: 'b (Claude).db' }, kept('suyo/a.db')],
      rows: { 'b (Claude).db': ['en b', 'del agente'], 'b.db': ['en b', 'de la persona'], 'suyo/a.db': ['en a'] } },
  ];
  await each(cases, async ({ agent, person, write, kept, rows }) => {
    const { project, open } = workspace(t, { 'a.txt': 'a\n', 'data/a.txt': 'a\n', 'suyo/a.txt': 'a\n' });
    // Recién creadas, el archivo principal es el mismo, y todo lo que tienen está al lado.
    for (const name of ['a', 'b']) sqlCut(join(project, name + '.db'), 'create table t(x)', row('en ' + name));
    assert.deepEqual(readFileSync(join(project, 'a.db')), readFileSync(join(project, 'b.db')));
    const copies = await open(), folder = await copies.create('claude');
    for (const [root, moves, text] of [[folder, agent, 'del agente'], [project, person, 'de la persona']] as const) {
      if (write) sqlCut(join(root, 'b.db'), row(text));
      for (const [from, to] of Object.entries(moves)) for (const end of ['.db', '.db-wal', '.db-shm']) {
        if (to) renameSync(join(root, from + end), join(root, to + end)); else unlinkSync(join(root, from + end));
      }
    }
    put(folder, { 'a.txt': 'b\n' });
    const before = databaseFiles(project), plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready');
    const joined = await copies.apply('claude', plan);
    assert.deepEqual([plan.kept, everyRow(project)], [kept, rows]);
    assert.deepEqual([(await copies.undo([joined!.id])).kind, databaseFiles(project)], ['undone', before]);
  });
});

test('al quitar una unión no se decide por quien después movió o quitó la misma base de datos', async t => {
  type Moves = Record<string, string | null>;
  // Adónde lleva cada uno las bases que toca, y `null` si la quita. `wrote`: el agente escribió antes en ellas. `write`: la persona, después.
  // Hay otra igual, `b.db`, salvo con `alone`. `ignore`: el proyecto ignora lo que tienen al lado.
  const cases: { agent: Moves; then: Moves; wrote?: typeof sql; write?: string[]; alone?: boolean; ignore?: boolean; undone?: Record<string, string[]> }[] = [
    { agent: { a: 'data/a' }, then: { 'data/a': 'suyo/a' } },
    { agent: { a: 'data/a' }, then: { 'data/a': 'suyo/a' }, write: ['suyo/a.db'] },
    { agent: { a: 'data/a' }, then: { 'data/a': null } },
    { agent: { a: 'data/1', b: 'data/2' }, then: { 'data/1': 'suyo/3', 'data/2': 'suyo/4' } },
    { agent: { a: 'data/1', b: 'data/2' }, then: { 'data/1': null } },
    { agent: { a: 'data/1', b: 'data/2' }, then: { 'data/1': 'suyo/3' } },
    { agent: { a: 'data/1', b: 'data/2' }, then: { 'data/1': 'suyo/3', 'data/2': 'suyo/4' }, wrote: sql, write: ['suyo/3.db', 'suyo/4.db'] },
    // En otro sitio, Git ya no ve lo de al lado, y lo que queda es igual que la otra.
    { agent: { a: 'data/a' }, then: { 'data/a': 'suyo/a' }, wrote: sqlCut, ignore: true },
    { agent: { a: 'data/a' }, then: { 'data/a': null }, wrote: sqlCut, ignore: true },
    { agent: { nueva: 'data/a' }, then: { 'data/a': 'suyo/a' }, wrote: sqlCut, ignore: true },
    // De vuelta en su sitio, o en el nuevo con más cosas dentro, sí se sabe. Y quitar una que hizo el agente no es trabajar encima.
    { agent: { a: 'data/a' }, then: { 'data/a': 'a' }, undone: { 'a.db': ['de las dos'], 'b.db': ['de las dos'] } },
    { agent: { a: 'data/a' }, then: { 'data/a': 'a' }, wrote: sqlCut, alone: true, undone: { 'a.db': ['de las dos'] } },
    { agent: { a: 'data/a' }, then: {}, write: ['data/a.db'], undone: { 'a.db': ['de las dos', 'de la persona'], 'b.db': ['de las dos'] } },
    { agent: { nueva: 'data/a' }, then: { 'data/a': null }, undone: { 'a.db': ['de las dos'], 'b.db': ['de las dos'] } },
  ];
  await each(cases, async ({ agent, then, wrote, write, alone, ignore, undone }) => {
    const { project, open } = workspace(t, { '.gitignore': ignore ? '*-wal\n*-shm\n' : '', 'data/a.txt': 'a\n', 'suyo/a.txt': 'a\n' }), row = (text: string) => `insert into t values ('${text}')`;
    sql(join(project, 'a.db'), 'pragma journal_mode=wal', 'create table t(x)', row('de las dos'), 'create table grande as select randomblob(40000) x');
    if (!alone) cpSync(join(project, 'a.db'), join(project, 'b.db'));
    const copies = await open(), folder = await copies.create('claude');
    const move = (root: string, moves: Moves) => {
      for (const [from, to] of Object.entries(moves)) for (const end of ['.db', '.db-wal', '.db-shm']) {
        if (!existsSync(join(root, from + end))) continue;
        if (to) renameSync(join(root, from + end), join(root, to + end)); else unlinkSync(join(root, from + end));
      }
    };
    if ('nueva' in agent) cpSync(join(folder, 'b.db'), join(folder, 'nueva.db'));
    if (wrote) for (const name of Object.keys(agent)) wrote(join(folder, name + '.db'), row('del agente'));
    move(folder, agent);
    assert.equal(await join1(copies, 'claude'), 'ready');
    move(project, then);
    for (const path of write ?? []) sqlCut(join(project, path), row('de la persona'));
    const before = everyRow(project), [id] = copies.joins.map(join => join.id), result = await copies.undo([id!]);
    assert.deepEqual([result.kind, everyRow(project)], undone ? ['undone', undone] : ['clash', before]);
  });
});

test('el «-journal» que un programa deja ya terminado no cuenta como algo suyo; a medias, sí', async t => {
  // SQLite lo deja, con el principio en blanco, si el programa le pide no borrarlo.
  const persist = 'pragma journal_mode=persist', { project, open } = workspace(t, { '.gitignore': '*-journal\n' }), app = join(project, 'app.db'), beside = 'app (Claude).db';
  sql(app, persist, 'create table t(x)', "insert into t values ('de antes')");
  assert.equal(readFileSync(app + '-journal')[0], 0);
  const copies = await open(), folder = await copies.create('claude'), own = join(folder, 'app.db');
  const unite = async () => {
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
    return plan.kept;
  };
  sql(own, "insert into t values ('del agente')");
  assert.deepEqual([await unite(), rowsIn(app), databaseFiles(project)], [[], ['de antes', 'del agente'], ['app.db', 'app.db-journal']]);
  // Un programa que se corta justo antes de escribir en su base de datos: al abrirla, SQLite la deja como dice ahí.
  await copies.refresh('claude');
  const before = readFileSync(app), db = new DatabaseSync(app);
  let pending = Buffer.alloc(0);
  try {
    for (const order of [persist, 'pragma cache_size=1', 'begin', 'insert into t select zeroblob(3000) from (values (1), (2), (3), (4), (5), (6), (7), (8), (9))']) db.exec(order);
    pending = readFileSync(app + '-journal');
  } finally { db.close(); }
  assert.notEqual(pending[0], 0);
  writeFileSync(app, before);
  writeFileSync(app + '-journal', pending);
  sql(own, "insert into t values ('otra')");
  assert.deepEqual([await unite(), rowsIn(app), rowsIn(project, beside)], [[{ path: 'app.db', reason: 'binary', beside }], ['de antes', 'del agente'], ['de antes', 'del agente', 'otra']]);
});

test('quitar a la vez varias uniones no toma por ajeno lo que una de ellas dejó al lado de una base de datos', async t => {
  const table = ['pragma journal_mode=wal', 'create table if not exists t(x)'], row = (text: string) => `insert into t values ('${text}')`;
  for (const [ignore, begin] of [['*-wal\n*-shm\n', ['de antes']], ['', []]] as const) {
    const { project, open } = workspace(t, { '.gitignore': ignore, 'a.txt': 'uno\n' }), app = join(project, 'app.db');
    if (begin.length) sql(app, ...table, ...begin.map(row));
    const copies = await open(), folder = await copies.create('claude'), own = join(folder, 'app.db'), before = databaseFiles(project), rows = [...begin, 'cerrada', 'cortada'];
    sql(own, ...table, row('cerrada'));
    assert.equal(await join1(copies, 'claude'), 'ready');
    sqlCut(own, row('cortada'));
    put(folder, { 'a.txt': 'dos\n' });
    assert.equal(await join1(copies, 'claude'), 'ready');
    const [first, second] = copies.joins.map(({ id }) => id);
    assert.deepEqual([(await copies.undo([first!, second!])).kind, databaseFiles(project), read(project, 'a.txt')], ['undone', before, 'uno\n']);
    if (begin.length) assert.deepEqual(rowsIn(app), begin);
    assert.deepEqual([(await copies.undo([copies.joins.at(-1)!.id])).kind, rowsIn(app)], ['undone', rows]);
    // Con algo de la persona encima no se quita ninguna.
    sqlCut(app, row('de la persona'));
    assert.deepEqual([await copies.undo([first!, second!]), rowsIn(app)], [{ kind: 'clash', files: ['app.db'], joinId: second }, [...rows, 'de la persona']]);
  }
});

/** Una base de datos que el agente rehace entera, para que mezclarla con lo de la anterior la estropee. */
const filled = (name: string, count = 200) => `create table ${name}(x); insert into ${name} select '${name}' || hex(randomblob(60)) from (with recursive n(i) as (select 1 union all select i + 1 from n where i < ${count}) select i from n)`;
const remade = ['drop table g1', filled('nueva', 400), 'vacuum'], begun = ['pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')", filled('g1'), filled('g2')];
const typed = ["insert into t values ('de la persona')", "update g2 set x = 'persona' where rowid % 7 = 0"];

test('si un programa escribe en una base de datos mientras se une o se quita trabajo, no se escribe encima', async t => {
  for (const what of ['unir', 'quitar'] as const) {
    const { project, open } = workspace(t, { '.gitignore': '*-wal\n*-shm\n', 'a.txt': 'uno\n' }), app = join(project, 'app.db');
    sql(app, ...begun);
    const copies = await open(), folder = await copies.create('claude');
    sql(join(folder, 'app.db'), ...remade);
    if (what === 'quitar') assert.equal(await join1(copies, 'claude'), 'ready');
    const plan = what === 'unir' ? await copies.plan('claude', 'Claude') : undefined;
    // Justo antes de escribir en la carpeta.
    const write = copies['writeFolder'].bind(copies);
    copies['writeFolder'] = joined => { sqlCut(app, ...typed); return write(joined); };
    if (plan) assert.equal(await copies.apply('claude', plan as LiveReady), null);
    else await assert.rejects(copies.undo(['u1']), { code: 'file-busy' });
    copies['writeFolder'] = write;
    assert.deepEqual(rowsIn(app), ['de antes', 'de la persona'], what);
    // Al intentarlo otra vez se tiene en cuenta.
    if (plan) assert.equal(await join1(copies, 'claude'), 'ready');
    else assert.deepEqual(await copies.undo(['u1']), { kind: 'clash', files: ['app.db'], joinId: 'u1' });
    assert.deepEqual(rowsIn(app), ['de antes', 'de la persona'], what);
  }
});

test('si ARCONTE se cierra a mitad y un programa escribe en una base de datos, al volver no se le cambia', async t => {
  for (const ignore of ['*-wal\n*-shm\n', '']) for (const what of ['unir', 'quitar'] as const) for (const written of [false, true]) {
    const { project, open } = workspace(t, { '.gitignore': ignore, 'a.txt': 'uno\n' }), app = join(project, 'app.db'), name = [ignore && 'ignorado', what, written && 'escrita'].join(' ');
    sql(app, ...begun);
    const copies = await open(), folder = await copies.create('claude');
    sql(join(folder, 'app.db'), ...remade);
    put(folder, { 'a.txt': 'dos\n' });
    if (what === 'quitar') assert.equal(await join1(copies, 'claude'), 'ready');
    const write = copies['put'].bind(copies);
    copies['put'] = async (path, content) => { if (!written || path !== 'app.db') throw Error('sin corriente'); await write(path, content); };
    copies['putBack'] = async () => { throw Error('sin corriente'); };
    await assert.rejects(what === 'quitar' ? copies.undo(['u1']) : join1(copies, 'claude'));
    sqlCut(app, ...typed);
    const again = await open();
    assert.deepEqual([rowsIn(app), again['stored'].applying], [['de antes', 'de la persona'], undefined], name);
  }
});

test('una base de datos se reconoce por lo que tiene al lado aunque su nombre no lo diga', async t => {
  for (const file of ['mapa.gpkg', 'datos.raro']) for (const what of ['unir', 'quitar'] as const) {
    const { project, open } = workspace(t, { '.gitignore': '*-wal\n*-shm\n' }), app = join(project, file);
    sql(app, ...begun);
    const copies = await open(), folder = await copies.create('claude');
    sql(join(folder, file), ...remade);
    if (what === 'quitar') assert.equal(await join1(copies, 'claude'), 'ready');
    sqlCut(app, ...typed);
    const run = () => what === 'quitar' ? copies.undo(['u1']) : join1(copies, 'claude');
    if (file === 'datos.raro') await assert.rejects(run(), { code: 'file-hidden' });
    else assert.deepEqual(await run(), what === 'quitar' ? { kind: 'clash', files: [file], joinId: 'u1' } : 'ready');
    assert.deepEqual(rowsIn(app), ['de antes', 'de la persona'], file + ' ' + what);
  }
});

test('quitar, volver a poner y quitar otra vez deja dicho qué está quitado', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'uno\n' }), copies = await open();
  put(await copies.create('claude'), { 'n.txt': 'n\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  const state = () => copies.joins.map(join => join.undoneBy);
  for (const [id, there, expected] of [['u1', null, ['u2', undefined]], ['u2', 'n\n', [undefined, 'u3', undefined]], ['u3', null, ['u2', undefined, 'u4', undefined]], ['u2', 'n\n', [undefined, 'u5', 'u4', undefined, undefined]]] as const) {
    assert.equal((await copies.undo([id])).kind, 'undone');
    assert.deepEqual([existsSync(join(project, 'n.txt')) ? read(project, 'n.txt') : null, state()], [there, expected]);
  }
});

test('si la persona tiene abierta su base de datos y se ignora lo de al lado, lo demás se une igual', async t => {
  const { project, open } = workspace(t, { '.gitignore': '*-shm\n*-wal\n', 'a.txt': 'uno\n' }), app = join(project, 'app.db');
  sql(app, 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
  const copies = await open(), folder = await copies.create('claude'), own = join(folder, 'app.db');
  const prepare = async () => { const plan = await copies.plan('claude', 'Claude'); assert.ok(plan.kind === 'ready'); return plan; };
  // Abierta sin escribir, lo de al lado está vacío: no hay nada que mezclar, pero tampoco se puede escribir ahí.
  const opened = () => put(project, { 'app.db-wal': '', 'app.db-shm': Buffer.alloc(32768) });
  opened();
  sqlCut(own, "insert into t values ('del agente')");
  put(folder, { 'a.txt': 'dos\n' });
  let plan = await prepare();
  assert.ok(await copies.apply('claude', plan));
  assert.deepEqual([plan.kept, read(project, 'a.txt')], [[{ path: 'app.db', reason: 'binary', beside: 'app (Claude).db' }], 'dos\n']);
  assert.deepEqual([rowsIn(app), rowsIn(project, 'app (Claude).db')], [['de antes'], ['de antes', 'del agente']]);
  // La abre mientras se comprueba la unión.
  for (const end of ['-wal', '-shm']) unlinkSync(app + end);
  await copies.refresh('claude');
  sqlCut(own, "insert into t values ('otra')");
  plan = await prepare();
  opened();
  assert.deepEqual([plan.kept, await copies.apply('claude', plan)], [[], null]);
  assert.ok(await copies.apply('claude', await prepare()));
  assert.deepEqual([rowsIn(app), rowsIn(project, 'app (Claude 2).db')], [['de antes'], ['de antes', 'otra']]);
  // Un resto vacío que ya no tiene nadie no estorba: lo que el agente deja cerrado entra en su sitio.
  await copies.refresh('claude');
  sql(own, "insert into t values ('cerrada')");
  plan = await prepare();
  assert.ok(plan.kept.length === 0 && await copies.apply('claude', plan));
  assert.deepEqual([rowsIn(app), read(project, 'app.db-wal')], [['de antes', 'cerrada'], '']);
});

test('otras mayúsculas en una base de datos o en su carpeta no la separan de lo que tiene al lado', { skip: process.platform !== 'win32' }, async t => {
  for (const ignore of ['', '*-wal\n*-shm\n']) for (const [from, to, files] of [['Data/app.db', 'data/app.db', ['Data']], ['App.db', 'app.db', ['App.db', 'App.db-wal', 'App.db-shm']]] as const) for (const writes of [false, true]) {
    const { project, open } = workspace(t, { '.gitignore': ignore, 'Data/a.txt': 'uno\n' });
    sql(join(project, from), 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
    sqlCut(join(project, from), "insert into t values ('de la persona')");
    const copies = await open(), folder = await copies.create('claude'), beside = to.replace('.db', ' (Claude).db');
    for (const name of files) if (existsSync(join(folder, name))) renameSync(join(folder, name), join(folder, to.split('/').length > 1 ? 'data' : name.replace('App', 'app')));
    put(folder, { 'Data/a.txt': 'dos\n' });
    // Con lo de al lado ignorado, el agente no ve lo último de la persona: su versión va aparte.
    if (writes) sqlCut(join(folder, to), "insert into t values ('del agente')");
    const plan = await copies.plan('claude', 'Claude'), all = ['de antes', 'de la persona'];
    assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
    const apart = writes && ignore ? { [beside]: ['de antes', 'del agente'] } : {}, found = databaseFiles(project).filter(name => name.endsWith('.db'));
    assert.deepEqual([plan.kept, Object.fromEntries(found.map(name => [name, rowsIn(project, name)])), read(project, 'Data/a.txt')], [
      Object.keys(apart).map(beside => ({ path: to, reason: 'binary', beside })), { ...apart, [to]: writes && !ignore ? [...all, 'del agente'] : all }, 'dos\n',
    ]);
  }
});

test('si un programa abre la base de datos con otras mayúsculas, lo de al lado se queda con las que él le puso', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'Data/a.txt': 'uno\n' });
  sql(join(project, 'App.db'), 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
  sqlCut(join(project, 'app.db'), "insert into t values ('de la persona')");
  const copies = await open(), folder = await copies.create('claude'), before = databaseFiles(project);
  assert.ok(before.includes('App.db') && before.includes('app.db-wal'));
  // Unir con algo de la persona obliga a igualar los nombres de las carpetas, y con ellos no van los de estos archivos: los tiene
  // abiertos el programa.
  put(project, { 'b.txt': 'de la persona\n' });
  renameSync(join(folder, 'Data'), join(folder, 'data'));
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.deepEqual([plan.files.map(({ path }) => path).sort(), databaseFiles(project), rowsIn(project, 'App.db')], [['Data/a.txt', 'data/a.txt'], before, ['de antes', 'de la persona']]);
});

test('cambiar las mayúsculas de una base de datos o de su carpeta se lleva lo de al lado, aunque el proyecto lo ignore', { skip: process.platform !== 'win32' }, async t => {
  const all = ['', '-wal', '-shm'], cases = (['persona', 'agente'] as const).flatMap(who => ['*-wal\n*-shm\n', ''].flatMap(ignore =>
    ([['data', 'Data', ['']], ['data/app.db', 'data/App.db', all], ['data/app.db', 'data/App.db', ['']]] as const).flatMap(names => [0, 1].map(when => ({ who, ignore, names, when })))));
  await each(cases, async ({ who, ignore, names: [from, to, ends], when }) => {
    const { project, open } = workspace(t, { '.gitignore': ignore, 'a.txt': 'uno\n', 'data/b.txt': 'b\n' });
    sql(join(project, 'data/app.db'), 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
    const copies = await open(), folder = await copies.create('claude'), root = who === 'persona' ? project : folder, rows = ['de antes'];
    const turn = async (row: string, before?: () => void) => {
      await copies.refresh('claude');
      before?.();
      if (row) { sqlCut(join(folder, 'data/app.db'), `insert into t values ('${row}')`); rows.push(row); }
      put(folder, { 'a.txt': row + '\n' });
      const plan = await copies.plan('claude', 'Claude');
      // A la primera: si no, la sesión se cansaría de repetirla.
      assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
      assert.deepEqual([plan.kept, read(project, 'a.txt'), rowsIn(project, 'data/app.db')], [[], row + '\n', rows]);
    };
    const recase = () => { for (const end of ends) if (existsSync(join(root, from + end))) renameSync(join(root, from + end), join(root, to + end)); };
    for (const [i, row] of ['una', 'otra', 'más'].entries()) await turn(row, i === when ? recase : undefined);
    // La persona la abre sin escribir, y el agente solo cambia código.
    const app = await database(join(project, 'data/app.db'));
    try { await turn(''); } finally { await app.kill(); }
    assert.deepEqual(databaseFiles(project).filter(name => !name.endsWith('-shm')).map(name => name.toLowerCase()), ['data/app.db', 'data/app.db-wal']);
    assert.ok(readdirSync(project).includes(to.split('/')[0]!) && (to === 'Data' || readdirSync(join(project, 'data')).includes('App.db')));
  });
});

test('lo de al lado es de su base de datos aunque un programa la abra con otras mayúsculas', { skip: process.platform !== 'win32' }, async t => {
  const row = (text: string) => `insert into t values ('${text}')`;
  const run = async (person: (project: string) => void, agent: (folder: string) => void) => {
    const { project, open } = workspace(t, { 'data/a.txt': 'a\n' });
    sql(join(project, 'App.db'), 'pragma journal_mode=wal', 'create table t(x)', row('de antes'));
    const copies = await open(), folder = await copies.create('claude');
    person(project);
    agent(folder);
    // Mientras trabaja se enseña lo que lleva, y mirarlo otra vez no cambia nada.
    assert.deepEqual(await copies.pending('claude'), await copies.pending('claude'));
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
    const names = databaseFiles(project).filter(name => name.endsWith('.db'));
    // Lo que queda es de alguna de ellas.
    const loose = databaseFiles(project).filter(name => !names.some(main => name.toLowerCase().startsWith(main.toLowerCase())));
    assert.ok(!plan.files.some(({ path }) => loose.some(name => name.toLowerCase() === path.toLowerCase())));
    return [plan.kept, Object.fromEntries(names.map(name => [name, rowsIn(project, name)])), loose];
  };
  const agent = (folder: string) => sqlCut(join(folder, 'app.db'), row('del agente')), other = ['de antes', 'del agente'], beside = 'App (Claude).db';
  const both = [[{ path: 'App.db', reason: 'binary', beside }], { [beside]: other, 'App.db': ['de antes', 'de la persona'] }, []];
  // La cerró la persona, o su programa se cortó: con las mismas mayúsculas que el del agente, o con otras.
  assert.deepEqual(await run(project => sql(join(project, 'App.db'), row('de la persona')), agent), both);
  assert.deepEqual(await run(project => sqlCut(join(project, 'App.db'), row('de la persona')), agent), both);
  assert.deepEqual(await run(project => sqlCut(join(project, 'app.db'), row('de la persona')), folder => sqlCut(join(folder, 'App.db'), row('del agente'))), both);
  // Si solo escribió el agente, va a la suya. Y si después movió solo el archivo principal, con él.
  assert.deepEqual(await run(() => {}, agent), [[], { 'App.db': other }, []]);
  const moved = (folder: string) => { agent(folder); renameSync(join(folder, 'App.db'), join(folder, 'data/App.db')); };
  assert.deepEqual(await run(() => {}, moved), [[], { 'data/App.db': other }, []]);
  // Lo que la persona dejó suelto no es de la que trae el agente: junto a ella, la cambiaría.
  const loose = (root: string) => { sqlCut(join(root, 'Otra.db'), 'create table t(x)', row('de la persona')); unlinkSync(join(root, 'Otra.db')); };
  const fresh = (folder: string) => sql(join(folder, 'otra.db'), 'pragma journal_mode=wal', 'create table t(x)', row('del agente'));
  assert.deepEqual(await run(loose, fresh), [[{ path: 'otra.db', reason: 'edited', beside: 'otra (Claude).db' }], { 'App.db': ['de antes'], 'otra (Claude).db': ['del agente'] }, ['Otra.db-shm', 'Otra.db-wal']]);
  // Al descartar lo del agente se va con lo demás.
  const { project, open } = workspace(t, { 'a.txt': 'a\n' });
  sql(join(project, 'App.db'), 'pragma journal_mode=wal', 'create table t(x)', row('de antes'));
  const copies = await open(), folder = await copies.create('claude');
  agent(folder);
  await copies.reset('claude');
  assert.deepEqual([databaseFiles(folder), rowsIn(folder, 'App.db')], [['App.db'], ['de antes']]);
});

test('la segunda versión de una base de datos no se pone donde quedan restos de otra', async t => {
  for (const ignore of ['', '*-wal\n*-shm\n']) {
    const { project, open } = workspace(t, { '.gitignore': ignore }), app = join(project, 'app.db');
    sql(app, 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
    const copies = await open(), own = join(await copies.create('claude'), 'app.db');
    const unite = async () => { const plan = await copies.plan('claude', 'Claude'); assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan)); return plan.kept; };
    sqlCut(own, "insert into t values ('una')");
    sql(app, "insert into t values ('de la persona')");
    assert.deepEqual(await unite(), [{ path: 'app.db', reason: 'binary', beside: 'app (Claude).db' }]);
    // La persona borra solo el archivo principal. Y de otra queda algo vacío.
    unlinkSync(join(project, 'app (Claude).db'));
    put(project, { 'app (Claude 2).db-wal': '' });
    await copies.refresh('claude');
    // Las dos cerradas: para Git es un choque como el de cualquier otro archivo.
    sql(own, "insert into t values ('otra')");
    sql(app, "insert into t values ('más')");
    assert.deepEqual(await unite(), [{ path: 'app.db', reason: 'binary', beside: 'app (Claude 3).db' }]);
    assert.deepEqual([rowsIn(app), rowsIn(project, 'app (Claude 3).db')], [['de antes', 'de la persona', 'más'], ['de antes', 'de la persona', 'otra']]);
  }
});

test('al mover varias bases de datos, cada una sigue siendo la suya', async t => {
  const two = ['a/uno.db', 'b/dos.db'], table = ['pragma journal_mode=wal', 'create table if not exists t(x)'];
  const run = async (agent: (folder: string) => void, person: (folder: string) => void, files?: Files) => {
    const { project, open } = workspace(t, files ?? { 'a/x.txt': 'x\n', 'b/x.txt': 'x\n' });
    for (const name of files ? [] : two) sql(join(project, name), ...table);
    const copies = await open(), folder = await copies.create('claude');
    agent(folder);
    person(project);
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
    const found = (readdirSync(project, { recursive: true }) as string[]).filter(name => name.endsWith('.db')).sort();
    return [plan.kept, found.map(name => name.replaceAll('\\', '/') + (statSync(join(project, name)).size ? ': ' + rowsIn(project, name) : ''))];
  };
  const write = (row: string, ...names: string[]) => (folder: string) => { for (const name of names) { put(folder, { 'datos/x.txt': 'x\n' }); sql(join(folder, name), ...table, `insert into t values ('${row}')`); } };
  const move = (...names: string[]) => (folder: string) => {
    mkdirSync(join(folder, 'datos'));
    for (const name of two) renameSync(join(folder, name), join(folder, 'datos', basename(name)));
    write('del agente', ...names)(folder);
  };
  const person = write('de la persona', 'a/uno.db');
  assert.deepEqual(await run(move(), person), [[], ['datos/dos.db: ', 'datos/uno.db: de la persona']]);
  // Con unas filas de más ya no son iguales, pero Git las reconoce.
  assert.deepEqual(await run(move('datos/dos.db'), person), [[], ['datos/dos.db: del agente', 'datos/uno.db: de la persona']]);
  assert.deepEqual(await run(move('datos/dos.db', 'datos/uno.db'), person), [
    [{ path: 'datos/uno.db', reason: 'binary', beside: 'datos/uno (Claude).db' }], ['datos/dos.db: del agente', 'datos/uno (Claude).db: del agente', 'datos/uno.db: de la persona'],
  ]);
  // Con otros nombres no se sabe cuál es cuál.
  const renamed = (folder: string) => { mkdirSync(join(folder, 'datos')); for (const [i, name] of two.entries()) renameSync(join(folder, name), join(folder, `datos/${i}.db`)); };
  assert.deepEqual(await run(renamed, write('de la persona', ...two)), [two.map(path => ({ path, reason: 'edited' })), ['a/uno.db: de la persona', 'b/dos.db: de la persona', 'datos/0.db: ', 'datos/1.db: ']]);
  // Vacías solo se parecen en el nombre.
  assert.deepEqual(await run(move(), person, { 'a/uno.db': '', 'b/dos.db': '' }), [[], ['datos/dos.db', 'datos/uno.db: de la persona']]);
  const other = (folder: string) => { rmSync(join(folder, 'vacía.db')); put(folder, { 'otra.db': '' }); };
  assert.deepEqual(await run(other, write('de la persona', 'vacía.db'), { 'vacía.db': '' }), [[{ path: 'vacía.db', reason: 'edited' }], ['otra.db', 'vacía.db: de la persona']]);
  // Donde la llevó el agente, la persona ya tiene otra.
  assert.deepEqual(await run(move(), write('de la persona', 'a/uno.db', 'datos/uno.db')), [
    [{ path: 'a/uno.db', reason: 'edited' }, { path: 'datos/uno.db', reason: 'binary', beside: 'datos/uno (Claude).db' }],
    ['a/uno.db: de la persona', 'datos/dos.db: ', 'datos/uno (Claude).db: ', 'datos/uno.db: de la persona'],
  ]);
  // La persona la borró y el agente solo la movió: vuelve, y se dice.
  assert.deepEqual(await run(move(), folder => rmSync(join(folder, 'a/uno.db'))), [[{ path: 'datos/uno.db', reason: 'edited' }], ['datos/dos.db: ', 'datos/uno.db: ']]);
});

test('lo que se conserva en una unión con choque se dice al agente, y a la persona cuando se une', async t => {
  const lines = Array.from({ length: 24 }, (_, i) => `línea ${i}\n`), text = (at: number, line: string) => lines.with(at, line + '\n').join('');
  const kept = [{ path: 'utils.py', reason: 'edited' }];
  const clashing = async () => {
    const { project, store, open } = workspace(t, { 'utils.py': lines.join('') }), copies = await open(), folder = await copies.create('claude');
    unlinkSync(join(folder, 'utils.py'));
    put(folder, { 'utils/__init__.py': text(4, 'retoque'), 'nuevo.txt': 'n\n' });
    put(project, { 'utils.py': text(14, 'corrección'), 'utils/__init__.py': 'otra cosa\n' });
    const clash = await copies.plan('claude', 'Claude');
    assert.ok(clash.kind === 'clash');
    assert.deepEqual([clash.files, clash.kept], [['utils/__init__.py'], kept]);
    return { project, folder, open, path: join(store, 'estado.json') };
  };
  for (const then of ['lo deja', 'lo lleva a su sitio', 'la persona lo cambia otra vez']) {
    const { project, folder, open } = await clashing(), copies = await open();
    put(folder, { 'utils/__init__.py': 'las dos cosas\n' });
    // Si el agente lleva el cambio a su sitio, ya no hay nada que contar. Si vuelve a pasar, se cuenta una vez.
    if (then !== 'lo deja') unlinkSync(join(folder, 'utils.py'));
    if (then === 'la persona lo cambia otra vez') put(project, { 'utils.py': text(16, 'otra corrección') });
    let plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready');
    // La persona guarda algo entretanto, y la unión se prepara otra vez.
    put(project, { 'nuevo.txt': 'n\n' });
    assert.equal(await copies.apply('claude', plan), null);
    plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready');
    assert.deepEqual([plan.kept, (await copies.apply('claude', plan))!.kept], then === 'lo lleva a su sitio' ? [[], undefined] : [kept, kept]);
  }
  // Con lo siguiente que haga ya no se cuenta: ni si se queda con lo que había en la carpeta, ni si fue otra versión de ARCONTE quien
  // cerró el choque, ni si el equipo se apagó mientras se escribía la unión y se termina al abrir.
  for (const then of ['se queda con lo que había', 'lo cierra otra versión', 'se apaga']) {
    const { folder, open, path } = await clashing(), first = await open(), saved = () => JSON.parse(readFileSync(path, 'utf8'));
    if (then === 'se apaga') {
      put(folder, { 'utils/__init__.py': 'las dos cosas\n' });
      const plan = await first.plan('claude', 'Claude');
      assert.ok(plan.kind === 'ready');
      const { from, commit, files } = plan, join = { id: 'u1', at: '', kind: 'join', author: 'claude', commit, parent: from, files, kept };
      writeFileSync(path, JSON.stringify({ ...saved(), count: 1, applying: { from, to: commit, join } }));
    } else {
      unlinkSync(join(folder, 'nuevo.txt'));
      put(folder, { 'utils/__init__.py': 'otra cosa\n' });
      if (then === 'se queda con lo que había') assert.equal(await join1(first, 'claude'), 'nothing');
      else {
        const state = saved();
        delete state.visiting;
        delete state.copies.claude.clash;
        writeFileSync(path, JSON.stringify(state));
      }
    }
    const copies = await open();
    put(folder, { 'b.txt': 'b\n' });
    assert.equal(await join1(copies, 'claude'), 'ready');
    assert.deepEqual(copies.joins.map(item => item.kept), then === 'se apaga' ? [kept, undefined] : [undefined]);
  }
});

test('los binarios que cambian dos a la vez no abren un programa cada uno', async t => {
  const count = async (...names: string[]) => {
    const images = (n: number) => Object.fromEntries(names.map(name => [name, Buffer.from([0, 1, n])]));
    const { project, open } = workspace(t, images(1)), copies = await open();
    put(await copies.create('claude'), images(2));
    put(project, images(3));
    return (await opened(async () => assert.equal((await copies.plan('claude', 'Claude')).kind, 'ready'))).length;
  };
  assert.equal(await count('a.png', 'b.png', 'c.png'), await count('a.png'));
});

test('lo que un agente borró no se lee para preparar su unión', async t => {
  const { open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), blobs = copies['blobs'].bind(copies), asked: string[] = [];
  unlinkSync(join(await copies.create('claude'), 'a.txt'));
  copies['blobs'] = ids => { asked.push(...ids); return blobs(ids); };
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'ready');
  assert.deepEqual(asked, []);
});

test('si falla una de varias tareas a la vez, no empieza otra y se espera a las que están en marcha', async () => {
  const done: string[] = [];
  await assert.rejects(pool(['falla', 'lenta', 'pendiente'], 2, async name => {
    if (name === 'falla') throw new Error(name);
    await delay(20);
    done.push(name);
  }), /falla/);
  assert.deepEqual(done, ['lenta']);
});

test('un acceso con los mismos archivos que la carpeta a la que sustituye no se queda en la copia', async t => {
  const { project, base, open } = workspace(t, { 'src/a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude'), outside = join(base, 'fuera');
  cpSync(join(folder, 'src'), outside, { recursive: true, preserveTimestamps: true });
  rmSync(join(folder, 'src'), { recursive: true });
  symlinkSync(outside, join(folder, 'src'), 'junction');
  put(folder, { 'b.txt': 'b2\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual([lstatSync(join(folder, 'src')).isSymbolicLink(), read(folder, 'src/a.txt'), read(outside, 'a.txt')], [false, 'a\n', 'a\n']);
  put(folder, { 'src/a.txt': 'a2\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual([read(project, 'src/a.txt'), read(project, 'b.txt'), read(outside, 'a.txt')], ['a2\n', 'b2\n', 'a\n']);
});

test('la copia queda como la unión aunque una comprobación deje un archivo que no cabe', async t => {
  const { open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open({ fileBytes: 1000 }), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'a2\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  put(folder, { 'b.txt': 'x'.repeat(5000) });
  assert.ok(await copies.apply('claude', plan));
  assert.deepEqual([read(folder, 'a.txt'), read(folder, 'b.txt')], ['a2\n', 'b\n']);
});

test('lo que se comprueba es lo que se une, aunque un programa del agente siga escribiendo', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'aaaa', 'b.txt': 'b\n', 'c.txt': 'c\n' });
  const copies = await open(), folder = await copies.create('claude'), path = join(folder, 'a.txt');
  put(folder, { 'b.txt': 'roto\n' });
  // Con el equipo ocupado, Git escribió el índice hace un minuto y esta parte llega ahora. El archivo es del segundo siguiente.
  const late = new Date(Date.now() - 60_000), date = new Date(late.getTime() + 1000), write = (text: string) => { writeFileSync(path, text); utimesSync(path, date, date); };
  write('bbbb');
  const git = copies['git'].bind(copies);
  copies['git'] = async (...all: Parameters<typeof git>) => {
    const output = await git(...all);
    // Cambian en cuanto Git los ha leído, uno sin cambiar de tamaño ni de fecha.
    if (all[0][0] === 'write-tree' && all[1]?.tree === folder) {
      write('cccc');
      put(folder, { 'b.txt': 'arreglado tarde\n' });
      unlinkSync(join(folder, 'c.txt'));
      utimesSync(all[1].index, late, late);
    }
    return output;
  };
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  copies['git'] = git;
  const files = ['a.txt', 'b.txt', 'c.txt'], union = ['bbbb', 'roto\n', 'c\n'];
  assert.deepEqual(files.map(name => read(folder, name)), union);
  assert.ok(await copies.apply('claude', plan));
  assert.deepEqual(files.map(name => read(project, name)), union);
});

test('lo ignorado no llega a la carpeta aunque el agente estropee el `.gitignore`', async t => {
  const { project, open } = workspace(t, { '.gitignore': 'dist/\nlocal.json\n', 'sub/.gitignore': '*.log\n', 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  // Lo que escribe `>` en Windows PowerShell: Git no entiende esas reglas hasta que el archivo vuelve a UTF-8.
  const wide = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  put(folder, { '.gitignore': wide('dist/\nlocal.json\n*.tmp\n'), 'sub/.gitignore': wide('*.log\n'), 'dist/salida.js': 's\n', 'local.json': '{}\n', 'sub/x.log': 'x\n', 'a.txt': 'a2\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  assert.deepEqual(plan.files.map(file => file.path), ['.gitignore', 'a.txt']);
  assert.ok(await copies.apply('claude', plan));
  assert.deepEqual([read(project, '.gitignore'), existsSync(join(project, 'local.json')), existsSync(join(project, 'sub', 'x.log'))], ['dist/\nlocal.json\n*.tmp\n', false, false]);
});

test('si una carpeta de la copia pasa a ser un archivo, no se borra lo que hay detrás de sus accesos', async t => {
  const { project, base, open } = workspace(t, { 'web/a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude'), outside = join(base, 'fuera');
  put(outside, { 'hondo/ajeno.txt': 'de la persona\n' });
  const safe = () => read(outside, 'hondo/ajeno.txt') === 'de la persona\n';
  // Un acceso que Git ve como carpeta: así llegan a la copia, entre otros, los paquetes de un proyecto con varias partes.
  mkdirSync(join(folder, 'web', 'dentro'));
  symlinkSync(outside, join(folder, 'web', 'dentro', 'enlace'), 'junction');
  put(folder, { 'b.txt': 'b2\n' });
  rmSync(join(project, 'web'), { recursive: true });
  put(project, { web: 'ahora es un archivo\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual([read(folder, 'web'), read(project, 'b.txt'), safe()], ['ahora es un archivo\n', 'b2\n', true]);
  // Lo mismo al recibir lo de la persona sin tener nada que unir.
  unlinkSync(join(project, 'web'));
  put(project, { 'web/a.txt': 'a\n' });
  await copies.refresh('claude');
  symlinkSync(outside, join(folder, 'web', 'enlace'), 'junction');
  rmSync(join(project, 'web'), { recursive: true });
  put(project, { web: 'otra vez\n' });
  await copies.refresh('claude');
  assert.deepEqual([read(folder, 'web'), safe()], ['otra vez\n', true]);
});

test('un enlace duro a un archivo de la persona no sobrevive a la unión, aunque tenga lo mismo', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude');
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(join(project, 'b.txt'), old, old);
  unlinkSync(join(folder, 'b.txt'));
  linkSync(join(project, 'b.txt'), join(folder, 'b.txt'));
  put(folder, { 'a.txt': 'a2\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(statSync(join(project, 'b.txt')).nlink, 1);
  writeFileSync(join(folder, 'b.txt'), 'el agente escribe en su copia\n');
  assert.equal(read(project, 'b.txt'), 'b\n');
});

test('si la copia no se puede poner como estaba antes, el trabajo del agente vuelve a ella', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude'), other = await copies.create('codex'), git = copies['git'].bind(copies);
  const apart = () => JSON.parse(readFileSync(join(store, 'estado.json'), 'utf8')).copies.claude.back;
  for (const [i, times] of [1, 2, 2].entries()) {
    put(folder, { 'a.txt': `trabajo ${i}\n`, [`nuevo${i}.txt`]: 'n\n' });
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready');
    cut(copies, times);
    await assert.rejects(copies.before('claude', plan, async () => assert.fail('No se puede probar cómo estaba antes.')), /cortado/);
    copies['git'] = git;
    // Si tampoco pudo volver entonces, lo hace en cuanto se necesita la copia.
    assert.equal(!!apart(), times > 1);
    if (times === 1) assert.deepEqual([read(folder, 'a.txt'), read(folder, 'nuevo0.txt')], ['trabajo 0\n', 'n\n']);
    put(other, { 'b.txt': `de Codex ${i}\n` });
    assert.equal(await join1(copies, 'codex'), 'ready');
    // Al empezar un turno la pide `refresh`; al volver a intentar una unión, `plan`.
    if (i < 2) assert.deepEqual(await copies.refresh('claude'), []);
    assert.equal(await join1(copies, 'claude'), 'ready');
    assert.equal(apart(), undefined);
    assert.deepEqual([read(project, 'a.txt'), read(project, `nuevo${i}.txt`), read(project, 'b.txt')], [`trabajo ${i}\n`, 'n\n', `de Codex ${i}\n`]);
  }
});

test('si otro programa retiene un archivo de la copia, lo de otros no pasa por trabajo del agente', { skip: process.platform !== 'win32' }, async t => {
  // Al recibirlo, y también al volver atrás.
  for (const times of [1, 3]) {
    const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' });
    const copies = await open(), folder = await copies.create('claude');
    const change = () => put(project, { 'a.txt': 'otra\n', 'b.txt': 'otra\n', 'nuevo.txt': 'otra\n' });
    // La persona se arrepiente antes de que se vuelva a intentar.
    const regret = () => { put(project, { 'a.txt': 'a\n', 'b.txt': 'b\n' }); unlinkSync(join(project, 'nuevo.txt')); };
    change();
    hold(copies, join(folder, 'b.txt'), times);
    // Quizá lo retiene un programa del propio agente: lo que se le escriba le llega igual, y sigue con lo que tenía.
    assert.deepEqual(await copies.refresh('claude'), []);
    assert.deepEqual([read(folder, 'a.txt'), read(folder, 'b.txt'), existsSync(join(folder, 'nuevo.txt'))], ['a\n', 'b\n', false]);
    regret();
    await copies.refresh('claude');
    assert.deepEqual(await copies.pending('claude'), []);

    put(folder, { 'c.txt': 'del agente\n' });
    change();
    hold(copies, join(folder, 'b.txt'), times);
    await assert.rejects(copies.plan('claude', 'Claude'), { code: 'file-busy' });
    regret();
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready');
    assert.deepEqual(plan.files.map(file => file.path), ['c.txt']);
  }
});

test('borrar una carpeta también quita un nombre cortado a mitad de un emoji', { skip: process.platform !== 'win32' }, async t => {
  const { base } = workspace(t, { 'a/uno.txt': '1' }), folder = join(base, 'Mi proyecto');
  // Leído como texto, ese nombre cambia y ya no se encuentra.
  writeFileSync(Buffer.concat([Buffer.from(join(folder, 'a') + '\\'), Buffer.from([0xed, 0xa0, 0xbd])]), 'x');
  await removeTree(folder);
  assert.equal(existsSync(folder), false);
});

test('borrar una carpeta también quita lo que Node no sabe mirar, como un socket', async t => {
  const { base } = workspace(t, {}), folder = join(base, 'copia'), { lstat } = fsPromises;
  put(folder, { 'agente.sock': '', 'b/c.txt': 'c\n' });
  t.after(() => { fsPromises.lstat = lstat; syncBuiltinESMExports(); });
  fsPromises.lstat = ((path: Buffer) => String(path).endsWith('.sock') ? Promise.reject(Object.assign(new Error('lstat'), { code: 'EACCES' })) : lstat(path)) as typeof lstat;
  syncBuiltinESMExports();
  await removeTree(folder);
  assert.equal(existsSync(folder), false);
});

test('quitar a un agente no espera al programa que retiene su copia, y ese borrado no toca la que se cree después', { skip: process.platform !== 'win32' }, async t => {
  const { store, open } = workspace(t, { 'a.txt': 'a\n', 'b/c.txt': 'c\n' });
  const copies = await open(), folder = await copies.create('claude'), other = await copies.create('codex');
  put(folder, { 'b/retenido.log': '1' });
  put(other, { 'b/retenido.log': '1' });
  await holding(join(folder, 'b/retenido.log'), () => copies.remove('claude'));
  // Se quitó sin esperar: el borrado sigue y termina en cuanto lo sueltan.
  for (let i = 0; existsSync(join(store, 'copias/claude')); i++) { assert.ok(i < 100, 'el borrado no siguió'); await delay(100); }
  await holding(join(other, 'b/retenido.log'), () => copies.remove('codex'));
  const place = join(store, 'copias/codex');
  await copies['erasing'].get(place);
  let over = false;
  copies['erasing'].set(place, delay(500).then(() => { over = true; }));
  assert.equal(await copies.create('codex'), other);
  assert.ok(over, 'se creó con el borrado en marcha');
  assert.deepEqual([read(other, 'a.txt'), read(other, 'b/c.txt'), existsSync(join(other, 'b/retenido.log'))], ['a\n', 'c\n', false]);
});

test('si una carpeta de la copia desaparece mientras se despeja, se repone y no se detiene nada', async t => {
  const { project, open } = workspace(t, { aaa: 'un archivo\n', 'docs/uno.txt': 'uno\n' });
  const copies = await open(), folder = await copies.create('claude'), putAside = copies['putAside'].bind(copies);
  const vanish = () => {
    copies['putAside'] = (...all: Parameters<typeof putAside>) => {
      copies['putAside'] = putAside;
      rmSync(join(folder, 'docs'), { recursive: true });
      return putAside(...all);
    };
  };
  unlinkSync(join(folder, 'aaa'));
  put(folder, { 'aaa/uno.txt': 'del agente\n' });
  vanish();
  await copies.reset('claude');
  assert.deepEqual([read(folder, 'aaa'), read(folder, 'docs/uno.txt')], ['un archivo\n', 'uno\n']);

  // Al unir, tampoco hay que volver a intentarlo.
  put(project, { 'bbb/uno.txt': 'de la persona\n' });
  await copies.refresh('claude');
  rmSync(join(project, 'bbb'), { recursive: true });
  put(project, { bbb: 'ahora es un archivo\n' });
  put(folder, { 'c.txt': 'del agente\n' });
  vanish();
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'ready');
  assert.deepEqual([read(folder, 'bbb'), read(folder, 'docs/uno.txt')], ['ahora es un archivo\n', 'uno\n']);
});

test('si no se puede despejar una copia, nada sigue cambiando en ella después', { skip: process.platform !== 'win32' }, async t => {
  const { open } = workspace(t, { web: 'un archivo\n', 'Docs/uno.txt': 'uno\n' });
  const copies = await open(), folder = await copies.create('claude'), scope = copies['copyScope']('claude'), putAside = copies['putAside'].bind(copies);
  unlinkSync(join(folder, 'web'));
  put(folder, { 'web/uno.txt': 'del agente\n' });
  renameSync(join(folder, 'Docs'), join(folder, 'docs'));
  let over = false;
  copies['putAside'] = async path => { await delay(50); await putAside(path); over = true; };
  // `docs` no puede recuperar su nombre mientras se aparta `web`.
  await holding(join(folder, 'docs/uno.txt'), async () => assert.rejects(copies['clearWay'](scope, await copies['treeOf'](copies['stored'].trunk)), { code: 'file-busy' }));
  assert.ok(over, 'terminó con un cambio en marcha');
});

test('una carpeta que pasa a ser un archivo se quita aunque un servidor la vigile, y si alguien retiene algo de dentro no se pierde nada', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { '.gitignore': '*.log\n', 'web/a.txt': 'a\n', 'web/sub/b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'b.txt': 'del agente\n', 'web/sub/uno.log': '1' });
  rmSync(join(project, 'web'), { recursive: true });
  put(project, { web: 'ahora es un archivo\n' });
  await holding(join(folder, 'web/sub/uno.log'), () => assert.rejects(copies.plan('claude', 'Claude'), { code: 'file-busy' }));
  assert.deepEqual([read(folder, 'web/a.txt'), read(folder, 'web/sub/b.txt')], ['a\n', 'b\n']);
  // Los servidores de desarrollo vigilan carpeta por carpeta, y Windows no deja cambiar de nombre la que contiene una vigilada.
  const watching = ['web', 'web/sub', '.git/refs'].map(path => watch(join(folder, path), () => {}).on('error', () => {}));
  try { assert.equal(await join1(copies, 'claude'), 'ready'); } finally { for (const one of watching) one.close(); }
  assert.deepEqual([read(folder, 'web'), read(project, 'b.txt')], ['ahora es un archivo\n', 'del agente\n']);
});

test('si otro programa retiene algo de una carpeta, borrarla avisa pronto y sin dejar nada en marcha', { skip: process.platform !== 'win32' }, async t => {
  const { base } = workspace(t, { 'a/b/retenido.log': '1', 'a/b/c/d/suelto.log': '2' }), folder = join(base, 'Mi proyecto'), late = new AbortController();
  const soon = openSync(join(folder, 'a/b/c/d/suelto.log'), constants.O_RDONLY | 0x10000000);
  setTimeout(() => closeSync(soon), 1200);
  // `rm` de Node insiste en cada carpeta por la que pasa: aquí tardaría minutos.
  const slow = delay(20_000, undefined, { signal: late.signal }).then(() => { throw new Error('Tarda demasiado.'); });
  await holding(join(folder, 'a/b/retenido.log'), () => assert.rejects(Promise.race([removeTree(folder), slow]), { code: 'EBUSY' }));
  late.abort();
  assert.deepEqual(readdirSync(join(folder, 'a/b')), ['retenido.log']);
});

for (const [mine, theirs] of [['Notas', 'notas/x.txt'], ['notas/x.txt', 'Notas'], ['Leeme.md', 'LEEME.md']] as const) {
  test(`«${mine}» de la persona y «${theirs}» de un agente son el mismo nombre: no se pierde ninguno`, { skip: process.platform !== 'win32' }, async t => {
    const { project, open } = workspace(t, { 'a.txt': 'a\n' });
    const copies = await open(), folder = await copies.create('claude'), top = mine.split('/')[0]!;
    put(folder, { [theirs]: 'del agente\n' });
    put(project, { [mine]: 'de la persona\n' });
    for (let i = 0; i < 2; i++) await assert.rejects(copies.plan('claude', 'Claude'), { code: 'file-hidden', message: new RegExp(`«${top}» y «${theirs.split('/')[0]}»`) });
    assert.deepEqual([read(folder, theirs), read(project, mine)], ['del agente\n', 'de la persona\n']);
    // Hace lo que se le pide.
    renameSync(join(project, top), join(project, 'otro nombre'));
    assert.equal(await join1(copies, 'claude'), 'ready');
    assert.deepEqual([read(project, theirs), read(project, mine.replace(top, 'otro nombre'))], ['del agente\n', 'de la persona\n']);
  });
}

test('al quitar una unión se pregunta antes por las líneas que otro cambió después que por dos nombres iguales', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': lines(3), 'Notas/x.txt': 'x\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': lines(3).replace('línea 2', 'de Claude') });
  rmSync(join(folder, 'Notas'), { recursive: true });
  assert.equal(await join1(copies, 'claude'), 'ready');
  const { id } = copies.joins[0]!;
  put(project, { 'a.txt': lines(3).replace('línea 2', 'de la persona'), notas: 'de la persona\n' });
  assert.deepEqual(await copies.undo([id]), { kind: 'clash', files: ['a.txt'], joinId: id });
  // Sin nada más que decidir, el nombre es lo que lo impide.
  put(project, { 'a.txt': lines(3).replace('línea 2', 'de Claude') });
  await assert.rejects(copies.undo([id]), { code: 'file-hidden', message: /«notas» y «Notas»/ });
  assert.deepEqual([read(project, 'notas'), read(project, 'a.txt')], ['de la persona\n', lines(3).replace('línea 2', 'de Claude')]);
  renameSync(join(project, 'notas'), join(project, 'apuntes'));
  assert.equal((await copies.undo([id])).kind, 'undone');
  assert.deepEqual(['Notas/x.txt', 'apuntes', 'a.txt'].map(path => read(project, path)), ['x\n', 'de la persona\n', lines(3)]);
});

test('dos carpetas que solo se distinguen por las mayúsculas son la misma: lo que hay dentro no se tapa', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'notas/version.txt': '1.0\n', 'notas/vacio.txt': '' });
  const copies = await open(), [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
  // Cada uno crea la suya con un archivo del mismo nombre.
  put(claude, { 'Docs/plan.md': 'de Claude\n', 'Docs/uno.md': '1\n' });
  put(codex, { 'docs/plan.md': 'de Codex\n', 'docs/dos.md': '2\n' });
  assert.equal(await join1(copies, 'claude'), 'ready');
  const plan = await copies.plan('codex', 'Codex');
  assert.deepEqual(plan.kind === 'clash' && plan.files, ['Docs/plan.md']);
  assert.deepEqual(await copies.clashSides('codex'), [{ path: 'Docs/plan.md', folder: 'de Claude\n', agent: 'de Codex\n' }]);
  put(codex, { 'Docs/plan.md': 'de los dos\n' });
  assert.equal(await join1(copies, 'codex'), 'ready');
  assert.deepEqual(readdirSync(join(project, 'Docs')).sort().map(name => read(project, 'Docs/' + name)), ['2\n', 'de los dos\n', '1\n']);

  // Uno cambia las mayúsculas de la que ya había y el otro, un archivo que tiene.
  await copies.refresh('claude');
  renameSync(join(claude, 'notas'), join(claude, 'Notas'));
  assert.equal(await join1(copies, 'claude'), 'ready');
  const { id } = copies.joins.at(-1)!;
  put(codex, { 'notas/version.txt': '1.1\n' });
  assert.equal(await join1(copies, 'codex'), 'ready');
  assert.deepEqual([readdirSync(project).includes('Notas'), read(project, 'Notas/version.txt')], [true, '1.1\n']);
  // Al quitarlo vuelve el nombre, y lo que se escribió después sigue ahí.
  put(project, { 'Notas/vacio.txt': 'de la persona\n' });
  assert.equal((await copies.undo([id])).kind, 'undone');
  assert.deepEqual([readdirSync(project).includes('notas'), read(project, 'notas/version.txt'), read(project, 'notas/vacio.txt')], [true, '1.1\n', 'de la persona\n']);
});

test('una línea con muchos signos «>» que ya estaba no se toma por un choque sin resolver', async t => {
  for (const quote of ['>>>>>>> gracias', '>>>>>>>> gracias', '>>>>>>>>>> INICIO DEL REGISTRO']) {
    const body = (word: string) => lines(20).replace('línea 5\n', word + '\n') + quote + '\n';
    const { project, open } = workspace(t, { 'correo.txt': body('línea 5') });
    const copies = await open(), folder = await copies.create('claude');
    put(folder, { 'correo.txt': body('del agente') });
    put(project, { 'correo.txt': body('de la persona') });
    assert.equal((await copies.plan('claude', 'Claude')).kind, 'clash');
    assert.equal((await copies.plan('claude', 'Claude')).kind, 'unresolved');
    put(folder, { 'correo.txt': body('de los dos') });
    assert.equal(await join1(copies, 'claude', 'Claude'), 'ready', quote);
  }
});

test('un choque entre un archivo y una carpeta no nombra archivos que no existen', async t => {
  const body = (changes: Record<number, string>) => Object.entries(changes).reduce((text, [at, word]) => text.replace(`línea ${at}\n`, word + '\n'), lines(20));
  const { project, open } = workspace(t, { notas: lines(20) });
  const copies = await open(), folder = await copies.create('claude');
  unlinkSync(join(folder, 'notas'));
  put(folder, { 'notas.txt': body({ 5: 'del agente' }) });
  assert.equal(await join1(copies, 'claude'), 'ready');
  put(project, { 'notas.txt': body({ 5: 'del agente', 6: 'de la persona' }), 'notas/nueva.txt': 'n\n' });
  assert.equal((await copies.undo([copies.joins[0]!.id])).kind, 'undone');
});

test('en un choque de un archivo movido se eligen los textos que chocan, no el archivo vacío', async t => {
  const body = (word: string) => lines(20).replace('línea 5\n', word + '\n'), path = 'utils/__init__.py';
  for (const mover of ['agent', 'folder'] as const) for (const side of ['agent', 'folder'] as const) {
    const { project, open } = workspace(t, { 'utils.py': lines(20) });
    const copies = await open(), folder = await copies.create('claude'), texts = { agent: body('del agente'), folder: body('de la persona') };
    for (const [who, root] of [['agent', folder], ['folder', project]] as const) {
      if (who === mover) unlinkSync(join(root, 'utils.py'));
      put(root, who === mover ? { [path]: texts[who] } : { 'utils.py': texts[who], [path]: '' });
    }
    assert.equal((await copies.plan('claude', 'Claude')).kind, 'clash');
    assert.deepEqual(await copies.clashSides('claude'), [{ path, ...texts }]);
    await copies.settle('claude', path, side);
    assert.notEqual((await copies.plan('claude', 'Claude')).kind, 'unresolved');
    assert.equal(read(folder, path), texts[side]);
  }
});

test('si uno mueve un archivo a donde el otro creó uno distinto, elegir no pierde lo que cambió ninguno', async t => {
  const path = 'utils/__init__.py', moved = lines(20).replace('línea 5\n', 'del que lo movió\n'), edited = lines(20).replace('línea 15\n', 'del que no\n');
  for (const mover of ['agent', 'folder'] as const) for (const side of ['agent', 'folder'] as const) {
    const { project, open } = workspace(t, { 'utils.py': lines(20) });
    const copies = await open(), folder = await copies.create('claude'), stays = mover === 'agent' ? 'folder' : 'agent';
    for (const [who, root] of [['agent', folder], ['folder', project]] as const) {
      if (who === mover) unlinkSync(join(root, 'utils.py'));
      put(root, who === mover ? { [path]: moved } : { 'utils.py': edited, [path]: 'otro\n' });
    }
    const texts = { [mover]: moved, [stays]: 'otro\n' } as Record<'agent' | 'folder', string>, plan = await copies.plan('claude', 'Claude');
    assert.deepEqual(plan.kind === 'clash' && plan.files, [path]);
    assert.deepEqual(await copies.clashSides('claude'), [{ path, ...texts }]);
    await copies.settle('claude', path, side);
    assert.match(await join1(copies, 'claude', 'Claude'), /ready|nothing/);
    // Sea cual sea la elegida, el de antes sigue en su sitio con lo que el otro cambió.
    assert.deepEqual([read(project, path), read(project, 'utils.py')], [texts[side], edited]);
  }
});

test('lo que uno cambia en un archivo que otro mueve va con él, y el de antes no vuelve', async t => {
  const { project, open } = workspace(t, { 'utils.py': lines(20), 'api.md': lines(13) });
  const copies = await open(), folder = await copies.create('claude');
  for (const name of ['utils.py', 'api.md']) unlinkSync(join(folder, name));
  put(folder, { 'nucleo/utils.py': lines(20).replace('línea 5\n', 'del agente\n'), 'docs/api.md': lines(13) });
  put(project, { 'utils.py': lines(20).replace('línea 15\n', 'de la persona\n'), 'api.md': lines(13).replace('línea 9\n', 'de la persona\n') });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  assert.deepEqual(plan.kept, []);
  assert.ok(await copies.apply('claude', plan));
  assert.deepEqual(readdirSync(project).sort(), ['docs', 'nucleo']);
  assert.equal(read(project, 'nucleo/utils.py'), lines(20).replace('línea 5\n', 'del agente\n').replace('línea 15\n', 'de la persona\n'));
  assert.equal(read(project, 'docs/api.md'), lines(13).replace('línea 9\n', 'de la persona\n'));
});

test('un archivo que se parece al que se movió no se toma por él', async t => {
  const old = (word = 'línea 15') => lines(20).replace(/línea [1-6]\n/g, all => 'antes ' + all).replace('línea 15\n', word + '\n'), path = 'utils/__init__.py';
  const { project, open } = workspace(t, { 'utils.py': lines(20), 'utils_viejo.py': old(), 'otro_viejo.py': old().replace('línea 20', 'otro'), 'api.md': lines(13) });
  const copies = await open(), folder = await copies.create('claude');
  // El agente convierte uno en paquete, mueve otro y quita los demás. La persona corrige lo mismo en dos, cambia el que se movió y crea el paquete.
  for (const name of ['utils.py', 'utils_viejo.py', 'otro_viejo.py', 'api.md']) unlinkSync(join(folder, name));
  put(folder, { [path]: lines(20).replace('línea 2\n', 'del agente\n'), 'docs/api.md': lines(13).replace('línea 2\n', 'del agente\n') });
  const fixed = lines(20).replace('línea 15\n', 'corregida\n');
  put(project, { 'utils.py': fixed, 'utils_viejo.py': old('corregida'), [path]: 'otro\n', 'api.md': lines(13).replace('línea 9\n', 'corregida\n') });
  const plan = await copies.plan('claude', 'Claude');
  assert.deepEqual(plan.kind === 'clash' && plan.files, [path]);
  await copies.settle('claude', path, 'folder');
  await join1(copies, 'claude');
  assert.deepEqual(readdirSync(project).sort(), ['docs', 'utils', 'utils.py', 'utils_viejo.py']);
  assert.equal(read(project, 'docs/api.md'), lines(13).replace('línea 2\n', 'del agente\n').replace('línea 9\n', 'corregida\n'));
  assert.deepEqual(['utils.py', 'utils_viejo.py', path].map(name => read(project, name)), [fixed, old('corregida'), 'otro\n']);
});

test('si el otro creó vacío el sitio al que se movió un archivo, todo queda en él y el de antes no vuelve', async t => {
  const path = 'utils/__init__.py', edited = lines(20).replace('línea 15\n', 'corregida\n'), all = edited.replace('línea 5\n', 'del que lo movió\n');
  // Quien lo mueve puede haber corregido lo mismo.
  for (const moved of [lines(20).replace('línea 5\n', 'del que lo movió\n'), all]) for (const mover of ['agent', 'folder']) {
    const { project, open } = workspace(t, { 'utils.py': lines(20) });
    const copies = await open(), folder = await copies.create('claude'), [here, there] = mover === 'agent' ? [folder, project] : [project, folder];
    unlinkSync(join(here, 'utils.py'));
    put(here, { [path]: moved });
    put(there, { 'utils.py': edited, [path]: '' });
    // Si lo movió la persona y ya lo tenía todo, no queda nada que unir.
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'nothing' ? moved === all && mover === 'folder' : plan.kind === 'ready' && !plan.kept.length && await copies.apply('claude', plan));
    assert.deepEqual([read(project, path), existsSync(join(project, 'utils.py'))], [all, false]);
  }
});

test('lo que uno cambió en un archivo que otro movió no desaparece aunque los dos dejaran lo mismo en el sitio nuevo', async t => {
  const api = lines(13).replace('línea 9', 'nueve'), shim = 'from nucleo.utils import *\n', note = 'ahora está en docs\n' + lines(13);
  // Claude los copia y deja algo en los de antes. Codex los mueve, uno de ellos con el mismo retoque. Da igual quién termine primero.
  for (const [first, last] of [['codex', 'claude'], ['claude', 'codex']] as const) {
    const { project, open } = workspace(t, { 'utils.py': lines(12), 'api.md': lines(13), 'informe.md': lines(14) });
    const copies = await open(), [claude, codex] = [await copies.create('claude'), await copies.create('codex')];
    put(claude, { 'nucleo/utils.py': lines(12), 'utils.py': shim, 'docs/api.md': api, 'api.md': note });
    put(codex, { 'nucleo/utils.py': lines(12), 'docs/api.md': api, 'docs/informe.md': lines(14) });
    for (const name of ['utils.py', 'api.md', 'informe.md']) unlinkSync(join(codex, name));
    assert.equal(await join1(copies, first), 'ready');
    const plan = await copies.plan(last, last);
    assert.ok(plan.kind === 'ready' && await copies.apply(last, plan));
    assert.deepEqual(plan.kept, [{ path: 'api.md', reason: 'edited' }, { path: 'utils.py', reason: 'edited' }]);
    assert.deepEqual(['utils.py', 'api.md', 'nucleo/utils.py', 'docs/api.md'].map(name => read(project, name)), [shim, note, lines(12), api]);
    assert.equal(existsSync(join(project, 'informe.md')), false);
    if (last === 'claude') continue;
    // La persona repone el informe donde estaba y sigue escribiendo en el nuevo: quitar la unión se lo llevaría.
    const mine = lines(14).replace('línea 7\n', 'párrafo de la persona\n'), { id } = copies.joins.at(-1)!;
    put(project, { 'informe.md': lines(14), 'docs/informe.md': mine });
    assert.deepEqual(await copies.undo([id]), { kind: 'clash', files: ['docs/informe.md'], joinId: id });
    assert.equal(read(project, 'docs/informe.md'), mine);
  }
});

test('si uno mueve un archivo a donde el otro creó una carpeta, lo que el otro le cambió no desaparece', async t => {
  const edited = lines(20).replace('línea 15\n', 'del que no\n');
  for (const mover of ['agent', 'folder'] as const) for (const side of ['agent', 'folder'] as const) {
    const { project, open } = workspace(t, { 'utils.py': lines(20) });
    const copies = await open(), folder = await copies.create('claude'), [here, there] = mover === 'agent' ? [folder, project] : [project, folder];
    renameSync(join(here, 'utils.py'), join(here, 'utils'));
    put(there, { 'utils.py': edited, 'utils/__init__.py': 'otro\n' });
    const plan = await copies.plan('claude', 'Claude'), name = mover === 'agent' ? 'utils~claude' : 'utils~tu-carpeta';
    assert.deepEqual(plan.kind === 'clash' && plan.files, [name]);
    await copies.settle('claude', name, side);
    assert.match(await join1(copies, 'claude', 'Claude'), /ready|nothing/);
    assert.deepEqual([read(project, 'utils.py'), read(project, 'utils/__init__.py'), existsSync(join(project, name))], [edited, 'otro\n', side === mover]);
  }
});

test('que un archivo movido no quepa en su sitio no afecta a otros que se le parecen', async t => {
  const route = (name: string) => lines(20).replace(/línea [1-4]\n/g, all => name + ' ' + all), shim = 'export * from "../src/a"\n';
  const { project, open } = workspace(t, { 'rutas/a.ts': route('a'), 'rutas/b.ts': route('b'), 'rutas/c.ts': route('c'), 'rutas/d.ts': route('d') });
  const copies = await open(), folder = await copies.create('claude'), fixed = (text: string) => text.replace('línea 15\n', 'corregida\n');
  // El agente mueve los cuatro y rehace uno. La persona copia dos, deja algo en su lugar y corrige otro.
  rmSync(join(folder, 'rutas'), { recursive: true });
  const redone = route('c').replace(/línea (?:[5-9]|1[0-2])\n/g, all => 'otra ' + all);
  put(folder, { 'src/a.ts': route('a'), 'src/b.ts': route('b'), 'src/c.ts': redone, 'src/d.ts': route('d') });
  put(project, { 'src/a.ts': route('a'), 'rutas/a.ts': shim, 'rutas/b.ts': fixed(route('b')), 'src/c.ts': redone, 'rutas/c.ts': fixed(route('c')) });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.deepEqual(plan.kept, [{ path: 'rutas/a.ts', reason: 'edited' }, { path: 'rutas/c.ts', reason: 'edited' }]);
  assert.deepEqual([readdirSync(join(project, 'rutas')), readdirSync(join(project, 'src'))], [['a.ts', 'c.ts'], ['a.ts', 'b.ts', 'c.ts', 'd.ts']]);
  assert.deepEqual(['rutas/a.ts', 'rutas/c.ts', 'src/b.ts', 'src/c.ts'].map(name => read(project, name)), [shim, fixed(route('c')), fixed(route('b')), redone]);
});

test('si el sitio de antes ya lo ocupa otra cosa, lo que se cambió en el archivo movido queda con otro nombre', async t => {
  const cases = [['notas', 'notas/uno.md', 'notas (2)'], ['docs/a.md', 'docs', 'a (2).md'], ...process.platform === 'win32' ? [['a.md', 'A.md', 'a (2).md']] : []] as [string, string, string][];
  for (const [old, taken, beside] of cases) for (const mover of ['agent', 'folder']) {
    const { project, open } = workspace(t, { [old]: lines(12) });
    const copies = await open(), folder = await copies.create('claude'), [here, there] = mover === 'agent' ? [folder, project] : [project, folder];
    rmSync(join(here, old.split('/')[0]!), { recursive: true });
    put(here, { 'nuevo/x.md': lines(12), [taken]: 'otra cosa\n' });
    put(there, { 'nuevo/x.md': lines(12), [old]: 'cambiado\n' + lines(12) });
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
    assert.deepEqual(plan.kept, [{ path: old, reason: 'edited', beside }]);
    assert.deepEqual([taken, beside, 'nuevo/x.md'].map(name => read(project, name)), ['otra cosa\n', 'cambiado\n' + lines(12), lines(12)]);
  }
});

test('mover un archivo y cambiar las mayúsculas de su carpeta no pierde lo que otro dejó en él', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'docs/guia.md': lines(20), 'docs/otra.md': lines(8) });
  const copies = await open(), folder = await copies.create('claude'), note = 'Esta guía está ahora en la carpeta principal.\n';
  renameSync(join(project, 'docs/guia.md'), join(project, 'guia.md'));
  put(folder, { 'docs/guia.md': note, 'guia.md': lines(20) });
  renameSync(join(folder, 'docs'), join(folder, 'Docs'));
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready' && await copies.apply('claude', plan));
  assert.deepEqual([plan.kept, readdirSync(project).sort()], [[{ path: 'Docs/guia.md', reason: 'edited' }], ['Docs', 'guia.md']]);
  assert.deepEqual([read(project, 'Docs/guia.md'), read(project, 'guia.md')], [note, lines(20)]);
});

test('que los dos cambien el nombre de otro archivo no tapa lo que se perdería de uno movido', async t => {
  const { project, open } = workspace(t, { 'utils.py': lines(12), 'informe.md': lines(20) }), api = lines(12).replace('línea 9', 'nueve');
  const copies = await open(), folder = await copies.create('claude'), notice = 'ahora está en nucleo\n' + lines(12);
  for (const root of [project, folder]) unlinkSync(join(root, 'informe.md'));
  unlinkSync(join(folder, 'utils.py'));
  put(project, { 'nucleo/utils.py': api, 'utils.py': notice, 'cierre.md': lines(20).replace('línea 5\n', 'de la persona\n') });
  put(folder, { 'nucleo/utils.py': api, 'resumen.md': lines(20).replace('línea 5\n', 'del agente\n') });
  const plan = await copies.plan('claude', 'Claude');
  assert.deepEqual(plan.kind === 'clash' && plan.files, ['cierre.md', 'resumen.md']);
  assert.equal(read(folder, 'utils.py'), notice);
});

test('si los dos cambian el nombre del mismo archivo, se elige entre lo que dejó cada uno', async t => {
  const body = (word: string) => lines(20).replace('línea 5\n', word + '\n'), mine = body('de la persona'), other = body('del agente');
  for (const side of ['agent', 'folder'] as const) {
    const { project, open } = workspace(t, { 'informe.md': lines(20), 'x.txt': 'x\n' });
    const copies = await open(), folder = await copies.create('claude');
    unlinkSync(join(project, 'informe.md'));
    unlinkSync(join(folder, 'informe.md'));
    put(project, { 'cierre.md': mine });
    put(folder, { 'resumen.md': other });
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'clash');
    assert.deepEqual(await copies.clashSides('claude'), [{ path: 'cierre.md', folder: mine, agent: null }, { path: 'resumen.md', folder: null, agent: other }]);
    for (const path of plan.files) await copies.settle('claude', path, side);
    assert.match(await join1(copies, 'claude', 'Claude'), /ready|nothing/);
    const [stays, goes] = side === 'folder' ? ['cierre.md', 'resumen.md'] : ['resumen.md', 'cierre.md'];
    assert.deepEqual([read(project, stays), existsSync(join(project, goes))], [side === 'folder' ? mine : other, false]);
  }
});

test('si una carpeta de la copia no se deja leer, Git no pasa por los accesos que tenga dentro', { skip: process.platform !== 'win32' }, async t => {
  const { base, project, open } = workspace(t, { 'web/sub/a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude'), outside = join(base, 'fuera'), clearWay = copies['clearWay'].bind(copies);
  put(outside, { 'a.txt': 'de fuera\n' });
  rmSync(join(folder, 'web/sub'), { recursive: true });
  symlinkSync(outside, join(folder, 'web/sub'), 'junction');
  put(folder, { 'b.txt': 'del agente\n' });
  copies['clearWay'] = (...all) => holding(join(folder, 'web'), () => clearWay(...all));
  // Lo suyo no depende de esa carpeta. Lo de otros iría detrás del acceso: no se pone.
  assert.equal(await join1(copies, 'claude'), 'ready');
  put(project, { 'web/sub/a.txt': 'de la persona\n' });
  assert.deepEqual(await copies.refresh('claude'), []);
  assert.deepEqual([read(outside, 'a.txt'), read(project, 'b.txt'), await copies.pending('claude')], ['de fuera\n', 'del agente\n', []]);
  copies['clearWay'] = clearWay;
  assert.deepEqual((await copies.refresh('claude')).map(file => file.path), ['web/sub/a.txt']);
  assert.deepEqual([read(outside, 'a.txt'), read(folder, 'web/sub/a.txt')], ['de fuera\n', 'de la persona\n']);
});

test('lo que un agente dejó en otra codificación se arregla aunque antes reciba lo de otro', async t => {
  const wide = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const { project, open } = workspace(t, { '.gitignore': 'clientes.csv\n', 'clientes.csv': 'nombre\n', 'a.txt': 'a\n', 'b.txt': 'uno\r\ndos\r\n' });
  const copies = await open(), folder = await copies.create('claude'), other = await copies.create('codex');
  put(folder, { '.gitignore': wide('clientes.csv\r\n*.tmp\r\n'), 'b.txt': 'uno\ntres\n' });
  put(other, { 'a.txt': 'a de Codex\n' });
  assert.equal(await join1(copies, 'codex'), 'ready');
  await copies.refresh('claude');
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual([read(project, '.gitignore'), read(project, 'b.txt')], ['clientes.csv\n*.tmp\n', 'uno\r\ntres\r\n']);
  await copies.refresh('codex');
  assert.equal(existsSync(join(other, 'clientes.csv')), false);
});

test('arreglar la codificación de un archivo nuevo no escribe detrás de un acceso', async t => {
  const wide = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const { project, base, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), outside = join(base, 'fuera');
  put(folder, { 'comun/config.ts': wide('export const version = 1;\n') });
  put(project, { 'a.txt': 'de la persona\n' });
  await copies.refresh('claude');
  // El agente la mueve fuera y deja un acceso. Lo de fuera sigue cambiando.
  renameSync(join(folder, 'comun'), outside);
  symlinkSync(outside, join(folder, 'comun'), 'junction');
  put(outside, { 'config.ts': 'export const version = 2;\n' });
  await copies.plan('claude', 'Claude');
  assert.equal(read(outside, 'config.ts'), 'export const version = 2;\n');
});

test('si el equipo se apaga durante la comprobación, lo que esta dejó no pasa por trabajo del agente', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'foto.snap': 's\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n' });
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'ready');
  unlinkSync(join(folder, 'foto.snap'));
  put(folder, { 'informe.txt': 'de la comprobación\n' });
  assert.deepEqual((await copies.pending('claude')).map(file => file.path), ['a.txt']);
  const again = await open();
  assert.deepEqual([read(folder, 'foto.snap'), existsSync(join(folder, 'informe.txt'))], ['s\n', false]);
  const plan = await again.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  assert.deepEqual(plan.files.map(file => file.path), ['a.txt']);
  assert.ok(await again.apply('claude', plan));
  assert.equal(read(project, 'a.txt'), 'del agente\n');
});

test('cuando se agota el plazo de Git, no se sigue hasta que Git ha terminado', { skip: process.platform !== 'win32' }, async t => {
  const module = childProcess as { execFile: unknown }, real = module.execFile as (...all: unknown[]) => ChildProcess, root = process.env.SystemRoot, { base } = workspace(t, {});
  let git: ChildProcess | undefined;
  module.execFile = (...all: unknown[]) => { const made = real(...all); git ??= made; return made; };
  syncBuiltinESMExports();
  // Con el equipo ocupado, `taskkill` no contesta a tiempo. Aquí no lo encuentra, y da lo mismo.
  process.env.SystemRoot = base;
  try {
    await assert.rejects(execFileGit(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      cwd: base, env: { ...process.env, SystemRoot: root }, timeout: 50, maxBuffer: 1024, shell: false,
    }), { code: 'ETIMEDOUT' });
    assert.ok(git && (git.exitCode !== null || git.signalCode !== null), 'Git seguía en marcha');
  } finally { process.env.SystemRoot = root; module.execFile = real; syncBuiltinESMExports(); }
});

test('un índice que un apagón dejó en blanco se rehace al volver a abrir', async t => {
  for (const cut of [(bytes: Buffer) => bytes.fill(0), (bytes: Buffer) => bytes.fill(0, 40), () => Buffer.alloc(0)]) {
    const { project, store, open } = workspace(t, { 'a.txt': 'a\n', 'datos.log': 'd\n' });
    const before = await open(), folder = await before.create('claude');
    // Desde ahora se ignora, pero ya estaba.
    put(project, { '.gitignore': '*.log\n' });
    await before.refresh('claude');
    put(folder, { 'b.txt': 'del agente\n' });
    for (const name of ['claude.index', 'carpeta.index']) { const path = join(store, 'indices', name); writeFileSync(path, cut(readFileSync(path))); }
    const copies = await open();
    assert.deepEqual((await copies.pending('claude')).map(file => file.path), ['b.txt']);
    assert.equal(await join1(copies, 'claude'), 'ready');
    assert.deepEqual([read(project, 'b.txt'), read(project, 'datos.log'), read(folder, 'datos.log')], ['del agente\n', 'd\n', 'd\n']);
  }
});

test('si Git se actualiza y cambia de sitio con la conversación abierta, se vuelve a buscar', async t => {
  const { base, project, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n' });
  copies['executable'] = join(base, 'antes', 'git.exe');
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'a.txt'), 'del agente\n');
});

test('borrar una conversación espera a lo que se está escribiendo en la carpeta', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), write = copies['writeFolder'].bind(copies), writing = Promise.withResolvers<void>();
  put(folder, { 'a.txt': 'del agente\n', 'b.txt': 'b\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  copies['writeFolder'] = async joined => { writing.resolve(); await delay(100); await write(joined); };
  const joined = copies.apply('claude', plan);
  await Promise.race([writing.promise, joined]);
  const erased = LiveCopies.discard(store);
  // Lo que no había empezado ya no se hace.
  await assert.rejects(copies.refresh('claude'), { code: 'damaged' });
  await erased;
  assert.ok(await joined);
  assert.deepEqual([read(project, 'a.txt'), read(project, 'b.txt'), existsSync(store)], ['del agente\n', 'b\n', false]);
});

for (const [name, link] of [['ΦΑΚΕΛΟΣ', 'φακελοσ'], ['ENLACE~1', 'enlace-largo']] as const) {
  // El segundo es el nombre corto que Windows da al otro, si el disco los tiene activos.
  test(`un acceso «${link}» en el sitio de «${name}» no deja escribir ni borrar fuera de la copia`, { skip: process.platform !== 'win32' }, async t => {
    const { base, project, open } = workspace(t, { 'a.txt': 'a\n', [name + '/x.txt']: 'del proyecto\n', [name + '/y.txt']: 'y\n' });
    if (name === 'ENLACE~1') {
      mkdirSync(join(base, 'nombre-largo'));
      if (!existsSync(join(base, 'NOMBRE~1'))) return t.skip('Este disco no da nombres cortos.');
    }
    const copies = await open(), folder = await copies.create('claude'), outside = join(base, 'fuera');
    put(outside, { 'x.txt': 'de fuera\n', 'y.txt': 'y\n' });
    rmSync(join(folder, name), { recursive: true });
    symlinkSync(outside, join(folder, link), 'junction');
    unlinkSync(join(project, name, 'y.txt'));
    put(folder, { 'a.txt': 'del agente\n' });
    assert.equal(await join1(copies, 'claude'), 'ready');
    assert.deepEqual([read(outside, 'x.txt'), read(outside, 'y.txt')], ['de fuera\n', 'y\n']);
    assert.deepEqual([read(folder, name + '/x.txt'), read(project, 'a.txt')], ['del proyecto\n', 'del agente\n']);
  });
}

test('si otro programa retiene el Git de una copia, se une en cuanto lo suelta', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), config = join(folder, '.git/config');
  put(folder, { 'a.txt': 'del agente\n' });
  await holding(join(folder, '.git/index'), () => assert.rejects(copies.plan('claude', 'Claude'), { code: 'file-busy' }));
  // Un antivirus que lo mira un momento no detiene nada.
  const putAside = copies['putAside'].bind(copies);
  let looked = 0;
  copies['putAside'] = path => {
    if (existsSync(config)) { const file = openSync(config, constants.O_RDONLY | 0x10000000); setTimeout(() => closeSync(file), 150); looked++; }
    return putAside(path);
  };
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.ok(looked && existsSync(join(folder, '.git/HEAD')));
  assert.equal(read(project, 'a.txt'), 'del agente\n');
  copies['putAside'] = putAside;
  // Descartar se cumple aunque no lo suelte. El Git del agente se rehace en cuanto se pueda.
  put(folder, { 'a.txt': 'otra vez\n' });
  await holding(join(folder, '.git/index'), () => copies.reset('claude'));
  assert.deepEqual([read(folder, 'a.txt'), await copies.pending('claude')], ['del agente\n', []]);
  put(project, { 'a.txt': 'de la persona\n' });
  await copies.refresh('claude');
  assert.deepEqual([read(folder, 'a.txt'), existsSync(join(folder, '.git/HEAD'))], ['de la persona\n', true]);
});

test('un candado que quedó puesto no impide unir', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n' });
  for (const name of ['claude.index.lock', 'carpeta.index.lock']) writeFileSync(join(store, 'indices', name), '');
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'a.txt'), 'del agente\n');
});

test('lo que un agente dejó en una carpeta que otro programa retiene no se pierde', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'privada/x.txt': 'x\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n', 'nueva/x.txt': 'del agente\n' });
  await holding(join(folder, 'nueva'), () => assert.rejects(copies.plan('claude', 'Claude'), { code: 'file-busy' }));
  // En la carpeta de la persona puede haber carpetas que nunca se dejan leer: no detienen a nadie.
  assert.equal(await holding(join(project, 'privada'), () => join1(copies, 'claude')), 'ready');
  assert.equal(read(project, 'nueva/x.txt'), 'del agente\n');
});

test('un archivo que la persona borró no vuelve aunque otro programa lo retenga en una copia', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude');
  unlinkSync(join(project, 'b.txt'));
  const program = await serving(join(folder, 'b.txt'));
  try {
    assert.deepEqual((await copies.refresh('claude')).map(file => file.path), ['b.txt']);
    // Sigue en la copia, pero nadie lo ha vuelto a escribir.
    assert.deepEqual([existsSync(join(folder, 'b.txt')), await copies.pending('claude')], [true, []]);
    put(folder, { 'a.txt': 'del agente\n' });
    assert.equal(await join1(copies, 'claude'), 'ready');
  } finally { await program.close(); }
  await copies.refresh('claude');
  assert.deepEqual([existsSync(join(folder, 'b.txt')), existsSync(join(project, 'b.txt')), read(project, 'a.txt')], [false, false, 'del agente\n']);
});

for (const how of ['abierto', 'bloqueado']) test('lo que una comprobación deja ' + how + ' no pasa por trabajo del agente ni impide saber si falla y unir', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude'), left = ['b.txt', 'informe.txt'].map(name => join(folder, name));
  put(folder, { 'a.txt': 'del agente\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  put(folder, { 'b.txt': 'de la comprobación\n', 'informe.txt': 'x\n' });
  const programs = how === 'abierto' ? await Promise.all(left.map((path, i) => serving(path, !!i))) : [];
  const run = async () => {
    await copies.tidy('claude', plan);
    assert.equal(await copies.before('claude', plan, async () => read(folder, 'a.txt')), 'a\n');
    assert.equal(read(folder, 'a.txt'), 'del agente\n');
    assert.ok(await copies.apply('claude', plan));
    assert.deepEqual([read(project, 'a.txt'), read(project, 'b.txt'), existsSync(join(project, 'informe.txt'))], ['del agente\n', 'b\n', false]);
    // Sigue abierto, y nadie lo ha vuelto a escribir.
    await copies.refresh('claude');
    assert.deepEqual([await copies.pending('claude'), await copies.leftover('claude'), (await copies.plan('claude', 'Claude')).kind], [[], '', 'nothing']);
  };
  if (how === 'abierto') await run();
  else await holding(left[0]!, () => holding(left[1]!, run));
  // Lo que su programa escribe desde entonces es trabajo del agente, como antes de comprobar.
  await programs[1]?.write('algo más');
  for (const program of programs) await program.close();
  const state = await copies.pending('claude');
  assert.deepEqual(state.map(file => file.path), how === 'abierto' ? ['informe.txt'] : []);
  assert.equal(read(folder, 'b.txt'), 'de la comprobación\n');
  await copies.refresh('claude');
  assert.deepEqual([read(folder, 'b.txt'), existsSync(left[1]!)], ['b\n', how === 'abierto']);
});

test('un programa que el agente dejó en marcha no impide escribirle, unir lo suyo ni descartarlo', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n', 'datos.txt': 'uno\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n', 'servidor.log': 'en marcha\n' });
  const server = await serving(join(folder, 'servidor.log'), true);
  try {
    // Se une lo que había al prepararlo, aunque el registro crezca mientras se comprueba.
    const plan = await copies.plan('claude', 'Claude');
    assert.ok(plan.kind === 'ready');
    await server.write('durante la comprobación');
    assert.ok(await copies.apply('claude', plan));
    assert.deepEqual([read(project, 'a.txt'), read(project, 'servidor.log'), await copies.pending('claude')], ['del agente\n', 'en marcha\n', []]);
    await server.write('después');
    assert.deepEqual((await copies.pending('claude')).map(file => file.path), ['servidor.log']);
  } finally { await server.close(); }
  assert.equal(await join1(copies, 'claude'), 'ready');

  let program = await serving(join(folder, 'datos.txt'));
  try {
    // La persona cambia lo que su programa tiene abierto: el agente recibe el mensaje y sigue con lo que tenía.
    put(project, { 'b.txt': 'de la persona\n', 'datos.txt': 'de la persona\n' });
    assert.deepEqual(await copies.refresh('claude'), []);
    assert.deepEqual([read(folder, 'b.txt'), read(folder, 'datos.txt'), copies.behind('claude'), await copies.pending('claude')], ['b\n', 'uno\n', true, []]);
    // Con lo suyo sí tendría que llegarle: se espera, y no queda nada a medias.
    put(folder, { 'c.txt': 'del agente\n' });
    await assert.rejects(copies.plan('claude', 'Claude'), { code: 'file-busy' });
    assert.deepEqual((await copies.pending('claude')).map(file => file.path), ['c.txt']);
  } finally { await program.close(); }

  // Descartar se cumple aunque no se pueda quitar todo, y lo descartado no vuelve a contar.
  put(folder, { 'a.txt': 'otra vez\n', 'datos.txt': 'del agente\n', 'nuevo.log': '1\n' });
  program = await serving(join(folder, 'datos.txt'));
  const another = await serving(join(folder, 'nuevo.log'));
  let again: LiveCopies;
  try {
    await copies.reset('claude');
    assert.deepEqual([read(folder, 'a.txt'), existsSync(join(folder, 'c.txt')), await copies.pending('claude')], ['del agente\n', false, []]);
    assert.equal((await copies.plan('claude', 'Claude')).kind, 'nothing');
    // Tampoco al volver a abrir la conversación.
    again = await open();
    assert.deepEqual(await again.pending('claude'), []);
  } finally { await program.close(); await another.close(); }
  assert.deepEqual((await again.refresh('claude')).map(file => file.path), ['b.txt', 'datos.txt']);
  assert.deepEqual([read(folder, 'b.txt'), read(folder, 'datos.txt'), existsSync(join(folder, 'nuevo.log')), await again.pending('claude')], ['de la persona\n', 'de la persona\n', false, []]);
});

test('si se descarta con la base de datos abierta y el agente vuelve a escribir en ella, se une entera', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, {});
  sql(join(project, 'app.db'), 'pragma journal_mode=wal', 'create table t(x)', "insert into t values ('de antes')");
  const copies = await open(), folder = await copies.create('claude'), all = ['app.db', 'app.db-shm', 'app.db-wal'];
  const pending = async () => (await copies.pending('claude')).map(file => file.path);
  const server = await database(join(folder, 'app.db'));
  try {
    await server.run("insert into t values ('descartado')", 'pragma wal_checkpoint', "insert into t values ('también')");
    await copies.reset('claude');
    // Sigue abierta y nadie ha vuelto a escribir en ella. Se dice cada archivo: con uno solo, el agente repondría una mezcla.
    assert.deepEqual([await pending(), copies.retained('claude')], [[], { files: all, late: false }]);
    await server.run("insert into t values ('después')");
    assert.deepEqual(await pending(), all);
    assert.equal(await join1(copies, 'claude'), 'ready');
    assert.deepEqual(rowsIn(project, 'app.db'), ['de antes', 'descartado', 'también', 'después']);
  } finally { await server.kill(); }
  // El servidor se cortó: lo último sigue en el archivo de al lado, y sin la base de datos se perdería.
  await copies.refresh('claude');
  assert.deepEqual([rowsIn(folder, 'app.db'), await pending()], [['de antes', 'descartado', 'también', 'después'], []]);
});

test('con el servidor del agente en marcha, cada unión lleva su base de datos una sola vez', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { '.gitignore': '*-shm\n*-wal\n' }), app = join(project, 'app.db');
  sql(app, 'pragma journal_mode=wal', 'create table t(x)');
  const copies = await open(), folder = await copies.create('claude'), server = await database(join(folder, 'app.db'));
  try {
    await server.run("insert into t values ('del agente')");
    sqlCut(app, "insert into t values ('de la persona')");
    assert.equal(await join1(copies, 'claude', 'Claude'), 'ready');
    assert.deepEqual(rowsIn(project, 'app (Claude).db'), ['del agente']);
    // Nadie ha vuelto a escribir en ella, y sigue abierta.
    assert.deepEqual([await copies.pending('claude'), await join1(copies, 'claude', 'Claude')], [[], 'nothing']);
    await server.run("insert into t values ('otra')");
    assert.equal(await join1(copies, 'claude', 'Claude'), 'ready');
    assert.deepEqual([rowsIn(project, 'app (Claude 2).db'), rowsIn(app)], [['del agente', 'otra'], ['de la persona']]);
  } finally { await server.kill(); }
  await copies.refresh('claude');
  assert.deepEqual([rowsIn(folder, 'app.db'), await copies.pending('claude'), copies.retained('claude').files], [[], [], []]);
});

test('lo que se descartó de una base de datos se quita cuando la sueltan entera', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'app.db': 'uno', 'app.db-wal': 'dos', '.gitignore': '*-journal\n' });
  const copies = await open(), folder = await copies.create('claude');
  const state = () => ['app.db', 'app.db-wal', 'app.db-journal'].map(name => existsSync(join(folder, name)) ? read(folder, name) : null);
  const pending = async () => (await copies.pending('claude')).map(file => file.path);
  const discard = async (files: Files, open = ['app.db', 'app.db-wal']) => {
    put(folder, files);
    const programs = await Promise.all(open.map(name => serving(join(folder, name))));
    await copies.reset('claude');
    assert.deepEqual(await pending(), []);
    return programs;
  };
  // Con la base de datos de antes y lo de al lado de ahora, el agente abriría una mezcla. Lo que nadie retiene se quita ya.
  let programs = await discard({ 'app.db': 'del agente', 'app.db-wal': 'suyo', 'app.db-journal': 'suyo' });
  await programs[0]!.close();
  await copies.refresh('claude');
  assert.deepEqual([state(), await pending()], [['del agente', 'suyo', null], []]);
  await programs[1]!.close();
  await copies.refresh('claude');
  assert.deepEqual([state(), await pending()], [['uno', 'dos', null], []]);
  // SQLite no abre lo de al lado hasta la primera consulta: también puede estar retenida solo la base de datos.
  // Al lado no puede quedar lo de antes: al leerla, SQLite lo pasaría a ella.
  programs = await discard({ 'app.db': 'del agente', 'app.db-wal': 'suyo' }, ['app.db']);
  assert.deepEqual(state(), ['del agente', null, null]);
  // Leerla no es escribir en ella, aunque deje algo al lado.
  put(folder, { 'app.db-wal': '', 'app.db-shm': 'x' });
  assert.deepEqual([await pending(), copies.retained('claude').files], [[], ['app.db', 'app.db-wal']]);
  // Mientras espera, no se lee lo que irá en su sitio.
  const blobs = copies['blobs'].bind(copies);
  let file = -1;
  copies['blobs'] = async ids => { file = openSync(join(folder, 'app.db'), constants.O_RDONLY | 0x10000000); return blobs(ids); };
  await copies.refresh('claude');
  assert.deepEqual([state(), await pending(), file], [['del agente', null, null], [], -1]);
  await programs[0]!.close();
  // Otro programa la toma justo cuando se iba a reponer.
  try { await copies.refresh('claude'); } finally { copies['blobs'] = blobs; closeSync(file); }
  assert.deepEqual(state(), ['del agente', null, null]);
  // O la base de datos se repone y lo de al lado no. Lo que ya está bien no se vuelve a escribir.
  const written = () => statSync(join(folder, 'app.db')).mtimeMs;
  copies['blobs'] = async ids => { const found = new Map(await blobs(ids)); for (const [id, bytes] of found) if (String(bytes) === 'dos') found.delete(id); return found; };
  try { await copies.refresh('claude'); } finally { copies['blobs'] = blobs; }
  assert.deepEqual([state(), await pending()], [['uno', null, null], []]);
  let since = written();
  await copies.refresh('claude');
  assert.deepEqual([state(), await pending(), existsSync(join(folder, 'app.db-shm')), written()], [['uno', 'dos', null], [], false, since]);

  // Al cerrarla, SQLite quita lo de al lado. No es trabajo del agente.
  programs = await discard({ 'app.db': 'del agente', 'app.db-wal': 'suyo' });
  for (const program of programs) await program.close();
  unlinkSync(join(folder, 'app.db-wal'));
  await copies.refresh('claude');
  assert.deepEqual([state(), await pending()], [['uno', 'dos', null], []]);

  // Solo sobra uno, y mientras lo retienen SQLite quita otro que estaba bien.
  programs = await discard({ 'app.db-journal': 'suyo' }, ['app.db-journal']);
  await copies.refresh('claude');
  assert.deepEqual(state(), ['uno', 'dos', 'suyo']);
  unlinkSync(join(folder, 'app.db-wal'));
  await copies.refresh('claude');
  assert.deepEqual([state(), await pending()], [['uno', null, 'suyo'], []]);
  since = written();
  await programs[0]!.close();
  await copies.refresh('claude');
  assert.deepEqual([state(), await pending(), written()], [['uno', 'dos', null], [], since]);

  // Solo cambió lo de al lado, y después su programa lo pasa a la base de datos.
  programs = await discard({ 'app.db-wal': 'suyo' });
  for (const program of programs) await program.close();
  put(folder, { 'app.db': 'uno y lo suyo' });
  assert.deepEqual(await pending(), ['app.db', 'app.db-wal']);
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual([read(project, 'app.db'), read(project, 'app.db-wal')], ['uno y lo suyo', 'suyo']);

  // Si lo retenido es solo lo de al lado, la que el agente cree después ahí es suya.
  programs = await discard({ 'nueva.db': 'del agente', 'nueva.db-wal': 'suyo' }, ['nueva.db-wal']);
  assert.equal(existsSync(join(folder, 'nueva.db')), false);
  put(folder, { 'nueva.db': 'otra' });
  assert.deepEqual(await pending(), ['nueva.db', 'nueva.db-wal']);
  await programs[0]!.close();
  await copies.refresh('claude');
  assert.equal(read(folder, 'nueva.db'), 'otra');
});

test('una carpeta de la copia que sus permisos no dejan leer no detiene al agente', { skip: process.platform !== 'win32' }, async t => {
  for (const name of ['tmpq1w2e3', 'salida']) for (const how of ['lista', 'todo'] as const) {
    const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n', 'salida/x.txt': 'x\n', 'salida/dentro/y.txt': 'y\n' });
    const copies = await open(), folder = await copies.create('claude');
    put(folder, { 'a.txt': 'del agente\n', [name + '/x.txt']: 'x\n', [name + '/dentro/y.txt']: 'y\n' });
    const reopen = closeFolder(join(folder, name), how);
    try {
      assert.equal(await join1(copies, 'claude'), 'ready');
      put(project, { 'b.txt': 'de la persona\n' });
      assert.deepEqual((await copies.refresh('claude')).map(({ path }) => path), ['b.txt'], name + ' ' + how);
      put(folder, { 'a.txt': 'otra vez\n' });
      assert.equal(await join1(copies, 'claude'), 'ready');
      put(folder, { 'a.txt': 'para descartar\n' });
      await copies.reset('claude');
      assert.deepEqual([read(folder, 'a.txt'), read(folder, 'b.txt')], ['otra vez\n', 'de la persona\n']);
    } finally { reopen(); }
    for (const root of [project, folder]) assert.deepEqual([read(root, 'salida/x.txt'), read(root, 'salida/dentro/y.txt')], ['x\n', 'y\n']);
  }
});

test('por una carpeta que sus permisos no dejan leer tampoco se llega a lo que hay detrás de un acceso', { skip: process.platform !== 'win32' }, async t => {
  // El acceso ocupa el sitio de una carpeta, o está en una carpeta que ocupa el de un archivo. De uno en uno: juntos, uno taparía al otro.
  for (const how of ['lista', 'todo'] as const) for (const [file, place, link] of [['salida/sub/y.txt', 'salida/sub', 'salida/sub'], ['salida/z', 'salida/z', 'salida/z/dentro']] as const) {
    const { base, project, open } = workspace(t, { 'b.txt': 'b\n', [file]: 'y\n', 'salida/x.txt': 'x\n' });
    const copies = await open(), folder = await copies.create('claude'), outside = join(base, 'fuera');
    put(outside, { 'y.txt': 'suyo\n', 'otro.txt': 'otro\n' });
    rmSync(join(folder, place), { recursive: true });
    mkdirSync(dirname(join(folder, link)), { recursive: true });
    symlinkSync(outside, join(folder, link), 'junction');
    const reopen = closeFolder(join(folder, 'salida'), how);
    try {
      put(project, { 'b.txt': 'de la persona\n', [file]: 'de la persona\n' });
      for (const run of [() => copies.refresh('claude'), () => copies.reset('claude')]) await run().catch(error => assert.ok(error instanceof LiveCopiesError, String(error)));
      assert.deepEqual([read(outside, 'y.txt'), read(outside, 'otro.txt')], ['suyo\n', 'otro\n'], how + ' ' + link);
    } finally { reopen(); }
  }
});

test('descartar un programa que sigue en marcha no deja a ARCONTE parado', { skip: process.platform !== 'win32' }, async t => {
  const [before, built] = ['findstr.exe', 'sort.exe'].map(name => readFileSync(join(process.env.SystemRoot!, 'System32', name))) as [Buffer, Buffer];
  const names = ['uno.exe', 'dos.exe', 'tres.exe'], { open } = workspace(t, { 'a.txt': 'a\n', ...Object.fromEntries(names.map(name => [name, before])) });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n', ...Object.fromEntries(names.map(name => [name, built])) });
  const programs = await Promise.all(names.map(async name => {
    const program = spawn(join(folder, name), { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    program.unref();
    (program.stdin as Socket).unref();
    await once(program, 'spawn');
    return program;
  }));
  const pauses = monitorEventLoopDelay({ resolution: 5 });
  pauses.enable();
  await copies.reset('claude');
  await copies.refresh('claude');
  pauses.disable();
  // Con cada uno se insistía 50 veces, sin atender nada mientras tanto.
  assert.ok(pauses.max < 1e9, `${Math.round(pauses.max / 1e6)} ms sin responder`);
  assert.equal(read(folder, 'a.txt'), 'a\n');
  assert.deepEqual(await copies.pending('claude'), []);
  for (const program of programs) { program.stdin!.end(); await once(program, 'exit'); }
  await copies.refresh('claude');
  assert.ok(names.every(name => readFileSync(join(folder, name)).equals(before)));
});

test('una carpeta puesta en el lugar de un archivo, con algo abierto dentro, no impide descartar lo demás', { skip: process.platform !== 'win32' }, async t => {
  const { open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n', datos: 'un archivo\n', 'Docs/uno.txt': 'uno\n' });
  const copies = await open(), folder = await copies.create('claude');
  for (const name of ['b.txt', 'datos']) unlinkSync(join(folder, name));
  renameSync(join(folder, 'Docs'), join(folder, 'docs'));
  put(folder, { 'a.txt': 'del agente\n', 'datos/base.db': '1', 'datos/otro.txt': '2', 'nuevo.txt': '3' });
  const programs = [await serving(join(folder, 'datos/base.db')), await serving(join(folder, 'docs/uno.txt'))];
  try {
    await copies.reset('claude');
    assert.deepEqual([read(folder, 'a.txt'), read(folder, 'b.txt'), existsSync(join(folder, 'nuevo.txt')), read(folder, 'docs/uno.txt')], ['a\n', 'b\n', false, 'uno\n']);
    // Una base de datos abierta crea y quita archivos a su lado.
    put(folder, { 'datos/base.db-journal': 'x' });
    unlinkSync(join(folder, 'datos/base.db-journal'));
    assert.equal((await copies.pending('claude')).some(file => file.path.startsWith('datos')), false);
    await copies.refresh('claude');
  } finally { for (const program of programs) await program.close(); }
  await copies.refresh('claude');
  assert.equal(read(folder, 'datos'), 'un archivo\n');
  await copies.reset('claude');
  assert.deepEqual([readdirSync(folder).sort(), await copies.pending('claude')], [['.git', 'Docs', 'a.txt', 'b.txt', 'datos'], []]);
});

test('un archivo que la persona borró no vuelve porque en la copia no se pudiera reponer', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'notas/x.txt': 'x\n' });
  const copies = await open(), folder = await copies.create('claude');
  // El agente cambia la carpeta por un archivo, que un programa suyo tiene abierto.
  rmSync(join(folder, 'notas'), { recursive: true });
  const program = await serving(join(folder, 'notas'));
  try {
    await copies.reset('claude');
    rmSync(join(project, 'notas'), { recursive: true });
    await copies.refresh('claude');
  } finally { await program.close(); }
  await copies.refresh('claude');
  assert.deepEqual([readdirSync(folder).sort(), await copies.pending('claude')], [['.git', 'a.txt'], []]);
});

test('lo que alguien escribe mientras se repone un archivo es trabajo del agente', { skip: process.platform !== 'win32' }, async t => {
  const { open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude'), blobs = copies['blobs'].bind(copies), git = copies['git'].bind(copies);
  put(folder, { 'b.txt': 'del agente\n' });
  const program = await serving(join(folder, 'b.txt'));
  copies['git'] = (...all: Parameters<typeof git>) => {
    if (all[0][0] === 'read-tree') put(folder, { 'nuevo.txt': 'más trabajo\n' });
    return git(...all);
  };
  try { await copies.reset('claude'); } finally { await program.close(); }
  copies['git'] = git;
  copies['blobs'] = async ids => { put(folder, { 'b.txt': 'más trabajo\n' }); return blobs(ids); };
  await copies.refresh('claude');
  copies['blobs'] = blobs;
  assert.deepEqual([read(folder, 'b.txt'), (await copies.pending('claude')).map(file => file.path)], ['más trabajo\n', ['b.txt', 'nuevo.txt']]);
  // Y lo que escribe entre que se mira un archivo descartado y se quita.
  const again = await serving(join(folder, 'nuevo.txt')), untouched = copies['untouched'].bind(copies);
  try { await copies.reset('claude'); } finally { await again.close(); }
  assert.deepEqual(copies.retained('claude').files, ['nuevo.txt']);
  copies['untouched'] = async scope => {
    copies['untouched'] = untouched;
    const still = await untouched(scope);
    put(folder, { 'nuevo.txt': 'a la vez\n' });
    return still;
  };
  await copies.refresh('claude');
  assert.deepEqual([read(folder, 'nuevo.txt'), (await copies.pending('claude')).map(file => file.path)], ['a la vez\n', ['nuevo.txt']]);
});

test('si una copia se queda a medias al recibir lo de otros, el agente no empieza a trabajar en ella', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'docs/b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude'), clearWay = copies['clearWay'].bind(copies);
  put(project, { 'a.txt': 'otra\n' });
  // Justo entonces un programa toma una carpeta, y mientras la tenga no se sabe cómo está la copia.
  let file = -1;
  copies['clearWay'] = (...all: Parameters<typeof clearWay>) => {
    if (file < 0) file = openSync(join(folder, 'docs'), constants.O_RDONLY | 0x10000000);
    return clearWay(...all);
  };
  try { await assert.rejects(copies.refresh('claude'), { code: 'file-busy' }); } finally { closeSync(file); }
  assert.deepEqual((await copies.refresh('claude')).map(({ path }) => path), ['a.txt']);
  assert.deepEqual([read(folder, 'a.txt'), await copies.pending('claude')], ['otra\n', []]);
});

test('lo que un programa retenía no se quita detrás de un acceso', { skip: process.platform !== 'win32' }, async t => {
  const { base, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), outside = join(base, 'fuera');
  put(folder, { 'salida/informe.txt': 'x\n' });
  const program = await serving(join(folder, 'salida/informe.txt'));
  try { await copies.reset('claude'); } finally { await program.close(); }
  // El agente se lleva la carpeta a otro sitio y deja un acceso en su lugar.
  renameSync(join(folder, 'salida'), outside);
  symlinkSync(outside, join(folder, 'salida'), 'junction');
  await copies.refresh('claude');
  assert.equal(read(outside, 'informe.txt'), 'x\n');
});

test('descartar no necesita leer lo que hay en la copia', async t => {
  const { open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open({ files: 5 }), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n', ...Object.fromEntries(lines(9).trim().split('\n').map(name => [name + '.txt', name])) });
  await assert.rejects(copies.plan('claude', 'Claude'), { code: 'too-large' });
  await copies.reset('claude');
  assert.deepEqual([readdirSync(folder).sort(), read(folder, 'a.txt')], [['.git', 'a.txt'], 'a\n']);
});

test('descartar quita también lo que escondía un .gitignore del agente', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { '.gitignore': 'dist/\n', 'a.txt': 'del agente\n', 'dist/salida.js': 'x\n', 'dist/.gitignore': 'mapas/\n', 'dist/mapas/uno.map': 'x\n' });
  put(project, { 'b.txt': 'de la persona\n' });
  await copies.reset('claude');
  assert.deepEqual([readdirSync(folder).sort(), await copies.pending('claude')], [['.git', 'a.txt', 'b.txt'], []]);
  // También si ya lo tenía apuntado, como después de un choque.
  put(folder, { '.gitignore': 'dist/\n', 'a.txt': 'del agente\n', 'dist/salida.js': 'x\n' });
  put(project, { 'a.txt': 'de la persona\n' });
  assert.equal(await join1(copies, 'claude'), 'clash');
  await copies.reset('claude');
  assert.deepEqual([readdirSync(folder).sort(), read(folder, 'a.txt'), await copies.pending('claude')], [['.git', 'a.txt', 'b.txt'], 'de la persona\n', []]);
});

test('si una versión anterior abrió la conversación entretanto, lo que hizo no se deshace al volver', async t => {
  const { store, open } = workspace(t, { 'a.txt': 'a\n', 'c.txt': 'c\n' }), path = join(store, 'estado.json');
  const copies = await open(), folder = await copies.create('claude'), other = await copies.create('codex');
  put(folder, { 'a.txt': 'del agente\n' });
  put(other, { 'c.txt': 'de Codex\n' });
  const plan = await copies.plan('claude', 'Claude'), second = await copies.plan('codex', 'Codex');
  assert.ok(plan.kind === 'ready' && second.kind === 'ready');
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  // Así sabe a qué estado devolver una copia. Al abrir lo quita y sigue.
  assert.deepEqual([saved.visiting.id, saved.visiting.commit], ['claude', plan.commit]);
  delete saved.visiting;
  writeFileSync(path, JSON.stringify(saved));
  put(folder, { 'a.txt': 'con la otra versión\n', 'b.txt': 'b\n' });
  const again = await open();
  assert.deepEqual((await again.pending('claude')).map(file => file.path), ['a.txt', 'b.txt']);
  assert.equal(read(folder, 'a.txt'), 'con la otra versión\n');
  // También si se cerró mientras comprobaba cómo estaba la carpeta antes de lo de otro: solo vale lo que apuntó ella.
  writeFileSync(path, JSON.stringify({ ...saved, visiting: { id: 'codex', commit: second.commit } }));
  put(other, { 'c.txt': 'c\n' });
  const last = await open();
  assert.deepEqual((await last.pending('claude')).map(file => file.path), ['a.txt', 'b.txt']);
  assert.deepEqual([(await last.pending('codex')).map(file => file.path), read(other, 'c.txt')], [['c.txt'], 'de Codex\n']);
});

test('si el equipo se apaga al descartar un choque, sus marcas no quedan como trabajo del agente', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n' });
  put(project, { 'a.txt': 'de la persona\n' });
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'clash');
  const save = copies['save'].bind(copies);
  copies['save'] = () => { save(); assert.fail('El equipo se apagó.'); };
  await assert.rejects(copies.reset('claude'), /apagó/);
  const again = await open();
  assert.deepEqual([await again.pending('claude'), read(folder, 'a.txt')], [[], 'de la persona\n']);
});

test('una conversación se abre aunque otro programa siga reteniendo algo de una copia a medias', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n', 'docs/c.txt': 'c\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(project, { 'a.txt': 'otra\n', 'b.txt': 'otra\n' });
  const git = copies['git'].bind(copies);
  copies['git'] = async (...all: Parameters<typeof git>) => {
    if (all[0][0] !== 'read-tree') return git(...all);
    await git(...all);
    copies['git'] = () => assert.fail('El equipo se apagó.');
    return copies['git']([]);
  };
  await assert.rejects(copies.refresh('claude'), /apagó/);
  // Sin poder mirar una carpeta no se sabe cómo está la copia: se deja para cuando se necesite.
  await holding(join(folder, 'docs'), async () => { await assert.rejects((await open()).refresh('claude'), { code: 'file-busy' }); });
  const again = await holding(join(folder, 'b.txt'), () => open());
  assert.deepEqual((await again.refresh('claude')).map(file => file.path), ['a.txt', 'b.txt']);
  assert.deepEqual([read(folder, 'a.txt'), read(folder, 'b.txt')], ['otra\n', 'otra\n']);
  assert.deepEqual(await again.pending('claude'), []);
});

for (const [what, held, other] of [['retirado', 'lib', 'a.txt'], ['escrito', 'a.txt', 'lib/z.py']] as const) {
  test(`si una unión falla y otro programa no deja devolver lo ya ${what}, se termina de devolver antes de seguir`, { skip: process.platform !== 'win32' }, async t => {
    const before = { 'a.txt': 'a\n', 'lib/otro.py': 'o\n', 'lib/z.py': 'de la persona\n', 'zz.txt': 'z\n' };
    const { project, open } = workspace(t, before);
    const copies = await open(), folder = await copies.create('claude'), write = copies['put'].bind(copies);
    const now = () => Object.fromEntries(Object.keys(before).map(path => [path, existsSync(join(project, path)) ? read(project, path) : '']));
    put(folder, { 'a.txt': 'del agente\n', 'zz.txt': 'del agente\n' });
    unlinkSync(join(folder, 'lib/z.py'));
    const plan = await copies.plan('claude', 'Claude') as LiveReady;
    assert.equal(plan.kind, 'ready');
    // El último archivo no se deja escribir, y para entonces otro programa retiene algo de lo anterior.
    chmodSync(join(project, 'zz.txt'), 0o444);
    let file: number | undefined;
    copies['put'] = (...all: Parameters<typeof write>) => {
      if (all[0] === 'zz.txt') file ??= openSync(join(project, held), constants.O_RDONLY | 0x10000000);
      return write(...all);
    };
    try {
      await assert.rejects(copies.apply('claude', plan), { code: 'file-busy' });
      assert.equal(read(project, other), before[other]);
    } finally { closeSync(file!); }
    // Lo que faltaba por devolver no es trabajo de la persona.
    await assert.rejects(copies.apply('claude', plan), { code: 'file-busy', message: /zz\.txt/ });
    assert.deepEqual(now(), before);
    chmodSync(join(project, 'zz.txt'), 0o666);
    const joined = await copies.apply('claude', plan);
    assert.deepEqual(now(), { ...before, 'a.txt': 'del agente\n', 'lib/z.py': '', 'zz.txt': 'del agente\n' });
    assert.equal((await copies.undo([joined!.id])).kind, 'undone');
    assert.deepEqual(now(), before);
  });
}

test('lo que un agente dejó en archivos de solo lectura también se une', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'uno\r\ndos\r\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'uno\ntres\n' });
  writeFileSync(join(folder, 'nuevo.js'), Buffer.from('// año\n', 'latin1'));
  for (const name of ['a.txt', 'nuevo.js']) chmodSync(join(folder, name), 0o444);
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual([read(project, 'a.txt'), read(project, 'nuevo.js')], ['uno\r\ntres\r\n', '// año\n']);
});

test('un archivo que otro programa retiene mientras se lee una copia se puede volver a intentar', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n' });
  await holding(join(folder, 'a.txt'), () => assert.rejects(copies.plan('claude', 'Claude'), { code: 'file-busy' }));
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'a.txt'), 'del agente\n');
});

test('si no se puede leer un `.gitignore`, lo que ignora no se da por nuevo', { skip: process.platform !== 'win32' }, async t => {
  const { project, open } = workspace(t, { '.gitignore': 'claves.local\n', 'sub/.gitignore': '*.log\n', 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), indexes = join(copies['storeRoot'], 'indices'), later = new Date(Date.now() + 60_000);
  // Esos archivos llevan ahí mucho tiempo: Git no los vuelve a comparar, y lo único que ve distinto es lo ignorado.
  for (const name of readdirSync(indexes)) utimesSync(join(indexes, name), later, later);
  put(project, { 'claves.local': 'x\n' });
  await holding(join(project, '.gitignore'), () => assert.rejects(copies.refresh('claude'), { code: 'file-busy' }));
  await copies.refresh('claude');
  assert.deepEqual(await copies.files(), ['.gitignore', 'a.txt', 'sub/.gitignore']);
  put(folder, { 'a.txt': 'del agente\n', 'sub/x.log': 'x\n' });
  await holding(join(folder, 'sub/.gitignore'), () => assert.rejects(copies.plan('claude', 'Claude'), { code: 'file-busy' }));
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  assert.deepEqual(plan.files.map(file => file.path), ['a.txt']);
});

test('si el equipo se apaga mientras una copia recibe lo de otros, al volver solo tiene lo del agente', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude'), git = copies['git'].bind(copies);
  put(folder, { 'b.txt': 'del agente\n' });
  put(project, { 'a.txt': 'de la persona\n' });
  copies['git'] = async (...all: Parameters<typeof git>) => {
    const output = await git(...all);
    if (all[0][0] !== 'read-tree') return output;
    copies['git'] = async () => { throw new Error('apagón'); };
    return copies['git']([]);
  };
  await assert.rejects(copies.plan('claude', 'Claude'), /apagón/);
  const again = await open();
  assert.deepEqual([read(folder, 'a.txt'), read(folder, 'b.txt')], ['a\n', 'del agente\n']);
  assert.deepEqual((await again.pending('claude')).map(file => file.path), ['b.txt']);
});

test('lo que la persona elige en un choque vale aunque la copia se quedara a medias', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'del agente\n' });
  put(project, { 'a.txt': 'de la persona\n' });
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'clash');
  put(folder, { 'a.txt': 'lo resuelve el agente\n' });
  put(project, { 'b.txt': 'otra\n' });
  cut(copies, 2);
  await assert.rejects(copies.plan('claude', 'Claude'), /cortado/);
  await copies.settle('claude', 'a.txt', 'folder');
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'nothing');
  assert.equal(read(folder, 'a.txt'), 'de la persona\n');
});

test('lo que una versión anterior apartó de una copia vuelve a ella', async t => {
  const { store, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), path = join(store, 'estado.json');
  put(folder, { 'a.txt': 'del agente\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  // Se cerró mientras se probaba cómo estaba la carpeta antes de la unión.
  put(folder, { 'a.txt': 'a\n' });
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), visiting: { id: 'claude', commit: plan.commit } }));
  await open();
  assert.equal(read(folder, 'a.txt'), 'del agente\n');
});

for (const how of ['reset', 'remove']) test('lo que se descarta no vuelve aunque la copia se quedara a medio comprobar: ' + how, async t => {
  const { open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), git = copies['git'].bind(copies);
  put(folder, { 'a.txt': 'trabajo\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  // La prueba termina, pero algo retiene un archivo justo cuando hay que devolver el trabajo a la copia.
  await assert.rejects(copies.before('claude', plan, async () => {
    copies['git'] = async (...all: Parameters<typeof git>) => {
      if (all[0][0] === 'read-tree') throw new LiveCopiesError('file-busy', 'retenido');
      return git(...all);
    };
  }), /retenido/);
  copies['git'] = git;
  if (how === 'reset') await copies.reset('claude');
  else { await copies.remove('claude'); await copies.create('claude'); }
  await (await open()).refresh('claude');
  assert.equal(read(folder, 'a.txt'), 'a\n');
});

test('Git compara el contenido de lo que se escribió hace un momento, aunque conserve la fecha', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'aaaa', 'docs/x.txt': 'x\n' });
  const copies = await open(), folder = await copies.create('claude'), git = copies['git'].bind(copies);
  // Git escribió cada índice dos segundos después que el archivo, y con el equipo ocupado esta parte llega un minuto más tarde.
  const date = new Date(Date.now() - 60_000), late = new Date(date.getTime() + 2000);
  let meanwhile = () => {};
  copies['git'] = async (...all: Parameters<typeof git>) => {
    const output = await git(...all);
    if (all[0][0] === 'update-index') meanwhile();
    if (['update-index', 'write-tree', 'read-tree'].includes(all[0][0]!) && all[1]) utimesSync(all[1].index, late, late);
    return output;
  };
  const write = (root: string, text: string) => { put(root, { 'a.txt': text }); utimesSync(join(root, 'a.txt'), date, date); };
  for (const text of ['bbbb', 'cccc']) {
    write(project, text);
    assert.deepEqual((await copies.readFolder()).map(file => file.path), ['a.txt'], text);
  }
  await copies.refresh('claude');
  for (const text of ['dddd', 'eeee']) {
    write(folder, text);
    assert.equal(await join1(copies, 'claude'), 'ready', text);
    assert.equal(read(project, 'a.txt'), text);
    write(folder, text);
  }
  // Al unir se retira lo que dejó la comprobación, también lo que escriba mientras tanto.
  put(folder, { 'b.txt': 'del agente\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  write(folder, 'eeee');
  put(folder, { 'b.txt': 'de la comprobación\n' });
  meanwhile = () => write(folder, 'ffff');
  assert.ok(await copies.apply('claude', plan));
  assert.deepEqual([read(folder, 'a.txt'), read(folder, 'b.txt')], ['eeee', 'del agente\n']);
  if (process.platform !== 'win32') return;
  // También si otro programa no deja despejar la copia.
  meanwhile = () => {};
  write(folder, 'gggg');
  const last = await copies.plan('claude', 'Claude');
  assert.ok(last.kind === 'ready');
  renameSync(join(folder, 'docs'), join(folder, 'Docs'));
  for (const text of ['gggg', 'hhhh']) {
    write(folder, text);
    await holding(join(folder, 'Docs/x.txt'), () => copies.tidy('claude', last));
    assert.equal(read(folder, 'a.txt'), 'gggg');
    write(folder, 'iiii');
    assert.match(await copies.pendingPatch('claude', 'a.txt'), /iiii/);
  }
});

test('lo que cambia mientras se abre una conversación llega a los agentes, aunque conserve el tamaño y la fecha', async t => {
  const { project, open } = workspace(t, {});
  const { git, start } = LiveCopies.prototype as unknown as { git: LiveCopies['git']; start: LiveCopies['start'] };
  t.after(() => Object.assign(LiveCopies.prototype, { git, start }));
  const date = new Date(Date.now() - 60_000), late = new Date(date.getTime() + 2000);
  const write = (text: string) => { put(project, { 'a.txt': text }); utimesSync(join(project, 'a.txt'), date, date); };
  write('aaaa');
  // Git escribió el índice dos segundos después que el archivo.
  LiveCopies.prototype['git'] = async function (this: LiveCopies, ...all: Parameters<typeof git>) {
    const output = await git.apply(this, all);
    if (all[0][0] === 'update-index' && all[1]) utimesSync(all[1].index, late, late);
    return output;
  };
  LiveCopies.prototype['start'] = function (this: LiveCopies, ...all: Parameters<typeof start>) { write('bbbb'); return start.apply(this, all); };
  assert.equal(read(await (await open()).create('claude'), 'a.txt'), 'bbbb');
});

test('si Git no responde a tiempo al preparar una unión, no se le echa la culpa a un programa del agente', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude'), { git } = LiveCopies.prototype as unknown as { git: LiveCopies['git'] };
  put(folder, { 'a.txt': 'de Claude\n' });
  put(project, { 'b.txt': 'de la persona\n' });
  let slow = true;
  copies['git'] = async (...all: Parameters<typeof git>) => {
    if (slow && all[0][0] === 'read-tree') throw new LiveCopiesError('file-busy', 'Git tardó demasiado en responder.', { cause: Object.assign(new Error(), { code: 'ETIMEDOUT' }) });
    return git.apply(copies, all);
  };
  await assert.rejects(copies.plan('claude', 'Claude'), /tardó demasiado/);
  assert.deepEqual(copies.retained('claude'), { files: [], late: false });
  slow = false;
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual([read(project, 'a.txt'), read(folder, 'b.txt')], ['de Claude\n', 'de la persona\n']);
});

test('una carpeta sin archivos también se puede abrir', async t => {
  const { project, open } = workspace(t, {});
  const copies = await open(), folder = await copies.create('claude');
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'nothing');
  put(folder, { 'a.txt': 'a\n' });
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  await copies.apply('claude', plan);
  assert.equal(read(project, 'a.txt'), 'a\n');
});

test('lo que se sabe de un índice deja de valer si otro lo cambió', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'a2\n' });
  await copies['git'](['add', 'a.txt'], copies['copyScope']('claude'));
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'a.txt'), 'a2\n');
});

test('una sesión que se cerró sin terminar no toca lo que otra volvió a abrir', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const first = await open(), folder = await first.create('claude'), other = await first.create('codex');
  put(folder, { 'a.txt': 'a de Claude\n' });
  const old = await first.plan('claude', 'Claude'), state = () => read(store, 'estado.json');
  assert.ok(old.kind === 'ready');
  // Con el equipo ocupado, la comprobación tarda en pararse más de lo que se espera por ella.
  let begun = () => {}, finish = () => {};
  const started = new Promise<void>(resolve => { begun = resolve; });
  const late = first.before('claude', old, () => new Promise<void>(resolve => { finish = resolve; begun(); }));
  await started;
  const second = await open();
  assert.equal(read(folder, 'a.txt'), 'a de Claude\n');
  put(other, { 'b.txt': 'b de Codex\n' });
  for (const id of ['codex', 'claude']) assert.equal(await join1(second, id), 'ready');
  const saved = state();
  finish();
  await late.catch(() => {});
  await assert.rejects(first.tidy('claude', old), /se volvió a abrir/);
  assert.deepEqual([read(folder, 'a.txt'), read(folder, 'b.txt'), state()], ['a de Claude\n', 'b de Codex\n', saved]);
  put(folder, { 'a.txt': 'a de Claude\nmás\n' });
  assert.equal(await join1(second, 'claude'), 'ready');
  assert.deepEqual([read(project, 'a.txt'), read(project, 'b.txt')], ['a de Claude\nmás\n', 'b de Codex\n']);
});

test('empezar una conversación en un proyecto grande no detiene a las que ya trabajan en él', async t => {
  const { base, project, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const first = await open(), folder = await first.create('claude');
  put(folder, { 'a.txt': 'de Claude\n' });
  // La primera lectura de miles de archivos tarda segundos.
  const { stage } = LiveCopies.prototype as unknown as { stage: LiveCopies['stage'] };
  let begun = () => {}, finish = () => {}, reads = 0;
  const started = new Promise<void>(resolve => { begun = resolve; }), read1 = new Promise<void>(resolve => { finish = resolve; });
  LiveCopies.prototype['stage'] = async function (this: LiveCopies, ...all: Parameters<typeof stage>) {
    const left = await stage.apply(this, all);
    if (this !== first && !reads++) { begun(); await read1; }
    return left;
  };
  const start = () => LiveCopies.open({ projectRoot: project, storeRoot: join(base, 'otra') }), opening = [start(), start()];
  try {
    await started;
    assert.equal(await Promise.race([join1(first, 'claude'), delay(20_000, 'esperando a la otra', { ref: false })]), 'ready');
    unlinkSync(join(project, 'b.txt'));
    assert.equal(reads, 1, 'La segunda apertura espera: las dos escribirían a la vez en el mismo Git.');
  } finally { finish(); LiveCopies.prototype['stage'] = stage; }
  // Lo que cambió mientras leía también le llega. Abrirla dos veces a la vez no la estropea: sigue la última.
  const [old, second] = await Promise.all(opening);
  await assert.rejects(old!.create('codex'), /se volvió a abrir/);
  const other = await second!.create('codex');
  assert.deepEqual([read(other, 'a.txt'), existsSync(join(other, 'b.txt')), await second!.pending('codex')], ['de Claude\n', false, []]);
});

test('volver a abrir una conversación espera a lo que la anterior dejó a medias', async t => {
  const { open } = workspace(t, { 'a.txt': 'a\n' });
  const first = await open(), folder = await first.create('claude'), done: string[] = [];
  put(folder, { 'a.txt': 'a2\n' });
  const planning = first.plan('claude', 'Claude').then(() => done.push('preparar'));
  await open();
  done.push('abrir');
  await planning;
  assert.deepEqual(done, ['preparar', 'abrir']);
  await assert.rejects(first.refresh('claude'), LiveCopiesError);
});

test('un archivo que Git une con marcas de choque dentro cuenta como choque', async t => {
  const body = (word: string) => lines(20).replace('línea 5\n', word + '\n');
  const { project, open } = workspace(t, { 'utils.py': lines(20), 'otro.txt': 'o\n' });
  const copies = await open(), folder = await copies.create('claude'), path = 'utils/__init__.py';
  // El agente convierte el módulo en paquete y la persona, a la vez, crea el paquete vacío y cambia la misma línea.
  unlinkSync(join(folder, 'utils.py'));
  put(folder, { [path]: body('del agente') });
  put(project, { 'utils.py': body('de la persona'), [path]: '' });
  const plan = await copies.plan('claude', 'Claude');
  assert.deepEqual([plan.kind, plan.kind === 'clash' && plan.files], ['clash', [path]]);
  assert.match(read(folder, path), /^<{7,} tu-carpeta/m);
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'unresolved');
  put(folder, { [path]: body('de los dos') });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, path), body('de los dos'));
});

test('si desaparece un texto que se está comparando, no se da por unido', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': lines(9) });
  const copies = await open(), folder = await copies.create('claude'), git = copies['git'].bind(copies);
  put(folder, { 'a.txt': lines(9).replace('línea 4\n', 'del agente\n') });
  put(project, { 'a.txt': lines(9).replace('línea 5\n', 'de la persona\n') });
  copies['git'] = async (...all: Parameters<typeof git>) => {
    // Un antivirus puede llevarse un archivo recién escrito.
    if (all[0].includes('--no-index')) rmSync(join(store, 'tmp', '2'), { force: true });
    return git(...all);
  };
  await assert.rejects(copies.plan('claude', 'Claude'), LiveCopiesError);
  copies['git'] = git;
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'a.txt'), lines(9).replace('línea 4\n', 'del agente\n').replace('línea 5\n', 'de la persona\n'));
});

test('si algo falla al preparar una unión, no deja nada de Git en marcha', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), git = copies['git'].bind(copies);
  put(folder, { 'b.txt': 'b\n' });
  put(project, { 'a.txt': 'de la persona\n' });
  let running = 0;
  copies['git'] = async (...all: Parameters<typeof git>) => {
    if (all[0][0] === 'log') throw new LiveCopiesError('file-busy', 'retenido');
    running++;
    try { return await git(...all); } finally { running--; }
  };
  await assert.rejects(copies.plan('claude', 'Claude'), /retenido/);
  assert.equal(running, 0);
  copies['git'] = git;
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual([read(project, 'a.txt'), read(project, 'b.txt')], ['de la persona\n', 'b\n']);
});

test('los contenidos se leen igual si están empaquetados', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': 'a\r\n', 'b.txt': 'b\n' });
  const copies = await open(), folder = await copies.create('claude');
  const git = (args: string[], input = '') => execFileSync('git', ['--git-dir=' + join(store, 'git'), ...args], { input, encoding: 'utf8' });
  put(folder, { 'a.txt': 'a\nmás\n', 'nuevo.txt': 'n\n' });
  const pack = () => {
    git(['pack-objects', '-q', join(store, 'git', 'objects', 'pack', 'pack')], git(['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']));
    git(['prune-packed', '-q']);
    assert.deepEqual(readdirSync(join(store, 'git', 'objects')).filter(name => name.length === 2), []);
  };
  pack();
  const plan = await copies.plan('claude', 'Claude');
  assert.ok(plan.kind === 'ready');
  pack();
  assert.ok(await copies.apply('claude', plan));
  assert.deepEqual([read(project, 'a.txt'), read(project, 'nuevo.txt')], ['a\r\nmás\r\n', 'n\n']);
});

test('un archivo de código que ya se había leído al recibir lo de otro también queda en UTF-8', async t => {
  const { project, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'nuevo.ts': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('const año = 1;\n', 'utf16le')]) });
  put(project, { 'a.txt': 'de la persona\n' });
  assert.deepEqual(await copies.refresh('claude'), []);
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'nuevo.ts'), 'const año = 1;\n');
});

test('si Git se queda colgado, sus candados no impiden volver a unir', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude');
  put(folder, { 'a.txt': 'a2\n' });
  // Lo que queda cuando el equipo se suspende con Git a medias: al despertar, su plazo ya pasó.
  const locks = ['indices/claude.index.lock', 'git/refs/heads/tu-carpeta.lock'];
  for (const order of ['update-index', 'read-tree', 'write-tree', 'update-ref']) {
    put(store, Object.fromEntries(locks.map(lock => [lock, ''])));
    await assert.rejects(copies['git']([order], copies['copyScope']('claude'), { timeout: 1 }),
      (error: LiveCopiesError) => error.code === 'file-busy' && error.message === 'Git tardó demasiado en responder.');
    assert.deepEqual(locks.filter(lock => existsSync(join(store, lock))), [], order);
  }
  // Si el Git que tardó sigue vivo, su candado no se puede quitar todavía: se vuelve a intentar más tarde, como con cualquier archivo ocupado.
  mkdirSync(join(store, locks[0]!));
  await assert.rejects(copies.plan('claude', 'Claude'), (error: LiveCopiesError) => error.code === 'file-busy');
  await assert.rejects(copies['git'](['write-tree'], copies['copyScope']('claude'), { timeout: 1 }), (error: LiveCopiesError) => error.code === 'file-busy');
  rmSync(join(store, locks[0]!), { recursive: true });
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.equal(read(project, 'a.txt'), 'a2\n');
});

test('una retirada que quedó a medias se termina al abrir y no deja restos', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const first = await open();
  const folder = await first.create('claude'), state = join(store, 'estado.json');
  put(folder, { 'a.txt': 'a2\n', 'b.txt': 'b2\n' });
  assert.equal(await join1(first, 'claude'), 'ready');
  const before = JSON.parse(readFileSync(state, 'utf8'));
  const undone = await first.undo(['u1']);
  assert.ok(undone.kind === 'undone');
  // Como si el equipo se hubiera apagado con un archivo ya devuelto y otro a medio escribir.
  writeFileSync(state, JSON.stringify({ ...before, count: 2, applying: { from: undone.join.parent, to: undone.join.commit, join: undone.join } }));
  put(project, { 'b.txt': 'b2\n', 'b.txt.0f8fad5b-d9cb-469f-a165-70867728950e.tmp': 'b' });

  const second = await open();
  assert.deepEqual([readdirSync(project), read(project, 'a.txt'), read(project, 'b.txt')], [['a.txt', 'b.txt'], 'a\n', 'b\n']);
  assert.deepEqual(second.joins.map(join => [join.id, join.undoneBy]), [['u1', 'u2'], ['u2', undefined]]);
  assert.equal((await second.undo(['u2'])).kind, 'undone');
  assert.equal(read(project, 'b.txt'), 'b2\n');
});

test('una carpeta que desaparece o queda vacía no se toma como un borrado', async t => {
  const { project, base, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open();
  const folder = await copies.create('claude');
  put(folder, { 'b.txt': 'b\n' });
  renameSync(project, join(base, 'otra'));
  await assert.rejects(copies.plan('claude', 'Claude'), { code: 'folder-missing' });
  mkdirSync(project);
  await assert.rejects(copies.plan('claude', 'Claude'), { code: 'folder-missing' });
  rmSync(project, { recursive: true });
  renameSync(join(base, 'otra'), project);
  assert.equal(await join1(copies, 'claude'), 'ready');
  assert.deepEqual(readdirSync(project).sort(), ['a.txt', 'b.txt']);
});

test('una copia se aparta de un golpe y se borra después: con sus dependencias lleva segundos y los demás tienen que poder unir', async t => {
  const { store, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), aside = join(store, 'paso');
  put(folder, Object.fromEntries(Array.from({ length: 800 }, (_, i) => [`node_modules/relleno-${i}/index.js`, 'x'])));
  await copies.remove('claude');
  assert.equal(existsSync(folder), false);
  assert.equal(readdirSync(aside).length, 1);
  await until('se borra lo apartado', () => !readdirSync(aside).length);
});

test('un programa que siga abierto en la copia no impide quitar al agente, y lo que quede se borra al volver a abrir', async t => {
  const { project, store, open } = workspace(t, { 'a.txt': 'a\n' });
  const copies = await open(), folder = await copies.create('claude'), other = await copies.create('codex');
  // Lo que deja un agente que arranca un servidor y no lo cierra.
  const server = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { cwd: folder, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  await copies.remove('claude');
  assert.deepEqual(copies.copyIds, ['codex']);
  put(other, { 'b.txt': 'b\n' });
  assert.equal(await join1(copies, 'codex'), 'ready');
  assert.equal(read(project, 'b.txt'), 'b\n');
  server.kill();
  await once(server, 'exit');
  await open();
  await until('se borra lo que quedó', () => readdirSync(join(store, 'copias')).length === 1 && !(existsSync(join(store, 'paso')) && readdirSync(join(store, 'paso')).length));
  assert.deepEqual(readdirSync(join(store, 'copias')), ['codex']);
  assert.equal(read(other, 'b.txt'), 'b\n');
});

test('borrar una copia no sigue los accesos a las dependencias de la persona', async t => {
  const { project, store, base, open } = workspace(t, { 'a.txt': 'a\n', 'node_modules/pkg/index.js': 'mío' });
  const copies = await open();
  const folder = await copies.create('claude');
  symlinkSync(join(project, 'node_modules'), join(folder, 'node_modules'), 'junction');
  assert.equal((await copies.plan('claude', 'Claude')).kind, 'nothing');
  await copies.remove('claude');
  assert.equal(existsSync(folder), false);
  assert.equal(read(project, 'node_modules/pkg/index.js'), 'mío');
  symlinkSync(join(project, 'node_modules'), join(base, 'directo'), 'junction');
  await removeTree(join(base, 'directo'));
  assert.equal(read(project, 'node_modules/pkg/index.js'), 'mío');
  await LiveCopies.discard(store);
  assert.equal(existsSync(store), false);
  assert.equal(read(project, 'a.txt'), 'a\n');
});
