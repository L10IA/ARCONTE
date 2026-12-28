// Copia local de los puentes MCP: los clientes de escritorio no arrancan los puentes desde el
// repositorio sino desde una copia fuera de él. Estas pruebas fijan que esa copia se pueda
// comprobar y actualizar sin perder la versión anterior.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  MANIFEST_NAME,
  applyLocalCopy,
  planLocalCopy,
} from '../../packages/mcp-bridges/tools/install-local-copy.mjs';

const REPO_ROOT = join(import.meta.dirname, '..', '..');
const TOOL = join(REPO_ROOT, 'packages', 'mcp-bridges', 'tools', 'install-local-copy.mjs');
const FIXED_NOW = () => new Date('2026-12-09T22:00:00.000Z');
const CLEAN = () => ({ commit: 'abc1234', dirty: false });

const sha = buffer => createHash('sha256').update(buffer).digest('hex');

/** Crea un repositorio mínimo de mentira: LICENSE en la raíz y el paquete de puentes dentro. */
function makeSource(t, { eol = '\n' } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'arconte-puentes-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repoRoot = join(base, 'repo');
  const sourceRoot = join(repoRoot, 'packages', 'mcp-bridges');
  mkdirSync(join(sourceRoot, 'src'), { recursive: true });
  const text = lines => lines.join(eol) + eol;
  writeFileSync(join(repoRoot, 'LICENSE'), text(['Licencia de prueba']));
  writeFileSync(join(sourceRoot, 'README.md'), text(['# Puentes', 'versión nueva']));
  writeFileSync(join(sourceRoot, 'SECURITY.md'), text(['# Seguridad']));
  writeFileSync(join(sourceRoot, 'src', 'mcp-stdio.mjs'), text(['export const version = 2;']));
  writeFileSync(join(sourceRoot, 'src', 'codex-mcp-server.mjs'), text(["import './mcp-stdio.mjs';", 'export const nuevo = true;']));
  writeFileSync(join(sourceRoot, 'src', 'notas.txt'), 'no es un puente');
  return { base, repoRoot, sourceRoot, targetDir: join(base, 'instalada', 'mcp-bridges'), backupRoot: join(base, 'respaldos') };
}

function snapshot(dir) {
  const out = {};
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(current, entry.name), rel);
      else out[rel] = sha(readFileSync(join(current, entry.name)));
    }
  };
  if (existsSync(dir)) walk(dir, '');
  return out;
}

test('sin copia instalada, la comprobación la declara desactualizada y enumera lo que falta', t => {
  const s = makeSource(t);
  const plan = planLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir });
  assert.equal(plan.upToDate, false);
  assert.deepEqual(
    plan.files.map(file => `${file.relPath}:${file.state}`),
    ['LICENSE:falta', 'README.md:falta', 'SECURITY.md:falta', 'src/codex-mcp-server.mjs:falta', 'src/mcp-stdio.mjs:falta'],
  );
  assert.equal(existsSync(s.targetDir), false, 'comprobar no debe crear nada');
});

test('instalar en limpio copia solo los archivos administrados y deja un manifiesto', t => {
  const s = makeSource(t);
  const receipt = applyLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: CLEAN });
  assert.equal(receipt.backupDir, null, 'sin copia previa no hay nada que respaldar');
  assert.equal(receipt.written.length, 5);
  assert.equal(existsSync(join(s.targetDir, 'src', 'notas.txt')), false, 'solo se instalan los .mjs de src');
  assert.equal(planLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir }).upToDate, true);
  const manifest = JSON.parse(readFileSync(join(s.targetDir, MANIFEST_NAME), 'utf8'));
  assert.equal(manifest.sourceCommit, 'abc1234');
  assert.equal(manifest.installedAt, '2026-12-09T22:00:00.000Z');
  assert.equal(Object.keys(manifest.files).length, 5);
});

test('el fin de línea no cuenta como diferencia y lo instalado queda con LF', t => {
  const s = makeSource(t, { eol: '\r\n' });
  applyLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: CLEAN });
  const installed = readFileSync(join(s.targetDir, 'src', 'mcp-stdio.mjs'), 'utf8');
  assert.equal(installed.includes('\r'), false);
  assert.equal(planLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir }).upToDate, true);
});

