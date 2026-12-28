import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import type { ArconteHubProjectInfo } from '../../../../packages/contracts/src/arconte-hub.ts';
import { THEME_PALETTES } from '../../../../packages/contracts/src/theme-palette.ts';
import {
  computeWcagContrastRatio,
  visualAnnotationSeverities,
  visualAnnotationTargetKinds,
  visualStudioLimits,
  VisualStudioError,
  type VisualA11yAuditReport,
  type VisualAnnotationSeverity,
  type VisualAnnotationTargetKind,
  type VisualImageAsset,
  type VisualStudioSnapshot,
  type WcagContrastResult,
} from '../../../../packages/contracts/src/visual-studio.ts';
import { usePanelFeedback } from './governance-panel.tsx';
import { useForgeProjectState } from './studios/forge/use-forge-project-state.ts';
import { AnnotationCanvas } from './studios/visual-studio/AnnotationCanvas.tsx';
import { ApiImageGeneratorSection } from './studios/visual-studio/ApiImageGeneratorSection.tsx';
import { CodexImageGeneratorSection } from './studios/visual-studio/CodexImageGeneratorSection.tsx';
import {
  VisualGallerySection,
  type PreviewEntry,
} from './studios/visual-studio/VisualGallerySection.tsx';
import { WcagAuditSection } from './studios/visual-studio/WcagAuditSection.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import { isSafeRasterDataUrl, safeRasterDataUrl } from './ui/safe-raster-data-url.ts';

const TARGET_KIND_LABELS: Record<VisualAnnotationTargetKind, string> = { image: 'Imagen', page: 'Página' };
const IMAGE_GENERATION_LABELS: Record<string, string> = {
  'available-via-codex-desktop': 'Disponible a través de Codex Desktop',
  unavailable: 'No disponible',
};

const SEVERITY_LABELS: Record<VisualAnnotationSeverity, string> = {
  info: 'Informativa',
  warning: 'Advertencia',
  error: 'Error bloqueante',
};

function parseRelativePaths(raw: string): string[] {
  return raw
    .split(/[\r\n,;]+/)
    .map(part => part.trim())
    .filter(Boolean);
}

function clampPct(value: number): number {
  return Number(Math.max(0, Math.min(100, value)).toFixed(2));
}

