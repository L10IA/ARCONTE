import { expectProjects, openMore, pickMode, pickMore, pickProject, startText, stubLiveStart } from './helpers/chat-shell.ts';
import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Fixture = typeof globalThis & { savingsFixture: {
  unexpected: string[]; writes: unknown[]; reads: string[]; wrong: boolean; lost: boolean; slow: boolean;
} };

// The fixture never sends text and never calls an adapter. Only the synthetic profile has these handlers.
function install({ ipcMain }: Pick<typeof import('electron'), 'ipcMain'>) {
  const state: Fixture['savingsFixture'] = {unexpected: [], writes: [], reads: [], wrong: false, lost: false, slow: false};
  (globalThis as Fixture).savingsFixture = state;
  const projects = ['norte','sur'].map(id => ({ id, name:'Atlas', root:'C:/Ejemplo/' + id, preferences:{} }));
  const techniques = ['prompt-deduplication','verified-resume-summary','context-window-trim','demonstration-replay','worker-offload-routing'].map(id=>({id}));
  const authorizations: {projectId:string; techniqueId:string; status:string; authorizationId:string}[] = [];
  const usage = { beforeBytes: 440, afterBytes: 480, memories: 2, inputTokens: 45, cachedTokens: 15, outputTokens: 6, totalTokens: 51 };
  const now = new Date().toISOString();
  const thread = {id:'chat-1', projectId:'norte', title:'Revisar el plano', updatedAt:now,
    turns:[{client:'claude', output:'Revisión de ejemplo',text:'Compara el plano',dispatchId:'a',status:'completed',createdAt:now,
      efficiency:{...usage,cacheReadTokens:11,cacheCreationTokens:4}}]};
  for (const key of ['codex','cli-agent','acp','chat-inbox','chat-work','arconte-hub','authorized-savings']) {
    const channel = 'arconte:' + key;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (_event, method:string, arg) => {
      if (key === 'acp' && method === 'snapshot') return {projects,tasks:[],approvals:[],connections:[]};
      if (key === 'arconte-hub' && method === 'getSnapshot') return {knownProjects:projects};
      if (key === 'chat-inbox' && method === 'list') return [thread];
      if (key === 'chat-work' && method === 'snapshot') return arg !== 'norte' ? null : {
        id:'plan', projectId:arg, prompt:'Revisar el plano', files:[], status:'done', updatedAt:now,
        mode:'auto', agent:'codex', efficiency:{...usage,totalTokens:23,inputTokens:17},
        jobs:[{id:'encargo', agent:'claude-code', instruction:'Leer el plano', status:'done',
          model:'ejemplo',actions:[],summary:'Sin observaciones',
          efficiency:{...usage,memories:0,afterBytes:200,totalTokens:null,cachedTokens:null,inputTokens:null,outputTokens:0}}]};
      if (key === 'authorized-savings') {
        if (method === 'getSnapshot' || method === 'getProjectSummary') {
          state.reads.push(arg);
          if (state.slow && arg === 'norte') await new Promise(resolve => setTimeout(resolve,400));
          const projectId = state.wrong ? 'otro' : arg;
          if (method === 'getProjectSummary') return {projectId,totalComparisons:arg==='norte'?2:0,verifiedParityCount:arg==='norte'?1:0,
            degradedOrFailedCount:arg==='norte'?1:0,tokensSavedWithParity:-2,tokensSavedTotal:98,averageTokenSavingsPct:24.5};
          return {techniques,authorizations:authorizations.filter(a=>a.projectId===arg),
            comparisons:arg==='norte'?[0,1].map(i=>({projectId,techniqueId:techniques[i]!.id,comparisonId:String(i),evaluationSuiteId:'prueba',
              functionalParityPreserved:!i,totalTokensBaseline:200,totalTokensOptimized:i?100:202,tokensSaved:i?100:-2})):[]};
        }
        if (method === 'grantAuthorization' || method === 'revokeAuthorization') {
          state.writes.push(arg);
          const record = { ...arg, authorizationId:String(state.writes.length), status:'authorized' };
          if (method === 'grantAuthorization') authorizations.push(record);
          else for (const a of authorizations) {
            if (a.projectId===arg.projectId && a.techniqueId===arg.techniqueId) a.status='revoked';
          }
          if (state.lost) throw Error('Acuse interrumpido');
          return record;
        }
      }
      state.unexpected.push(key+'-'+method);
      throw Error('Operación no permitida en esta prueba.');
    });
  }
}

