'use strict'
// Five proposals and an independent baseline. The only engine is the exported document.
const assert=require('node:assert/strict')
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path')
const root=path.resolve(__dirname,'../..')
const modules=path.resolve(process.env.LIENZO_NODE_MODULES||path.join(root,'node_modules'))
const {chromium}=require(path.join(modules,'playwright'))
const {bruma}=require('../../apps/desktop/src/main/lienzo-11/bruma.ts')
const {options11,assertStyleOnly,summarize11}=require('../../packages/core/src/lienzo-11-options.ts')
const {defaults}=require('../../packages/core/src/lienzo-11-design.ts')
const {brumaWork,brumaData,applyBrandOperation}=require('../../packages/core/src/lienzo-11-document.ts')
const {freeHTML}=require('../../packages/core/src/lienzo-11-free-export.ts')
const {computeWcagContrastRatio}=require('../../packages/contracts/src/visual-studio.ts')
const out=path.resolve(process.argv[2]||'.')
assert(path.relative(root,out).startsWith('..'+path.sep),'Elige una carpeta externa de laboratorio.')
const cache=path.join(out,'g5-ensayos')
const profiles=[
  {name:'Móvil',width:390,height:844,touch:true},
  {name:'Tableta',width:768,height:960,touch:true},
  {name:'Escritorio',width:1120,height:720,touch:false}
]
const states=['Éxito','Correo inválido','Fallo del servicio']
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex')
const digest=value=>hash(JSON.stringify(value))
const brand=bruma.brand,template=bruma.prototypes[0]
const assets={}
for(const [name,sha] of [[brand.logoPath,brand.logoSha256],['recursos/lago.webp',template.screens[1].elements.find(e=>e.id==='lago').imageSha256]]){
  const bytes=fs.readFileSync(path.join(root,'apps/desktop/src/main/lienzo-11',name))
  assert.equal(hash(bytes),sha)
  assets[name]='data:image/webp;base64,'+bytes.toString('base64')
}
const source={brand,template,assets}
const base=brumaWork({prototype:template,groups:{},locks:[]},source)
const data=brumaData(base,source),original=digest(base)
const variants=[{name:'Original'},...options11(brand,data.design)]
assert.equal(variants.length,6)
function prepare({name,design}){
  const after=design?{...data,design}:data
  assertStyleOnly(data,after,'theme')
  const work=design?applyBrandOperation(base,after,source):base
  const views=['ready','error'].map(state=>{
    const flow={state,booking:'lago',rules:[]}
    const result=applyBrandOperation(work,{...brumaData(work,source),flow},source)
    const html=freeHTML(result.doc)
    return {html,sha256:hash(html)}
  })
  const changes=design?summarize11(design,defaults(brand),template).changed:[]
  const cases=profiles.flatMap(profile=>states.map((scenario,i)=>({
    profile:profile.name,scenario,sha256:views[Number(i===2)].sha256
  })))
  return {name,views,cases,changes}
}
const plans=variants.map(prepare)
assert.equal(digest(base),original,'Una propuesta modificó el original.')
assert.equal(new Set(plans.map(v=>v.views[0].sha256)).size,6)

