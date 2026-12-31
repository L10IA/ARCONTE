import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { build, type PluginBuild } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { signUpdateManifest } from '../../packages/core/src/verified-updater-service.ts';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

const question = '¿Qué color lleva el rótulo de Atlas?';
const reply = 'Naranja\ncon fondo claro';
const answer = 'Anotado para el rótulo de Atlas.';
const request = 'Pide el color de la muestra Atlas.';
const model = 'gpt-6.2-astra';

interface Ledger {
  lines: string[];
  sent: { model: string; prompt: string; content: string }[];
  blocked: number;
  closed: boolean;
}
type Harness = typeof globalThis & { barTest: { ledger: Ledger; command(text:string):void } };

// Main, broker, autorización, almacenamiento, lectores de tubería y ventanas son reales.
// No hay ejecutable de Barra ni proveedor. Incluso un importador inesperado queda bloqueado.
const guard = String.raw`
(() => {
  const {app} = require('electron');
  const {EventEmitter} = require('node:events');
  const {PassThrough} = require('node:stream');
  const cp = require('node:child_process');
  const path = require('node:path');
  const fs = require('node:fs');
  const {HOME, APPDATA, ARCONTE_DATA_DIR, TEMP} = process.env;
  if (!HOME || !APPDATA || !ARCONTE_DATA_DIR || !TEMP) throw Error('Perfil ausente');
  app.setPath('home', HOME);
  app.setPath('appData', APPDATA);
  const ledger = { lines: [], sent: [], blocked: 0, closed: false };
  const stdin = new PassThrough(), stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {stdin,stdout,unref(){}});
  globalThis.barTest = { ledger, command(text){stdout.write(text+'\n');} };
  const block = () => {ledger.blocked++; throw Error('No se admiten procesos');};
  for (const key of ['exec','execFile','execFileSync','execSync','fork','spawnSync']) cp[key] = block;
  let launched = false;
  cp.spawn = (exe, args, opts) => {
    const expected = path.resolve(__dirname,'..','packages','arconte-bar','bin','ArconteBar.exe');
    if (launched || exe !== expected || fs.statSync(exe).size !== 0 || opts?.shell ||
      JSON.stringify(args) !== '["--desktop"]' ||
      JSON.stringify(opts?.stdio) !== '["pipe","pipe","ignore"]') return block();
    launched = true;
    stdin.on('data', data => ledger.lines.push(data.toString('utf8')));
    stdin.on('close', () => {ledger.closed = true;});
    setImmediate(() => { stdout.write('ready\n'); stdout.write('center-v1\n'); stdout.write('push-v1\n'); });
    return child;
  };
})();
`;

const transport = `
export const resolveCodexExecutable = () => __filename;
export const resolveCliExecutable = () => { throw Error('Cliente inesperado'); };
export const runCliAgent = resolveCliExecutable;
export async function runCodexAppServer(input) {
  const { signal, prompt, content, requestedModel:model } = input;
  if (input.executable !== __filename || !input.rejectModelReroute || !model) throw Error('Destino inesperado');
  const permit = await input.authorizeDispatch({key:'a'.repeat(64),label:'Cuenta de prueba'}, signal, undefined, model);
  if (!permit) return {status:'cancelled',message:'Rechazado',output:'',threadId:null};
  await input.waitForDispatch(signal);
  signal.throwIfAborted();
  permit();
  input.beforeSend();
  input.onModel(model, 'local');
  globalThis.barTest.ledger.sent.push({model,prompt,content});
  const output = prompt.endsWith(${JSON.stringify(request)}) ? ${JSON.stringify(question)} : ${JSON.stringify(answer)};
  return {status:'completed',output,threadId:'temporal',message:null,effectiveModel:model};
}
`;

