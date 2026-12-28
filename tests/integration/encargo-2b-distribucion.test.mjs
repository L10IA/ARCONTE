import { usePrivacyFixture } from './privacy-fixture.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { AcpClient } from '../../packages/agents/src/acp-client.ts';
import { buildAllowedCliEnv } from '../../packages/agents/src/cli-agent-runner.ts';
import { buildSystemBarLaunchEnv } from '../../packages/core/src/system-bar-paths.ts';

const require = createRequire(import.meta.url);
const { verifyDistPrivacy } = require('../../build/verify-dist-privacy.cjs');
const asar = require('@electron/asar');

test('S1 solo la barra conserva la ruta de Codex entre estos clientes y todos retiran las credenciales de proxy', () => {
  for (const lowercase of [false, true]) {
    const proxy = 'https://user:demo@proxy.invalid:8080';
    const vars = Object.fromEntries([['HTTP_PROXY', proxy], ['HTTPS_PROXY', proxy], ['NO_PROXY', 'localhost,.red.test']]
      .map(([key, value]) => [lowercase ? key.toLowerCase() : key, value]));
    const codex = { [lowercase ? 'codex_home' : 'CODEX_HOME']: 'config-codex' };
    const baseEnv = { ...vars, ...codex, OPENAI_API_KEY: 'descartar' };
    const expected = Object.fromEntries(Object.entries(vars).map(([key, value]) => [key, value === proxy ? 'https://proxy.invalid:8080/' : value]));
    for (const provider of ['gemini', 'claude', 'opencode', 'deepseek', 'kimi']) {
      assert.deepEqual(buildAllowedCliEnv(provider, baseEnv), expected);
    }
    assert.deepEqual(buildSystemBarLaunchEnv({ dataRoot: 'data', baseEnv }), { ...expected, ...codex });
  }
});

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-dist-2b-'));
  t.after(() => { assert.equal(dirname(dir), tmpdir()); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
  return dir;
}

test('S1 los procesos hijos de ACP y de la barra reciben el entorno autorizado', async t => {
  const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GITHUB_TOKEN'];
  for (const key of keys) {
    const previous = process.env[key];
    process.env[key] = 'solo-para-prueba';
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const check = 'JSON.stringify(' + JSON.stringify(keys) + '.filter(k => k in process.env))';
  const root = workspace(t);
  const env = buildSystemBarLaunchEnv({ dataRoot: root, dataDirOverride: root });
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, ['-e', 'console.log(' + check + ')'], { env, encoding: 'utf8' })), []);
  assert.equal(env.ARCONTE_BAR_DATA_DIR, join(root, 'bar'));
  const protocol = 'process.stdin.once("data", b => { const {id} = JSON.parse(b); ' +
    'console.log(JSON.stringify({jsonrpc:"2.0", id, result:{protocolVersion:1, agentCapabilities:{}, agentInfo:{name:"fixture",version:' +
    check + '}}})); });';
  const client = new AcpClient({ executablePath: process.execPath, cwd: root,
    spawnProcess: (exe, _args, cwd, env) => spawn(exe, ['-e', protocol], { cwd, env, windowsHide: true, stdio: 'pipe' }) });
  try {
    const result = await client.start();
    assert.equal(result.agentInfo.version, '[]');
  } finally { await client.dispose(); }
});