async function inspect(page,screen){
  const visible=page.locator('section[data-free-page]:visible')
  assert.equal(await visible.getAttribute('aria-label'),screen)
  const report=await visible.evaluate(async section=>{
    await document.fonts.ready
    await Promise.all(Array.from(section.querySelectorAll('img'),image=>image.decode()))
    const hex=rgb=>'#'+rgb.match(/\d+/g).slice(0,3).map(c=>Number(c).toString(16).padStart(2,'0')).join('')
    const nodes=Array.from(section.querySelectorAll('[data-free-layer]'),el=>{
      const box=el.getBoundingClientRect(),css=getComputedStyle(el)
      const control=el.matches('button,input')
      const bg=css.backgroundColor==='rgba(0, 0, 0, 0)'?getComputedStyle(section).backgroundColor:css.backgroundColor
      const label=el.getAttribute('aria-label')||el.alt||el.textContent
      const x=box.x+box.width/2,y=box.y+box.height/2
      return {
        id:el.dataset.freeLayer,tag:el.tagName,label,control,
        position:[box.x+scrollX,box.y+scrollY,box.width,box.height].map(v=>Math.round(v*100)/100),
        style:[css.fontFamily,css.fontSize,css.fontWeight,css.borderRadius,css.backgroundColor,css.color],
        clipped:el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1,
        inView:box.top>=0&&box.left>=0&&box.bottom<=innerHeight&&box.right<=innerWidth,
        covered:control&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&document.elementFromPoint(x,y)!==el,
        contrast:el.tagName==='IMG'?null:[hex(css.color),hex(bg)],
        large:parseFloat(css.fontSize)>=(Number(css.fontWeight)>=700?18.667:24)
      }
    })
    return {nodes,overflow:document.documentElement.scrollWidth>innerWidth+1}
  })
  for(const item of report.nodes){
    if(item.control)assert(item.label.trim(),'Control sin nombre')
    if(!item.contrast)continue
    const {ratio,aaLarge,aaNormal}=computeWcagContrastRatio(...item.contrast)
    item.ratio=ratio
    item.lowContrast=item.large?!aaLarge:!aaNormal
  }
  return report
}
async function run(browser,plan,task){
  const {width,height,touch}=profiles.find(p=>p.name===task.profile)
  const invalid=task.scenario===states[1],error=task.scenario===states[2]
  const view=plan.views[Number(error)]
  const page=await browser.newPage({viewport:{width,height},offline:true,hasTouch:touch,isMobile:touch,locale:'es-MX'})
  page.setDefaultTimeout(15000)
  let errors=0
  page.on('pageerror',()=>errors++)
  page.on('console',m=>{if(m.type()==='error')errors++})
  page.on('request',r=>{if(/^https?:/i.test(r.url()))errors++})
  const checkFocus=async el=>assert(await el.evaluate(node=>node===document.activeElement),'Foco inesperado')
  const form=page.getByRole('region',{name:'Acceso',exact:true})
  const field=form.getByLabel('Correo electrónico'),pass=form.getByLabel('Contraseña')
  const enter=form.getByRole('button',{name:'Iniciar sesión'})
  const board=page.getByRole('region',{name:'Mis viajes',exact:true})
  const back=board.getByRole('button',{name:'Cerrar sesión'})
  const tab=async el=>{
    await page.keyboard.press('Tab')
    await checkFocus(el)
    assert(await el.evaluate(n=>getComputedStyle(n).outlineStyle!=='none'),'Foco de teclado sin contorno')
  }
  async function submit(wrong){
    await field.fill(wrong?'sin-arroba':'viaje@example.invalid')
    if(touch)await pass.tap()
    else await tab(pass)
    await pass.fill('Ensayo-11')
    if(touch)await enter.tap()
    else{await tab(enter);await page.keyboard.press('Enter')}
  }
  try{
    await page.setContent(view.html,{waitUntil:'load'})
    const login=await inspect(page,'Acceso')
    if(touch)await field.tap()
    else await tab(field)
    if(invalid){
      await submit(true)
      await checkFocus(field)
      assert.equal(await field.getAttribute('aria-invalid'),'true')
      assert.equal(await page.getByRole('alert').innerText(),'Revisa el formato del correo.')
      assert.equal(await board.isVisible(),false)
    }
    await submit(false)
    await checkFocus(board)
    assert.equal(await page.getByRole('alert').isVisible(),false)
    const text=await board.innerText()
    assert.match(text,error?/No pudimos consultar los viajes.*Vuelve a intentarlo más tarde/s:/3 viajes .*Cabaña del lago.*Llegada a las 15:00/s)
    if(error)assert.doesNotMatch(text,/3 viajes|Confirmada/)
    const panel=await inspect(page,'Mis viajes')
    if(touch)await back.tap()
    else{await tab(back);await page.keyboard.press('Enter')}
    await checkFocus(form)
    assert.equal(await board.isVisible(),false)
    assert.equal(await field.inputValue(),'')
    assert.equal(await pass.inputValue(),'')
    assert.equal(await form.locator('[aria-invalid]').count(),0)
    assert.equal(errors,0,'Error de navegador o solicitud de red')
    const nodes=[...login.nodes,...panel.nodes]
    const controls=nodes.filter(n=>n.control)
    return {...task,focus:true,returned:true,errors,nodes,
      minContrast:Math.min(...nodes.filter(n=>n.contrast).map(n=>n.ratio)),
      minTarget:Math.min(...controls.map(n=>Math.min(...n.position.slice(2)))),
      clipped:nodes.filter(n=>n.clipped).map(n=>n.id),
      covered:controls.filter(n=>n.covered).map(n=>n.id),
      outside:controls.filter(n=>!n.inView).map(n=>n.id),
      lowContrast:nodes.filter(n=>n.lowContrast).map(n=>n.id),
      overflow:login.overflow||panel.overflow}
  }finally{await page.close()}
}

