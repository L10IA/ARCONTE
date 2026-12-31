import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { AcpProject } from '../../../../packages/contracts/src/acp-workspace.ts';
import type {
  ForgeCapabilityId,
  ForgeCapabilityRecord,
  ForgeCapabilityStatus,
  ForgeSnapshot,
  ImageFormat,
  ImageOptimizeResult,
  ImagePreviewResult,
  PdfComposeOperation,
  PdfComposeResult,
  PdfInspectResult,
} from '../../../../packages/contracts/src/forge.ts';
import { ForgeAdaptationPanel, ForgeExternalPanel } from './forge-external-panel.tsx';
import { ForgeGuideContext, type ForgeChatRenderer } from './studios/forge/ForgeAcquisitionSection.tsx';
import { PackageReview, usePackageReview } from './studios/forge/ForgePackageReview.tsx';
import { ProductGuide } from './ui/product-guide.tsx';
import { StudioGoals } from './studio-goals.tsx';
import { useForgeProjectState } from './studios/forge/use-forge-project-state.ts';
import { ForgeSuggestionsSection } from './studios/forge/ForgeSuggestionsSection.tsx';
import { ForgeStudio, type ForgeArea } from './studios/forge/ForgeStudio.tsx';
import { missingStep } from './studios/forge/forge-skill.ts';
import type { ExtensionLibraryTarget } from './ui/local-extension-importer.tsx';
import { QaQueuePanel } from './qa-queue-panel.tsx';
import type { SettingsCategoryId } from './settings/SettingsWorkspace.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import { safeRasterDataUrl } from './ui/safe-raster-data-url.ts';
import { VisualStudioPanel } from './visual-studio-panel.tsx';
import { WorkflowStudioPanel } from './workflow-studio-panel.tsx';
import './forge-workspace.css';

export type ForgeTab = 'pdf' | 'image' | 'external' | 'workflows' | 'visual-studio';

export interface ForgeJumpRequest {
  seq: number;
  /** Herramienta que se abre en «Avanzado». Sin ella se va al cuadro «¿Qué herramienta necesitas?». */
  tab?: ForgeTab;
  projectId?: string;
  /** Lo que la persona ya había escrito en el chat. */
  text?: string;
}

const FORGE_TABS: ReadonlyArray<{
  id: ForgeTab;
  testId: string;
  title: string;
  localBadge?: boolean;
}> = [
  { id: 'external', testId: 'tab-forge-external', title: 'Adaptar una herramienta' },
  { id: 'pdf', testId: 'forge-tab-pdf', title: 'Compositor PDF', localBadge: true },
  { id: 'image', testId: 'forge-tab-image', title: 'Optimizador de imágenes', localBadge: true },
  { id: 'workflows', testId: 'tab-workflows', title: 'Plantillas de flujo y comparación' },
  { id: 'visual-studio', testId: 'tab-visual-studio', title: 'Estudio visual y cola global' },
];

const statusLabels: Record<ForgeCapabilityStatus, string> = {
  draft: 'Borrador · sin activar',
  'sandbox-passed': 'Pruebas locales superadas',
  'sandbox-failed': 'Fallo en pruebas locales',
  active: 'Activa',
  disabled: 'Deshabilitada',
};

const sourceKindLabels: Record<string, string> = {
  'built-in-forge': 'incluida en FORJA',
  'user-request': 'solicitud del usuario',
  'imported-untrusted': 'importada sin verificar',
};
const auditActionLabels: Record<string, string> = {
  request: 'solicitud', sandbox: 'prueba local', approve: 'aprobación', activate: 'activación', disable: 'desactivación',
  rollback: 'reversión', execute: 'ejecución', blocked: 'bloqueo',
};
const actorLabels: Record<string, string> = { user: 'usuario', agent: 'agente', system: 'sistema' };

const errorText = (error: unknown): string =>
  error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : 'No se pudo completar la operación en FORJA.';

