'use strict'
// G1. Compare the real test surface to the result of the browser's Download action.
const path=require('node:path')
const fs=require('node:fs')
const assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
const {chromium}=require(path.join(process.env.LIENZO_NODE_MODULES,'playwright'))
const dir=path.resolve(process.argv[2])
const sizes=[[1120,720,'Escritorio'],[768,960,'Tableta'],[390,844,'Móvil']]

async function state(page,id,scaled=false){
  const el=page.locator('[data-proto-screen="'+id+'"]')
  await el.waitFor()
  return el.evaluate(async (screen,normalize)=>{
    await document.fonts.ready
    await Promise.all([...screen.querySelectorAll('img')].map(img=>img.decode()))
    const bounds=screen.getBoundingClientRect()
    const scale=normalize?bounds.width/screen.offsetWidth:1
    const px=value=>normalize?Math.round(value*64/scale)/64:value
    const records=[screen,...screen.querySelectorAll('[data-proto-element],img,input')].map(el=>{
      const rect=el.getBoundingClientRect(),css=getComputedStyle(el)
      return {id:el.dataset.protoElement||el.tagName,x:px(rect.x-bounds.x),y:px(rect.y-bounds.y),
        w:px(rect.width),h:px(rect.height),font:css.fontFamily,size:css.fontSize,ink:css.color,fill:css.backgroundColor,
        image:el.naturalWidth,overflow:el.scrollWidth>el.clientWidth+1}
    })
    return records
  },scaled)
}
async function go(page){
  await page.locator('input[type=email]').fill('ana@ejemplo.com')
  await page.locator('input[type=password]').fill('bosque26')
  await page.locator('[data-proto-element="entrar"]').click()
}
;(async()=>{
  const b=await chromium.launch({headless:true,executablePath:process.env.LIENZO_CHROMIUM})
  try{
    const c=await b.newContext({offline:true,locale:'es-MX',viewport:{width:1440,height:1150},deviceScaleFactor:1})
    const faults=[]
    c.on('request',r=>{if(/^https?:/.test(r.url()))faults.push('red')})
    c.on('page',p=>{p.on('pageerror',e=>faults.push(e.message))})
    const design=await c.newPage()
    const html=await c.newPage()
    const report={browser:b.version(),faults,screens:[]}
    const click=label=>design.getByRole('button',{name:label,exact:true}).first().click()
    design.setDefaultTimeout(4500)
    html.setDefaultTimeout(4500)
    await design.goto(pathToFileURL(path.join(dir,'LIENZO-1.1.html')).href)
    await click('Exportar')
    const [d]=await Promise.all([design.waitForEvent('download'),click('Descargar HTML')])
    const file=path.join(fs.mkdtempSync(path.join(dir,'comparacion-')),'Bruma.html')
    await d.saveAs(file)
    await click('Volver al editor')
    for(const [width,height,label] of sizes){
      await click(label)
      await click('Probar')
      await html.setViewportSize({width,height})
      await html.goto(pathToFileURL(file).href)
      for(const id of ['acceso','viajes']){
        if(id==='viajes'){await go(design);await go(html)}
        const a=await state(design,id),b=await state(html,id)
        const fields=a.flatMap((row,i)=>Object.keys(row).filter(k=>row[k]!==b[i]?.[k]).map(k=>[row.id,k,row[k],b[i]?.[k]]))
        report.screens.push({id,width,height,preview:a,output:b,fields})
        console.log(width,id,fields.length,'diferencias',JSON.stringify(fields.slice(0,3)))
      }
      await click('Volver a editar')
    }
    await click('Comparar')
    for(const rotate of [false,true]){
      if(rotate)await click('Rotar')
      for(const [id,title] of [['acceso','Acceso'],['viajes','Mis viajes']]){
        await design.getByRole('dialog').getByRole('button',{name:title,exact:true}).click()
        const viewports=[[390,844],[768,960],[1440,900]]
        for(const [i,pair] of viewports.entries()){
          const [width,height]=rotate?pair.toReversed():pair
          await html.setViewportSize({width,height})
          await html.goto(pathToFileURL(file).href)
          if(id==='viajes')await go(html)
          const preview=await state(design.locator('.le-frame').nth(i),id,true)
          const output=await state(html,id)
          const fields=preview.flatMap((row,j)=>Object.keys(row).filter(k=>row[k]!==output[j]?.[k]).map(k=>[row.id,k,row[k],output[j]?.[k]]))
          report.screens.push({id,width,height,rotate,mode:'multi',preview,output,fields})
          console.log('Comparar',width,id,fields.length,'diferencias',JSON.stringify(fields.slice(0,2)))
        }
      }
    }
    fs.writeFileSync(path.join(dir,'comparacion.json'),JSON.stringify(report,null,2))
    assert.deepEqual(faults,[])
    for(const screen of report.screens){
      assert.deepEqual(screen.preview,screen.output)
      assert(!screen.output.some(row=>row.overflow))
    }
  }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1})
