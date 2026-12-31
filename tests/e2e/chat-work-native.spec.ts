import { pickMore } from './helpers/chat-shell.ts';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { build, type PluginBuild } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { ChatWorkRequest, ChatWorkSnapshot, WorkJob } from '../../packages/contracts/src/chat-work.ts';

const file = 'suma.test.mjs';
const before = 'export const suma = 0;\n';
const after = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "test('suma reproducible', () => {",
  "  assert.equal(12 + 9, 21);",
  "  for (const scope of ['net', 'fs.write', 'child']) assert.equal(process.permission.has(scope), false);",
  "});",
].join('\n');

interface Receipt { sent: string[]; started: string[]; blocked: number }

// Este código solo se incluye en la copia de la prueba. Cada permiso pasa por
// workflowDelegation, el broker y la ventana modal de Main, incluida la barrera de dos puestos.
const transport = `
const target = ${JSON.stringify(file)};
const next = ${JSON.stringify(after)};
export const resolveCodexExecutable = () => __filename;
export const resolveCliExecutable = () => __filename;
export const runCodexAppServer = input => answer(input, 'codex');
export const runCliAgent = input => answer(input, 'claude-code');
async function answer(input, agent) {
  const {signal, prompt} = input;
  if (prompt.includes('TEXTO_PRUEBA') && input.effort !== 'high') throw Error('El transporte no recibió el esfuerzo solicitado.');
  const codex = agent === 'codex';
  if (input.executable !== __filename || (codex ? !input.rejectModelReroute :
      input.provider !== 'claude' || !input.readOnly || input.allowedTools?.length !== 0)) throw Error('Alcance de prueba incorrecto');
  const model = codex ? input.requestedModel : input.model;
  const permission = await input.authorizeDispatch({ key: 'a'.repeat(64), label: 'Cuenta de prueba' }, signal, undefined, model);
  if (!permission) return {status: 'cancelled', message: 'Rechazado', output: '', threadId: null, sessionId: null};
  await input.waitForDispatch(signal);
  signal.throwIfAborted();
  if (codex) {
    permission();
    input.beforeSend();
    input.onModel(model, 'local');
  } else {
    input.beforeSend();
    permission();
  }
  signal.throwIfAborted();
  globalThis.chatTest.sent.push(agent);
  const batch = prompt.match(/batch "([a-f0-9]{64})"/)?.[1];
  const reply = batch ? {batch,decision:prompt.includes('muestra-rechazo')?'reject':'approve',risk:'low',issues:[]} : prompt.includes('PREPARAR_PLAN') ? {
    jobs: [{agent: 'claude-code', instruction: 'PROPONER_CAMBIO'}],
  } : {
    summary: 'Respuesta de ' + agent,
    actions: prompt.includes('CORREGIR_SUMA') ? [
      {kind:'write',path:target,content:next}, {kind:'check',path:target}, {kind:'test',path:target}
    ] : prompt.includes('PROPONER_CAMBIO') ? [{kind:'write',path:target,content:'Texto no autorizado'}] : [],
  };
  return {status:'completed',output:JSON.stringify(reply),threadId:'sesion',sessionId:'sesion',message:null,effectiveModel:model};
}
`;