test('S2 exige los archivos obligatorios, detecta patrones nuevos y enumera las omisiones por tamaño', async t => {
  usePrivacyFixture(t);
  const root = workspace(t), out = join(root, 'out'), src = join(root, 'asar-src');
  mkdirSync(src); writeFileSync(join(src, 'main.cjs'), 'console.log("local")');
  const required = ['resources/app.asar', 'resources/arconte-mcp/ArconteMcp.exe', 'resources/arconte-bar/ArconteBar.exe', 'resources/egm/LICENSE', 'resources/egm/NOTICE',
    ...['bridge-policy', 'mcp-stdio', 'codex-mcp-server', 'claude-code-mcp-server', 'antigravity-mcp-server'].map(f => 'resources/mcp-bridges/src/' + f + '.mjs')];
  for (const name of required) {
    const path = join(out, name);
    mkdirSync(dirname(path), { recursive: true });
    if (name.endsWith('.asar')) await asar.createPackage(src, path);
    else writeFileSync(path, 'contenido de prueba');
  }
  assert.equal((await verifyDistPrivacy(out)).passed, true);
  for (const file of required) {
    const path = join(out, file), bytes = readFileSync(path);
    rmSync(path);
    await assert.rejects(verifyDistPrivacy(out), err => err.message.includes(file));
    writeFileSync(path, bytes);
  }
  const check = join(out, 'nota.txt');
  for (const [sample, pattern] of [['persona@empresa.mx', /email-address/],
    ['github_pat_' + 'x'.repeat(30), /github-fine-grained-token/], ['Bearer ' + 'abcdefgh0123456789', /bearer-token/],
    ['C:\\\\Users\\\\perfil\\\\Desktop', /windows-user-profile/]]) {
    writeFileSync(check, sample);
    await assert.rejects(verifyDistPrivacy(out), pattern);
  }
  writeFileSync(check, ['a@example.com', 'b@example.org', 'c@example.net', 'd@empresa.example',
    'e@sub.example.invalid', 'f@empresa.test', 'g@empresa.localhost', 'Bearer Token'].join('\n'));
  assert.equal((await verifyDistPrivacy(out)).passed, true);
  writeFileSync(check, 'a@example.net persona@empresa.mx');
  await assert.rejects(verifyDistPrivacy(out), /email-address/);
  writeFileSync(check, 'foo@bar.com');
  await assert.rejects(verifyDistPrivacy(out), /email-address/);
  rmSync(check);
  const uncataloguedNotice = join(out, 'NOTICE.vendor');
  writeFileSync(uncataloguedNotice, 'persona@empresa.mx');
  await assert.rejects(verifyDistPrivacy(out), /email-address/);
  rmSync(uncataloguedNotice);
  const license = join(out, 'LICENSE');
  writeFileSync(license, 'persona@empresa.mx');
  assert.equal((await verifyDistPrivacy(out)).passed, true);
  writeFileSync(license, 'Bearer ' + 'abcdefgh0123456789');
  await assert.rejects(verifyDistPrivacy(out), /bearer-token/);
  rmSync(license);
  const size = 35 * 1024 * 1024 + 1;
  const runtime = join(out, 'runtime.dll');
  writeFileSync(runtime, ''); truncateSync(runtime, size);
  const upstreamDir = join(root, 'electron-dist');
  mkdirSync(upstreamDir);
  await assert.rejects(verifyDistPrivacy(out, { electronDistDir: upstreamDir }), /runtime upstream de Electron/i);
  const upstreamRuntime = join(upstreamDir, 'runtime.dll');
  writeFileSync(upstreamRuntime, ''); truncateSync(upstreamRuntime, size);
  const report = await verifyDistPrivacy(out, { electronDistDir: upstreamDir });
  assert.equal(report.skippedBySize.length, 1);
  assert.equal(report.skippedBySize[0].file, 'runtime.dll');
  assert.equal(report.skippedBySize[0].bytes, size);
  assert.match(report.skippedBySize[0].upstreamSha256, /^[A-Fa-f0-9]{64}$/);
});

const unpacked = resolve('dist/win-unpacked');
test('S2 audita el contenido del paquete real dist/win-unpacked', {
  skip: existsSync(unpacked) ? false : 'No existe dist/win-unpacked en este árbol.',
}, async t => {
  try {
    const report = await verifyDistPrivacy(unpacked);
    assert.deepEqual(report.findings, []);
    assert.ok(report.asarFilesScanned > 0);
  } catch (error) {
    assert.deepEqual(error.findings, [], error.message);
    // El paquete 0.1.17 es anterior a bridge-policy.mjs y al relevo MCP: solo a ese ASAR,
    // identificado por su huella, se le toleran esas dos ausencias y ninguna otra.
    const absent = ['resources/arconte-mcp/ArconteMcp.exe', 'resources/mcp-bridges/src/bridge-policy.mjs'];
    assert.deepEqual([...error.missing].sort(), absent);
    for (const file of absent) assert.equal(existsSync(join(unpacked, file)), false);
    assert.equal(createHash('sha256').update(readFileSync(join(unpacked, 'resources/app.asar'))).digest('hex'),
      '7459c8dce3deab45d7d74589e6f0f047f9c639fee307d5c38afdb71467290518');
    assert.equal(createHash('sha256').update(readFileSync(join(unpacked, 'resources/mcp-bridges/src/mcp-stdio.mjs'))).digest('hex'),
      '3de5695cc1cdbf11081c082e6f749a1e562f95170b3cefcff489f8e9d9500a3a');
    t.diagnostic('Paquete anterior a bridge-policy.mjs y al relevo MCP. Cero hallazgos de contenido.');
  }
});

