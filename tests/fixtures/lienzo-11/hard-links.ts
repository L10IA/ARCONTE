import {linkSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {TestContext} from 'node:test';

/** Comprueba el permiso del entorno con dos archivos ajenos a la aplicación. */
export function hardLinks11(t:TestContext):boolean{
  if(process.platform!=='win32')return true;
  const folder=mkdtempSync(join(tmpdir(),'lienzo-11-permiso-'));
  try{
    const source=join(folder,'origen');
    writeFileSync(source,'prueba');
    try{linkSync(source,join(folder,'copia'));}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=='EPERM')throw error;
      t.skip('Windows no permite crear enlaces físicos en la carpeta temporal (EPERM).');
      return false;
    }
    return true;
  }finally{rmSync(folder,{recursive:true,force:true});}
}