// Incluso si cambia un importador, la copia no puede iniciar otro ejecutable
// desde child_process. Las dos comprobaciones de Node sí se ejecutan en el PC.
const guard = `
(() => {
  const ledger = globalThis.chatTest = {sent: [], started: [], blocked: 0};
  const {app} = require('electron');
  const fs = require('node:fs');
  const path = require('node:path');
  const cp = require('node:child_process');
  const {HOME, APPDATA, ARCONTE_DATA_DIR, TEMP, CHAT_NODE} = process.env;
  if (!HOME || !APPDATA || !ARCONTE_DATA_DIR || !TEMP || !CHAT_NODE) throw Error('Falta el perfil temporal');
  app.setPath('home', HOME);
  app.setPath('appData', APPDATA);
  const spawn = cp.spawn;
  const block = () => { ledger.blocked++; throw Error('Proceso ajeno al ensayo'); };
  for (const name of ['spawnSync','exec','execSync','execFile','execFileSync','fork']) cp[name] = block;
  cp.spawn = (exe, args, opts) => {
    const cwd = opts?.cwd;
    if (exe !== CHAT_NODE || opts?.shell !== false || !cwd || path.dirname(cwd) !== TEMP ||
        !args.includes('--permission') || !args.includes('--no-allow-net') || args.at(-1) !== './entrada.mjs' ||
        (!args.includes('--test') && !args.includes('--check')) ||
        fs.readFileSync(path.join(cwd,'entrada.mjs'),'utf8') !== ${JSON.stringify(after)}) return block();
    ledger.started.push(args.includes('--test') ? 'test' : 'check');
    return spawn(exe, args, opts);
  };
})();
`;

async function instrument(folder: string) {
  const copy = join(folder, 'app');
  const out = join(copy, 'out');
  await mkdir(out, {recursive:true});
  // Nunca sustituir un archivo del build ni arrancar una distribución instalada.
  for (const part of ['renderer', 'arconte.ico', 'preload.cjs', 'preload-toolbar.cjs']) {
    await cp(resolve('out', part), join(out, part), {
      recursive: true, force: false, errorOnExist: true,
      async filter(path) {
        if ((await lstat(path)).isSymbolicLink()) throw Error('Enlace inesperado en out');
        return true;
      },
    });
  }
  await writeFile(join(copy, 'package.json'), JSON.stringify({ name: 'chat-native-e2e', version: '1.0.0', main: 'out/main.cjs' }));
  const origin = resolve('apps/desktop/src/main/governance/team-executor.ts');
  const replaced = new Set<string>();
  // Use the release transformation. A raw build can hide references to Main
  // accidentally captured in the serialized, preload-free review dialog.
  const lib = (file:string) => import(pathToFileURL(resolve('build/i18n',file+'.mjs')).href);
  const {loadCatalog} = await lib('catalog');
  const {localizationPlugin} = await lib('plugin');
  const catalog = await loadCatalog(process.cwd());
  const result = await build({
    entryPoints: ['apps/desktop/src/main/index.ts'], bundle: true, platform: 'node', target: 'node24', format: 'cjs',
    external: ['electron'], loader: { '.webp': 'dataurl' }, outfile: join(out, 'main.cjs'), metafile: true, banner: {js: guard},
    plugins: [{ name: 'chat-transporte-aislado', setup(api:PluginBuild) {
      api.onResolve({filter: /\/(cli-agent-project|cli-agent-runner|codex-app-server)\.ts$/}, args => {
        if (resolve(args.importer) !== origin) return;
        replaced.add(basename(args.path));
        return {path: 'transport.ts', namespace: 'chat-test'};
      });
      api.onLoad({filter: /.*/, namespace: 'chat-test'}, () => ({ contents: transport, loader: 'js' }));
    }},localizationPlugin({catalog,runtime:'apps/desktop/src/i18n/runtime-main.ts'})],
  });
  expect([...replaced].sort()).toEqual(['cli-agent-project.ts', 'cli-agent-runner.ts', 'codex-app-server.ts']);
  expect(Object.values(result.metafile.outputs).some(meta => meta.inputs['chat-test:transport.ts']?.bytesInOutput)).toBe(true);
  return copy;
}

async function launch(copy: string, root: string, language='es') {
  const home = join(root, 'home'), temp = join(root, 'tmp'), config = join(root, 'appdata');
  for (const directory of [home, temp, config]) await mkdir(directory, {recursive:true});
  const node = await realpath(process.execPath);
  const env: Record<string, string> = {
    ARCONTE_LANGUAGE: language, HOME: home, USERPROFILE: home, APPDATA: config, LOCALAPPDATA: config,
    CODEX_HOME: join(home, 'codex'), CLAUDE_CONFIG_DIR: join(home, 'claude'),
    TEMP: temp, TMP: temp, TMPDIR: temp, CHAT_NODE: node, PATH: dirname(node),
    ARCONTE_DATA_DIR: join(root, 'state'), ARCONTE_CLAUDE_MEMORY_ROOT: 'none', ARCONTE_CODEX_MEMORY_ROOT: 'none',
  };
  for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'LANG', 'DISPLAY', 'XAUTHORITY']) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  return _electron.launch({ args: [copy, '--disable-background-networking'], env });
}

