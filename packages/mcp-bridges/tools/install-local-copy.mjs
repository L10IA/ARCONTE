#!/usr/bin/env node
// Comprueba y actualiza la copia local de los puentes MCP.
//
// Los clientes de escritorio (Antigravity, Codex, Claude Code) no arrancan los puentes desde el
// repositorio: sus registros MCP apuntan a una copia en la carpeta de datos locales del usuario.
// Una corrección en `packages/mcp-bridges` no surte efecto en el equipo hasta que esa copia se
// actualiza y cada cliente reinicia sus puentes. Esta herramienta dice si la copia está al día
// (`--check`) y la actualiza respaldando antes la versión anterior (`--apply`).
//
// Reglas que no se negocian:
//   - El respaldo se crea y se verifica byte a byte ANTES de sustituir. Si falla, no se toca nada.
//   - Solo se escriben los archivos administrados; lo ajeno de la carpeta se informa y se deja.
//   - No cambia ningún registro MCP ni reinicia ningún cliente.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_NAME = 'instalacion.json';
const MANIFEST_SCHEMA = 'arconte-mcp-bridges-local-copy/v1';
const DEFAULT_SOURCE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_EXTRA_ENTRIES = 2000;

/** Negativa por argumentos o por un destino inseguro: nada se intentó. */
export class LocalCopyRefusal extends Error {}

const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');

/** Todos los archivos administrados son texto: se comparan e instalan con LF. */
function toLf(buffer) {
  return Buffer.from(buffer.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}

function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function listManaged(sourceRoot) {
  const root = resolve(sourceRoot);
  const srcDir = join(root, 'src');
  if (!existsSync(join(srcDir, 'mcp-stdio.mjs'))) {
    throw new LocalCopyRefusal(`El origen no es la carpeta de los puentes: falta src/mcp-stdio.mjs en ${root}.`);
  }
  const managed = [];
  const license = resolve(root, '..', '..', 'LICENSE');
  if (existsSync(license)) managed.push({ relPath: 'LICENSE', sourcePath: license });
  for (const name of ['README.md', 'SECURITY.md']) {
    if (existsSync(join(root, name))) managed.push({ relPath: name, sourcePath: join(root, name) });
  }
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.mjs')) {
      managed.push({ relPath: `src/${entry.name}`, sourcePath: join(srcDir, entry.name) });
    }
  }
  return managed.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
}

function listExtras(targetDir, managedPaths) {
  const extras = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (extras.length >= MAX_EXTRA_ENTRIES) return;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) extras.push(rel);
      else if (entry.isDirectory()) walk(join(dir, entry.name), rel);
      else if (rel !== MANIFEST_NAME && !managedPaths.has(rel)) extras.push(rel);
    }
  };
  const stat = lstatOrNull(targetDir);
  if (stat?.isDirectory() && !stat.isSymbolicLink()) walk(targetDir, '');
  return extras.sort();
}

