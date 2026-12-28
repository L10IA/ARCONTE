import {app,BrowserWindow,dialog,ipcMain,powerMonitor,safeStorage,session} from 'electron';
import {mkdirSync,existsSync,mkdtempSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {assertPlainDirectory} from '../../packages/storage/src/acp-workspace-store.ts';
import {bruma} from '../../apps/desktop/src/main/lienzo-11/bruma.ts';
import {Recovery11} from '../../packages/core/src/lienzo-11-recovery.ts';
import {deviceBridge11} from '../../apps/desktop/src/main/lienzo-11/devices.ts';
import {projectBridge11} from './projects.ts';
import {providers11} from '../../apps/desktop/src/main/lienzo-11/providers.ts';
import {DirectSession11,type Client11,type Provider11,type Send11} from '../../packages/core/src/lienzo-11-direct.ts';

declare const ORIGINALS:Record<string,string>;
declare const QA_PROFILE:string;
declare const TEST_CLIENT:boolean;
const local=process.env.LOCALAPPDATA!;
const profile=QA_PROFILE||join(local,'ARCONTE-LIENZO-11');
const desktop=QA_PROFILE?join(profile,'desktop-example'):join(local,'ARCONTE','state');
function folder(path:string){
  if(!existsSync(path))mkdirSync(path,{mode:0o700});
  assertPlainDirectory(path);return path;
}
assertPlainDirectory(local);
folder(profile);
app.setName('LIENZO 1.1');
app.setPath('userData',folder(join(profile,'editor')));
const dataRoot=folder(join(profile,'state'));
const url=pathToFileURL(join(__dirname,'LIENZO-Unificado.html')).href;
const available=app.requestSingleInstanceLock();
let main:BrowserWindow|null=null;
if(!available)app.quit();
else{
  app.on('second-instance',()=>{main?.restore();main?.focus();});
  app.on('window-all-closed',()=>app.quit());
  void app.whenReady().then(start).catch(()=>{console.error('No se pudo iniciar el perfil independiente de LIENZO.');app.exit(1);});
}

function start(){
  session.defaultSession.setPermissionRequestHandler((_wc,_permission,done)=>done(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_e,done)=>done({cancel:true}));
  const win=main=new BrowserWindow({title:'LIENZO 1.1',width:1480,height:940,minWidth:380,minHeight:540,backgroundColor:'#14171d',
    autoHideMenuBar:true,show:false,webPreferences:{backgroundThrottling:!QA_PROFILE,sandbox:true,nodeIntegration:false,contextIsolation:true,webSecurity:true,
      webviewTag:false,devTools:!!QA_PROFILE,preload:join(__dirname,'sandbox.cjs')}});
  const source={template:bruma.prototypes[0]!,brand:bruma.brand,assets:ORIGINALS};
  const cipher={
    isAvailable:()=>safeStorage.isEncryptionAvailable(),
    encrypt:(v:string)=>safeStorage.encryptString(v),decrypt:(v:Buffer)=>safeStorage.decryptString(v)
  };
  const drafts=new Recovery11(dataRoot,source,cipher);
  // A new Windows profile may encrypt in memory several seconds before
  // Chromium has committed its profile state. Never report success early.
  const localState=join(app.getPath('userData'),'Local State');
  if(process.platform==='win32'&&cipher.isAvailable()){
    try{cipher.encrypt('LIENZO 1.1');}catch{/* Edits stay local until protection is available. */}
  }
  let generation=0;
  async function ensureProfile(given:number){
    if(process.platform==='win32'){
      for(let i=0;!existsSync(localState);i++){
        if(given!==generation||i>=150)throw Error('No se pudo confirmar la protección del perfil.');
        await new Promise(r=>setTimeout(r,100));
      }
    }
    if(given!==generation)throw Error('El documento cambió antes de completar la copia.');
  }
  let discard=false,canUpdate=false;
  function ensureDraft(){
    if(!canUpdate||discard)throw Error('No se pudo comprobar la copia local. Se conserva sin cambios.');
  }
  const wc=win.webContents;
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  wc.on('will-prevent-unload',event=>{
    const choice=QA_PROFILE?1:dialog.showMessageBoxSync(win,{type:'warning',title:'LIENZO 1.1',
      buttons:['Seguir editando','Descartar y cerrar'],defaultId:0,cancelId:0,
      message:canUpdate?'Hay cambios sin guardar. Si los descartas, también se borrará la copia de recuperación.':
        'Descartar elimina los cambios de esta sesión. La copia que no se pudo leer se conservará.'});
    if(choice===1){
      try{generation++;if(canUpdate)drafts.clear();discard=true;event.preventDefault();}
      catch{if(!QA_PROFILE)dialog.showErrorBox('LIENZO 1.1','No se pudo retirar la copia. Guarda un editable antes de cerrar.');}
    }
  });
  wc.on('will-navigate',e=>e.preventDefault());
  wc.on('will-attach-webview',e=>e.preventDefault());
  const isolated=mkdtempSync(join(profile,'turno-'));
  const native=providers11(isolated);
  const direct=TEST_CLIENT?new DirectSession11(async opt=>{
    const permit=await opt.authorizeDispatch({key:'a'.repeat(64),label:'test'},opt.signal);
    if(!permit)throw Error('Sin permiso.');
    opt.beforeSend();permit();
    const input=JSON.parse(opt.prompt.split('\n').at(-1)!);
    if(input.peticion==='Esperar')await new Promise(r=>setTimeout(r,1200));
    const output=input.pages?{choices:input.pages.map((p:{options:[string,number][]})=>p.options[0]![0])}:input.shapes?{pieces:input.shapes.map((s:{id:string;hint:string;text:string;to:number})=>({
      id:s.id,kind:s.hint,text:s.id==='1.1'?'Caminata guiada':s.text,to:s.to}))}:
      input.peticion==='Inválida'?{changes:{'Destino 1':'otro'}}:{changes:{'Texto 1':input.peticion==='Cambia el título de nuevo'?'Visita nocturna':opt.resume?'Retomar la visita':'Explorar el lago'}};
    return {session:opt.resume??crypto.randomUUID(),model:'test',output:JSON.stringify(output)};
  }):new DirectSession11(native.run);
  const clients=():Client11[]=>TEST_CLIENT?
    [{id:'claude',name:'Cliente de prueba',available:true,models:[{id:'test',name:'Simulado'}]}]:native.clients();
  const project=projectBridge11(dataRoot,desktop,source,cipher,available);
  const devices=deviceBridge11(source,!!QA_PROFILE);
  const actions={
    ...devices,
    recover:()=>{
      canUpdate=false;
      const value=drafts.read();
      canUpdate=true;
      return value;
    },
    backup:async(raw:string,page:string)=>{
      ensureDraft();
      await ensureProfile(++generation);
      ensureDraft();
      return drafts.write(raw,page);
    },
    clearBackup:()=>{ensureDraft();generation++;drafts.clear();},
    clients,models:()=>TEST_CLIENT?[]:native.catalog(),
    choose:(provider:Provider11,model:string,scope:string)=>direct.choose(provider,model,scope,clients()),
    disconnect:()=>direct.disconnect(),
    send:(input:Send11)=>direct.send(input),
    ...project,
    async save(...args:Parameters<typeof project.save>){
      const version=await project.save(...args);
      if(!args[2]||args[2].copy)direct.disconnect();
      return version;
    },
    async open(...args:Parameters<typeof project.open>){
      const entry=await project.open(...args);
      direct.disconnect();
      return entry;
    }
  };
  ipcMain.handle('lienzo11:call',async(e,key:unknown,args:unknown)=>{
    if(e.sender!==wc||!e.senderFrame||e.senderFrame!==wc.mainFrame||e.senderFrame.url!==url||
      typeof key!=='string'||!Object.hasOwn(actions,key)||!Array.isArray(args)||args.length>3)throw Error('Origen no autorizado.');
    try{
      const fn=actions[key as keyof typeof actions] as (...a:unknown[])=>unknown;
      return {ok:true,value:await fn(...args)};
    }catch(error){
      const text=error instanceof Error?error.message:'';
      const safe=text.length<250&&!/[\\/]|@|[\r\n]/.test(text)&&/^(El |Esta |Este |La |Ya |Revisa |Selecciona |No |Abre |Vuelve |Comprueba |Cambió |Inicia |Se |Usa |Codex |Claude |Hay |Elige )/.test(text);
      return {ok:false,error:safe?text:'No se pudo completar la operación. Comprueba el destino y el estado del cliente.'};
    }
  });
  wc.on('did-start-navigation',(_e,_url,_inPlace,isMainFrame)=>{if(isMainFrame){generation++;devices.revokeQR();direct.disconnect();discard=false;canUpdate=false;}});
  wc.on('render-process-gone',devices.revokeQR);
  powerMonitor.on('suspend',devices.revokeQR);
  powerMonitor.on('lock-screen',devices.revokeQR);
  win.once('closed',()=>{
    powerMonitor.off('suspend',devices.revokeQR);
    powerMonitor.off('lock-screen',devices.revokeQR);
  });
  win.on('closed',()=>{devices.revokeQR();main=null;direct.disconnect();try{rmdirSync(isolated);}catch{/* Retain any unexpected file. */}});
  win.once('ready-to-show',()=>{if(!QA_PROFILE)win.show();});
  return win.loadURL(url);
}
