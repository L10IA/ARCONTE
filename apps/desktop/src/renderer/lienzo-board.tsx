import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { lienzoNodeAccessibleName, type LienzoDocument, type LienzoNode, type LienzoFrame } from '../../../../packages/contracts/src/lienzo.ts';
import { computeWcagContrastRatio, type VisualImageAsset } from '../../../../packages/contracts/src/visual-studio.ts';
import { LienzoImagePreview } from './lienzo-image-preview.tsx';
import { LienzoIcon } from './lienzo-icons.tsx';

export function frameTextColor(background: string): string | undefined {
  if (!/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(background)) return undefined;
  if (computeWcagContrastRatio('#292824', background).ratio >= 4.5) return '#292824';
  if (computeWcagContrastRatio('#f1e6d4', background).ratio >= 4.5) return '#f1e6d4';
  return computeWcagContrastRatio('#000000', background).ratio >= 4.5 ? '#000000' : '#ffffff';
}

type Box = Pick<LienzoNode, 'x' | 'y' | 'width' | 'height'>;
type Props = {
  doc: LienzoDocument;
  active: boolean;
  busy: boolean;
  targetFrame: LienzoFrame | null;
  selectedNode: LienzoNode | null;
  assets: VisualImageAsset[];
  select: (node: LienzoNode | null, frame: string | null) => void;
  move: (nodeId: string, x: number, y: number, revision: number) => Promise<boolean>;
  children: ReactNode;
};

function bounds(items: Box[]): Box {
  if (items.length === 0) return { x: 0, y: 0, width: 1280, height: 800 };
  const x = Math.min(...items.map(item => item.x));
  const y = Math.min(...items.map(item => item.y));
  const right = Math.max(...items.map(item => item.x + item.width));
  const bottom = Math.max(...items.map(item => item.y + item.height));
  return { x, y, width: right - x, height: bottom - y };
}

type Drag = {
  pointerId: number;
  element: HTMLDivElement;
  node: LienzoNode;
  revision: number;
  startX: number;
  startY: number;
  scale: number;
};

