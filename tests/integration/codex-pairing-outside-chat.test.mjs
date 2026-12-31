import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { providerAccount } from '../../packages/agents/src/provider-account.ts';
import { CodexPairing } from '../../packages/core/src/codex-pairing.ts';
import { codexDouble } from '../fixtures/codex-double.ts';

const module = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
const hooks = registerHooks({ resolve(id, ctx, next) {
  if (id === 'electron') return module('export const app={isPackaged:true,getPath:()=>""},ipcMain={},nativeImage={}');
  if (id.endsWith('/cli-agent-project.ts') && ctx.parentURL?.includes('/governance/')) return module('export const resolveCliExecutable=()=>null');
  // El turno de FORJA crea su propia carpeta temporal: ahí no se puede dejar el Codex de mentira.
  if (id === './codex-app-server.ts' && ctx.parentURL?.endsWith('/forge-agent-turn.ts')) return module('export const runCodexAppServer=o=>globalThis.forgeCodexTurn(o)');
  return next(id, ctx);
} });
const { createDesktopEgmStageExecutor } = await import('../../apps/desktop/src/main/governance/egm-executor.ts');
const { createDesktopTeamExecutor } = await import('../../apps/desktop/src/main/governance/team-executor.ts');
const { createVisualStudioService } = await import('../../apps/desktop/src/main/governance/visual-studio.ts');
const { providers11 } = await import('../../apps/desktop/src/main/lienzo-11/providers.ts');
const { runForgeAgentTurn } = await import('../../packages/agents/src/forge-agent-turn.ts');

const pairedEmail = 'emparejada@arconte.invalid';
const recheck = 'Abre «Emparejar Codex» en el menú «Más» del chat y revisa la selección y la conexión. No se envió nada.';
const bin = mkdtempSync(join(tmpdir(), 'arconte-codex-doble-'));
const executable = join(bin, 'codex.exe');
copyFileSync(process.execPath, executable);
const previous = { CODEX_BIN: process.env.CODEX_BIN, CODEX_HOME: process.env.CODEX_HOME };
process.env.CODEX_BIN = executable;
delete process.env.CODEX_HOME;
after(() => {
  hooks.deregister();
  for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  rmSync(bin, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
});

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'arconte-emparejado-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 }));
  const dataRoot = join(root, 'datos'), profile = join(root, 'perfil'), project = join(root, 'proyecto'), studio = join(root, 'estudio');
  const log = join(root, 'registro.jsonl'), who = join(root, 'cuenta.txt'), rules = join(profile, 'AGENTS.md');
  mkdirSync(profile);
  for (const folder of [join(dataRoot, 'codex', 'session'), project, studio]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'app-server'), codexDouble(log, who));
  }
  writeFileSync(log, '');
  writeFileSync(who, pairedEmail);
  writeFileSync(rules, '# Estilo\n- Responde en verso\n');
  const pairing = new CodexPairing(dataRoot, { isAvailable: () => true, encrypt: text => Buffer.from(text).reverse(), decrypt: data => Buffer.from(data).reverse().toString() }, profile);
  const pair = () => {
    const { revision, sections } = pairing.inspect();
    pairing.save(revision, sections.map(section => section.id));
    pairing.prepareLogin().complete(providerAccount('codex', pairedEmail).key);
    return pairing.bind();
  };

  const authorize = async () => () => {}, { signal } = new AbortController();
  const egm = createDesktopEgmStageExecutor(dataRoot, '1.0.0', authorize, pairing);
  const team = createDesktopTeamExecutor(dataRoot, '1.0.0', authorize, undefined, pairing);
  const visual = createVisualStudioService(dataRoot, () => [{ id: 'p', name: 'Proyecto', root: project }], undefined, '1.0.0', pairing);
  const lienzo = providers11(studio, pairing);
  const work = { readOnly: true, projectRoot: project, projectId: 'p', agentId: 'codex', model: 'gpt-prueba', prompt: 'Resume la fuente.', contextMarkdown: 'Fuente breve.', signal };
  const finished = ({ status, error }) => { if (status !== 'completed') throw Error(error); };
  const routes = {
    'una etapa EGM': async () => finished(await egm({ ...work, stageId: 'review', action: 'revisar', egmRunId: 'egm-1', sessionId: null })),
    'un equipo': async () => finished(await team({ ...work, runId: 'equipo-1', role: 'researcher', workstreamId: 'ws-1' })),
    'una imagen': () => visual.generateImageViaCodex({ projectId: 'p', prompt: 'Un puente de noche.' }),
    'LIENZO 1.1': () => lienzo.run({ provider: 'codex', model: 'gpt-prueba', prompt: 'Cambia el título.', resume: null, signal, authorizeDispatch: authorize, beforeSend() {} }),
  };
  const rows = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { dataRoot, rules, who, pair, routes, lienzo, started: () => rows().flatMap(row => row.started ?? []), sent: () => rows().filter(row => row.sent) };
}