function atomic(file,contents){
  const pending=file+'.'+crypto.randomUUID()+'.tmp'
  fs.writeFileSync(pending,contents,{flag:'wx',flush:true})
  fs.renameSync(pending,file)
}
function checkpoint(file,key,plan){
  const info=fs.lstatSync(file,{throwIfNoEntry:false})
  if(!info||!info.isFile()||info.nlink!==1||info.size>2000000)return
  try{
    const {payload,sha256}=JSON.parse(fs.readFileSync(file,'utf8'))
    if(payload.key!==key||sha256!==digest(payload)||payload.rows.length!==plan.cases.length)return
    for(const [i,test] of plan.cases.entries()){
      const row=payload.rows[i]
      if(!row.focus||!row.returned||row.errors!==0||!row.nodes.length||row.minTarget<=0||row.minContrast<1||
        Object.entries(test).some(([k,v])=>row[k]!==v))return
    }
    return payload.rows
  }catch{return}
}
const factors=['Recorrido','Foco','Contraste','Tamaño','Visibilidad']
function compare(row,baseline){
  const semantics=n=>[n.id,n.tag,n.label,n.control]
  assert.deepEqual(row.nodes.map(semantics),baseline.nodes.map(semantics),'Cambió el orden, la función o el texto de una capa.')
  const delta=key=>row.nodes.filter((n,i)=>digest(n[key])!==digest(baseline.nodes[i][key])).map(n=>n.id)
  const checks=[row.returned&&!row.errors,row.focus,!row.lowContrast.length,row.minTarget>=44,
    !row.clipped.length&&!row.covered.length&&!row.overflow]
  const alerts=factors.filter((_,i)=>!checks[i])
  return {...row,styleChanges:delta('style'),boxChanges:delta('position'),alerts,score:checks.filter(Boolean).length*20}
}
const limits=[
  'Bruma conserva un lienzo de 390 × 780 px. Varía el espacio de la ventana y el método de entrada. La prueba se ejecuta en Chromium sin red, con imágenes locales, reservas ficticias y fallos de servicio simulados.',
  'El recorrido comprueba el acceso, el panel esperado, el regreso y el vaciado de ambos campos. En el caso inválido exige el aviso de formato, el foco en correo y la corrección antes de avanzar. El fallo del servicio permite cerrar sesión.',
  'El índice asigna 20 puntos por factor en cada caso y promedia los nueve casos. Una ruta incompleta o el foco en otro destino detienen la prueba. Solo se emite el informe tras completar la matriz.',
  'Recorrido exige completar la tarea sin errores. Foco comprueba el destino al navegar y el contorno al usar Tab. Contraste exige 4,5 a 1 en texto normal y 3 a 1 en texto grande sobre colores planos. Tamaño usa 44 × 44 px CSS como objetivo interno para controles.',
  'Visibilidad busca desbordamiento horizontal, contenido recortado y centros de controles tapados. La columna Fuera cuenta controles parcialmente fuera de la ventana al entrar. Se permite desplazamiento vertical y se informa aparte.',
  'La comparación usa estilos calculados, cajas y nombres de las capas frente al original del mismo perfil y estado. No mide píxeles de imágenes, rendimiento, comodidad física ni satisfacción. Faltan dispositivos físicos, participantes y lector de pantalla.'
]
function summarize(plan,rows,baseline){
  const cases=rows.map((r,i)=>compare(r,baseline[i]))
  const min=k=>Math.min(...cases.map(c=>c[k]))
  const count=k=>cases.reduce((s,c)=>s+c[k].length,0)
  return {
    name:plan.name,changes:plan.changes,score:Math.round(cases.reduce((s,c)=>s+c.score,0)/cases.length),
    minContrast:min('minContrast'),minTarget:min('minTarget'),flags:count('alerts'),outside:count('outside'),cases
  }
}
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
function render({engine,results}){
  const heading='Bruma · Prueba del recorrido'
  const header=names=>'<thead><tr>'+names.map(n=>'<th scope="col">'+n+'</th>').join('')+'</tr></thead>'
  const row=(first,cells)=>'<tr><th scope="row">'+first+'</th>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>'
  const summary=results.map((r,i)=>{
    const swatch=r.cases[0].nodes.find(n=>n.tag==='BUTTON').contrast[1]
    assert(/^#[0-9a-f]{6}$/.test(swatch))
    return row('<a href="#v'+i+'"><i style="background:'+swatch+'"></i>'+escape(r.name)+'</a>',
      [r.score+'/100',r.cases.length+'/9',r.minContrast.toFixed(2),r.minTarget+' px',r.flags,r.outside])
  }).join('')
  const details=results.map((r,i)=>{
    const rows=r.cases.map(c=>row(c.profile,[c.scenario,c.score,c.minContrast.toFixed(2),c.styleChanges.length,
      c.boxChanges.length,c.outside.length,escape(c.alerts.join(', ')||'Ninguna')])).join('')
    return '<section id="v'+i+'"><a class="top" href="#inicio">Resumen ↑</a><h2>'+escape(r.name)+'</h2>'+
      '<p>'+(i?escape(r.changes.join(' · ')):'Referencia de comparación de las cinco propuestas.')+'</p>'+
      '<div tabindex="0"><table><caption>Capas con estilo o posición diferente en '+escape(r.name)+'</caption>'+
      header(['Perfil','Escenario','Índice','Contraste','Estilo','Caja','Fuera','Alertas'])+'<tbody>'+rows+'</tbody></table></div></section>'
  }).join('')
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\';base-uri \'none\';form-action \'none\'">'+
    '<title>'+heading+'</title><style>'+
    'body{background:#f0f3ef;color:#173d36;font:1rem/1.55 system-ui,sans-serif;margin:auto;padding:4%;max-width:1040px}'+
    'h1{font-size:clamp(2rem,6vw,3.5rem);line-height:1.08;margin:.3em 0}h2{margin:0}p{max-width:84ch}'+
    'header{padding-bottom:1rem}header b{letter-spacing:.12em;font-size:.86rem}section{background:white;border-radius:16px;margin:1rem 0;padding:3%}'+
    'section:target{outline:3px solid #21594c}a{color:#16594a;text-underline-offset:.16em}.top{float:right}'+
    'i{display:inline-block;width:.9em;height:.9em;border-radius:3px;margin-right:.55em;outline:1px solid #354d45}'+
    'div{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap;font-size:.94rem;font-variant-numeric:tabular-nums}'+
    'caption{text-align:left;padding:1em 0;font-weight:bold}th,td{border-bottom:1px solid #cedad3;text-align:left;padding:.5em .6em}'+
    'thead{background:#e8f1ec}:focus-visible{outline:3px solid #954415;outline-offset:2px}@media print{section{break-inside:avoid}table{font-size:8pt}div{overflow:visible}.top{display:none}}'+
    '</style></head><body><header id="inicio"><b>LIENZO 1.1 · ENSAYO WEB</b><h1>'+heading+'</h1>'+
    '<p>45 recorridos completos de las propuestas y 9 del original. Elige un diseño para revisar cómo se comporta frente a la referencia.</p>'+
    '<p>'+profiles.map(p=>p.name+' '+p.width+' × '+p.height+(p.touch?' con toque emulado':' con teclado')).join(' · ')+'</p></header>'+
    '<main><section><h2>Comparación</h2><div tabindex="0"><table><caption>Mínimos y alertas acumuladas en nueve recorridos</caption>'+
    header(['Diseño','Índice','Completos','Contraste','Control','Alertas','Fuera'])+'<tbody>'+summary+'</tbody></table></div>'+
    '<p>Comprueba las alertas antes de elegir. Este informe no modifica tu documento.</p></section>'+details+
    '<section><h2>Cómo leer el resultado</h2>'+limits.map(t=>'<p>'+escape(t)+'</p>').join('')+
    '<p>Chromium '+escape(engine)+' · <a href="G5-Bruma.json">Mediciones en JSON</a></p></section></main></body></html>'
}

async function main(){
  fs.mkdirSync(cache,{recursive:true})
  for(const dir of [out,cache])assert(!fs.lstatSync(dir).isSymbolicLink(),'La carpeta de resultados es un enlace.')
  const browser=await chromium.launch({headless:true,executablePath:process.env.LIENZO_CHROMIUM||undefined})
  try{
    const engine=browser.version()
    const key=digest({engine,node:process.version,runner:hash(fs.readFileSync(__filename)),original,profiles,states,
      outputs:plans.map(({name,cases,changes})=>({name,cases,changes}))})
    const records=[]
    let reused=0
    for(const [index,plan] of plans.entries()){
      const file=path.join(cache,index+'.json')
      let rows=process.argv.includes('--fresh')?null:checkpoint(file,key,plan)
      if(rows){
        reused+=rows.length
        console.log(plan.name+' · 9 casos recuperados con huella verificada')
      }else{
        rows=[]
        for(const test of plan.cases){
          try{rows.push(await run(browser,plan,test))}
          catch(e){console.error(plan.name,test.profile,test.scenario);throw e}
        }
        const payload={key,rows}
        atomic(file,JSON.stringify({payload,sha256:digest(payload)}))
        console.log(plan.name+' · 9 casos completados')
      }
      records.push(rows)
      if(index===2&&process.argv.includes('--pause-after-two')){
        console.log('Pausa tras dos propuestas y el original. Repite sin --pause-after-two para continuar.')
        return
      }
    }
    assert.equal(records.flat().length,54)
    const results=plans.map((plan,i)=>summarize(plan,records[i],records[0]))
    const report={schema:'lienzo-g5/1',engine,key,profiles,states,factors,limits,results}
    atomic(path.join(out,'G5-Bruma.json'),JSON.stringify(report,null,2)+'\n')
    atomic(path.join(out,'G5-Bruma.html'),render(report))
    console.log('G5 · 45 recorridos de alternativas + 9 de referencia. Recuperados '+reused+', nuevos '+(54-reused)+'.')
    console.log('Factores por revisar en el informe · '+results.reduce((s,r)=>s+r.flags,0))
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
