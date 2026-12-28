import { frameTextColor } from './lienzo-board.tsx';
import { navigateTabs } from './ui/tab-navigation.ts';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type {
  LienzoCompileResult,
  LienzoDocument,
  LienzoExportTarget,
  LienzoNode,
} from '../../../../packages/contracts/src/lienzo.ts';
import { lienzoNodeAccessibleName } from '../../../../packages/contracts/src/lienzo.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { createLatestRequestGuard } from './lienzo-ui-helpers.ts';

export function LienzoCodePanel({
  doc,
  exportTarget,
  onExportTargetChange,
}: {
  doc: LienzoDocument;
  exportTarget: LienzoExportTarget;
  onExportTargetChange: (target: LienzoExportTarget) => void;
}) {
  const api = window.arconte.lienzo;
  const [selectedFrameId, setSelectedFrameId] = useState<string>('');
  const [previewWidth, setPreviewWidth] = useState<'desktop' | 'mobile'>('desktop');
  const [compiled, setCompiled] = useState<LienzoCompileResult | null>(null);
  const [activeFilePath, setActiveFilePath] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const compileGuardRef = useRef<ReturnType<typeof createLatestRequestGuard> | null>(null);
  const compileGuard = compileGuardRef.current ??= createLatestRequestGuard();

  const runCompile = useCallback(async () => {
    // Solo la compilación más reciente aplica su resultado: una anterior que
    // termine después no pisa la vista ni libera el estado de ocupado.
    const isLatest = compileGuard.next();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.compileDocument({
        projectId: doc.projectId,
        documentId: doc.id,
        target: exportTarget,
        frameId: selectedFrameId || null,
      });
      if (!isLatest()) return;
      setCompiled(result);
      setActiveFilePath(cur => (result.files.some(f => f.path === cur) ? cur : result.files[0]?.path ?? ''));
    } catch (cause) {
      if (isLatest()) setError(stripIpcErrorPrefix(cause, 'No se pudo compilar el documento de LIENZO.'));
    } finally {
      if (isLatest()) setBusy(false);
    }
  }, [api, compileGuard, doc.id, doc.projectId, exportTarget, selectedFrameId]);

  useEffect(() => {
    void runCompile();
  }, [runCompile, doc.revision]);

  async function handleOpenIsolatedWindow() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const outcome = await api.openIsolatedPreview({
        projectId: doc.projectId,
        documentId: doc.id,
        target: exportTarget,
        frameId: selectedFrameId || null,
        width: previewWidth === 'mobile' ? 390 : 1120,
        height: 760,
      });
      setNotice(`Vista previa abierta en una ventana aislada · SHA-256 ${outcome.sha256.slice(0, 12)}.`);
    } catch (cause) {
      setError(stripIpcErrorPrefix(cause, 'No se pudo abrir la vista previa aislada.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyActiveFile() {
    const file = compiled?.files.find(f => f.path === activeFilePath);
    if (!file) return;
    try {
      await navigator.clipboard.writeText(file.content);
      setNotice(`Archivo ${file.path} copiado al portapapeles.`);
    } catch {
      setError('No se pudo copiar al portapapeles.');
    }
  }

  const activeFile = compiled?.files.find(f => f.path === activeFilePath) ?? compiled?.files[0] ?? null;
  const previewFrames = selectedFrameId ? doc.frames.filter(frame => frame.id === selectedFrameId) : doc.frames;
  const visibleNodes = doc.nodes.filter(node => !node.hidden);
  const frameIds = new Set(previewFrames.map(frame => frame.id));
  const orphanNodes = selectedFrameId ? [] : visibleNodes.filter(node => node.frameId === null || !frameIds.has(node.frameId));

  function renderPreviewNode(node: LienzoNode) {
    const label = lienzoNodeAccessibleName(node);
    const nodeStyle: CSSProperties = {
      ...(node.style?.fill && node.kind !== 'button' && node.kind !== 'text' ? { backgroundColor: node.style.fill } : {}),
      ...(node.kind === 'rect' ? { color: frameTextColor(node.style?.fill ?? '#2e2b27') } : {}),
      ...(node.style?.stroke ? { borderColor: node.style.stroke } : {}),
      ...(node.style?.fontSize ? { fontSize: `${node.style.fontSize}px` } : {}),
      ...(node.style?.fontWeight ? { fontWeight: node.style.fontWeight } : {}),
      ...(node.style?.textAlign ? { textAlign: node.style.textAlign } : {}),
      ...(node.style?.radius !== undefined ? { borderRadius: `${node.style.radius}px` } : {}),
    };
    switch (node.kind) {
      case 'text':
        return <p key={node.id} className="lz-preview-text" style={nodeStyle}>{node.text ?? node.name}</p>;
      case 'button': {
        const variant = node.buttonVariant ?? 'primary';
        const variantClass = variant === 'icon-only' ? 'icon' : variant;
        return (
          <button
            key={node.id}
            type="button"
            className={`lz-preview-btn lz-preview-btn-${variantClass}`}
            aria-label={label}
            style={nodeStyle}
          >
            {variant === 'icon-only' ? '●' : (node.text ?? node.name)}
          </button>
        );
      }
      case 'image':
        return (
          <figure key={node.id} className="lz-preview-image-placeholder" aria-label={label} style={nodeStyle}>
            <figcaption>{node.imageRelativePath ? `${node.name} (${node.imageRelativePath})` : node.name}</figcaption>
          </figure>
        );
      case 'line':
        return <hr key={node.id} className="lz-preview-line" style={nodeStyle} />;
      case 'arrow':
        return <div key={node.id} className="lz-preview-arrow" aria-hidden="true" style={nodeStyle}>→</div>;
      case 'ellipse':
        return <div key={node.id} className="lz-preview-ellipse" role="img" aria-label={label} style={nodeStyle} />;
      case 'rect':
      default:
        return (
          <div key={node.id} className="lz-preview-rect" role="group" aria-label={label} style={nodeStyle}>
            {node.name}
          </div>
        );
    }
  }

  return (
    <section className="lienzo-code-panel" data-testid="lienzo-code-panel" aria-label="Código y vista previa aislada">
      <div className="lienzo-topbar lienzo-panel-topbar">
        <div className="lienzo-topbar-group">
          <strong>Código de la maqueta</strong>
          <select
            aria-label="Formato de destino"
            value={exportTarget}
            onChange={event => onExportTargetChange(event.target.value as LienzoExportTarget)}
          >
            <option value="html-css">HTML + CSS</option>
            <option value="react-tailwind">React + Tailwind</option>
          </select>
          <select
            aria-label="Marco a compilar"
            value={selectedFrameId}
            onChange={event => setSelectedFrameId(event.target.value)}
          >
            <option value="">Todos los marcos ({doc.frames.length})</option>
            {doc.frames.map(frame => (
              <option key={frame.id} value={frame.id}>
                {frame.name} ({Math.round(frame.width)}×{Math.round(frame.height)})
              </option>
            ))}
          </select>
        </div>

        <div className="lienzo-topbar-group">
          <div className="lienzo-mode-switch" role="group" aria-label="Ancho de vista previa">
            <button
              type="button"
              className={`lienzo-mode-btn${previewWidth === 'desktop' ? ' is-active' : ''}`}
              aria-pressed={previewWidth === 'desktop'}
              onClick={() => setPreviewWidth('desktop')}
            >
              Escritorio
            </button>
            <button
              type="button"
              className={`lienzo-mode-btn${previewWidth === 'mobile' ? ' is-active' : ''}`}
              aria-pressed={previewWidth === 'mobile'}
              onClick={() => setPreviewWidth('mobile')}
            >
              Móvil 390px
            </button>
          </div>
          <button type="button" className="button" disabled={busy} onClick={() => void runCompile()}>
            Recompilar
          </button>
          <button type="button" className="button primary" disabled={busy} onClick={() => void handleOpenIsolatedWindow()}>
            Abrir vista aislada
          </button>
        </div>
      </div>

      {error && <p className="status-banner is-error" role="alert">{error}</p>}
      {notice && <p className="status-banner" role="status">{notice}</p>}

      {compiled && (
        <>
          <div className="lienzo-code-split">
            <div className="lienzo-preview-pane">
              <div className="lienzo-pane-header">
                <span>Vista previa del documento</span>
                <small>SHA-256 {compiled.previewSha256.slice(0, 12)}</small>
              </div>
              <div className={`lienzo-iframe-host${previewWidth === 'mobile' ? ' is-mobile' : ''}`}>
                <div
                  className="lienzo-embedded-preview"
                  data-testid="lienzo-embedded-preview" tabIndex={0}
                  role="region"
                  aria-label={`Vista previa declarativa de ${doc.name}`}
                >
                  {previewFrames.map(frame => {
                    const frameNodes = visibleNodes.filter(node => node.frameId === frame.id);
                    const frameStyle: CSSProperties = {
                      maxWidth: `${Math.round(frame.width)}px`,
                      ...(frame.background ? { backgroundColor: frame.background, color: frameTextColor(frame.background) } : {}),
                    };
                    return (
                      <section key={frame.id} className="lz-preview-frame" style={frameStyle} aria-label={frame.name}>
                        <header className="lz-preview-frame-header">
                          {frame.name} · {Math.round(frame.width)}×{Math.round(frame.height)}
                        </header>
                        {frameNodes.length > 0 ? frameNodes.map(renderPreviewNode) : <p className="lz-preview-text">Marco vacío</p>}
                      </section>
                    );
                  })}
                  {orphanNodes.length > 0 && (
                    <section className="lz-preview-frame" aria-label="Capas libres">
                      <header className="lz-preview-frame-header">Capas libres</header>
                      {orphanNodes.map(renderPreviewNode)}
                    </section>
                  )}
                </div>
              </div>
            </div>

            <div className="lienzo-source-pane">
              <div className="lienzo-pane-header">
                <div className="lienzo-mode-switch lienzo-file-tabs" role="tablist" onKeyDown={navigateTabs} aria-label="Archivos compilados">
                  {compiled.files.map((file, index) => (
                    <button
                      key={file.path}
                      type="button"
                      role="tab"
                      aria-selected={activeFile?.path === file.path}
                      id={`lienzo-file-${index}`} aria-controls="lienzo-code-view"
                      tabIndex={activeFile?.path === file.path ? 0 : -1}
                      className={`lienzo-mode-btn${activeFile?.path === file.path ? ' is-active' : ''}`}
                      onClick={() => setActiveFilePath(file.path)}
                    >
                      {file.path}
                    </button>
                  ))}
                </div>
                <button type="button" className="button" disabled={!activeFile} onClick={() => void handleCopyActiveFile()}>
                  Copiar
                </button>
              </div>
              {activeFile && (
                <pre id="lienzo-code-view" role="tabpanel" tabIndex={0} aria-label={activeFile.path} className="lienzo-code-view" data-testid="lienzo-compiled-code">
                  <code>{activeFile.content}</code>
                </pre>
              )}
              <div className="lienzo-pane-footer">
                <small>
                  Revisión {compiled.revision} · Paquete SHA-256 <code>{compiled.bundleSha256.slice(0, 16)}</code>
                </small>
              </div>
            </div>
          </div>

          {compiled.warnings.length > 0 && (
            <ul className="lienzo-compile-warnings" aria-label="Advertencias de compilación">
              {compiled.warnings.map((w, idx) => (
                <li key={`${w.code}-${w.nodeId ?? w.frameId ?? idx}`}>
                  <strong>{w.code}:</strong> {w.message}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
