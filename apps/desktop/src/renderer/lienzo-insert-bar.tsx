import { LienzoIcon } from './lienzo-icons.tsx';
import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { lienzoButtonVariants, type LienzoButtonVariant, type LienzoFrame, type LienzoNodeKind } from '../../../../packages/contracts/src/lienzo.ts';

type ShapeKind = Exclude<LienzoNodeKind, 'button' | 'image'>;

export const lienzoButtonLabels: Record<LienzoButtonVariant, string> = {
  primary: 'Primario',
  secondary: 'Secundario',
  outline: 'Contorno',
  text: 'Texto',
  'icon-only': 'Solo ícono',
};

const frames = [
  { name: 'Escritorio', width: 1440, height: 900 },
  { name: 'Móvil', width: 390, height: 844 },
  { name: 'Horizontal 16:9', width: 1920, height: 1080 },
  { name: 'Vertical 9:16', width: 1080, height: 1920 },
  { name: 'Cuadrado 1:1', width: 1080, height: 1080 },
];

const shapes: { kind: ShapeKind; label: string }[] = [
  { kind: 'rect', label: 'Rectángulo' },
  { kind: 'ellipse', label: 'Elipse' },
  { kind: 'line', label: 'Línea' },
  { kind: 'arrow', label: 'Flecha' },
  { kind: 'text', label: 'Texto' },
];

type FrameSize = Pick<LienzoFrame, 'name' | 'width' | 'height'>;

interface Props {
  disabled: boolean;
  availableFrames: readonly LienzoFrame[];
  frameId: string | null;
  selectFrame(id: string | null): void;
  addFrame(frame: FrameSize): void;
  addShape(kind: ShapeKind): void;
  addButton(variant: LienzoButtonVariant): void;
  pickImage(): void;
  showGallery(): void;
  showGenerator(): void;
  showBlender(): void;
}

function closeMenu(event: MouseEvent<HTMLButtonElement> | FormEvent<HTMLFormElement>) {
  const menu = event.currentTarget.closest('details');
  if (menu) {
    menu.querySelector('summary')?.focus();
    menu.open = false;
  }
}

export function LienzoInsertBar(props: Props) {
  const [name, setName] = useState('');
  const [width, setWidth] = useState('1280');
  const [height, setHeight] = useState('800');

  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dismiss = (event: Event) => {
      const menu = bar.current?.querySelector<HTMLDetailsElement>('details[open]');
      if (menu && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, []);

  return (
    <div ref={bar} className="lienzo-insert-bar" role="group" aria-label="Insertar en Maqueta" onKeyDown={event => {
      if (event.key !== 'Escape' || !(event.target instanceof HTMLElement)) return;
      const menu = event.target.closest('details');
      if (menu?.open) {
        event.preventDefault();
        menu.open = false;
        menu.querySelector('summary')?.focus();
      }
    }}>
      <details className="lienzo-insert-menu" name="lienzo-insert">
        <summary><LienzoIcon name="frame" />Marco<LienzoIcon name="chevron" size={13} /></summary>
        <div className="lienzo-insert-popover">
          {frames.map(frame => (
            <button type="button" key={frame.name} disabled={props.disabled} onClick={event => {
              closeMenu(event);
              props.addFrame(frame);
            }}>
              <span>{frame.name}</span><small>{frame.width} × {frame.height}</small>
            </button>
          ))}
          <form className="lienzo-custom-frame" onSubmit={event => {
            event.preventDefault();
            if (props.disabled) return;
            closeMenu(event);
            props.addFrame({ name: name.trim() || 'Marco personalizado', width: Number(width), height: Number(height) });
          }}>
            <label className="lienzo-field">
              Nombre del marco
              <input value={name} maxLength={120} onChange={event => setName(event.target.value)} />
            </label>
            <div className="lienzo-field-row">
              <label className="lienzo-field">
                Ancho del marco
                <input required type="number" min={40} max={8192} value={width} onChange={event => setWidth(event.target.value)} />
              </label>
              <label className="lienzo-field">
                Alto del marco
                <input required type="number" min={40} max={8192} value={height} onChange={event => setHeight(event.target.value)} />
              </label>
            </div>
            <button type="submit" disabled={props.disabled}>Crear marco personalizado</button>
          </form>
        </div>
      </details>
      {shapes.map(shape => (
        <button type="button" className="lienzo-insert-button" key={shape.kind} disabled={props.disabled} onClick={() => props.addShape(shape.kind)}>
          <LienzoIcon name={shape.kind} />{shape.label}
        </button>
      ))}
      <details className="lienzo-insert-menu" name="lienzo-insert">
        <summary><LienzoIcon name="button" />Botón<LienzoIcon name="chevron" size={13} /></summary>
        <div className="lienzo-insert-popover">
          {lienzoButtonVariants.map(variant => (
            <button type="button" key={variant} disabled={props.disabled} onClick={event => {
              closeMenu(event);
              props.addButton(variant);
            }}>Botón {lienzoButtonLabels[variant].toLowerCase()}</button>
          ))}
        </div>
      </details>
      <details className="lienzo-insert-menu" name="lienzo-insert">
        <summary><LienzoIcon name="image" />Imagen<LienzoIcon name="chevron" size={13} /></summary>
        <div className="lienzo-insert-popover">
          <button type="button" disabled={props.disabled} onClick={event => {
            closeMenu(event);
            props.pickImage();
          }}>Elegir archivo…</button>
          <button type="button" disabled={props.disabled} onClick={event => {
            closeMenu(event);
            props.showGallery();
          }}>Galería del proyecto…</button>
          <button type="button" disabled={props.disabled} onClick={event => {
            closeMenu(event);
            props.showGenerator();
          }}>Generar imagen…</button>
          <button type="button" disabled={props.disabled} onClick={event => {
            closeMenu(event);
            props.showBlender();
          }}>Blender…</button>
        </div>
      </details>
      <select title={props.availableFrames.find(frame => frame.id === props.frameId)?.name ?? 'Fuera de marco'}
        aria-label="Marco de destino"
        value={props.frameId ?? ''}
        disabled={props.disabled}
        onChange={event => props.selectFrame(event.target.value || null)}
      >
        <option value="">Fuera de marco</option>
        {props.availableFrames.map(frame => <option value={frame.id} key={frame.id}>{frame.name}</option>)}
      </select>
    </div>
  );
}
