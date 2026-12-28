'use strict'
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs')
const deps=process.env.LIENZO_NODE_MODULES
const {_electron}=require(path.join(deps,'playwright'))
const out=path.resolve(process.argv[2])
const profile=fs.readFileSync(path.join(out,'qa-profile.txt'),'utf8')
async function launch(file='ensayo.cjs'){
 assert.equal(path.dirname(profile).toLowerCase(),path.join(process.env.LOCALAPPDATA,'ARCONTE-LIENZO-11-LAB').toLowerCase())
 assert(!fs.lstatSync(profile).isSymbolicLink())
 const app=await _electron.launch({executablePath:path.join(deps,'electron','dist','electron.exe'),
   args:[path.join(out,file),'--user-data-dir='+path.join(profile,'editor'),'--disable-background-timer-throttling',
    '--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows'],timeout:35000})
 try{
 const p=await app.firstWindow({timeout:12000})
 p.setDefaultTimeout(18000)
 await p.waitForLoadState('domcontentloaded')
 return {p,app}
 }catch(e){await app.close();throw e}
}

const {readQR}=require('./qr-reader.cjs')
const {resizeHelp}=require('../../apps/desktop/src/renderer/lienzo-11/resize-guidance.ts')
const {deviceHelp}=require('../../apps/desktop/src/renderer/lienzo-11/device-guidance.ts')
async function test(){
 const {app,p}=await launch()
 const btn=name=>p.getByRole('button',{name,exact:true})
 const click=name=>btn(name).click()
 const label=name=>p.getByLabel(name,{exact:true})
 const loc=s=>p.locator(s)
 const esc=()=>p.keyboard.press('Escape')
 const shot=async n=>{await p.waitForTimeout(1350);const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined,{stayHidden:true})).toPNG());if(png.length)fs.writeFileSync(path.join(out,n+'.png'),png)}
 const apply=async()=>{await click('Aplicar al documento');await loc('dialog[open]').last().waitFor({state:'hidden'})}

 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('red desde el editor')})
 try{
  await btn('Adaptar').focus();await p.keyboard.press('F1')
  assert.equal(await label('Guía del documento').inputValue(),'resize')
  for(const [k,g] of Object.entries({...resizeHelp,...deviceHelp})){
    await label('Guía del documento').selectOption(k)
    const quiz=loc('.us-quiz')
    await quiz.locator('button').nth(1-g.correct).press('Enter')
    assert.match(await quiz.innerText(),/Inténtalo de nuevo/)
    await quiz.locator('button').nth(g.correct).press('Enter')
    assert.match(await quiz.innerText(),/Correcto/)
  }
  await click('Continuar')
  console.log('F1, ocho guías y dieciséis respuestas comprobadas.')
  await click('Bruma')
  if(await btn('Incorporar Bruma').count()){await click('Incorporar Bruma');await apply()}else await esc()
  await click('Adaptar');await btn('Revisar ajuste local').waitFor();await shot('adaptar')
  await click('Revisar ajuste local');await apply();await click('Deshacer')
  console.log('Ajuste local aplicado y deshecho.')
  await click('Adaptar');await loc('details.cn-card summary').click()
  await click('Elegir agente');await loc('.cn-clients button').first().click()
  await click('Usar este agente')
  await p.getByRole('dialog',{name:'Agente del documento'}).waitFor({state:'hidden'})
  assert(await btn('Pedir ajuste al modelo').isDisabled())
  await loc('details.cn-card input[type=checkbox]').check()
  await click('Pedir ajuste al modelo')
  await loc('textarea[aria-label="Respuesta de ajuste"]:not(:disabled)').waitFor()
  await btn('Revisar ajuste del agente').click()
  await apply();await click('Deshacer')
  console.log('Ajuste del cliente simulado con consentimiento, revisión y deshacer.')
  await click('Adaptar');await click('Imagen 2×');await click('Calcular ampliación')
  await btn('Comparar original').waitFor()
  console.log('Imagen',await p.getByRole('dialog').getByRole('status').innerText())
  await click('Comparar original');await click('Ver al 100 %');await click('Ver resultado');await click('Ajustar vista')
  await shot('ampliacion')
  await click('Revisar reemplazo');await apply();await click('Deshacer')
  console.log('Comparación, vista real, reemplazo y deshacer.')
  await click('Bruma');await click('Prueba web');await click('Probar en dispositivo')
  const start=async()=>{
    const box=loc('.dv-device input[type=checkbox]')
    await btn('Generar QR').waitFor()
    assert(await btn('Generar QR').isDisabled())
    await box.check();await click('Generar QR')
    const img=loc('.dv-pair img');await img.waitFor()
    const url=new URL(await readQR(img))
    assert.equal(url.hostname,'127.0.0.1')
    assert.equal((await fetch(url.origin)).status,200)
    return url
  }
  const offline=async url=>{
    for(let i=0;i<20;i++){
      try{await fetch(url.origin,{signal:AbortSignal.timeout(500)})}catch{return}
      await p.waitForTimeout(100)
    }
    assert.fail('El visor sigue activo')
  }
  const first=await start()
  await click('Revocar acceso')
  await p.getByText(/Acceso revocado/).waitFor()
  await offline(first)
  const second=await start()
  assert(first.hash!==second.hash)
  await esc();await offline(second)
  await click('Bruma');await click('Prueba web');await click('Probar en dispositivo')
  const third=await start()
  await app.evaluate(({powerMonitor})=>{powerMonitor.emit('lock-screen')})
  await offline(third)
  await p.getByText(/venció o la red cambió/).waitFor()
  assert.deepEqual(errors,[])
  console.log('Escritorio aislado. QR leído dos veces, enlace nuevo, revocación, Escape y bloqueo simulado de la sesión. Sin salida de red del editor.')
 }catch(e){
  if(!await loc('.dv-pair img').count())await shot('fallo-interfaz')
  console.error((await loc('dialog[open]').allInnerTexts()).join(' ').slice(-800))
  throw e
 }finally{await app.close()}
}
test().catch(e=>{console.error(e);process.exitCode=1})
