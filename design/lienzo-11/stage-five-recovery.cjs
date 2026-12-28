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

const {randomUUID}=require('node:crypto')
const {protectionHelp}=require('../../apps/desktop/src/renderer/lienzo-11/stage-five-guidance.ts')
const filename=path.join(profile,'state','lienzo-11.recovery.sqlite')
const controls=p=>{
  const btn=name=>p.getByRole('button',{name,exact:true})
  const protect=()=>p.locator('.us-protection').filter({hasText:'Copia protegida'}).waitFor()
  return {btn,protect,click:name=>btn(name).click(),label:name=>p.getByLabel(name,{exact:true})}
}
async function start(){
  const {app,p}=await launch()
  const {btn,protect,click,label}=controls(p)
  let interrupted=false
  try{
    await btn('Recuperación').waitFor()
    await click('Guías del documento')
    for(const [id,g] of Object.entries(protectionHelp)){
      await label('Guía del documento').selectOption(id)
      const quiz=p.locator('.us-quiz')
      await quiz.locator('button').nth(1-g.correct).press('Enter')
      await quiz.getByText(/Inténtalo de nuevo/).waitFor()
      await quiz.locator('button').nth(g.correct).press('Enter')
      await quiz.getByText(/Correcto/).waitFor()
    }
    await click('Continuar')
    await btn('Recuperación').focus()
    await p.keyboard.press('F1')
    assert.equal(await label('Guía del documento').inputValue(),'recovery')
    await p.keyboard.press('Escape')
    await label('Texto de capa').fill('Primera copia de prueba')
    await protect()
    await label('Texto de capa').fill('Ruta secreta de la montaña')
    await p.locator('.us-protection').filter({hasText:'Copia protegida'}).waitFor()
    await p.waitForFunction(async()=>{
      const draft=await window.lienzo11.recover()
      return draft?.raw.includes('Ruta secreta de la montaña')
    },null,{polling:100})
    assert(!fs.readFileSync(filename).includes('Ruta secreta'))
    const proc=app.process()
    const owner=await app.evaluate(({app})=>({pid:process.pid,dir:app.getPath('userData')}))
    assert.equal(owner.dir,path.join(profile,'editor'))
    assert(proc.pid&&proc.exitCode===null&&owner.pid>1&&owner.pid!==process.pid)
    const stopped=new Promise(resolve=>proc.once('exit',resolve))
    // On Windows the Playwright child can be a launcher; interrupt only the
    // Electron instance which confirmed the synthetic userData path.
    process.kill(owner.pid,'SIGKILL')
    interrupted=true
    await stopped
    await new Promise(r=>setTimeout(r,500))
    console.log('Dos copias protegidas en perfil temporal. Interrupción del proceso de ensayo tras confirmar la segunda.')
  }finally{if(!interrupted)await app.close()}
}
async function restore(){
  const {app,p}=await launch()
  const {btn,click,label}=controls(p)
  try{
    await p.locator('.us-protection').filter({hasText:'Recuperado'}).waitFor()
    await p.locator('.fs-piece').filter({hasText:'Ruta secreta de la montaña'}).first().waitFor()
    await click('Recuperación')
    await p.getByText(/Recuperado ·/).first().waitFor()
    await click('Volver al diseño')
    await click('Agente')
    await p.locator('.cn-clients button').first().waitFor()
    assert.equal(await btn('Desconectar y volver al modo local').count(),0)
    await p.keyboard.press('Escape')
    const lock=path.join(profile,'state','artifacts','lienzo-11.lock')
    fs.mkdirSync(lock)
    await click('Proyecto')
    await click('Nuevo proyecto 1.1')
    await label('Nombre del proyecto').fill('Ruta recuperada '+randomUUID().slice(0,6))
    await click('Crear proyecto')
    await click('Agregar al proyecto')
    await p.getByText(/Versión 1 verificada\. Puedes/).waitFor()
    await p.waitForFunction(async()=>await window.lienzo11.recover()===null,null,{polling:100})
    assert.equal(fs.existsSync(lock),false)
    await click('Volver al diseño')
    console.log('Reinicio automático en la última copia, sin permisos. Retirada del bloqueo antiguo vacío, proyecto verificado y borrador liberado.')
  }finally{await app.close()}
}
async function finish(edit){
  const {app,p}=await launch()
  const {btn,label,protect}=controls(p)
  try{
    await btn('Recuperación').waitFor()
    assert.equal(await p.evaluate(()=>window.lienzo11.recover()),null)
    if(edit){
      await label('Texto de capa').fill('Cambio que decidí descartar')
      await protect()
    }
  }finally{await app.close()}
}
async function damaged(){
  // Restrict this destructive fixture to the profile created by --qa.
  assert.equal(path.dirname(profile),path.join(process.env.LOCALAPPDATA,'ARCONTE-LIENZO-11-LAB'))
  assert(!fs.lstatSync(profile).isSymbolicLink())
  const {DatabaseSync}=require('node:sqlite')
  const original=Buffer.from('Ensayo de copia ilegible')
  const db=new DatabaseSync(filename)
  try{db.prepare('INSERT INTO drafts(seq,data) VALUES(99,?)').run(original)}finally{db.close()}
  const {app,p}=await launch()
  try{
    await p.getByText(/No se pudo leer la copia/).waitFor()
    assert.equal(await p.evaluate(()=>window.lienzo11.clearBackup().then(()=>false,()=>true)),true)
    await controls(p).label('Texto de capa').fill('Otro diseño')
    await p.waitForTimeout(650)
  }finally{await app.close()}
  const verify=new DatabaseSync(filename,{readOnly:true})
  try{
    const rows=verify.prepare('SELECT * FROM drafts').all()
    assert.equal(rows.length,1)
    assert.deepEqual(Buffer.from(rows[0].data),original)
  }finally{verify.close()}
  console.log('Una copia ilegible sobrevive intacta al descarte de otra sesión.')
}
;(async()=>{
  await start()
  await restore()
  await finish(true)
  await finish(false)
  await damaged()
  console.log('Sin copia fantasma tras guardar ni tras cierre con descarte. Dos guías, F1 y ambas respuestas verificadas.')
})().catch(e=>{console.error(e);process.exitCode=1})
