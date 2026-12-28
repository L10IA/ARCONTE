'use strict'
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const deps=process.env.LIENZO_NODE_MODULES
const {chromium}=require(path.join(deps,'playwright'))
const {readQR}=require('./qr-reader.cjs')
const out=path.resolve(process.argv[2])
const directory=path.relative(path.resolve(__dirname,'../..'),out)
assert(directory.startsWith('..'+path.sep))
const helper=path.join(out,'device-lab.cjs')
require(path.join(deps,'esbuild')).buildSync({stdin:{resolveDir:__dirname,contents:`
  export {qrImage11} from '../../packages/core/src/lienzo-11-qr.ts'
  export {privateWifi11,deviceBridge11} from '../../apps/desktop/src/main/lienzo-11/devices.ts'
  export {openPreview11} from '../../packages/core/src/lienzo-11-preview.ts'
  export {brumaWork,writeUnited} from '../../packages/core/src/lienzo-11-document.ts'
  export {bruma} from '../../apps/desktop/src/main/lienzo-11/bruma.ts'
`},bundle:true,platform:'node',target:'node24',format:'cjs',outfile:helper})
const {qrImage11,openPreview11,bruma,brumaWork,writeUnited,deviceBridge11}=require(helper)
const assets=Object.fromEntries(['marca.webp','lago.webp'].map(n=>['recursos/'+n,'data:image/webp;base64,'+
  fs.readFileSync(path.join(__dirname,'../../apps/desktop/src/main/lienzo-11/recursos',n)).toString('base64')]))
const source={template:bruma.prototypes[0],brand:bruma.brand,assets}
const work=brumaWork({prototype:source.template,groups:{},locks:[]},source)
const raw=writeUnited(work,source)
fs.writeFileSync(path.join(out,'bruma-dispositivo.json'),JSON.stringify({source,raw}))
;(async()=>{
  const b=await chromium.launch({headless:true,executablePath:process.env.LIENZO_CHROMIUM})
  const local={address:'127.0.0.1',prefix:32}
  const bridge=deviceBridge11(source,true)
  const p=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  const qr=await b.newPage()
  const events=[]
  p.on('pageerror',e=>events.push(e.name))
  const frame=p.frameLocator('iframe')
  const closed=()=>p.getByText(/Vista cerrada/).waitFor({timeout:9500})
  async function decode(image){
    await qr.setContent('<img src="'+image+'" width="285">')
    return readQR(qr.locator('img'))
  }
  try{
    const [n]=await bridge.networks()
    await assert.rejects(bridge.shareQR(n.id,raw,false))
    const link=await bridge.shareQR(n.id,raw,true)
    await assert.rejects(bridge.shareQR(n.id,raw,true))
    const url=await decode(link.image)
    assert(url.startsWith('http://127.0.0.1:'))
    await p.goto(url,{waitUntil:'domcontentloaded'})
    await frame.getByRole('button',{name:'Iniciar sesión'}).waitFor({timeout:9000})
    assert.equal(new URL(p.url()).hash,'')
    assert(bridge.qrStatus()?.opened)
    await frame.getByLabel('Correo electrónico').fill('mal')
    await frame.getByLabel('Contraseña').fill('Ejemplo-11')
    await frame.getByRole('button',{name:'Iniciar sesión'}).tap()
    await frame.getByRole('alert').waitFor()
    await frame.getByLabel('Correo electrónico').fill('visita@example.invalid')
    await frame.getByRole('button',{name:'Iniciar sesión'}).tap()
    await frame.getByRole('button',{name:'Cerrar sesión'}).waitFor()
    await p.screenshot({path:path.join(out,'movil-prueba.png')})
    await p.setViewportSize({width:844,height:390})
    await frame.getByRole('button',{name:'Cerrar sesión'}).tap()
    await frame.getByRole('button',{name:'Iniciar sesión'}).waitFor()
    await p.getByRole('button',{name:'Avisar que ya probé'}).tap()
    await p.getByText(/Prueba comunicada/).waitFor()
    assert(bridge.qrStatus()?.reported)
    bridge.revokeQR()
    await closed()
    assert.equal(await p.locator('iframe').count(),0)
    console.log('Matriz QR leída después de rasterizar. Acceso, aviso, giro, regreso, confirmación y cierre remoto en navegador táctil simulado.')
    const visible=structuredClone(work.doc)
    visible.pages[0].layers[0].hidden=true
    visible.pages[0].layers[0].text='CENTINELA_PRIVADO'
    const trial=await openPreview11(visible,local,4500)
    try{
      assert.equal(await decode(qrImage11(trial.url)),trial.url)
      const current=new URL(trial.url),old=new URL(url)
      assert.notEqual(current.hash,old.hash)
      const shell=await (await fetch(current.origin)).text()
      assert(!/Bruma|CENTINELA_PRIVADO|Iniciar sesión/.test(shell))
      const noKey=await fetch(current.origin+'/view',{method:'POST',headers:{Origin:current.origin}})
      assert.equal(noKey.status,404)
      const stolen=await fetch(current.origin+'/view',{method:'POST',headers:{Origin:current.origin,'X-Lienzo':old.hash.slice(1)}})
      assert.equal(stolen.status,404)
      await p.goto(trial.url,{waitUntil:'domcontentloaded'})
      await frame.getByRole('button',{name:'Iniciar sesión'}).waitFor({timeout:4500})
      assert(!(await p.locator('iframe').getAttribute('srcdoc')).includes('CENTINELA_PRIVADO'))
      console.log('Sin diseño en la página inicial, sin acceso anónimo ni texto oculto en el visor.')
      await closed()
      assert(!trial.status().active)
      assert.equal(await p.locator('iframe').count(),0)
      console.log('Enlace anterior rechazado por la sesión nueva y caducidad acelerada verificada sin recargar.')
    }finally{trial.revoke()}
    assert.deepEqual(events,[])
  }finally{bridge.revokeQR();await b.close()}
})().catch(e=>{console.error(String(e.stack).replace(/http:\S+/g,'[vista]'));process.exitCode=1})