function operator(desktop: ElectronApplication, page: Page, projectId: string, english=false) {
  const used = new Set<Page>();
  const receipt = () => desktop.evaluate(() => (globalThis as typeof globalThis & {chatTest: Receipt}).chatTest);
  const snapshot = () => page.evaluate(id => window.arconte.chatWork.snapshot(id), projectId);
  const wait = async (status: ChatWorkSnapshot['status']) => {
    await expect.poll(async () => {
      const s = await snapshot();
      return s?.jobs.some(j => j.actions.some(a => a.status==='reviewing'||a.status==='running')) ? 'busy' : s?.status;
    }, { timeout: 20_000 }).toBe(status);
    return (await snapshot())!;
  };
  const prepare = (mode: ChatWorkRequest['mode'], prompt: string, files = [file]) =>
    page.evaluate(request => window.arconte.chatWork.prepare(request),
      {projectId, mode, prompt, agent: 'codex' as const, files});
  const run = (plan: ChatWorkSnapshot, jobs: WorkJob[] = plan.jobs.map(({ agent, instruction }) => ({ agent, instruction }))) =>
    page.evaluate(({ projectId, id, jobs }) => window.arconte.chatWork.launch(projectId, id, jobs),
      {projectId, id: plan.id, jobs});
  const request = (run: ChatWorkSnapshot, kind: string) => {
    const actionId = run.jobs.flatMap(job => job.actions).find(a => a.kind === kind)!.id;
    return page.evaluate(({ projectId, id, actionId }) => window.arconte.chatWork.decide(projectId, id, actionId, true),
      {projectId, id: run.id, actionId});
  };
  async function review(kind: string, allow: boolean | 'always', content: string | RegExp, prior?: string, reusable = kind === 'send') {
    const next = () => desktop.windows().find(candidate => candidate !== page && !candidate.isClosed() && !used.has(candidate));
    await expect.poll(async () => {
      if (next()) return true;
      const s = await snapshot();
      if (s?.status === 'failed' || s?.status === 'cancelled' || s?.jobs.some(j => j.actions.some(a => a.kind === kind && a.status === 'failed'))) {
        throw Error('Se interrumpió el encargo antes del permiso de ' + kind + ': ' + (s.error ?? s.status));
      }
      return false;
    }, {timeout:15000}).toBe(true);
    const modal = next()!;
    used.add(modal);
    await expect(modal.locator('body')).toHaveAttribute('data-kind', kind);
    await expect(modal.locator('#confirm')).toBeEnabled();
    await modal.bringToFront();
    const win = await desktop.browserWindow(modal);
    try { await win.evaluate(window => window.focus()); } finally { await win.dispose(); }
    await expect.poll(() => modal.evaluate(() => document.hasFocus() && !document.hidden)).toBe(true);
    await expect(modal.locator('#deny')).toBeFocused();
    await expect(modal.locator('html')).toHaveAttribute('lang', english ? 'en' : 'es');
    await expect(modal.locator('#contentSize')).toContainText('bytes');
    await expect(modal.locator('#confirm')).toBeEnabled();
    if (kind === 'send') {
      await expect(modal.locator('#summary')).toContainText('Cuenta de prueba');
      await expect(modal.locator('#content')).toContainText(content);
    } else {
      await expect(modal.locator('#summary')).toContainText(file);
      expect(await modal.locator('#content').textContent()).toBe(content);
      if (prior !== undefined) {
        expect(await modal.locator('#before').textContent()).toBe(prior);
        await expect(modal.locator('#change')).toContainText(english ? 'The first change is on line' : 'El primer cambio está en la línea');
      }
    }
    if (!projectId) {
      await expect(modal.locator('#summary')).toContainText('Esfuerzo');
      await expect(modal.locator('#duration')).toContainText('sin proyecto');
    }
    if (reusable || !projectId) {
      await expect(modal.locator('#duration')).toContainText(english ? 'Memory and savings' : 'Memoria y ahorro');
      await expect(modal.locator('#always')).toBeEnabled();
    } else {
      await expect(modal.locator('#always')).toBeHidden();
    }
    await modal.locator(allow === 'always' ? '#always' : allow ? '#confirm' : '#deny').click({ noWaitAfter: true });
    await expect.poll(() => modal.isClosed()).toBe(true);
  }
  return {receipt, snapshot, wait, prepare, run, request, review};
}

