'use strict'
// A4. La ayuda del editor y las fichas para evaluar la comprensión comparten el mismo catálogo.
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const {chromium} = require(path.join(process.env.LIENZO_NODE_MODULES,'playwright'))
const free=process.argv.includes('--free')
const connected=process.argv.includes('--connected')
const united=connected||process.argv.includes('--united')
const {connectedHelp}=require('../../apps/desktop/src/renderer/lienzo-11/connected-guidance.ts')
const {unitedHelp:original}=require('../../apps/desktop/src/renderer/lienzo-11/united-guidance.ts')
const {webHelp,protectionHelp}=require('../../apps/desktop/src/renderer/lienzo-11/stage-five-guidance.ts')
const {deviceHelp}=require('../../apps/desktop/src/renderer/lienzo-11/device-guidance.ts')
const {resizeHelp}=require('../../apps/desktop/src/renderer/lienzo-11/resize-guidance.ts')
const unitedHelp=connected?{...original,...webHelp,...connectedHelp,...protectionHelp,...deviceHelp,...resizeHelp}:{...original,...webHelp,...resizeHelp}
const {freeHelp}=require('../../apps/desktop/src/renderer/lienzo-11/free-guidance.ts')
const {guidance,functions11} = united?{guidance:{...freeHelp,...unitedHelp},functions11:[...Object.keys(freeHelp),...Object.keys(unitedHelp)]}:free?{guidance:freeHelp,functions11:Object.keys(freeHelp)}:require('../../apps/desktop/src/renderer/lienzo-11/guidance.ts')
const study=connected?'LIENZO con agentes y proyectos':united?'Documento unificado':free?'Estudio libre':'Bruma'
const out = path.resolve(process.argv[2])
const picture = 'data:image/webp;base64,' + fs.readFileSync(path.join(__dirname,'../../apps/desktop/src/main/lienzo-11/recursos/lago.webp')).toString('base64')
const groups = united||free?[
  ...(connected?[
    ['QR y dispositivo','shareQR','pairDevice'],['Prueba y revocación','testDevice','revokeQR'],
    ['Recuperación y guardado','recovery','saveSafety'],
    ['Elegir y consultar','chooseAgent','directChat'],['Boceto y conversación','directDrawing','continuity'],
    ['Proyecto y documento','project','attach'],['Versiones y conflictos','versions','conflict']
  ]:[]),
  ...(united?[
    ['Adaptar la composición','resize','resizeAgent'],['Ampliar imágenes','enhance','enhanceReview'],
    ['Textos e idiomas','glossary','language'],['Entregar imágenes','raster','pdf'],['Prueba y revisión','profiles','reviewPack'],
    ['Documento y plantilla','document','bruma'],['Boceto asistido','sketch','interpret'],
    ['Edición por chat','chat','agent'],['Agente y navegación','drawingAgent','navigation'],['Revisión y archivo','review','archive']
  ]:[]),
  ['Primeros pasos','start','insert'],['Pantallas y posición','pages','move'],['Estilo y capas','style','layers'],
  ['Copias y navegación','repeat','link'],['Campos e imágenes','fields','media'],['Prueba y guardado','test','save'],
  ['Exportación y atajos','export','shortcuts'],
]:[
  ['Primeros pasos','practice','open'],['El editor','select','theme'],
  ['Edición directa','direct','style'],['Control de cambios','review','lock'],
  ['Navegación','test','size'],['Entrega local','export','assets'],['Recuperación y ayuda','undo','help'],
  ['Organizar capas','groups','arrange'],['Revisar la estructura','duplicate','impact'],
  ['Diseño adaptable','multi','rotate'],['Versiones','reference','checkpoint'],['Proyecto editable','package','reopen'],
  ['Aprobación parcial','subset','restore'],['Marca del proyecto','brand','palette'],['Estilos y excepciones','fonts','override'],
  ['Mapa de pantallas','map','detail'],['Probar el recorrido','route','audit'],['Entrega para desarrollo','react','variables'],
  ['Pruebas y permisos','trace','assignment'],['Consumo y revisión','budget','verification'],
  ['Importar estilos','importDesign','aliases'],['Recursos y conflictos','resources','conflicts'],
  ['Datos y acciones','flow','binding'],['Rutas condicionales','condition','states'],
  ['Laboratorio de estados','compareStates','simulation'],['Propuestas de diseño','alternatives','iterate'],
  ['Prueba y dirección visual','tryOption','direction'],['Referencias privadas','sample','preferences'],
  ['Precisión','precision','lasso'],['Medidas y edición por lote','measure','batch'],
]
const order = groups.flatMap(([,a,b])=>[a,b])
assert.deepEqual([...order].sort(),[...functions11].sort())
const esc = s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const num = i=>String(i+1).padStart(2,'0')
function sheet(i,name,body) {
  return `<section>
    <header><div><b>◩　LIENZO <em>1.1</em></b><h1>${name}</h1></div><img alt="" src="${picture}"></header>
    <main>${body}</main>
    <footer><span>ARCONTE　 /　 ${study} · Editor de prueba　 /　 F1 abre la ayuda</span><b>${num(i)}　/　${groups.length+Math.ceil(order.length/10)}</b></footer>
  </section>`
}
function lesson(id) {
  const g = guidance[id]
  return `<article>
    <h2><em>${num(order.indexOf(id))}</em>　${esc(g.title)}</h2>
    <p>${esc(g.hint)}</p>
    <ol>${g.instructions.map(s=>'<li>'+esc(s)+'</li>').join('')}</ol>
    <aside><strong>${esc(g.question)}</strong>${g.options.map((s,i)=>'<div><em>'+('AB'[i])+'.</em>　'+esc(s)+'</div>').join('')}</aside>
    <div class="task"><em>Por tu cuenta</em>　${esc(g.exercise)}</div>
  </article>`
}
const pages = groups.map(([name,a,b],i)=>sheet(i,name,lesson(a)+lesson(b)))
for(const start of Array.from({length:Math.ceil(order.length/10)},(_,i)=>i*10))pages.push(sheet(pages.length,'Respuestas · '+(start+1)+' a '+Math.min(order.length,start+10),`<div class="key">
  <p>Responde primero en cada ficha. Después, explica tu elección y realiza la tarea de memoria en una copia de ${study}.</p>
  ${order.slice(start,start+10).map((id,i)=>'<div><em>'+num(start+i)+'　'+'AB'[guidance[id].correct]+'</em><span>'+esc(guidance[id].explanation)+'</span></div>').join('')}
  </div>`))
