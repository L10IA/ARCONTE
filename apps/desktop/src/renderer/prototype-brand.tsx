import { useEffect, useId, useRef, useState } from 'react';
import type { BrandKit } from '../../../../packages/contracts/src/lienzo-prototype.ts';
import { computeWcagContrastRatio, type VisualImageAsset } from '../../../../packages/contracts/src/visual-studio.ts';
import { LienzoImagePreview } from './lienzo-image-preview.tsx';
import './prototype-brand.css';

type BrandProps = {
  projectId: string;
  brand: BrandKit;
  onSave: (brand: BrandKit) => Promise<void>;
  busy: boolean;
};

const fonts = ['Segoe UI', 'Arial', 'Georgia', 'Verdana', 'Trebuchet MS', 'Courier New', 'Times New Roman'];
const swatches = [
  ['primary', 'Principal'], ['accent', 'Acento'], ['background', 'Fondo'], ['ink', 'Texto'],
] as const;
const hex = /^#[0-9a-f]{6}$/i;

function bestInk(background: string) {
  return computeWcagContrastRatio('#000000', background).ratio >= computeWcagContrastRatio('#FFFFFF', background).ratio
    ? '#000000' : '#FFFFFF';
}

function supportedAsset(asset: VisualImageAsset, projectId: string) {
  const path = asset.relativePath;
  return asset.projectId === projectId && !!projectId && !!path && path.length <= 260
    && asset.sizeBytes <= 8 * 1024 * 1024 && asset.width * asset.height <= 12_000_000
    && !/[:\\\0\r\n]/.test(path) && !path.split('/').some(part => !part || part === '.' || part === '..')
    && /^[\da-f]{64}$/i.test(asset.currentSha256);
}

function logoName(asset: VisualImageAsset) {
  const title = asset.versions.find(item => item.version === asset.currentVersion)?.notes;
  return title?.trim() || asset.relativePath.split('/').at(-1) || 'Imagen del proyecto';
}

function withoutLogo(brand: BrandKit): BrandKit {
  const { logoPath: _path, logoSha256: _hash, ...rest } = brand;
  return rest;
}

function sameBrand(a: BrandKit, b: BrandKit) {
  return a.name === b.name && a.font === b.font && a.headingFont === b.headingFont
    && a.radius === b.radius && a.buttonStyle === b.buttonStyle
    && a.logoPath === b.logoPath && a.logoSha256 === b.logoSha256
    && swatches.every(([key]) => a[key] === b[key]);
}

// In-memory drafts survive navigation between the kit, the editor and other projects.
const brandDrafts = new Map<string, { brand: BrandKit; draft: BrandKit; radius: string }>();

export function PrototypeBrand(props: BrandProps) {
  // Remount for a different project, also invalidating any unclosed native image picker.
  return <BrandEditor key={props.projectId} {...props} />;
}

