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

const {createHash,randomUUID}=require('node:crypto')
const {connectedHelp}=require('../../apps/desktop/src/renderer/lienzo-11/connected-guidance.ts')
const base=path.join(profile,'desktop-example','acp'),file=path.join(base,'workspace-v1.json')
if(!fs.existsSync(base)){
 fs.mkdirSync(base,{recursive:true})
 const sample={id:randomUUID(),name:'Cumbre',root:profile,createdAt:new Date().toISOString(),requestedModel:null,confirmedModel:null,preferences:{},agentVersion:null,executablePath:null}
 fs.writeFileSync(file,JSON.stringify({format:'arconte-acp-workspace',version:1,projects:[sample],tasks:[]}),{flag:'wx'})
}
const hash=()=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const original=hash()
const errors=[]
const unique='Estudio '+randomUUID().slice(0,6)
async function run(second=false){
 const {app,p}=await launch()
 const btn=name=>p.getByRole('button',{name,exact:true})
 const click=name=>btn(name).click()
 const label=name=>p.getByLabel(name,{exact:true})
 const loc=s=>p.locator(s)
 const esc=()=>p.keyboard.press('Escape')
 const shot=async n=>{await p.waitForTimeout(160);const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined,{stayHidden:true})).toPNG());if(png.length)fs.writeFileSync(path.join(out,n+'.png'),png)}
 const apply=async()=>{await click('Aplicar al documento');await loc('dialog[open]').last().waitFor({state:'hidden'})}
 const project=async()=>{
   await click('Proyecto')
   await loc('dialog[open] .cn-stack[aria-busy=false]').waitFor()
 }
 const confirmOpen=async()=>{
   await click('Confirmar apertura')
   await p.getByRole('dialog',{name:'Proyecto de ARCONTE'}).waitFor({state:'hidden'})
   await p.getByText(/Versión 1 abierta/).waitFor()
 }
 const select=async n=>{
   const select=label('Proyecto de destino')
   const option=select.locator('option').filter({hasText:n}).first()
   await select.selectOption(await option.getAttribute('value'))
   await loc('dialog[open] .cn-stack[aria-busy=false]').waitFor()
 }
 p.on('console',m=>{if(m.type()==='error')console.log('Consola',m.text().slice(0,190))})
 p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('red')})
 try{
  await btn('Proyecto').waitFor()
  console.log(second?'Reapertura del estudio':'Inicio del estudio')
  assert.equal(await p.evaluate(()=>typeof window.require),'undefined')
  if(second){
    await project();await select(unique)
    await btn('Abrir versión').first().waitFor()
    assert.equal(await btn('Abrir versión').count(),2)
    await btn('Abrir versión').last().click()
    await confirmOpen()
    await project()
    await btn('Guardar una copia').waitFor()
    await shot('conflicto')
    await click('Guardar una copia')
    await p.getByText(/Versión 1 verificada\. Puedes/).waitFor()
    await btn('Abrir versión').nth(2).waitFor()
    assert.equal(await btn('Abrir versión').count(),3)
    await btn('Guardar nueva versión').waitFor()
    await click('Volver al diseño')
    await click('Agente')
    assert.equal(await btn('Desconectar y volver al modo local').count(),0)
    await esc()
    await project();await click('Ver proyectos de ARCONTE');await select('Cumbre')
    await click('Agregar al proyecto')
    await loc('dialog[open]').getByText(/Cumbre · Versión 1 verificada\. Puedes/).waitFor()
    await click('Volver al diseño')
    await project();await btn('Abrir versión').first().click();await confirmOpen()
    assert.equal(await loc('.fs-left section').first().locator('.fs-list').count(),4)
    assert.equal(hash(),original)
    console.log('Reinicio, versión histórica protegida, copia a otro proyecto, catálogo nativo ficticio de escritorio sin alterar.')
    return
  }
  await shot('conectado')
  await click('Guías del documento')
  for(const [k,g] of Object.entries(connectedHelp)){
    await label('Guía del documento').selectOption(k)
    const quiz=loc('.us-quiz')
    await quiz.locator('button').nth(1-g.correct).press('Enter')
    assert.match(await quiz.innerText(),/Inténtalo de nuevo/)
    await quiz.locator('button').nth(g.correct).press('Enter')
    assert.match(await quiz.innerText(),/Correcto/)
  }
  await click('Continuar')
  await btn('Agente').focus();await p.keyboard.press('F1')
  assert.equal(await label('Guía del documento').inputValue(),'chooseAgent')
  await esc()
  await click('Agente')
  await loc('.cn-clients button').first().click()
  await click('Usar este agente')
  await p.getByRole('dialog',{name:'Agente del documento'}).waitFor({state:'hidden'})
  await loc('.cn-linked').waitFor()
  await click('Boceto');await click('Ejemplo de visita');await loc('.sk-agent summary').click()
  await p.getByLabel('Objetivo del boceto').fill('Visita con dos hojas')
  await click('Preparar encargo del boceto')
  assert(await btn('Enviar boceto al agente').isDisabled())
  await loc('.sk-agent input[type=checkbox]').check()
  await click('Enviar boceto al agente')
  await p.getByText(/Propuesta del agente\. Puedes corregir/).waitFor()
  await click('Revisar capas');await apply()
  assert.equal(await label('Texto de capa').inputValue(),'Caminata guiada')
  const ask=async v=>{
    await click('Chat');await click('Con agente');await label('Instrucción').fill(v)
    await click('Preparar encargo')
    assert(await btn('Enviar al agente').isDisabled())
    await loc('.fc-chat input[type=checkbox]').check()
    await click('Enviar al agente')
  }
  await ask('Cambia el título')
  await btn('Revisar en el documento').waitFor()
  await shot('directo')
  await click('Revisar en el documento')
  assert.equal(await label('Texto de capa').inputValue(),'Caminata guiada')
  await apply()
  assert.equal(await label('Texto de capa').inputValue(),'Retomar la visita')
  await click('Agente')
  await p.getByText(/Mismo hilo confirmado · 2 consultas/).waitFor()
  await esc()
  await ask('Cambia el título de nuevo')
  await btn('Revisar en el documento').waitFor()
  const restart=async()=>{
    await click('Ver agente y conversación')
    await loc('.cn-clients button').first().click()
    await click('Empezar otro hilo')
    await p.getByRole('dialog',{name:'Agente del documento'}).waitFor({state:'hidden'})
    await p.getByText(/Consulta nueva\. El cliente/).waitFor()
    await btn('Enviar al agente').waitFor()
    assert(await btn('Enviar al agente').isDisabled())
    assert.equal(await btn('Revisar en el documento').count(),0)
    assert.equal(await label('Instrucción').inputValue(),'Cambia el título de nuevo')
  }
  await restart()
  await loc('.fc-chat input[type=checkbox]').check()
  await restart()
  await esc()
  console.log('Reinicio del mismo cliente y modelo sin retener permisos ni propuestas.')
  await ask('Inválida');await loc('.fc-alert').waitFor()
  assert.equal(await btn('Revisar en el documento').count(),0)
  await esc()
  await ask('Esperar');await esc()
  await p.waitForTimeout(1300)
  assert.equal(await label('Texto de capa').inputValue(),'Retomar la visita')
  console.log('Agente simulado en Electron, boceto → chat en el mismo hilo, permisos por turno, respuesta inválida, cancelar y descartar propuesta tardía. Ocho guías y pruebas.')
  await project();await click('Nuevo proyecto 1.1')
  await label('Nombre del proyecto').fill(unique);await click('Crear proyecto')
  await click('Agregar al proyecto');await p.getByText(/Versión 1 verificada\. Puedes/).waitFor()
  await click('Volver al diseño')
  await label('Texto de capa').fill('Segunda visita')
  await project();await click('Guardar nueva versión')
  await p.getByText(/Versión 2 verificada\. Puedes/).waitFor()
  await shot('versiones')
  assert.equal(await btn('Abrir versión').count(),2)
  await click('Volver al diseño')
  await click('Probar')
  const enter=p.frameLocator('iframe').getByRole('button',{name:'Abrir boceto'})
  await enter.scrollIntoViewIfNeeded()
  await enter.press('Enter')
  await p.frameLocator('iframe').getByText('Segunda visita').waitFor()
  const frame=p.frames().find(f=>f!==p.mainFrame())
  assert.equal(await frame.evaluate(()=>typeof window.lienzo11),'undefined')
  await click('Volver a editar')
  console.log('Proyecto ACP nuevo, registro de dos revisiones verificadas, iframe sin privilegios de agente ni proyecto.')
  for(const width of [390,768,1024,1366]){
    await p.setViewportSize({width,height:855})
    for(const name of ['Proyecto','Agente']){
      await click(name)
      await loc('dialog[open] .cn-stack:not([aria-busy=true])').waitFor()
      const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('.us-tools,dialog[open],.cn-card')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).length)
      assert.equal(overflow,0,'ancho '+width+' '+name)
      await esc()
    }
  }
 }catch(e){await shot('error-desktop');console.log((await loc('body').innerText()).slice(-660));throw e}
 finally{await app.close()}
}
;(async()=>{
  await run()
  await run(true)
  const {app,p}=await launch('clientes.cjs')
  try{
    await p.getByRole('button',{name:'Agente',exact:true}).click()
    await p.getByText('Claude Code',{exact:true}).waitFor()
    await p.getByText('Codex',{exact:true}).waitFor()
    assert.equal(await p.getByText('Cliente de prueba',{exact:true}).count(),0)
    console.log('Adaptadores nativos en el editor, sin enviar consultas.')
  }finally{await app.close()}
  assert.deepEqual(errors,[]);console.log('OK · Electron sin red y sin errores')})().catch(e=>{console.error(e);process.exitCode=1})