test('Chat · Permitir siempre recuerda el destino tras reiniciar y permite revocarlo desde el diálogo de ahorro', async () => {
  test.setTimeout(90_000);
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, 'arconte-chat-native-'));
  const identity = await lstat(root, {bigint:true});
  let desktop: ElectronApplication | undefined;
  const id = randomUUID();
  const send = (page:Page, n:number) => page.evaluate(request => window.arconte.chatInbox.send(request), {
    id, projectId:null, client:'claude' as const, dispatchId:randomUUID(), text:'TEXTO_PRUEBA ' + n, effort:'high' as const,
  });
  try {
    const copy = await instrument(root);
    desktop = await launch(copy, root);
    let page = await desktop.firstWindow();
    await page.getByTestId('chat-more').waitFor();
    const first = operator(desktop, page, '');
    const [answer] = await Promise.all([send(page,1),first.review('send','always','TEXTO_PRUEBA 1')]);
    expect(answer.turns.at(-1)?.status).toBe('completed');
    expect(await first.receipt()).toEqual({sent:['claude-code'],started:[],blocked:0});
    await desktop.close();
    desktop = await launch(copy, root);
    page = await desktop.firstWindow();
    await page.getByTestId('chat-more').waitFor();
    const second = operator(desktop, page, '');
    const again = await send(page,2);
    expect(again.turns.at(-1)?.status).toBe('completed');
    expect(again.turns.at(-1)?.effort).toBe('high');
    await pickMore(page, 'chat-savings');
    const permissions = page.getByTestId('chat-text-consents');
    await permissions.locator('summary').click();
    await permissions.getByRole('button', {name:/Retirar permiso de envío/}).click();
    await expect(permissions).toContainText('Permiso retirado');
    await page.keyboard.press('Escape');
    const [denied] = await Promise.all([send(page,3),second.review('send',false,'TEXTO_PRUEBA 3')]);
    expect(denied.turns.at(-1)?.status).toBe('failed');
    expect(await second.receipt()).toEqual({sent:['claude-code'],started:[],blocked:0});
  } finally {
    await desktop?.close();
    const now = await lstat(root, {bigint:true});
    if (!now.isDirectory() || now.isSymbolicLink() || now.dev !== identity.dev || now.ino !== identity.ino ||
        await realpath(root) !== root || !/^arconte-chat-native-[a-z0-9]{6}$/i.test(relative(base, root))) {
      throw Error('La carpeta de pruebas cambió de identidad.');
    }
    await rm(root, {recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});

test('Chat · permiso nativo por envío, reparto paralelo, edición y pruebas en las tres modalidades', async () => {
  test.setTimeout(150_000);
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, 'arconte-chat-native-'));
  const identity = await lstat(root, {bigint:true});
  let desktop: ElectronApplication | undefined;
  try {
    const copy = await instrument(root);
    const project = join(root, 'proyecto');
    await mkdir(project);
    const source = join(project, file);
    await writeFile(source, before);
    desktop = await launch(copy, root);
    const page = await desktop.firstWindow();
    await page.getByTestId('nav-direct-chat').waitFor();
    await page.waitForFunction(() => Boolean(window.arconte?.chatWork));
    const projectId = await page.evaluate(async dir => (await window.arconte.acp.createProject('Sumas', dir)).id, project);
    const op = operator(desktop, page, projectId);
    expect(await op.receipt()).toEqual({sent:[], started:[], blocked:0});
    try {
      // A renderer cannot supply its own authority, execution path or blanket permission.
      const rejectedFields = await page.evaluate(async projectId => {
        const chat = window.arconte.chatWork;
        const denied: string[] = [];
        for (const key of ['projectRoot', 'account', 'permission', 'command', 'executable']) {
          const request = { projectId, mode: 'individual' as const, prompt: 'Solo una prueba', agent: 'codex' as const,
            files: [], [key]: 'dato de prueba' };
          try { await chat.prepare(request); } catch { denied.push(key); }
          if (await chat.snapshot(projectId)) break;
        }
        return denied;
      }, projectId);
      expect(rejectedFields).toEqual(['projectRoot', 'account', 'permission', 'command', 'executable']);
      expect(await op.snapshot()).toBeNull();
      expect(await op.receipt()).toEqual({sent:[], started:[], blocked:0});
      await op.run(await op.prepare('individual', 'NO_ENVIAR'));
      await op.review('send', false, 'NO_ENVIAR');
      const rejected = await op.wait('failed');
      expect(rejected.jobs[0]?.actions).toEqual([]);
      expect((await op.receipt()).sent).toEqual([]);
      expect(await readFile(source, 'utf8')).toBe(before);

      await op.run(await op.prepare('individual', 'CORREGIR_SUMA'));
      await op.review('send', true, 'CORREGIR_SUMA');
      const edit = await op.wait('review');
      expect(edit.jobs[0]?.actions.map(a => a.kind)).toEqual(['write', 'check', 'test']);
      expect(JSON.stringify(edit)).not.toContain('suma reproducible');
      await op.request(edit, 'write');
      expect(await readFile(source, 'utf8')).toBe(before);
      await op.review('write', true, after, before);
      const saved = await op.wait('review');
      expect(saved.jobs[0]?.actions[0]?.status).toBe('done');
      expect(await readFile(source, 'utf8')).toBe(after);

      const supported = process.allowedNodeEnvironmentFlags.has('--allow-net');
      for (const kind of ['check', 'test'] as const) {
        await op.request(saved, kind);
        await op.review(kind, true, after);
        const state = await op.wait(kind === 'check' ? 'review' : supported ? 'done' : 'failed');
        const action = state.jobs[0]?.actions.find(a => a.kind === kind);
        expect(action?.status).toBe(supported ? 'done' : 'failed');
        if (supported) expect(action?.result).toMatch(kind === 'check' ? /Sintaxis JavaScript válida/ : /ok 1 - suma reproducible/);
      }
      expect((await op.receipt()).started).toEqual(['check','test']);

      const mentions = await op.prepare('mentions', '@Codex Revisar la suma\n@Claude Revisar la prueba');
      expect(mentions.jobs.map(j => j.agent)).toEqual(['codex','claude-code']);
      await op.run(mentions);
      await op.review('send', true, /Revisar la (suma|prueba)/);
      expect((await op.receipt()).sent).toEqual(['codex']);
      await op.review('send', true, /Revisar la (suma|prueba)/);
      const mixed = await op.wait('done');
      expect(mixed.jobs.map(j => j.summary)).toEqual(['Respuesta de codex', 'Respuesta de claude-code']);
      expect((await op.receipt()).sent.slice(1).sort()).toEqual(['claude-code', 'codex']);

      const planning = await op.prepare('auto', 'PREPARAR_PLAN');
      expect(planning.status).toBe('planning');
      await op.review('send', true, 'PREPARAR_PLAN');
      const plan = await op.wait('ready');
      expect(plan.jobs[0]?.agent).toBe('claude-code');
      expect(plan.jobs[0]?.instruction).toBe('PROPONER_CAMBIO');
      expect((await op.receipt()).sent).toHaveLength(4);
      await op.run(plan, [{ agent:'claude-code', instruction:'PROPONER_CAMBIO tras ajustar el reparto' }]);
      await op.review('send', true, 'tras ajustar el reparto');
      const proposal = await op.wait('review');
      await op.request(proposal, 'write');
      await op.review('write', false, 'Texto no autorizado', after);
      expect((await op.wait('done')).jobs[0]?.actions[0]?.status).toBe('rejected');
      expect(await readFile(source, 'utf8')).toBe(after);
      const receipt = await op.receipt();
      expect(receipt.sent.slice(3)).toEqual(['codex','claude-code']);
      expect(receipt.blocked).toBe(0);
      await op.run(await op.prepare('individual', 'TEXTO_ORIGINAL', []));
      await op.review('send', 'always', 'TEXTO_ORIGINAL');
      await op.wait('done');
      await op.run(await op.prepare('individual', 'TEXTO_DISTINTO', []));
      await op.wait('done');
      // «Siempre» cubre también los archivos que añada la persona. Cambiar el proyecto se sigue aprobando aparte.
      await op.run(await op.prepare('individual', 'NUEVO_ARCHIVO · PROPONER_CAMBIO'));
      const unasked = await op.wait('review');
      await op.request(unasked, 'write');
      await op.review('write', false, 'Texto no autorizado', after);
      await op.wait('done');
      expect(await readFile(source, 'utf8')).toBe(after);
      // Y solo vale para ese agente.
      await op.run(await op.prepare('mentions', '@Claude OTRO_AGENTE', []));
      await op.review('send', false, 'OTRO_AGENTE');
      await op.wait('failed');
      const savedGrants = await page.evaluate(async () => (await window.arconte.policy.getSnapshot()).chatGrants);
      expect(savedGrants).toHaveLength(1);
      expect(savedGrants![0]!.projectId).toBe(projectId);
      await page.evaluate(grantId => window.arconte.policy.revokePermission({grantId}), savedGrants![0]!.id);
      await op.run(await op.prepare('individual', 'TEXTO_REVOCADO', []));
      await op.review('send', false, 'TEXTO_REVOCADO');
      await op.wait('failed');
      expect(await op.receipt()).toEqual({...receipt, sent:[...receipt.sent, 'codex', 'codex', 'codex']});
    } finally {
      const run = await op.snapshot().catch(() => null);
      if (run && !['failed','done','cancelled'].includes(run.status)) {
        await page.evaluate(({projectId, id}) => window.arconte.chatWork.cancel(projectId, id), run);
        await op.wait('cancelled');
      }
    }
  } finally {
    await desktop?.close();
    const now = await lstat(root, {bigint:true});
    if (!now.isDirectory() || now.isSymbolicLink() || now.dev !== identity.dev || now.ino !== identity.ino ||
        await realpath(root) !== root || !/^arconte-chat-native-[a-z0-9]{6}$/i.test(relative(base, root))) {
      throw Error('La carpeta de pruebas cambió de identidad.');
    }
    await rm(root, { recursive:true, force:true, maxRetries:5, retryDelay:200 });
  }
});

