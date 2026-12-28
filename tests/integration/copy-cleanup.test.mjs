// node --test tests/integration/copy-cleanup.test.mjs
// R9: what the opener does when another program holds its private copy at
// the moment it deletes it. The real TaskService of this private copy,
// synthetic databases in a temporary folder of the run, and a stand-in for
// the other program (tests/copy-holder.cs, run by Windows PowerShell).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { startupErrorMessage } from '../../apps/desktop/src/main/startup-error.ts';
import { TaskService } from '../../packages/core/src/task-service.ts';
import { ARCONTE_APPLICATION_ID, initialSchema } from '../../packages/storage/src/migrations/index.ts';
import { DatabaseCopyPendingError } from '../../packages/storage/src/open-database.ts';

const here = dirname(fileURLToPath(import.meta.url));
const realTemp = tmpdir();
const base = mkdtempSync(join(realTemp, 'arconte-r9-'));
after(() => {
  process.env.TEMP = realTemp;
  process.env.TMP = realTemp;
  rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});
let counter = 0;
const folder = (name) => { counter += 1; const path = join(base, `${counter}-${name}`); mkdirSync(path); return path; };
// The opener's private copies of this process go to a folder of the case.
const useTemp = (path) => { process.env.TEMP = path; process.env.TMP = path; assert.equal(tmpdir(), path); };
const state = (directory) => JSON.stringify(readdirSync(directory).sort().map((name) => {
  const status = statSync(join(directory, name), { bigint: true });
  return `${name}:${status.size}:${status.mtimeNs}:${createHash('sha256').update(readFileSync(join(directory, name))).digest('hex')}`;
}));
const applicationIdOnDisk = (path) => readFileSync(path).readUInt32BE(68);
// A database as a version before the mark left it: our schema, a task, no application_id.
const ours = (path) => { const database = new DatabaseSync(path); database.exec(`PRAGMA journal_mode = WAL; ${initialSchema} INSERT INTO tasks VALUES ('1', 'tarea del usuario', 'local', '2026-11-12');`); database.close(); };
const foreign = (path) => { const database = new DatabaseSync(path); database.exec("PRAGMA journal_mode = WAL; CREATE TABLE notas (texto TEXT); INSERT INTO notas VALUES ('ajena');"); database.close(); };

// Starts the stand-in on `temp` and waits until it is looking.
async function startHolder(temp, holdMs) {
  const notes = folder('retenedor');
  const files = { ready: join(notes, 'ready'), held: join(notes, 'held'), released: join(notes, 'released') };
  const quote = (text) => `'${text.replaceAll("'", "''")}'`;
  const command = `Add-Type -TypeDefinition ([IO.File]::ReadAllText(${quote(join(here, 'copy-holder.cs'))})); exit [CopyHolder]::Run(${quote(temp)}, ${quote(files.ready)}, ${quote(files.held)}, ${quote(files.released)}, ${holdMs})`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'ignore' });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  for (let waited = 0; !existsSync(files.ready); waited += 50) {
    assert.ok(waited < 60000 && child.exitCode === null, 'the stand-in started');
    await wait(50);
  }
  await wait(100);
  return { ...files, stop: async () => { child.kill(); await exited; } };
}

// The copy exists for about a millisecond: the stand-in may miss it. A case
// counts only when the stand-in says it had the copy open; otherwise it is
// tried again with new files, and reported as a failure if it never happens.
async function whileHeld(holdMs, make, body) {
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const temp = folder('tmp');
    const directory = folder('state');
    const path = join(directory, 'arconte.sqlite');
    make(path);
    const before = state(directory);
    const holder = await startHolder(temp, holdMs);
    useTemp(temp);
    const started = Date.now();
    let error;
    try { new TaskService(path).close(); } catch (caught) { error = caught; }
    const elapsed = Date.now() - started;
    const releasedAtReturn = existsSync(holder.released);
    await wait(150);
    if (!existsSync(holder.held)) { await holder.stop(); continue; }
    try {
      await body({ temp, directory, path, before, error, elapsed, releasedAtReturn, heldPath: readFileSync(holder.held, 'utf8'), attempt, holder });
    } finally { await holder.stop(); }
    return;
  }
  assert.fail('the stand-in never had the copy open in 8 attempts: the case was not exercised');
}

test('a program that holds the copy for a moment only delays the opening', async (context) => {
  await whileHeld(400, ours, ({ temp, path, error, elapsed, releasedAtReturn, attempt }) => {
    context.diagnostic(`attempt ${attempt}; the opening took ${elapsed} ms`);
    assert.equal(error, undefined, 'the database was opened');
    assert.ok(releasedAtReturn, 'the opener came back only after the other program let go of the copy');
    assert.deepEqual(readdirSync(temp), [], 'the private copy was deleted');
    assert.equal(applicationIdOnDisk(path), ARCONTE_APPLICATION_ID);
    const service = new TaskService(path);
    assert.deepEqual(service.listTasks('local').map((task) => task.title), ['tarea del usuario']);
    service.close();
  });
});