test('Con Codex emparejado, EGM, los equipos, las imágenes y LIENZO 1.1 usan esa sesión y no suman las instrucciones elegidas para el chat', async t => {
  const { pair, routes, lienzo, started, sent } = setup(t);
  const { home, text } = pair();
  assert.match(text, /verso/);
  for (const [name, run] of Object.entries(routes)) {
    const before = sent().length;
    await assert.doesNotReject(run, name);
    assert.equal(sent().length, before + 1, name);
    assert.equal(sent().at(-1).sent, home, name);
    assert.doesNotMatch(sent().at(-1).text, /verso/, name);
  }
  assert.deepEqual(await lienzo.catalog(), [{ id: 'gpt-prueba', name: 'gpt-prueba' }]);
  assert.deepEqual([...new Set(started())], [home], 'Algún proceso de Codex se abrió con el perfil habitual.');
});

test('Sin emparejar usan el perfil habitual y, si trae instrucciones globales, el aviso dice dónde está «Emparejar Codex»', async t => {
  const { routes, started, sent } = setup(t);
  for (const [name, run] of Object.entries(routes)) {
    await assert.rejects(run, /^\w*Error: Codex cargó instrucciones externas\. No se envió tu (mensaje|encargo)\. Abre «Emparejar Codex» en el menú «Más» del chat/, name);
  }
  assert.deepEqual([...new Set(started())], ['habitual']);
  assert.deepEqual(sent(), []);
});

test('Si el emparejamiento necesita revisión, no se abre Codex ni se vuelve al perfil habitual', async t => {
  const reasons = {
    'cambiaron las instrucciones': ({ rules }) => writeFileSync(rules, '# Estilo\n- Otra regla\n'),
    'falta la carpeta de la sesión': ({ home }) => rmSync(home, { recursive: true }),
  };
  for (const [reason, spoil] of Object.entries(reasons)) {
    const { rules, pair, routes, lienzo, started } = setup(t);
    spoil({ rules, home: pair().home });
    for (const [name, run] of Object.entries({ ...routes, 'los modelos de LIENZO 1.1': () => lienzo.catalog() })) {
      await assert.rejects(run, error => { assert.equal(error.message, recheck, `${name}: ${reason}`); return true; });
    }
    assert.deepEqual(started(), [], reason);
  }
});

test('Si en la sesión emparejada hay otra cuenta, no se envía nada', async t => {
  const { who, pair, routes, sent } = setup(t);
  pair();
  writeFileSync(who, 'otra@arconte.invalid');
  for (const [name, run] of Object.entries(routes)) await assert.rejects(run, /La cuenta de Codex cambió|revisa la selección y la conexión/, name);
  assert.deepEqual(sent(), []);
});

test('Si la sesión emparejada se cerró, no se envía nada y el aviso dice dónde volver a conectarla', async t => {
  const { who, pair, routes, lienzo, sent } = setup(t);
  pair();
  writeFileSync(who, '');
  for (const [name, run] of Object.entries({ ...routes, 'los modelos de LIENZO 1.1': () => lienzo.catalog() })) {
    await assert.rejects(run, /Abre «Emparejar Codex» en el menú «Más» del chat/, name);
  }
  assert.deepEqual(sent(), []);
});

test('FORJA entrega a Codex el emparejamiento recibido', async t => {
  const { dataRoot, pair } = setup(t);
  const pairing = pair(), relayExecutable = join(dataRoot, 'ArconteMcp.exe');
  writeFileSync(relayExecutable, '');
  let received;
  globalThis.forgeCodexTurn = async options => { received = options; return { status: 'failed', message: 'Fin de la prueba.' }; };
  t.after(() => { delete globalThis.forgeCodexTurn; });
  await assert.rejects(runForgeAgentTurn({ provider: 'codex', projectId: 'p', text: 'hola', executable, relayExecutable, pairing, signal: new AbortController().signal,
    list: async () => 'activa', invoke: async () => '', approveDispatch: async () => true }), /Fin de la prueba/);
  assert.equal(received.pairing, pairing);
});
