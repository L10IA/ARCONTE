import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { LienzoBlenderFrame, LienzoBlenderScene, LienzoBlenderSceneRef } from '../../../../packages/contracts/src/lienzo.ts';
import { safeRasterDataUrl } from './ui/safe-raster-data-url.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';

export function LienzoBlenderPanel({ projectId, destination, disabled, onImport, onClose }: {
  projectId: string;
  destination: string;
  disabled: boolean;
  onImport(input: LienzoBlenderSceneRef & { frameId: string }): Promise<void>;
  onClose(): void;
}) {
  const api = window.arconte.lienzo;
  const [scene, setScene] = useState<LienzoBlenderScene | null>(null);
  const [frame, setFrame] = useState('1');
  const [result, setResult] = useState<LienzoBlenderFrame | null>(null);
  const [operation, setOperation] = useState<'open' | 'render' | 'import' | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  const sceneRef = useRef<LienzoBlenderSceneRef | null>(null);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (sceneRef.current) void api.closeBlenderScene(sceneRef.current).catch(() => {});
    };
  }, [api]);

  async function run(kind: NonNullable<typeof operation>, work: () => Promise<void>) {
    if (operation || disabled) return;
    setError('');
    setOperation(kind);
    try {
      await work();
    } catch (cause) {
      if (active.current) setError(stripIpcErrorPrefix(cause, 'No se pudo completar la operación de Blender.'));
    } finally {
      if (active.current) setOperation(null);
    }
  }

  function openScene() {
    void run('open', async () => {
      const chosen = await api.openBlenderScene(projectId);
      if (!chosen) return;
      const ref = { projectId, sceneId: chosen.id };
      if (!active.current) {
        await api.closeBlenderScene(ref);
        return;
      }
      sceneRef.current = ref;
      setScene(chosen);
      setFrame('1');
      setResult(null);
    });
  }

  function renderFrame(event: FormEvent) {
    event.preventDefault();
    const ref = sceneRef.current;
    if (!ref) return;
    void run('render', async () => {
      setResult(null);
      setCancelRequested(false);
      const rendered = await api.renderBlenderFrame({ ...ref, frame: Number(frame) });
      if (active.current) setResult(rendered);
    });
  }

  function cancelRender() {
    if (!sceneRef.current || cancelRequested) return;
    setCancelRequested(true);
    void api.cancelBlenderRender(sceneRef.current).catch(cause => {
      if (!active.current) return;
      setCancelRequested(false);
      setError(stripIpcErrorPrefix(cause, 'No se pudo cancelar el render.'));
    });
  }

  function importFrame() {
    const ref = sceneRef.current;
    if (ref && result) void run('import', () => onImport({ ...ref, frameId: result.id }));
  }

  const previewSrc = safeRasterDataUrl(result?.previewUrl);
  return (
    <section className="lienzo-blender-panel" aria-labelledby="lienzo-blender-heading">
      <div className="lienzo-topbar-group lienzo-blender-header">
        <h2 id="lienzo-blender-heading">Blender vía FORJA</h2>
        <button type="button" className="button" onClick={onClose}>Cerrar Blender</button>
      </div>
      <p className="acp-note">Blender se ejecuta en este equipo con tu usuario. El modo sin conexión de Blender no garantiza el aislamiento de red. Abre únicamente escenas de confianza.</p>
      <form className="lienzo-topbar-group" onSubmit={renderFrame}>
        <button type="button" className="button" disabled={disabled || !!operation} onClick={openScene}>Abrir escena .blend…</button>
        {scene && <span className="lienzo-blender-file">{scene.name}</span>}
        <label className="lienzo-field">
          Fotograma
          <input required type="number" min={-1048574} max={1048574} step={1} value={frame}
            disabled={!scene || disabled || !!operation} onChange={event => setFrame(event.target.value)} />
        </label>
        <button type="submit" className="button primary" disabled={!scene || disabled || !!operation}>Renderizar fotograma</button>
        {operation === 'render' && <button type="button" className="button" disabled={cancelRequested} onClick={cancelRender}>
          Cancelar render
        </button>}
      </form>
      {operation === 'render' && <p className="acp-note" role="status">{cancelRequested ? 'Cancelando render…' : 'Renderizando en Blender…'}</p>}
      {error && <p className="status-banner is-error" role="alert">{error}</p>}
      {result && previewSrc && (
        <div className="lienzo-blender-result">
          <img src={previewSrc} alt={`Vista previa del fotograma ${result.frame} de Blender`} />
          <div className="lienzo-topbar-group">
            <span>Fotograma {result.frame} · {result.width} × {result.height} · PNG</span>
            <button type="button" className="button primary" disabled={disabled || !!operation} onClick={importFrame}>Importar a Maqueta</button>
            <span className="acp-note">Destino: {destination}</span>
          </div>
        </div>
      )}
    </section>
  );
}
