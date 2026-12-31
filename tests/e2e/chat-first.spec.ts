import { expectProject, openMore, pickMode, pickProject, startText } from './helpers/chat-shell.ts';
import { _electron, expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { InboxRequest, InboxThread } from '../../packages/contracts/src/chat-inbox.ts';

async function launch(dir:string, folder:string, project='') {
  const executablePath = process.env.ARCONTE_E2E_EXECUTABLE;
  const app=await _electron.launch({executablePath,args:executablePath?[]:['.'],env:{...process.env,
    ARCONTE_DATA_DIR:dir,ARCONTE_CODEX_MEMORY_ROOT:'none', ARCONTE_CLAUDE_MEMORY_ROOT:'none',
    ARCONTE_GEMINI_MEMORY_ROOT:'none', ARCONTE_ANTIGRAVITY_MEMORY_ROOT:'none', ARCONTE_OPENCODE_MEMORY_ROOT:'none'}});
  try {
    const page=await app.firstWindow();
    await app.evaluate(({ipcMain,dialog}, path)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]});
      for (const key of ['arconte:codex','arconte:cli-agent']) {
        ipcMain.removeHandler(key);
        ipcMain.handle(key,(_,method:string)=>{
          if(method==='snapshot') return {available:true,busy:false,runs:[],dispatches:[],hasMore:false};
          if(method==='listModels') return {models:[],cliVersion:'prueba'};
          if(method==='listOutputs') return [];
          throw Error('Cliente deshabilitado en la prueba.');
        });
      }
    },folder);
    await page.setViewportSize({width:1440,height:930});
    await expect(page.getByTestId('nav-direct-chat')).toHaveAttribute('aria-current','page');
    await expect(page.getByTestId('inbox-prompt')).toBeEditable();
    await expectProject(page, project);
    return {app,page};
  } catch(error) { await app.close();throw error; }
}
async function temporary(run:(dir:string,folder:string)=>Promise<void>) {
  const root=await mkdtemp(join(tmpdir(),'arconte-chat-first-'));
  try {
    const folder=join(root,'Atlas');
    await mkdir(folder);
    await writeFile(join(folder,'README.md'),'# Atlas\nRegistro ficticio de rutas.');
    await run(join(root,'profile'),folder);
  } finally {await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
}

async function create(page:Page) {
  await page.getByTestId('inbox-prompt').fill('Crea un proyecto llamado Atlas');
  await expect(page.getByTestId('chat-intent')).toContainText('Atlas');
  await page.getByTestId('inbox-send').click();
  const dialog=page.getByRole('dialog');
  await expect(dialog.getByLabel('Nombre del proyecto')).toHaveValue('Atlas');
  await dialog.getByRole('button',{name:'Elegir carpeta'}).click();
  await dialog.getByTestId('chat-project-confirm').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('chat-project')).not.toHaveAttribute('data-project', '');
}
test('Inicio en Chat · proyecto por texto, contexto explícito, menciones y borradores',async({},info)=>{
  await temporary(async(dir,folder)=>{
    const {page,app}=await launch(dir,folder);
    try {
      const el=(id:string)=>page.getByTestId(id);
      await el('inbox-prompt').focus();
      await page.screenshot({animations:'disabled',path:info.outputPath('inicio.png')});
      await el('inbox-prompt').fill('¿De qué es el proyecto?');
      await expect(el('chat-intent')).toContainText('aún no tiene proyecto');
      await expect(el('inbox-send')).toBeDisabled();
      await el('new-free-chat').click();
      await expect(el('inbox-prompt')).toHaveValue('');
      await create(page);
      await pickMode(page, 'direct');
      await el('chat-prompt').fill('Dime de qué trata el proyecto?');
      await expect(el('chat-send')).toBeDisabled();
      await el('chat-intent').getByRole('button',{name:'README.md'}).waitFor();
      await page.screenshot({animations:'disabled',path:info.outputPath('contexto.png')});
      await el('chat-intent').getByRole('button',{name:'README.md'}).click();
      await expect(el('chat-intent')).toHaveCount(0);
      await expect(page.locator('.chat-file:visible').first()).toContainText('README.md');
      const projectId=(await page.getByTestId('chat-project').getAttribute('data-project'))!;
      await el('new-free-chat').click();
      await expectProject(page, projectId);
      await expect(startText(page)).toHaveValue('');
      await expect(el('chat-prompt')).toBeHidden();
      await expect(page.locator('.chat-file:visible')).toHaveCount(0);
      await pickProject(page, '');
      await el('chat-library').click();
      await page.getByRole('dialog').getByRole('button',{name:/De qué es el proyecto/}).click();
      await expect(el('inbox-prompt')).toHaveValue('¿De qué es el proyecto?');
      const task='@Codex revisa el código. @Claude propone pruebas.';
      await el('inbox-prompt').fill(task);
      await page.getByRole('button',{name:'Trabajar con agentes'}).click();
      const dialog=page.getByRole('dialog');
      await dialog.getByLabel('Proyecto de destino').selectOption({label:'Atlas'});
      await dialog.getByTestId('chat-project-confirm').click();
      await expectProject(page, projectId);
      await expect(startText(page)).toHaveValue(task);
      expect(await page.evaluate(()=>window.arconte.chatInbox.list())).toEqual([]);
    } finally {await app.close();}
  });
});

