'use strict'
// Generate the isolated distribution using only the already available local runtime.
const path=require('node:path'),fs=require('node:fs')
const root=path.resolve(__dirname,'../..')
const modules=path.resolve(process.env.LIENZO_NODE_MODULES||path.join(root,'node_modules'))
if(!process.argv[2]||!path.isAbsolute(process.argv[2])||!path.relative(root,process.argv[2]).startsWith('..'+path.sep))
  throw Error('Elige una carpeta de salida externa.')
const out=path.resolve(process.argv[2])
const qa=process.argv.includes('--qa')
const electron=path.join(modules,'electron','dist','electron.exe')
if(!fs.existsSync(electron))throw Error('No se encontró el entorno local de Electron.')
const data=Object.fromEntries(['marca.webp','lago.webp'].map(name=>['recursos/'+name,
  'data:image/webp;base64,'+fs.readFileSync(path.join(root,'apps/desktop/src/main/lienzo-11/recursos',name)).toString('base64')]))
if(!fs.existsSync(path.join(out,'LIENZO-Unificado.html')))throw Error('Construye primero la vista desde build.cjs.')
function compile(target,profile,fixture){
  require(path.join(modules,'esbuild')).buildSync({entryPoints:[path.join(__dirname,'connected-main.ts')],
    platform:'node',format:'cjs',bundle:true,outfile:path.join(out,target),nodePaths:[modules],minify:true,
    external:['electron'],target:'node24',define:{ORIGINALS:JSON.stringify(data),QA_PROFILE:JSON.stringify(profile),TEST_CLIENT:String(fixture)}})
}
compile('estudio.cjs','',false)
if(/Retomar la visita|Visita nocturna|Cliente de prueba|ARCONTE-LIENZO-11-LAB/.test(fs.readFileSync(path.join(out,'estudio.cjs'),'utf8')))
  throw Error('Se detectaron elementos de ensayo en la distribución.')
fs.copyFileSync(path.join(__dirname,'sandbox.cjs'),path.join(out,'sandbox.cjs'))
const run='@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE="\r\nset "NODE_OPTIONS="\r\nset "ELECTRON_NO_ASAR="\r\nstart "" "'+electron+'" "%~dp0estudio.cjs"\r\n'
fs.writeFileSync(path.join(out,'Abrir LIENZO 1.1.cmd'),run)
if(qa){
  const laboratory=path.join(process.env.LOCALAPPDATA,'ARCONTE-LIENZO-11-LAB')
  fs.mkdirSync(laboratory,{recursive:true})
  const profile=fs.mkdtempSync(path.join(laboratory,'qa-'))
  fs.writeFileSync(path.join(out,'qa-profile.txt'),profile)
  compile('ensayo.cjs',profile,true)
  compile('clientes.cjs',profile,false)
}
console.log('LIENZO 1.1 · escritorio local',qa?'con ensayos separados':'')