async function launch(root: string, language:'es'|'en') {
  const copy = join(root, 'app'), out = join(copy, 'out');
  const target = join(copy, 'packages', 'arconte-bar', 'bin');
  const home = join(root, 'home'), temporary = join(root, 'tmp'), config = join(root, 'config');
  for (const folder of [out, target, home, temporary, config]) await mkdir(folder, {recursive:true});
  await writeFile(join(target,'ArconteBar.exe'), '', {flag:'wx'});
  await writeFile(join(copy,'package.json'), JSON.stringify({name:'bar-center-e2e',version:'1.0.0',main:'out/main.cjs'}));
  for (const part of ['renderer','arconte.ico','preload.cjs','preload-toolbar.cjs']) {
    await cp(resolve('out',part),join(out,part),{
      recursive:true,force:false,errorOnExist:true,
      async filter(path) {
        if ((await lstat(path)).isSymbolicLink()) throw Error('Enlace inesperado en out');
        return true;
      },
    });
  }
  const origin = resolve('apps/desktop/src/main/governance/team-executor.ts');
  const replaced = new Set<string>();
  const lib=(name:string)=>import(pathToFileURL(resolve('build/i18n',name+'.mjs')).href);
  const {loadCatalog}=await lib('catalog');
  const {localizationPlugin}=await lib('plugin');
  const catalog=await loadCatalog(process.cwd());
  // Ephemeral publisher for this test build only. No key in the profile, production or environment.
  const release=generateKeyPairSync('ed25519',{
    publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'},
  });
  await mkdir(join(root,'state','updates'),{recursive:true});
  await writeFile(join(root,'state','updates','latest.json'),JSON.stringify(signUpdateManifest({
    version:'1.1.0',publishedAt:new Date(Date.now()-60000).toISOString(),expiresAt:new Date(Date.now()+300000).toISOString(),
    artifactName:'ARCONTE-Setup-x64.exe',artifactSha256:'ab'.repeat(32),artifactSizeBytes:100,channel:'stable',
    releaseNotes:'Hidden test marker',
  },release.privateKey)));
  const result = await build({
    entryPoints:['apps/desktop/src/main/index.ts'], bundle:true, platform:'node', target:'node24', format:'cjs',
    external:['electron'], loader:{'.webp':'dataurl'}, outfile:join(out,'main.cjs'), metafile:true, banner:{js:guard},
    plugins:[{name:'barra-aislada', setup(api:PluginBuild) {
      api.onLoad({filter:/[/\\]update-channel\.ts$/},async args=>{
        const source=await readFile(args.path,'utf8');
        const placeholder=/export const UPDATE_NOTICE_KEYS: readonly string\[\] = \[[^\]]*\];/;
        if(!placeholder.test(source)) throw Error('Revisar clave de pruebas');
        return {contents:source.replace(placeholder,()=>'export const UPDATE_NOTICE_KEYS: readonly string[] = '+JSON.stringify([release.publicKey])+';'),loader:'ts'};
      });
      api.onResolve({filter:/\/(cli-agent-project|cli-agent-runner|codex-app-server)\.ts$/}, args => {
        if (resolve(args.importer) !== origin) return;
        replaced.add(basename(args.path));
        return {path:'provider.ts',namespace:'bar-test'};
      });
      api.onLoad({filter:/.*/,namespace:'bar-test'}, () => ({contents:transport,loader:'js'}));
    }},localizationPlugin({catalog,runtime:'apps/desktop/src/i18n/runtime-main.ts'})],
  });
  expect([...replaced].sort()).toEqual(['cli-agent-project.ts','cli-agent-runner.ts','codex-app-server.ts']);
  for (const path of ['bar-test:provider.ts','apps/desktop/src/main/system-bar-session.ts','apps/desktop/src/main/system-bar-center.ts']) {
    expect(Object.values(result.metafile.outputs).some(meta=>meta.inputs[path]?.bytesInOutput),path).toBe(true);
  }
  const env: Record<string,string> = {
    HOME:home,USERPROFILE:home,APPDATA:config,LOCALAPPDATA:config,TEMP:temporary,TMP:temporary,TMPDIR:temporary,
    CODEX_HOME:join(home,'codex'),CLAUDE_CONFIG_DIR:join(home,'claude'),PATH:dirname(await realpath(process.execPath)),
    ARCONTE_DATA_DIR:join(root,'state'),ARCONTE_LANGUAGE:language,ARCONTE_CLAUDE_MEMORY_ROOT:'none',
    ARCONTE_CODEX_MEMORY_ROOT:'none',ARCONTE_ANTIGRAVITY_MEMORY_ROOT:'none',ARCONTE_GEMINI_MEMORY_ROOT:'none',
    ARCONTE_OPENCODE_MEMORY_ROOT:'none',
  };
  for (const key of ['SystemRoot','WINDIR','SystemDrive','LANG','DISPLAY','XAUTHORITY']) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  return _electron.launch({args:[copy,'--disable-background-networking'],env});
}

