import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { testPolicy } from './mcp-test-policy.mjs';
import { createAntigravityMcpServer } from '../../packages/mcp-bridges/src/antigravity-mcp-server.mjs';
import { containsPrivateData, createMcpStdioServer, PRIVACY_MESSAGE, PRIVACY_WITHHELD_MESSAGE } from '../../packages/mcp-bridges/src/mcp-stdio.mjs';
import { createWorkersMcpServer, extractDraftForFile } from '../../packages/mcp-bridges/src/workers-mcp-server.mjs';

// Ningún caso lanza un CLI real: los procesos y el proveedor HTTP son dobles locales.

const rpc = (name, args = {}) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const call = async (server, name, args = {}) => (await server.handleMessage(rpc(name, args))).result;

test('B-01: el bloqueo posterior a la ejecución se distingue del bloqueo previo y no filtra el contenido', async () => {
  const mail = ['persona', 'ejemplo.invalid'].join('@');
  let runs = 0;
  const server = createMcpStdioServer({ name: 'prueba', version: '1', tools: [
    { name: 'escribe', handler: async () => { runs++; return { text: 'Archivo editado; aviso a ' + mail }; } },
    { name: 'estructurada', handler: async () => { runs++; return { structuredContent: { ok: true, contacto: mail } }; } },
    { name: 'limpia', handler: async () => { runs++; return { text: 'sin datos' }; } },
  ] });

  assert.notEqual(PRIVACY_WITHHELD_MESSAGE, PRIVACY_MESSAGE);
  assert.equal(containsPrivateData(PRIVACY_WITHHELD_MESSAGE), false, 'el aviso debe superar el propio filtro');
  assert.match(PRIVACY_WITHHELD_MESSAGE, /SÍ se ejecutó/);
  assert.match(PRIVACY_WITHHELD_MESSAGE, /modificado archivos/);
  assert.match(PRIVACY_WITHHELD_MESSAGE, /retuvo la respuesta/);
  assert.match(PRIVACY_WITHHELD_MESSAGE, /No la reintentes a ciegas/);

  for (const name of ['escribe', 'estructurada']) {
    const before = runs;
    const after = await call(server, name);
    assert.equal(runs, before + 1, 'la herramienta sí corrió');
    assert.equal(after.isError, true);
    assert.equal(after.content[0].text, PRIVACY_WITHHELD_MESSAGE);
    assert.equal(after.structuredContent, undefined);
    assert.ok(!JSON.stringify(after).includes(mail), 'el contenido retenido no sale del puente');
  }

  const before = runs;
  const blocked = await call(server, 'limpia', { nota: 'escribe a ' + mail });
  assert.equal(runs, before, 'con entrada privada la herramienta no llega a ejecutarse');
  assert.equal(blocked.isError, true);
  assert.equal(blocked.content[0].text, PRIVACY_MESSAGE);

  const clean = await call(server, 'limpia');
  assert.equal(clean.isError, undefined);
  assert.equal(clean.content[0].text, 'sin datos');
});

function agySandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-rev-agy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dirs = { cwd: join(root, 'cwd'), buzon: join(root, 'buzon'), cerrojos: join(root, 'cerrojos') };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { mode: 0o700 });
  dirs.hooks = join(dirs.cwd, '.git', 'hooks');
  mkdirSync(dirs.hooks, { recursive: true });
  dirs.policy = testPolicy(dirs.cwd, { mailboxAs: 'claude-code', mailboxDir: dirs.buzon });
  return dirs;
}

test('B-03: antigravity-local no ejecuta accept-edits con el cwd dentro de .git; en modo plan sí se permite', async t => {
  const dirs = agySandbox(t);
  const okJson = JSON.stringify({ conversation_id: '11111111-2222-4333-8444-555555555555', status: 'SUCCESS',
    response: 'HECHO', error: '', duration_seconds: 1, num_turns: 1, finished_reason: 'stop' });
  const runs = [];
  const server = createAntigravityMcpServer({
    policy: dirs.policy, executable: 'agy.exe', env: { PATH: 'p', LOCALAPPDATA: dirs.cwd }, lockDir: dirs.cerrojos,
    runProcess: async params => { runs.push(params); return { stdout: okJson + '\n', stderr: '', exitCode: 0, durationMs: 5 }; },
  });

  for (const cwd of [join(dirs.cwd, '.git'), dirs.hooks]) {
    const edit = await call(server, 'antigravity_ask', { cwd, prompt: 'Edita', mode: 'accept-edits' });
    assert.equal(edit.isError, true, cwd);
    assert.match(edit.content[0].text, /dentro de \.git/);
  }
  assert.equal(runs.length, 0, 'no se lanzó agy en modo escritura dentro de .git');

  // El cerrojo de escritura quedó liberado tras el rechazo: una edición válida posterior sí corre.
  const valid = await call(server, 'antigravity_ask', { cwd: dirs.cwd, prompt: 'Edita', mode: 'accept-edits' });
  assert.equal(valid.structuredContent.ok, true);
  assert.equal(runs.length, 1);
  assert.ok(runs[0].args.includes('accept-edits'));

  const plan = await call(server, 'antigravity_ask', { cwd: dirs.hooks, prompt: 'Lee', mode: 'plan' });
  assert.equal(plan.structuredContent.ok, true);
  assert.equal(runs.length, 2);
});