async function scenario(run: (app:ElectronApplication, page:import('@playwright/test').Page)=>Promise<void>) {
  const temp=await mkdtemp(join(tmpdir(),'arconte-ahorro-'));
  let app: ElectronApplication | undefined;
  try {
    const executablePath=process.env.ARCONTE_E2E_EXECUTABLE;
    app=await _electron.launch({executablePath,args:executablePath?[]:['.'],env:{...process.env,
      ARCONTE_DATA_DIR:join(temp,'estado'),ARCONTE_CODEX_MEMORY_ROOT:'none',ARCONTE_CLAUDE_MEMORY_ROOT:'none',
      ARCONTE_GEMINI_MEMORY_ROOT:'none',ARCONTE_ANTIGRAVITY_MEMORY_ROOT:'none',ARCONTE_OPENCODE_MEMORY_ROOT:'none'}});
    const page=await app.firstWindow();
    await page.getByTestId('nav-direct-chat').waitFor();
    page.setDefaultTimeout(5000);
    await app.evaluate(install);
    await stubLiveStart(app);
    await page.getByTestId('nav-direct-chat').click();
    await expect(page.getByTestId('inbox-prompt')).toBeEditable();
    await expectProjects(page, 2);
    await run(app,page);
    const state=await app.evaluate(()=>(globalThis as Fixture).savingsFixture);
    expect(state.unexpected).toEqual([]);
    expect(state.reads.every(id=>id==='norte'||id==='sur')).toBeTruthy();
  } finally {
    await app?.close();
    await rm(temp,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}

test('Ahorro · los permisos de Chat se conceden por proyecto, sin envío ni pérdida del borrador',async({}, info)=>{
  await scenario(async(app,page)=>{
    const id=(key:string)=>page.getByTestId(key);
    const dialog=page.getByRole('dialog',{name:'Memoria y ahorro'});
    const state=()=>app.evaluate(()=>(globalThis as Fixture).savingsFixture);
    await id('inbox-prompt').fill('Mi borrador');
    await (await openMore(page)).getByTestId('chat-savings').press('Enter');
    await expect(dialog).toContainText('Sin proyecto');
    await expect(dialog.getByRole('button',{name:/Autorizar/})).toHaveCount(0);
    expect((await state()).reads).toHaveLength(0);
    await page.keyboard.press('Escape');
    await expect(id('chat-more')).toBeFocused();
    await expect(id('inbox-prompt')).toHaveValue('Mi borrador');
    await pickProject(page, 'norte');
    await expect(startText(page)).toHaveValue('Mi borrador');
    await pickMore(page, 'chat-savings');
    await expect(dialog).toContainText('C:/Ejemplo/norte');
    await expect(dialog).toContainText('0 de 3 permisos');
    expect((await state()).writes).toHaveLength(0);
    await expect(dialog.getByTestId('savings-summary')).toContainText('2 tokens más');
    await expect(dialog.getByTestId('savings-summary')).toContainText('1 sin equivalencia');
    await dialog.getByRole('button',{name:'Autorizar Evitar repeticiones'}).click();
    await expect(dialog).toContainText('Permiso concedido');
    const limit=dialog.locator('#savings-trim-ratio');
    const trim=dialog.getByRole('button',{name:'Autorizar Compactar el contexto'});
    await limit.fill('91');
    await expect(trim).toBeDisabled();
    await limit.fill('0');
    await expect(trim).toBeDisabled();
    await limit.fill('12,5');
    await trim.press('Enter');
    await expect(dialog).toContainText('12.5 %');
    await dialog.getByRole('button',{name:'Autorizar Recordar hechos del proyecto'}).click();
    await expect(dialog).toContainText('Recordar hechos del proyecto · Permiso concedido');
    await expect(dialog.getByRole('button',{name:'Cerrar'})).toBeInViewport({ratio:1});
    await page.screenshot({path:info.outputPath('permisos-chat.png')});
    await dialog.getByRole('button',{name:'Retirar permiso para Recordar hechos del proyecto'}).click();
    await expect(dialog).toContainText('Permiso retirado');
    await page.keyboard.press('Escape');
    await expect(startText(page)).toHaveValue('Mi borrador');
    expect((await state()).writes).toEqual([
      {projectId:'norte',techniqueId:'prompt-deduplication'},
      {projectId:'norte',techniqueId:'context-window-trim',maxContextTrimRatio:0.125},
      {projectId:'norte',techniqueId:'verified-resume-summary'},
      {projectId:'norte',techniqueId:'verified-resume-summary'},
    ]);
    await pickMore(page, 'chat-savings');
    await expect(dialog).toContainText('2 de 3 permisos');
    await page.setViewportSize({width:390,height:750});
    await page.emulateMedia({forcedColors:'active'});
    expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
    await page.screenshot({path:info.outputPath('permisos-390.png')});
  });
});

test('Ahorro · el buscador no abre clientes y un acuse perdido exige volver a leer',async({},info)=>{
  await scenario(async(app,page)=>{
    await page.getByTestId('nav-settings').click();
    const search=page.getByLabel('Buscar ajustes');
    await search.fill('ahorro de tokens');
    await search.press('Enter');
    await expect(page.locator('#settings-savings')).toBeFocused();
    const panel=page.getByTestId('authorized-savings-section');
    const project=panel.locator('#savings-project');
    await expect(project).toBeVisible();
    await expect(project.locator('option')).toHaveCount(3);
    await app.evaluate(()=>{ (globalThis as Fixture).savingsFixture.slow=true; });
    await project.selectOption('norte');
    await expect.poll(()=>app.evaluate(()=>(globalThis as Fixture).savingsFixture.reads.length)).toBe(2);
    await project.selectOption('sur');
    await expect(panel).toContainText('Aún no hay comparaciones');
    await page.waitForTimeout(500); // The first pair deliberately returns after the second.
    await expect(panel).not.toContainText('2 tokens más');
    await expect(panel.locator('.savings-project')).toContainText('Ejemplo/sur');
    await app.evaluate(()=>{ (globalThis as Fixture).savingsFixture.lost=true; });
    await panel.getByRole('button',{name:'Autorizar Compactar el contexto'}).click();
    await expect(panel.getByRole('alert')).toContainText('No pudimos confirmar');
    await expect(panel.getByTestId('savings-grant-btn')).toHaveCount(0);
    const refresh=panel.getByRole('button',{name:'Actualizar'});
    await refresh.click();
    await expect(panel).toContainText('Límite autorizado · 25 %');
    await page.locator('#settings-savings').evaluate(el=>el.scrollIntoView({block:'start'}));
    await page.screenshot({path:info.outputPath('permisos-ajustes.png')});
    await app.evaluate(()=>{ (globalThis as Fixture).savingsFixture.wrong=true; });
    await refresh.click();
    await expect(panel.getByRole('alert')).toContainText('No se pudieron consultar');
    await expect(panel.getByTestId('savings-summary')).toHaveCount(0);
    expect(await app.evaluate(()=>(globalThis as Fixture).savingsFixture.writes)).toEqual([
      {projectId:'sur',techniqueId:'context-window-trim'},
    ]);
  });
});

test('Consumo por respuesta y encargo · más bytes, caché incluida y totales desconocidos',async({},info)=>{
  await scenario(async(app,page)=>{
    await page.getByTestId('chat-inbox').getByRole('button',{name:/Revisar el plano/}).click();
    const usage=page.getByTestId('chat-usage').filter({visible:true});
    await expect(usage.locator('summary')).toContainText('51 tokens');
    await usage.locator('summary').click();
    await expect(usage).toContainText('40 más');
    await expect(usage).toContainText('2 referencias');
    await expect(usage).toContainText('Entrada45');
    await expect(usage).toContainText('En caché15');
    await expect(usage).toContainText('Fuera de caché30');
    await expect(usage).toContainText('Leídos de caché11');
    await expect(usage).toContainText('Guardados en caché4');
    await expect(usage).toBeInViewport({ratio:0.95});
    await page.screenshot({path:info.outputPath('consumo-respuesta.png')});
    await pickMode(page, 'auto');
    const plan=page.getByTestId('plan-usage');
    await expect(plan).toContainText('23 tokens');
    await plan.locator('summary').click();
    await expect(plan).toContainText('no distingue lecturas');
    await expect(plan).not.toContainText('Leídos de caché');
    const job=page.getByTestId('work-job');
    await job.locator(':scope > summary').click();
    await expect(usage).toContainText('Total no informado');
    await usage.locator('summary').click();
    await expect(usage).toContainText('EntradaSin dato');
    await expect(usage).toContainText('Salida0');
    await expect(usage).toContainText('240 menos');
    await expect(usage).not.toContainText('23 tokens');
    await page.screenshot({path:info.outputPath('consumo-encargo.png')});
    expect(await app.evaluate(()=>(globalThis as Fixture).savingsFixture.writes)).toHaveLength(0);
  });
});
