import { createElement, type ComponentProps, type ReactNode } from 'react';
import { modelBrand } from '../../model-brand.ts';
import { ArconteMark } from './icons.tsx';

/** ID supplied by the client, with the exact catalogue name when available. */
export interface ModelDescriptor { id: string; name: string }

export function confirmedModel(id: unknown, name?: unknown): ModelDescriptor | null {
  return typeof id === 'string' && id ? { id, name: typeof name === 'string' && name ? name : id } : null;
}

function OpenAiMark({ className }: { className?: string }) {
  return (
    <svg data-brand="openai" className={className} aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="currentColor">
      <path d="M22.28 9.82a5.98 5.98 0 0 0-.51-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9 5.98 5.98 0 0 0 4.5 2.01 6.06 6.06 0 0 0 5.78-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.74-7.07zm-9.04 12.6a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .4-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.5 4.5zm-9.66-4.12a4.47 4.47 0 0 1-.54-3.02l.14.09 4.78 2.75a.78.78 0 0 0 .79 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.16-1.65zM2.34 7.9a4.48 4.48 0 0 1 2.36-1.97V11.6a.77.77 0 0 0 .39.68l5.82 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9zm16.6 3.85-5.84-3.38 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.68a.79.79 0 0 0-.4-.67zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.68zM8.31 12.86 6.29 11.7a.08.08 0 0 1-.04-.06V6.06a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.79.79 0 0 0-.4.68zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5z" />
    </svg>
  );
}

function modelFamily(model: ModelDescriptor | null) {
  return model && modelBrand(model.id, model.name);
}

function renderFamilyMark([brand, file]: NonNullable<ReturnType<typeof modelFamily>>, className?: string) {
  if (brand === 'openai') return <OpenAiMark className={className} />;
  return <img className={className} data-brand={brand} src={`./visual/modelos/${file}`} alt="" draggable={false} />;
}

/** Text carries the accessible name. Unknown models keep their own label. */
export function ModelSymbol({ model }: { model: ModelDescriptor | null }) {
  const family = modelFamily(model);
  if (family) return renderFamilyMark(family, 'model-symbol');
  if (model && /^arconte\b/i.test(model.id)) return <ArconteMark size={16} className="model-symbol" />;
  if (model && /^forja\b/i.test(model.id)) return <img className="model-symbol" src="./forja.svg" alt="" draggable={false} />;
  return null;
}

export function ModelLabel({ id, children }: { id: string; children: ReactNode }) {
  return <span className="model-label"><ModelSymbol model={confirmedModel(id, children)} />{children}</span>;
}

/** Keep the native keyboard, forms, option values and focus handling. */
export function ModelPicker({ children, className, ...props }: ComponentProps<'select'>) {
  return <select {...props} className={className ? `model-select ${className}` : 'model-select'}>
    <button type="button">{createElement('selectedcontent')}</button>
    {children}
  </select>;
}

export function ModelChoice({ model, children, value, ...props }: ComponentProps<'option'> & { model?: string }) {
  // Chromium clones the selected option into <selectedcontent>. If an async
  // catalogue changes its label under the same value, refresh that clone too.
  const descriptor = confirmedModel(model ?? value, children);
  const identity = JSON.stringify([descriptor?.id, typeof children === 'string' ? children : null]);
  return <option key={identity} {...props} value={value}>
    <ModelSymbol model={descriptor} /><span>{children}</span>
  </option>;
}

export function ModelIdentity({ model, detail, compact = false }: {
  model: ModelDescriptor | null; detail?: string; compact?: boolean;
}) {
  const family = modelFamily(model);
  const label = model?.name || 'Modelo sin confirmar';
  return (
    <span className={`model-identity${compact ? ' model-identity-compact' : ''}`}>
      {family && <span className="model-plate">{renderFamilyMark(family)}</span>}
      <span className="model-copy">
        <strong className={family ? 'model-name' : 'model-name model-neutral'} translate="no" title={model?.id}>{label}</strong>
        {detail && <small className="model-detail">{detail}</small>}
      </span>
    </span>
  );
}