test('S3 y S4 las rutas IPC distinguen empaquetado y desarrollo y rechazan UNC antes de consultar el disco', async t => {
  const root = workspace(t), trace = join(root, 'trace');
  const handlers = new Map();
  const electron = { app: { isPackaged: true, getVersion: () => 'fixture' },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: class { constructor() { electron.windows++; throw Error('Prueba sin ventana'); } },
    windows: 0 };
  globalThis.electron2B = electron;
  const mock = code => ({ url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true });
  const hooks = registerHooks({ resolve(spec, ctx, next) {
    if (spec === 'electron') return mock('export const { app, BrowserWindow, ipcMain } = globalThis.electron2B; export const dialog={},shell={},safeStorage={isEncryptionAvailable:()=>false,encryptString:()=>Buffer.alloc(0),decryptString:()=>""};');
    if (spec.endsWith('/acp-workspace-service.ts')) return mock(
      'export class AcpWorkspaceService { constructor(store, exe, factory){this.factory=factory} snapshot(){ return this.factory({}).options } }');
    if (spec.endsWith('/acp-client.ts')) return mock('export class AcpClient { constructor(options){this.options=options} }');
    if (spec.endsWith('/context-memory-service.ts')) return mock('export class ContextMemoryService { constructor(root, options){this.options=options} importIncremental(input){return input} }');
    if (spec.endsWith('/forge-service.ts')) return mock(
      'export class ForgeService { constructor(opts){this.processor=opts.imageProcessor} }');
    if (spec.endsWith('/image-capability.ts')) return mock('export const bufferToDataUrl=()=>"", mimeTypeForImageFormat=()=>"", inspectImageBuffer=()=>({}), ' +
      'createDefaultNodeImageProcessor=()=>({transform:()=>"node"});');
    return next(spec, ctx);
  } });
  const flags = ['ARCONTE_ACP_TRACE_DIR', 'ARCONTE_FORGE_NODE_CODEC', 'ARCONTE_CLAUDE_MEMORY_ROOT', 'ARCONTE_CODEX_MEMORY_ROOT'];
  const saved = flags.map(key => process.env[key]);
  t.after(() => {
    hooks.deregister(); delete globalThis.electron2B;
    flags.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
  });
  const { registerAcpWorkspace } = await import('../../apps/desktop/src/main/acp-workspace.ts');
  const { registerForge } = await import('../../apps/desktop/src/main/forge.ts');
  const { desktopChannels } = await import('../../apps/desktop/src/desktop-api.ts');
  process.env.ARCONTE_ACP_TRACE_DIR = trace;
  process.env.ARCONTE_FORGE_NODE_CODEC = '1';
  registerAcpWorkspace(root, () => {}, () => null);
  const options = () => handlers.get(desktopChannels.acp)({}, 'snapshot');
  assert.equal((await options()).onProtocol, undefined);
  assert.equal(existsSync(trace), false);
  // Si el IPC intentase leer el catálogo primero, esta raíz inexistente daría ENOENT.
  const forge = registerForge(join(root, 'ausente'), () => {});
  for (const projectRoot of ['\\\\servidor\\carpeta', '//servidor/carpeta']) {
    await assert.rejects(handlers.get('arconte:forge')({}, 'inspectPdf', { projectRoot }), /ruta de proyecto local/);
  }
  await forge.service.processor.transform({});
  assert.equal(electron.windows, 1);
  electron.app.isPackaged = false;
  const { onProtocol } = await options();
  const marker = 'mensaje-de-prueba-reservado';
  onProtocol('client', { id: marker, method: 'session/prompt', params: { prompt: marker } });
  onProtocol('server', { id: marker, result: { content: marker } });
  onProtocol('server', { method: marker, params: { sessionId: marker } });
  onProtocol('server', { id: marker, error: { message: marker } });
  assert.equal(readdirSync(trace).length, 1);
  const rows = readFileSync(join(trace, readdirSync(trace)[0]), 'utf8');
  assert.equal(rows.includes(marker), false);
  assert.deepEqual(rows.trim().split('\n').map(line => {
    const { at, ...metadata } = JSON.parse(line);
    assert.ok(Number.isFinite(Date.parse(at)));
    return metadata;
  }), [
    { direction: 'client', kind: 'request', method: 'session/prompt' },
    { direction: 'server', kind: 'response' },
    { direction: 'server', kind: 'notification' },
    { direction: 'server', kind: 'error' },
  ]);
  assert.equal(await forge.service.processor.transform({}), 'node');
  assert.equal(electron.windows, 1);
  const { registerContextMemory } = await import('../../apps/desktop/src/main/context-memory.ts');
  process.env.ARCONTE_CLAUDE_MEMORY_ROOT = ' NoNe ';
  process.env.ARCONTE_CODEX_MEMORY_ROOT = root;
  const roots = () => {
    const { claudeRoot, codexRoot, cipher } = registerContextMemory(root, () => {}).service.options;
    assert.equal(typeof cipher?.encrypt, 'function');
    return { claudeRoot, codexRoot };
  };
  assert.deepEqual(roots(), { claudeRoot: null, codexRoot: root });
  const projects = [{ id: 'p', name: 'Proyecto', root }];
  const importInput = { projects, claudeRoot: root, codexRoot: root, antigravityRoot: root, sources: [{ provider: 'codex', filePath: root }] };
  assert.deepEqual(await handlers.get(desktopChannels.contextMemory)({}, 'importIncremental', importInput), { projects });
  electron.app.isPackaged = true;
  assert.deepEqual(roots(), { claudeRoot: null, codexRoot: undefined });
  process.env.ARCONTE_CLAUDE_MEMORY_ROOT = root;
  process.env.ARCONTE_CODEX_MEMORY_ROOT = 'none';
  assert.deepEqual(roots(), { claudeRoot: undefined, codexRoot: null });
});
