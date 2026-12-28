export type Checkpoint11=()=>Promise<boolean>;

/** El temporizador y Salir comparten la misma escritura, incluso si ya terminó con error. */
export function checkpoint11(save:()=>Promise<void>):Checkpoint11{
  let running:Promise<boolean>|undefined;
  return ()=>running??=save().then(()=>true,()=>false);
}

/** Durante una copia lenta puede haber llegado otra edición. Se espera siempre la última. */
export async function flushCheckpoints11(pending:{current?:Checkpoint11}):Promise<boolean>{
  while(pending.current){
    const task:Checkpoint11=pending.current;
    const ok=await task();
    if(pending.current===task)return ok;
  }
  return true;
}
