import { cp, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, type Plugin } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';

/** La aplicación compilada con un proceso principal de prueba. La ventana y el preload son los de `out`. */
export async function testApp(root: string, patch: Plugin, bilingual = false) {
  const copy=join(root,'fixture');
  const out=join(copy,'out');
  await mkdir(out,{recursive:true});
  for(const part of ['renderer','arconte.ico','preload.cjs','preload-toolbar.cjs']){
    await cp(resolve('out',part),join(out,part),{
      recursive:true,force:false,errorOnExist:true,
      async filter(path){ if((await lstat(path)).isSymbolicLink()) throw new Error('Enlace en out'); return true; },
    });
  }
  await writeFile(join(copy,'package.json'),JSON.stringify({name:'review-e2e',version:'1.0.0',main:'out/main.cjs'}));
  const languages: Plugin[] = [];
  if (bilingual) {
    const moduleAt = (name: string) => import(pathToFileURL(resolve('build/i18n', name + '.mjs')).href);
    const {loadCatalog} = await moduleAt('catalog');
    const {localizationPlugin} = await moduleAt('plugin');
    languages.push(localizationPlugin({ catalog:await loadCatalog(process.cwd()), runtime:'apps/desktop/src/i18n/runtime-main.ts' }));
  }
  await build({
    entryPoints:['apps/desktop/src/main/index.ts'],bundle:true,platform:'node',target:'node24',format:'cjs',
    external:['electron'],loader:{'.webp':'dataurl'},outfile:join(out,'main.cjs'),
    plugins:[patch, ...languages],
  });
  return copy;
}

/** Quien revisa una extensión antes de guardarla, sin ningún agente real detrás. */
export const reviewer = String.raw`
          export const nativeConfirmation=()=>async(_title,_detail,_action,offerAlways)=>offerAlways?'always':true;
          export const reviewBackend=()=>({
            async ask(prompt,names,verify){
              verify();
              const batch=prompt.match(/batch(?: to)? "([0-9a-f]{64})"/)?.[1];
              const decision=names.some(value=>value.includes('pendiente-riesgo'))?'reject':'approve';
              return {agent:'codex',output:JSON.stringify({batch,decision,risk:'low',issues:[]})};
            }, async accept(){return true;}
          });
        `;

// Keep the real gate, encrypted receipt, catalog, store, preload and IPC. The
// test-only Main has neither an AI reviewer nor an HTTPS transport available.
export async function extensionFixture(root:string, bilingual = false) {
  const seen=new Set<string>();
  const copy=await testApp(root,{name:'isolated-review',setup(api){
      api.onLoad({filter:/[\\/]extension-agent\.ts$/},()=> {
        seen.add('review');
        return {loader:'ts',contents:reviewer};
      });
      api.onLoad({filter:/[\\/]remote-mcp-transport\.ts$/},async ({path})=>{
        seen.add('remote');
        const source=await readFile(path,'utf8');
        const prefix=source.split('export class RemoteMcpTransport')[0];
        return {loader:'ts',contents:prefix+`
          export class RemoteMcpTransport {
            async list(url){
              if(url!=='https://tools.example.org/mcp') throw new Error('Destino fuera de prueba');
              if(${bilingual}) return [{name:'glossary',description:'Look up a word.',
                server:{name:'demo',version:'1.2.3',protocol:'2025-06-18'},
                inputSchema:{type:'object',properties:{word:{type:'string'}},required:['word']}}];
              return [{name:'diccionario',description:'Consulta términos en el diccionario.',
                server:{name:'demo',version:'1.2.3',protocol:'2025-06-18'},
                inputSchema:{type:'object',properties:{palabra:{type:'string'}},required:['palabra']}}];
            }
            async call(url,tool,args,signal,verify){
              verify();
              if(${bilingual} && url==='https://tools.example.org/mcp' && tool.name==='glossary')return 'Definition of '+args.word;
              if(url!=='https://tools.example.org/mcp'||tool.name!=='diccionario')throw new Error();
              return 'Definición local de '+args.palabra;
            }
          }
        `};
      });
    }}, bilingual);
  expect([...seen].sort()).toEqual(['remote','review']);
  return copy;
}