export function VisualStudioPanel({ active, initialProjectId, onGeneratedForLienzo }: {
  active: boolean;
  initialProjectId?: string;
  onGeneratedForLienzo?: (asset: VisualImageAsset, viewIsCurrent: boolean) => void;
}) {
  const api = window.arconte.visualStudio;
  const [projects, setProjects] = useState<ArconteHubProjectInfo[]>([]);
  const [selection, setSelection] = useState({ initialProjectId, id: '' });
  // La cabecera propone el proyecto al entrar o al cambiar. Al volver a la pestaña
  // prevalece la elección del estudio. Nunca se carga una instantánea sin proyecto.
  const projectId = selection.initialProjectId === initialProjectId ? selection.id : '';
  const [snapshot, setSnapshot] = useForgeProjectState<VisualStudioSnapshot | null>(projectId, null, 'latest');
  const { busy: pending, error, setError, notice, setNotice, runAction: perform } = usePanelFeedback();
  const busy = pending || !projectId;
  const announce = useLiveAnnounce();

  const refreshSeqRef = useRef(0);
  const view = useMemo(() => ({ projectId, active }), [projectId, active, initialProjectId]);
  const currentView = useRef(view);
  currentView.current = view;
  const panelMounted = useRef(true);
  const isCurrent = () => panelMounted.current && active && currentView.current === view;
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    panelMounted.current = true;
    return () => { panelMounted.current = false; };
  }, []);

  const [versionPath, setVersionPath] = useForgeProjectState(projectId, '');
  const [versionKey, setVersionKey] = useForgeProjectState(projectId, '');
  const [versionProvenance, setVersionProvenance] = useForgeProjectState(projectId, 'Captura local verificada');
  const [versionNotes, setVersionNotes] = useForgeProjectState(projectId, '');
  const [previews, setPreviews] = useState<Record<string, PreviewEntry>>({});

  const [annKind, setAnnKind] = useForgeProjectState<VisualAnnotationTargetKind>(projectId, 'image');
  const [annTarget, setAnnTarget] = useForgeProjectState(projectId, '');
  const [annAssetSha, setAnnAssetSha] = useForgeProjectState(projectId, '');
  const [annX, setAnnX] = useForgeProjectState(projectId, '50');
  const [annY, setAnnY] = useForgeProjectState(projectId, '50');
  const [pinAnnouncement, setPinAnnouncement] = useForgeProjectState(projectId, '', 'latest');
  const [annAuthor, setAnnAuthor] = useForgeProjectState(projectId, 'Revisor visual');
  const [annSeverity, setAnnSeverity] = useForgeProjectState<VisualAnnotationSeverity>(projectId, 'warning');
  const [annComment, setAnnComment] = useForgeProjectState(projectId, '');
  const [resolveBy, setResolveBy] = useForgeProjectState(projectId, 'Revisor visual');
  const [resolveNote, setResolveNote] = useForgeProjectState(projectId, 'Corregido y verificado en captura');

  const [auditPaths, setAuditPaths] = useForgeProjectState(projectId, '');
  const [auditFg, setAuditFg] = useForgeProjectState<string>(projectId, THEME_PALETTES.light.text);
  const [auditBg, setAuditBg] = useForgeProjectState<string>(projectId, THEME_PALETTES.light.surface);
  const [lastAudit, setLastAudit] = useForgeProjectState<VisualA11yAuditReport | null>(projectId, null, 'latest');

  function runAction(work: () => Promise<void>, success?: string) {
    if (!isCurrent() || busy) return;
    refreshSeqRef.current++;
    void perform(async () => {
      try {
        await work();
        if (isCurrent() && success) setNotice(success);
      } catch (cause) {
        if (isCurrent()) throw cause;
      }
    });
  }

  const loadThumbnail = useCallback(
    async (asset: VisualImageAsset) => {
      const cacheKey = `${asset.projectId}:${asset.id}:${asset.currentSha256}`;
      if (asset.projectId !== view.projectId || currentView.current !== view) return;
      setPreviews(cur => {
        if (cur[cacheKey]?.status === 'loading') return cur;
        return { ...cur, [cacheKey]: { status: 'loading' } };
      });
      try {
        const res = await api.getAssetThumbnail({
          projectId: asset.projectId,
          assetId: asset.id,
          maxDimension: 320,
        });
        // Una respuesta tardía de otro proyecto no se guarda.
        if (currentView.current !== view) return;
        if (!isSafeRasterDataUrl(res.dataUrl)) {
          throw new Error('Estudio Visual no devolvió un data URL válido.');
        }
        setPreviews(cur => ({ ...cur, [cacheKey]: { status: 'ready', dataUrl: res.dataUrl } }));
      } catch (err) {
        if (currentView.current !== view) return;
        const message =
          err instanceof Error
            ? err.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
            : 'Vista previa no disponible.';
        setPreviews(cur => ({ ...cur, [cacheKey]: { status: 'error', error: message } }));
      }
    },
    [api, view],
  );

  useEffect(() => {
    setSelection(previous => previous.initialProjectId === initialProjectId ? previous : { initialProjectId, id: '' });
    if (!active) return;
    let live = true;
    void window.arconte.arconteHub.getSnapshot().then(({ knownProjects }) => {
      if (!live) return;
      setProjects(knownProjects);
      setSelection(previous => {
        const retained = previous.initialProjectId === initialProjectId && previous.id;
        const preferred = retained || initialProjectId || knownProjects[0]?.id;
        const id = knownProjects.find(item => item.id === preferred)?.id ?? '';
        return { initialProjectId, id };
      });
    }).catch(cause => {
      if (live) setError(cause instanceof Error ? cause.message : 'No se pudieron cargar los proyectos.');
    });
    return () => { live = false; };
  }, [active, initialProjectId, setError]);

  useEffect(() => {
    setError('');
    setNotice('');
    setPreviews({});
    if (!active || !projectId) return;
    const request = ++refreshSeqRef.current;
    void api.getSnapshot(projectId).then(next => {
      if (currentView.current !== view || request !== refreshSeqRef.current) return;
      setSnapshot(next);
      setLastAudit(next.audits.at(-1) ?? null);
    }).catch(cause => {
      if (currentView.current === view && request === refreshSeqRef.current) {
        setError(cause instanceof Error ? cause.message : 'No se pudo cargar el estudio visual.');
      }
    });
    return () => { refreshSeqRef.current++; };
  }, [active, api, projectId, view, setError, setNotice, setSnapshot, setLastAudit]);

  useEffect(() => {
    if (!active || !snapshot || !projectId) return;
    for (const asset of snapshot.assets) {
      if (asset.projectId !== projectId) continue;
      const cacheKey = `${asset.projectId}:${asset.id}:${asset.currentSha256}`;
      if (!previews[cacheKey]) {
        void loadThumbnail(asset);
      }
    }
  }, [active, snapshot, projectId, previews, loadThumbnail]);

  const wcagEvaluation = useMemo<{
    result: WcagContrastResult | null;
    error: string | null;
  }>(() => {
    try {
      return {
        result: computeWcagContrastRatio(auditFg, auditBg),
        error: null,
      };
    } catch (err) {
      const msg =
        err instanceof VisualStudioError || err instanceof Error
          ? err.message
          : 'Color hexadecimal inválido para inspección WCAG.';
      return { result: null, error: msg };
    }
  }, [auditFg, auditBg]);

  const activeAssetForCanvas = useMemo(
    () =>
      annKind === 'image'
        ? snapshot?.assets.find(a => a.relativePath === annTarget.trim()) ?? null
        : null,
    [annKind, annTarget, snapshot],
  );

  const activeCanvasPreview = useMemo(() => {
    if (!activeAssetForCanvas) return null;
    const key = `${activeAssetForCanvas.projectId}:${activeAssetForCanvas.id}:${activeAssetForCanvas.currentSha256}`;
    const entry = previews[key];
    return entry?.status === 'ready' ? safeRasterDataUrl(entry.dataUrl) : null;
  }, [activeAssetForCanvas, previews]);

  const handleScanImages = () =>
    void runAction(async () => {
      const currentPid = projectId.trim();
      const res = await api.scanProjectImages({ projectId: currentPid });
      if (!isCurrent()) return;
      setSnapshot(res.snapshot);
      if (res.assets[0]) {
        setVersionPath(cur => cur || res.assets[0]!.relativePath);
        setAnnTarget(cur => cur || res.assets[0]!.relativePath);
      }
    }, 'Escaneo de imágenes completado con huella verificada.');

  const handleRegisterVersion = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const currentPid = projectId.trim();
      const res = await api.registerImageVersion({
        projectId: currentPid,
        relativePath: versionPath.trim(),
        ...(versionKey.trim() ? { assetKey: versionKey.trim() } : {}),
        provenance: versionProvenance.trim(),
        ...(versionNotes.trim() ? { notes: versionNotes.trim() } : {}),
      });
      if (!isCurrent()) return;
      setSnapshot(res.snapshot);
    }, 'Versión de imagen registrada y enlazada correctamente.');
  };

  const applyRectCoordinates = (clientX: number, clientY: number, rect: DOMRect) => {
    if (rect.width <= 0 || rect.height <= 0) return;
    const nextX = clampPct(((clientX - rect.left) / rect.width) * 100);
    const nextY = clampPct(((clientY - rect.top) / rect.height) * 100);
    setAnnX(String(nextX));
    setAnnY(String(nextY));
    setPinAnnouncement(`Marcador movido a ${nextX}%, ${nextY}%`);
  };

  const pinHelp = useId();
  const confirmPosition = () => {
    const valid = [annX, annY].every(value => value.trim() && Number(value) >= 0 && Number(value) <= 100);
    setPinAnnouncement(valid ? `Posición confirmada. X ${annX} %, Y ${annY} %. Escribe tu comentario para guardar la anotación.`
      : 'Revisa las coordenadas X e Y. Ambas deben estar entre 0 y 100.');
  };

  const handleOverlayClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    // Las activaciones con teclado o tecnología de apoyo carecen de coordenadas de puntero.
    if (event.detail === 0) {
      confirmPosition();
      return;
    }
    const rect = imgRef.current?.getBoundingClientRect() ?? event.currentTarget.getBoundingClientRect();
    applyRectCoordinates(event.clientX, event.clientY, rect);
  };

  const handleCanvasKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (!event.repeat) confirmPosition();
      return;
    }
    const step = event.shiftKey ? 5 : 1;
    const curX = Number.parseFloat(annX);
    const curY = Number.parseFloat(annY);
    const safeX = Number.isFinite(curX) ? curX : 50;
    const safeY = Number.isFinite(curY) ? curY : 50;
    let nextX = safeX;
    let nextY = safeY;
    let handled = true;

    switch (event.key) {
      case 'ArrowLeft':
        nextX = clampPct(safeX - step);
        break;
      case 'ArrowRight':
        nextX = clampPct(safeX + step);
        break;
      case 'ArrowUp':
        nextY = clampPct(safeY - step);
        break;
      case 'ArrowDown':
        nextY = clampPct(safeY + step);
        break;
      case 'Home':
        nextX = 0;
        nextY = 0;
        break;
      case 'End':
        nextX = 100;
        nextY = 100;
        break;
      default:
        handled = false;
    }

    if (!handled) return;
    event.preventDefault();
    setAnnX(String(nextX));
    setAnnY(String(nextY));
    setPinAnnouncement(`Marcador movido a ${nextX}%, ${nextY}%`);
  };

  const handleAddAnnotation = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const currentPid = projectId.trim();
      const parsedX = Number.parseFloat(annX);
      const parsedY = Number.parseFloat(annY);
      const nextSnap = await api.addAnnotation({
        projectId: currentPid,
        targetKind: annKind,
        targetRef: annTarget.trim(),
        ...(annAssetSha.trim() ? { assetSha256: annAssetSha.trim() } : {}),
        xPct: parsedX,
        yPct: parsedY,
        author: annAuthor.trim(),
        comment: annComment.trim(),
        severity: annSeverity,
      });
      if (!isCurrent()) return;
      setSnapshot(nextSnap);
      setAnnComment('');
    }, 'Anotación visual anclada por huella digital.');
  };

  const handleResolveAnnotation = (annotationId: string) =>
    void runAction(async () => {
      const nextSnap = await api.resolveAnnotation({
        annotationId,
        resolvedBy: resolveBy.trim() || 'Revisor visual',
        ...(resolveNote.trim() ? { resolutionNote: resolveNote.trim() } : {}),
      });
      if (!isCurrent()) return;
      setSnapshot(nextSnap);
    }, 'Anotación marcada como resuelta.');

  const handleReopenAnnotation = (annotationId: string) =>
    void runAction(async () => {
      const nextSnap = await api.reopenAnnotation({ annotationId });
      if (!isCurrent()) return;
      setSnapshot(nextSnap);
    }, 'Anotación reabierta para seguimiento.');

  const handleRunAudit = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const currentPid = projectId.trim();
      const relPaths = parseRelativePaths(auditPaths);
      const colorPairs = wcagEvaluation.result
        ? [
            {
              label: `${wcagEvaluation.result.foreground} sobre ${wcagEvaluation.result.background}`,
              foreground: wcagEvaluation.result.foreground,
              background: wcagEvaluation.result.background,
            },
          ]
        : undefined;
      const report = await api.runVisualA11yAudit({
        projectId: currentPid,
        ...(relPaths.length > 0 ? { relativePaths: relPaths } : {}),
        ...(colorPairs ? { colorPairs } : {}),
      });
      if (!isCurrent()) return;
      const freshSnap = await api.getSnapshot(currentPid);
      if (!isCurrent()) return;
      setSnapshot(freshSnap);
      setLastAudit(freshSnap.audits.at(-1) ?? report);
    }, 'Auditoría visual y de accesibilidad completada.');
  };

  const parsedPinX = clampPct(Number.parseFloat(annX) || 0);
  const parsedPinY = clampPct(Number.parseFloat(annY) || 0);
  const targetAnnotations = snapshot?.annotations.filter(a => a.targetRef === annTarget.trim()) ?? [];
  const visibleReports = lastAudit ? [lastAudit] : snapshot?.audits.slice(-3) ?? [];

  const handleGeneratedImage = (result: {
    snapshot: VisualStudioSnapshot;
    relativePath: string;
    asset: VisualImageAsset;
    version: { sha256: string };
  }) => {
    // El generador conserva este callback desde el clic. LIENZO decide con la
    // intención original si inserta o avisa de que el resultado quedó en galería.
    const viewIsCurrent = isCurrent() && projectId === result.asset.projectId;
    onGeneratedForLienzo?.(result.asset, viewIsCurrent);
    if (!viewIsCurrent) return;
    setSnapshot(result.snapshot);
    setVersionPath(result.relativePath);
    setVersionKey(result.asset.assetKey);
    setAnnKind('image');
    setAnnTarget(result.relativePath);
    setAnnAssetSha(result.version.sha256);
    void loadThumbnail(result.asset);
  };

  return (
    <div className="forge-workbench" data-testid="visual-studio-panel">
      <div className="acp-section-heading">
        <h2>Estudio visual y auditoría de accesibilidad</h2>
        <span className="acp-badge">
          {snapshot
            ? `Imágenes: ${snapshot.assets.length} · Anotaciones: ${snapshot.annotations.length} · Auditorías: ${snapshot.audits.length}`
            : '…'}
        </span>
      </div>

      {error && (
        <div className="status-banner is-error" role="alert" data-testid="vs-error">
          {error}
        </div>
      )}
      {notice && (
        <p className="acp-note" role="status" aria-live={announce ? 'polite' : 'off'} data-testid="vs-notice">
          {notice}
        </p>
      )}

      <section className="acp-entry" data-testid="vs-delegated-status">
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="vs-project-select">Proyecto autorizado</label>
            <select
              id="vs-project-select"
              data-testid="vs-project-select"
              value={projectId}
              disabled={pending}
              onChange={e => setSelection({ initialProjectId, id: e.target.value })}
            >
              {projects.length === 0 ? (
                <option value="">Sin proyectos registrados</option>
              ) : (
                <>
                  {!projectId && <option value="" disabled>Elige un proyecto</option>}
                  {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </>
              )}
            </select>
          </div>
          <div className="acp-field">
            <h3>Generación de imágenes delegada</h3>
            <span className="acp-badge" style={{ width: 'fit-content', marginTop: 4 }}>
              {snapshot ? IMAGE_GENERATION_LABELS[snapshot.delegatedImageGenerationStatus.status] ?? snapshot.delegatedImageGenerationStatus.status : '…'} · API facturada:{' '}
              {snapshot?.delegatedImageGenerationStatus.usesBilledApi ? 'Sí' : 'No'}
            </span>
            <p className="acp-note">
              {snapshot?.delegatedImageGenerationStatus.reason ?? 'Consultando estado de generación local…'}
            </p>
          </div>
        </div>
        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="button"
            className="button primary"
            disabled={busy || !projectId}
            data-testid="vs-scan-btn"
            onClick={handleScanImages}
          >
            Escanear imágenes del proyecto
          </button>
        </div>
      </section>

      <CodexImageGeneratorSection
        projectId={projectId}
        busy={busy}
        delegatedStatus={snapshot?.delegatedImageGenerationStatus ?? null}
        runAction={runAction}
        onGenerated={handleGeneratedImage}
      />

      <ApiImageGeneratorSection
        projectId={projectId}
        active={active}
        busy={busy}
        runAction={runAction}
        onGenerated={handleGeneratedImage}
      />

      <VisualGallerySection
        projectId={projectId}
        assets={snapshot?.assets ?? []}
        previews={previews}
        busy={busy}
        versionPath={versionPath}
        setVersionPath={setVersionPath}
        versionKey={versionKey}
        setVersionKey={setVersionKey}
        versionProvenance={versionProvenance}
        setVersionProvenance={setVersionProvenance}
        versionNotes={versionNotes}
        setVersionNotes={setVersionNotes}
        onRegisterVersion={handleRegisterVersion}
        onSelectForAnnotation={asset => {
          setAnnKind('image');
          setAnnTarget(asset.relativePath);
          setAnnAssetSha(asset.currentSha256);
          setVersionPath(asset.relativePath);
          setVersionKey(asset.assetKey);
        }}
        onReloadThumbnail={asset => void loadThumbnail(asset)}
      />

      <form onSubmit={handleAddAnnotation} className="acp-entry">
        <h3>3. Anotaciones visuales por coordenadas</h3>
        <p className="acp-note" id={pinHelp}>
          Haz clic o mueve el marcador con las flechas. Con Mayús avanza un 5 %. Confirma con Enter o Espacio.
          También puedes escribir las coordenadas X e Y.
        </p>
        <AnnotationCanvas
          helpId={pinHelp}
          activeCanvasPreview={activeCanvasPreview}
          annTarget={annTarget}
          imgRef={imgRef}
          parsedPinX={parsedPinX}
          parsedPinY={parsedPinY}
          targetAnnotations={targetAnnotations}
          pinAnnouncement={pinAnnouncement}
          announce={announce}
          onOverlayClick={handleOverlayClick}
          onCanvasKeyDown={handleCanvasKeyDown}
          onSelectPin={(xPct, yPct) => {
            setAnnX(String(xPct));
            setAnnY(String(yPct));
            setPinAnnouncement(`Marcador seleccionado. X ${xPct} %, Y ${yPct} %.`);
          }}
        />

        <div className="forge-form-grid" style={{ marginTop: 10 }}>
          <div className="acp-field">
            <label htmlFor="vs-ann-kind">Tipo de objetivo</label>
            <select
              id="vs-ann-kind"
              value={annKind}
              disabled={busy}
              onChange={e => setAnnKind(e.target.value as VisualAnnotationTargetKind)}
            >
              {visualAnnotationTargetKinds.map(kind => (
                <option key={kind} value={kind}>{TARGET_KIND_LABELS[kind]}</option>
              ))}
            </select>
          </div>
          <div className="acp-field">
            <label htmlFor="vs-ann-target">Ruta relativa objetivo</label>
            <input
              id="vs-ann-target"
              value={annTarget}
              required
              disabled={busy}
              placeholder="assets/hero.png o index.html"
              onChange={e => {
                setAnnTarget(e.target.value);
                setAnnAssetSha('');
              }}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="vs-ann-sha">Huella SHA-256 anclada (opcional)</label>
            <input
              id="vs-ann-sha"
              value={annAssetSha}
              disabled={busy}
              placeholder="Automática desde archivo en disco"
              onChange={e => setAnnAssetSha(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="vs-ann-x">Coordenada X (%)</label>
            <input
              id="vs-ann-x"
              type="number"
              min={0}
              max={100}
              step="0.01"
              value={annX}
              required
              disabled={busy}
              onChange={e => setAnnX(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="vs-ann-y">Coordenada Y (%)</label>
            <input
              id="vs-ann-y"
              type="number"
              min={0}
              max={100}
              step="0.01"
              value={annY}
              required
              disabled={busy}
              onChange={e => setAnnY(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="vs-ann-author">Autor</label>
            <input
              id="vs-ann-author"
              value={annAuthor}
              required
              disabled={busy}
              onChange={e => setAnnAuthor(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="vs-ann-severity">Severidad</label>
            <select
              id="vs-ann-severity"
              value={annSeverity}
              disabled={busy}
              onChange={e => setAnnSeverity(e.target.value as VisualAnnotationSeverity)}
            >
              {visualAnnotationSeverities.map(sev => (
                <option key={sev} value={sev}>{SEVERITY_LABELS[sev]}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="acp-field" style={{ marginTop: 8 }}>
          <label htmlFor="vs-ann-comment">
            Comentario visual (máx. {visualStudioLimits.maxCommentChars} caracteres)
          </label>
          <textarea
            id="vs-ann-comment"
            rows={2}
            maxLength={visualStudioLimits.maxCommentChars}
            value={annComment}
            required
            disabled={busy}
            onChange={e => setAnnComment(e.target.value)}
          />
        </div>

        <div className="acp-actions" style={{ marginTop: 8 }}>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !projectId || !annTarget.trim() || !annComment.trim()}
            data-testid="vs-add-annotation-btn"
          >
            Agregar anotación visual
          </button>
        </div>
      </form>

      <section className="acp-entry" aria-label="Anotaciones visuales registradas">
        <div className="forge-form-grid">
          <div className="acp-field">
            <label htmlFor="vs-resolve-by">Resuelto por</label>
            <input
              id="vs-resolve-by"
              value={resolveBy}
              disabled={busy}
              onChange={e => setResolveBy(e.target.value)}
            />
          </div>
          <div className="acp-field">
            <label htmlFor="vs-resolve-note">Nota de resolución</label>
            <input
              id="vs-resolve-note"
              value={resolveNote}
              disabled={busy}
              onChange={e => setResolveNote(e.target.value)}
            />
          </div>
        </div>

        <div className="forge-audit-list" data-testid="vs-annotations-list" style={{ marginTop: 10 }}>
          {snapshot?.annotations.map(ann => (
            <div key={ann.id} className="forge-audit-item">
              <div>
                <strong>{TARGET_KIND_LABELS[ann.targetKind] ?? ann.targetKind}: {ann.targetRef}</strong> · pin ({ann.xPct}%, {ann.yPct}%) ·{' '}
                <span className="acp-badge">{SEVERITY_LABELS[ann.severity]}</span> ·{' '}
                <span className="acp-badge">{ann.status === 'resolved' ? 'Resuelta' : 'Abierta'}</span>
                {ann.stale && <span className="acp-badge">Desactualizada</span>}
              </div>
              <div className="acp-note">
                Autor: {ann.author} · huella{' '}
                <span className="forge-meta-mono">{ann.assetSha256.slice(0, 12)}</span>
              </div>
              <div>{ann.comment}</div>
              {ann.status === 'resolved' && (
                <div className="acp-note">
                  Resuelta por {ann.resolvedBy ?? 'Sin especificar'}
                  {ann.resolutionNote ? `: ${ann.resolutionNote}` : ''}
                </div>
              )}
              <div className="acp-actions" style={{ marginTop: 4 }}>
                {ann.status === 'open' ? (
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    data-testid={`vs-resolve-${ann.id}`}
                    onClick={() => handleResolveAnnotation(ann.id)}
                  >
                    Resolver
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    data-testid={`vs-reopen-${ann.id}`}
                    onClick={() => handleReopenAnnotation(ann.id)}
                  >
                    Reabrir
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <WcagAuditSection
        projectId={projectId}
        busy={busy}
        auditFg={auditFg}
        setAuditFg={setAuditFg}
        auditBg={auditBg}
        setAuditBg={setAuditBg}
        auditPaths={auditPaths}
        setAuditPaths={setAuditPaths}
        wcagEvaluation={wcagEvaluation}
        reports={visibleReports}
        onRunAudit={handleRunAudit}
      />
    </div>
  );
}
