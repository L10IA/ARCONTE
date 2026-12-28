import { testPolicy } from './mcp-test-policy.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  buildClaudeCliArgs,
  collectProjectInstructions,
  createClaudeCodeMcpServer,
  redactProjectInstructions,
  renderProjectInstructions,
} from '../../packages/mcp-bridges/src/claude-code-mcp-server.mjs';
import {
  CODEX_DELEGATED_DISABLED_FEATURES,
  CODEX_EXEC_ISOLATION_ARGS,
  CODEX_WORKSPACE_WRITE_SANDBOX_OVERRIDES,
  codexWorkspaceIsolationArgs,
  createCodexMcpServer,
  defaultListCodexMcpServers,
  parseEnabledCodexMcpServers,
} from '../../packages/mcp-bridges/src/codex-mcp-server.mjs';
import { assertWritableCwdOutsideGit } from '../../packages/mcp-bridges/src/bridge-policy.mjs';

const SESSION = '12345678-1111-4111-8111-123456789abc';

function call(server, name, args) {
  return server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
}

function workspace(t) {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-p2-puentes-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const cwd = join(base, 'repo');
  mkdirSync(join(cwd, '.git'), { recursive: true });
  return { base, cwd };
}

const under = (base, path) => path === base || path.startsWith(base + sep);

