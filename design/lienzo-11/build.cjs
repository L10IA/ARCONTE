// Run from the 1.1 checkout with an explicit output directory outside the repository.
const path = require('node:path');
const fs = require('node:fs');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'../..');
const modules=path.resolve(process.env.LIENZO_NODE_MODULES||path.join(root,'node_modules'));
const out=process.argv[2]&&path.resolve(process.argv[2]);
if(!out||!path.isAbsolute(process.argv[2])||!path.relative(root,out).startsWith('..'+path.sep))throw Error('Indica una carpeta de pruebas externa.');
const read=f=>fs.readFileSync(f,'utf8');
const studio=require('./history.cjs')(out);
const originals={};
for(const name of ['lago.webp','marca.webp']){
 if(process.argv.includes('--missing')&&name==='lago.webp')continue;
 const ref='recursos/'+name;
 originals[ref]='data:image/webp;base64,'+fs.readFileSync(path.join(root,'apps/desktop/src/main/lienzo-11',ref)).toString('base64');
}
const result=require(path.join(modules,'esbuild')).buildSync({
 entryPoints:[path.join(__dirname,'study.tsx')],absWorkingDir:root,nodePaths:[modules],outfile:path.join(out,'study.js'),
 platform:'browser',bundle:true,charset:'utf8',minify:true,jsx:'automatic',write:false,
 define:{SAVED_STUDIO:JSON.stringify(studio),ORIGINALS:JSON.stringify(originals),'process.env.NODE_ENV':'"production"'},legalComments:'none'
});
const part=ext=>result.outputFiles.find(f=>f.path.endsWith(ext)).text;
const code='/*! React, ReactDOM and Scheduler · '+read(path.join(modules,'react/LICENSE'))+' */\n'+part('.js');
if(/<\/script/i.test(code))throw Error('Cierre de script inesperado.');
const digest=createHash('sha256').update(code.replace(/\r\n?/g,'\n')).digest('base64');
const {freeScriptHash}=require('../../packages/core/src/lienzo-11-free-export.ts');
const policy="default-src 'none'; frame-src 'self'; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-"+digest+"' 'sha256-"+freeScriptHash+"'";
const doc='<!doctype html><html lang="es"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LIENZO 1.1 · Bruma · Copia de prueba</title><style>body{margin:0}'+part('.css')+'</style><main id="editor"></main><script>'+code+'</script></html>';
fs.mkdirSync(out,{recursive:true});
const file=path.join(out,process.argv.includes('--missing')?'recurso-ausente.html':'LIENZO-1.1.html');
fs.writeFileSync(file,doc);
console.log(path.basename(file),Buffer.byteLength(doc),'bytes');
if(!process.argv.includes('--missing')){
  fs.writeFileSync(path.join(out,'LIENZO-Unificado.html'),doc.replace('<html lang="es">','<html lang="es" data-united>').replace('Bruma · Copia de prueba','Documento unificado'));
  fs.writeFileSync(path.join(out,'Estudio-libre.html'),doc.replace('<html lang="es">','<html lang="es" data-free>').replace('Bruma · Copia de prueba','Estudio libre'));
}
