// Replays two recorded, synthetic proposals. Never calls a model or uses the installed profile.
const assert=require('node:assert/strict')
const path=require('node:path'),fs=require('node:fs')
const {pathToFileURL}=require('node:url')
const {LienzoService}=require('../../packages/core/src/lienzo-service.ts')
const {ArtifactRegistryService}=require('../../packages/core/src/artifact-registry-service.ts')
const {sketchPlan}=require('../../packages/core/src/lienzo-11-sketch.ts')
const {screenFromFrame}=require('../../apps/desktop/src/renderer/prototype-wireframe.ts')
const {planConversion,prototypeTarget}=require('../../apps/desktop/src/renderer/prototype-model.ts')
const {prototypeCode}=require('../../apps/desktop/src/renderer/prototype-code.ts')
const {sketch,proposal,reply}=require('./boceto-mirador.json')
const {chromium}=require(path.join(process.env.LIENZO_NODE_MODULES||path.resolve('node_modules'),'playwright'))
const out=path.resolve(process.argv[2])
const dataRoot=fs.mkdtempSync(path.join(out,'estudio-'))
const projectId='visitas',other='otro'
const file=name=>path.join(out,name)
const json=value=>JSON.stringify(value,null,2)
async function prepare(){
  const service=new LienzoService(dataRoot)
  const doc=await service.createDocument({projectId,name:sketch.name})
  for(const alter of [
    x=>x.projectId=other,
    x=>x.screens[0].elements[2].target='https://example.invalid',
    x=>x.screens[0].elements[1].kind='script',
    x=>x.screens[0].elements[1].stroke='b1',
    x=>x.screens[1].elements[0].url='fuera',
    x=>x.screens[1].elements.pop()
  ]){
    const bad=structuredClone(proposal)
    alter(bad)
    assert.throws(()=>sketchPlan(sketch,json(bad),doc))
  }
  const badStroke=structuredClone(sketch)
  badStroke.frames[1].strokes[1].xy[1][0]=NaN
  assert.throws(()=>sketchPlan(badStroke,json(proposal),doc))
  const {frames,...batch}=sketchPlan(sketch,json(proposal),doc)
  assert.equal(doc.nodes.length,0)
  const source=await service.applyOperations({...batch,actor:'claude-code'})
  assert.equal(source.nodes.length,6)
  await assert.rejects(service.applyOperations({...batch,actor:'claude-code'}),{code:'conflict'})
  let current
  for(const id of frames){
    const converted=screenFromFrame(source,id)
    // Keep original coordinates in the source document. Use native flow layout on mobile.
    const elements=converted.elements.map(({x,y,width,height,...el})=>el)
    const original=proposal.screens[current?1:0].elements
    assert.deepEqual(elements.map(e=>[e.sourceNodeId,e.kind]),original.map(e=>[e.stroke,e.kind]))
    current=planConversion({...converted,elements},current).prototype
  }
  current.name=sketch.name
  const first=current.screens[0],second=current.screens[1]
  const button=s=>s.elements.find(e=>e.kind==='button')
  assert.equal(button(first).targetId,second.id)
  assert.equal(button(second).targetId,first.id)
  const initial=await service.getPrototypeStudio(projectId)
  const content={brand:{...initial.brand,name:'Mirador'},prototypes:[...initial.prototypes,current]}
  await assert.rejects(service.savePrototypeStudio({projectId:other,expectedRevision:0,content}),{code:'conflict'})
  const saved=await service.savePrototypeStudio({projectId,expectedRevision:initial.revision,content})
  const target=prototypeTarget(saved,current,first,button(first).id,false,false,async updated=>{
    const next={...content,prototypes:content.prototypes.map(p=>p.id===updated.id?updated:p)}
    await service.savePrototypeStudio({projectId,expectedRevision:saved.revision,content:next})
  })
  assert.throws(()=>target.propose(json({changes:{targetId:first.id}})))
  const edit=target.propose(json(reply))
  assert.equal(edit.changes.length,2)
  assert.deepEqual(await service.getPrototypeStudio(projectId),saved)
  await edit.apply()
  await assert.rejects(edit.apply(),{code:'conflict'})
  const changed=await new LienzoService(dataRoot).getPrototypeStudio(projectId)
  const revised=changed.prototypes[0]
  const expected=structuredClone(current)
  Object.assign(button(expected.screens[0]),{text:'Confirmar visita',fill:'#235245'})
  assert.deepEqual(revised,expected)
  assert.equal((await service.getPrototypeStudio(other)).prototypes.length,0)
  const undo=await service.undoPrototypeStudio({projectId,expectedRevision:changed.revision})
  assert.deepEqual(undo.prototypes,saved.prototypes)
  const redo=await service.redoPrototypeStudio({projectId,expectedRevision:undo.revision})
  assert.deepEqual(redo.prototypes,changed.prototypes)
  const before=prototypeCode(current,content.brand,{})
  const after=prototypeCode(revised,content.brand,{})
  assert(!after.includes('sourceDocumentId'))
  const registry=new ArtifactRegistryService(dataRoot)
  const refs=[]
  for(const [name,body] of [['Trazos.json',json(sketch)],['Visita-original.html',before],['Visita.html',after]]){
    const bytes=Buffer.from(body)
    const {artifact}=await registry.storeFromBytes({projectId,bytes,originalName:name,kind:'document',
      mimeType:name.endsWith('html')?'text/html':'application/json',sourceTag:'lienzo-laboratorio'})
    const reopened=new ArtifactRegistryService(dataRoot)
    assert.equal((await reopened.verifyArtifact(artifact.id)).valid,true)
    assert.equal((await reopened.getArtifact(artifact.id)).projectId,projectId)
    const restored=await reopened.readArtifactBytes(artifact.id)
    assert.deepEqual(restored,bytes)
    fs.writeFileSync(file(name),restored)
    refs.push({name,sha256:artifact.sha256,bytes:restored.length})
  }
  assert.equal((await registry.countByProject(other)).count,0)
  assert.equal((await registry.countByProject(projectId)).count,3)
  console.log('OK · seis capas, fuentes reales de prueba, dos destinos, propuesta restringida, conflicto, reapertura, deshacer y rehacer')
  return {screens:revised.screens.length,edits:edit.changes,refs}
}
function makeDemo(){
  const files=['Visita-original.html','Visita.html'].map(name=>fs.readFileSync(file(name),'utf8'))
  const payload=Buffer.from(JSON.stringify({sketch,html:files})).toString('base64')
  const template=fs.readFileSync(path.join(__dirname,'mirador.html'),'utf8').replace(/\r\n/g,'\n').replace('__PAYLOAD__',payload)
  const hashes=new Set([template,...files].map(content=>"'sha256-"+require('node:crypto').createHash('sha256').update(content.match(/<script>([\s\S]*?)<\/script>/)[1]).digest('base64')+"'"))
  fs.writeFileSync(file('Boceto-a-prototipo.html'),template.replace('__HASHES__',[...hashes].join(' ')))
}
async function checkDemo(page){
  const open=async width=>{
    await page.setViewportSize({width,height:940})
    await page.goto(pathToFileURL(file('Boceto-a-prototipo.html')).href)
    await page.locator('svg.paper').first().waitFor()
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  const tap=id=>page.locator('#'+id).click()
  const panel=page.frameLocator('iframe')
  await open(1440)
  await panel.getByRole('button',{name:'Reservar visita'}).waitFor()
  await tap('second')
  await panel.getByRole('button',{name:'Confirmar visita'}).waitFor()
  await page.screenshot({path:file('comparar.png'),fullPage:true})
  await panel.locator('input[type=email]:visible').fill('prueba@example.invalid')
  await panel.getByRole('button',{name:'Confirmar visita'}).click()
  await panel.getByRole('button',{name:'Volver'}).click()
  await tap('draw')
  const rect=await page.locator('.paper.active').boundingBox()
  await page.mouse.move(rect.x+20,rect.y+37)
  await page.mouse.down()
  await page.mouse.move(rect.x+160,rect.y+48,{steps:20})
  await page.mouse.up()
  const download=async id=>{
    const [d]=await Promise.all([page.waitForEvent('download'),tap(id)])
    return fs.readFileSync(await d.path(),'utf8')
  }
  const draft=JSON.parse(await download('saveSketch'))
  assert.notDeepEqual(draft.frames[0].strokes[0].xy,sketch.frames[0].strokes[0].xy)
  assert.deepEqual(draft.frames[1],sketch.frames[1])
  await tap('reset')
  assert.deepEqual(JSON.parse(await download('saveSketch')),sketch)
  assert.equal(await download('download'),fs.readFileSync(file('Visita.html'),'utf8'))
  for(const details of await page.locator('details').all()){
    await details.locator('summary').click()
    for(const option of ['no','yes']){
      await details.locator('[data-answer='+option+']').click()
      assert.match(await details.locator('output').innerText(),option==='yes'?/Correcto/:/Revisa/)
    }
  }
  for(const width of [320,390,768]){
    await open(width)
    await tap('draw')
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  console.log('OK · boceto de prueba, trazo nuevo, guardar, restablecer, dos turnos, HTML fiel y tres guías con ambas respuestas')
}
async function walkthrough(){
  const result=await prepare()
  const b=await chromium.launch({headless:true,executablePath:process.env.LIENZO_CHROMIUM||undefined})
  try{
    const page=await b.newPage({offline:true,locale:'es-MX'})
    page.setDefaultTimeout(4000)
    const errors=[]
    page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url())})
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
    for(const [name,cta] of [['Visita-original.html','Reservar visita'],['Visita.html','Confirmar visita']]){
      for(const width of [360,1200]){
        await page.setViewportSize({width,height:780})
        await page.goto(pathToFileURL(file(name)).href)
        const button=page.getByRole('button',{name:cta})
        const input=page.locator('input[type=email]:visible')
        await button.click()
        assert.equal(await input.getAttribute('aria-invalid'),'true')
        await input.fill('prueba@example.invalid')
        if(name==='Visita.html')await page.screenshot({path:file('visita-'+width+'.png')})
        await page.keyboard.press('Enter')
        await page.getByRole('heading',{name:'¡Listo! Visita reservada'}).waitFor()
        await page.getByRole('button',{name:'Volver'}).click()
        assert.equal(await input.inputValue(),'')
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      }
    }
    makeDemo()
    await checkDemo(page)
    assert.deepEqual(errors,[])
    fs.writeFileSync(file('comprobacion.json'),json({...result,offline:true,widths:[360,1200],errors}))
    console.log('OK · HTML antes y después, correo obligatorio, ida, vuelta sin datos, proyectos aislados y tres artefactos verificados')
  }finally{await b.close()}
}
walkthrough().catch(e=>{console.error(e);process.exitCode=1})
