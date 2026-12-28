import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cp, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { openSettings } from './helpers/routes.ts';

// La entrada de prueba carga el Main compilado sin modificarlo. Sin sustitución de IPC,
// preferencias ni ventanas. La Barra opcional no está instalada en este perfil.
const bootstrap = String.raw`
const {app} = require('electron');
const {HOME,APPDATA,ARCONTE_DATA_DIR} = process.env;
if (!HOME || !APPDATA || !ARCONTE_DATA_DIR) throw Error('Falta el perfil temporal');
app.setPath('home', HOME);
app.setPath('appData', APPDATA);
const ledger = globalThis.pushAudit = {clients:0,network:0};
const proc = require('node:child_process');
for (const method of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']) {
  proc[method] = () => { ledger.clients++; throw Error('No se admiten clientes'); };
}
const blocked = () => { ledger.network++; throw Error('Prueba sin red'); };
globalThis.fetch = blocked;
require('node:net').Socket.prototype.connect = blocked;
require('node:tls').connect = blocked;
app.on('session-created', isolated => {
  isolated.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']}, (_details, reply) => {
    ledger.network++;
    reply({cancel:true});
  });
});
require('./out/main.cjs');
`;

async function launch(root:string) {
  const copy = join(root,'app');
  const home = join(root,'home'), temp = join(root,'tmp'), config = join(root,'appdata');
  for (const dir of [copy,home,temp,config]) await mkdir(dir);
  await cp(resolve('out'), join(copy,'out'), {
    recursive:true, force:false, errorOnExist:true,
    async filter(path) {
      if ((await lstat(path)).isSymbolicLink()) throw Error('No se admiten enlaces en out');
      return true;
    },
  });
  await writeFile(join(copy,'package.json'), JSON.stringify({name:'push-qa',version:'1.0.0',main:'guard.cjs'}));
  await writeFile(join(copy,'guard.cjs'),bootstrap);
  const env: Record<string,string> = {
    HOME:home, USERPROFILE:home, APPDATA:config, LOCALAPPDATA:config, TEMP:temp, TMP:temp, TMPDIR:temp,
    ARCONTE_DATA_DIR:join(root,'state'), ARCONTE_LANGUAGE:'es', PATH:dirname(await realpath(process.execPath)),
    CODEX_HOME:join(home,'codex'), CLAUDE_CONFIG_DIR:join(home,'claude'),
    ARCONTE_CLAUDE_MEMORY_ROOT:'none', ARCONTE_CODEX_MEMORY_ROOT:'none', ARCONTE_OPENCODE_MEMORY_ROOT:'none',
    ARCONTE_GEMINI_MEMORY_ROOT:'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT:'none',
  };
  for (const key of ['SystemRoot','WINDIR','SystemDrive','LANG','DISPLAY','XAUTHORITY']) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  return _electron.launch({args:[copy,'--disable-background-networking'],env});
}

