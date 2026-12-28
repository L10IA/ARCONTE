import { useEffect, useRef, useState, type RefObject } from 'react';
import type { VisualImageAsset } from '../../../../packages/contracts/src/visual-studio.ts';
import { safeRasterDataUrl } from './ui/safe-raster-data-url.ts';

const VIEWPORT_MARGIN_PX = 160;

function isWithinViewport(element: HTMLElement, root: HTMLElement | null): boolean {
  // Elementos ocultos (p. ej. pestaña inactiva con [hidden]) no tienen rectángulos de layout.
  if (element.getClientRects().length === 0) return false;
  const rect = element.getBoundingClientRect();
  const bounds = root
    ? root.getBoundingClientRect()
    : { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth };
  return (
    rect.bottom >= bounds.top - VIEWPORT_MARGIN_PX &&
    rect.top <= bounds.bottom + VIEWPORT_MARGIN_PX &&
    rect.right >= bounds.left - VIEWPORT_MARGIN_PX &&
    rect.left <= bounds.right + VIEWPORT_MARGIN_PX
  );
}

export function LienzoImagePreview({
  asset,
  name,
  viewportRef,
  eager = false,
}: {
  asset: VisualImageAsset | undefined;
  name: string;
  viewportRef?: RefObject<HTMLDivElement | null>;
  eager?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const projectId = asset?.projectId;
  const assetId = asset?.id;
  const sha256 = asset?.currentSha256;
  const shouldLoad = eager || visible;

  useEffect(() => {
    if (shouldLoad) return;
    const element = container.current;
    if (!element) return;
    const root = viewportRef?.current ?? null;
    const check = () => {
      if (!isWithinViewport(element, root)) return false;
      setVisible(true);
      return true;
    };
    if (check()) return;

    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setVisible(true);
      observer.disconnect();
    }, { root, rootMargin: `${VIEWPORT_MARGIN_PX}px` });
    observer.observe(element);

    const scrollTarget: EventTarget = root ?? window;
    const onScroll = () => {
      if (check()) observer.disconnect();
    };
    scrollTarget.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      scrollTarget.removeEventListener('scroll', onScroll);
    };
  }, [shouldLoad, viewportRef]);

  useEffect(() => {
    if (!projectId || !assetId || !shouldLoad) return;
    let active = true;
    setFailed(false);
    void window.arconte.visualStudio.getAssetThumbnail({
      projectId,
      assetId,
      maxDimension: 640,
    }).then(result => {
      if (!active) return;
      const source = safeRasterDataUrl(result.dataUrl);
      setPreview(source);
      setFailed(!source);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [projectId, assetId, sha256, shouldLoad]);

  // Guarda también al pintar, como el resto de vistas auditadas (P2-B).
  const shownPreview = safeRasterDataUrl(preview);

  return (
    <div className="lienzo-image-preview" ref={container}>
      {asset && shownPreview
        ? <img src={shownPreview} alt="" draggable={false} onError={() => { setPreview(null); setFailed(true); }} />
        : <span>{!asset || failed ? `${name} · imagen no disponible` : name}</span>}
    </div>
  );
}