export function LienzoBoard({ doc, active, busy, targetFrame, selectedNode, assets, select, move, children }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const [layersOpen, setLayersOpen] = useState(false);
  const drag = useRef<Drag | null>(null);
  const cancelledClick = useRef(false);
  const layers = doc.nodes.filter(node => !node.hidden);
  const frameTextColors = new Map(doc.frames.map(frame => [frame.id, frameTextColor(frame.background)]));
  const targetId = targetFrame?.id ?? null;
  const showPanel = !!selectedNode || layersOpen;
  const focus = targetFrame ?? bounds(layers.filter(node => !node.frameId));
  const world = bounds([...doc.frames, ...layers, focus]);
  const fit = Math.min(1, Math.max(1, size.width - 64) / focus.width, Math.max(1, size.height - 64) / focus.height);
  const scale = zoom ?? fit;
  const singleFrame = zoom === null && world.x === focus.x && world.y === focus.y
    && world.width === focus.width && world.height === focus.height;
  const offsetX = size.width / 2 - (world.x + (singleFrame ? world.width / 2 : 0)) * scale;
  const offsetY = size.height / 2 - (world.y + (singleFrame ? world.height / 2 : 0)) * scale;

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el || !active) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(el);
    return () => observer.disconnect();
  }, [active]);

  useLayoutEffect(() => { setZoom(null); }, [targetId]);

  // Los márgenes permiten centrar hasta los marcos de los extremos. El encuadre
  // pertenece a esta vista y nunca crea revisiones en el documento compartido.
  function center(box: Box) {
    viewport.current?.scrollTo({
      left: (box.x + box.width / 2 - world.x) * scale,
      top: (box.y + box.height / 2 - world.y) * scale,
    });
  }

  useLayoutEffect(() => {
    if (!active) return;
    center((zoom !== null && selectedNode) || focus);
  }, [active, targetId, scale, zoom, size.width, size.height, world.x, world.y, focus.x, focus.y, focus.width, focus.height]);

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el || !selectedNode || !active) return;
    const x = offsetX + selectedNode.x * scale - el.scrollLeft;
    const y = offsetY + selectedNode.y * scale - el.scrollTop;
    if (x >= size.width || y >= size.height || x + selectedNode.width * scale <= 0 || y + selectedNode.height * scale <= 0) {
      center(selectedNode);
    }
  }, [active, selectedNode?.id, selectedNode?.x, selectedNode?.y, size.width, size.height, scale]);

  function pick(node: LienzoNode) {
    select(node, node.frameId ?? null);
  }

  function beginDrag(event: PointerEvent<HTMLDivElement>, node: LienzoNode) {
    cancelledClick.current = false;
    if (!event.isPrimary || event.button !== 0 || busy || node.locked || drag.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      node, pointerId: event.pointerId, element: event.currentTarget, revision: doc.revision,
      startX: event.clientX, startY: event.clientY, scale,
    };
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const pending = drag.current;
    if (!pending || event.pointerId !== pending.pointerId) return;
    const dx = Math.round((event.clientX - pending.startX) / pending.scale);
    const dy = Math.round((event.clientY - pending.startY) / pending.scale);
    pending.element.style.translate = `${dx}px ${dy}px`;
  }

  function cancelDrag() {
    if (!drag.current) return;
    drag.current.element.style.removeProperty('translate');
    drag.current = null;
    cancelledClick.current = true;
  }

  useLayoutEffect(() => cancelDrag, [active, doc.revision, scale]);

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const pending = drag.current;
    if (!pending || event.pointerId !== pending.pointerId) return;
    const dx = event.clientX - pending.startX;
    const dy = event.clientY - pending.startY;
    pending.element.style.removeProperty('translate');
    drag.current = null;
    if (Math.hypot(dx, dy) < 3) return;
    const { node, revision } = pending;
    void move(node.id, node.x + Math.round(dx / pending.scale), node.y + Math.round(dy / pending.scale), revision);
  }

  return (
    <div className="lienzo-studio">
      <div className="lienzo-viewbar">
        <button type="button" className="lienzo-action" aria-expanded={showPanel}
          onClick={() => {
            if (showPanel) select(null, targetId);
            setLayersOpen(!showPanel);
          }}>
          <LienzoIcon name="layers" />Capas
        </button>
        <span className="lienzo-counts">
          {doc.frames.length === 1 ? '1 marco' : `${doc.frames.length} marcos`} · {doc.nodes.length === 1 ? '1 capa' : `${doc.nodes.length} capas`}
        </span>
        {targetFrame && <span className="lienzo-dimensions">{targetFrame.width} × {targetFrame.height} px</span>}
        <div role="group" aria-label="Zoom de la maqueta" className="lienzo-zoom">
          <button type="button" className="lienzo-action" title="Alejar" aria-label="Alejar"
            disabled={scale <= .01} onClick={() => setZoom(Math.max(.01, scale / 1.25))}><LienzoIcon name="minus" /></button>
          <button type="button" className="lienzo-action" title="Ver al 100 %" aria-label="Ver al 100 %" onClick={() => setZoom(1)}>
            {Math.max(1, Math.round(scale * 100))} %
          </button>
          <button type="button" className="lienzo-action" title="Acercar" aria-label="Acercar"
            disabled={scale >= 4} onClick={() => setZoom(Math.min(4, scale * 1.25))}><LienzoIcon name="plus" /></button>
          <button type="button" className="lienzo-action" title="Ajustar al marco" aria-pressed={zoom === null}
            onClick={() => { setZoom(null); center(focus); }}><LienzoIcon name="fit" />Ajustar</button>
        </div>
      </div>
      <div className={`lienzo-stage-layout${showPanel ? '' : ' no-inspector'}`}>
        <div className="lienzo-grid-viewport" data-testid="lienzo-grid-viewport" ref={viewport}
          tabIndex={0} role="region" aria-label="Área de la maqueta" aria-describedby="lienzo-help">
          <div className="lienzo-world" style={singleFrame ? { width: '100%', height: '100%' } : {
            width: world.width * scale + size.width, height: world.height * scale + size.height,
          }} onClick={() => select(null, targetId)}>
            <div className="lienzo-infinite-surface" style={{
              left: offsetX, top: offsetY, transform: `scale(${scale})`, '--indicator': `${1 / scale}px`,
            } as CSSProperties}>
              {doc.frames.map(frame => (
                <div key={frame.id}
                  className={`lienzo-frame-box${targetId === frame.id ? ' is-selected' : ''}`}
                  data-frame-id={frame.id}
                  style={{
                    left: frame.x, top: frame.y, width: frame.width, height: frame.height,
                    background: frame.background,
                  }}
                  onClick={event => { event.stopPropagation(); select(null, frame.id); }}
                />
              ))}
              {layers.map(node => (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  className={`lienzo-node-item lienzo-node-${node.kind}${selectedNode?.id === node.id ? ' is-selected' : ''}`}
                  aria-label={lienzoNodeAccessibleName(node)}
                  aria-pressed={selectedNode?.id === node.id}
                  data-locked={!!node.locked}
                  onPointerDown={event => beginDrag(event, node)}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={cancelDrag}
                  onLostPointerCapture={cancelDrag}
                  data-node-kind={node.kind}
                  data-node-variant={node.kind === 'button' ? node.buttonVariant ?? 'primary' : undefined}
                  data-node-frame={node.frameId ?? ''}
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${node.width}px`,
                    height: `${node.height}px`,
                    background: node.style?.fill,
                    border: node.style?.stroke && node.kind !== 'line' && node.kind !== 'arrow'
                      ? `${node.style.strokeWidth ?? 1}px solid ${node.style.stroke}`
                      : undefined,
                    borderRadius: node.kind === 'ellipse' ? '9999px' : `${node.style?.radius ?? 4}px`,
                    fontSize: node.style?.fontSize ? `${node.style.fontSize}px` : node.kind === 'text' ? '18px' : undefined,
                    opacity: node.style?.opacity ?? 1,
                    '--lienzo-node-ink': node.frameId ? frameTextColors.get(node.frameId) : undefined,
                  } as CSSProperties}
                  onClick={event => {
                    event.stopPropagation();
                    if (!cancelledClick.current) pick(node);
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Escape') cancelDrag();
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      pick(node);
                    }
                  }}
                >
                  {node.kind === 'image' && (
                    <LienzoImagePreview
                      key={`${doc.projectId}:${node.imageRelativePath}:${node.imageSha256}`}
                      asset={assets.find(asset => asset.projectId === doc.projectId && asset.relativePath === node.imageRelativePath
                        && (!node.imageSha256 || asset.currentSha256 === node.imageSha256))}
                      name={node.name}
                      viewportRef={viewport}
                      eager={active && selectedNode?.id === node.id}
                    />
                  )}
                  {(node.kind === 'line' || node.kind === 'arrow') && (
                    <svg aria-hidden="true" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none">
                      <path d={`M0 ${node.height / 2}H${node.width}`} stroke={node.style?.stroke ?? 'currentColor'} strokeWidth={node.style?.strokeWidth ?? 2} />
                      {node.kind === 'arrow' && (
                        <path d={`M${Math.max(0, node.width - node.height / 2)} 0L${node.width} ${node.height / 2}L${Math.max(0, node.width - node.height / 2)} ${node.height}Z`} fill={node.style?.stroke ?? 'currentColor'} />
                      )}
                    </svg>
                  )}
                  {(node.kind === 'text' || node.kind === 'button') && (node.text ?? node.name)}
                </div>
              ))}
            </div>
          </div>
        </div>
        {showPanel && (
          <aside className="lienzo-sidebar" aria-label="Propiedades y capas">
            <div className="lienzo-panel-heading">
              <h2>Capas visibles</h2>
              <button type="button" className="lienzo-action" aria-label="Cerrar panel de capas"
                onClick={() => { select(null, targetId); setLayersOpen(false); }}><LienzoIcon name="close" size={16} /></button>
            </div>
            <div className="lienzo-layers" role="group" aria-label="Capas visibles">
              {!layers.length && <p>Inserta una forma, texto o una imagen para ver sus propiedades.</p>}
              {[...layers].reverse().map(node => (
                <button className="lienzo-action" type="button" key={node.id}
                  aria-label={`Seleccionar capa ${node.name}`} aria-pressed={selectedNode?.id === node.id}
                  title={node.name} onClick={() => { pick(node); center(node); }}>
                  <LienzoIcon name={node.kind} size={16} /><span>{node.name}</span>
                  {node.locked && <LienzoIcon name="lock" size={15} />}
                </button>
              ))}
            </div>
            {children}
          </aside>
        )}
      </div>
      <p className="lienzo-help" id="lienzo-help">
        {selectedNode?.locked ? 'Esta capa está bloqueada.' : layers.length
          ? 'Arrastra una capa o cambia su posición con X e Y en el inspector.'
          : 'Elige una herramienta para añadir la primera capa. Usa Marco para crear otra mesa de trabajo.'}
      </p>
    </div>
  );
}