test('a program that keeps the copy stops the opening: the database is not touched and the error says where the copy is', async (context) => {
  await whileHeld(9000, ours, async ({ temp, directory, path, before, error, elapsed, heldPath, attempt, holder }) => {
    context.diagnostic(`attempt ${attempt}; gave up after ${elapsed} ms`);
    assert.ok(error instanceof DatabaseCopyPendingError, `a DatabaseCopyPendingError, not: ${error}`);
    assert.equal(error.code, 'ARCONTE_DATABASE_COPY_PENDING');
    assert.equal(error.databasePath, path);
    // The exact folder: the only thing in the temporary folder, and where the other program found the copy.
    assert.deepEqual(readdirSync(temp).map((name) => join(temp, name)), [error.copyPath]);
    assert.equal(dirname(heldPath), error.copyPath);
    assert.ok(statSync(join(error.copyPath, 'copy.sqlite')).size > 0, 'the copy is still there');
    assert.ok(error.message.includes(error.copyPath));
    // Why it could not be deleted is kept, as the system said it; the check itself had passed.
    context.diagnostic(`cause: ${error.cause?.code} ${error.cause?.message}`);
    assert.ok(['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error.cause?.code), `the cause is the failed deletion, not: ${error.cause}`);
    assert.ok(String(error.cause.message).includes(basename(error.copyPath)), 'and names what could not be deleted');
    assert.equal(error.checkRefusal, undefined);
    assert.ok(elapsed >= 1000 && elapsed < 9000, 'it waited through its tries, and not for the other program to finish');
    // The database itself: same files, same sizes, same times of writing, same bytes; not opened, not marked.
    assert.equal(state(directory), before);
    assert.equal(applicationIdOnDisk(path), 0);
    // What the person is told.
    const message = startupErrorMessage(error);
    context.diagnostic(`message:\n${message}`);
    assert.ok(message.includes(error.copyPath));
    assert.match(message, /La base original no se modificó/);
    // The reason is offered as what it may be, not as what it is; and what to do, for each.
    assert.match(message, /Puede estar abierta en otro programa o faltar permiso para eliminarla/);
    assert.doesNotMatch(message, /otro programa la tiene abierta\./);
    assert.match(message, /ARCONTE no la borrará después/);
    assert.match(message, /Si otro programa la tiene abierta, ciérralo\. Después borra esa carpeta a mano/);
    assert.match(message, /Si no puedes borrarla, revisa los permisos/);
    // Later, with the other program gone, the application opens; the copy of before is still where it was.
    await holder.stop();
    const service = new TaskService(path);
    assert.deepEqual(service.listTasks('local').map((task) => task.title), ['tarea del usuario']);
    service.close();
    assert.deepEqual(readdirSync(temp).map((name) => join(temp, name)), [error.copyPath], 'nothing deleted the earlier copy by its name');
  });
});

test('the same when the copy showed a database of somebody else: refused, not touched, and the copy reported', async () => {
  await whileHeld(9000, foreign, async ({ temp, directory, path, before, error, holder }) => {
    assert.ok(error instanceof DatabaseCopyPendingError, `a DatabaseCopyPendingError, not: ${error}`);
    // Both are kept: why the copy stayed, and what the check had found. Which
    // of its two refusals the check gives first depends on the foreign
    // database; this one has no version.
    assert.ok(['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error.cause?.code), `the cause is the failed deletion, not: ${error.cause}`);
    assert.match(String(error.checkRefusal?.message), /^(unsupported ARCONTE database version|this is not an ARCONTE database)$/);
    assert.ok(existsSync(join(error.copyPath, 'copy.sqlite')));
    assert.ok(startupErrorMessage(error).includes(error.copyPath));
    assert.equal(state(directory), before);
    // With the other program gone it is refused as any database of somebody else, and still not touched.
    await holder.stop();
    assert.throws(() => new TaskService(path), /^Error: (unsupported ARCONTE database version|this is not an ARCONTE database)$/);
    assert.equal(state(directory), before);
    assert.deepEqual(readdirSync(temp).map((name) => join(temp, name)), [error.copyPath]);
  });
});

test('a copy left by an earlier run is not looked for, and not deleted', () => {
  const temp = folder('tmp');
  const earlier = join(temp, 'arconte-db-check-antes');
  mkdirSync(earlier);
  writeFileSync(join(earlier, 'copy.sqlite'), 'lo que sea que haya aqui');
  const before = state(earlier);
  const path = join(folder('state'), 'arconte.sqlite');
  ours(path);
  useTemp(temp);
  new TaskService(path).close();
  assert.equal(applicationIdOnDisk(path), ARCONTE_APPLICATION_ID);
  assert.deepEqual(readdirSync(temp), ['arconte-db-check-antes']);
  assert.equal(state(earlier), before);
});

test('any other failure to start keeps the general message', () => {
  const temp = folder('tmp');
  const path = join(folder('state'), 'arconte.sqlite');
  foreign(path);
  useTemp(temp);
  let refusal;
  try { new TaskService(path); } catch (error) { refusal = error; }
  assert.match(String(refusal?.message), /^(unsupported ARCONTE database version|this is not an ARCONTE database)$/);
  assert.equal(startupErrorMessage(refusal), 'No se pudo abrir el espacio de trabajo local.');
  assert.equal(startupErrorMessage(new Error('otra cosa')), 'No se pudo abrir el espacio de trabajo local.');
  assert.equal(startupErrorMessage('no es un error'), 'No se pudo abrir el espacio de trabajo local.');
  assert.deepEqual(readdirSync(temp), []);
});
