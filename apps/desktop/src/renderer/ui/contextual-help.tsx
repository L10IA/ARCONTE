import { useEffect, useRef, useState } from 'react';
import {
  MANUAL_GUIDES,
  getContextualHelpForView,
  getGuidesForSection,
  type ContextualHelpViewKind,
} from './contextual-help-content.ts';
import { isProduct, productInfo, products, requestGuide, takeGuideRequest } from './product-catalog.ts';
import { FeatureMap } from './feature-map.tsx';
import { ActionIcon } from './icons.tsx';

const VIEW_LABELS: ReadonlyArray<{ id: ContextualHelpViewKind; label: string }> = [
  { id: 'home', label: 'Inicio' },
  { id: 'chat', label: 'Chat directo' },
  { id: 'tasks', label: 'Tareas' },
  { id: 'task', label: 'Detalle' },
  { id: 'projects', label: 'Proyectos' },
  { id: 'organization', label: 'Organización' },
  ...products.map(({id,label})=>({id,label})),
  { id: 'preferences', label: 'Configuración' },
];

export function ContextualHelpControl({
  viewKind,
  open: controlledOpen,
  onOpenChange,
}: {
  viewKind: ContextualHelpViewKind;
  open?: boolean;
  onOpenChange?: (nextOpen: boolean) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [selectedView, setSelectedView] = useState<ContextualHelpViewKind>(viewKind);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const featureIndex = useRef<HTMLDetailsElement>(null);
  const drawerHeadingRef = useRef<HTMLHeadingElement>(null);

  const open = controlledOpen ?? internalOpen;

  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) {
      setInternalOpen(next);
    }
    onOpenChange?.(next);
  };

  useEffect(() => {
    setSelectedView(viewKind);
    return () => { if (isProduct(viewKind)) takeGuideRequest(viewKind); };
  }, [viewKind]);

  useEffect(() => {
    if (!open) return;
    drawer.current?.showModal();
    drawerHeadingRef.current?.focus();
  }, [open]);

  const activeSection = getContextualHelpForView(selectedView);
  const recommendedGuides = getGuidesForSection(activeSection);

  const handleToggle = () => {
    const next = !open;
    if (next) {
      setSelectedView(viewKind);
    }
    setOpen(next);
    if (next) {
      requestAnimationFrame(() => drawerHeadingRef.current?.focus());
    }
  };

  const handleClose = () => {
    setOpen(false);
    requestAnimationFrame(() => toggleRef.current?.focus());
  };

  return (
    <>
      <button
        ref={toggleRef}
        type="button"
        className="button contextual-help-toggle"
        data-testid="contextual-help-toggle"
        aria-expanded={open}
        aria-controls="contextual-help-drawer"
        onClick={handleToggle}
      >
        <ActionIcon name="info" /> Ayuda
      </button>

      {open && (
        <dialog
          id="contextual-help-drawer"
          ref={drawer}
          onCancel={event => { event.preventDefault(); handleClose(); }}
          aria-labelledby="contextual-help-title"
          data-testid="contextual-help-drawer"
          className="help-drawer"
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <p className="meta" style={{ marginBottom: 4 }}>Ayuda de ARCONTE</p>
              <h2
                id="contextual-help-title"
                ref={drawerHeadingRef}
                tabIndex={-1}
                style={{ fontSize: 16, lineHeight: 1.25 }}
              >
                {activeSection.title}
              </h2>
            </div>
            <button
              type="button"
              className="button text-button"
              data-testid="contextual-help-close"
              aria-label="Cerrar ayuda contextual"
              onClick={handleClose}
            >
              <ActionIcon name="close" /> Cerrar
            </button>
          </div>

          <p style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--muted)' }}>
            {activeSection.summary}
          </p>

          {selectedView===viewKind && isProduct(viewKind) && <button type="button" className="button" data-testid="help-product-guide"
            onClick={()=>{
              setOpen(false);
              requestGuide(viewKind);
            }}>Guía de este producto</button>}

          <details className="help-feature-map" ref={featureIndex}>
            <summary>Mapa de funciones</summary>
            <FeatureMap helpOnly onSelect={destination => {
              setSelectedView(destination);
              if (featureIndex.current) featureIndex.current.open = false;
              requestAnimationFrame(() => drawerHeadingRef.current?.focus());
            }} />
          </details>

          <div style={{ display: 'grid', gap: 6 }}>
            <label htmlFor="contextual-help-topic" className="meta">
              Consultar otra sección
            </label>
            <select
              id="contextual-help-topic"
              data-testid="contextual-help-topic-select"
              value={selectedView}
              onChange={event => setSelectedView(event.target.value as ContextualHelpViewKind)}
              style={{ minHeight: 34, padding: '4px 8px', fontSize: 13 }}
            >
              {VIEW_LABELS.map(item => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>

          <section aria-labelledby="contextual-help-steps-title" style={{ display: 'grid', gap: 6 }}>
            <h3 id="contextual-help-steps-title" style={{ fontSize: 13, color: 'var(--muted)' }}>
              Qué puedes hacer aquí
            </h3>
            <ol style={{ display: 'grid', gap: 6, paddingLeft: 18, listStyle: 'decimal', fontSize: 13, lineHeight: 1.45 }}>
              {activeSection.steps.map(step => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </section>

          {isProduct(selectedView) && <section className="guide-lessons" aria-label="Prácticas por tema">
            <h3>Aprender por tarea</h3>
            {productInfo(selectedView).lessons.map(lesson=><details key={lesson.title}>
              <summary>{lesson.title}</summary>
              <p>{lesson.body}</p>
            </details>)}
          </section>}

          {activeSection.shortcuts.length > 0 && (
            <section aria-labelledby="contextual-help-shortcuts-title" style={{ display: 'grid', gap: 6 }}>
              <h3 id="contextual-help-shortcuts-title" style={{ fontSize: 13, color: 'var(--muted)' }}>
                Atajos útiles
              </h3>
              <ul style={{ display: 'grid', gap: 6 }}>
                {activeSection.shortcuts.map(item => (
                  <li
                    key={item.keys}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 8px',
                      border: '1px solid var(--border)',
                      borderRadius: 'var(--radius-control)',
                      background: 'var(--surface)',
                      fontSize: 12,
                    }}
                  >
                    <kbd style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{item.keys}</kbd>
                    <span style={{ color: 'var(--muted)', textAlign: 'right' }}>{item.action}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="status-banner is-notice" style={{ fontSize: 12, lineHeight: 1.45 }}>
            {activeSection.limitations}
          </div>

          <section aria-labelledby="contextual-help-guides-title" style={{ display: 'grid', gap: 6 }}>
            <h3 id="contextual-help-guides-title" style={{ fontSize: 13, color: 'var(--muted)' }}>
              Guías relacionadas
            </h3>
            <ul style={{ display: 'grid', gap: 6 }}>
              {recommendedGuides.map(guide => (
                <li
                  key={guide.id} data-manual={guide.relativePath}
                  style={{
                    padding: '8px 10px',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-control)',
                    background: 'var(--surface)',
                    display: 'grid',
                    gap: 3,
                  }}
                >
                  <strong style={{ fontSize: 13 }}>{guide.title}</strong>
                  <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>{guide.summary}</span>
                </li>
              ))}
            </ul>
          </section>

          <details>
            <summary style={{ fontSize: 13, fontWeight: 600 }}>
              Consultar las 9 guías rápidas
            </summary>
            <ul style={{ display: 'grid', gap: 6, marginTop: 8 }}>
              {MANUAL_GUIDES.map(guide => (
                <li
                  key={guide.id}
                  style={{
                    padding: '6px 8px',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-control)',
                    background: 'var(--canvas)',
                    fontSize: 12,
                    display: 'grid',
                    gap: 2,
                  }}
                >
                  <strong>{guide.title}</strong>
                  <span style={{ lineHeight: 1.5 }}>{guide.summary}</span>
                </li>
              ))}
            </ul>
          </details>
        </dialog>
      )}
    </>
  );
}
