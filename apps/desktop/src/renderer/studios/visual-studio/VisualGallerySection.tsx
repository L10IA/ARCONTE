import type { FormEvent } from 'react';
import type { VisualImageAsset } from '../../../../../../packages/contracts/src/visual-studio.ts';
import { safeRasterDataUrl } from '../../ui/safe-raster-data-url.ts';

export interface PreviewEntry {
  status: 'loading' | 'ready' | 'error';
  dataUrl?: string;
  error?: string;
}

export interface VisualGallerySectionProps {
  projectId: string;
  assets: VisualImageAsset[];
  previews: Record<string, PreviewEntry>;
  busy: boolean;
  versionPath: string;
  setVersionPath: (value: string) => void;
  versionKey: string;
  setVersionKey: (value: string) => void;
  versionProvenance: string;
  setVersionProvenance: (value: string) => void;
  versionNotes: string;
  setVersionNotes: (value: string) => void;
  onRegisterVersion: (event: FormEvent) => void;
  onSelectForAnnotation: (asset: VisualImageAsset) => void;
  onReloadThumbnail: (asset: VisualImageAsset) => void;
}

export function VisualGallerySection({
  projectId,
  assets,
  previews,
  busy,
  versionPath,
  setVersionPath,
  versionKey,
  setVersionKey,
  versionProvenance,
  setVersionProvenance,
  versionNotes,
  setVersionNotes,
  onRegisterVersion,
  onSelectForAnnotation,
  onReloadThumbnail,
}: VisualGallerySectionProps) {
  return (
    <>
      <form onSubmit={onRegisterVersion} className="acp-entry">
        <h3>1. Registrar versión de imagen por huella digital</h3>
        <div className="forge-form-grid" style={{ marginTop: 8 }}>
          <div className="acp-field">
            <label htmlFor="vs-version-path">Ruta relativa de la imagen (.png, .jpg, .webp)</label>
            <input
              id="vs-version-path"
              value={versionPath}
              required
              disabled={busy}
              placeholder="assets/hero.png"
              onChange={e => setVersionPath(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="vs-version-key">Clave lógica del activo (opcional)</label>
            <input
              id="vs-version-key"
              value={versionKey}
              disabled={busy}
              placeholder="hero-desktop"
              onChange={e => setVersionKey(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="vs-version-provenance">Procedencia de la versión</label>
            <input
              id="vs-version-provenance"
              value={versionProvenance}
              required
              disabled={busy}
              onChange={e => setVersionProvenance(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="vs-version-notes">Notas (opcional)</label>
            <input
              id="vs-version-notes"
              value={versionNotes}
              disabled={busy}
              onChange={e => setVersionNotes(e.target.value)}
            />
          </div>
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !projectId || !versionPath.trim()}
            data-testid="vs-register-version-btn"
          >
            Registrar nueva versión
          </button>
        </div>
      </form>

      <section className="acp-entry" data-testid="vs-gallery">
        <h3>2. Galería e historial de versiones</h3>
        {!assets.length ? (
          <p className="acp-note" style={{ marginTop: 8 }}>
            Aún no hay imágenes registradas. Pulsa «Escanear imágenes del proyecto» o registra una ruta.
          </p>
        ) : (
          <div className="forge-cards-grid" style={{ marginTop: 10 }}>
            {assets.map(asset => {
              const cacheKey = `${asset.projectId}:${asset.id}:${asset.currentSha256}`;
              const preview = previews[cacheKey];
              const safeSrc = preview?.status === 'ready' ? safeRasterDataUrl(preview.dataUrl) : null;
              return (
                <article key={asset.id} className="forge-cap-card">
                  <div className="forge-cap-head">
                    <div>
                      <h4>{asset.assetKey}</h4>
                      <span className="acp-note forge-meta-mono">{asset.relativePath}</span>
                    </div>
                    <span className="acp-badge">v{asset.currentVersion}</span>
                  </div>

                  <div className="forge-preview-frame" style={{ minHeight: 96 }}>
                    {safeSrc ? (
                      <img src={safeSrc} alt={`Miniatura ${asset.relativePath}`} />
                    ) : (
                      <div className="acp-note" style={{ padding: 8 }}>
                        {preview?.status === 'loading'
                          ? 'Cargando miniatura segura…'
                          : preview?.error
                            ? `Sin miniatura disponible: ${preview.error}`
                            : 'Sin miniatura cargada (exclusivamente data URL).'}
                      </div>
                    )}
                  </div>

                  <div className="forge-meta-row">
                    <span>{asset.format.toUpperCase()} · {asset.width}×{asset.height} px</span>
                    <span>{asset.sizeBytes} B</span>
                    <span>Alfa: {asset.hasAlpha ? 'Sí' : 'No'}</span>
                    <span className="forge-meta-mono">sha256 {asset.currentSha256.slice(0, 12)}</span>
                  </div>

                  <div className="forge-audit-list">
                    {[...asset.versions].reverse().map(ver => (
                      <div key={ver.version} className="acp-note">
                        v{ver.version} · {ver.width}×{ver.height} · {ver.provenance} ·{' '}
                        <span className="forge-meta-mono">{ver.sha256.slice(0, 10)}</span>
                        {ver.parentVersion ? ` (padre v${ver.parentVersion})` : ''}
                        {ver.notes ? ` · ${ver.notes}` : ''}
                      </div>
                    ))}
                  </div>

                  <div className="acp-actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      data-testid={`vs-select-asset-${asset.id}`}
                      onClick={() => onSelectForAnnotation(asset)}
                    >
                      Anotar esta imagen
                    </button>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => onReloadThumbnail(asset)}
                    >
                      Refrescar miniatura
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