const html = `<!doctype html><html lang="es"><meta charset="utf-8"><title>LIENZO 1.1 · Guías de uso y ejercicios de ${study}</title>
<style>
@page{size:A4;margin:0}
*{box-sizing:border-box}
html{print-color-adjust:exact}
body,h1,h2,p,ol{margin:0}
body{color:#172840;font:11.6pt/1.41 'Segoe UI',sans-serif}
section{display:grid;width:210mm;height:296.7mm;padding:13mm 16mm 9mm;grid-template-rows:36mm minmax(0,1fr) 9mm;break-after:page}
section:last-child{break-after:auto}
header,footer{display:flex;justify-content:space-between;align-items:flex-start}
img{width:66mm;height:30mm;object-fit:cover;border-radius:2mm}
header b{display:block;letter-spacing:.14em;padding-top:2mm}
em{color:#1256aa;font-weight:650;font-style:normal}
h1{font-size:25pt;letter-spacing:-.035em;font-weight:650;margin-top:3mm}
main{display:grid;grid-auto-rows:minmax(0,1fr)}
article{border-top:1px solid #c3cfdc;padding:5.6mm 0 3mm}
h2{font-size:17pt;line-height:1.2;letter-spacing:-.02em}
p{color:#435974;margin-top:2mm}
ol{padding:0 0 0 6mm;margin:3mm 0}
li{padding-left:1mm;margin-bottom:1mm}
li::marker{font-weight:600;color:#1256aa}
aside{border-radius:2mm;background:#f0f5fb;padding:3mm 4mm;font-size:11pt}
strong{display:block;margin-bottom:1mm} .task{font-size:11pt;margin-top:2.8mm}
footer{font-size:9.3pt;border-top:1px solid #c3cfdc;padding-top:3mm;color:#435974}
.key{border-top:1px solid #c3cfdc;padding-top:3mm}
.key p{margin-bottom:5mm}
.key div{display:flex;border-top:1px solid #dbe3ec;gap:6mm;padding:2.9mm 0;align-items:baseline}
.key em{flex:none;font-variant-numeric:tabular-nums}
</style><body>${pages.join('')}</body></html>`
;(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.LIENZO_CHROMIUM})
  try{
    const page=await browser.newPage({offline:true})
    await page.setContent(html)
    await page.emulateMedia({media:'print'})
    const checks=await page.evaluate(async()=>{
      await document.fonts.ready
      await Promise.all([...document.images].map(i=>i.decode()))
      return [...document.querySelectorAll('article,main,.key,h1,section')].filter(e=>e.scrollHeight>e.clientHeight+1||e.scrollWidth>e.clientWidth+1)
        .map(e=>[e.tagName,e.innerText.slice(0,40),e.scrollHeight-e.clientHeight])
    })
    assert.deepEqual(checks,[])
    const pdf=await page.pdf({path:path.join(out,connected?'Guias-LIENZO-Conectado.pdf':united?'Guias-LIENZO-Unificado.pdf':free?'Guias-Estudio-libre.pdf':'Guias-LIENZO-1.1-Bruma.pdf'),tagged:true,preferCSSPageSize:true,printBackground:true})
    assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g).length,pages.length)
    console.log(functions11.length,'guías y respuestas en',pages.length,'páginas A4')
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
