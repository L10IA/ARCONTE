import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkReport, copyTrackedTree, exceptionKeys, scan } from '../../build/security-scan.mjs';

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-scan-test-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

function secretHistory(repo) {
  const git = (args, input) => execFileSync('git', args, { cwd: repo, input, encoding: 'utf8' });
  git(['init', '--quiet', '-b', 'fixture']);
  const sample = 'gh' + 'p_' + createHash('sha256').update('credencial sintética').digest('hex').slice(0, 36);
  const revisions = [sample, 'retirado'];
  const stream = revisions.map((value, i) => [
    'commit refs/heads/fixture', 'mark :' + (i + 1), 'committer QA <qa@example.invalid> 1700000000 +0000',
    'data 2', 'QA', ...(i ? ['from :1'] : []), 'M 100644 inline settings.ini', 'data ' + value.length, value, '',
  ].join('\n')).join('\n');
  git(['fast-import', '--quiet'], stream + '\ndone\n');
  git(['read-tree', '--reset', '-u', 'HEAD']);
  return git(['rev-parse', 'HEAD~1']).trim();
}

test('la copia versionada incluye cambios locales y deja fuera archivos ajenos al índice', t => {
  const dir = workspace(t), target = join(dir, 'copia');
  secretHistory(dir);
  assert.equal(readFileSync(join(dir, 'settings.ini'), 'utf8'), 'retirado');
  writeFileSync(join(dir, 'settings.ini'), 'editado');
  writeFileSync(join(dir, 'sin-seguimiento.ini'), 'local');
  mkdirSync(target);
  copyTrackedTree(dir, target);
  assert.equal(readFileSync(join(target, 'settings.ini'), 'utf8'), 'editado');
  assert.equal(existsSync(join(target, 'sin-seguimiento.ini')), false);
});

test('la política limita la excepción a un hallazgo y bloquea en la fecha de caducidad UTC', () => {
  const report = { results: [{ packages: [{ package: { name: 'ejemplo', version: '1' },
    vulnerabilities: [{ id: 'OSV-QA' }] }] }] };
  const entry = { scanner: 'osv', finding: 'ejemplo@1:OSV-QA', reason: 'prueba', owner: 'QA', expires: '2027-01-01' };
  const keys = exceptionKeys({ exceptions: [entry] }, '2026-12-31');
  assert.doesNotThrow(() => checkReport('osv', report, 1, keys));
  assert.throws(() => checkReport('osv', report, 1, new Set()), /ejemplo@1:OSV-QA/);
  assert.throws(() => checkReport('gitleaks', [{ Fingerprint: entry.finding }], 42, keys), /sin excepción/);
  for (const changes of [{ owner: ' ' }, { reason: '' }, { expires: '2027-02-30' }]) {
    assert.throws(() => exceptionKeys({ exceptions: [{ ...entry, ...changes }] }, '2026-12-31'), /inválida/);
  }
  assert.throws(() => exceptionKeys({ exceptions: [entry] }, entry.expires), /caducada/);
  assert.throws(() => checkReport('osv', { results: [] }, 1, keys), /incompleto/);
});

test('el historial rechaza excepciones implícitas sin responsable', t => {
  const dir = workspace(t);
  secretHistory(dir);
  writeFileSync(join(dir, '.gitleaksignore'), 'settings.ini:regla:1\n');
  assert.throws(() => scan('history', dir, new Set()), /responsable y caducidad/);
});

test('OSV real detecta lodash vulnerable en un lockfile desechable', {
  skip: process.env.ARCONTE_TEST_OSV !== '1' && 'Requiere OSV-Scanner y la base OSV. Obligatoria en el job dependencies.',
}, t => {
  const dir = workspace(t);
  const root = { name: 'fixture', version: '1.0.0', dependencies: { lodash: '4.17.20' } };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(root));
  // lockfileVersion 3 no lleva «dependencies» en la raíz: OSV-Scanner lo interpreta como formato v1 y rechaza el archivo.
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ name: root.name, version: root.version, lockfileVersion: 3, packages: {
    '': root, 'node_modules/lodash': { version: '4.17.20', resolved: 'https://registry.npmjs.org/lodash/-/lodash-4.17.20.tgz' },
  } }));
  assert.throws(() => scan('osv', dir, new Set()), /lodash@4\.17\.20:GHSA-35jh-r3h4-6jhm/);
});

test('Gitleaks real detecta un secreto eliminado únicamente en el historial', {
  skip: process.env.ARCONTE_TEST_GITLEAKS !== '1' && 'Requiere Gitleaks. Obligatoria en el job secrets.',
}, t => {
  const dir = workspace(t), first = secretHistory(dir);
  assert.doesNotThrow(() => scan('tree', dir, new Set()));
  assert.throws(() => scan('history', dir, new Set()), err => err.message.includes(first + ':settings.ini:github-pat:1'));
});