function claudeServer(cwd, onExecution) {
  const runs = [];
  const server = createClaudeCodeMcpServer({
    policy: testPolicy(cwd),
    executable: 'claude.exe',
    runProcess: async params => {
      runs.push(params);
      if (params.args.includes('auth')) return { exitCode: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' };
      await onExecution?.(params);
      return { exitCode: 0, stdout: JSON.stringify({ type: 'result', session_id: SESSION, result: 'listo' }), stderr: '', durationMs: 1 };
    },
  });
  return { server, runs };
}

test('Claude ignora los ajustes y los MCP del proyecto en los tres modos, también en edit', async t => {
  const w = workspace(t);
  const { server, runs } = claudeServer(w.cwd);
  for (const mode of ['read-only', 'plan', 'edit']) {
    const response = await call(server, 'claude_ask', { cwd: w.cwd, prompt: 'Trabaja', mode });
    assert.equal(response.result.structuredContent.ok, true, mode);
    for (const run of runs.slice(-2)) {
      assert.equal(run.args[run.args.indexOf('--setting-sources') + 1], 'user', `${mode}: ${run.args.join(' ')}`);
      assert.ok(run.args.includes('--strict-mcp-config'), mode);
      // Configuración MCP vacía y explícita, con «=» para que la opción variádica no se trague nada.
      assert.deepEqual(run.args.filter(arg => arg.startsWith('--mcp-config')), ['--mcp-config={"mcpServers":{}}'], mode);
    }
  }
  const edit = runs.at(-1).args;
  assert.equal(edit[edit.indexOf('--permission-mode') + 1], 'acceptEdits');
  const denied = edit[edit.indexOf('--disallowedTools') + 1].split(',');
  for (const path of ['.git', '.claude', '.github', '.husky']) {
    assert.ok(denied.includes(`Edit(//**/${path})`));
    assert.ok(denied.includes(`Edit(//**/${path}/**)`));
  }
});

test('Claude pasa los CLAUDE.md por archivo, de la raíz autorizada al directorio de trabajo, y lo borra al terminar', async t => {
  const w = workspace(t);
  writeFileSync(join(w.base, 'CLAUDE.md'), 'MARCA-FUERA');
  writeFileSync(join(w.cwd, 'CLAUDE.md'), '﻿MARCA-PROYECTO');
  mkdirSync(join(w.cwd, '.claude'));
  writeFileSync(join(w.cwd, '.claude', 'CLAUDE.md'), 'MARCA-OCULTA');
  writeFileSync(join(w.cwd, 'CLAUDE.local.md'), 'MARCA-LOCAL');
  const sub = join(w.cwd, 'sub');
  mkdirSync(join(sub, 'CLAUDE.md'), { recursive: true }); // Directorio, no archivo: se omite.

  let seen = null;
  const { server } = claudeServer(w.cwd, ({ args, cwd }) => {
    const path = args[args.indexOf('--append-system-prompt-file') + 1];
    assert.ok(args.includes('--append-system-prompt-file'));
    seen = { path, cwd, exists: existsSync(path), text: readFileSync(path, 'utf8') };
  });
  const response = await call(server, 'claude_ask', { cwd: sub, prompt: 'Edita', mode: 'edit' });
  assert.equal(response.result.structuredContent.ok, true);
  assert.equal(seen.exists, true);
  assert.equal(seen.cwd, sub);
  assert.ok(!under(w.cwd, seen.path), 'El archivo de instrucciones vive fuera del proyecto');
  assert.equal(existsSync(seen.path), false, 'Se borra al terminar');
  const order = ['MARCA-PROYECTO', 'MARCA-OCULTA', 'MARCA-LOCAL'].map(mark => seen.text.indexOf(mark));
  assert.ok(order.every(index => index >= 0), seen.text);
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'De la raíz autorizada al cwd');
  assert.ok(!seen.text.includes('MARCA-FUERA'), 'No se lee por encima de la raíz autorizada');
  assert.ok(!seen.text.includes('﻿'));
  assert.match(seen.text, new RegExp(`${redactProjectInstructions(join(sub, 'CLAUDE.md')).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} \\(not-plain\\)`));

  // También se borra si la ejecución falla.
  let failedPath = null;
  const failing = createClaudeCodeMcpServer({
    policy: testPolicy(w.cwd),
    executable: 'claude.exe',
    runProcess: async ({ args }) => {
      if (args.includes('auth')) return { exitCode: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' };
      failedPath = args[args.indexOf('--append-system-prompt-file') + 1];
      throw new Error('fallo simulado');
    },
  });
  const failed = await call(failing, 'claude_ask', { cwd: w.cwd, prompt: 'Edita', mode: 'edit' });
  assert.ok(failed.result?.isError || failed.error);
  assert.ok(failedPath);
  assert.equal(existsSync(failedPath), false);
});

test('collectProjectInstructions aplica topes por archivo y en total, y la vista nombra lo omitido', t => {
  const w = workspace(t);
  writeFileSync(join(w.cwd, 'CLAUDE.md'), 'a'.repeat(50));
  mkdirSync(join(w.cwd, '.claude'));
  writeFileSync(join(w.cwd, '.claude', 'CLAUDE.md'), 'b'.repeat(50));
  const mine = result => ({
    sections: result.sections.filter(item => under(w.base, item.path)),
    skipped: result.skipped.filter(item => under(w.base, item.path)),
  });

  const small = mine(collectProjectInstructions(w.cwd, { maxFileBytes: 40 }));
  assert.deepEqual(small.sections, []);
  assert.deepEqual(small.skipped.map(item => item.reason), ['too-large', 'too-large']);

  const total = mine(collectProjectInstructions(w.cwd, { maxFileBytes: 100, maxTotalBytes: 70 }));
  assert.deepEqual(total.sections.map(item => item.text), ['a'.repeat(50)]);
  assert.deepEqual(total.skipped, [{ path: join(w.cwd, '.claude', 'CLAUDE.md'), reason: 'total-limit' }]);

  const rendered = renderProjectInstructions(total);
  assert.match(rendered, /a{50}/);
  assert.match(rendered, /total-limit/);
  assert.equal(renderProjectInstructions({ sections: [], skipped: [] }), '');
});

test('collectProjectInstructions rechaza hardlinks y directorios .claude enlazados (junction/symlink), y limpia temporal tras timeout', async t => {
  const w = workspace(t);
  const external = join(w.base, 'externo');
  mkdirSync(external);
  const linkedTarget = join(w.base, 'objetivo-hardlink.md');
  writeFileSync(linkedTarget, 'SECRETO-HARDLINK');
  linkSync(linkedTarget, join(w.cwd, 'CLAUDE.md'));
  writeFileSync(join(external, 'CLAUDE.md'), 'SECRETO-JUNCTION');
  symlinkSync(external, join(w.cwd, '.claude'), process.platform === 'win32' ? 'junction' : 'dir');

  const collected = collectProjectInstructions(w.cwd);
  const ownSections = collected.sections.filter(item => under(w.base, item.path));
  const ownSkipped = collected.skipped.filter(item => under(w.base, item.path));
  assert.deepEqual(ownSections, []);
  assert.deepEqual(
    ownSkipped.map(item => [item.path, item.reason]),
    [
      [join(w.cwd, 'CLAUDE.md'), 'not-plain'],
      [join(w.cwd, '.claude', 'CLAUDE.md'), 'not-plain'],
    ],
  );
  const rendered = renderProjectInstructions({ sections: ownSections, skipped: ownSkipped });
  assert.equal(rendered.includes('SECRETO-HARDLINK'), false);
  assert.equal(rendered.includes('SECRETO-JUNCTION'), false);

  // Limpieza garantizada de --append-system-prompt-file cuando runProcess devuelve timedOut: true.
  let timedOutPath = null;
  writeFileSync(join(w.base, 'CLAUDE.md'), 'INSTRUCCION-SEGURA');
  const timedOutServer = createClaudeCodeMcpServer({
    policy: testPolicy(w.cwd),
    executable: 'claude.exe',
    runProcess: async ({ args }) => {
      if (args.includes('auth')) return { exitCode: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' };
      timedOutPath = args[args.indexOf('--append-system-prompt-file') + 1];
      assert.equal(existsSync(timedOutPath), true);
      return { timedOut: true, exitCode: null, stdout: '', stderr: '', durationMs: 5000 };
    },
  });
  const timeoutRes = await call(timedOutServer, 'claude_ask', { cwd: w.cwd, prompt: 'Edita', mode: 'edit' });
  assert.ok(timeoutRes.result?.isError || timeoutRes.error);
  assert.ok(timedOutPath);
  assert.equal(existsSync(timedOutPath), false, 'el temporal se borra incluso cuando hay timeout');
});

function codexServer(cwd, { list, spawnProcess, onExec } = {}) {
  const execs = [];
  const server = createCodexMcpServer({
    policy: testPolicy(cwd),
    executable: 'codex.exe',
    ...(list ? { listCodexMcpServers: list } : {}),
    ...(spawnProcess ? { spawnProcess } : {}),
    probeCodex: async () => ({ account: { type: 'chatgpt' }, modelList: {} }),
    runCodexExec: async params => {
      execs.push(params);
      onExec?.(params);
      return { exitCode: 0, stdout: JSON.stringify({ type: 'thread.started', thread_id: SESSION }), outputFileText: 'ok' };
    },
  });
  return { server, execs };
}

test('Codex no ejecuta en workspace-write si un MCP sigue activo, si un nombre no se puede apagar o si la lista falla', async t => {
  const w = workspace(t);
  const write = server => call(server, 'codex_ask', { cwd: w.cwd, prompt: 'Editar', sandbox: 'workspace-write' });

  const stubborn = codexServer(w.cwd, { list: async () => ['administrado'] });
  const kept = await write(stubborn.server);
  assert.equal(kept.result.isError, true);
  assert.match(kept.result.content[0].text, /MCP activos/);
  assert.equal(stubborn.execs.length, 0);

  const odd = codexServer(w.cwd, { list: async () => ['nombre raro.x'] });
  assert.equal((await write(odd.server)).result.isError, true);
  assert.equal(odd.execs.length, 0);

  const broken = codexServer(w.cwd, { list: async () => { throw new Error('sin lista'); } });
  assert.equal((await write(broken.server)).result.isError, true);
  assert.equal(broken.execs.length, 0);

  let listed = 0;
  const reader = codexServer(w.cwd, { list: async () => { listed++; return ['xerj']; } });
  const read = await call(reader.server, 'codex_ask', { cwd: w.cwd, prompt: 'Leer' });
  assert.equal(read.result.structuredContent.ok, true);
  assert.equal(listed, 0, 'read-only ignora la configuración del usuario y no necesita listar');
  assert.ok(reader.execs[0].args.includes('--ignore-user-config'));
});

test('los MCP de plugins no se anulan por nombre: la primera lista ya lleva los plugins apagados', async t => {
  // Codex rechaza la configuración entera si se anula por nombre un MCP que aporta un plugin
  // (visto en vivo con codex-cli 0.163.0: «invalid transport in mcp_servers.<plugin>»).
  const w = workspace(t);
  const lists = [];
  const pluginsOff = args => args.some((arg, index) => arg === 'plugins' && args[index - 1] === '--disable');
  const { server, execs } = codexServer(w.cwd, {
    list: async (_exe, _env, _cwd, extraArgs) => {
      lists.push(extraArgs);
      if (extraArgs.includes('mcp_servers.de-plugin.enabled=false')) throw new Error('invalid transport in mcp_servers.de-plugin');
      const servers = pluginsOff(extraArgs) ? ['de-config'] : ['de-config', 'de-plugin'];
      return servers.filter(name => !extraArgs.includes(`mcp_servers.${name}.enabled=false`));
    },
  });
  const response = await call(server, 'codex_ask', { cwd: w.cwd, prompt: 'Editar', sandbox: 'workspace-write' });
  assert.equal(response.result.structuredContent.ok, true, JSON.stringify(response.result));
  assert.ok(pluginsOff(lists[0]));
  assert.ok(execs[0].args.includes('mcp_servers.de-config.enabled=false'));
  assert.ok(!execs[0].args.some(arg => arg.includes('de-plugin')));
});

test('parseEnabledCodexMcpServers solo lee nombre y estado, y el aislamiento rechaza nombres que no se pueden apagar', () => {
  const secretLike = ['sk', 'dummy', 'no', 'real'].join('-');
  const listing = JSON.stringify([
    { name: 'activo', enabled: true, transport: { type: 'stdio', env: { TOKEN: secretLike } } },
    { name: 'apagado', enabled: false },
    { name: 'sin-estado' },
  ]);
  assert.deepEqual(parseEnabledCodexMcpServers(listing), ['activo', 'sin-estado']);
  assert.deepEqual(parseEnabledCodexMcpServers('[]'), []);
  for (const bad of ['', 'no es json', '{"name":"x"}', '[{"enabled":true}]', '[null]']) {
    assert.throws(() => parseEnabledCodexMcpServers(bad), /codex mcp list/, bad);
  }

  const disables = CODEX_DELEGATED_DISABLED_FEATURES.flatMap(feature => ['--disable', feature]);
  const sandbox = CODEX_WORKSPACE_WRITE_SANDBOX_OVERRIDES.flatMap(override => ['-c', override]);
  assert.deepEqual(codexWorkspaceIsolationArgs([]), ['-c', 'notify=[]', ...sandbox, ...disables]);
  assert.deepEqual(codexWorkspaceIsolationArgs(['a_b-1']), ['-c', 'mcp_servers.a_b-1.enabled=false', '-c', 'notify=[]', ...sandbox, ...disables]);
  for (const bad of ['', 'a.b', 'a b', 'x'.repeat(65), 'a"b', 'a]b', 7]) {
    assert.throws(() => codexWorkspaceIsolationArgs([bad]), /no se puede desactivar/, String(bad));
  }
  for (const feature of ['hooks', 'plugin_hooks', 'plugins', 'apps', 'browser_use', 'computer_use', 'in_app_browser', 'skill_search']) {
    assert.ok(CODEX_DELEGATED_DISABLED_FEATURES.includes(feature), feature);
  }
});

test('la lista de MCP por defecto llama a codex -C cwd … mcp list --json y falla cerrado', async t => {
  const w = workspace(t);
  const fakeChild = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 4321;
    child.kill = () => true;
    return child;
  };
  const scenario = (reply) => {
    const spawns = [];
    const spawnProcess = (exe, args, options) => {
      spawns.push({ exe, args, options });
      const child = fakeChild();
      process.nextTick(() => {
        const { stdout, code } = reply(args, spawns.length);
        if (stdout) child.stdout.write(stdout);
        child.stdout.end();
        child.emit('close', code);
      });
      return child;
    };
    return { spawns, ...codexServer(w.cwd, { spawnProcess }) };
  };
  const write = server => call(server, 'codex_ask', { cwd: w.cwd, prompt: 'Editar', sandbox: 'workspace-write' });

  const ok = scenario(args => ({
    code: 0,
    stdout: JSON.stringify([{ name: 'xerj', enabled: !args.includes('mcp_servers.xerj.enabled=false') }]),
  }));
  const done = await write(ok.server);
  assert.equal(done.result.structuredContent.ok, true, JSON.stringify(done.result));
  const isolation = codexWorkspaceIsolationArgs(['xerj']);
  assert.deepEqual(ok.spawns.map(item => item.args), [
    ['-C', w.cwd, ...codexWorkspaceIsolationArgs([]), 'mcp', 'list', '--json'],
    ['-C', w.cwd, ...isolation, 'mcp', 'list', '--json'],
  ]);
  assert.equal(ok.spawns[0].options.cwd, w.cwd);
  assert.equal(ok.execs.length, 1);
  assert.ok(ok.execs[0].args.includes('mcp_servers.xerj.enabled=false'));
  assert.ok(!ok.execs[0].args.includes('--ignore-user-config'));

  const failedExit = scenario(() => ({ code: 1, stdout: '[]' }));
  assert.equal((await write(failedExit.server)).result.isError, true);
  assert.equal(failedExit.execs.length, 0);

  const garbage = scenario(() => ({ code: 0, stdout: 'Error: no config' }));
  assert.equal((await write(garbage.server)).result.isError, true);
  assert.equal(garbage.execs.length, 0);
});

test('Codex fija el perfil workspace-write y no carga reglas .rules en ningún modo (P1 de la revisión independiente)', async t => {
  // Valores literales: un .codex/config.toml de un proyecto de confianza ampliaba writable_roots y una
  // regla `allow` del proyecto sacaba el comando del sandbox (ambos reproducidos en vivo con 0.163.0).
  assert.deepEqual([...CODEX_WORKSPACE_WRITE_SANDBOX_OVERRIDES], [
    'sandbox_workspace_write.writable_roots=[]',
    'sandbox_workspace_write.exclude_slash_tmp=true',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    'sandbox_workspace_write.network_access=false',
  ]);
  assert.deepEqual([...CODEX_EXEC_ISOLATION_ARGS], ['--ignore-rules']);

  const w = workspace(t);
  const lists = [];
  const { server, execs } = codexServer(w.cwd, { list: async (_exe, _env, _cwd, extraArgs) => { lists.push(extraArgs); return []; } });
  const write = await call(server, 'codex_ask', { cwd: w.cwd, prompt: 'Editar', sandbox: 'workspace-write' });
  assert.equal(write.result.structuredContent.ok, true, JSON.stringify(write.result));
  const writeArgs = execs[0].args;
  for (const override of CODEX_WORKSPACE_WRITE_SANDBOX_OVERRIDES) {
    assert.equal(writeArgs[writeArgs.indexOf(override) - 1], '-c', override);
  }
  assert.ok(writeArgs.includes('--ignore-rules'));
  assert.ok(lists.every(extraArgs => !extraArgs.includes('--ignore-rules')), '`mcp list` no admite --ignore-rules');
  assert.ok(lists.every(extraArgs => extraArgs.includes('sandbox_workspace_write.writable_roots=[]')));

  const read = await call(server, 'codex_ask', { cwd: w.cwd, prompt: 'Leer' });
  assert.equal(read.result.structuredContent.ok, true);
  assert.ok(execs[1].args.includes('--ignore-rules'));
  assert.ok(execs[1].args.includes('--ignore-user-config'));
  assert.ok(execs[1].args.indexOf('--ignore-rules') < execs[1].args.indexOf('-'));
});

test('ningún puente escribe con el cwd dentro de .git; en solo lectura sí se permite', async t => {
  for (const ok of ['C:\\repo', 'C:\\repo\\.github', 'C:\\repo\\x.git', 'C:\\repo\\.gitignore', '/repo/.github/workflows']) {
    assert.equal(assertWritableCwdOutsideGit(ok), ok);
  }
  for (const bad of ['C:\\repo\\.git', 'C:\\repo\\.git\\hooks', 'C:\\repo\\.GIT', '/repo/.git/hooks', 'C:/repo/.Git/x', 7]) {
    assert.throws(() => assertWritableCwdOutsideGit(bad), /dentro de \.git/, String(bad));
  }

  const w = workspace(t);
  const hooks = join(w.cwd, '.git', 'hooks');
  mkdirSync(hooks);

  const codex = codexServer(w.cwd, { list: async () => [] });
  for (const cwd of [join(w.cwd, '.git'), hooks]) {
    const response = await call(codex.server, 'codex_ask', { cwd, prompt: 'Editar', sandbox: 'workspace-write' });
    assert.equal(response.result.isError, true, cwd);
    assert.match(response.result.content[0].text, /dentro de \.git/);
  }
  assert.equal(codex.execs.length, 0);
  const codexRead = await call(codex.server, 'codex_ask', { cwd: hooks, prompt: 'Leer' });
  assert.equal(codexRead.result.structuredContent.ok, true);

  const { server, runs } = claudeServer(w.cwd);
  const edit = await call(server, 'claude_ask', { cwd: hooks, prompt: 'Edita', mode: 'edit' });
  assert.equal(edit.result.isError, true);
  assert.match(edit.result.content[0].text, /dentro de \.git/);
  assert.ok(runs.every(run => !run.args.includes('-p')), 'No se lanzó ninguna sesión de Claude');
  const readOnly = await call(server, 'claude_ask', { cwd: hooks, prompt: 'Lee', mode: 'read-only' });
  assert.equal(readOnly.result.structuredContent.ok, true);
});

test('los CLAUDE.md llegan al modelo sin rutas del perfil, correos ni líneas con aspecto de secreto', async t => {
  const profile = ['C:', 'Users', 'alguien'].join('\\');
  const mail = ['persona', 'ejemplo.com'].join('@');
  const token = 'gh' + 'p_' + 'x'.repeat(24);
  const pem = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
  assert.equal(redactProjectInstructions(`Buzón en ${profile}\\buzon\\README.md`), 'Buzón en %USERPROFILE%\\buzon\\README.md');
  assert.equal(redactProjectInstructions('c:/users/Alguien/x'), '%USERPROFILE%/x');
  assert.equal(redactProjectInstructions('/home/alguien/x y /Users/otra/y'), '~/x y ~/y');
  assert.equal(redactProjectInstructions(`Escribe a ${mail}.`), 'Escribe a [correo omitido].');
  assert.equal(redactProjectInstructions(`uno\r\ntoken: ${token}\r\ntres\n${pem}`), 'uno\n[línea omitida por privacidad]\ntres\n[línea omitida por privacidad]');
  assert.equal(redactProjectInstructions('Texto normal: sin datos.'), 'Texto normal: sin datos.');

  const w = workspace(t);
  writeFileSync(join(w.cwd, 'CLAUDE.md'), [
    'MARCA-VISIBLE', `Ruta ${profile}\\proyecto`, `Contacto ${mail}`, `password=${'y'.repeat(12)}`, 'MARCA-FINAL',
  ].join('\n'));
  let text = null;
  const { server } = claudeServer(w.cwd, ({ args }) => {
    text = readFileSync(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8');
  });
  const response = await call(server, 'claude_ask', { cwd: w.cwd, prompt: 'Edita', mode: 'edit' });
  assert.equal(response.result.structuredContent.ok, true);
  for (const visible of ['MARCA-VISIBLE', '%USERPROFILE%\\proyecto', '[correo omitido]', '[línea omitida por privacidad]', 'MARCA-FINAL']) {
    assert.ok(text.includes(visible), visible);
  }
  for (const hidden of [profile, mail, 'y'.repeat(12)]) assert.equal(text.includes(hidden), false, hidden);
  assert.equal(/[A-Za-z]:[\\/]+Users[\\/]/i.test(text), false, 'Ni siquiera las rutas de los encabezados delatan el perfil');
});

test('Claude usa --mcp-config con «=» también al comprobar la sesión, y no deja la opción variádica abierta', async t => {
  const w = workspace(t);
  const { server, runs } = claudeServer(w.cwd);
  await call(server, 'claude_ask', { cwd: w.cwd, prompt: 'Lee', mode: 'read-only' });
  const auth = runs.find(run => run.args.includes('auth'));
  assert.ok(auth);
  assert.ok(auth.args.indexOf('--mcp-config={"mcpServers":{}}') < auth.args.indexOf('auth'));
  for (const mode of ['read-only', 'plan', 'edit']) {
    const args = buildClaudeCliArgs({ model: 'haiku', mode });
    assert.equal(args.includes('--mcp-config'), false, mode);
    assert.equal(args.filter(arg => arg === '--mcp-config={"mcpServers":{}}').length, 1, mode);
  }
});

test('la lista de MCP termina el árbol del proceso si se agota el tiempo o la salida supera 4 MiB, y no si ya terminó', { timeout: 15_000 }, async () => {
  const fakeChild = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 9876;
    child.exitCode = null;
    child.signalCode = null;
    return child;
  };
  const run = (behave, timeoutMs = 1000) => {
    const terminated = [];
    const child = fakeChild();
    const promise = defaultListCodexMcpServers('codex.exe', {}, 'C:\\repo', ['-c', 'notify=[]'], {
      spawnProcess: () => { process.nextTick(() => behave(child)); return child; },
      terminate: async target => { terminated.push(target); return true; },
      timeoutMs,
    });
    return { promise, terminated, child };
  };
  const settle = () => new Promise(resolveSettle => setTimeout(resolveSettle, 20));

  const hung = run(() => {}, 30);
  await assert.rejects(hung.promise, /Tiempo agotado/);
  await settle();
  assert.deepEqual(hung.terminated, [hung.child]);

  const huge = run(child => { child.stdout.write(Buffer.alloc(4 * 1024 * 1024 + 1, 0x20)); });
  await assert.rejects(huge.promise, /demasiado grande/);
  await settle();
  assert.deepEqual(huge.terminated, [huge.child]);

  const failed = run(child => { child.exitCode = 1; child.emit('close', 1); });
  await assert.rejects(failed.promise, /terminó con error/);
  await settle();
  assert.deepEqual(failed.terminated, [], 'Un proceso que ya terminó no se mata: su PID podría reutilizarse');

  const ok = run(child => { child.stdout.write('[{"name":"a","enabled":true}]'); child.exitCode = 0; child.emit('close', 0); });
  assert.deepEqual(await ok.promise, ['a']);
  await settle();
  assert.deepEqual(ok.terminated, []);

  // El rechazo espera a que el árbol termine (o a que la terminación falle): nadie sigue adelante
  // mientras el listado continúa vivo.
  for (const outcome of ['resuelve', 'falla']) {
    let terminateFinished = false;
    const slow = defaultListCodexMcpServers('codex.exe', {}, 'C:\\repo', [], {
      spawnProcess: () => fakeChild(),
      terminate: () => new Promise((resolveTerminate, rejectTerminate) => setTimeout(() => {
        terminateFinished = true;
        if (outcome === 'resuelve') resolveTerminate(false);
        else rejectTerminate(new Error('taskkill falló'));
      }, 60)),
      timeoutMs: 20,
    });
    await assert.rejects(slow, /Tiempo agotado/);
    assert.equal(terminateFinished, true, `El rechazo llegó antes de terminar el proceso (${outcome})`);
  }
});

test('un bloque PEM se omite entero y los perfiles con espacios no dejan trozos del nombre (P1 y P2 de la revisión de Codex)', () => {
  const body = Array.from({ length: 3 }, (_, i) => String.fromCharCode(65 + i).repeat(64));
  const begin = ['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' ');
  const end = ['-----END', 'RSA PRIVATE', 'KEY-----'].join(' ');
  const omitted = '[línea omitida por privacidad]';

  const complete = redactProjectInstructions(['antes', begin, ...body, end, 'después'].join('\r\n'));
  assert.deepEqual(complete.split('\n'), ['antes', omitted, omitted, omitted, omitted, omitted, 'después']);
  for (const line of body) assert.equal(complete.includes(line), false);

  const unterminated = redactProjectInstructions(['antes', begin, ...body, 'sigue'].join('\n'));
  assert.deepEqual(unterminated.split('\n'), ['antes', omitted, omitted, omitted, omitted, omitted], 'Sin cierre se omite hasta el final');

  const inline = redactProjectInstructions([`clave ${begin} ${body[0]} ${end}`, 'después'].join('\n'));
  assert.deepEqual(inline.split('\n'), [omitted, 'después'], 'Un bloque de una sola línea no abre un bloque que se trague el resto');

  assert.equal(redactProjectInstructions(`  ${body[1]}==  `), omitted, 'Un cuerpo de clave pegado sin cabecera');
  assert.equal(redactProjectInstructions('a'.repeat(63)), 'a'.repeat(63), 'Las líneas cortas no se tocan');

  const windows = ['C:', 'Users', 'Nombre Apellido', 'proyecto'].join('\\');
  assert.equal(redactProjectInstructions(`Ruta ${windows}`), 'Ruta %USERPROFILE%\\proyecto');
  assert.equal(redactProjectInstructions('Ruta /home/Nombre Apellido/proyecto'), 'Ruta ~/proyecto');
  assert.equal(redactProjectInstructions('Ruta /Users/Nombre Apellido/proyecto'), 'Ruta ~/proyecto');
  // Revisión de 48675cf: varios marcadores en una línea (certificado y clave unidos sin salto) y
  // marcadores en minúsculas; manda el último marcador de la línea.
  const certEnd = ['-----END', 'CERTIFICATE-----'].join(' ');
  const shortTail = 'TUFSQ0FET1JGSU5BTA==';
  for (const opener of [`${certEnd}${begin}`, `${begin} ${body[0]} ${end}${begin}`, begin.toLowerCase()]) {
    const joined = redactProjectInstructions(['antes', opener, shortTail, end, 'después'].join('\n'));
    assert.deepEqual(joined.split('\n'), ['antes', omitted, omitted, omitted, 'después'], opener.slice(0, 30));
  }
  // Las rutas de macOS y Linux deben empezar ahí: una ruta de API o una carpeta del proyecto no se tocan.
  // Una ruta de API no se trunca en silencio: o queda igual o el detector común omite la línea con aviso.
  const api = 'GET /api/users/{id} devuelve el usuario completo';
  assert.ok([api, omitted].includes(redactProjectInstructions(api)), redactProjectInstructions(api));
  assert.equal(redactProjectInstructions('src/home/ contiene la portada'), 'src/home/ contiene la portada');
  const relative = 'Ver ./home/x';
  assert.ok([relative, omitted].includes(redactProjectInstructions(relative)), redactProjectInstructions(relative));
  // Un apóstrofo en el nombre no deja el apellido.
  assert.equal(redactProjectInstructions(`Ruta ${['C:', 'Users', "Sean O'Brien", 'x'].join('\\')}`), 'Ruta %USERPROFILE%\\x');
  assert.equal(redactProjectInstructions("Ruta /home/Sean O'Brien/x"), 'Ruta ~/x');
  // Sin separador detrás, se corta hasta la comilla o el final: se pierde texto antes que dejar el nombre.
  const quoted = redactProjectInstructions(`«${['C:', 'Users', 'Nombre Apellido'].join('\\')}» fin`);
  assert.ok(quoted.startsWith('«%USERPROFILE%'));
  assert.equal(/Nombre|Apellido/.test(quoted), false);
});
