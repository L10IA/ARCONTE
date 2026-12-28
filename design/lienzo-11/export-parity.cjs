'use strict'
// D3. Compare the built React application with the HTML download of the same copy.
const path=require('node:path')
const fs=require('node:fs')
const assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
const {chromium}=require(path.join(process.env.LIENZO_NODE_MODULES,'playwright'))
const dir=path.resolve(process.argv[2])
const sizes=[[320,720],[390,844],[570,850],[571,850],[768,960],[1440,900]]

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
 const browser=await chromium.launch({headless:true,executablePath:process.env.LIENZO_CHROMIUM})
 try{
  const context=await browser.newContext({offline:true,locale:'es-MX'})
  const html=await context.newPage(),react=await context.newPage()
  const pages=[html,react],results=[]
  const errors=[]
  for(const page of pages){
   page.setDefaultTimeout(5500)
   page.on('pageerror',e=>errors.push(e.message))
   page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('red')})
  }
  const list=[path.join(dir,process.argv[4]||'Bruma-tres.html'),path.join(process.argv[3],'index.html')]
  for(const [width,height] of sizes){
   for(const [i,page] of pages.entries()){
    await page.setViewportSize({width,height})
    await page.goto(pathToFileURL(list[i]).href)
   }
   for(const id of ['acceso','viajes','reserva']){
    if(id==='viajes')await Promise.all(pages.map(go))
    if(id==='reserva')await Promise.all(pages.map(p=>p.getByRole('button',{name:'Ver reserva'}).click()))
    const [base,built]=await Promise.all(pages.map(page=>state(page,id)))
    assert.deepEqual(built,base,'La apariencia de '+id+' a '+width+' px cambió')
    assert(!built.some(el=>el.overflow),'Desborde en '+id+' a '+width)
    results.push({width,height,id,elements:built.length})
   }
  }
  assert.deepEqual(errors,[])
  fs.writeFileSync(path.join(dir,'comparacion-react.json'),JSON.stringify(results,null,2))
  console.log('HTML y React coinciden en '+results.length+' vistas, incluidos 570 y 571 px')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