function BrandEditor({ projectId, brand, onSave, busy }: BrandProps) {
  const id = useId();
  const [previous] = useState(() => brandDrafts.get(projectId));
  const [draft, setDraft] = useState(previous?.draft ?? brand);
  const [radius, setRadius] = useState(previous?.radius ?? String(brand.radius));
  const [assets, setAssets] = useState<VisualImageAsset[]>([]);
  const [loadingAssets, setLoadingAssets] = useState(!!projectId);
  const [assetError, setAssetError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const request = useRef(0);
  const [baseline, setBaseline] = useState(previous?.brand ?? brand);
  const changedOutsideEditor = !sameBrand(baseline, brand);
  const disabled = busy || pending || !projectId;
  const dirty = !sameBrand(baseline, draft) || radius !== String(baseline.radius);
  useEffect(() => {
    if (!dirty) { brandDrafts.delete(projectId); return; }
    brandDrafts.set(projectId, {brand:baseline, draft, radius});
    if (brandDrafts.size > 32) brandDrafts.delete(brandDrafts.keys().next().value!);
  }, [projectId, dirty, draft, baseline, radius]);
  const invalidColor = swatches.find(([key]) => !hex.test(draft[key]));
  const validRadius = /^\d{1,2}$/.test(radius) && Number(radius) <= 32;
  const logo = assets.find(asset => asset.relativePath === draft.logoPath && asset.currentSha256 === draft.logoSha256);
  const missingLogo = !!draft.logoPath && !loadingAssets && !logo;
  const invalid = !draft.name.trim() || !validRadius || !!invalidColor || missingLogo || (!!draft.logoPath && loadingAssets);

  useEffect(() => {
    if (!changedOutsideEditor || dirty) return;
    setBaseline(brand);
    setDraft(brand);
    setRadius(String(brand.radius));
    setError('');
    setNotice('');
  }, [brand, changedOutsideEditor, dirty]);

  useEffect(() => {
    if (!projectId) return;
    const seq = ++request.current;
    void window.arconte.visualStudio.getSnapshot(projectId).then(snapshot => {
      if (request.current === seq) setAssets(snapshot.assets.filter(item => supportedAsset(item, projectId)));
    }).catch(() => {
      if (request.current === seq) setAssetError('No se pudo abrir la galería. Puedes importar otra imagen con el selector de LIENZO.');
    }).finally(() => {
      if (request.current === seq) setLoadingAssets(false);
    });
    return () => { request.current++; };
  }, [projectId]);

  function update(changes: Partial<BrandKit>) {
    setDraft(current => ({ ...current, ...changes }));
    setError('');
    setNotice('');
  }

  function choose(asset?: VisualImageAsset) {
    if (asset && supportedAsset(asset, projectId)) {
      update({ logoPath: asset.relativePath, logoSha256: asset.currentSha256 });
    } else {
      setDraft(withoutLogo);
      setError('');
      setNotice('');
    }
  }

  async function pick() {
    if (disabled || loadingAssets) return;
    const seq = ++request.current;
    setPending(true);
    setAssetError('');
    try {
      const picked = await window.arconte.lienzo.pickImage(projectId);
      if (seq !== request.current || !picked) return;
      if (!supportedAsset(picked.asset, projectId)) {
        setAssetError('Elige una imagen de este proyecto de hasta 8 MiB y 12 megapíxeles.');
        return;
      }
      setAssets(items => [...items.filter(item => item.id !== picked.asset.id), picked.asset]);
      choose(picked.asset);
    } catch {
      setAssetError('No se pudo importar el logotipo. Elige una imagen PNG, JPEG o WebP de hasta 8 MiB y 12 megapíxeles y revisa los permisos del proyecto.');
    } finally {
      if (seq === request.current) setPending(false);
    }
  }

  async function save() {
    if (disabled || invalid || !dirty || changedOutsideEditor) return;
    setPending(true);
    setError('');
    try {
      const next = { ...draft, name: draft.name.trim(), radius: Number(radius) };
      await onSave(next);
      brandDrafts.delete(projectId);
      setBaseline(next);
      setDraft(next);
      setRadius(String(next.radius));
      setNotice('Kit guardado para los prototipos de este proyecto.');
    } catch {
      setError('No se pudo guardar el kit. Revisa el proyecto y vuelve a intentarlo.');
    } finally {
      setPending(false);
    }
  }

  const background = hex.test(draft.background) ? draft.background : brand.background;
  const primary = hex.test(draft.primary) ? draft.primary : brand.primary;
  const accent = hex.test(draft.accent) ? draft.accent : brand.accent;
  const ink = hex.test(draft.ink) ? draft.ink : brand.ink;
  const outline = draft.buttonStyle === 'outline';
  const contrast = computeWcagContrastRatio(ink, background);
  const buttonContrast = computeWcagContrastRatio(outline ? primary : bestInk(primary), outline ? background : primary);
  const bodyInk = contrast.aaNormal ? ink : bestInk(background);
  const buttonInk = buttonContrast.aaNormal ? buttonContrast.foreground : bestInk(background);
  const corners = validRadius ? Number(radius) : brand.radius;

  return (
    <section className="prototype-brand" aria-label="Kit de marca del proyecto" data-testid="prototype-brand">
      <p className="acp-note">Al guardar, actualizarás todos los prototipos de este proyecto. Se conservan los colores individuales de cada elemento y las maquetas originales.</p>
      <div className="prototype-brand-layout">
        <div className="prototype-brand-settings">
          <label htmlFor={id + '-name'}>Nombre de marca
            <input id={id + '-name'} data-testid="prototype-brand-name" value={draft.name} maxLength={120} required
              disabled={disabled} onChange={event => update({ name: event.target.value })} />
          </label>
          {!draft.name.trim() && <p className="acp-note">Escribe el nombre que aparecerá en las pantallas.</p>}
          <div className="prototype-brand-logo">
            <label htmlFor={id + '-logo'}>Logotipo del proyecto
              <select id={id + '-logo'} data-testid="prototype-brand-logo" value={logo?.id ?? (draft.logoPath ? 'missing' : '')}
                disabled={disabled || loadingAssets} aria-describedby={id + '-import-note'}
                onChange={event => choose(assets.find(item => item.id === event.target.value))}>
                <option value="">{loadingAssets ? 'Cargando imágenes…' : 'Solo nombre de marca'}</option>
                {!!draft.logoPath && !logo && <option value="missing" disabled>{loadingAssets ? 'Cargando logotipo…' : 'Versión no disponible'}</option>}
                {assets.map(asset => <option key={asset.id} value={asset.id}>
                  {logoName(asset)} · {asset.width} × {asset.height} · {asset.currentSha256.slice(0, 8)}
                </option>)}
              </select>
            </label>
            <button type="button" className="button" disabled={disabled || loadingAssets}
              data-testid="prototype-brand-pick-logo" onClick={() => void pick()}>Importar logotipo</button>
          </div>
          <p className="acp-note" id={id + '-import-note'}>Importar añade una copia a la galería del proyecto. Elige un logotipo PNG, JPEG o WebP de hasta 8 MiB y 12 megapíxeles.</p>
          {assetError && <p className="status-banner is-error" role="alert">{assetError}</p>}
          {missingLogo && <p role="alert" className="acp-note">El logotipo cambió o ya no está disponible. Elige otra imagen o «Solo nombre de marca».</p>}

          <fieldset className="prototype-brand-palette">
            <legend>Paleta</legend>
            <div className="prototype-brand-grid">
              {swatches.map(([key, label]) => (
                <div className="prototype-brand-swatch" key={key}>
                  <label htmlFor={id + key}>{label}</label>
                  <div>
                    <input type="color" aria-label={'Elegir color de ' + label.toLowerCase()}
                      value={hex.test(draft[key]) ? draft[key] : brand[key]} disabled={disabled}
                      onChange={event => update({ [key]: event.target.value.toUpperCase() })} />
                    <input type="text" id={id + key} data-testid={'prototype-brand-' + key} spellCheck={false}
                      value={draft[key]} maxLength={7} placeholder="#RRGGBB" disabled={disabled}
                      aria-invalid={!hex.test(draft[key])} aria-describedby={!hex.test(draft[key]) ? id + '-color-error' : undefined}
                      onChange={event => update({ [key]: event.target.value })} />
                  </div>
                </div>
              ))}
            </div>
            {invalidColor && <p className="acp-note" id={id + '-color-error'}>Usa # y seis dígitos hexadecimales en «{invalidColor[1]}», por ejemplo #204B8C.</p>}
          </fieldset>

          <div className="prototype-brand-grid">
            <label htmlFor={id + '-heading-font'}>Fuente de títulos
              <select id={id + '-heading-font'} data-testid="prototype-brand-heading-font" value={draft.headingFont}
                disabled={disabled} onChange={event => update({ headingFont: event.target.value })}>
                {fonts.map(font => <option key={font}>{font}</option>)}
              </select>
            </label>
            <label htmlFor={id + '-font'}>Fuente del texto
              <select id={id + '-font'} data-testid="prototype-brand-font" value={draft.font}
                disabled={disabled} onChange={event => update({ font: event.target.value })}>
                {fonts.map(font => <option key={font}>{font}</option>)}
              </select>
            </label>
            <label htmlFor={id + '-style'}>Estilo de botón
              <select id={id + '-style'} data-testid="prototype-brand-button-style" value={draft.buttonStyle}
                disabled={disabled} onChange={event => update({ buttonStyle: event.target.value === 'outline' ? 'outline' : 'solid' })}>
                <option value="solid">Relleno</option>
                <option value="outline">Contorno</option>
              </select>
            </label>
            <label htmlFor={id + '-radius'}>Radio de esquina (px)
              <input id={id + '-radius'} data-testid="prototype-brand-radius" type="number" min={0} max={32} step={1}
                required disabled={disabled} value={radius} aria-invalid={!validRadius}
                onChange={event => { setRadius(event.target.value); setNotice(''); setError(''); }} />
            </label>
          </div>
          {!validRadius && <p className="acp-note">El radio debe ser un número entero de 0 a 32 píxeles.</p>}
        </div>
        <div className="prototype-brand-example">
          <h3>Vista previa</h3>
          <div className="prototype-brand-sample" data-testid="prototype-brand-preview"
            style={{ backgroundColor: background, color: bodyInk, fontFamily: draft.font, borderRadius: corners }}>
            <div className="prototype-brand-signature">
              {logo && <div className="prototype-brand-symbol">
                <LienzoImagePreview key={logo.id + logo.currentSha256} asset={logo} name="Logotipo" eager />
              </div>}
              <strong>{draft.name.trim() || 'Tu marca'}</strong>
            </div>
            <span className="prototype-brand-accent" style={{ backgroundColor: accent }} />
            <strong className="prototype-brand-title" style={{ fontFamily: draft.headingFont }}>Tu espacio de trabajo</strong>
            <span>Consulta los proyectos del equipo y retoma una tarea.</span>
            <span className="prototype-brand-button" style={{
              backgroundColor: outline ? background : primary, color: buttonInk,
              borderColor: outline ? buttonInk : computeWcagContrastRatio(primary, background).aaLarge ? primary : bodyInk,
              borderRadius: corners,
            }}>Ver proyectos</span>
          </div>
          {!invalidColor && <>
            <p className="acp-note prototype-brand-contrast">
              Contraste orientativo · Texto sobre fondo {contrast.ratio.toFixed(2)}:1 · Texto del botón {buttonContrast.ratio.toFixed(2)}:1.
              {' '}Revisa también las combinaciones de cada pantalla, incluidas imágenes y colores personalizados.
            </p>
            {(!contrast.aaNormal || !buttonContrast.aaNormal) && (
              <div className="acp-note" data-testid="prototype-brand-contrast-warning">
                <p role="status">El contraste es inferior a 4,5:1. La vista previa ajusta el texto para que se pueda leer.
                  Puedes conservar tus colores o probar la sugerencia en el borrador
                  {!contrast.aaNormal && <> · Texto {bodyInk}</>}
                  {!buttonContrast.aaNormal && <> · Principal {buttonInk} en todo el kit</>}.
                </p>
                <button type="button" className="button" disabled={disabled} data-testid="prototype-brand-contrast-suggest"
                  onClick={() => {
                    update({ ...(!contrast.aaNormal && { ink: bodyInk }), ...(!buttonContrast.aaNormal && { primary: buttonInk }) });
                    setNotice('Contraste ajustado en el borrador. Revisa la muestra antes de guardar el kit.');
                  }}>Probar ajuste de contraste</button>
              </div>
            )}
          </>}
        </div>
      </div>
      {!projectId && <p className="acp-note">Selecciona un proyecto para editar su marca.</p>}
      {error && <p className="status-banner is-error" role="alert">{error}</p>}
      {notice && <p role="status" className="acp-note">{notice}</p>}
      {dirty && changedOutsideEditor && !pending && (
        <div className="acp-actions">
          <p role="alert" className="acp-note">Hay otra versión guardada. Descarta los cambios para cargarla o conserva tu borrador si deseas sustituirla al guardar.</p>
          <button type="button" className="button" disabled={disabled} onClick={() => setBaseline(brand)}>Conservar mi borrador</button>
        </div>
      )}
      <div className="acp-actions">
        <button type="button" className="button primary" data-testid="prototype-brand-save"
          disabled={disabled || !dirty || invalid || changedOutsideEditor} onClick={() => void save()}>Guardar kit de marca</button>
        <button type="button" className="button" disabled={disabled || !dirty} onClick={() => {
          setBaseline(brand);
          setDraft(brand);
          setRadius(String(brand.radius));
          setNotice('');
          setError('');
        }}>Descartar cambios</button>
        {dirty && <span className="acp-note">Cambios sin guardar</span>}
      </div>
    </section>
  );
}