test('Historial · guarda en el perfil temporal, traslada y vuelve a abrir después de reiniciar',async({},info)=>{
  test.setTimeout(60000);
  await temporary(async(dir,folder)=>{
    let {page,app}=await launch(dir,folder);
    try {
      const id=await page.evaluate(async path=>{
        const project=await window.arconte.acp.createProject('Atlas',path);
        await window.arconte.chatInbox.importThread(crypto.randomUUID(),null,
          [{client:'claude',text:'Comparar rutas del norte',output:'Hay dos opciones de prueba.'}]);
        return project.id;
      },folder);
      await page.getByTestId('nav-direct-chat').click();
      await expectProject(page, '');
      await page.getByTestId('chat-inbox').getByRole('button',{name:/Comparar rutas/}).click();
      const more=await openMore(page);
      await more.getByRole('button',{name:'Guardar en favoritos'}).click();
      await expect(more.getByRole('button',{name:'Quitar de favoritos'})).toHaveAttribute('aria-pressed','true');
      await page.keyboard.press('Escape');
      const text=page.getByTestId('inbox-prompt');
      await text.fill('Conserva el borrador por favor');
      await (await openMore(page)).getByRole('button',{name:'Mover chat',exact:true}).click();
      const dialog=page.getByRole('dialog');
      await dialog.getByLabel('Proyecto de destino').selectOption(id);
      await dialog.getByTestId('chat-project-confirm').click();
      await expectProject(page, id);
      await expect(text).toHaveValue('Conserva el borrador por favor');
      await page.getByTestId('chat-library').click();
      await page.getByRole('dialog').getByRole('searchbox').fill('Conserva el borrador');
      await page.getByRole('dialog').getByRole('button',{name:/Comparar rutas/}).click();
      await expect(text).toHaveValue('Conserva el borrador por favor');
      await app.close();
      // Quedaba un mensaje sin enviar: ARCONTE vuelve a ese chat con su texto.
      ({page,app}=await launch(dir,folder,id));
      await expect(page.getByTestId('inbox-prompt')).toHaveValue('Conserva el borrador por favor');
      await page.getByTestId('chat-library').click();
      await page.getByRole('searchbox',{name:'Buscar en conversaciones'}).fill('opciones');
      await page.getByRole('dialog').getByRole('button',{name:'Favoritos'}).click();
      const match=page.getByRole('dialog').getByRole('button',{name:/Comparar rutas/});
      await expect(match).toContainText('Atlas');
      await page.getByRole('dialog').getByRole('button',{name:'Por proyecto'}).click();
      await expect(page.getByRole('dialog').getByRole('heading',{name:'Atlas'})).toBeVisible();
      await page.screenshot({animations:'disabled',path:info.outputPath('historial.png')});
      await match.click();
      await expectProject(page, id);
      await expect(page.getByRole('log',{name:'Conversación'})).toContainText('Hay dos opciones');
      await page.getByTestId('inbox-prompt').fill('Mueve este chat al proyecto Atlas');
      await page.getByTestId('inbox-send').click();
      await expect(page.getByTestId('chat-project-confirm')).toBeDisabled();
      await page.getByLabel('Proyecto de destino').selectOption('-');
      await page.getByTestId('chat-project-confirm').click();
      await expectProject(page, '');
      await expect(page.getByTestId('inbox-prompt')).toHaveValue('');
    } finally {await app.close();}
  });
});