function readManifest(targetDir) {
  try {
    const parsed = JSON.parse(readFileSync(join(targetDir, MANIFEST_NAME), 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.schema === MANIFEST_SCHEMA ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Compara el origen con la copia instalada sin escribir nada.
 * @returns {{ sourceRoot: string, targetDir: string, upToDate: boolean, extras: string[], manifest: object | null,
 *   files: { relPath: string, sourcePath: string, targetPath: string, sourceSha256: string, state: 'igual' | 'distinto' | 'falta' }[] }}
 */
export function planLocalCopy({ sourceRoot = DEFAULT_SOURCE_ROOT, targetDir }) {
  if (!targetDir) throw new LocalCopyRefusal('Falta la carpeta de destino.');
  const target = resolve(targetDir);
  const files = listManaged(sourceRoot).map(({ relPath, sourcePath }) => {
    const targetPath = join(target, ...relPath.split('/'));
    const sourceSha256 = sha256(toLf(readFileSync(sourcePath)));
    const stat = lstatOrNull(targetPath);
    let state = 'falta';
    if (stat?.isFile()) state = sha256(toLf(readFileSync(targetPath))) === sourceSha256 ? 'igual' : 'distinto';
    else if (stat) state = 'distinto';
    return { relPath, sourcePath, targetPath, sourceSha256, state };
  });
  return {
    sourceRoot: resolve(sourceRoot),
    targetDir: target,
    files,
    upToDate: files.every(file => file.state === 'igual'),
    extras: listExtras(target, new Set(files.map(file => file.relPath))),
    manifest: readManifest(target),
  };
}

/** Commit y limpieza del origen. Sin git (o fuera de un repositorio) el commit queda sin conocer. */
export function readGitRevision(sourceRoot) {
  const git = (...args) => execFileSync('git', ['-C', sourceRoot, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const commit = git('rev-parse', 'HEAD').trim();
    const dirty = git('status', '--porcelain', '--', 'README.md', 'SECURITY.md', 'src').trim().length > 0;
    return { commit, dirty };
  } catch {
    return { commit: null, dirty: false };
  }
}

function assertSafeLocations({ sourceRoot, targetDir, backupRoot }) {
  const repoRoot = resolve(sourceRoot, '..', '..');
  if (isInside(repoRoot, targetDir) || isInside(targetDir, repoRoot)) {
    throw new LocalCopyRefusal(`El destino ${targetDir} está dentro del repositorio (o lo contiene). La copia local vive fuera de él.`);
  }
  for (const path of [targetDir, join(targetDir, 'src')]) {
    const stat = lstatOrNull(path);
    if (!stat) continue;
    if (stat.isSymbolicLink()) throw new LocalCopyRefusal(`${path} es un enlace. No se instala a través de enlaces.`);
    if (!stat.isDirectory()) throw new LocalCopyRefusal(`${path} existe y no es una carpeta.`);
  }
  if (isInside(targetDir, backupRoot) || isInside(backupRoot, targetDir)) {
    throw new LocalCopyRefusal(`La carpeta de respaldos ${backupRoot} no puede estar dentro del destino ni contenerlo.`);
  }
}

function backupStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

function createVerifiedBackup({ targetDir, backupRoot, relPaths, now, copyFile }) {
  let backupDir = null;
  try {
    mkdirSync(backupRoot, { recursive: true });
    const base = join(backupRoot, backupStamp(now()));
    backupDir = base;
    for (let n = 2; existsSync(backupDir); n += 1) backupDir = `${base}-${n}`;
    mkdirSync(backupDir);
    for (const relPath of relPaths) {
      const from = join(targetDir, ...relPath.split('/'));
      const to = join(backupDir, ...relPath.split('/'));
      mkdirSync(dirname(to), { recursive: true });
      copyFile(from, to);
      if (sha256(readFileSync(to)) !== sha256(readFileSync(from))) {
        throw new Error(`el respaldo de ${relPath} no coincide con el original`);
      }
    }
    return backupDir;
  } catch (error) {
    // Solo se retira la carpeta que esta misma llamada acaba de crear.
    if (backupDir) rmSync(backupDir, { recursive: true, force: true });
    throw new Error(`No se pudo crear el respaldo en ${backupRoot}: ${error.message}. No se sustituyó nada.`);
  }
}

function writeAtomically(path, buffer) {
  const temp = `${path}.nuevo-${process.pid}`;
  try {
    writeFileSync(temp, buffer);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Actualiza la copia instalada. Respalda y verifica antes de sustituir.
 * @returns {{ targetDir: string, backupDir: string | null, written: string[], extras: string[],
 *   sourceCommit: string | null, sourceDirty: boolean }}
 */
export function applyLocalCopy({
  sourceRoot = DEFAULT_SOURCE_ROOT, targetDir, backupRoot, now = () => new Date(),
  readRevision = readGitRevision, allowDirty = false, copyFile = copyFileSync,
}) {
  if (!targetDir) throw new LocalCopyRefusal('Falta la carpeta de destino.');
  const target = resolve(targetDir);
  const backups = resolve(backupRoot ?? join(dirname(target), 'mcp-bridges-respaldos'));
  const source = resolve(sourceRoot);
  assertSafeLocations({ sourceRoot: source, targetDir: target, backupRoot: backups });
  const plan = planLocalCopy({ sourceRoot: source, targetDir: target });
  const revision = readRevision(source);
  if (revision.dirty && !allowDirty) {
    throw new LocalCopyRefusal('El origen tiene cambios sin confirmar en los puentes. Confírmalos o usa --allow-dirty de forma expresa.');
  }

  const pending = plan.files.filter(file => file.state !== 'igual');
  const manifestPath = join(target, MANIFEST_NAME);
  const existing = plan.files.filter(file => file.state !== 'falta').map(file => file.relPath);
  if (existsSync(manifestPath)) existing.push(MANIFEST_NAME);

  let backupDir = null;
  if (pending.length > 0 && existing.length > 0) {
    backupDir = createVerifiedBackup({ targetDir: target, backupRoot: backups, relPaths: existing, now, copyFile });
  }

  try {
    mkdirSync(join(target, 'src'), { recursive: true });
    for (const file of pending) writeAtomically(file.targetPath, toLf(readFileSync(file.sourcePath)));
    const after = planLocalCopy({ sourceRoot: source, targetDir: target });
    if (!after.upToDate) {
      const wrong = after.files.filter(file => file.state !== 'igual').map(file => file.relPath).join(', ');
      throw new Error(`tras copiar siguen sin coincidir: ${wrong}`);
    }
    const files = Object.fromEntries(after.files.map(file => [file.relPath, file.sourceSha256]));
    const recorded = plan.manifest?.files ?? null;
    if (pending.length > 0 || JSON.stringify(recorded) !== JSON.stringify(files)) {
      const manifest = {
        schema: MANIFEST_SCHEMA,
        installedAt: now().toISOString(),
        sourceCommit: revision.commit,
        sourceDirty: Boolean(revision.dirty),
        files,
      };
      writeAtomically(manifestPath, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
    }
  } catch (error) {
    const where = backupDir ? ` La copia anterior está en ${backupDir}.` : '';
    throw new Error(`La actualización quedó incompleta: ${error.message}.${where}`);
  }

  return {
    targetDir: target,
    backupDir,
    written: pending.map(file => file.relPath),
    extras: plan.extras,
    sourceCommit: revision.commit,
    sourceDirty: Boolean(revision.dirty),
  };
}

const USAGE = `Uso:
  node packages/mcp-bridges/tools/install-local-copy.mjs --check [--target <carpeta>]
  node packages/mcp-bridges/tools/install-local-copy.mjs --apply [--target <carpeta>] [--backup-root <carpeta>] [--allow-dirty]

--check   Compara la copia local con este repositorio. Sale con 0 si está al día y con 1 si no. No escribe.
--apply   Respalda la copia anterior, verifica el respaldo y solo entonces la sustituye.
Sin --target se usa %LOCALAPPDATA%\\ARCONTE\\mcp-bridges.`;

function parseArgs(argv) {
  const options = { mode: null, target: null, backupRoot: null, allowDirty: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check' || arg === '--apply') {
      if (options.mode) throw new LocalCopyRefusal('Indica solo una de --check o --apply.');
      options.mode = arg.slice(2);
    } else if (arg === '--allow-dirty') {
      options.allowDirty = true;
    } else if (arg === '--target' || arg === '--backup-root') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new LocalCopyRefusal(`Falta el valor de ${arg}.`);
      options[arg === '--target' ? 'target' : 'backupRoot'] = value;
      i += 1;
    } else {
      throw new LocalCopyRefusal(`Argumento desconocido: ${arg}`);
    }
  }
  if (!options.mode) throw new LocalCopyRefusal('Indica --check o --apply.');
  return options;
}

function describeRevision({ commit, dirty }) {
  if (!commit) return 'commit sin conocer';
  return `commit ${commit.slice(0, 7)}${dirty ? ', con cambios sin confirmar' : ''}`;
}

/** @returns {number} código de salida: 0 al día o instalada, 1 desactualizada, 2 negativa, 3 fallo. */
export function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  const say = line => stdout.write(`${line}\n`);
  try {
    const options = parseArgs(argv);
    const targetDir = options.target ?? (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'ARCONTE', 'mcp-bridges') : null);
    if (!targetDir) throw new LocalCopyRefusal('No hay LOCALAPPDATA en el entorno: indica la carpeta con --target.');
    const revision = readGitRevision(DEFAULT_SOURCE_ROOT);
    say(`Copia local de los puentes: ${resolve(targetDir)}`);
    say(`Origen: ${DEFAULT_SOURCE_ROOT} (${describeRevision(revision)})`);

    if (options.mode === 'check') {
      const plan = planLocalCopy({ targetDir });
      if (plan.manifest) {
        say(`Instalada desde: ${describeRevision({ commit: plan.manifest.sourceCommit, dirty: plan.manifest.sourceDirty })}, el ${plan.manifest.installedAt}`);
      } else {
        say('Instalada desde: sin registro (no hay manifiesto de instalación).');
      }
      if (plan.extras.length > 0) say(`Archivos ajenos, que no se tocan: ${plan.extras.join(', ')}`);
      if (plan.upToDate) {
        say(`Estado: al día (${plan.files.length} archivos).`);
        return 0;
      }
      const pending = plan.files.filter(file => file.state !== 'igual');
      say(`Estado: desactualizada (${pending.length} de ${plan.files.length} archivos).`);
      for (const file of pending) say(`  ${file.state.padEnd(8)} ${file.relPath}`);
      say('Para actualizarla: node packages/mcp-bridges/tools/install-local-copy.mjs --apply');
      return 1;
    }

    const receipt = applyLocalCopy({ targetDir, backupRoot: options.backupRoot ?? undefined, allowDirty: options.allowDirty });
    if (receipt.written.length === 0) {
      say('Estado: ya estaba al día. No se sustituyó ningún archivo.');
      return 0;
    }
    say(receipt.backupDir ? `Respaldo verificado de la copia anterior: ${receipt.backupDir}` : 'No había copia anterior que respaldar.');
    say(`Archivos actualizados (${receipt.written.length}):`);
    for (const relPath of receipt.written) say(`  ${relPath}`);
    if (receipt.extras.length > 0) say(`Archivos ajenos, que no se tocaron: ${receipt.extras.join(', ')}`);
    say('Reinicia los puentes en cada cliente (o el cliente) para que carguen la copia nueva.');
    say('Los registros MCP no se modificaron.');
    return 0;
  } catch (error) {
    stderr.write(`${error.message}\n`);
    if (error instanceof LocalCopyRefusal) {
      stderr.write(`${USAGE}\n`);
      return 2;
    }
    return 3;
  }
}

const invokedDirectly = process.argv[1]
  && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