test('actualizar respalda primero la copia anterior, byte a byte, y luego sustituye', t => {
  const s = makeSource(t);
  applyLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: CLEAN });
  const oldBytes = Buffer.from('export const version = 1; // copia de noviembre\r\n');
  writeFileSync(join(s.targetDir, 'src', 'mcp-stdio.mjs'), oldBytes);
  rmSync(join(s.targetDir, 'SECURITY.md'));
  const before = snapshot(s.targetDir);

  const stale = planLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir });
  assert.equal(stale.upToDate, false);
  assert.deepEqual(stale.files.filter(file => file.state !== 'igual').map(file => `${file.relPath}:${file.state}`),
    ['SECURITY.md:falta', 'src/mcp-stdio.mjs:distinto']);

  const receipt = applyLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: CLEAN });
  assert.ok(receipt.backupDir && receipt.backupDir.startsWith(s.backupRoot), 'el respaldo vive en la carpeta de respaldos');
  assert.deepEqual(snapshot(receipt.backupDir), before, 'el respaldo contiene exactamente la copia anterior');
  assert.deepEqual(readFileSync(join(receipt.backupDir, 'src', 'mcp-stdio.mjs')), oldBytes);
  assert.deepEqual(receipt.written.sort(), ['SECURITY.md', 'src/mcp-stdio.mjs']);
  assert.equal(planLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir }).upToDate, true);
});

test('si el respaldo no se puede crear, no se sustituye nada', t => {
  const s = makeSource(t);
  applyLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: CLEAN });
  writeFileSync(join(s.targetDir, 'src', 'mcp-stdio.mjs'), 'export const version = 1;\n');
  const before = snapshot(s.targetDir);
  const blocked = join(s.base, 'no-es-carpeta');
  writeFileSync(blocked, 'un archivo donde debería ir la carpeta de respaldos');

  assert.throws(
    () => applyLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: blocked, now: FIXED_NOW, readRevision: CLEAN }),
    /respaldo/i,
  );
  assert.deepEqual(snapshot(s.targetDir), before, 'la copia instalada debe quedar intacta');
});

test('si el respaldo no coincide con el original, no se sustituye nada', t => {
  const s = makeSource(t);
  applyLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: CLEAN });
  writeFileSync(join(s.targetDir, 'src', 'mcp-stdio.mjs'), 'export const version = 1;\n');
  const before = snapshot(s.targetDir);
  const truncatingCopy = (from, to) => writeFileSync(to, readFileSync(from).subarray(0, 3));

  assert.throws(
    () => applyLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: CLEAN, copyFile: truncatingCopy }),
    /respaldo.*no coincide/i,
  );
  assert.deepEqual(snapshot(s.targetDir), before);
});

test('los archivos ajenos de la carpeta instalada se informan y no se tocan', t => {
  const s = makeSource(t);
  mkdirSync(join(s.targetDir, 'src'), { recursive: true });
  writeFileSync(join(s.targetDir, 'src', 'puente-retirado.mjs'), 'export {};\n');
  writeFileSync(join(s.targetDir, 'apuntes.txt'), 'míos');
  const receipt = applyLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: CLEAN });
  assert.deepEqual(receipt.extras.sort(), ['apuntes.txt', 'src/puente-retirado.mjs']);
  assert.equal(readFileSync(join(s.targetDir, 'apuntes.txt'), 'utf8'), 'míos');
  assert.equal(existsSync(join(s.targetDir, 'src', 'puente-retirado.mjs')), true);
  assert.equal(planLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir }).upToDate, true, 'un archivo ajeno no vuelve vieja la copia');
});

