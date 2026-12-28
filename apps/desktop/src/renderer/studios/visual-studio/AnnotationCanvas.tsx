import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import type { VisualAnnotation } from '../../../../../../packages/contracts/src/visual-studio.ts';
import { safeRasterDataUrl } from '../../ui/safe-raster-data-url.ts';

interface PinVisualMeta {
  state: 'open' | 'resolved' | 'stale';
  shape: 'circle' | 'diamond' | 'triangle';
  bg: string;
  glyph: string;
}

function pinVisualFor(annotation: VisualAnnotation): PinVisualMeta {
  if (annotation.status === 'resolved') {
    return { state: 'resolved', shape: 'diamond', bg: 'var(--success)', glyph: '✓' };
  }
  if (annotation.stale) {
    return { state: 'stale', shape: 'triangle', bg: 'var(--muted)', glyph: '↺' };
  }
  return { state: 'open', shape: 'circle', bg: 'var(--danger)', glyph: '!' };
}

function PinMarker({ visual }: { visual: PinVisualMeta }) {
  if (visual.shape === 'triangle') {
    return (
      <span
        aria-hidden="true"
        data-pin-shape="triangle"
        style={{
          width: 16,
          height: 16,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative',
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <polygon
            points="8,1 15,14 1,14"
            fill={visual.bg}
            stroke="var(--onAccent)"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <text
            x="8"
            y="12.5"
            textAnchor="middle"
            fontSize="7"
            fontWeight="700"
            fill="var(--onAccent)"
          >
            {visual.glyph}
          </text>
        </svg>
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      data-pin-shape={visual.shape}
      style={{
        width: 14,
        height: 14,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: visual.bg,
        color: 'var(--onAccent)',
        border: '2px solid var(--onAccent)',
        outline: '1.5px solid var(--canvas)',
        borderRadius: visual.shape === 'circle' ? '50%' : '2px',
        transform: visual.shape === 'diamond' ? 'rotate(45deg)' : undefined,
        fontSize: 9,
        fontWeight: 700,
        lineHeight: 1,
      }}
    >
      <span style={visual.shape === 'diamond' ? { transform: 'rotate(-45deg)' } : undefined}>
        {visual.glyph}
      </span>
    </span>
  );
}

export function AnnotationCanvas({
  helpId,
  activeCanvasPreview,
  annTarget,
  imgRef,
  parsedPinX,
  parsedPinY,
  targetAnnotations,
  pinAnnouncement,
  announce,
  onOverlayClick,
  onCanvasKeyDown,
  onSelectPin,
}: {
  helpId: string;
  activeCanvasPreview: string | null;
  annTarget: string;
  imgRef: RefObject<HTMLImageElement | null>;
  parsedPinX: number;
  parsedPinY: number;
  targetAnnotations: VisualAnnotation[];
  pinAnnouncement: string;
  announce: boolean;
  onOverlayClick: (event: MouseEvent<HTMLButtonElement>) => void;
  onCanvasKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onSelectPin: (xPct: number, yPct: number) => void;
}) {
  const canvasSrc = safeRasterDataUrl(activeCanvasPreview);
  const overlayPins = (
    <>
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: `${parsedPinX}%`,
          top: `${parsedPinY}%`,
          width: 14,
          height: 14,
          borderRadius: '50%',
          background: 'var(--warning)',
          border: '2px solid var(--onAccent)',
          outline: '1.5px solid var(--canvas)',
          transform: 'translate(-50%, -50%)',
          pointerEvents: 'none',
          zIndex: 2,
        }}
      />
      {targetAnnotations.map(annotation => {
        const pinVisual = pinVisualFor(annotation);
        return (
          <button
            key={annotation.id}
            type="button"
            aria-label={`Pin de ${annotation.author}: ${annotation.comment} (${annotation.xPct}%, ${annotation.yPct}%)`}
            title={`${annotation.author}: ${annotation.comment} (${annotation.xPct}%, ${annotation.yPct}%)`}
            data-testid={`vs-pin-${annotation.id}`}
            data-pin-state={pinVisual.state}
            onClick={event => {
              event.stopPropagation();
              onSelectPin(annotation.xPct, annotation.yPct);
            }}
            style={{
              position: 'absolute',
              left: `${annotation.xPct}%`,
              top: `${annotation.yPct}%`,
              width: 28,
              height: 28,
              minWidth: 24,
              minHeight: 24,
              padding: 0,
              border: 0,
              background: 'transparent',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              transform: 'translate(-50%, -50%)',
              cursor: 'pointer',
              zIndex: 3,
            }}
          >
            <PinMarker visual={pinVisual} />
          </button>
        );
      })}
    </>
  );

  return (
    <>
      <span
        role="status"
        aria-live={announce ? 'polite' : 'off'}
        className="visually-hidden"
        data-testid="vs-pin-announcement"
      >
        {pinAnnouncement}
      </span>

      <div
        tabIndex={0}
        role="region"
        aria-label="Lienzo de coordenadas de anotación visual"
        aria-describedby={helpId}
        className="annotation-canvas"
        data-testid="vs-annotation-canvas"
        onKeyDown={onCanvasKeyDown}
        style={{
          position: 'relative',
          marginTop: 8,
          minHeight: 160,
          borderRadius: 'var(--radius-panel)',
          border: '1px dashed var(--control)',
          background: 'var(--surface)',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {canvasSrc ? (
          <div style={{ display: 'inline-block', position: 'relative', lineHeight: 0 }}>
            <img
              ref={imgRef}
              src={canvasSrc}
              alt={`Vista para anotar ${annTarget}`}
              style={{ maxHeight: 240, maxWidth: '100%', display: 'block' }}
            />
            <button
              type="button"
              aria-label="Seleccionar coordenadas sobre la imagen"
              aria-describedby={helpId}
              onClick={onOverlayClick}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                padding: 0,
                margin: 0,
                border: 0,
                background: 'transparent',
                cursor: 'crosshair',
                zIndex: 1,
              }}
            />
            {overlayPins}
          </div>
        ) : (
          <div style={{ display: 'inline-block', position: 'relative', width: '100%', minHeight: 160 }}>
            <button
              type="button"
              aria-label="Seleccionar coordenadas en la superficie"
              aria-describedby={helpId}
              onClick={onOverlayClick}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                padding: 0,
                margin: 0,
                border: 0,
                background: 'transparent',
                cursor: 'crosshair',
                zIndex: 1,
              }}
            />
            <span
              className="acp-note"
              style={{ display: 'block', textAlign: 'center', padding: 16, pointerEvents: 'none', position: 'relative', zIndex: 0 }}
            >
              Superficie de coordenadas ({parsedPinX}%, {parsedPinY}%) · objetivo: {annTarget || 'sin seleccionar'}
            </span>
            {overlayPins}
          </div>
        )}
      </div>
    </>
  );
}
