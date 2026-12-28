'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url')
const {execFileSync}=require('node:child_process')
const {createHash}=require('node:crypto')
const deps=process.env.LIENZO_NODE_MODULES||path.resolve('node_modules')
const {chromium}=require(path.join(deps,'playwright'))
const {Open}=require(path.join(deps,'unzipper'))
const {deliveryHelp}=require('../../apps/desktop/src/renderer/lienzo-11/delivery-guidance.ts')
const out=path.resolve(process.argv[2])
const dest=path.join(out,'entregas')
const file=n=>path.join(dest,n),read=n=>fs.readFileSync(file(n))
const uri=f=>pathToFileURL(f).href
fs.mkdirSync(dest,{recursive:true})

async function contents(name){
  const zip=await Open.buffer(read(name))
  const data={}
  for(const entry of zip.files){
    assert.match(entry.path,/^(index\.html|manifiesto\.json|lienzo\.json|LEEME\.txt|Documento\.lienzo\.json|pantallas\/0[12]\.png)$/)
    assert(!Object.hasOwn(data,entry.path))
    data[entry.path]=await entry.buffer()
  }
  const manifest=JSON.parse(data['manifiesto.json'])
  assert.equal(manifest.files.length,Object.keys(data).length-1)
  for(const f of manifest.files){
    assert.equal(data[f.path].length,f.size)
    assert.equal(createHash('sha256').update(data[f.path]).digest('hex'),f.sha256)
  }
  return data
}