test('Seguridad · revisión nativa de extensiones usa un permiso por envío y exige un dictamen favorable',async()=>{
  test.setTimeout(100_000);
  const base=await realpath(tmpdir());
  const root=await mkdtemp(join(base,'arconte-chat-native-'));
  const identity=await lstat(root,{bigint:true});
  let desktop:ElectronApplication|undefined;
  try {
    const copy=await instrument(root);
    const project=join(root,'proyecto');
    await mkdir(project);
    desktop=await launch(copy,root);
    const page=await desktop.firstWindow();
    await page.getByTestId('nav-direct-chat').waitFor();
    const projectId=await page.evaluate(async dir=>(await window.arconte.acp.createProject('Prueba local',dir)).id,project);
    const op=operator(desktop,page,projectId);
    async function check(name:string,choice:number,allow:boolean,commit:boolean) {
      await desktop!.evaluate(({dialog},opts)=>{
        dialog.showMessageBox=async(...args:unknown[])=>{
          const options=args[1] as {title:string;message:string;defaultId:number;cancelId:number};
          if(options.defaultId!==0||options.cancelId!==0) throw Error('No se cancela de forma predeterminada');
          if(options.title==='Seguridad de extensiones') return {response:opts.choice,checkboxChecked:false};
          if(options.message==='¿Aplicar los cambios revisados?') return {response:Number(opts.commit),checkboxChecked:false};
          throw Error('Cuadro inesperado');
        };
      },{choice,commit});
      const [result]=await Promise.all([
        page.evaluate(name=>window.arconte.localMcp.install({name,description:'Prueba de seguridad',template:'Tema {{texto}}.'})
          .then(()=>true,()=>false),name),
        op.review('send',allow,'Actúa solo como revisor de seguridad',undefined,false),
      ]);
      return result;
    }
    expect(await check('rechazado',1,false,true)).toBe(false);
    expect((await op.receipt()).sent).toEqual([]);
    expect(await check('muestra-rechazo',2,true,true)).toBe(false);
    expect(await check('sin-confirmar',1,true,false)).toBe(false);
    expect(await page.evaluate(()=>window.arconte.extensions.commands(null))).toEqual([]);
    expect(await check('aprobado',2,true,true)).toBe(true);
    expect(await page.evaluate(async()=>(await window.arconte.extensions.commands(null)).map(x=>x.command))).toEqual(['aprobado']);
    expect(await op.receipt()).toEqual({sent:['claude-code','codex','claude-code'],started:[],blocked:0});
  } finally {
    await desktop?.close();
    const now = await lstat(root, {bigint:true});
    if (!now.isDirectory() || now.isSymbolicLink() || now.dev !== identity.dev || now.ino !== identity.ino ||
        await realpath(root) !== root || !/^arconte-chat-native-[a-z0-9]{6}$/i.test(relative(base, root))) {
      throw Error('La carpeta de pruebas cambió de identidad.');
    }
    await rm(root, { recursive:true, force:true, maxRetries:5, retryDelay:200 });
  }
});


