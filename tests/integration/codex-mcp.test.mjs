import { testPolicy, testEnv } from './mcp-test-policy.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  consumeCodexUsageReset,
  createCodexMcpServer,
  defaultProbeAppServer,
  defaultRunCodexExec,
  discoverCodexDesktopExecutable,
  normalizeRateLimitsSummary,
  resolveCompatibleCodexModel,
} from '../../packages/mcp-bridges/src/codex-mcp-server.mjs';
import {
  applyProviderDefaults,
  parseJsonArgsOrFile,
  runMcpCallCli,
} from '../../packages/mcp-bridges/src/mcp-call-cli.mjs';
import { createClaudeCodeMcpServer } from '../../packages/mcp-bridges/src/claude-code-mcp-server.mjs';
import { containsPrivateData, resolveExecutable, terminateProcessTree, withCwdWriteLock } from '../../packages/mcp-bridges/src/mcp-stdio.mjs';

function call(server, name, args) {
  return server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
}

test('codex-local MCP: initialize, ping, tools/list, codex_status y codex_models con fallback gpt-6.2-sol -> gpt-6.1-terra', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-mcp-meta-'));
  try {
    const workDir = join(root, 'repo');
    mkdirSync(workDir, { recursive: true });
    let execCalled = 0;

    const server = createCodexMcpServer({
      policy: testPolicy(workDir),
      executable: process.execPath,
      baseEnv: {
        PATH: process.env.PATH ?? '',
        OPENAI_API_KEY: 'sk-' + 'should-be-stripped',
        CODEX_API_KEY: 'sk-' + 'should-be-stripped',
      },
      probeCodex: async (_exe, env) => {
        assert.equal(env.OPENAI_API_KEY, undefined);
        assert.equal(env.CODEX_API_KEY, undefined);
        return {
          cliVersion: 'codex-cli 0.163.0',
          account: { type: 'chatgpt', planType: 'pro' },
          configuredModel: 'gpt-6.2-sol',
          modelList: {
            data: [
              { id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', isDefault: true, hidden: false },
              { id: 'gpt-6.1-sol', model: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', isDefault: false, hidden: false },
              { id: 'gpt-internal-hidden', model: 'gpt-internal-hidden', isDefault: false, hidden: true },
            ],
          },
        };
      },
      runCodexExec: async () => {
        execCalled += 1;
        throw new Error('No debe ejecutarse codex exec en status/models');
      },
    });

    const initRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } },
    });
    assert.equal(initRes.result.protocolVersion, '2025-03-26');
    assert.equal(initRes.result.serverInfo.name, 'codex-local');

    const notifRes = await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notifRes, null);

    const pingRes = await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.deepEqual(pingRes.result, {});

    const listRes = await server.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.deepEqual(
      listRes.result.tools.map(t => t.name),
      ['codex_status', 'codex_models', 'codex_quota', 'codex_ask', 'codex_review'],
    );

    const statusRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'codex_status', arguments: {} },
    });
    assert.equal(statusRes.result.isError, undefined);
    assert.equal(statusRes.result.structuredContent.ok, true);
    assert.equal(statusRes.result.structuredContent.cliVersion, 'codex-cli 0.163.0');
    assert.equal(statusRes.result.structuredContent.available, true);
    assert.equal(Object.hasOwn(statusRes.result.structuredContent, 'account'), false);
    assert.equal(Object.hasOwn(statusRes.result.structuredContent, 'executablePath'), false);
    assert.ok(!statusRes.result.content[0].text.includes(process.execPath));
    assert.equal(statusRes.result.structuredContent.configuredModel, 'gpt-6.2-sol');
    assert.equal(statusRes.result.structuredContent.effectiveDefaultModel, 'gpt-6.1-terra');
    assert.equal(statusRes.result.structuredContent.supportedModelCount, 2);
    assert.match(statusRes.result.content[0].text, /codex-cli 0\.163\.0/);
    assert.match(statusRes.result.content[0].text, /gpt-6\.1-terra/);

    const modelsRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'codex_models', arguments: {} },
    });
    assert.equal(modelsRes.result.structuredContent.ok, true);
    assert.equal(modelsRes.result.structuredContent.configuredModel, 'gpt-6.2-sol');
    assert.equal(modelsRes.result.structuredContent.effectiveDefaultModel, 'gpt-6.1-terra');
    assert.deepEqual(
      modelsRes.result.structuredContent.models.map(m => m.id),
      ['gpt-6.1-terra', 'gpt-6.1-sol'],
    );
    assert.match(modelsRes.result.content[0].text, /- gpt-6\.1-terra \(GPT-6\.1 Terra\) · default/);
    assert.match(modelsRes.result.content[0].text, /- gpt-6\.1-sol \(GPT-6\.1-Sol\)/);
    assert.equal(execCalled, 0);

    // Verifica helper directo cuando configuredModel si es compatible
    const direct = resolveCompatibleCodexModel('gpt-6.1-sol', {
      data: [
        { id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', isDefault: true },
        { id: 'gpt-6.1-sol', model: 'gpt-6.1-sol', isDefault: false },
      ],
    });
    assert.equal(direct.effectiveDefaultModel, 'gpt-6.1-sol');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('codex-local MCP: codex_ask (read-only, resume, stdin, sin OPENAI_API_KEY) y codex_review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-mcp-exec-'));
  try {
    const workDir = join(root, 'workspace');
    mkdirSync(join(workDir, '.git'), { recursive: true });
    const calls = [];
    const listCalls = [];
    let observedTmpOutPath = null;

    const server = createCodexMcpServer({
      policy: testPolicy(workDir),
      executable: 'C:\\Stub\\codex.exe',
      listCodexMcpServers: async (exe, env, cwd, extraArgs) => {
        listCalls.push({ exe, env, cwd, extraArgs });
        return extraArgs.some(arg => arg.startsWith('mcp_servers.')) ? [] : ['xerj', 'node_repl'];
      },
      baseEnv: {
        PATH: process.env.PATH ?? '',
        OPENAI_API_KEY: 'sk-test-must-strip',
        OPENAI_BASE_URL: 'https://billed.invalid',
        OPENAI_API_BASE: 'https://billed.invalid',
        CODEX_API_KEY: 'sk-' + 'codex-must-strip',
        SYSTEMROOT: process.env.SYSTEMROOT ?? 'C:\\Windows',
      },
      probeCodex: async () => ({
        cliVersion: 'codex-cli 0.163.0',
        account: { type: 'chatgpt', planType: 'pro' },
        configuredModel: 'gpt-6.2-sol',
        modelList: {
          data: [{ id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', isDefault: true, hidden: false }],
        },
      }),
      runCodexExec: async call => {
        calls.push(call);
        observedTmpOutPath = call.tmpOutFile;
        assert.equal(call.env.OPENAI_API_KEY, undefined);
        assert.equal(call.env.OPENAI_BASE_URL, undefined);
        assert.equal(call.env.OPENAI_API_BASE, undefined);
        assert.equal(call.env.CODEX_API_KEY, undefined);

        if (call.args.includes('review')) {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              type: 'item.completed',
              item: { id: 'r1', type: 'agent_message', text: 'REVISION_OK: sin hallazgos P0' },
            }) + '\n',
            stderr: '',
            durationMs: 42,
            timedOut: false,
            outputFileText: 'REVISION_OK: sin hallazgos P0',
          };
        }

        const isResume = call.args.includes('resume');
        const threadId = isResume ? '12345678-1111-4111-8111-123456789abc' : '12345678-1111-4111-8111-123456789abc';
        const answer = isResume ? 'RESUMED_OK' : 'READONLY_OK';
        return {
          exitCode: 0,
          stdout: [
            JSON.stringify({ type: 'thread.started', thread_id: threadId }),
            JSON.stringify({ type: 'turn.started' }),
            JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: answer } }),
          ].join('\n'),
          stderr: 'info log',
          durationMs: 55,
          timedOut: false,
          outputFileText: answer,
        };
      },
    });

    // 1) codex_ask read-only inicial
    const ask1 = await server.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'codex_ask',
        arguments: {
          cwd: workDir,
          prompt: 'Analiza este proyecto en solo lectura.',
        },
      },
    });
    assert.equal(ask1.result.structuredContent.ok, true);
    assert.equal(ask1.result.structuredContent.sessionId, '12345678-1111-4111-8111-123456789abc');
    assert.equal(ask1.result.structuredContent.model, 'gpt-6.1-terra');
    assert.equal(ask1.result.structuredContent.sandbox, 'read-only');
    assert.equal(ask1.result.structuredContent.answer, 'READONLY_OK');
    assert.match(ask1.result.content[0].text, /^READONLY_OK\n\n\[codex-local · model=gpt-6\.1-terra · sessionId=12345678-1111-4111-8111-123456789abc\]$/);
    assert.equal(ask1.result.structuredContent.exitCode, 0);
    assert.equal(existsSync(observedTmpOutPath), false, 'Debe limpiar archivo temporal -o en finally');
    assert.deepEqual(calls[0].args.slice(0, 7), ['exec', '-C', workDir, '-s', 'read-only', '-m', 'gpt-6.1-terra']);
    assert.ok(calls[0].args.includes('--ignore-user-config'));
    assert.ok(calls[0].args.includes('--ignore-rules'), 'read-only tampoco carga reglas .rules');
    assert.equal(calls[0].args.at(-1), '-');
    assert.equal(calls[0].prompt, 'Analiza este proyecto en solo lectura.');

    // 2) codex_ask resume con sessionId y workspace-write
    const ask2 = await server.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'codex_ask',
        arguments: {
          cwd: workDir,
          prompt: 'Continua el analisis previo.',
          sandbox: 'workspace-write',
          sessionId: '12345678-1111-4111-8111-123456789abc',
          model: 'gpt-6.1-sol',
        },
      },
    });
    assert.equal(ask2.result.structuredContent.ok, true);
    assert.equal(ask2.result.structuredContent.sessionId, '12345678-1111-4111-8111-123456789abc');
    assert.equal(ask2.result.structuredContent.model, 'gpt-6.1-sol');
    assert.equal(ask2.result.structuredContent.sandbox, 'workspace-write');
    assert.equal(ask2.result.structuredContent.answer, 'RESUMED_OK');
    // workspace-write conserva la configuración del usuario, pero apaga por nombre cada MCP activo,
    // notify y las funciones que ejecutan código fuera del encargo, y vuelve a listar para confirmarlo.
    const isolation = [
      '-c', 'mcp_servers.xerj.enabled=false',
      '-c', 'mcp_servers.node_repl.enabled=false',
      '-c', 'notify=[]',
      '-c', 'sandbox_workspace_write.writable_roots=[]',
      '-c', 'sandbox_workspace_write.exclude_slash_tmp=true',
      '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true',
      '-c', 'sandbox_workspace_write.network_access=false',
      '--disable', 'hooks', '--disable', 'plugin_hooks', '--disable', 'plugins', '--disable', 'apps',
      '--disable', 'browser_use', '--disable', 'computer_use', '--disable', 'in_app_browser', '--disable', 'skill_search',
    ];
    assert.deepEqual(calls[1].args.slice(0, 5 + isolation.length + 4), [
      'exec',
      '-C',
      workDir,
      '-s',
      'workspace-write',
      ...isolation,
      '--ignore-rules',
      'resume',
      '-m',
      'gpt-6.1-sol',
    ]);
    assert.equal(calls[1].args.at(-2), '12345678-1111-4111-8111-123456789abc');
    assert.equal(calls[1].args.at(-1), '-');
    assert.ok(!calls[1].args.includes('--ignore-user-config'));
    assert.equal(listCalls.length, 2, 'Lista antes y después de aislar, y solo en workspace-write');
    assert.deepEqual(listCalls[0].extraArgs, isolation.slice(4), 'La primera lista ya lleva notify, hooks y plugins apagados');
    assert.deepEqual(listCalls[1].extraArgs, isolation);
    assert.equal(listCalls[0].cwd, workDir);
    assert.equal(listCalls[0].env.OPENAI_API_KEY, undefined, 'La lista usa el entorno saneado');

    // 3) codex_review uncommitted (read-only estricto)
    const rev1 = await server.handleMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'codex_review',
        arguments: { cwd: workDir, uncommitted: true },
      },
    });
    assert.equal(rev1.result.structuredContent.ok, true);
    assert.equal(rev1.result.structuredContent.model, 'gpt-6.1-terra');
    assert.equal(rev1.result.structuredContent.review, 'REVISION_OK: sin hallazgos P0');
    assert.ok(calls[2].args.includes('review'));
    assert.ok(calls[2].args.includes('--uncommitted'));
    assert.ok(calls[2].args.includes('--ignore-user-config'));
    assert.ok(calls[2].args.indexOf('--ignore-rules') > 0 && calls[2].args.indexOf('--ignore-rules') < calls[2].args.indexOf('review'));
    assert.equal(calls[2].args[4], 'read-only');

    // 4) codex_review con base + prompt personalizado (evita conflicto Clap usando codex exec read-only)
    const rev2 = await server.handleMessage({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'codex_review',
        arguments: { cwd: workDir, base: 'main', prompt: 'Busca regresiones P0/P1.' },
      },
    });
    assert.equal(rev2.result.structuredContent.ok, true);
    assert.equal(calls[3].args[4], 'read-only');
    assert.ok(calls[3].args.includes('--ignore-user-config'));
    assert.ok(calls[3].args.includes('--ignore-rules'));
    assert.match(calls[3].prompt, /main/);
    assert.match(calls[3].prompt, /Busca regresiones P0\/P1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('codex-local MCP: rechaza cwd invalido, UNC, symlink/junction, sandbox no permitido y trabaja sobre flujo stdio', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-mcp-sec-'));
  const junctions = [];
  try {
    const realDir = join(root, 'real');
    const outsideDir = join(root, 'outside');
    mkdirSync(realDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    const linkedDir = join(root, 'linked-cwd');
    symlinkSync(outsideDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(linkedDir);

    const server = createCodexMcpServer({
      policy: testPolicy(realDir),
      executable: 'C:\\Stub\\codex.exe',
      probeCodex: async () => ({
        cliVersion: 'codex-cli 0.163.0',
        account: { type: 'chatgpt', planType: 'pro' },
        configuredModel: 'gpt-6.1-terra',
        modelList: { data: [{ id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', isDefault: true }] },
      }),
      runCodexExec: async () => {
        throw new Error('No debe invocarse codex exec ante cwd/sandbox invalidos');
      },
    });

    for (const badCwd of [
      'ruta/relativa',
      '\\\\servidor\\compartido',
      join(root, 'no-existe'),
      linkedDir,
    ]) {
      const res = await server.handleMessage({
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: {
          name: 'codex_ask',
          arguments: { cwd: badCwd, prompt: 'Hola' },
        },
      });
      assert.equal(res.result.isError, true, `Debe rechazar cwd inválido: ${badCwd}`);
    }

    const badSandbox = await server.handleMessage({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'codex_ask',
        arguments: { cwd: realDir, prompt: 'Hola', sandbox: 'danger-full-access' },
      },
    });
    assert.equal(badSandbox.result.isError, true);

    // Prueba de transporte stdio JSON-RPC real (PassThrough stdin/stdout)
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let outBuf = '';
    stdout.setEncoding('utf8').on('data', chunk => {
      outBuf += chunk;
    });

    const loopPromise = server.start({ input: stdin, output: stdout, err: stderr });
    stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
    stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
    stdin.end();
    await loopPromise;

    const lines = outBuf.trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].result.protocolVersion, '2024-11-05');
    assert.equal(lines[1].result.tools.length, 5);
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        /* ignore cleanup errors */
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('discoverCodexDesktopExecutable descubre CODEX_CLI_PATH y notify, rechazando UNC, no-codex.exe y symlinks', () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-discover-'));
  const junctions = [];
  try {
    const fakeHome = join(root, 'home');
    const codexDir = join(fakeHome, '.codex');
    const resourcesDir = join(root, 'OpenAI.Codex', 'app', 'resources');
    const cuaDir = join(resourcesDir, 'cua_node', 'bin');
    mkdirSync(codexDir, { recursive: true });
    mkdirSync(cuaDir, { recursive: true });

    const validCodexExe = join(resourcesDir, 'codex.exe');
    const otherExe = join(resourcesDir, 'other.exe');
    const notifyExe = join(cuaDir, 'codex-computer-use.exe');
    writeFileSync(validCodexExe, 'stub', 'utf8');
    writeFileSync(otherExe, 'stub', 'utf8');
    writeFileSync(notifyExe, 'stub', 'utf8');

    // 1. Descubre CODEX_CLI_PATH válido
    const configFile = join(codexDir, 'config.toml');
    writeFileSync(
      configFile,
      `model = "gpt-6.2-sol"\n[mcp_servers.node_repl.env]\nCODEX_CLI_PATH = '${validCodexExe}'\n`,
      'utf8',
    );
    assert.equal(discoverCodexDesktopExecutable(fakeHome), validCodexExe);

    // 2. Descubre fallback desde notify si no existe CODEX_CLI_PATH
    const escapedNotify = notifyExe.replace(/\\/g, '\\\\');
    writeFileSync(configFile, `notify = [ "${escapedNotify}", "turn-ended" ]\n`, 'utf8');
    assert.equal(discoverCodexDesktopExecutable(fakeHome), validCodexExe);
    writeFileSync(configFile, `notify = [\n  "${escapedNotify}", "turn-ended" ]\n`, 'utf8');
    assert.equal(discoverCodexDesktopExecutable(fakeHome), validCodexExe);

    writeFileSync(configFile, `  # CODEX_CLI_PATH = '${validCodexExe}'\n# notify = [ "${escapedNotify}" ]\nother = 'ignorado' # CODEX_CLI_PATH = '${validCodexExe}'\n`, 'utf8');
    assert.equal(discoverCodexDesktopExecutable(fakeHome), null);

    // 3. Rechaza UNC, rutas relativas y archivos distintos de codex.exe
    writeFileSync(
      configFile,
      `CODEX_CLI_PATH = "\\\\\\\\evil\\\\share\\\\codex.exe"\n[mcp_servers.a.env]\nCODEX_CLI_PATH = '${otherExe}'\n`,
      'utf8',
    );
    assert.equal(discoverCodexDesktopExecutable(fakeHome), null);

    // 4. Rechaza rutas que pasan por un symlink/junction
    const linkedResources = join(root, 'linked-resources');
    symlinkSync(resourcesDir, linkedResources, process.platform === 'win32' ? 'junction' : 'dir');
    junctions.push(linkedResources);
    writeFileSync(configFile, `CODEX_CLI_PATH = '${join(linkedResources, 'codex.exe')}'\n`, 'utf8');
    assert.equal(discoverCodexDesktopExecutable(fakeHome), null);
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        /* ignore */
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('Codex verifica ChatGPT con modelo explícito y limpia variables de cuenta y destino', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-auth-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo'); mkdirSync(cwd);
  const env = { OPENAI_API_KEY: 'dummy', OPENAI_BASE_URL: 'https://example.invalid', OPENAI_API_BASE: 'https://example.invalid',
    OPENAI_ORGANIZATION: 'dummy', OPENAI_PROJECT_ID: 'dummy', CODEX_API_KEY: 'dummy',
    CODEX_ACCESS_TOKEN: 'dummy', CODEX_HOME: 'otro', KEEP: 'privado', Path: 'ruta-de-prueba' };
  let account = { type: 'apiKey' };
  let executions = 0;
  let resolutions = 0;
  const server = createCodexMcpServer({ policy: testPolicy(cwd), resolveCodex: () => { resolutions++; return 'codex.exe'; }, baseEnv: env,
    probeCodex: async (_exe, clean) => {
      assert.deepEqual(clean, { Path: 'ruta-de-prueba' });
      if (account?.type === 'chatgpt') env.Path = 'modificado después de la sonda';
      return { account, modelList: {} };
    },
    runCodexExec: async params => {
      executions++;
      assert.equal(params.executable, 'codex.exe');
      assert.deepEqual(params.env, { Path: 'ruta-de-prueba' });
      return { exitCode: 0, stdout: '', stderr: '', outputFileText: 'listo' };
    },
  });
  for (const value of [{ type: 'apiKey' }, {}, null]) {
    account = value;
    for (const name of ['codex_ask', 'codex_review']) {
      const response = await call(server, name, { cwd, prompt: 'Consulta', model: 'gpt-6.1-sol' });
      assert.equal(response.result.isError, true);
      assert.match(response.result.content[0].text, /cuenta ChatGPT verificada/);
    }
  }
  assert.equal(executions, 0);
  account = { type: 'chatgpt' };
  const previousResolutions = resolutions;
  assert.equal((await call(server, 'codex_ask', { cwd, prompt: 'Consulta', model: 'gpt-6.1-sol' })).result.structuredContent.ok, true);
  assert.equal(executions, 1);
  assert.equal(resolutions, previousResolutions + 1);
  const descriptions = (await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).result.tools;
  for (const name of ['codex_ask', 'codex_review']) {
    assert.match(descriptions.find(tool => tool.name === name).description, /MCP.*proyecto.*sandbox/);
  }
});

test('Codex rechaza tipos inválidos y .cmd/.bat antes de llamar al ejecutable', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-args-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo'); mkdirSync(cwd);
  let probes = 0;
  const server = createCodexMcpServer({ policy: testPolicy(cwd), executable: 'codex.exe', probeCodex: async () => { probes++; } });
  for (const [name, extra] of [
    ['codex_ask', { ephemeral: 'false' }], ['codex_ask', { ephemeral: 1 }],
    ['codex_ask', { timeoutSec: '5' }], ['codex_review', { uncommitted: 'false' }],
    ['codex_review', { timeoutSec: NaN }],
  ]) {
    assert.equal((await call(server, name, { cwd, prompt: 'Consulta', ...extra })).result.isError, true);
  }
  const script = join(root, 'codex.BAT'); writeFileSync(script, 'rem stub');
  assert.equal(resolveExecutable('', [script], []), null);
  const bad = createCodexMcpServer({ policy: testPolicy(cwd), executable: script, probeCodex: async () => { probes++; } });
  assert.equal((await call(bad, 'codex_ask', { cwd, prompt: 'Consulta' })).result.isError, true);
  assert.equal(probes, 0);
});

function makeLockWorkspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-mcp-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  mkdirSync(join(cwd, '.git'), { recursive: true });
  return { cwd, lockDir: join(root, 'locks') };
}

test('ambos puentes comparten cerrojos, permiten lectura y recuperan un propietario huérfano', async t => {
  const { cwd, lockDir } = makeLockWorkspace(t);
  let enter; let release;
  let entered = new Promise(resolveEntered => { enter = resolveEntered; });
  let gate = new Promise(resolveGate => { release = resolveGate; });
  let heldBy = 'codex';
  const codex = createCodexMcpServer({ policy: testPolicy(cwd), executable: 'codex.exe', lockDir, listCodexMcpServers: async () => [],
    probeCodex: async () => ({ account: { type: 'chatgpt' }, modelList: {} }),
    runCodexExec: async params => {
      if (params.args.includes('workspace-write')) params.onSpawn(process.pid);
      if (heldBy === 'codex' && params.args.includes('workspace-write')) { enter(); await gate; }
      return { exitCode: 0, stdout: '', stderr: '', outputFileText: 'listo' };
    },
  });
  const claude = createClaudeCodeMcpServer({ policy: testPolicy(cwd), executable: 'claude.exe', lockDir,
    runProcess: async params => {
      if (params.args.includes('auth')) return { exitCode: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' };
      if (heldBy === 'claude' && params.args.includes('acceptEdits')) { enter(); await gate; }
      return { exitCode: 0, stdout: '{"result":"listo"}', stderr: '', durationMs: 1 };
    },
  });
  const activeCodex = call(codex, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' });
  await entered;
  const lockName = readdirSync(lockDir).find(name => name.endsWith('.lock'));
  const metadata = JSON.parse(readFileSync(join(lockDir, lockName), 'utf8'));
  assert.equal(metadata.pid, process.pid);
  assert.equal(metadata.childPid, process.pid);
  assert.equal(metadata.servidor, 'codex-local');
  assert.ok(!Number.isNaN(Date.parse(metadata.hora)));
  const rejectedClaude = await call(claude, 'claude_ask', { cwd, prompt: 'Editar', mode: 'edit' });
  assert.equal(rejectedClaude.result.isError, true);
  assert.match(rejectedClaude.result.content[0].text, /escritor activo/);
  assert.equal((await call(claude, 'claude_ask', { cwd, prompt: 'Leer' })).result.structuredContent.ok, true);
  release(); assert.equal((await activeCodex).result.structuredContent.ok, true);
  assert.deepEqual(readdirSync(lockDir), []);

  heldBy = 'claude';
  entered = new Promise(resolveEntered => { enter = resolveEntered; });
  gate = new Promise(resolveGate => { release = resolveGate; });
  const activeClaude = call(claude, 'claude_ask', { cwd, prompt: 'Editar', mode: 'edit' });
  await entered;
  assert.equal((await call(codex, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' })).result.isError, true);
  assert.equal((await call(codex, 'codex_ask', { cwd, prompt: 'Leer' })).result.structuredContent.ok, true);
  release(); assert.equal((await activeClaude).result.structuredContent.ok, true);
  assert.deepEqual(readdirSync(lockDir), []);

  assert.throws(() => process.kill(2147483647, 0), error => error.code === 'ESRCH');
  writeFileSync(join(lockDir, lockName), JSON.stringify({ pid: 2147483647, childPid: process.pid, servidor: 'anterior', hora: new Date().toISOString() }));
  heldBy = null;
  assert.equal((await call(codex, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' })).result.isError, true);
  writeFileSync(join(lockDir, lockName), JSON.stringify({ pid: 2147483647, childPid: 2147483647, servidor: 'anterior', hora: new Date().toISOString() }));
  assert.equal((await call(codex, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' })).result.structuredContent.ok, true);
  assert.deepEqual(readdirSync(lockDir), []);

  writeFileSync(join(lockDir, lockName), 'cerrojo incompleto');
  assert.equal((await call(codex, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' })).result.isError, true);
  assert.equal(readFileSync(join(lockDir, lockName), 'utf8'), 'cerrojo incompleto');
  rmSync(join(lockDir, lockName));
  const invalidLockDir = createCodexMcpServer({ policy: testPolicy(cwd), executable: 'codex.exe', lockDir: join(cwd, 'locks'), listCodexMcpServers: async () => [],
    probeCodex: async () => ({ account: { type: 'chatgpt' }, modelList: {} }),
    runCodexExec: async () => { throw new Error('No debe escribir dentro del repositorio'); },
  });
  assert.equal((await call(invalidLockDir, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' })).result.isError, true);
  assert.equal(existsSync(join(cwd, 'locks')), false);

  const fails = createCodexMcpServer({ policy: testPolicy(cwd), executable: 'codex.exe', lockDir, listCodexMcpServers: async () => [],
    probeCodex: async () => ({ account: { type: 'chatgpt' }, modelList: {} }),
    runCodexExec: async () => { throw new Error('fallo simulado'); },
  });
  assert.equal((await call(fails, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' })).result.isError, true);
  assert.deepEqual(readdirSync(lockDir), []);
});

test('P3-2: un cerrojo corrupto antiguo se aparta en cuarentena sin escribir y el siguiente intento sí escribe; uno reciente no se toca', async t => {
  const { cwd, lockDir } = makeLockWorkspace(t);
  let enter; let release;
  const entered = new Promise(resolveEntered => { enter = resolveEntered; });
  const gate = new Promise(resolveGate => { release = resolveGate; });
  const server = createCodexMcpServer({ policy: testPolicy(cwd), executable: 'codex.exe', lockDir, listCodexMcpServers: async () => [],
    probeCodex: async () => ({ account: { type: 'chatgpt' }, modelList: {} }),
    runCodexExec: async params => {
      if (params.args.includes('workspace-write')) { enter(); await gate; }
      return { exitCode: 0, stdout: '', stderr: '', outputFileText: 'listo' };
    },
  });
  const write = () => call(server, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' });
  const held = write();
  await entered;
  const lockName = readdirSync(lockDir).find(name => name.endsWith('.lock'));
  release();
  assert.equal((await held).result.structuredContent.ok, true);

  // Registro dañado y antiguo (mtime superado el plazo de asentamiento): se aparta, no se escribe.
  const corruptPath = join(lockDir, lockName);
  writeFileSync(corruptPath, 'cerrojo incompleto');
  const old = new Date(Date.now() - 10_000);
  utimesSync(corruptPath, old, old);
  const quarantinedCall = await write();
  assert.equal(quarantinedCall.result.isError, true);
  const text = quarantinedCall.result.content[0].text;
  assert.match(text, /no pudo verificarse/);
  assert.ok(text.includes(lockName), 'el aviso nombra el cerrojo para la limpieza manual');
  assert.ok(!text.includes(lockDir), 'el aviso no revela la ruta privada');
  assert.equal(containsPrivateData(text), false, 'el mensaje sobrevive al filtro de privacidad');
  const copies = readdirSync(lockDir).filter(name => name.includes('.corrupt-'));
  assert.equal(copies.length, 1);
  assert.equal(readFileSync(join(lockDir, copies[0]), 'utf8'), 'cerrojo incompleto', 'la copia conserva el registro dañado tal cual');
  assert.equal(existsSync(corruptPath), false, 'el cerrojo dañado ya no bloquea el nombre');
  // La siguiente llamada adquiere el cerrojo y escribe; la copia permanece como evidencia.
  assert.equal((await write()).result.structuredContent.ok, true);
  assert.deepEqual(readdirSync(lockDir), copies);

  // Registro dañado reciente: puede ser una escritura en curso; no se toca.
  writeFileSync(corruptPath, 'cerrojo recién escrito');
  const fresh = await write();
  assert.equal(fresh.result.isError, true);
  assert.equal(readFileSync(corruptPath, 'utf8'), 'cerrojo recién escrito');
  assert.deepEqual(readdirSync(lockDir).filter(name => name.includes('.corrupt-')), copies);
});

test('Codex conserva el cerrojo tras un timeout sin terminación confirmada aunque desaparezcan ambos PID', async t => {
  const { cwd, lockDir } = makeLockWorkspace(t);
  let treeTerminated = true;
  let writes = 0, probes = 0;
  const server = createCodexMcpServer({
    policy: testPolicy(cwd),
    executable: 'codex.exe', lockDir, listCodexMcpServers: async () => [],
    probeCodex: async () => { probes++; return { account: { type: 'chatgpt' }, modelList: {} }; },
    runCodexExec: async ({ onSpawn }) => {
      writes++;
      onSpawn(process.pid);
      return { exitCode: 124, timedOut: true, treeTerminated, stdout: '', stderr: '' };
    },
  });
  const write = () => call(server, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' });
  const confirmed = await write();
  assert.match(confirmed.result.content[0].text, /Tiempo de espera agotado/);
  assert.deepEqual(readdirSync(lockDir), []);

  treeTerminated = false;
  const timeout = await write();
  assert.equal(timeout.result.isError, true);
  assert.match(timeout.result.content[0].text, /terminación del árbol/);
  const [name] = readdirSync(lockDir);
  assert.match(name, /\.lock$/);
  const path = join(lockDir, name);
  const record = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(record.unterminatedTree, true);
  assert.equal(record.childPid, process.pid);

  const missingPid = 2147483647;
  assert.throws(() => process.kill(missingPid, 0), { code: 'ESRCH' });
  const stale = JSON.stringify({ ...record, pid: missingPid, childPid: missingPid });
  writeFileSync(path, stale);
  const retry = await write();
  assert.equal(retry.result.isError, true);
  assert.match(retry.result.content[0].text, /escritor previo.*terminación del árbol.*limpieza manual/i);
  assert.ok(!retry.result.content[0].text.includes(lockDir), 'el mensaje no debe revelar el directorio privado de cerrojos');
  assert.equal(readFileSync(path, 'utf8'), stale);
  assert.equal(writes, 2);
  assert.equal(probes, 2);
});

test('marcar un árbol sin terminación confirmada respeta el token de otro propietario', async t => {
  const { cwd, lockDir } = makeLockWorkspace(t);
  const replacement = JSON.stringify({ pid: process.pid, token: 'otro-propietario' });
  let path;
  await assert.rejects(withCwdWriteLock(cwd, 'codex-local', lock => {
    path = join(lockDir, readdirSync(lockDir)[0]);
    writeFileSync(path, replacement);
    lock.markTreeUnterminated();
  }, lockDir), /ya no pertenece/);
  assert.equal(readFileSync(path, 'utf8'), replacement);
});

test('Codex maneja EPIPE de la sonda, salida acotada y timeout sin close', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-proc-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fakeChild = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.pid = 123; child.kill = () => true;
    return child;
  };
  await assert.rejects(defaultProbeAppServer('codex.exe', {}, root, { spawnProcess: (_exe, args) => {
    const child = fakeChild();
    if (args.includes('--version')) process.nextTick(() => { child.stdout.write('codex mock'); child.emit('close', 0); });
    else process.nextTick(() => child.stdin.emit('error', Object.assign(new Error('EPIPE simulado'), { code: 'EPIPE' })));
    return child;
  } }), /EPIPE/);
  let terminated = 0;
  const timeout = await defaultRunCodexExec({ executable: 'codex.exe', args: [], cwd: root, env: {}, timeoutMs: 20,
    spawnProcess: () => fakeChild(), terminate: async () => { terminated++; } });
  assert.equal(timeout.timedOut, true);
  assert.equal(terminated, 1);
  const large = await defaultRunCodexExec({ executable: 'codex.exe', args: [], cwd: root, env: {}, timeoutMs: 1000,
    spawnProcess: () => {
      const child = fakeChild();
      process.nextTick(() => { child.stdout.write('x'.repeat(4 * 1024 * 1024 + 100)); child.emit('close', 0); });
      return child;
    } });
  assert.equal(large.truncated, true);
  assert.equal(Buffer.byteLength(large.stdout), 4 * 1024 * 1024);
  const outputPath = join(root, 'respuesta.txt');
  writeFileSync(outputPath, 'y'.repeat(4 * 1024 * 1024 + 1));
  let registeredPid;
  const largeFile = await defaultRunCodexExec({ executable: 'codex.exe', args: [], cwd: root, env: {}, timeoutMs: 1000,
    tmpOutFile: outputPath, onSpawn: pid => { registeredPid = pid; },
    spawnProcess: () => {
      const child = fakeChild();
      process.nextTick(() => child.emit('close', 0));
      return child;
    } });
  assert.equal(registeredPid, 123);
  assert.equal(largeFile.truncated, true);
  assert.equal(Buffer.byteLength(largeFile.outputFileText), 4 * 1024 * 1024);

  let command;
  let killed = 0;
  const treeResult = await terminateProcessTree({ pid: 456, kill: () => { killed++; } }, {
    platform: 'win32', systemRoot: root, timeoutMs: 1000,
    spawnProcess: (exe, args) => {
      command = { exe, args };
      const child = new EventEmitter();
      process.nextTick(() => child.emit('exit', 0));
      return child;
    },
  });
  assert.equal(treeResult, true);
  assert.equal(command.exe, join(root, 'System32', 'taskkill.exe'));
  assert.deepEqual(command.args, ['/PID', '456', '/T', '/F']);
  assert.equal(killed, 1);
});

test('el cerrojo es exclusivo también entre procesos distintos', async t => {
  const { cwd, lockDir } = makeLockWorkspace(t);
  const mcpSrc = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'packages', 'mcp-bridges', 'src');
  const moduleUrl = pathToFileURL(join(mcpSrc, 'mcp-stdio.mjs')).href;
  const script = `const { withCwdWriteLock } = await import(process.argv[1]);
    await withCwdWriteLock(process.argv[2], 'proceso-simulado', async () => {
      process.stdout.write('tomado\\n');
      await new Promise(resolve => { process.stdin.resume(); process.stdin.once('end', resolve); });
    }, process.argv[3]);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, moduleUrl, cwd, lockDir], {
    env: testEnv(dirname(cwd)), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  t.after(() => { try { child.kill(); } catch { /* ya terminó */ } });
  child.stderr.resume();
  assert.match((await once(child.stdout, 'data'))[0].toString(), /tomado/);
  const server = createCodexMcpServer({ policy: testPolicy(cwd), executable: 'codex.exe', lockDir, listCodexMcpServers: async () => [],
    probeCodex: async () => ({ account: { type: 'chatgpt' }, modelList: {} }),
    runCodexExec: async () => ({ exitCode: 0, stdout: '', stderr: '', outputFileText: 'listo' }),
  });
  assert.equal((await call(server, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' })).result.isError, true);
  const closed = once(child, 'close');
  child.stdin.end();
  assert.equal((await closed)[0], 0);
  assert.equal((await call(server, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' })).result.structuredContent.ok, true);
});

test('Codex arranca como punto de entrada con mayúsculas distintas en Windows', { skip: process.platform !== 'win32' }, async t => {
  const profile = mkdtempSync(join(tmpdir(), 'arconte-ping-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const mcpSrc = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'packages', 'mcp-bridges', 'src');
  const script = join(mcpSrc, 'codex-mcp-server.mjs').replace(/\.mjs$/, '').toUpperCase() + '.mjs';
  const child = spawn(process.execPath, [script], { cwd: profile, env: testEnv(profile), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  child.stdin.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  const code = await new Promise(resolveExit => child.once('close', resolveExit));
  assert.equal(code, 0, errors);
  assert.deepEqual(JSON.parse(output.trim()).result, {});
});

test('codex_status acepta versiones prerelease como codex-cli 0.171.0-alpha.13.2', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-pre-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  mkdirSync(cwd);
  const server = createCodexMcpServer({
    policy: testPolicy(cwd),
    executable: 'codex.exe',
    probeCodex: async () => ({
      cliVersion: 'codex-cli 0.171.0-alpha.13.2',
      account: { type: 'chatgpt' },
      modelList: {},
    }),
  });
  const res = await call(server, 'codex_status', {});
  assert.equal(Boolean(res.result.isError), false);
  assert.equal(res.result.structuredContent.ok, true);
  assert.equal(res.result.structuredContent.cliVersion, 'codex-cli 0.171.0-alpha.13.2');
});

test('codex_quota normaliza ventana, calcula shouldReset y codex_ask/review aceptan reasoningEffort, serviceTier y multiAgent', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-codex-astra-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  mkdirSync(cwd, { recursive: true });
  const calls = [];
  let usedPct = 92;
  let ordinaryAllowed = true;

  const server = createCodexMcpServer({
    policy: testPolicy(cwd),
    executable: 'C:\\Stub\\codex.exe',
    probeCodex: async () => ({
      cliVersion: 'codex-cli 0.171.0-alpha.13.2',
      account: { type: 'chatgpt' },
      modelList: { data: [{ id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', isDefault: true }] },
    }),
    probeQuota: async () => ({
      cliVersion: 'codex-cli 0.171.0-alpha.13.2',
      rateLimitsRes: {
        ordinaryUsageAllowed: ordinaryAllowed,
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: usedPct, windowDurationMins: 10080, resetsAt: 1795842423 },
          secondary: null,
        },
      },
    }),
    runCodexExec: async params => {
      calls.push(params);
      return { exitCode: 0, stdout: '', stderr: '', outputFileText: 'ASTRA_OK', durationMs: 10 };
    },
  });

  const q1 = await call(server, 'codex_quota', {});
  assert.equal(q1.result.structuredContent.ok, true);
  assert.equal(q1.result.structuredContent.usedPercent, 92);
  assert.equal(q1.result.structuredContent.remainingPercent, 8);
  assert.equal(q1.result.structuredContent.windowLabel, 'weekly');
  assert.equal(q1.result.structuredContent.shouldReset, false);
  assert.ok(typeof q1.result.structuredContent.resetsAt === 'string');

  usedPct = 99;
  const q2 = await call(server, 'codex_quota', {});
  assert.equal(q2.result.structuredContent.remainingPercent, 1);
  assert.equal(q2.result.structuredContent.shouldReset, true);
  assert.equal(q2.result.structuredContent.ordinaryUsageAllowed, true);

  usedPct = 0;
  ordinaryAllowed = false;
  const q3 = await call(server, 'codex_quota', {});
  assert.equal(q3.result.structuredContent.ok, false);
  assert.equal(q3.result.structuredContent.ordinaryUsageAllowed, false);
  assert.equal(q3.result.isError, true);
  ordinaryAllowed = true;

  const ask = await call(server, 'codex_ask', {
    cwd,
    prompt: 'Analiza',
    model: 'gpt-6.2-astra',
    reasoningEffort: 'ultra',
    serviceTier: 'fast',
    multiAgent: true,
  });
  assert.equal(ask.result.structuredContent.ok, true);
  assert.ok(calls[0].args.includes('model_reasoning_effort="ultra"'));
  assert.ok(calls[0].args.includes('service_tier="fast"'));
  assert.ok(calls[0].args.includes('--enable'));
  assert.ok(calls[0].args.includes('multi_agent'));

  const rev = await call(server, 'codex_review', {
    cwd,
    uncommitted: true,
    model: 'gpt-6.2-astra',
    reasoningEffort: 'xhigh',
    serviceTier: 'flex',
  });
  assert.equal(rev.result.structuredContent.ok, true);
  assert.ok(calls[1].args.includes('model_reasoning_effort="xhigh"'));
  assert.ok(calls[1].args.includes('service_tier="flex"'));
  assert.ok(!calls[1].args.includes('multi_agent'));

  for (const bad of [
    ['codex_ask', { cwd, prompt: 'x', reasoningEffort: 'extreme' }],
    ['codex_ask', { cwd, prompt: 'x', serviceTier: 'turbo' }],
    ['codex_ask', { cwd, prompt: 'x', multiAgent: 'true' }],
    ['codex_review', { cwd, reasoningEffort: 'extreme' }],
  ]) {
    assert.equal((await call(server, bad[0], bad[1])).result.isError, true);
  }

  const normalized = normalizeRateLimitsSummary({
    rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300 }, secondary: { usedPercent: 99.5, windowDurationMins: 10080 } },
  });
  assert.equal(normalized.usedPercent, 99.5);
  assert.equal(normalized.remainingPercent, 0.5);
  assert.equal(normalized.shouldReset, true);

  // Inspecciona rateLimitsByLimitId y used_percent, y calcula shouldReset sin redondear antes.
  const byLimitId = normalizeRateLimitsSummary({
    rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300 } },
    rateLimitsByLimitId: { codex: { primary: { used_percent: 99.004, window_minutes: 10080 } } },
  });
  assert.equal(byLimitId.usedPercent, 99.004);
  assert.equal(byLimitId.shouldReset, true);

  const notQuiteOne = normalizeRateLimitsSummary({
    rateLimits: { primary: { usedPercent: 98.999, windowDurationMins: 10080 } },
  });
  assert.equal(notQuiteOne.remainingPercent, 1);
  assert.equal(notQuiteOne.shouldReset, false);
});

test('mcp-call-cli inyecta defaults, registra cuota pre/post y ejecuta consume_usage_reset una sola vez al <= 1%', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-mcp-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const diagDir = join(root, 'diag');
  const argsFile = join(root, 'args.json');
  writeFileSync(argsFile, JSON.stringify({ cwd: root, prompt: 'Hola' }), 'utf8');

  assert.deepEqual(parseJsonArgsOrFile(argsFile), { cwd: root, prompt: 'Hola' });
  assert.deepEqual(applyProviderDefaults('claude', 'claude_ask', { prompt: 'x' }), {
    prompt: 'x',
    model: 'claude-opus-5-5',
    effort: 'xhigh',
  });
  assert.deepEqual(applyProviderDefaults('codex', 'codex_ask', { prompt: 'x' }), {
    prompt: 'x',
    model: 'gpt-6.2-astra',
    reasoningEffort: 'ultra',
  });
  assert.deepEqual(applyProviderDefaults('codex', 'codex_review', { uncommitted: true }), {
    uncommitted: true,
    model: 'gpt-6.2-astra',
    reasoningEffort: 'ultra',
  });

  let quotaSeq = 0;
  let resetCalls = 0;
  let dispatchedCalls = 0;

  const makeMockClient = () => ({
    initialize: async () => {},
    close: async () => {},
    callTool: async (name, args) => {
      if (name === 'codex_quota') {
        quotaSeq += 1;
        const usedPercent = quotaSeq === 1 ? 99 : 0;
        return {
          structuredContent: {
            ok: true,
            cliVersion: 'codex-cli 0.171.0-alpha.13.2',
            usedPercent,
            remainingPercent: 100 - usedPercent,
            windowLabel: 'weekly',
            resetsAt: '2026-12-01T00:00:00.000Z',
            shouldReset: 100 - usedPercent <= 1,
          },
        };
      }
      dispatchedCalls += 1;
      assert.equal(args.model, 'gpt-6.2-astra');
      assert.equal(args.reasoningEffort, 'ultra');
      assert.equal(args.serviceTier, undefined);
      assert.equal(args.multiAgent, undefined);
      return {
        content: [{ type: 'text', text: 'LISTO' }],
        structuredContent: { ok: true, sessionId: '11111111-1111-4111-8111-111111111111' },
      };
    },
  });

  const res1 = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { cwd: root, prompt: 'Prueba' },
    projectRoot: root,
    dataRoot: join(root, 'data'),
    autoResetEnabled: true,
    diagnosticsDir: diagDir,
    resolveCodexBin: () => 'C:\\Stub\\codex.exe',
    createClient: makeMockClient,
    consumeReset: async () => {
      resetCalls += 1;
      return {
        ok: true,
        outcome: 'reset',
        creditId: 'credit-1',
        postSummary: { usedPercent: 0, remainingPercent: 100, windowLabel: 'weekly', resetsAt: null, shouldReset: false },
      };
    },
  });

  assert.equal(res1.exitCode, 0);
  assert.equal(resetCalls, 1);
  assert.equal(dispatchedCalls, 1);
  assert.equal(res1.output.args.cwd, '<project-cwd>');
  assert.equal(existsSync(join(diagDir, 'usage-reset-20261126.json')), true);
  const resetRecord = JSON.parse(readFileSync(join(diagDir, 'usage-reset-20261126.json'), 'utf8'));
  assert.equal(resetRecord.status, 'completed');
  assert.ok(typeof resetRecord.idempotencyKey === 'string' && resetRecord.idempotencyKey.length > 0);
  const logLines = readFileSync(join(diagDir, 'codex-quota-20261126.jsonl'), 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
  assert.deepEqual(logLines.map(l => l.phase), ['pre', 'post-reset', 'post']);

  // Si usage-reset-20261126.json ya existe y remainingPercent <= 1, bloquea sin volver a reiniciar ni despachar
  quotaSeq = 0;
  const resBlocked = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { cwd: root, prompt: 'Segundo intento' },
    projectRoot: root,
    dataRoot: join(root, 'data'),
    autoResetEnabled: true,
    diagnosticsDir: diagDir,
    resolveCodexBin: () => 'C:\\Stub\\codex.exe',
    createClient: makeMockClient,
    consumeReset: async () => {
      resetCalls += 1;
      return { ok: true };
    },
  });
  assert.equal(resBlocked.exitCode, 3);
  assert.equal(resBlocked.output.blocked, true);
  assert.ok(!resBlocked.output.reason.includes(diagDir));
  assert.equal(resetCalls, 1);
  assert.equal(dispatchedCalls, 1);

  // Argumentos inválidos o cwd fuera de raíz fallan antes de tocar consumeReset o usage-reset-20261126.json
  const diagDir2 = join(root, 'diag2');
  let reset2 = 0;
  await assert.rejects(
    runMcpCallCli({
      provider: 'codex',
      toolName: 'codex_ask',
      rawArgs: { cwd: root, prompt: '   ' },
      projectRoot: root,
      dataRoot: join(root, 'data'),
      autoResetEnabled: true,
      diagnosticsDir: diagDir2,
      resolveCodexBin: () => 'C:\\Stub\\codex.exe',
      createClient: makeMockClient,
      consumeReset: async () => {
        reset2 += 1;
        return { ok: true };
      },
    }),
    /prompt es obligatorio/,
  );
  assert.equal(reset2, 0);
  assert.equal(existsSync(join(diagDir2, 'usage-reset-20261126.json')), false);

  // Concurrencia / fallo post-canje mantiene reserva atómica y bloquea segundo intento
  let call2 = 0;
  const resUncertain = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { cwd: root, prompt: 'Prueba incierta' },
    projectRoot: root,
    dataRoot: join(root, 'data'),
    autoResetEnabled: true,
    diagnosticsDir: diagDir2,
    resolveCodexBin: () => 'C:\\Stub\\codex.exe',
    createClient: () => ({
      initialize: async () => {},
      close: async () => {},
      callTool: async () => ({
        structuredContent: { ok: true, usedPercent: 99, remainingPercent: 1, shouldReset: true },
      }),
    }),
    consumeReset: async (_exe, _env, _cwd, opts) => {
      call2 += 1;
      assert.ok(typeof opts?.idempotencyKey === 'string' && opts.idempotencyKey.length > 0);
      throw new Error('fallo tras canje');
    },
  });
  assert.equal(resUncertain.exitCode, 3);
  assert.equal(resUncertain.output.blocked, true);
  assert.equal(call2, 1);
  const uncertainRecord = JSON.parse(readFileSync(join(diagDir2, 'usage-reset-20261126.json'), 'utf8'));
  assert.equal(uncertainRecord.status, 'uncertain');
  assert.ok(typeof uncertainRecord.idempotencyKey === 'string');

  // Reintento sobre diagDir2 sigue bloqueado sin volver a consumir
  const resRetry = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { cwd: root, prompt: 'Reintento' },
    projectRoot: root,
    dataRoot: join(root, 'data'),
    autoResetEnabled: true,
    diagnosticsDir: diagDir2,
    resolveCodexBin: () => 'C:\\Stub\\codex.exe',
    createClient: () => ({
      initialize: async () => {},
      close: async () => {},
      callTool: async () => ({
        structuredContent: { ok: true, usedPercent: 99, remainingPercent: 1, shouldReset: true },
      }),
    }),
    consumeReset: async () => {
      call2 += 1;
      return { ok: true };
    },
  });
  assert.equal(resRetry.exitCode, 3);
  assert.equal(call2, 1);

  // P1-1: null en model, base o sessionId falla antes de consumir el crédito del 1 %
  const diagDir3 = join(root, 'diag3');
  let reset3 = 0;
  for (const [tool, badArgs] of [
    ['codex_ask', { cwd: root, prompt: 'Hola', model: null }],
    ['codex_ask', { cwd: root, prompt: 'Hola', sessionId: null }],
    ['codex_review', { cwd: root, base: null }],
  ]) {
    await assert.rejects(
      runMcpCallCli({
        provider: 'codex',
        toolName: tool,
        rawArgs: badArgs,
        projectRoot: root,
        dataRoot: join(root, 'data'),
        autoResetEnabled: true,
        diagnosticsDir: diagDir3,
        resolveCodexBin: () => 'C:\\Stub\\codex.exe',
        createClient: makeMockClient,
        consumeReset: async () => {
          reset3 += 1;
          return { ok: true };
        },
      }),
      /debe ser texto/,
    );
  }
  assert.equal(reset3, 0);
  assert.equal(existsSync(join(diagDir3, 'usage-reset-20261126.json')), false);

  // P1-2: ordinaryUsageAllowed=false con usedPercent=0 bloquea el despacho
  const blockedOrdinary = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { cwd: root, prompt: 'Hola' },
    projectRoot: root,
    dataRoot: join(root, 'data'),
    autoResetEnabled: true,
    diagnosticsDir: diagDir3,
    resolveCodexBin: () => 'C:\\Stub\\codex.exe',
    createClient: () => ({
      initialize: async () => {},
      close: async () => {},
      callTool: async name => {
        if (name === 'codex_quota') {
          return {
            structuredContent: {
              ok: false,
              usedPercent: 0,
              remainingPercent: 100,
              shouldReset: false,
              ordinaryUsageAllowed: false,
            },
          };
        }
        throw new Error('No debe despachar cuando ordinaryUsageAllowed=false');
      },
    }),
  });
  assert.equal(blockedOrdinary.exitCode, 3);
  assert.equal(blockedOrdinary.output.blocked, true);

  // P1-3: post-turno conserva resultado pero bloquea (exit 3) si tras canje previo la cuota vuelve a <= 1 % o falla post-lectura
  const diagDir4 = join(root, 'diag4');
  let postSeq = 0;
  const resPostDrop = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { cwd: root, prompt: 'Trabajo largo' },
    projectRoot: root,
    dataRoot: join(root, 'data'),
    autoResetEnabled: true,
    diagnosticsDir: diagDir4,
    resolveCodexBin: () => 'C:\\Stub\\codex.exe',
    createClient: () => ({
      initialize: async () => {},
      close: async () => {},
      callTool: async name => {
        if (name === 'codex_quota') {
          postSeq += 1;
          return {
            structuredContent: {
              ok: true,
              usedPercent: 99,
              remainingPercent: 1,
              shouldReset: true,
              ordinaryUsageAllowed: true,
            },
          };
        }
        return {
          content: [{ type: 'text', text: 'TRABAJO_COMPLETO' }],
          structuredContent: { ok: true, answer: 'TRABAJO_COMPLETO' },
        };
      },
    }),
    consumeReset: async () => ({
      ok: true,
      outcome: 'reset',
      creditId: 'c-4',
      ordinaryUsageAllowed: true,
      postSummary: { usedPercent: 0, remainingPercent: 100, shouldReset: false, ordinaryUsageAllowed: true },
    }),
  });
  assert.equal(postSeq, 2);
  assert.equal(resPostDrop.exitCode, 3);
  assert.equal(resPostDrop.output.blocked, true);
  assert.equal(resPostDrop.output.text, 'TRABAJO_COMPLETO');
  assert.equal(resPostDrop.output.args.prompt, '<prompt:13c>');

  // P2: noCredit no deja marcador bloqueante permanente
  const diagDir5 = join(root, 'diag5');
  const resNoCredit = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { cwd: root, prompt: 'Sin credito' },
    projectRoot: root,
    dataRoot: join(root, 'data'),
    autoResetEnabled: true,
    diagnosticsDir: diagDir5,
    resolveCodexBin: () => 'C:\\Stub\\codex.exe',
    createClient: () => ({
      initialize: async () => {},
      close: async () => {},
      callTool: async () => ({
        structuredContent: { ok: true, usedPercent: 99, remainingPercent: 1, shouldReset: true, ordinaryUsageAllowed: true },
      }),
    }),
    consumeReset: async () => ({ ok: false, outcome: 'noCredit' }),
  });
  assert.equal(resNoCredit.exitCode, 3);
  assert.equal(resNoCredit.output.blocked, true);
  assert.equal(existsSync(join(diagDir5, 'usage-reset-20261126.json')), false);

  // R3 P1-2: 100 % usada con ordinaryUsageAllowed=false intenta canje y despacha si se recupera
  const diagDir6 = join(root, 'diag6');
  let reset6 = 0;
  let dispatch6 = 0;
  let seq6 = 0;
  const resExhausted = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { cwd: root, prompt: 'Recuperar al 100%' },
    projectRoot: root,
    dataRoot: join(root, 'data'),
    autoResetEnabled: true,
    diagnosticsDir: diagDir6,
    resolveCodexBin: () => 'C:\\Stub\\codex.exe',
    createClient: () => ({
      initialize: async () => {},
      close: async () => {},
      callTool: async name => {
        if (name === 'codex_quota') {
          seq6 += 1;
          return seq6 === 1
            ? {
                structuredContent: {
                  ok: false,
                  usedPercent: 100,
                  remainingPercent: 0,
                  shouldReset: true,
                  ordinaryUsageAllowed: false,
                },
              }
            : {
                structuredContent: {
                  ok: true,
                  usedPercent: 1,
                  remainingPercent: 99,
                  shouldReset: false,
                  ordinaryUsageAllowed: true,
                },
              };
        }
        dispatch6 += 1;
        return {
          content: [{ type: 'text', text: 'RECUPERADO' }],
          structuredContent: { ok: true, answer: 'RECUPERADO' },
        };
      },
    }),
    consumeReset: async () => {
      reset6 += 1;
      return {
        ok: true,
        outcome: 'reset',
        creditId: 'c-100',
        ordinaryUsageAllowed: true,
        postSummary: { usedPercent: 0, remainingPercent: 100, shouldReset: false, ordinaryUsageAllowed: true },
      };
    },
  });
  assert.equal(reset6, 1);
  assert.equal(dispatch6, 1);
  assert.equal(resExhausted.exitCode, 0);
  assert.equal(resExhausted.output.text, 'RECUPERADO');

  // R3 P1-3: corte de transporte durante callTool no oculta postGuard bloqueado (devuelve exit 3 + blocked)
  const diagDir7 = join(root, 'diag7');
  let seq7 = 0;
  const resTransportCut = await runMcpCallCli({
    provider: 'codex',
    toolName: 'codex_ask',
    rawArgs: { cwd: root, prompt: 'Corte de transporte' },
    projectRoot: root,
    dataRoot: join(root, 'data'),
    autoResetEnabled: true,
    diagnosticsDir: diagDir7,
    resolveCodexBin: () => 'C:\\Stub\\codex.exe',
    createClient: () => ({
      initialize: async () => {},
      close: async () => {},
      callTool: async name => {
        if (name === 'codex_quota') {
          seq7 += 1;
          if (seq7 === 1) {
            return {
              structuredContent: { ok: true, usedPercent: 10, remainingPercent: 90, shouldReset: false, ordinaryUsageAllowed: true },
            };
          }
          throw new Error('pipe cerrado');
        }
        throw new Error('transporte interrumpido');
      },
    }),
  });
  assert.equal(resTransportCut.exitCode, 3);
  assert.equal(resTransportCut.output.blocked, true);
  assert.match(resTransportCut.output.error, /transporte interrumpido/);

  // R3 P1-1: consumeCodexUsageReset nunca llama a consume si preLimits no confirma shouldReset (usedPercent null o > 1 % con ordinaryUsageAllowed=false)
  let consumeRpcCalled = 0;
  const fakeAppServer = rateLimitsPayload => () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 777;
    child.kill = () => true;
    let inBuf = '';
    child.stdin.setEncoding('utf8').on('data', chunk => {
      inBuf += chunk;
      const lines = inBuf.split('\n');
      inBuf = lines.pop() ?? '';
      for (const raw of lines) {
        if (!raw.trim()) continue;
        const msg = JSON.parse(raw);
        if (msg.method === 'initialize') {
          child.stdout.write(`${JSON.stringify({ id: msg.id, result: {} })}\n`);
        } else if (msg.method === 'account/rateLimits/read') {
          child.stdout.write(`${JSON.stringify({ id: msg.id, result: rateLimitsPayload })}\n`);
        } else if (msg.method === 'account/rateLimitResetCredit/consume') {
          consumeRpcCalled += 1;
          child.stdout.write(`${JSON.stringify({ id: msg.id, result: { outcome: 'reset' } })}\n`);
        }
      }
    });
    return child;
  };
  const unreadable = await consumeCodexUsageReset('codex.exe', {}, root, {
    spawnProcess: fakeAppServer({ ordinaryUsageAllowed: false, rateLimits: {} }),
  });
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.outcome, 'unreadableQuota');
  const notEligible = await consumeCodexUsageReset('codex.exe', {}, root, {
    spawnProcess: fakeAppServer({
      ordinaryUsageAllowed: false,
      rateLimits: { primary: { usedPercent: 50, windowDurationMins: 10080 } },
    }),
  });
  assert.equal(notEligible.ok, false);
  assert.equal(notEligible.outcome, 'notEligibleForReset');
  assert.equal(consumeRpcCalled, 0);
});