;(async()=>{
 const b=await chromium.launch({headless:true,executablePath:process.env.LIENZO_CHROMIUM||undefined})
 const context=await b.newContext({offline:true,viewport:{width:1440,height:940},locale:'es-MX'})
 const problems=[]
 context.on('request',r=>{if(/^https?:/.test(r.url()))problems.push('red')})
 context.on('page',page=>{
   page.setDefaultTimeout(20000)
   page.on('pageerror',e=>problems.push(e.message))
   page.on('console',m=>{if(m.type()==='error')problems.push(m.text().slice(0,180))})
 })
 const p=await context.newPage(),viewer=await context.newPage()
 const btn=name=>(['Imagen','PDF','Paquete de revisión'].includes(name)?p.locator('.dv-studio'):p).getByRole('button',{name,exact:true})
 const label=name=>p.getByLabel(name,{exact:true})
 const click=name=>btn(name).click()
 const download=async(kind,name)=>{
   const [item]=await Promise.all([p.waitForEvent('download'),click('Descargar '+kind)])
   assert.equal(path.extname(item.suggestedFilename()),path.extname(name))
   await item.saveAs(file(name))
 }
 async function checkImage(buffer,mime,w,h,photo=false){
   const result=await viewer.evaluate(async url=>{
     const img=new Image()
     img.src=url
     await img.decode()
     const canvas=document.createElement('canvas')
     canvas.width=img.naturalWidth;canvas.height=img.naturalHeight
     const ctx=canvas.getContext('2d')
     ctx.drawImage(img,0,0)
     const rgba=ctx.getImageData(0,0,canvas.width,canvas.height)
     const pixels=new Uint32Array(rgba.data.buffer)
     return [canvas.width,canvas.height,new Set(pixels).size]
   },'data:'+mime+';base64,'+buffer.toString('base64'))
   assert.deepEqual(result.slice(0,2),[w,h])
   assert(result[2]>(photo?1000:12),'Imagen vacía o sin foto en '+mime+' · '+result[2]+' colores')
 }
 try{
  await p.goto(uri(path.join(out,'LIENZO-Unificado.html')))
  await click('Entregar')
  const dialog=p.locator('dialog[open]:has(.dv-studio)')
  await dialog.waitFor()
  for(const [key,item] of Object.entries(deliveryHelp)){
    await click({raster:'Imagen',pdf:'PDF',reviewPack:'Paquete de revisión'}[key])
    await btn('Ayuda de entrega').focus()
    if(key==='pdf')await p.keyboard.press('F1')
    else await click('Ayuda de entrega')
    assert.equal(await label('Guía del documento').inputValue(),key)
    const quiz=p.locator('.us-quiz')
    await quiz.locator('button').nth(1-item.correct).click()
    assert.match(await quiz.innerText(),/Inténtalo de nuevo/)
    await quiz.locator('button').nth(item.correct).click()
    assert.match(await quiz.innerText(),/Correcto/)
    await click('Continuar')
  }
  await click('Imagen')
  await p.screenshot({path:file('entregar.png')})
  for(const width of [320,390,768,1280]){
    await p.setViewportSize({width,height:860})
    for(const tab of ['PDF','Paquete de revisión','Imagen']){
      await click(tab)
      assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+2),'Desborde en '+width+' / '+tab)
    }
  }
  for(const [kind,mime] of Object.entries({PNG:'png',JPEG:'jpeg',WebP:'webp',SVG:'svg+xml'})){
    const name='acceso.'+kind.toLowerCase(),scale=kind==='PNG'?2:1
    await label('Formato de imagen').selectOption(kind)
    if(kind!=='SVG')await label('Escala de imagen').selectOption(String(scale))
    await download(kind,name)
    await checkImage(read(name),'image/'+mime,390*scale,780*scale)
    if(kind==='PNG')assert.equal(read(name).toString('ascii',1,4),'PNG')
    if(kind==='JPEG')assert.equal(read(name).toString('hex',0,2),'ffd8')
    if(kind==='WebP')assert.equal(read(name).toString('ascii',8,12),'WEBP')
    if(kind==='SVG')assert.match(read(name).toString(),/^<svg/)
  }
  await label('Pantalla de entrega').selectOption({index:1})
  await label('Formato de imagen').selectOption('PNG')
  await download('PNG','viajes.png')
  await checkImage(read('viajes.png'),'image/png',390,780,true)
  console.log('PNG, JPEG, WebP y SVG decodificados. 1×, 2× y foto en la segunda pantalla. Cuatro anchos y tres guías.')
  await click('PDF')
  await download('PDF','pantallas.pdf')
  const info=execFileSync('pdfinfo',[file('pantallas.pdf')],{encoding:'utf8',windowsHide:true})
  assert.match(info,/Pages:\s+2\b/)
  assert.match(info,/Page size:\s+292\.5 x 585 pts/)
  for(let n=1;n<=2;n++){
    execFileSync('pdftoppm',['-r','96','-f',String(n),'-l',String(n),'-singlefile','-png',file('pantallas.pdf'),file('pagina-'+n)],{windowsHide:true})
    await checkImage(read('pagina-'+n+'.png'),'image/png',390,780,n===2)
  }
  console.log('Poppler abrió el PDF y reprodujo ambas páginas a 390 × 780 px.')
  await click('Paquete de revisión')
  const editable=label('Incluir el editable completo')
  assert.equal(await editable.isChecked(),false)
  await download('ZIP','revision.zip')
  const review=await contents('revision.zip')
  assert(!Object.hasOwn(review,'Documento.lienzo.json'))
  assert.equal(JSON.parse(review['lienzo.json']).pages.length,2)
  await checkImage(review['pantallas/01.png'],'image/png',390,780)
  await checkImage(review['pantallas/02.png'],'image/png',390,780,true)
  await editable.check()
  await download('ZIP','editable.zip')
  const full=await contents('editable.zip')
  const work=JSON.parse(full['Documento.lienzo.json'])
  assert.equal(work.schema,'lienzo/1.1')
  assert.equal(work.doc.pages.length,2)
  await click('Volver al diseño')
  fs.writeFileSync(file('index.html'),review['index.html'])
  await viewer.goto(uri(file('index.html')))
  await viewer.locator('input[type=email]:visible').fill('visita@example.invalid')
  await viewer.locator('input[type=password]:visible').fill('ficticia')
  await viewer.getByRole('button',{name:'Iniciar sesión'}).click()
  await viewer.getByRole('button',{name:'Cerrar sesión'}).click()
  assert.equal(await viewer.locator('input[type=password]:visible').inputValue(),'')
  const secret='PRIVADA-D5'
  const first=work.doc.pages[0]
  first.layers.push({...first.layers.find(l=>l.kind==='heading'),name:secret,id:'privada-d5',text:secret,hidden:true})
  const [choose]=await Promise.all([p.waitForEvent('filechooser'),click('Abrir archivo')])
  await choose.setFiles({name:'Ejemplo.lienzo.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(work))})
  await click('Abrir en el estudio')
  await click('Entregar')
  await click('Paquete de revisión')
  assert.equal(await editable.isChecked(),false)
  await download('ZIP','privacidad.zip')
  assert(!read('privacidad.zip').includes(secret))
  await editable.check()
  await download('ZIP','autorizado.zip')
  assert((await contents('autorizado.zip'))['Documento.lienzo.json'].includes(secret))
  assert.deepEqual(problems,[])
  console.log('ZIP verificado con lector independiente y huellas SHA-256. Navegación HTML, editable opcional y exclusión de capas ocultas. Sin red.')
 }catch(e){
  console.error((await p.locator('body').innerText()).slice(-750))
  throw e
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