type State=typeof globalThis & {pendingInbox:()=>void; calls:number};
test('Chat libre · los proyectos pueden fallar sin bloquear el historial ni reenviar un turno sin acuse',async()=>{
  await temporary(async(dir,folder)=>{
    const {page,app}=await launch(dir,folder);
    try {
      await app.evaluate(({ipcMain})=>{
        ipcMain.removeHandler('arconte:acp');
        ipcMain.handle('arconte:acp',()=>{throw Error('No se pudo consultar la lista.');});
        const state=globalThis as State;
        state.calls=0;
        let interrupted=false;
        ipcMain.removeHandler('arconte:chat-inbox');
        ipcMain.handle('arconte:chat-inbox',(_,method)=>{
          if(method==='list' && !interrupted) return [];
          if(method==='send') state.calls++;
          interrupted=method==='send';
          throw Error('Sin confirmación.');
        });
      });
      await page.getByTestId('new-free-chat').click();
      await expect(page.getByTestId('chat-project')).toBeDisabled();
      await expect(page.getByTestId('chat-library')).toBeEnabled();
      const field=page.getByTestId('inbox-prompt');
      await field.fill('¿Qué es un eclipse?');
      await page.getByTestId('inbox-send').click();
      await expect(field).not.toBeEditable();
      await page.getByRole('button',{name:'Consultar estado',exact:true}).click();
      await page.getByRole('button',{name:'Recuperar texto sin enviar'}).click();
      await expect(field).toBeEditable();
      await expect(field).toHaveValue('¿Qué es un eclipse?');
      expect(await app.evaluate(()=> (globalThis as State).calls)).toBe(1);
    } finally {await app.close();}
  });
});
test('Mover chat · comprueba el destino si se pierde el acuse y deja el archivo en su proyecto',async()=>{
  await temporary(async(dir,folder)=>{
    const {page,app}=await launch(dir,folder);
    try {
      const projects=await page.evaluate(async([a,b])=>[
        (await window.arconte.acp.createProject('Norte',a!)).id,
        (await window.arconte.acp.createProject('Sur',b!)).id,
      ],[folder,await mkdtemp(join(folder,'sur-'))]);
      await app.evaluate(({ipcMain},[a,b])=>{
        const state=globalThis as State;
        state.calls=0;
        const row={id:'prueba',projectId:a,updatedAt:new Date().toISOString(),title:'Recorrido del sur',turns:[]};
        ipcMain.removeHandler('arconte:codex');
        ipcMain.handle('arconte:codex',(_,method)=>method==='chooseFile'?'README.md':{runs:[]});
        ipcMain.removeHandler('arconte:chat-inbox');
        ipcMain.handle('arconte:chat-inbox',(_,method,id,projectId)=>{
          if(method==='list') return [row];
          state.calls++;
          if(method==='move' && id===row.id && projectId===b) row.projectId=b;
          throw Error('Falta el acuse.');
        });
      },projects);
      await page.getByTestId('nav-direct-chat').click();
      await page.getByTestId('chat-inbox').getByRole('button',{name:/Recorrido del sur/}).click();
      await page.getByTestId('inbox-prompt').fill('Borrador del viaje');
      await page.getByRole('button',{name:'Adjuntar texto del proyecto'}).click();
      await expect(page.locator('.chat-file:visible')).toContainText('README.md');
      const prompt=page.getByTestId('inbox-prompt');
      await prompt.fill('/ayuda');
      await prompt.press('Enter');
      await expect(page.getByTestId('command-help')).toContainText('Sin envío');
      await expect(prompt).toHaveValue('');
      await expect(page.getByTestId('inbox-send')).toBeDisabled();
      await expect(page.locator('.chat-file:visible')).toContainText('README.md');
      expect(await app.evaluate(()=> (globalThis as State).calls)).toBe(0);
      await page.getByRole('button',{name:'Cerrar ayuda'}).click();
      await prompt.fill('Borrador del viaje');
      await (await openMore(page)).getByRole('button',{name:'Mover chat',exact:true}).click();
      await page.getByLabel('Proyecto de destino').selectOption(projects[1]!);
      await page.getByTestId('chat-project-confirm').click();
      await expectProject(page, projects[1]!);
      await expect(page.getByTestId('inbox-prompt')).toHaveValue('Borrador del viaje');
      await expect(page.locator('.chat-file:visible')).toHaveCount(0);
      expect(await app.evaluate(()=> (globalThis as State).calls)).toBe(1);
    } finally {await app.close();}
  });
});
function delayed({ipcMain}:Pick<typeof import('electron'),'ipcMain'>) {
  const state=globalThis as State;
  state.calls=0;
  const rows:InboxThread[]=[];
  ipcMain.removeHandler('arconte:chat-inbox');
  ipcMain.handle('arconte:chat-inbox',async(_,method:string,input:InboxRequest)=>{
    if(method==='list') return rows;
    if(method!=='send'||input.projectId!==null) throw Error('Operación no prevista');
    state.calls++;
    await new Promise<void>(resolve=>{state.pendingInbox=resolve;});
    const now=new Date().toISOString();
    const row:InboxThread={id:input.id,projectId:null,updatedAt:now,title:input.text,
      turns:[{...input,createdAt:now,status:'completed',output:'Respuesta de prueba.'}]};
    rows.push(row);
    return row;
  });
}
test('Chat sin carpeta · no reasigna un envío pendiente ni borra otro borrador',async({},info)=>{
  await temporary(async(dir,folder)=>{
    const {page,app}=await launch(dir,folder);
    try {
      await app.evaluate(delayed);
      const el=(id:string)=>page.getByTestId(id);
      await page.setViewportSize({width:390,height:812});
      const field=el('inbox-prompt');
      const menu=page.getByRole('button',{name:'Menú',exact:true});
      await expect(menu).toHaveAttribute('aria-expanded','false');
      await menu.click();
      await expect(page.getByRole('button',{name:'Organización',exact:true})).toBeVisible();
      await menu.click();
      await expect(el('inbox-send')).toBeInViewport();
      await field.fill('Compara dos técnicas de investigación');
      await page.screenshot({animations:'disabled',path:info.outputPath('estrecho.png')});
      const outside=await page.locator('.direct-workspace').evaluate(root=>Array.from(root.querySelectorAll('button,select,textarea')).filter(e=>{
        const r=e.getBoundingClientRect();return r.width && (r.x< -1 || r.right>innerWidth+1);
      }).map(e=>e.tagName));
      expect(outside).toEqual([]);
      await el('inbox-send').click();
      await expect(page.getByRole('button',{name:'Cancelar',exact:true})).toBeVisible();
      await el('chat-project').click();
      await expect(el('chat-create-project')).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expectProject(page, '');
      await page.setViewportSize({width:1280,height:860});
      await el('new-free-chat').click();
      await expect(field).toHaveValue('');
      await field.fill('Otro borrador');
      await app.evaluate(()=> (globalThis as State).pendingInbox());
      await expect(field).toHaveValue('Otro borrador');
      await el('chat-library').click();
      await page.getByRole('dialog').getByRole('button',{name:/Compara dos/}).click();
      await expect(page.getByRole('log',{name:'Conversación'})).toContainText('Respuesta de prueba.');
      await expect(field).toHaveValue('');
      expect(await app.evaluate(()=> (globalThis as State).calls)).toBe(1);
    } finally {await app.close();}
  });
});
