import { useEffect, useRef, useState } from 'react';
import { guideKey, openGuideEvent, takeGuideRequest, productInfo, readGuide, resumeIndex, type GuideRecord, type GuideStep, type Product } from './product-catalog.ts';
import { useLiveAnnounce } from './use-live-announce.ts';
import './product-guide.css';

export type ProductGuideStep = GuideStep;
type Props = { product:Product; active:boolean; context?:string|null; onOpenChange?:(opened:boolean)=>void; steps: readonly GuideStep[] };
function load(product:Product) {
  try { return readGuide(localStorage.getItem(guideKey(product))); } catch { return readGuide(null); }
}

export function ProductGuide({product, active, context, steps, onOpenChange}:Props) {
  const info = productInfo(product);
  const [record,setRecord] = useState<GuideRecord>(()=>load(product));
  const [opened,setOpened] = useState(false);
  const [notice,setNotice] = useState('');
  const [temporary,setTemporary] = useState(false);
  const announce = useLiveAnnounce();
  const root = useRef<HTMLElement>(null);
  const prior = useRef(context);
  const pendingFocus = useRef(false);
  const index = Math.max(0, steps.findIndex(step=>step.id===record.step));
  const step = steps[index];
  const last = index===steps.length-1;
  const collapsed = record.state==='skipped' && !opened;

  useEffect(()=>{ onOpenChange?.(opened); },[onOpenChange,opened]);

  function save(next:GuideRecord) {
    setRecord(next);
    try {
      const key = guideKey(product);
      const value = JSON.stringify(next);
      localStorage.setItem(key,value);
      setTemporary(localStorage.getItem(key)!==value);
    } catch { setTemporary(true); }
  }
  // A help-dialog event can arrive before React commits the first visible step.
  useEffect(()=>{
    if (!pendingFocus.current) return;
    pendingFocus.current=false;
    if (!active) return;
    const target=collapsed ? document.querySelector<HTMLElement>('[data-testid="contextual-help-toggle"]')
      : root.current?.querySelector<HTMLElement>('[data-guide-title],button');
    if (target && !target.closest('[hidden]')) target.focus();
  },[active,record,opened,collapsed]);
  function show(at:number, message='') {
    const next = steps[at];
    if (!next) return;
    setOpened(true);
    setNotice(message);
    // Interrupted walks always reopen in a paused state, including on a fresh launch.
    save({state:'paused',step:next.id});
    pendingFocus.current=true;
  }
  function resume() {
    const at=resumeIndex(steps,record.step);
    show(at, at!==index ? 'Revisa este paso antes de continuar. El trabajo disponible ha cambiado.' : '');
  }
  function close(state:'skipped'|'paused'|'done') {
    setOpened(false);
    setNotice('');
    save({state,step:record.step});
    pendingFocus.current=true;
  }

  useEffect(()=>{
    if (prior.current && context!==prior.current && opened) {
      setOpened(false);
      setNotice('Cambió el proyecto. Comprueba el trabajo que está abierto al retomar.');
    }
    prior.current=context;
  },[context,opened]);

  useEffect(()=>{
    if (!active) return;
    const open=()=>{
      if (!takeGuideRequest(product)) return;
      if (record.state==='paused' || (record.state==='skipped' && record.step)) resume();
      else show(0);
    };
    window.addEventListener(openGuideEvent,open);
    open();
    return ()=>window.removeEventListener(openGuideEvent,open);
  });

  if (!step || !active || (collapsed && !temporary)) return null;
  const start=record.state==='new';
  const completed=record.state==='done';
  return <section className={'product-guide '+info.mark} ref={root} data-testid={'guide-'+product}
    aria-label={'Guía de '+info.label} onKeyDown={event=>{
      if(event.key==='Escape' && opened) {event.preventDefault();event.stopPropagation();close('paused');}
    }}>
    {opened ? <div className="guide-content">
      <div className="guide-instruction">
        <div className="guide-kicker">Guía de {info.label} · {index+1} de {steps.length}</div>
        <h2 data-guide-title="" tabIndex={-1}>{step.title}</h2>
        <p>{step.body}</p>
        {step.manual && !step.done && <small>Confirma el resultado cuando lo hayas comprobado.</small>}
        <span className="guide-done" role="status" aria-live={announce?'polite':'off'}>{step.done?'Paso comprobado.':''}</span>
      </div>
      <div className="guide-actions">
        {step.action && <button type="button" className="button" data-testid="guide-action" onClick={()=>step.action?.run()}>{step.action.label}</button>}
        {index>0 && <button className="button" type="button" data-testid="guide-back" onClick={()=>show(index-1)}>Anterior</button>}
        <button type="button" className="button primary" data-testid="guide-next" disabled={!step.done && !step.manual}
          onClick={()=>last ? close('done') : show(index+1)}>{step.manual&&!step.done?'Ya lo comprobé':last?'Terminar guía':'Siguiente'}</button>
        <button type="button" className="button" data-testid="guide-pause" onClick={()=>close('paused')}>Pausar</button>
      </div>
    </div> : !collapsed && <div className="guide-content">
      <div className="guide-instruction"><strong>{completed?'Guía completada':start?'Primera vez en '+info.label:'Guía en pausa'}</strong>
        {' '}{completed?info.outcome:start?info.invitation:step.title}</div>
      <div className="guide-actions">
        <button type="button" className="button" data-testid={completed?'guide-repeat':start?'guide-start':'guide-resume'}
          onClick={()=>completed || start ? show(0) : resume()}>{completed?'Repetir guía':start?'Empezar':'Retomar'}</button>
        <button type="button" className="button" data-testid="guide-skip" title="Puedes abrir la guía desde Ayuda"
          onClick={()=>close('skipped')}>{start?'Ahora no':'Ocultar'}</button>
      </div>
    </div>}
    {notice && <p role="status">{notice}</p>}
    {temporary && <p role="status">La guía solo podrá recordar tu progreso durante esta sesión.</p>}
  </section>;
}
