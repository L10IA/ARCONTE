import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { verifyElectronProvenance } from '../../build/verify-electron.cjs';
import { openForgeAgentBroker } from '../../packages/agents/src/forge-agent-broker.ts';

const require = createRequire(import.meta.url);
const { getCurrentFuseWire, flipFuses } = require('@electron/fuses');
const root = resolve(import.meta.dirname, '../..');
const packaged = join(root, 'dist/win-unpacked');
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-runtime-test-'));
  // Windows puede retener brevemente el ejecutable después de cerrar Electron.
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }));
  return dir;
}

// Los clientes arrancan estos puentes con el Node.js del usuario; ARCONTE.exe ya no puede hacerlo.
function probeBridges(bridges, cwd) {
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bridge_ping', arguments: {} } }) + '\n';
  for (const provider of ['codex', 'claude-code', 'antigravity']) {
    const script = join(bridges, provider + '-mcp-server.mjs');
    const output = execFileSync(process.execPath, [script], { input, cwd, encoding: 'utf8', timeout: 8000, windowsHide: true, env: cleanEnv(cwd) });
    assert.deepEqual(JSON.parse(output).result.structuredContent, { ok: true, mode: 'connection-only' });
  }
}

function cleanEnv(cwd) {
  return { SystemRoot: process.env.SystemRoot, HOME: cwd, USERPROFILE: cwd, TEMP: cwd, TMP: cwd, APPDATA: cwd, LOCALAPPDATA: cwd };
}

/** El relevo del paquete llega al broker de este proceso, que hace de ARCONTE. */
async function probeRelay(exe, cwd) {
  const broker = await openForgeAgentBroker({ provider: 'codex', projectId: 'proyecto', text: '123456789',
    list: async () => 'activación', invoke: async () => 'CBF43926', signal: new AbortController().signal });
  try {
    const output = await new Promise((done, fail) => {
      const child = execFile(exe, [], { cwd, encoding: 'utf8', timeout: 8000, windowsHide: true, env: { ...cleanEnv(cwd), ...broker.env } },
        (error, stdout) => error ? fail(error) : done(stdout));
      child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
    });
    assert.equal(JSON.parse(output).result.serverInfo.name, 'arconte-forja');
  } finally {
    await broker.close();
  }
}

test('el runtime Windows derivado de Electron pasa por SHA-256 y falla al añadir un byte', {
  skip: process.platform !== 'win32' && 'Necesita el Electron de Windows.',
}, async t => {
  // ASAR mínimo desechable. Los lectores, el editor PE y el ejecutable son los reales.
  const dir = workspace(t), source = join(dir, 'src'), resources = join(dir, 'resources');
  mkdirSync(join(source, 'out'), { recursive: true }); mkdirSync(resources);
  // La aplicación de prueba solo deja constancia de que arrancó ella, sin abrir ventanas.
  const trace = join(dir, 'arranque.txt');
  writeFileSync(join(source, 'out/main.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(trace)}, 'app'); process.exit(0);`);
  const pkg = require('../../package.json'), config = require('js-yaml').load(readFileSync(join(root, 'build/electron-builder.yml'), 'utf8'));
  writeFileSync(join(source, 'package.json'), JSON.stringify(pkg));
  await require('@electron/asar').createPackage(source, join(resources, 'app.asar'));
  const exe = join(dir, 'ARCONTE.exe');
  copyFileSync(require('electron'), exe);
  const integrity = await require('app-builder-lib/out/asar/integrity').computeData({
    resourcesPath: resources, resourcesRelativePath: 'resources', resourcesDestinationPath: resources,
  });
  await require('app-builder-lib/out/electron/electronWin').addWinAsarIntegrity(exe, integrity);
  const fuses = await require('app-builder-lib').PlatformPackager.prototype.generateFuseConfig(config.electronFuses);
  await flipFuses(exe, fuses);
  const info = new (require('app-builder-lib/out/appInfo').AppInfo)({ metadata: pkg, config });
  await require('app-builder-lib/out/util/resEdit').editWindowsResources({
    file: exe, fileVersion: info.buildVersion, productVersion: info.getVersionInWeirdWindowsForm(),
    iconPath: join(root, config.win.icon), versionStrings: { ProductName: info.productName,
      FileDescription: info.productName, LegalCopyright: info.copyright, InternalName: info.productName, OriginalFilename: '' },
  });
  await require('../../build/windows-version.cjs').setWindowsVersion(exe);
  const evidence = await verifyElectronProvenance(dir);
  assert.equal(evidence.hardened, true);
  assert.notEqual(evidence.upstreamSha256, evidence.packagedSha256);
  const upstream = dirname(require('electron'));
  for (const file of readdirSync(upstream).filter(name => /\.(?:dll|bin|dat|pak)$/i.test(name))) {
    copyFileSync(join(upstream, file), join(dir, file));
  }
  const script = join(dir, 'ajeno.cjs');
  writeFileSync(script, `require('node:fs').writeFileSync(${JSON.stringify(trace)}, 'node');`);
  execFileSync(exe, [script], { cwd: dir, timeout: 30_000, windowsHide: true, env: { ...cleanEnv(dir), ELECTRON_RUN_AS_NODE: '1' } });
  assert.equal(readFileSync(trace, 'utf8'), 'app', 'ARCONTE.exe no debe ejecutar un script ajeno');
  appendFileSync(exe, Buffer.from([0x01]));
  await assert.rejects(verifyElectronProvenance(dir), /huella SHA-256 completa/);
});

test('el paquete de distribución lleva los nueve fuses esperados, el relevo MCP responde y los puentes contestan a bridge_ping', {
  skip: !existsSync(packaged) && process.env.ARCONTE_REQUIRE_CANDIDATE !== '1' && 'Requiere el nuevo dist/win-unpacked.',
}, async t => {
  const exe = join(packaged, 'ARCONTE.exe'), wire = await getCurrentFuseWire(exe);
  assert.equal(wire.version, '1');
  assert.equal(Object.keys(wire).length, 10);
  assert.equal(String.fromCharCode(...Array.from({ length: 9 }, (_, i) => wire[i])), '000011011');
  probeBridges(join(packaged, 'resources/mcp-bridges/src'), workspace(t));
  await probeRelay(join(packaged, 'resources/arconte-mcp/ArconteMcp.exe'), workspace(t));
});