test('English approval dialog uses the compiled strings and never applies a denied edit', async () => {
  test.setTimeout(60_000);
  const root = await mkdtemp(join(await realpath(tmpdir()),'arconte-approval-en-'));
  const identity = await lstat(root,{bigint:true});
  let desktop: ElectronApplication | undefined;
  try {
    const copy=await instrument(root);
    const project=join(root,'project');
    await mkdir(project);
    const source=join(project,file);
    await writeFile(source,before);
    desktop=await launch(copy,root,'en');
    const page=await desktop.firstWindow();
    await page.getByTestId('nav-direct-chat').waitFor();
    const id=await page.evaluate(async dir=>(await window.arconte.acp.createProject('Sum',dir)).id,project);
    const op=operator(desktop,page,id,true);
    await op.run(await op.prepare('individual','CORREGIR_SUMA'));
    await op.review('send',true,'CORREGIR_SUMA');
    const edit=await op.wait('review');
    await op.request(edit,'write');
    await op.review('write',false,after,before);
    // Rejecting a write leaves the other two independent checks for review.
    const remaining=await op.wait('review');
    expect(remaining.jobs[0]?.actions.find(a=>a.kind==='write')?.status).toBe('rejected');
    expect((await op.receipt()).started).toEqual([]);
    expect(await readFile(source,'utf8')).toEqual(before);
    expect((await op.receipt()).sent).toEqual(['codex']);
  } finally {
    try { await desktop?.close(); } finally {
      const stat=await lstat(root,{bigint:true});
      if(stat.dev===identity.dev && stat.ino===identity.ino && stat.isDirectory() && !stat.isSymbolicLink())
        await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
});