async function surface(app: ElectronApplication, desktop: Page, selector: string) {
  let found: Page | undefined;
  await expect.poll(async () => {
    for (const page of app.windows()) {
      if (page===desktop || page.isClosed()) continue;
      if (await page.locator(selector).first().isVisible().catch(()=>false)) {
        found = page;
        return true;
      }
    }
    return false;
  }, {timeout:15000,message:'Panel seguro de la Barra ' + selector}).toBe(true);
  const page = found!;
  const win = await app.browserWindow(page);
  try { await win.evaluate(w=>w.focus()); } finally { await win.dispose(); }
  await expect.poll(()=>page.evaluate(()=>document.hasFocus() && !document.hidden)).toBe(true);
  expect(await page.evaluate(()=>[typeof window.arconte,typeof (window as Window & {require?: unknown}).require])).toEqual(['undefined','undefined']);
  return page;
}

function wire(receipt: Ledger): {kind:string;status?:string;agent?:string;pending?:number}[] {
  return receipt.lines.join('').split('\n').filter(Boolean).map(line=>JSON.parse(line));
}

for (const lang of ['es','en'] as const) test('Barra · pregunta, respuesta y permiso en el mismo hilo · '+lang, async ({}, info) => {
  test.setTimeout(90_000);
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base,'arconte-bar-center-'));
  const identity = await lstat(root,{bigint:true});
  const id = randomUUID();
  let instance: ElectronApplication | undefined;
  try {
    const app = instance = await launch(root,lang);
    const desktop = await app.firstWindow();
    await expect(desktop.getByTestId('inbox-prompt')).toBeEditable();
    await desktop.evaluate(theme=>{ document.documentElement.dataset.theme=theme; },lang==='es'?'dark':'light');
    const ledger = () => app.evaluate(()=>(globalThis as Harness).barTest.ledger);
    const command = (text:string) => app.evaluate((_,payload)=>(globalThis as Harness).barTest.command(payload),text);
    const send = (text:string, effort?:'high') => desktop.evaluate(input=>window.arconte.chatInbox.send(input),
      {id,dispatchId:randomUUID(),projectId:null,client:'codex' as const,model,text,...(effort && {effort})});
    const read = () => desktop.evaluate(()=>window.arconte.chatInbox.list());
    const hidden = () => app.evaluate(({BrowserWindow}) =>
      BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('file:'))?.isVisible()===false);
    const signal = (status:string, offset=0) => expect.poll(async () =>
      wire(await ledger()).slice(offset).some(row=>row.kind==='attention' && row.agent==='codex' && row.status===status),
    {timeout:12000,message:'Aviso por la tubería · ' + status}).toBe(true);
    const screenshot = (page:Page,name:string) => page.screenshot({path:info.outputPath(name+'.png'),animations:'disabled'});
    const decide = async (choice:'deny'|'confirm'|'always', text:string) => {
      const dialog = await surface(app,desktop,'#confirm');
      await expect(dialog.locator('body')).toHaveAttribute('data-kind','send');
      await expect(dialog.locator('#deny')).toBeFocused();
      await expect(dialog.locator('#summary')).toContainText('Cuenta de prueba');
      await expect(dialog.locator('#content')).toContainText(text);
      await expect(dialog.locator('#always')).toBeEnabled();
      if (choice==='always') {
        await expect(dialog.locator('#summary')).toContainText(reply);
        await expect(dialog.locator('#summary')).toContainText(lang==='es'?'Tu mensaje':'Your message');
        await expect(dialog.locator('#duration')).toContainText(lang==='es'?'Memoria y ahorro':/memory/i);
        await screenshot(dialog,'barra-permiso');
      }
      // Ni un evento sintético en la propia ventana ni una línea de la tubería autorizan.
      await dialog.locator('#always').evaluate(el=>(el as HTMLButtonElement).click());
      await command('allow-always');
      await expect(dialog.locator('#always')).toBeEnabled();
      await dialog.locator('#'+choice).click({noWaitAfter:true});
      await expect.poll(()=>dialog.isClosed()).toBe(true);
    };

    expect((await desktop.evaluate(()=>window.arconte.systemBar.launch())).running).toBe(true);
    const main = await app.browserWindow(desktop);
    try { await main.evaluate(win=>win.focus()); } finally { await main.dispose(); }
    await expect.poll(()=>desktop.evaluate(()=>document.hasFocus())).toBe(true);
    const [thread] = await Promise.all([send(request),decide('confirm',request)]);
    expect(thread.turns).toMatchObject([{client:'codex',status:'completed',output:question}]);
    await signal('question');

    const owner = await app.browserWindow(desktop);
    try { await owner.evaluate(win=>win.hide()); } finally { await owner.dispose(); }
    await expect.poll(hidden).toBe(true);
    await command('inbox');
    const center = await surface(app,desktop,'#reply:visible, [data-status="question"]:visible');
    expect(await center.evaluate(()=>document.documentElement.style.colorScheme)).toBe(lang==='es'?'dark':'light');
    const input = center.locator('#reply');
    await expect(center.locator('#title')).toHaveText(lang==='es'?'Actividad':'Activity');
    await expect(center.locator('#send')).toHaveText(lang==='es'?'Responder':'Reply');
    if (!(await input.isVisible())) await center.locator('[data-status="question"]').first().click();
    await expect(center.locator('body')).toContainText(question);
    await expect(input).toBeEditable();
    await input.fill('Naranja');
    await input.press('Control+Enter');
    await input.pressSequentially('con fondo claro');
    await expect(input).toHaveValue(reply);
    expect(await center.evaluate(()=>document.body.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
    await expect(center.locator('#send')).toBeEnabled();
    expect((await ledger()).sent).toHaveLength(1);
    await screenshot(center,'barra-respuesta');
    await center.locator('#show').click();
    await expect(center.locator('#feed [data-status="question"]')).toHaveCount(1);
    await center.locator('#feed [data-status="question"]').click();
    await expect(input).toHaveValue(reply);
    const beforeReply = wire(await ledger()).length;
    await input.press('Enter',{noWaitAfter:true});
    await decide('always','Naranja');
    await signal('succeeded',beforeReply);
    await expect(center.locator('#text')).toHaveText(answer);
    await screenshot(center,'barra-resultado');
    expect(await hidden()).toBe(true);
    await expect.poll(async ()=>(await read())[0]?.turns.at(-1)?.output).toBe(answer);
    const all = await read();
    expect(all).toHaveLength(1);
    expect(all[0]?.id).toBe(id);
    expect(all[0]?.turns).toMatchObject([
      {text:request,output:question,status:'completed'},
      {text:reply,output:answer,client:'codex',model,status:'completed'},
    ]);
    const sent = (await ledger()).sent;
    expect(sent).toHaveLength(2);
    expect(sent[1]?.prompt.endsWith(reply)).toBe(true);
    expect(sent[1]?.content).toContain(question);
    const old=wire(await ledger()).find(row=>row.status==='question') as {ref?:string};
    expect(old.ref).toMatch(/^[0-9a-f-]{36}$/);
    await command('inbox '+old.ref);
    await expect(center.locator('#reply')).toBeHidden();
    await expect(center.locator('#status')).toHaveText(lang==='es'?/ha cambiado/:/changed/);
    // The keydown destroys this window before Playwright can send the keyup.
    await Promise.all([
      center.waitForEvent('close',{timeout:5000}),
      center.keyboard.down('Escape').catch(error=>{if(!center.isClosed()) throw error;}),
    ]);
    expect(center.isClosed()).toBe(true);

    // «Siempre» vale para ese agente con esa cuenta, también con otro esfuerzo. Al retirarlo se vuelve a preguntar.
    const next = await send('Conserva el color elegido para Atlas.');
    expect(next.turns.at(-1)?.status).toBe('completed');
    expect((await ledger()).sent).toHaveLength(3);
    const harder = await send('Explica por qué encaja con Atlas.','high');
    expect(harder.turns.at(-1)?.status).toBe('completed');
    expect((await ledger()).sent).toHaveLength(4);
    const grants = await desktop.evaluate(async ()=>(await window.arconte.policy.getSnapshot()).chatGrants);
    expect(grants).toHaveLength(1);
    await desktop.evaluate(grantId=>window.arconte.policy.revokePermission({grantId}),grants![0]!.id);
    const beforeDeny = wire(await ledger()).length;
    const deniedText = 'Dibuja otro rótulo antes de continuar.';
    const [denied] = await Promise.all([send(deniedText,'high'), (async () => {
      await signal('permission',beforeDeny);
      const notice=wire(await ledger()).slice(beforeDeny).find(row=>row.status==='permission') as {ref?:string};
      expect(notice.ref).toMatch(/^[0-9a-f-]{36}$/);
      await command('inbox '+old.ref);
      await app.evaluate(()=>new Promise<void>(resolve=>setImmediate(resolve)));
      expect(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(w=>w.isVisible()))).toBe(false);
      await command('inbox '+notice.ref);
      const pending = await surface(app,desktop,'#review:visible, #confirm:visible');
      if (await pending.locator('#review').isVisible()) await pending.locator('#review').click({noWaitAfter:true});
      await decide('deny',deniedText);
    })()]);
    expect(denied.turns.at(-1)?.status).toBe('failed');
    expect(await hidden()).toBe(true);
    // A connected Bar cannot keep a revoked push alive. The current request is denied.
    const alerts={task:false,permission:true,question:false,update:false,enabled:true};
    await desktop.evaluate(notifications=>window.arconte.preferences.update({notifications}),alerts);
    const [withdrawn]=await Promise.all([send('Solicitud temporal para retirar el permiso.','high'),(async()=>{
      const toast=await surface(app,desktop,'[data-push="permission"]');
      await desktop.evaluate(notifications=>window.arconte.preferences.update({notifications}),{...alerts,permission:false});
      await expect.poll(()=>toast.isClosed()).toBe(true);
    })()]);
    expect(withdrawn.turns.at(-1)?.status).toBe('failed');
    await desktop.evaluate(notifications=>window.arconte.preferences.update({notifications}),{...alerts,enabled:false});
    expect((await desktop.evaluate(()=>window.arconte.systemBar.stop())).running).toBe(false);
    await expect.poll(async ()=>(await ledger()).closed).toBe(true);
    const receipt = await ledger();
    expect(receipt.sent).toHaveLength(4);
    expect(receipt.blocked).toBe(0);
    expect(wire(receipt)[0]).toEqual({kind:'online'});
    for (const row of wire(receipt)) {
      if (row.kind==='theme' || row.kind==='online' || row.kind==='push-managed') expect(row).toEqual({kind:row.kind});
      else if (row.kind==='status') expect(row).toEqual({kind:'status',status:expect.stringMatching(/^(succeeded|failed|interrupted|cancelled|waiting-input|waiting-quota)$/),project:expect.any(Boolean)});
      else {
        expect(row).toEqual({kind:'attention',agent:expect.stringMatching(/^(codex|other)$/),
          status:expect.stringMatching(/^(question|permission|review|failed|cancelled|succeeded|running|idle)$/),pending:expect.any(Number),
          ...('ref' in row && {ref:expect.stringMatching(/^[a-f0-9-]{36}$/)})});
        expect(Number.isInteger(row.pending) && row.pending!>=0 && row.pending!<=99).toBe(true);
      }
    }
    expect(wire(receipt).filter(item=>item.kind==='push-managed')).toHaveLength(1);

    // With the companion closed, keep Desktop hidden for the entire delivery.
    const opt=(enabled:boolean)=>desktop.evaluate(enabled=>window.arconte.preferences.update({
      notifications:{enabled,permission:true,task:true,question:true,update:false}
    }),enabled);
    await opt(true);
    const other=randomUUID();
    const ask=(text:string)=>desktop.evaluate(input=>window.arconte.chatInbox.send(input),
      {id:other,dispatchId:randomUUID(),projectId:null,client:'codex' as const,model,text,effort:'high' as const});
    const [asked]=await Promise.all([ask(request),(async()=>{
      const push=await surface(app,desktop,'[data-push="permission"]');
      await expect(push.locator('#push-detail')).toContainText(lang==='es'?'cuota':'quota');
      await expect(push.locator('body')).not.toContainText(request);
      await expect(push.locator('body')).not.toContainText('Cuenta de prueba');
      await expect(push.locator('#always')).toBeHidden();
      await screenshot(push,'push-permiso');
      await push.locator('#push-open').evaluate(el=>(el as HTMLButtonElement).click());
      await expect(push.locator('#push-open')).toBeVisible();
      await push.locator('#push-open').click();
      await expect(push.locator('#content')).toContainText(request);
      await expect(push.locator('#deny')).toBeFocused();
      await expect(push.locator('#always')).toBeVisible();
      await screenshot(push,'push-ampliado');
      expect((await ledger()).sent).toHaveLength(4);
      await push.locator('#confirm').click({noWaitAfter:true});
    })()]);
    expect(asked.turns[0]?.output).toBe(question);
    const questionPush=await surface(app,desktop,'[data-push="question"]');
    await expect(questionPush.locator('body')).not.toContainText(question);
    await screenshot(questionPush,'push-pregunta');
    await questionPush.locator('#push-open').click({noWaitAfter:true});
    const panel=await surface(app,desktop,'#reply:visible');
    await expect(panel.locator('#text')).toHaveText(question);
    await panel.locator('#reply').fill(reply);
    await panel.locator('#send').click();
    await decide('confirm', 'Naranja');
    const done=await surface(app,desktop,'[data-push="task"]');
    await expect(done.locator('#push-title')).toContainText(lang==='es'?'Trabajo terminado':'Work complete');
    await screenshot(done,'push-fin');
    await opt(false);
    await expect.poll(()=>done.isClosed() && panel.isClosed()).toBe(true);
    expect((await read()).find(t=>t.id===other)?.turns.at(-1)?.output).toBe(answer);
    await opt(true);
    const [rejected]=await Promise.all([ask(deniedText),(async()=>{
      const toast=await surface(app,desktop,'[data-push="permission"]');
      await toast.locator('#push-deny').click({noWaitAfter:true});
    })()]);
    expect(rejected.turns.at(-1)?.status).toBe('failed');
    await opt(false);
    expect(await hidden()).toBe(true);
    expect((await ledger()).sent).toHaveLength(6);
    expect((await ledger()).blocked).toBe(0);
    await desktop.evaluate(notifications=>window.arconte.preferences.update({notifications}),
      {...alerts,permission:false,update:true});
    const notice=await surface(app,desktop,'[data-push="update"]');
    await expect(notice.locator('#push-detail')).toContainText('1.1.0');
    await expect(notice.locator('body')).not.toContainText('Hidden test marker');
    await screenshot(notice,'push-version');
    await notice.locator('#push-open').click({noWaitAfter:true});
    await expect.poll(()=>notice.isClosed()).toBe(true);
    await expect(desktop.locator('#settings-notifications')).toBeVisible();
    await expect(desktop.locator('.push-preferences')).toContainText('1.1.0');
    await expect(desktop.getByTestId('push-update')).toBeChecked();
    await desktop.getByTestId('push-disable').click();
    await expect(desktop.getByTestId('push-enable')).toBeVisible();
    expect((await ledger()).blocked).toBe(0);
  } finally {
    if (instance) {
      const desktop = instance.windows().find(w=>w.url().startsWith('file:'));
      await desktop?.evaluate(id=>window.arconte.chatInbox.cancel(id),id).catch(()=>{});
      await instance.close();
    }
    const now = await lstat(root,{bigint:true});
    if (!now.isDirectory() || now.isSymbolicLink() || now.dev!==identity.dev || now.ino!==identity.ino ||
        await realpath(root)!==root || !/^arconte-bar-center-[a-z0-9]{6}$/i.test(relative(base,root))) {
      throw Error('La carpeta de prueba cambió de identidad.');
    }
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});