test('B-04: un documento Markdown con un ejemplo de código conserva toda su prosa', () => {
  const doc = '# Guía\n\nEjecuta el instalador:\n\n```bash\nnpm install\n```\n\nDespués reinicia la aplicación.';
  for (const name of ['notas.md', 'NOTAS.MD', 'pagina.mdx', 'guia.markdown']) {
    assert.equal(extractDraftForFile(doc, name), doc, name);
    assert.equal(extractDraftForFile('<think>plan</think>\n' + doc, name), doc, name + ' sin razonamiento');
  }
  // Una valla sin etiqueta Markdown es contenido, aunque ocupe toda la respuesta.
  const onlyCode = '```bash\nnpm install\n```';
  assert.equal(extractDraftForFile(onlyCode, 'notas.md'), onlyCode);
  // El único envoltorio que se retira es el inequívoco: toda la respuesta dentro de una valla Markdown sin vallas internas.
  assert.equal(extractDraftForFile('```markdown\n# Guía\n\nTexto.\n```', 'notas.md'), '# Guía\n\nTexto.');
  const nested = '```markdown\n# Guía\n\n```bash\nnpm install\n```\n```';
  assert.equal(extractDraftForFile(nested, 'notas.md'), nested);
  const presented = 'Aquí tienes el documento:\n```markdown\n# Guía\n```\nListo.';
  assert.equal(extractDraftForFile(presented, 'notas.md'), presented, 'en Markdown no se adivina qué es presentación');
});

test('B-04: en otros destinos solo se desenvuelve cuando la valla es prácticamente toda la respuesta', () => {
  const body = 'export const ok = true;';
  const fence = '```ts\n' + body + '\n```';
  assert.equal(extractDraftForFile(fence, 'a.ts'), body);
  assert.equal(extractDraftForFile('Aquí tienes el archivo:\n' + fence + '\nListo.', 'a.ts'), body);
  assert.equal(extractDraftForFile('Claro.\nAquí tienes el archivo:\n' + fence + '\nListo.\nAvísame si falta algo.', 'a.ts'), body);
  assert.equal(extractDraftForFile('Aquí tienes el archivo:\n' + fence + '\nListo.'), body, 'sin nombre se aplica la regla general');

  const threeLines = 'Uno.\nDos.\nTres.\n' + fence;
  assert.equal(extractDraftForFile(threeLines, 'a.ts'), threeLines, 'tres líneas de prosa ya no son una presentación');
  const trailing = fence + '\nNota uno.\nNota dos.\nNota tres.';
  assert.equal(extractDraftForFile(trailing, 'a.ts'), trailing);
  const longLine = 'x'.repeat(241) + '\n' + fence;
  assert.equal(extractDraftForFile(longLine, 'a.ts'), longLine, 'una presentación larga es contenido');
  // Antes bastaban 600 caracteres fuera de la valla para descartar la prosa.
  const prose = 'Primer párrafo de una nota.\n\nSegundo párrafo.\n\nTercer párrafo:\n\n```\ncomando\n```\n\nCuarto párrafo.';
  assert.ok(prose.length < 600);
  assert.equal(extractDraftForFile(prose, 'nota.txt'), prose);
  const multi = '```js\nuno\n```\ntexto\n```js\ndos\n```';
  assert.equal(extractDraftForFile(multi, 'a.js'), multi);
});

test('B-04: worker_ask escribe completo un outputFile Markdown y sigue desenvolviendo código', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-rev-workers-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'proyecto');
  mkdirSync(root);
  const keyFile = join(base, 'llave.txt');
  // Llave ficticia construida por partes para que los escáneres no la confundan con un secreto real.
  writeFileSync(keyFile, ['llave', 'centinela', 'ficticia', 'R8K'].join('-') + '\n');
  const doc = '# Guía\n\nEjecuta el instalador:\n\n```bash\nnpm install\n```\n\nDespués reinicia la aplicación.';
  const code = 'Aquí tienes el archivo:\n```js\nexport const ok = true;\n```\nListo.';
  const replies = [doc, code];
  const http = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: replies.shift() ?? 'hecho' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise(done => http.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => http.close(done)));
  const server = createWorkersMcpServer({
    policy: testPolicy(root),
    env: { ARCONTE_WORKER_BASE_URL: `http://127.0.0.1:${http.address().port}/v1`, ARCONTE_WORKER_API_KEY_FILE: keyFile,
      ARCONTE_WORKER_PROFILES: JSON.stringify({ coder: ['modelo-a'] }) },
    retryBaseMs: 10, sleep: async () => {},
  });

  const md = await call(server, 'worker_ask', { prompt: 'Redacta la guía', model: 'modelo-a', outputFile: 'guia.md' });
  assert.equal(md.isError, undefined, JSON.stringify(md.content));
  assert.equal(readFileSync(join(root, 'guia.md'), 'utf8'), doc);

  const js = await call(server, 'worker_ask', { prompt: 'Escribe el módulo', model: 'modelo-a', outputFile: 'ok.js' });
  assert.equal(js.isError, undefined, JSON.stringify(js.content));
  assert.equal(readFileSync(join(root, 'ok.js'), 'utf8'), 'export const ok = true;');
});
