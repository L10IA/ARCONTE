import { createElement, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { BrandKit, Prototype } from '../../../../packages/contracts/src/lienzo-prototype.ts';
import { prototypePage, prototypeStyles, type SurfaceNode } from './prototype-code.ts';
import './prototype-surface.css';

type Props = {
  prototype: Prototype;
  brand: BrandKit;
  screenId: string;
  onNavigate: (id: string) => void;
  editing: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  assets: Record<string, string>;
  mobile: boolean;
  readOnly?: boolean;
  onEmptyLogin?: () => void;
};

const reactNames: Record<string, string> = {
  class: 'className', tabindex: 'tabIndex', maxlength: 'maxLength', minlength: 'minLength',
  autocomplete: 'autoComplete', spellcheck: 'spellCheck', autocapitalize: 'autoCapitalize',
};

function renderNode(node: SurfaceNode | string, index: number): ReactNode {
  if (typeof node === 'string') return node;
  const props: Record<string, unknown> = { key: node.attrs['data-proto-element'] ?? index };
  for (const [key, value] of Object.entries(node.attrs)) props[reactNames[key] ?? key] = value;
  if (node.vars) {
    props.style = Object.fromEntries(Object.entries(node.vars).map(([name, value]) => ['--pt-' + name, value])) as CSSProperties;
  }
  return createElement(node.tag, props, ...node.children.map(renderNode));
}

function fieldError(input: HTMLInputElement, invalid: boolean) {
  if (invalid) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  const error = input.nextElementSibling;
  if (error instanceof HTMLElement) error.hidden = !invalid;
}

export function PrototypeSurface({ prototype, brand, screenId, onNavigate, editing, selectedId, onSelect, assets, mobile,
  readOnly = false, onEmptyLogin }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [shadow, setShadow] = useState<ShadowRoot | null>(null);
  const pendingFocus = useRef<string | null>(null);
  const screen = prototype.screens.find(item => item.id === screenId)
    ?? prototype.screens.find(item => item.id === prototype.startId) ?? prototype.screens[0];

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    // Shadow DOM aísla el diseño. La seguridad depende del árbol declarativo
    // cerrado y de la hoja fija, sin inyectar HTML o scripts del prototipo.
    const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(prototypeStyles);
    root.adoptedStyleSheets = [sheet];
    setShadow(root);
  }, []);

  useLayoutEffect(() => {
    if (!shadow || !screen || editing || pendingFocus.current !== screen.id) return;
    shadow.querySelector<HTMLElement>('[data-proto-screen]')?.focus({ preventScroll: true });
    pendingFocus.current = null;
  }, [shadow, screen, editing]);

  function activate(target: Element) {
    const item = target.closest<HTMLElement>('[data-proto-element]');
    if (readOnly || !item || !screen) return;
    if (editing) {
      if (item.dataset.protoElement) onSelect(item.dataset.protoElement);
      return;
    }
    if (!(item instanceof HTMLButtonElement)) return;
    const region = item.closest<HTMLElement>('[data-proto-screen]');
    if (!region) return;
    let first: HTMLInputElement | undefined;
    for (const field of Array.from(region.querySelectorAll('input'))) {
      fieldError(field, !field.validity.valid);
      if (!field.validity.valid) first ??= field;
    }
    if (first) {
      first.focus();
      // Solo se comunica el resultado de la validación nativa, jamás lo escrito.
      if (mobile && screen.kind === 'login'
          && region.querySelector<HTMLInputElement>('input[type=email]')?.validity.valueMissing
          && region.querySelector<HTMLInputElement>('input[type=password]')?.validity.valueMissing) {
        onEmptyLogin?.();
      }
      return;
    }
    const id = item.dataset.protoTarget;
    if (!id || !prototype.screens.some(candidate => candidate.id === id)) {
      const warning = region.querySelector<HTMLElement>('.pt-alert');
      if (warning) warning.hidden = false;
      return;
    }
    // Los valores se mantienen solo en los controles y nunca pasan al padre.
    for (const field of Array.from(region.querySelectorAll('input'))) field.value = '';
    pendingFocus.current = id;
    onNavigate(id);
  }

  return (
    <div className={`prototype-surface${mobile ? ' is-mobile' : ''}`} data-testid="prototype-surface"
      data-mode={readOnly ? 'review' : editing ? 'edit' : 'preview'} ref={host}>
      {shadow && createPortal(
        <div className="pt-root" key={JSON.stringify([prototype.id, screen?.id, editing, readOnly])}
          onClick={event => { if (event.target instanceof Element) activate(event.target); }}
          onInput={event => {
            if (event.target instanceof HTMLInputElement && event.target.validity.valid) fieldError(event.target, false);
          }}
          onKeyDown={event => {
            const target = event.target;
            if (event.nativeEvent.isComposing || !(target instanceof Element)) return;
            if (editing && (event.key === 'Enter' || event.key === ' ') && target.closest('[data-edit]')) {
              event.preventDefault();
              activate(target);
            } else if (event.key === 'Enter' && target instanceof HTMLInputElement) {
              event.preventDefault();
              event.currentTarget.querySelector<HTMLButtonElement>('button[data-proto-target]')?.click();
            }
          }}>
          {screen
            ? renderNode(prototypePage(prototype, screen, brand, assets, { editing, selectedId, readOnly }), 0)
            : <p role="status">Añade una pantalla para probar la navegación.</p>}
        </div>,
        shadow,
      )}
    </div>
  );
}