test('rechaza destinos peligrosos: dentro del repositorio, enlaces y respaldos dentro del destino', t => {
  const s = makeSource(t);
  const options = { sourceRoot: s.sourceRoot, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: CLEAN };
  assert.throws(() => applyLocalCopy({ ...options, targetDir: join(s.repoRoot, 'copia') }), /dentro del repositorio/i);
  assert.throws(() => applyLocalCopy({ ...options, targetDir: s.sourceRoot }), /dentro del repositorio/i);
  assert.throws(() => applyLocalCopy({ ...options, targetDir: s.targetDir, backupRoot: join(s.targetDir, 'respaldos') }), /respaldos.*dentro/i);

  const real = join(s.base, 'real');
  mkdirSync(real, { recursive: true });
  const link = join(s.base, 'enlace');
  symlinkSync(real, link, 'junction');
  assert.throws(() => applyLocalCopy({ ...options, targetDir: link }), /enlace/i);
  assert.deepEqual(readdirSync(real), [], 'no se escribió a través del enlace');
});

test('no instala código sin confirmar salvo que se pida de forma expresa', t => {
  const s = makeSource(t);
  const dirty = () => ({ commit: 'abc1234', dirty: true });
  const options = { sourceRoot: s.sourceRoot, targetDir: s.targetDir, backupRoot: s.backupRoot, now: FIXED_NOW, readRevision: dirty };
  assert.throws(() => applyLocalCopy(options), /cambios sin confirmar/i);
  assert.equal(existsSync(s.targetDir), false);
  const receipt = applyLocalCopy({ ...options, allowDirty: true });
  const manifest = JSON.parse(readFileSync(join(s.targetDir, MANIFEST_NAME), 'utf8'));
  assert.equal(manifest.sourceDirty, true, 'el manifiesto debe decir que no salió de un commit limpio');
  assert.equal(receipt.written.length, 5);
});

test('rechaza una carpeta de origen que no es la de los puentes', t => {
  const s = makeSource(t);
  rmSync(join(s.sourceRoot, 'src', 'mcp-stdio.mjs'));
  assert.throws(() => planLocalCopy({ sourceRoot: s.sourceRoot, targetDir: s.targetDir }), /mcp-stdio\.mjs/);
});

test('línea de órdenes: --check avisa con código 1, --apply instala y los argumentos desconocidos se rechazan', t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-puentes-cli-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const target = join(base, 'mcp-bridges');
  const run = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: join(base, 'sin-usar') } });

  const stale = run('--check', '--target', target);
  assert.equal(stale.status, 1, stale.stderr);
  assert.match(stale.stdout, /desactualizada/i);
  assert.match(stale.stdout, /src\/mcp-stdio\.mjs/);

  // --allow-dirty: la zona en la que corre la prueba puede tener cambios sin confirmar.
  const applied = run('--apply', '--allow-dirty', '--target', target, '--backup-root', join(base, 'respaldos'));
  assert.equal(applied.status, 0, applied.stderr + applied.stdout);
  assert.equal(existsSync(join(target, 'src', 'mcp-stdio.mjs')), true);
  assert.equal(existsSync(join(target, 'LICENSE')), true);
  assert.equal(existsSync(join(target, 'tools')), false, 'la herramienta de instalación no forma parte de la copia');

  const fresh = run('--check', '--target', target);
  assert.equal(fresh.status, 0, fresh.stdout);
  assert.match(fresh.stdout, /al día/i);

  assert.equal(run('--apply', '--check').status, 2);
  assert.equal(run('--borrar-todo').status, 2);
  assert.equal(run().status, 2);
});

test('sin --target usa la carpeta de datos locales del usuario y no escribe al comprobar', t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-puentes-def-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [TOOL, '--check'], { encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: base } });
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stdout.includes(join(base, 'ARCONTE', 'mcp-bridges')), result.stdout);
  assert.deepEqual(readdirSync(base), []);
});

test('el README de los puentes explica la copia local y cómo comprobarla', () => {
  const readme = readFileSync(join(REPO_ROOT, 'packages', 'mcp-bridges', 'README.md'), 'utf8');
  assert.match(readme, /tools\/install-local-copy\.mjs/);
  assert.match(readme, /--check/);
  assert.match(readme, /reinici/i, 'debe decir que los clientes reinician los puentes para cargar la copia nueva');
});
