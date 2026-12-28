import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { OrganizationStore, ORGANIZATION_APPLICATION_ID } from '../../packages/storage/src/organization-store.ts';

function fixture(t: TestContext): string {
  const base = resolve(tmpdir()); const root = mkdtempSync(join(base, 'arconte-org-storage-test-'));
  t.after(() => { assert.equal(dirname(resolve(root)), base); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return root;
}
const hash = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
function files(root: string): Record<string, string> {
  return Object.fromEntries(readdirSync(root).sort().map(file => [file, lstatSync(join(root, file)).isFile() ? hash(join(root, file)) : 'directory']));
}
function make(root: string): string { const store = new OrganizationStore(root); const path = store.path; store.close(); return path; }
function interrupt(root: string, phase: string): void {
  const module = pathToFileURL(resolve('packages/storage/src/organization-store.ts')).href;
  const code = `const {OrganizationStore}=await import(${JSON.stringify(module)});new OrganizationStore(process.argv[1],{onInitializationPhase:phase=>{if(phase===process.argv[2])process.exit(78)}});process.exit(79);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, root, phase], { encoding: 'utf8', timeout: 45000, windowsHide: true });
  assert.equal(result.error, undefined); assert.equal(result.status, 78, result.stderr);
}

test('new store publishes a marked schema independently and leaves no initialization files', t => {
  const root = fixture(t); const store = new OrganizationStore(root);
  try {
    assert.equal(store.database.prepare('PRAGMA user_version').get()?.user_version, 2);
    assert.equal(store.database.prepare('PRAGMA application_id').get()?.application_id, ORGANIZATION_APPLICATION_ID);
    assert.equal(store.database.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get()?.n, 3);
    assert.deepEqual(readdirSync(root), ['organization.sqlite']);
  } finally { store.close(); }
});

test('foreign, future and marked-but-modified schemas are refused without changing original files', t => {
  const root = fixture(t);
  for (const variant of ['foreign', 'future', 'wrong-version', 'extra-table']) {
    const directory = join(root, variant); mkdirSync(directory);
    const path = variant === 'foreign' ? join(directory, 'organization.sqlite') : make(directory);
    const foreign = new DatabaseSync(path);
    if (variant === 'foreign') foreign.exec('CREATE TABLE other(data TEXT); INSERT INTO other VALUES(\'untouched\'); PRAGMA application_id=17;');
    if (variant === 'future') foreign.exec('PRAGMA user_version=3;');
    if (variant === 'wrong-version') foreign.exec('PRAGMA user_version=1;');
    if (variant === 'extra-table') foreign.exec('CREATE TABLE foreign_table(value TEXT);');
    foreign.close();
    const before = files(directory);
    assert.throws(() => new OrganizationStore(directory));
    assert.deepEqual(files(directory), before, variant);
  }
});

test('pending WAL is checked on a private copy and future schema in WAL is rejected unchanged', t => {
  const root = fixture(t); const path = make(root);
  const writer = new DatabaseSync(path);
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA user_version=3;');
    const before = files(root);
    assert.throws(() => new OrganizationStore(root));
    assert.deepEqual(files(root), before);
  } finally { writer.close(); }
});

test('empty, invalid and orphaned files are never silently initialized or removed', t => {
  const root = fixture(t);
  for (const variant of ['empty', 'invalid', 'orphan']) {
    const directory = join(root, variant); mkdirSync(directory);
    const path = join(directory, 'organization.sqlite');
    if (variant === 'empty') writeFileSync(path, '');
    if (variant === 'invalid') writeFileSync(path, 'not our database');
    if (variant === 'orphan') writeFileSync(path + '-wal', 'transaction sentinel');
    const before = files(directory);
    assert.throws(() => new OrganizationStore(directory));
    assert.deepEqual(files(directory), before);
  }
});

test('unrecorded hardlinks, non-file companions and junction ancestors are rejected', t => {
  const root = fixture(t); const real = join(root, 'real'); mkdirSync(real);
  const path = make(real); const before = hash(path);
  const alias = join(root, 'external-alias.sqlite'); linkSync(path, alias);
  assert.throws(() => new OrganizationStore(real));
  assert.equal(hash(path), before); assert.equal(hash(alias), before);
  unlinkSync(alias);
  mkdirSync(path + '-wal');
  assert.throws(() => new OrganizationStore(real));
  assert.equal(hash(path), before);
  const directoryAlias = join(root, 'junction'); symlinkSync(real, directoryAlias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => new OrganizationStore(directoryAlias));
  assert.equal(hash(path), before);
});

for (const phase of ['prepared', 'published', 'temporary-removed']) {
  test(`abrupt process exit at initialization ${phase} is safely recovered without an overwrite`, t => {
    const root = fixture(t); interrupt(root, phase);
    const receiptPath = join(root, 'organization.sqlite.initialization.json');
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { temporaryName: string; sha256: string };
    const store = new OrganizationStore(root);
    try {
      assert.equal(hash(store.path), receipt.sha256);
      assert.equal(lstatSync(store.path).nlink, 1);
      assert.deepEqual(readdirSync(root), ['organization.sqlite']);
      assert.equal(store.database.prepare('PRAGMA quick_check').get()?.quick_check, 'ok');
    } finally { store.close(); }
  });
}

for (const blocked of ['temporary', 'receipt']) {
  test(`a Windows-style ${blocked} unlink failure preserves recoverable initialization evidence`, t => {
    const root = fixture(t);
    assert.throws(() => new OrganizationStore(root, {
      removeInitializationFile: path => {
        if ((blocked === 'temporary' && String(path).endsWith('.new')) || (blocked === 'receipt' && String(path).endsWith('.json'))) {
          throw Object.assign(new Error('injected sharing violation'), { code: 'EPERM' });
        }
        unlinkSync(path);
      },
    }), /sharing violation/);
    const path = join(root, 'organization.sqlite'); const before = hash(path);
    assert.equal(lstatSync(path).nlink, blocked === 'temporary' ? 2 : 1);
    const reopened = new OrganizationStore(root);
    try { assert.equal(hash(path), before); assert.deepEqual(readdirSync(root), ['organization.sqlite']); }
    finally { reopened.close(); }
  });
}

test('recovery refuses an additional alias, tampered candidate or receipt pointing outside the directory', t => {
  const root = fixture(t);
  const linked = join(root, 'third-link'); mkdirSync(linked); interrupt(linked, 'published');
  linkSync(join(linked, 'organization.sqlite'), join(linked, 'unrelated-alias'));
  let before = files(linked);
  assert.throws(() => new OrganizationStore(linked)); assert.deepEqual(files(linked), before);
  const altered = join(root, 'tampered'); mkdirSync(altered); interrupt(altered, 'prepared');
  const receipt = JSON.parse(readFileSync(join(altered, 'organization.sqlite.initialization.json'), 'utf8')) as { temporaryName: string };
  writeFileSync(join(altered, receipt.temporaryName), 'not a committed candidate');
  before = files(altered);
  assert.throws(() => new OrganizationStore(altered)); assert.deepEqual(files(altered), before);
  const forged = join(root, 'outside'); mkdirSync(forged);
  writeFileSync(join(forged, 'organization.sqlite.initialization.json'), JSON.stringify({ format: 'arconte-organization-initialization', version: 1, temporaryName: '../unrelated.sqlite', sha256: 'a'.repeat(64) }));
  before = files(forged);
  assert.throws(() => new OrganizationStore(forged)); assert.deepEqual(files(forged), before);
});

test('a destination created by another writer during initialization is never replaced', t => {
  const root = fixture(t); const path = join(root, 'organization.sqlite');
  assert.throws(() => new OrganizationStore(root, { onInitializationPhase: phase => {
    if (phase === 'prepared') writeFileSync(path, 'external writer sentinel', { flag: 'wx' });
  } }));
  assert.equal(readFileSync(path, 'utf8'), 'external writer sentinel');
  const before = files(root);
  assert.throws(() => new OrganizationStore(root)); assert.deepEqual(files(root), before);
});

for (const failedPhase of ['write', 'fsync']) {
  test(`controlled receipt ${failedPhase} failure removes only the current unpublished candidate and receipt`, t => {
    const root = fixture(t);
    const original = Object.assign(new Error(`injected receipt ${failedPhase} failure`), { code: failedPhase === 'write' ? 'ENOSPC' : 'EIO' });
    assert.throws(() => new OrganizationStore(root, failedPhase === 'write' ? {
      writeInitializationReceipt: (handle, text) => { writeFileSync(handle, text.slice(0, 24)); throw original; },
    } : { syncInitializationReceipt: () => { throw original; } }), error => error === original);
    assert.deepEqual(readdirSync(root), []);
    const retried = new OrganizationStore(root);
    try { assert.deepEqual(readdirSync(root), ['organization.sqlite']); }
    finally { retried.close(); }
  });
}

test('a receipt truncated by abrupt interruption before publication is refused intact, not guessed or deleted', t => {
  const root = fixture(t); interrupt(root, 'prepared');
  const receipt = join(root, 'organization.sqlite.initialization.json');
  // Fixture for an arbitrary crash inside writing: no complete durable ownership record remains.
  writeFileSync(receipt, '{"format":"arconte-organization-initialization","version":');
  const before = files(root);
  assert.throws(() => new OrganizationStore(root), /incompleto/);
  assert.deepEqual(files(root), before);
  assert.equal(readdirSync(root).includes('organization.sqlite'), false);
});

test('an existing foreign receipt is not overwritten or removed by a fresh initializer', t => {
  const root = fixture(t); const receipt = join(root, 'organization.sqlite.initialization.json');
  writeFileSync(receipt, '{"owner":"another writer"}');
  const before = files(root); let writerCalled = false;
  assert.throws(() => new OrganizationStore(root, { writeInitializationReceipt: () => { writerCalled = true; } }));
  assert.equal(writerCalled, false); assert.deepEqual(files(root), before);
});

test('receipt cleanup denial reports retained evidence and keeps the original write failure as cause', t => {
  const root = fixture(t); const original = Object.assign(new Error('injected short write'), { code: 'ENOSPC' });
  assert.throws(() => new OrganizationStore(root, {
    writeInitializationReceipt: (handle, text) => { writeFileSync(handle, text.slice(0, 12)); throw original; },
    removeInitializationFile: path => {
      if (String(path).endsWith('.json')) throw Object.assign(new Error('locked receipt'), { code: 'EPERM' });
      unlinkSync(path);
    },
  }), error => error instanceof Error && error.cause === original && /Se conservaron para revisión/.test(error.message));
  assert.deepEqual(readdirSync(root), ['organization.sqlite.initialization.json']);
  const before = files(root);
  assert.throws(() => new OrganizationStore(root), /incompleto/);
  assert.deepEqual(files(root), before);
});