test('Configuración · consentimiento para avisos locales, prueba aislada y desactivación por perfil', async ({}, info) => {
  test.setTimeout(90_000);
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base,'arconte-push-'));
  const identity = await lstat(root,{bigint:true});
  let instance: ElectronApplication | undefined;
  try {
    const app = instance = await launch(root);
    const page = await app.firstWindow();
    await page.getByTestId('nav-settings').waitFor();
    const project = join(root,'proyecto-nimbo');
    await mkdir(project);
    await writeFile(join(project,'documento-nimbo.txt'),'Marca privada NIMBO');
    await page.evaluate(dir=>window.arconte.acp.createProject('Proyecto NIMBO',dir),project);
    const control = (key:string)=>page.getByTestId('push-'+key);
    const read = ()=>page.evaluate(async ()=>(await window.arconte.preferences.get()).notifications);
    const defaults = {enabled:false,task:true,question:true,permission:true,update:false};
    const selected = {...defaults,enabled:true,task:false,update:true};
    // La casilla cambia al guardarse y el foco vuelve al pintar la ventana. Con la sesión de Windows bloqueada, los dos llegan después del clic.
    const toggle = async (key:string,on:boolean) => {
      await control(key).click();
      await expect(control(key)).toBeChecked({checked:on});
    };
    const visible = async () => {
      await openSettings(page,'bar-shortcuts');
      await expect(page.locator('#settings-notifications')).toBeVisible();
    };
    const blocked = async () => {
      const count = app.windows().length;
      const allowed = await page.evaluate(()=>window.arconte.systemBar.testNotification!());
      expect(allowed).toBe(false);
      expect(app.windows()).toHaveLength(count);
      if (await control('test').isVisible()) await expect(control('test')).toBeDisabled();
    };
    await visible();
    expect(await read()).toEqual(defaults);
    await blocked();
    await control('enable').click();
    await expect(control('confirm')).toBeVisible();
    expect(await read()).toEqual(defaults);
    await control('confirm').scrollIntoViewIfNeeded();
    await expect(control('confirm')).toBeInViewport({ratio:1});
    await page.screenshot({path:info.outputPath('push-consentimiento.png'),animations:'disabled'});
    await control('decline').click();
    await expect(control('confirm')).toBeHidden();
    await expect(page.locator('#settings-notifications')).toBeFocused();
    expect(await read()).toEqual(defaults);
    await blocked();
    await control('enable').press('Enter');
    await control('confirm').press('Enter');
    await expect.poll(read).toEqual({...defaults,enabled:true});
    for (const kind of ['task','question','permission'] as const) await expect(control(kind)).toBeChecked();
    await expect(control('update')).not.toBeChecked();
    await toggle('task',false);
    await expect.poll(read).toEqual({...defaults,enabled:true,task:false});
    await toggle('update',true);
    await expect.poll(read).toEqual(selected);

    // Volver a entrar carga las preferencias a través de Main, sin depender del estado de React.
    await page.reload();
    await visible();
    await expect(control('disable')).toBeVisible();
    await expect(control('task')).not.toBeChecked();
    for (const kind of ['question','permission','update'] as const) await expect(control(kind)).toBeChecked();
    expect(await read()).toEqual(selected);
    await page.screenshot({path:info.outputPath('push-preferencias.png'),animations:'disabled'});
    const opened = app.waitForEvent('window',{timeout:10000});
    await control('test').click();
    const toast: Page = await opened;
    await expect(toast.locator('[data-push="test"]')).toBeVisible();
    await expect(toast.locator('#push-title')).toHaveText(/\S/);
    await toast.screenshot({path:info.outputPath('push-local.png'),animations:'disabled'});
    const sample = await toast.evaluate(()=>({
      text:document.body.innerText, api:typeof window.arconte,
      node:typeof (window as Window & {require?:unknown}).require,
      overflow:document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }));
    expect(sample).toMatchObject({api:'undefined',node:'undefined',overflow:false});
    expect(sample.text).not.toMatch(/nimbo/i);
    expect(sample.text).not.toContain(root);
    await toast.locator('#push-close').click({noWaitAfter:true});
    await expect.poll(()=>toast.isClosed()).toBe(true);

    // Simulate the Electron event without changing the Windows session.
    const second = app.waitForEvent('window',{timeout:10000});
    await control('test').click();
    const visibleAtLock = await second;
    await expect(visibleAtLock.locator('#push-open')).toBeVisible();
    await app.evaluate(({powerMonitor})=>{powerMonitor.emit('lock-screen');});
    await expect.poll(()=>visibleAtLock.isClosed()).toBe(true);
    expect(await page.evaluate(()=>window.arconte.systemBar.testNotification!())).toBe(false);
    await app.evaluate(({powerMonitor})=>{powerMonitor.emit('unlock-screen');});

    await control('disable').click();
    const disabled = {...selected,enabled:false};
    await expect.poll(read).toEqual(disabled);
    await page.reload();
    await visible();
    await expect(control('enable')).toBeVisible();
    expect(await read()).toEqual(disabled);
    await blocked();
    expect(await app.evaluate(()=>(globalThis as typeof globalThis & {
      pushAudit: {clients:number;network:number}
    }).pushAudit)).toEqual({clients:0,network:0});
  } finally {
    await instance?.close();
    const now = await lstat(root,{bigint:true});
    if (!now.isDirectory() || now.isSymbolicLink() || now.dev!==identity.dev || now.ino!==identity.ino ||
        await realpath(root)!==root || !/^arconte-push-[a-z0-9]{6}$/i.test(relative(base,root))) {
      throw Error('Cambió la identidad del perfil temporal.');
    }
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});