function parsePagesCsv(raw: string): number[] {
  const parts = raw.split(/[\s,;]+/).filter(Boolean);
  if (!parts.length || parts.some(part => !/^[1-9]\d*$/.test(part) || !Number.isSafeInteger(Number(part)))) {
    throw new Error('Indica las páginas desde el número 1, separadas por comas.');
  }
  return parts.map(Number);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ForgeWorkspace({
  active,
  project,
  labSimulatorsEnabled = false,
  jumpRequest = null,
  onOpenSettings,
  onOpenProject,
  onPendingSuggestionsChange,
  onUseInChat,
  renderChat,
}: {
  active: boolean;
  renderChat?: ForgeChatRenderer;
  project?: AcpProject | null;
  labSimulatorsEnabled?: boolean;
  jumpRequest?: ForgeJumpRequest | null;
  onOpenSettings?: (category: SettingsCategoryId, extension?: ExtensionLibraryTarget) => void;
  /** Vuelve a «Proyectos» con el proyecto desde el que se llegó a FORJA. */
  onOpenProject?: (project: AcpProject) => void;
  onPendingSuggestionsChange?: (count: number) => void;
  /** Deja el comando escrito en el chat del proyecto, sin enviarlo. */
  onUseInChat?: (projectId: string, command: string) => void;
}) {
  const api = window.arconte.forge;
  const announce = useLiveAnnounce();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const tabRefs = useRef<Partial<Record<ForgeTab, HTMLButtonElement | null>>>({});
  const handledJumpSeq = useRef(0);
  const [snapshot, setSnapshot] = useState<ForgeSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [isolatedRunning, setIsolatedRunning] = useState(false);
  const [externalBusy, setExternalBusy] = useState(false);
  const [inputConsent, setInputConsent] = useState<string | null>(null);
  const [isolatedOutput, setIsolatedOutput] = useState<{ projectId: string; sha256: string; stdout: string; expected: string } | null>(null);
  const [isolatedProjects, setIsolatedProjects] = useState<AcpProject[]>([]);
  const [isolatedProjectId, setIsolatedProjectId] = useState(project?.id ?? '');
  const isolatedProject = isolatedProjects.find(item => item.id === isolatedProjectId);
  const chatProjectId = isolatedProject?.id ?? '';
  const includeInput = !!chatProjectId && inputConsent === chatProjectId;
  useEffect(() => { setInputConsent(null); }, [chatProjectId]);
  const [error, setError] = useForgeProjectState(chatProjectId, '', 'latest');
  const [notice, setNotice] = useForgeProjectState(chatProjectId, '', 'latest');
  const projectRoot = isolatedProject?.root;
  const [workbenchTab, setWorkbenchTab] = useState<ForgeTab>('external');
  const [area, setArea] = useState<ForgeArea>('home');
  const [advanced, setAdvanced] = useState(false);
  const [ask, setAsk] = useState<{ seq: number; text: string } | null>(null);
  const [pending, setPending] = useState(0);
  const reportPending = useCallback((count: number) => {
    setPending(count);
    onPendingSuggestionsChange?.(count);
  }, [onPendingSuggestionsChange]);
  const [guided, setGuided] = useState(false);
  const currentTitle = FORGE_TABS.find(item => item.id === workbenchTab)!.title;
  function chooseTool(tab: ForgeTab) {
    setArea('home');
    setAdvanced(true);
    setWorkbenchTab(tab);
    requestAnimationFrame(() => tabRefs.current[tab]?.focus());
  }
  const [verificationRevision, setVerificationRevision] = useState(0);
  const packageReview = usePackageReview(chatProjectId, false, active && workbenchTab === 'external', verificationRevision);
  const csvPackage = packageReview.receipt?.localAdapter === 'csv';
  // A display-only snapshot for both adapters. Running a policy evaluation on every
  // render would record an access request. Main checks the actual grants on each run.
  const [executionGrant, setExecutionGrant] = useState<{ projectId: string; allowed: boolean } | null>(null);
  const localVisible = active && workbenchTab === 'external' && !!chatProjectId;
  const childProcessGranted = localVisible && executionGrant?.projectId === chatProjectId ? executionGrant.allowed : null;
  useEffect(() => {
    if (!localVisible) { setExecutionGrant(null); return; }
    if (isolatedRunning || externalBusy) return;
    let current = true;
    void window.arconte.policy.getSnapshot().then(({ grants }) => {
      if (!current) return;
      const allowed = grants.some(g => g.agentId === 'forja' && g.capability === 'child-process' &&
        g.status === 'active' && !g.delegation && !g.pathScope &&
        (g.projectId === chatProjectId || g.projectId === 'global'));
      setExecutionGrant({ projectId: chatProjectId, allowed });
    }).catch(() => { if (current) setExecutionGrant(null); });
    return () => { current = false; };
  }, [chatProjectId, localVisible, verificationRevision, packageReview.receipt?.receiptId, isolatedRunning, externalBusy]);
  const [expected, setExpected] = useForgeProjectState(JSON.stringify([chatProjectId, packageReview.receipt?.sha256]), '');
  const expectedTooLong = new TextEncoder().encode(expected).byteLength > 65536;
  const canTestCsv = !!isolatedProject && csvPackage && packageReview.receipt?.trust === 'verified'
    && childProcessGranted === true && !expectedTooLong && includeInput && !packageReview.busy && !isolatedRunning;
  useEffect(() => {
    setIsolatedOutput(null);
    setInputConsent(null);
  }, [packageReview.receipt?.receiptId]);
  const [visited,setVisited] = useState({ workflows:false, visual:false });
  useEffect(()=>{
    if(!active) setVisited({ workflows:false, visual:false });
    else if(workbenchTab==='workflows') setVisited(prev=>({...prev,workflows:true}));
    else if(workbenchTab==='visual-studio') setVisited(prev=>({...prev,visual:true}));
  },[active,workbenchTab]);
  const [guideHost, setGuideHost] = useState<HTMLDivElement | null>(null);
  const guideWaiting = useRef(false);
  const followGuide = useCallback((opened: boolean) => {
    setGuided(opened);
    if (!opened) return;
    guideWaiting.current = true;
    setAdvanced(true);
  }, []);
  useEffect(() => {
    // La guía pide el foco antes de que «Avanzado» se despliegue, y dentro de algo cerrado se pierde.
    if (!advanced || !guided || !guideWaiting.current) return;
    guideWaiting.current = false;
    if (!guideHost?.contains(document.activeElement)) guideHost?.querySelector<HTMLElement>('[data-guide-title]')?.focus();
  }, [advanced, guided, guideHost]);
  /** Proyecto desde el que se llegó a FORJA: se preselecciona en flujos y cola, sin fijarlo. */
  const [jumpProjectId, setJumpProjectId] = useState<string | undefined>(undefined);
  useEffect(() => { if (!active) setJumpProjectId(undefined); }, [active]);
  const [actor, setActor] = useState<'user' | 'agent'>('user');

  useEffect(() => {
    if (!active) return;
    let ignore = false;
    requestAnimationFrame(() => {
      const heading=headingRef.current;
      if (!ignore && heading && !heading.closest('section')?.contains(document.activeElement)) heading.focus();
    });
    void window.arconte.acp.snapshot().then(snap => {
      if (!ignore) setIsolatedProjects(snap.projects);
    }).catch(err => {
      if (!ignore) setError(errorText(err));
    });
    return () => { ignore = true; };
  }, [active]);

  useEffect(() => {
    if (!jumpRequest || handledJumpSeq.current === jumpRequest.seq) return;
    handledJumpSeq.current = jumpRequest.seq;
    if (jumpRequest.tab) {
      setArea('home');
      setAdvanced(true);
      setWorkbenchTab(jumpRequest.tab);
    } else setAsk({ seq: jumpRequest.seq, text: jumpRequest.text ?? '' });
    if (jumpRequest.projectId) {
      setIsolatedProjectId(jumpRequest.projectId);
    }
    setJumpProjectId(jumpRequest.projectId);
  }, [jumpRequest]);

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = FORGE_TABS.findIndex(item => item.id === workbenchTab);
    if (idx < 0) return;
    let nextIdx = idx;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % FORGE_TABS.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + FORGE_TABS.length) % FORGE_TABS.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = FORGE_TABS.length - 1;
    else return;
    event.preventDefault();
    const next = FORGE_TABS[nextIdx]!;
    setWorkbenchTab(next.id);
    tabRefs.current[next.id]?.focus();
  };

  async function runIsolatedPackage() {
    const receipt = packageReview.receipt;
    if (!canTestCsv || !isolatedProject || !receipt?.receiptId) return;
    setError('');
    setNotice('');
    setIsolatedOutput(null);
    setIsolatedRunning(true);
    try {
      const result = await api.runIsolatedPackage(isolatedProject.id, includeInput, receipt.receiptId);
      if (result) {
        setIsolatedOutput({ projectId: isolatedProject.id, sha256: result.packageSha256, stdout: result.stdout,
          expected: receipt.sha256 === result.packageSha256 ? expected : '' });
        setNotice(`Prueba aislada finalizada. Paquete ${result.packageSha256.slice(0, 12)}.`);
      }
    } catch (error) {
      setError(errorText(error));
    } finally {
      setIsolatedRunning(false);
    }
  }

  async function cancelIsolatedPackage() {
    try {
      if (await api.cancelIsolatedPackage()) setNotice('Cancelación solicitada. Espera a que termine la prueba local.');
    } catch (error) {
      setError(errorText(error));
    }
  }

  // PDF workbench state
  const [pdfOperation, setPdfOperation] = useForgeProjectState<PdfComposeOperation>(chatProjectId, 'merge');
  const [pdfInputsText, setPdfInputsText] = useForgeProjectState(chatProjectId, '');
  const [pdfPagesText, setPdfPagesText] = useForgeProjectState(chatProjectId, '1');
  const [pdfOutputPath, setPdfOutputPath] = useForgeProjectState(chatProjectId, '');
  const [pdfInspect, setPdfInspect] = useForgeProjectState<PdfInspectResult | null>(chatProjectId, null, 'latest');
  const [pdfResult, setPdfResult] = useForgeProjectState<PdfComposeResult | null>(chatProjectId, null, 'latest');

  // Image workbench state
  const [imgInputPath, setImgInputPath] = useForgeProjectState(chatProjectId, '');
  const [imgOutputPath, setImgOutputPath] = useForgeProjectState(chatProjectId, '');
  const [imgFormat, setImgFormat] = useForgeProjectState<ImageFormat>(chatProjectId, 'webp');
  const [imgMaxWidth, setImgMaxWidth] = useForgeProjectState(chatProjectId, '');
  const [imgMaxHeight, setImgMaxHeight] = useForgeProjectState(chatProjectId, '');
  const [imgQuality, setImgQuality] = useForgeProjectState(chatProjectId, '82');
  const [imgBackgroundHex, setImgBackgroundHex] = useForgeProjectState(chatProjectId, '#faf9f5');
  const [imgPreview, setImgPreview] = useForgeProjectState<ImagePreviewResult | null>(chatProjectId, null, 'latest');
  const [imgResult, setImgResult] = useForgeProjectState<ImageOptimizeResult | null>(chatProjectId, null, 'latest');
  // Una imagen de hasta 40 MB es una cadena enorme: se valida una vez por resultado, no en cada pintado.
  const imgBeforeSrc = useMemo(
    () => safeRasterDataUrl(imgResult?.originalDataUrl ?? imgPreview?.originalDataUrl),
    [imgResult, imgPreview],
  );
  const imgAfterSrc = useMemo(
    () => safeRasterDataUrl(imgResult?.outputDataUrl ?? imgPreview?.previewDataUrl),
    [imgResult, imgPreview],
  );

  const refresh = useCallback(async () => {
    try {
      const next = await api.getSnapshot();
      setSnapshot(next);
    } catch (err) {
      setError(errorText(err));
    }
  }, [api, setError]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  const runAction = async (work: () => Promise<void>, successMessage?: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
      if (successMessage) setNotice(successMessage);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSandbox = (id: ForgeCapabilityId) =>
    void runAction(async () => {
      const res = await api.runSandboxTests(id);
      setSnapshot(res.snapshot);
      setNotice(res.result.passed ? 'Pruebas locales superadas.' : 'Falló una prueba local.');
    });

  const handleApprove = (id: ForgeCapabilityId) =>
    void runAction(async () => {
      const next = await api.approveAndActivate({ capabilityId: id, approvedBy: 'usuario' });
      setSnapshot(next);
    }, 'Capacidad aprobada y activada para uso local y de agentes.');

  const handleDisable = (id: ForgeCapabilityId) =>
    void runAction(async () => {
      const next = await api.disableCapability({ capabilityId: id, reason: 'Deshabilitada desde FORJA.' });
      setSnapshot(next);
    }, 'Capacidad deshabilitada.');

  const handleBumpDraft = (cap: ForgeCapabilityRecord) =>
    void runAction(async () => {
      const parts = cap.activeVersion.split('.').map(n => Number.parseInt(n, 10) || 0);
      const nextVersion = `${parts[0] ?? 1}.${(parts[1] ?? 0) + 1}.0`;
      const next = await api.requestCapability({
        capabilityId: cap.id,
        sourceKind: 'user-request',
        version: nextVersion,
        originNote: `Nueva revisión ${nextVersion} preparada para pruebas locales.`,
      });
      setSnapshot(next);
    }, 'Nueva revisión creada en estado borrador para pruebas locales.');

  const handleRollback = (id: ForgeCapabilityId) =>
    void runAction(async () => {
      const next = await api.rollbackCapability({ capabilityId: id });
      setSnapshot(next);
    }, 'Rollback aplicado.');

  const parsedPdfInputs = pdfInputsText
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  const handleInspectPdf = () =>
    void runAction(async () => {
      const first = parsedPdfInputs[0];
      if (!first) throw new Error('Agrega al menos un archivo PDF para inspeccionar.');
      const inspected = await api.inspectPdf({ path: first, actor, projectRoot });
      setPdfInspect(inspected);
      await refresh();
    });

  const handleComposePdf = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      if (parsedPdfInputs.length === 0) throw new Error('Selecciona al menos un PDF de entrada.');
      if (!pdfOutputPath.trim()) throw new Error('Indica la ruta del PDF de salida.');
      const res = await api.composePdf({
        operation: pdfOperation,
        inputPaths: parsedPdfInputs,
        outputPath: pdfOutputPath.trim(),
        pages: pdfOperation === 'merge' ? undefined : parsePagesCsv(pdfPagesText),
        actor,
        projectRoot,
      });
      setPdfResult(res);
      await refresh();
    }, 'PDF generado sin modificar el SHA-256 de los archivos origen.');
  };

  const buildImageRequest = () => {
    const parsedQuality = Number.parseInt(imgQuality, 10);
    const maxW = imgMaxWidth.trim() ? Number.parseInt(imgMaxWidth.trim(), 10) : undefined;
    const maxH = imgMaxHeight.trim() ? Number.parseInt(imgMaxHeight.trim(), 10) : undefined;
    if (!imgInputPath.trim()) throw new Error('Selecciona o escribe la ruta de una imagen de entrada.');
    return {
      inputPath: imgInputPath.trim(),
      outputPath: imgOutputPath.trim() || undefined,
      targetFormat: imgFormat,
      maxWidth: maxW,
      maxHeight: maxH,
      quality: Number.isFinite(parsedQuality) ? parsedQuality : 82,
      backgroundHex: imgBackgroundHex.trim() || '#faf9f5',
      actor,
      projectRoot,
    };
  };

  const handlePreviewImage = () =>
    void runAction(async () => {
      const req = buildImageRequest();
      const prev = await api.previewImage(req);
      setImgPreview(prev);
      setImgResult(null);
      await refresh();
    });

  const handleOptimizeImage = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      const req = buildImageRequest();
      const res = await api.optimizeImage(req);
      setImgResult(res);
      await refresh();
    }, 'Imagen convertida preservando intacto el archivo original.');
  };

  const pdfCap = snapshot?.capabilities.find(c => c.id === 'pdf-composer');
  const imgCap = snapshot?.capabilities.find(c => c.id === 'image-optimizer');
  const pdfOperations = { combinar: 'merge', extraer: 'extract', reordenar: 'reorder' } as const;
  const operationField = 'Operación (combinar, extraer o reordenar)';
  const formatField = 'Formato (WebP, JPEG o PNG)';
  const widthField = 'Ancho máximo (px)';
  const heightField = 'Alto máximo (px)';
  const qualityField = 'Calidad (1 a 100)';

  function renderActivation(cap?: ForgeCapabilityRecord) {
    if (!cap) return null;
    const isActive = cap.status === 'active';
    const canApprove =
      cap.status === 'sandbox-passed' &&
      cap.sourceKind !== 'imported-untrusted' &&
      cap.lastSandbox?.passed &&
      cap.lastSandbox.packageSha256 === cap.packageSha256;
    return (
      <article
        key={cap.id}
        className="forge-cap-card"
        data-active={isActive}
        data-testid={`forge-cap-${cap.id}`}
      >
        <div className="forge-cap-head">
          <div>
            <h3>{cap.name}</h3>
            <div className="forge-meta-row">
              <span>v{cap.activeVersion}</span>
              <span className="forge-meta-mono">sha256:{cap.packageSha256.slice(0, 12)}</span>
              <span>Origen · {sourceKindLabels[cap.sourceKind] ?? cap.sourceKind}</span>
            </div>
          </div>
          <span className="acp-badge" data-testid={`forge-status-${cap.id}`}>
            {statusLabels[cap.status]}
          </span>
        </div>

        <p className="acp-note">{cap.description}</p>

        <ul className="forge-limits-list">
          {cap.limits.map(limit => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>

        {cap.lastSandbox && (
          <div className="acp-entry" data-testid={`forge-sandbox-${cap.id}`}>
            <div className="acp-entry-heading">
              <strong>Última verificación local</strong>
              <span className="acp-badge">{cap.lastSandbox.passed ? 'Superado' : 'Fallido'}</span>
            </div>
            <ul className="forge-checks-list">
              {cap.lastSandbox.checks.map(chk => (
                <li key={chk.id}>
                  {chk.passed ? '✓' : '✕'} {chk.label}: {chk.detail}
                </li>
              ))}
            </ul>
          </div>
        )}

        {cap.approval && (
          <p className="acp-note">
            Aprobada por <strong>{cap.approval.approvedBy}</strong> · hash{' '}
            <span className="forge-meta-mono">{cap.approval.packageSha256.slice(0, 12)}</span>
          </p>
        )}

        <div className="acp-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            data-testid={`forge-btn-sandbox-${cap.id}`}
            onClick={() => handleSandbox(cap.id)}
          >
            Ejecutar pruebas locales
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy || !canApprove}
            data-testid={`forge-btn-approve-${cap.id}`}
            onClick={() => handleApprove(cap.id)}
          >
            Aprobar y activar
          </button>
          {isActive && (
            <button
              type="button"
              className="button"
              disabled={busy}
              data-testid={`forge-btn-disable-${cap.id}`}
              onClick={() => handleDisable(cap.id)}
            >
              Deshabilitar
            </button>
          )}
          <button
            type="button"
            className="button"
            disabled={busy}
            data-testid={`forge-btn-revision-${cap.id}`}
            onClick={() => handleBumpDraft(cap)}
          >
            Nueva revisión
          </button>
          <button
            type="button"
            className="button"
            disabled={busy}
            data-testid={`forge-btn-rollback-${cap.id}`}
            onClick={() => handleRollback(cap.id)}
          >
            Restaurar versión anterior
          </button>
        </div>
      </article>
    );
  }

  /** Lo que falta, junto a la acción: así se sabe antes de intentarlo. FORJA lo vuelve a comprobar al ejecutar. */
  function renderMissing(cap?: ForgeCapabilityRecord) {
    const step = cap && missingStep(cap);
    if (!cap || !step) return null;
    return (
      <div className="acp-entry" data-testid={`forge-missing-${cap.id}`} id={`forge-missing-${cap.id}`}>
        <strong>Antes de usarla</strong>
        <p className="acp-note">
          {step === 'blocked' ? 'No se sabe de dónde viene esta versión. Pulsa «Nueva revisión» más arriba para poder probarla.'
            : step === 'approve' ? 'La prueba salió bien. Actívala para empezar.'
            : cap.status === 'sandbox-failed' ? 'La prueba falló. Mira el detalle más arriba y repítela.'
            : 'Falta probarla en tu equipo y activarla. Son dos pasos y no salen datos.'}
        </p>
        {step !== 'blocked' && (
          <div className="acp-actions">
            <button type="button" className="button primary" disabled={busy} data-testid={`forge-missing-btn-${cap.id}`}
              onClick={() => (step === 'approve' ? handleApprove : handleSandbox)(cap.id)}>
              {step === 'approve' ? 'Activar' : 'Probar ahora'}
            </button>
          </div>
        )}
      </div>
    );
  }
  const pdfMissing = !!pdfCap && !!missingStep(pdfCap);
  const imgMissing = !!imgCap && !!missingStep(imgCap);

  function applyPdf(changes: Record<string, string>) {
    const label = changes[operationField]?.trim().toLowerCase();
    if (label !== undefined && !Object.hasOwn(pdfOperations, label)) {
      throw new Error('Elige combinar, extraer o reordenar.');
    }
    const operation = label ? pdfOperations[label as keyof typeof pdfOperations] : pdfOperation;
    const pages = changes['Páginas'] ?? pdfPagesText;
    if (operation !== 'merge') {
      if (pages.length > 8192) throw new Error('La lista de páginas admite hasta 8192 caracteres.');
      parsePagesCsv(pages);
      setPdfPagesText(pages);
    } else if (changes['Páginas'] !== undefined && pages !== pdfPagesText) {
      throw new Error('Elige extraer o reordenar para seleccionar páginas.');
    }
    setPdfOperation(operation);
    setPdfResult(null);
  }

  function applyImage(changes: Record<string, string>) {
    const format = changes[formatField]?.trim().toLowerCase() ?? imgFormat;
    const quality = changes[qualityField] ?? imgQuality;
    const width = changes[widthField] ?? imgMaxWidth;
    const height = changes[heightField] ?? imgMaxHeight;
    if (format !== 'png' && format !== 'jpeg' && format !== 'webp') throw new Error('Elige WebP, JPEG o PNG.');
    if (!/^\d+$/.test(quality) || Number(quality) < 1 || Number(quality) > 100) throw new Error('La calidad debe ser un entero de 1 a 100.');
    if ([width, height].some(value => value && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 16384))) {
      throw new Error('Usa dimensiones de 1 a 16 384 píxeles o deja el campo vacío.');
    }
    if (imgOutputPath && format !== imgFormat) {
      throw new Error('Borra el destino actual antes de cambiar el formato. Después podrás elegir una ruta con la nueva extensión.');
    }
    setImgFormat(format);
    setImgQuality(quality);
    setImgMaxWidth(width);
    setImgMaxHeight(height);
    setImgPreview(null);
    setImgResult(null);
  }

  return (
    <section className="view forge-view" aria-labelledby="forge-title">
      <ForgeStudio active={active} area={area} select={setArea} projectId={chatProjectId} projectName={isolatedProject?.name ?? ''}
        ask={ask} advanced={advanced} setAdvanced={setAdvanced} renderChat={renderChat} onUseInChat={onUseInChat}
        heading={headingRef} pending={pending} openTool={chooseTool}
        manage={onOpenSettings ? target => onOpenSettings('local-extensions', target) : undefined}
        suggestions={<ForgeSuggestionsSection
          active={active}
          projects={isolatedProjects}
          onPendingCountChange={reportPending}
          onCreate={(projectId, need) => {
            if (isolatedRunning || externalBusy || busy || packageReview.busy) {
              setError('Espera a que termine la operación antes de cambiar de proyecto.');
              return;
            }
            setIsolatedProjectId(projectId);
            setAsk({ seq: Date.now(), text: need });
          }}
        />}
        selector={
        <div className="acp-actions">
          <label htmlFor="forge-isolated-project">Proyecto de FORJA</label>
          <select id="forge-isolated-project" value={isolatedProject?.id ?? ''} disabled={isolatedRunning || externalBusy || busy || packageReview.busy}
            onChange={event => { setIsolatedProjectId(event.target.value); setJumpProjectId(undefined); }}>
            <option value="">{isolatedProjects.length ? 'Seleccionar proyecto' : 'Crea un proyecto en Proyectos'}</option>
            {isolatedProjects.map(item => <option key={item.id} value={item.id}>
              {item.name}{isolatedProjects.some(other => other.id !== item.id && other.name.toLowerCase() === item.name.toLowerCase()) ? ` · ${item.root}` : ''}
            </option>)}
          </select>
          {labSimulatorsEnabled && (
            <label className="acp-badge" htmlFor="forge-actor-select">
              Ejecutor
              <select
                id="forge-actor-select"
                value={actor}
                disabled={busy}
                onChange={e => setActor(e.target.value === 'agent' ? 'agent' : 'user')}
              >
                <option value="user">Tú</option>
                <option value="agent">Agente local</option>
              </select>
            </label>
          )}
        </div>
      }
        notices={<>
      {error && <p className="status-banner is-error" role="alert" data-testid="forge-error">{error}</p>}
      {notice && <p className="status-banner is-notice" role="status" aria-live={announce ? 'polite' : 'off'} data-testid="forge-notice">{notice}</p>}
        </>}>

      {/* La ficha aporta el avance real, pero la guía sigue visible desde todas las pestañas. */}
      <div ref={setGuideHost} style={{ display: 'contents' }} />

      <div className="forge-view forge-bench" hidden={area !== 'home'}>
      <p className="acp-note">Prepara herramientas, trabaja con archivos o compara flujos. Revisa el proyecto y los permisos antes de activar una herramienta.</p>
      <StudioGoals product="forge" active={active} guided={guided}
        current={currentTitle} initial={false}
        busy={busy || externalBusy || isolatedRunning || packageReview.busy}
        intro="Elige una herramienta para ver sus controles. Puedes explorar las opciones sin ejecutar ninguna tarea."
        actions={[
          { id: 'external', icon: 'settings', label: 'Adaptar una herramienta', hint: 'Define el resultado esperado. Por ejemplo, convertir una tabla CSV a JSON en tu equipo.', run: () => chooseTool('external') },
          { id: 'pdf', icon: 'copy', label: 'Trabajar con PDF', hint: 'Une varios documentos o extrae las páginas de un contrato.', run: () => chooseTool('pdf') },
          { id: 'image', icon: 'panel', label: 'Optimizar una imagen', hint: 'Prueba una versión WebP más ligera y compárala con el original.', run: () => chooseTool('image') },
          { id: 'workflows', icon: 'list', label: 'Comparar flujos', hint: 'Elige una plantilla para revisar sus pasos y comparar alternativas.', run: () => chooseTool('workflows') },
          { id: 'visual', icon: 'rename', label: 'Revisar recursos visuales', hint: 'Explora imágenes del proyecto, anota cambios o consulta la cola de trabajos.', run: () => chooseTool('visual-studio') },
        ]}
        recent={[
          ...(workbenchTab !== 'external' || chatProjectId || pdfInputsText || imgInputPath
            ? [{ id: 'resume', icon: 'undo' as const, label: currentTitle, hint: 'Volver a la herramienta abierta.', run: () => chooseTool(workbenchTab) }] : []),
          ...(pdfInputsText.trim() && workbenchTab !== 'pdf' ? [{ id: 'resume-pdf', icon: 'copy' as const, label: 'Retomar PDF', hint: 'Con archivos de entrada en esta sesión.', run: () => chooseTool('pdf') }] : []),
          ...(imgInputPath.trim() && workbenchTab !== 'image' ? [{ id: 'resume-image', icon: 'panel' as const, label: 'Retomar imagen', hint: 'Con una imagen de entrada en esta sesión.', run: () => chooseTool('image') }] : []),
        ]} />

      <div
        className="forge-tabs"
        role="tablist"
        aria-label="Herramientas reutilizables de FORJA"
        onKeyDown={handleTabKeyDown}
      >
        {FORGE_TABS.map(item => {
          const selected = workbenchTab === item.id;
          const capStatus =
            item.id === 'pdf' && pdfCap
              ? ` (${statusLabels[pdfCap.status]})`
              : item.id === 'image' && imgCap
                ? ` (${statusLabels[imgCap.status]})`
                : '';
          return (
            <button
              key={item.id}
              ref={el => { tabRefs.current[item.id] = el; }}
              id={`forge-tab-btn-${item.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={selected ? `forge-tabpanel-${item.id}` : undefined}
              tabIndex={selected ? 0 : -1}
              className="button"
              data-testid={item.testId}
              onClick={() => setWorkbenchTab(item.id)}
            >
              {item.title}{capStatus}
            </button>
          );
        })}
      </div>

      {onOpenProject && jumpProjectId && isolatedProjects.some(p => p.id === jumpProjectId) && (
        <div className="acp-actions">
          <button
            type="button"
            className="button"
            data-testid="forge-back-to-project"
            onClick={() => onOpenProject(isolatedProjects.find(p => p.id === jumpProjectId)!)}
          >
            Volver al proyecto {isolatedProjects.find(p => p.id === jumpProjectId)?.name}
          </button>
        </div>
      )}

      <div
        className="forge-tab-content"
        role="tabpanel"
        id={`forge-tabpanel-${workbenchTab}`}
        aria-labelledby={`forge-tab-btn-${workbenchTab}`}
        tabIndex={0}
      >
      {workbenchTab === 'pdf' && renderChat?.({
        projectId: chatProjectId, title: 'Compositor PDF', busy, apply: applyPdf,
        fields: {
          [operationField]: pdfOperation === 'merge' ? 'combinar' : pdfOperation === 'extract' ? 'extraer' : 'reordenar',
          'Páginas': /^[\d,;\s]*$/.test(pdfPagesText) ? pdfPagesText : '',
        },
      })}
      {workbenchTab === 'image' && renderChat?.({
        projectId: chatProjectId, title: 'Optimizador de imágenes', busy, apply: applyImage,
        fields: { [formatField]: imgFormat, [qualityField]: imgQuality, [widthField]: imgMaxWidth, [heightField]: imgMaxHeight },
      })}
      {workbenchTab === 'pdf' && renderActivation(pdfCap)}
      {workbenchTab === 'image' && renderActivation(imgCap)}
      {workbenchTab === 'pdf' && (
        <form className="forge-workbench" onSubmit={handleComposePdf}>
          <div className="acp-section-heading">
            <div>
              <h2>Compositor de PDF</h2>
              <span className="acp-badge">Prueba en proceso local</span>
            </div>
            <span className="acp-badge">{pdfCap ? statusLabels[pdfCap.status] : ''}</span>
          </div>

          <div className="forge-form-grid">
            <div className="acp-field">
              <label htmlFor="forge-pdf-op">Operación</label>
              <select
                id="forge-pdf-op"
                value={pdfOperation}
                disabled={busy}
                onChange={e => setPdfOperation(e.target.value as PdfComposeOperation)}
              >
                <option value="merge">Combinar PDFs</option>
                <option value="extract">Extraer páginas</option>
                <option value="reorder">Reordenar páginas</option>
              </select>
            </div>

            {pdfOperation !== 'merge' && (
              <div className="acp-field">
                <label htmlFor="forge-pdf-pages">Páginas en orden (desde 1)</label>
                <input
                  id="forge-pdf-pages"
                  maxLength={8192}
                  value={pdfPagesText}
                  disabled={busy}
                  onChange={e => setPdfPagesText(e.target.value)}
                  placeholder="1, 2, 3"
                />
              </div>
            )}
          </div>

          <div className="acp-field">
            <div className="acp-section-heading">
              <label htmlFor="forge-pdf-inputs">Archivos PDF de entrada (uno por línea)</label>
              {api.pickPaths && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction(async () => {
                      const picked = await api.pickPaths?.({ kind: 'pdf' });
                      if (picked && picked.length > 0) {
                        setPdfInputsText(prev =>
                          [...prev.split(/\r?\n/).filter(Boolean), ...picked].join('\n'),
                        );
                      }
                    })
                  }
                >
                  Elegir PDF(s)
                </button>
              )}
            </div>
            <textarea
              id="forge-pdf-inputs"
              rows={3}
              value={pdfInputsText}
              disabled={busy}
              onChange={e => setPdfInputsText(e.target.value)}
              placeholder="C:\ruta\documento-a.pdf"
            />
          </div>

          <div className="acp-field">
            <label htmlFor="forge-pdf-output">Ruta del PDF de salida (nuevo archivo)</label>
            <div className="acp-folder-field">
              <input
                id="forge-pdf-output"
                value={pdfOutputPath}
                disabled={busy}
                onChange={e => setPdfOutputPath(e.target.value)}
                placeholder="C:\ruta\resultado.pdf"
              />
              {api.pickPaths && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction(async () => {
                      const picked = await api.pickPaths?.({
                        kind: 'save-pdf',
                        defaultName: 'compuesto.pdf',
                      });
                      if (picked?.[0]) setPdfOutputPath(picked[0]);
                    })
                  }
                >
                  Elegir destino
                </button>
              )}
            </div>
          </div>

          {renderMissing(pdfCap)}
          <div className="acp-actions">
            <button
              type="button"
              className="button"
              disabled={busy || pdfMissing}
              aria-describedby={pdfMissing ? 'forge-missing-pdf-composer' : undefined}
              data-testid="forge-pdf-inspect-btn"
              onClick={handleInspectPdf}
            >
              Inspeccionar primer PDF
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={busy || pdfMissing}
              aria-describedby={pdfMissing ? 'forge-missing-pdf-composer' : undefined}
              data-testid="forge-pdf-compose-btn"
            >
              Ejecutar composición PDF
            </button>
          </div>

          {pdfInspect && (
            <div className="acp-entry" data-testid="forge-pdf-inspect-result">
              <div className="acp-entry-heading">
                <strong>PDF v{pdfInspect.pdfVersion} · {pdfInspect.pageCount} páginas · {formatBytes(pdfInspect.sizeBytes)}</strong>
                <span className="acp-badge forge-meta-mono">{pdfInspect.sha256.slice(0, 12)}</span>
              </div>
              <p className="acp-note">
                Cifrado: {pdfInspect.hasEncryption ? 'Sí' : 'No'} · Firmas: {pdfInspect.hasSignatures ? 'Sí' : 'No'} · Formularios AcroForm: {pdfInspect.hasAcroForm ? 'Sí' : 'No'}
              </p>
              <div className="forge-pages-grid">
                {pdfInspect.pages.map(page => (
                  <div key={page.pageNumber} className="forge-page-card">
                    <strong>Página {page.pageNumber}</strong>
                    <span>{page.widthPt} × {page.heightPt} pt · Rotación {page.rotate}°</span>
                    <span className="acp-note">{page.textPreview || 'Sin texto literal directo'}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {pdfResult && (
            <div className="acp-entry" data-testid="forge-pdf-compose-result">
              <div className="acp-entry-heading">
                <strong>Generado: {pdfResult.outputPath}</strong>
                <span className="acp-badge">{pdfResult.pageCount} páginas · {formatBytes(pdfResult.outputBytes)}</span>
              </div>
              <p className="acp-note">
                SHA-256 salida: <span className="forge-meta-mono">{pdfResult.outputSha256.slice(0, 16)}</span> · Entradas intactas: {pdfResult.inputReceipts.every(r => r.unchanged) ? 'Sí (100%)' : 'Revisar'}
              </p>
              {pdfResult.warnings.map(warning => (
                <p key={warning} className="acp-note">{warning}</p>
              ))}
            </div>
          )}
        </form>
      )}

      {workbenchTab === 'image' && (
        <form className="forge-workbench" onSubmit={handleOptimizeImage}>
          <div className="acp-section-heading">
            <div>
              <h2>Optimizador y conversor de imágenes</h2>
              <span className="acp-badge">Prueba en proceso local</span>
            </div>
            <span className="acp-badge">{imgCap ? statusLabels[imgCap.status] : ''}</span>
          </div>

          <div className="acp-field">
            <label htmlFor="forge-img-input">Imagen de entrada (PNG, JPEG o WebP)</label>
            <div className="acp-folder-field">
              <input
                id="forge-img-input"
                value={imgInputPath}
                disabled={busy}
                onChange={e => setImgInputPath(e.target.value)}
                placeholder="C:\ruta\imagen.png"
              />
              {api.pickPaths && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction(async () => {
                      const picked = await api.pickPaths?.({ kind: 'image' });
                      if (picked?.[0]) setImgInputPath(picked[0]);
                    })
                  }
                >
                  Elegir imagen
                </button>
              )}
            </div>
          </div>

          <div className="forge-form-grid">
            <div className="acp-field">
              <label htmlFor="forge-img-format">Formato de salida</label>
              <select
                id="forge-img-format"
                value={imgFormat}
                disabled={busy}
                onChange={e => setImgFormat(e.target.value as ImageFormat)}
              >
                <option value="webp">WebP</option>
                <option value="jpeg">JPEG</option>
                <option value="png">PNG</option>
              </select>
            </div>

            <div className="acp-field">
              <label htmlFor="forge-img-quality">Calidad (1–100)</label>
              <input
                id="forge-img-quality"
                type="number"
                min={1}
                max={100}
                value={imgQuality}
                disabled={busy}
                onChange={e => setImgQuality(e.target.value)}
              />
            </div>

            <div className="acp-field">
              <label htmlFor="forge-img-maxw">Ancho máximo (px)</label>
              <input
                id="forge-img-maxw"
                type="number"
                min={1}
                max={16384}
                value={imgMaxWidth}
                disabled={busy}
                onChange={e => setImgMaxWidth(e.target.value)}
                placeholder="Sin límite"
              />
            </div>

            <div className="acp-field">
              <label htmlFor="forge-img-maxh">Alto máximo (px)</label>
              <input
                id="forge-img-maxh"
                type="number"
                min={1}
                max={16384}
                value={imgMaxHeight}
                disabled={busy}
                onChange={e => setImgMaxHeight(e.target.value)}
                placeholder="Sin límite"
              />
            </div>

            <div className="acp-field">
              <label htmlFor="forge-img-bg">Fondo para transparencias en JPEG</label>
              <input
                id="forge-img-bg"
                maxLength={7}
                value={imgBackgroundHex}
                disabled={busy}
                onChange={e => setImgBackgroundHex(e.target.value)}
                placeholder="#faf9f5"
              />
            </div>
          </div>

          <div className="acp-field">
            <label htmlFor="forge-img-output">Archivo de salida (opcional, nunca sobrescribe origen)</label>
            <div className="acp-folder-field">
              <input
                id="forge-img-output"
                value={imgOutputPath}
                disabled={busy}
                onChange={e => setImgOutputPath(e.target.value)}
                placeholder="Por defecto agrega .forja.<ext>"
              />
              {api.pickPaths && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction(async () => {
                      const picked = await api.pickPaths?.({
                        kind: 'save-image',
                        defaultName: `optimizada.${imgFormat === 'jpeg' ? 'jpg' : imgFormat}`,
                      });
                      if (picked?.[0]) setImgOutputPath(picked[0]);
                    })
                  }
                >
                  Elegir destino
                </button>
              )}
            </div>
          </div>

          {renderMissing(imgCap)}
          <div className="acp-actions">
            <button
              type="button"
              className="button"
              disabled={busy || imgMissing}
              aria-describedby={imgMissing ? 'forge-missing-image-optimizer' : undefined}
              data-testid="forge-img-preview-btn"
              onClick={handlePreviewImage}
            >
              Previsualizar antes y después
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={busy || imgMissing}
              aria-describedby={imgMissing ? 'forge-missing-image-optimizer' : undefined}
              data-testid="forge-img-optimize-btn"
            >
              Convertir imagen
            </button>
          </div>

          {(imgPreview || imgResult) && (
            <div className="forge-compare-grid" data-testid="forge-img-compare">
              <div className="forge-preview-box">
                <strong>Antes (original intacta)</strong>
                <div className="forge-preview-frame">
                  {imgBeforeSrc ? (
                    <img src={imgBeforeSrc} alt="Vista previa original" />
                  ) : (
                    <p className="acp-note">Vista previa no disponible.</p>
                  )}
                </div>
                <span className="acp-note">
                  {imgPreview
                    ? `${imgPreview.input.format.toUpperCase()} · ${imgPreview.input.width}×${imgPreview.input.height} px · ${formatBytes(imgPreview.input.sizeBytes)}`
                    : `${formatBytes(imgResult?.originalBytes ?? 0)}`}
                </span>
              </div>

              <div className="forge-preview-box">
                <strong>Después ({(imgResult?.format ?? imgPreview?.targetFormat ?? imgFormat).toUpperCase()})</strong>
                <div className="forge-preview-frame">
                  {imgAfterSrc ? (
                    <img src={imgAfterSrc} alt="Vista previa optimizada" />
                  ) : (
                    <p className="acp-note">Vista previa no disponible.</p>
                  )}
                </div>
                <span className="acp-note">
                  {imgResult
                    ? `${imgResult.width}×${imgResult.height} px · ${formatBytes(imgResult.outputBytes)} (${imgResult.savingsPercent >= 0 ? `-${imgResult.savingsPercent}%` : `+${Math.abs(imgResult.savingsPercent)}%`}) · Origen intacto: ${imgResult.inputUnchanged ? 'Sí' : 'No'}`
                    : `${imgPreview?.targetWidth}×${imgPreview?.targetHeight} px · ~${formatBytes(imgPreview?.estimatedBytes ?? 0)} (${(imgPreview?.savingsPercent ?? 0) >= 0 ? `-${imgPreview?.savingsPercent}%` : `+${Math.abs(imgPreview?.savingsPercent ?? 0)}%`})`}
                </span>
                {(imgResult?.warnings ?? imgPreview?.warnings ?? []).map(warning => (
                  <p key={warning} className="acp-note">{warning}</p>
                ))}
              </div>
            </div>
          )}
        </form>
      )}

      {/* Siempre montada: una prueba o activación en curso conserva su estado y su cancelación al cambiar de pestaña. */}
      <div className="forge-view" hidden={workbenchTab !== 'external'}>
          <ForgeGuideContext.Provider value={{
            visible: area === 'home' && workbenchTab === 'external',
            open: () => { setArea('home'); setAdvanced(true); setWorkbenchTab('external'); },
            render: steps => guideHost && createPortal(
              <ProductGuide product="forge" active={active} context={chatProjectId || 'no-project'} steps={steps} onOpenChange={followGuide} />,
              guideHost,
            ),
          }}>
            <ForgeAdaptationPanel active={active && workbenchTab === 'external'}
              preparing={packageReview.busy || isolatedRunning}
              prepareAdapter={(id, version) => void packageReview.prepare({ action: 'adapter', projectId: chatProjectId, id, version }, true)}
              onImported={() => setVerificationRevision(value => value + 1)}
              projectId={chatProjectId} renderChat={workbenchTab === 'external' ? renderChat : undefined} />
          </ForgeGuideContext.Provider>
          <section className="forge-workbench" aria-labelledby="forge-isolated-title">
            <div className="acp-section-heading">
              <div>
                <h2 id="forge-isolated-title" tabIndex={-1}>Prueba local de paquete</h2>
              </div>
              {onOpenSettings && (
                <button
                  type="button"
                  className="button"
                  onClick={() => onOpenSettings('privacy-security')}
                >
                  Permisos en Configuración
                </button>
              )}
            </div>
            <p className="acp-note">Elige un paquete FORJA v1 del proyecto (.json, hasta 256 KiB) o crea el ejemplo CSV a JSON. Puedes revisar otros paquetes aquí. La prueba local admite la versión exacta del ejemplo 1.0.0. Para CRC-32, abre «Revisar catálogo».</p>
            <PackageReview model={packageReview} locked={isolatedRunning} />
            <details className="forge-requirements">
              <summary>Qué necesitas para probar CSV a JSON</summary>
              <ul>
                <li>Comprueba la huella del paquete y su firma. FORJA usa el adaptador integrado y deja intacto el script de PowerShell.</li>
                <li>Prepara un CSV en UTF-8 con cabeceras únicas, valores separados por comas y al menos una fila de datos. El archivo y el resultado JSON admiten hasta 64 KiB cada uno.</li>
                <li>En Configuración, elige el agente <code>forja</code> y {chatProjectId ? <>el proyecto <code>{chatProjectId}</code></> : 'el proyecto correspondiente'}. Limita la lectura a los archivos elegidos y la escritura al destino de los archivos nuevos. Concede ejecución de procesos solo para probar una versión verificada.</li>
                <li>Confirma la prueba cuando veas el proyecto y las huellas del paquete y del archivo. El adaptador solo recibe el contenido elegido. Trabaja sin red, comandos ni acceso a otros archivos.</li>
              </ul>
            </details>
            {!isolatedProject && <p className="acp-note">Elige un proyecto en «Proyecto de FORJA» para probar un paquete. Si la lista está vacía, registra primero la carpeta en Proyectos.</p>}
            {csvPackage && <div className="acp-field">
              <label htmlFor="forge-expected">Salida exacta esperada (opcional)</label>
              <textarea id="forge-expected" rows={2} disabled={isolatedRunning}
                aria-invalid={expectedTooLong} aria-describedby="forge-expected-help"
                value={expected} onChange={event => { setExpected(event.target.value); setIsolatedOutput(null); }} />
              <p id="forge-expected-help" className="acp-note" role={expectedTooLong ? 'alert' : undefined}>
                {expectedTooLong ? 'La salida esperada supera los 64 KiB en UTF-8. Reduce el texto o déjalo vacío para continuar.'
                  : 'FORJA comparará el texto con el JSON que obtengas, incluidos espacios y saltos de línea.'}
              </p>
            </div>}
            <p className="acp-note" id="forge-input-help">
              {csvPackage && childProcessGranted !== true
                ? (childProcessGranted === false ? 'Falta el permiso de ejecución de FORJA para este proyecto. Revisa los permisos en Configuración.' : 'Comprobando el permiso de ejecución de FORJA…')
                : csvPackage ? 'Marca la casilla para elegir tu CSV al pulsar «Probar paquete revisado». La prueba requiere una firma válida y tu aprobación.'
                : packageReview.receipt ? 'La prueba de archivo está deshabilitada para esta versión.' : 'Revisa un paquete para comprobar si puedes probarlo con un archivo de entrada.'}
            </p>
            <div className="acp-actions">
              <label>
                <input type="checkbox" checked={includeInput} aria-describedby="forge-input-help"
                  disabled={!isolatedProject || isolatedRunning || packageReview.busy || !csvPackage}
                  onChange={event => setInputConsent(event.target.checked ? chatProjectId : null)} />
                {' Usar un archivo de entrada'}
              </label>
              {packageReview.receipt && <button type="button" className="button primary"
                disabled={!canTestCsv} aria-describedby="forge-input-help"
                onClick={() => void runIsolatedPackage()}>{isolatedRunning ? 'Prueba en curso' : 'Probar paquete revisado'}</button>}
              {isolatedRunning && <button type="button" className="button" onClick={() => void cancelIsolatedPackage()}>Cancelar prueba</button>}
            </div>
            {isolatedOutput && isolatedOutput.projectId === isolatedProject?.id && <>
              <p>SHA-256 de la versión probada <code>{isolatedOutput.sha256}</code></p>
              {isolatedOutput.expected && <p role="status" aria-live={announce ? 'polite' : 'off'}>
                {isolatedOutput.stdout.replace(/\r\n/g, '\n') === isolatedOutput.expected.replace(/\r\n/g, '\n')
                  ? 'La salida coincide con el texto esperado.' : 'La salida difiere del texto esperado. Revisa el resultado antes de continuar.'}
              </p>}
              <pre aria-label="Salida de la prueba aislada" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{isolatedOutput.stdout || 'Sin salida'}</pre>
            </>}
          </section>
          {isolatedProject ? (
            <ForgeExternalPanel
              revision={verificationRevision}
              childProcessGranted={childProcessGranted}
              key={isolatedProject.id}
              projectId={isolatedProject.id}
              active={active && workbenchTab === 'external'}
              onBusy={setExternalBusy}
              onOpenPermissions={onOpenSettings ? () => onOpenSettings('privacy-security') : undefined}
            />
          ) : (
            <section className="forge-workbench" aria-labelledby="forge-external-title">
              <h2 id="forge-external-title" tabIndex={-1}>Revisar y activar</h2>
              <p className="acp-note">Selecciona un proyecto para revisar SheetJS CRC-32 1.2.0, probar el adaptador local y decidir si lo activas en ese proyecto.</p>
              <div className="acp-actions"><button className="button" type="button"
                onClick={() => document.getElementById('forge-isolated-project')?.focus()}>Elegir proyecto</button></div>
            </section>
          )}
      </div>

      {/* Flujos y cola se montan solo con FORJA visible: «Producción y calidad» usa los mismos identificadores. */}
      {active && (visited.workflows || workbenchTab==='workflows') && (
        <div key={isolatedProjectId} hidden={workbenchTab!=='workflows'}>
        <WorkflowStudioPanel mode="forge" active={active && workbenchTab === 'workflows'} initialProjectId={isolatedProjectId || undefined} />
        </div>
      )}
      {active && (visited.visual || workbenchTab==='visual-studio') && (
        <div className="forge-view" hidden={workbenchTab!=='visual-studio'}>
          <VisualStudioPanel active={active && workbenchTab === 'visual-studio'} initialProjectId={isolatedProjectId || undefined} />
          <QaQueuePanel key={isolatedProjectId} active={active && workbenchTab === 'visual-studio'} globalMode initialProjectId={isolatedProjectId || undefined} />
        </div>
      )}
      </div>

      {snapshot && snapshot.auditLog.length > 0 && (
        <section className="acp-entry" aria-labelledby="forge-audit-heading">
          <h3 id="forge-audit-heading">Bitácora de auditoría FORJA</h3>
          <div className="forge-audit-list">
            {[...snapshot.auditLog].reverse().slice(0, 15).map(entry => (
              <div key={entry.id} className="forge-audit-item">
                <span>
                  <strong>{entry.capabilityId}</strong> · {auditActionLabels[entry.action] ?? entry.action} ({actorLabels[entry.actor] ?? entry.actor}) · v{entry.version}
                </span>
                <span className="acp-note">{entry.detail}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      </div>
      </ForgeStudio>
    </section>
  );
}
