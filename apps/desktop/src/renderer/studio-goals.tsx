import { useEffect, useId, useRef, useState } from 'react';
import { ActionIcon, type ActionIconName } from './ui/icons.tsx';
import { guideKey, readGuide, requestGuide, type Product } from './ui/product-catalog.ts';
import './studio-goals.css';

type Choice = { id: string; label: string; hint: string; icon: ActionIconName; run: () => void };

function firstVisit(product: Product) {
  try { return readGuide(localStorage.getItem(guideKey(product))).state === 'new'; }
  catch { return false; }
}

/** A local navigation aid. Choosing a goal never runs a command or edits a document. */
export function StudioGoals({ product, current, active, guided, busy, initial, actions, recent, intro }: {
  product: Product; current: string; active: boolean; guided: boolean; busy: boolean;
  initial: boolean; actions: Choice[]; recent: Choice[]; intro: string;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<boolean | null>(() => firstVisit(product) ? null : false);
  const expanded = (open ?? initial) && active && !guided;
  const wasActive = useRef(active);
  useEffect(() => {
    // The shell shows the toggle before it finishes activating the workspace:
    // a click made in that gap must survive the activation.
    const activated = active && !wasActive.current;
    wasActive.current = active;
    if (guided || !active || (!initial && !activated)) setOpen(false);
  }, [active, guided, initial]);
  if (guided) return null;
  function choice(item: Choice) {
    return <button key={item.id} className="studio-goal" type="button" disabled={busy}
      aria-labelledby={id + item.id} aria-describedby={id + item.id + '-hint'}
      data-testid={product + '-goal-' + item.id}
      onClick={() => { setOpen(false); trigger.current?.focus({preventScroll:true}); item.run(); }}>
      <ActionIcon name={item.icon} size={20} />
      <span><strong id={id + item.id}>{item.label}</strong><span id={id + item.id + '-hint'}>{item.hint}</span></span>
      <span aria-hidden="true">→</span>
    </button>;
  }
  return <section className={'studio-goals studio-goals-' + product} aria-labelledby={id + '-title'}
    onKeyDown={event => {
      if (!expanded || event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
    }}>
    <button className="studio-goals-toggle" ref={trigger} type="button" data-testid={product + '-goals'}
      aria-expanded={expanded} aria-controls={id} onClick={() => setOpen(!expanded)}>
      <strong id={id + '-title'}>{product === 'lienzo' ? '¿Qué quieres crear?' : '¿Qué quieres hacer?'}</strong>
      {!expanded && <span className="studio-goals-current">{current}</span>}
      <span className="studio-goals-label">{expanded ? 'Ocultar opciones' : 'Ver opciones'}</span>
    </button>
    <div id={id} hidden={!expanded}>
      <p className="studio-goals-hint">{intro}</p>
      <div className="studio-goals-body">
        <div className="studio-goals-main">
          {actions.map(choice)}
          {choice({ id: 'guide', label: 'Ver la guía paso a paso', icon: 'info',
            hint: product === 'forge' ? 'Practica con una ficha para convertir CSV a JSON.' : 'Diseña y prueba una pantalla de acceso en móvil.',
            run: () => requestGuide(product) })}
        </div>
        {!!recent.length && <div className="studio-goals-resume">
          <h3>{product === 'lienzo' ? 'Tus documentos' : 'Continuar en FORJA'}</h3>
          {recent.map(choice)}
        </div>}
      </div>
    </div>
  </section>;
}
