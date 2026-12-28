import {useLayoutEffect,useRef,useState} from 'react';
import { functions11, guidance, type Function11 } from './guidance.ts';

export function Guide11({topic,close,resume,deferred}:{topic:Function11;close:()=>void;resume?:()=>void;deferred?:boolean}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [id,select]=useState(topic);
  const [answer,set]=useState<number>();
  const [query,search]=useState('');
  const item=guidance[id];
  const fold=(v:string)=>v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  const matched=functions11.filter(k=>fold([guidance[k].title,guidance[k].hint,...guidance[k].instructions].join(' ')).includes(fold(query.trim())));
  useLayoutEffect(()=>{
    const d=dialog.current!;
    const active = document.activeElement;
    const previous = active?.shadowRoot?.activeElement??active;
    d.showModal();
    return ()=>{d.close();if(previous instanceof HTMLElement)previous.focus({preventScroll:true});};
  },[]);
  function go(k:Function11) {
    select(k);set(undefined);
    dialog.current?.querySelector<HTMLElement>('h2')?.focus();
  }
  return <dialog className="le-help" aria-label="Guías de uso" ref={dialog} onCancel={e=>{e.preventDefault();close();}}>
    <header><strong>Guías de uso</strong><button onClick={close} aria-label="Cerrar guías">Cerrar ×</button></header>
    <div className="le-library">
      <nav aria-label="Temas de ayuda">
        <input type="search" aria-label="Buscar una guía" value={query} placeholder="Buscar una guía" onChange={e=>search(e.target.value)}/>
        {matched.map(k=><button type="button" key={k} onClick={()=>go(k)} aria-pressed={k===id}>{guidance[k].title}</button>)}
        {!matched.length&&<button onClick={()=>search('')}>Sin resultados · Ver todas</button>}
      </nav>
      <section>
        <h2 tabIndex={-1}>{item.title}</h2>
        <p>{item.hint}</p>
        <ol>{item.instructions.map(s=><li key={s}>{s}</li>)}</ol>
        <div className="le-question">
          <b>Comprueba lo aprendido</b>
          <p>{item.question}</p>
          {item.options.map((option,i)=><button key={i} aria-pressed={answer===i} onClick={()=>set(i)}>{option}</button>)}
          <div role="status">{answer!==undefined&&<p><strong>{answer===item.correct?'Correcto. ':'Puedes intentarlo otra vez. '}</strong>{item.explanation}</p>}</div>
        </div>
        <h3>Prueba por tu cuenta</h3><p>{item.exercise}</p>
        {id==='practice'&&resume?<>{deferred&&<p>La práctica aparecerá al volver a Diseñar y terminar cualquier edición pendiente.</p>}
          <button className="le-action" onClick={resume}>{deferred?'Retomar al volver a Diseñar':'Mostrar práctica'}</button></>
          :<button className="le-action" onClick={close}>Volver al editor</button>}
      </section>
    </div>
  </dialog>;
}
