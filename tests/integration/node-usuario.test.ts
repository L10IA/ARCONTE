import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CodeRuntimeError } from '../../packages/contracts/src/code-runtime.ts';
import { ForgeBuiltinModuleError } from '../../packages/contracts/src/forge-builtin-modules.ts';
import { ProcessContainmentError } from '../../packages/contracts/src/process-containment.ts';
import { CodeRuntimeService } from '../../packages/core/src/code-runtime-service.ts';
import { runBuiltinModulePipeline } from '../../packages/core/src/forge-builtin-packages.ts';
import { ForgeManifestRegistry } from '../../packages/core/src/forge-manifest-registry.ts';
import { ProcessContainmentService } from '../../packages/core/src/process-containment-service.ts';
import { findUserNode } from '../../packages/core/src/user-node.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';

function workspace(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-node-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

test('fuera de Electron, Node.js es el propio proceso; dentro, el instalado por el usuario y nunca ARCONTE', t => {
  const dir = workspace(t);
  assert.equal(findUserNode(), process.execPath);

  const empty = join(dir, 'vacia');
  const folder = join(dir, 'carpeta');
  const installed = join(dir, 'nodejs');
  for (const path of [empty, join(folder, nodeName), installed]) mkdirSync(path, { recursive: true });
  const node = join(installed, nodeName);
  writeFileSync(node, '');
  const inElectron = (...directories: string[]) => findUserNode({ electron: true, pathEnv: directories.join(delimiter) });

  assert.equal(inElectron(), null);
  assert.equal(inElectron(empty, folder), null, 'una carpeta llamada igual no es Node.js');
  assert.equal(inElectron('.', 'relativa'), null, 'el proyecto abierto no puede colar su propio Node.js');
  assert.equal(inElectron(empty, folder, installed), node);

  // Los gestores de versiones publican la versión activa con un enlace de carpeta.
  const linked = join(dir, 'activa');
  symlinkSync(installed, linked, 'junction');
  assert.equal(inElectron(linked), node);
});

test('ejecutar código JavaScript usa el Node.js del usuario y, si falta, lo dice sin ejecutar nada', async t => {
  const dir = workspace(t);
  const dataRoot = join(dir, 'datos');
  const projectRoot = join(dir, 'proyecto');
  mkdirSync(dataRoot);
  mkdirSync(projectRoot);
  writeFileSync(join(projectRoot, 'hola.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync('salida.txt', process.execPath);");
  const file = { projectId: 'proyecto', projectRoot, relativePath: 'hola.mjs' };

  const without = new CodeRuntimeService(dataRoot, { findNode: () => null });
  assert.deepEqual(await without.detectRuntimes({ runtimes: ['node'] }), [
    { runtime: 'node', available: false, reason: 'No se encontró Node.js en este equipo.' },
  ]);
  await assert.rejects(without.executeCodeFile(file), error =>
    error instanceof CodeRuntimeError && error.code === 'runtime-unavailable' && /No se encontró Node\.js/.test(error.message));
  assert.equal(existsSync(join(projectRoot, 'salida.txt')), false);

  // Una copia en otra ruta demuestra que se ejecuta el Node.js encontrado y no el del propio proceso.
  const copy = join(dir, nodeName);
  copyFileSync(process.execPath, copy);
  const withCopy = new CodeRuntimeService(dataRoot, { findNode: () => copy });
  const run = await withCopy.executeCodeFile(file);
  assert.equal(run.status, 'completed', run.stderr);
  assert.equal(readFileSync(join(projectRoot, 'salida.txt'), 'utf8').toLowerCase(), copy.toLowerCase());
});

test('la autocomprobación de los módulos de FORJA no se da por buena sin Node.js', async t => {
  const dataRoot = workspace(t);
  const registry = new ForgeManifestRegistry(dataRoot);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const pipeline = (findNode: () => string | null) => runBuiltinModulePipeline({
    dataRoot, registry, moduleId: 'forge-pdf', version: '1.0.0', verifierId: 'verificador', authorAgentId: 'forja',
    keyId: 'verificador', privateKeyPem: privateKey, trustedKeys: { verificador: publicKey }, approvedBy: 'Prueba', findNode,
  });
  await assert.rejects(pipeline(() => null), error =>
    error instanceof ForgeBuiltinModuleError && error.code === 'pipeline-failed' && /No se encontró Node\.js/.test(error.message));
  assert.deepEqual((await registry.getSnapshot()).capabilities, [], 'sin comprobación no se activa ni se registra nada');

  const asked: string[] = [];
  const ready = await pipeline(() => { asked.push('node'); return process.execPath; });
  assert.equal(ready.release.status, 'active');
  assert.deepEqual(asked, ['node']);
  // La evidencia se conserva y viaja en los respaldos: sin la carpeta del usuario.
  assert.equal(ready.acquisition.qaEvidence[0]?.command, `${basename(process.execPath)} main.mjs`);
});

test('la sonda de contención no arranca nada sin Node.js', async t => {
  const dir = workspace(t);
  const dataRoot = join(dir, 'datos');
  const workspaceRoot = join(dir, 'proyecto');
  mkdirSync(dataRoot);
  mkdirSync(workspaceRoot);
  const service = new ProcessContainmentService(dataRoot, { findNode: () => null });
  await assert.rejects(service.runContainmentProbe({ projectId: 'proyecto', workspaceRoot }), error =>
    error instanceof ProcessContainmentError && error.code === 'execution-failed' && /No se encontró Node\.js/.test(error.message));
  assert.deepEqual(readdirSync(dataRoot), []);
});

test('ninguna parte del producto toma su propio ejecutable por Node.js', () => {
  // En la aplicación instalada `process.execPath` es ARCONTE.exe: lanzarlo abriría otra copia de ARCONTE.
  const reviewed = new Set([
    'packages/core/src/user-node.ts', // Lo usa solo fuera de Electron.
    'packages/core/src/forge-module-host.ts', // Igual; bajo Electron exige un Node.js explícito.
    'packages/core/src/qa-runner.ts', // Se niega a ejecutar si el proceso no es Node.js.
    'packages/core/src/qa-plan-runner.ts', // Solo lo compara con el comando pedido.
    'packages/core/src/diagnostics-portable-service.ts', // Solo busca y compara rutas.
  ]);
  const found: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(?:[cm]?[jt]s|tsx)$/.test(entry.name)) {
        // Entre comillas es código de un programa hijo, que ya corre en Node.js.
        const code = readFileSync(path, 'utf8').replace(/'(?:[^'\\\r\n]|\\.)*'/g, "''");
        if (code.includes('process.execPath')) found.push(relative(repoRoot, path).split(sep).join('/'));
      }
    }
  };
  for (const name of ['agents', 'contracts', 'core', 'storage']) visit(join(repoRoot, 'packages', name, 'src'));
  visit(join(repoRoot, 'apps', 'desktop', 'src'));
  assert.deepEqual(found.filter(path => !reviewed.has(path)), []);
});
