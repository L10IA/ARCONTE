import { navigateTabs } from './ui/tab-navigation.ts';
import { useCallback, useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react';
import type { ArconteHubProjectInfo } from '../../../../packages/contracts/src/arconte-hub.ts';
import { lienzoButtonVariants, type LienzoButtonVariant } from '../../../../packages/contracts/src/lienzo.ts';
import type {
  LienzoBlenderSceneRef,
  LienzoDocument,
  LienzoDocumentSummary,
  LienzoExportTarget,
  LienzoFrame,
  LienzoMode,
  LienzoNode,
  LienzoOperation,
} from '../../../../packages/contracts/src/lienzo.ts';
import type { VisualImageAsset } from '../../../../packages/contracts/src/visual-studio.ts';
import { LienzoInsertBar, lienzoButtonLabels } from './lienzo-insert-bar.tsx';
import { LienzoIcon, LienzoCover } from './lienzo-icons.tsx';
import { PrototypeWorkspace, type PrototypePractice } from './prototype-workspace.tsx';
import { ProductGuide } from './ui/product-guide.tsx';
import { StudioGoals } from './studio-goals.tsx';
import { practiceTopics } from './ui/product-catalog.ts';
import { lienzoSteps } from './lienzo-guide.ts';
import { wireframeOperations } from './prototype-wireframe.ts';
import { LienzoBoard } from './lienzo-board.tsx';
import { LienzoBlenderPanel } from './lienzo-blender-panel.tsx';
import { LienzoCodePanel } from './lienzo-code-panel.tsx';
import { LienzoConnectorsDrawer } from './lienzo-connectors-drawer.tsx';
import { LienzoVideoPanel } from './lienzo-video-panel.tsx';
import { VisualStudioPanel } from './visual-studio-panel.tsx';
import { ActionIcon, LienzoMark, LienzoWordmark } from './ui/icons.tsx';
import { DesktopStudio11 } from './lienzo-11/desktop-studio.tsx';
import type { GoTo11 } from './lienzo-11/free-studio.tsx';
import { writeLive } from './live-chat/live-drafts.ts';
import { LiveWorkspace } from './live-chat/live-chat.tsx';
import { AskAgents11 } from './lienzo-11/ask-agents.ts';
import type { Lienzo11Refusal } from '../../../../packages/contracts/src/lienzo-11.ts';
import { readStoredValue, writeStoredValue } from './ui/safe-storage.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import {
  createLienzoActionTurn,
  isLienzoRevisionConflict,
  isSameLienzoDocument,
  resolveLienzoNumberField,
  resolveLienzoTextField,
  type LienzoFieldOutcome,
} from './lienzo-ui-helpers.ts';
import './lienzo-workspace.css';

type NodeTemplate = Pick<LienzoNode, 'kind' | 'name' | 'width' | 'height' | 'text' | 'style' |
  'buttonVariant' | 'accessibleName' | 'imageRelativePath' | 'imageSha256'>;
type ShapeKind = Exclude<LienzoNode['kind'], 'button' | 'image'>;

type GeneratedImageIntent = {
  id: string;
  projectId: string;
  documentId: string;
  frameId: string | null;
};

const shapes: Record<ShapeKind, NodeTemplate> = {
  rect: { kind: 'rect', name: 'Rectángulo', width: 240, height: 120, style: { fill: '#2e2b27', stroke: '#d5c5a8', radius: 2 } },
  ellipse: { kind: 'ellipse', name: 'Elipse', width: 120, height: 90, style: { fill: '#2e2b27', stroke: '#e7ad58' } },
  line: { kind: 'line', name: 'Línea', width: 220, height: 16, style: { stroke: '#d5c5a8', strokeWidth: 2 } },
  arrow: { kind: 'arrow', name: 'Flecha', width: 220, height: 20, style: { stroke: '#e7ad58', strokeWidth: 2 } },
  text: { kind: 'text', name: 'Texto', width: 280, height: 48, text: 'Texto de muestra', style: { fontSize: 18 } },
};

const studioVersionKey = (projectId: string) => `arconte.lienzo.version.${projectId}`;
const teamKey = 'arconte.lienzo.team';

/** Alguien pide el diseño de un proyecto: un agente del chat en vivo, o la persona al seguir lo que hicieron. */
export interface DesignVisit { n: number; projectId: string; pages?: string[]; agent?: boolean; /** Con los agentes al lado y este texto ya escrito para ellos. */ team?: boolean; ask?: string }

function visualAssetName(asset: VisualImageAsset): string {
  const version = asset.versions.find(item => item.version === asset.currentVersion);
  if (version?.notes && ['Importación desde Maqueta de LIENZO', 'Render de Blender vía FORJA'].includes(version.provenance ?? '')) return version.notes;
  return asset.relativePath.split('/').at(-1) || 'Imagen';
}

function placeNode(frame: LienzoFrame | null, nodes: readonly LienzoNode[], width: number, height: number) {
  const gap = 10;
  const left = (frame?.x ?? 80) + Math.min(24, Math.max(0, (frame?.width ?? 1200) - width));
  const top = (frame?.y ?? 80) + Math.min(24, Math.max(0, (frame?.height ?? 1200) - height));
  const right = frame ? frame.x + frame.width - width : left + 1100;
  const bottom = frame ? frame.y + frame.height - height : Infinity;
  const rows = [...new Set([top, ...nodes.map(node => node.y + node.height + gap)])].filter(y => y >= top && y <= bottom).sort((a, b) => a - b);
  const sorted = [...nodes].sort((a, b) => a.x - b.x);
  for (const y of rows) {
    let x = left;
    for (const node of sorted) {
      if (node.y >= y + height + gap || node.y + node.height + gap <= y) continue;
      if (node.x >= x + width + gap) break;
      x = Math.max(x, node.x + node.width + gap);
    }
    if (x <= right) return { x, y };
  }
  return { x: left, y: top };
}

/**
 * Campo del inspector con borrador local. Mientras no se edita muestra el valor
 * del documento (así se ven los cambios de un agente o de «Deshacer»); al salir
 * del campo o pulsar Intro confirma solo un valor válido y distinto del vigente.
 */
function InspectorField<T extends string | number>({
  label, value, multiline = false, resolve, onCommit, onInvalid, type = 'text', maxLength, placeholder, required,
}: {
  label: string;
  value: string;
  multiline?: boolean;
  resolve: (raw: string, current: string) => LienzoFieldOutcome<T>;
  onCommit: (value: T) => Promise<boolean>;
  onInvalid?: (message: string) => void;
  type?: 'text' | 'number' | 'color';
  maxLength?: number;
  placeholder?: string;
  required?: boolean;
}) {
  // `null`: no hay edición en curso y se muestra el valor del documento.
  const [draft, setDraft] = useState<string | null>(null);
  // Texto ya enviado y todavía sin confirmar por el documento.
  const sent = useRef<string | null>(null);

  function finish(raw: string) {
    if (sent.current !== null && raw === sent.current) return;
    const outcome = resolve(raw, sent.current ?? value);
    if (outcome.kind !== 'commit') {
      // Vacío, no válido o sin cambios: vuelve a mostrarse el valor vigente.
      setDraft(null);
      if (outcome.kind === 'invalid' && outcome.message) onInvalid?.(outcome.message);
      return;
    }
    const shown = String(outcome.value);
    sent.current = shown;
    setDraft(shown);
    void onCommit(outcome.value).finally(() => {
      if (sent.current === shown) sent.current = null;
      // Si el usuario siguió escribiendo, su borrador se conserva.
      setDraft(current => (current === shown ? null : current));
    });
  }

  const shared = {
    value: draft ?? value,
    maxLength,
    placeholder,
    required,
    onBlur: () => { if (draft !== null) finish(draft); },
  };
  return (
    <label className="lienzo-field">
      {label}
      {multiline ? (
        <textarea rows={3} {...shared} onChange={event => setDraft(event.target.value)} />
      ) : (
        <input
          type={type}
          {...shared}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && draft !== null) {
              event.preventDefault();
              finish(draft);
            }
          }}
        />
      )}
    </label>
  );
}

const resolveRequiredText = (raw: string, current: string) => resolveLienzoTextField(raw, current, { required: true });
const resolveOptionalText = (raw: string, current: string) => resolveLienzoTextField(raw, current);
const resolveLiteralText = (raw: string, current: string) => resolveLienzoTextField(raw, current, { trim: false });
const resolveAccessibleName = (raw: string, current: string) => resolveLienzoTextField(raw, current, {
  required: true,
  requiredMessage: 'Un botón de solo ícono necesita un nombre accesible.',
});
const resolvePosition = (raw: string, current: string) => resolveLienzoNumberField(raw, current);
const resolveSize = (raw: string, current: string) => resolveLienzoNumberField(raw, current, 2);
const resolveFont = (raw: string, current: string) => resolveLienzoNumberField(raw, current, 8);

type LienzoWorkspaceProps = {
  active: boolean;
  visit?: DesignVisit;
  onOpenProjects?: () => void;
  /** Sigue la misma conversación en el chat. */
  onOpenChat?: (projectId: string) => void;
  renderChat?: (args: {
    doc: LienzoDocument;
    selectedNodeId: string | null;
    frameId: string | null;
    busy: boolean;
    apply: (operations: LienzoOperation[], revision: number) => Promise<void>;
  }) => ReactNode;
};

export function LienzoWorkspace({ active, visit, onOpenProjects, onOpenChat, renderChat }: LienzoWorkspaceProps) {
  const api = window.arconte.lienzo;
  const [projects, setProjects] = useState<ArconteHubProjectInfo[]>([]);
  const [listed, setListed] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [summaries, setSummaries] = useState<LienzoDocumentSummary[]>([]);
  const [doc, setDoc] = useState<LienzoDocument | null>(null);
  const [mode, setMode] = useState<LienzoMode>('canvas');
  const [canvasSubView, setCanvasSubView] = useState<'wireframe' | 'images' | 'prototype'>('wireframe');
  const [guided, setGuided] = useState(false);
  const [practice, setPractice] = useState<PrototypePractice>();
  const [targetFrameId, setTargetFrameId] = useState<string | null | undefined>();
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [showConnectors, setShowConnectors] = useState(false);
  const [blenderDocumentId, setBlenderDocumentId] = useState<string | null>(null);
  const [exportTarget, setExportTarget] = useState<LienzoExportTarget>('html-css');
  const [newDocName, setNewDocName] = useState('');
  const [assets, setAssets] = useState<VisualImageAsset[]>([]);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryAssetId, setGalleryAssetId] = useState('');
  const [retouchRegion, setRetouchRegion] = useState<'left' | 'right' | 'center'>('center');
  const [retouchFillHex, setRetouchFillHex] = useState('#e7ad58');
  const [retouchInstruction, setRetouchInstruction] = useState('');
  const generatedImageIntent = useRef<GeneratedImageIntent | null>(null);
  const generationIntentId = generatedImageIntent.current?.id;
  const prototypeActive = mode === 'canvas' && canvasSubView === 'prototype' && !!doc;
  const imageStudioActive = active && mode === 'canvas' && canvasSubView === 'images' && !!doc;
  const imageStudioActiveRef = useRef(imageStudioActive);
  imageStudioActiveRef.current = imageStudioActive;
  const actionTurnRef = useRef<ReturnType<typeof createLienzoActionTurn> | null>(null);
  const actionTurn = actionTurnRef.current ??= createLienzoActionTurn();
  const documentRequest = useRef(0);
  const creatingIn = useRef<string | null>(null);
  const galleryRequest = useRef(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const openDocument = useRef(doc);
  openDocument.current = doc;
  const targetFrame = targetFrameId === null
    ? null
    : doc?.frames.find(frame => frame.id === targetFrameId) ?? doc?.frames[0] ?? null;

  // LIENZO 1.1 es el estudio de todos los proyectos. Lo hecho en 1.0 sigue en 1.0, y quien lo elige en un proyecto se queda ahí.
  const [chosen, setChosen] = useState<Record<string, '1.0' | '1.1'>>({});
  const isClassic = (id: string) => (chosen[id] ?? readStoredValue(studioVersionKey(id))) === '1.0';
  const studio11 = !isClassic(projectId);
  const leaveStudio11 = useRef<(() => Promise<boolean>) | undefined>(undefined);
  const [leaving, setLeaving] = useState(false);
  const [goTo, setGoTo] = useState<GoTo11>();
  const [team, setTeam] = useState(() => readStoredValue(teamKey) === 'open');
  const [teamToolbar, setTeamToolbar] = useState<HTMLDivElement | null>(null);
  // En una ventana estrecha solo cabe uno de los dos: el diseño o el equipo.
  const [front, setFront] = useState<'design' | 'team'>('team');
  const [teamWaits, setTeamWaits] = useState(false);
  const showDesign = useCallback((pages: string[]) => { setFront('design'); setGoTo({ pages, done: () => setGoTo(undefined) }); }, []);

  function showTeam(open: boolean) {
    writeStoredValue(teamKey, open ? 'open' : 'closed');
    setTeam(open);
    setFront('team');
  }
  /** Deja escrito en el panel de los agentes sobre qué se les quiere pedir algo. */
  const askAgents = useCallback((about: string) => {
    writeLive(projectId, about);
    showTeam(true);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const field = document.querySelector<HTMLTextAreaElement>('.lienzo-team textarea');
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    }));
  }, [projectId]);

  /** Protege los últimos cambios de 1.1 antes de cambiar de proyecto o volver a 1.0. `false` si no se pudo. */
  async function afterStudio11(next: () => void): Promise<boolean> {
    if (leaving) return false;
    setLeaving(true);
    try { if (await leaveStudio11.current?.() === false) return false; } finally { setLeaving(false); }
    next();
    return true;
  }

  function chooseStudio(version: '1.0' | '1.1', id = projectId) {
    writeStoredValue(studioVersionKey(id), version);
    setChosen(all => ({ ...all, [id]: version }));
  }

  function openProject(id: string) {
    generatedImageIntent.current = null;
    documentRequest.current++;
    creatingIn.current = null;
    setNewDocName('');
    setNotice('');
    setError('');
    setCanvasSubView('wireframe');
    setProjectId(id);
    setDoc(null);
    setSummaries([]);
    setTargetFrameId(undefined);
    setSelectedNodeId(null);
    setGalleryOpen(false);
  }

  const attended = useRef(0);
  useEffect(() => {
    if (!visit || attended.current === visit.n || !projects.some(project => project.id === visit.projectId)) return;
    attended.current = visit.n;
    const { projectId: next, pages, agent, team: beside, ask } = visit;
    const refuse = (reason: Lienzo11Refusal) => { if (agent) void window.arconte.lienzo11.refuse(next, reason).catch(() => {}); };
    // Un agente no cambia lo que la persona tiene delante ni la versión que eligió.
    if (agent && isClassic(next)) return refuse('classic');
    if (agent && next !== projectId && active) return refuse('other');
    const arrive = () => {
      if (isClassic(next)) chooseStudio('1.1', next);
      if (next !== projectId) openProject(next);
      if (pages) showDesign(pages);
      if (beside) { writeLive(next, ask ?? ''); showTeam(true); }
    };
    if (next === projectId) arrive();
    else void afterStudio11(arrive).then(done => { if (!done) refuse('unsaved'); });
  }, [visit, projects]);

  useEffect(() => {
    if (!imageStudioActive) {
      generatedImageIntent.current = null;
      return;
    }
    // Salir, cambiar de documento/proyecto o desmontar revoca la inserción pendiente.
    return () => { generatedImageIntent.current = null; };
  }, [imageStudioActive, projectId, doc?.id]);

  useEffect(() => {
    if (!active || !projectId) return;
    const request = ++galleryRequest.current;
    void window.arconte.visualStudio.getSnapshot(projectId).then(snapshot => {
      if (request === galleryRequest.current) setAssets(snapshot.assets.filter(asset => asset.projectId === projectId));
    }).catch(() => {
      if (request === galleryRequest.current && galleryOpen) setError('No se pudo abrir la galería del proyecto.');
    });
    return () => { galleryRequest.current++; };
  }, [active, galleryOpen, projectId]);

  function rememberAsset(asset: VisualImageAsset) {
    galleryRequest.current++;
    setAssets(items => [...items.filter(item => item.id !== asset.id), asset]);
  }

  useEffect(() => {
    if (!active && !visit) return;
    let cancelled = false;
    void window.arconte.acp.snapshot().then(snap => {
      if (cancelled) return;
      const list: ArconteHubProjectInfo[] = snap.projects.map(p => ({
        id: p.id,
        name: p.name,
        root: p.root,
      }));
      setProjects(list);
      setProjectId(cur => [cur, visit?.projectId, list[0]?.id].find(id => list.some(p => p.id === id)) ?? '');
    }).catch(cause => {
      if (!cancelled) setError(stripIpcErrorPrefix(cause, 'No se pudieron cargar los proyectos de LIENZO.'));
    }).finally(() => { if (!cancelled) setListed(true); });
    return () => { cancelled = true; };
  }, [active, visit]);

  const loadDocuments = useCallback(async (pid: string) => {
    const request = ++documentRequest.current;
    if (!pid) {
      setSummaries([]);
      setDoc(null);
      return;
    }
    try {
      const list = await api.listDocuments(pid);
      if (request !== documentRequest.current) return;
      setSummaries(list);
      if (list.length > 0 && creatingIn.current !== pid) {
        const previous = openDocument.current;
        const target = list.find(item => previous?.projectId === pid && item.id === previous.id) ?? list[0]!;
        const current = await api.getDocument({ projectId: pid, documentId: target.id });
        if (request !== documentRequest.current) return;
        setDoc(current);
      } else {
        setDoc(null);
      }
      setError('');
    } catch (cause) {
      if (request !== documentRequest.current) return;
      setError(stripIpcErrorPrefix(cause, 'No se pudieron cargar los documentos de LIENZO.'));
    }
  }, [api]);

  useEffect(() => {
    if (!active) return;
    if (openDocument.current && openDocument.current.projectId !== projectId) {
      setDoc(null);
      setSummaries([]);
      setSelectedNodeId(null);
      setTargetFrameId(undefined);
    }
    void loadDocuments(projectId);
    return () => { documentRequest.current++; };
  }, [active, projectId, loadDocuments]);

  // Avisos en vivo: cuando otro actor (agente o deshacer) avanza el documento
  // abierto, se vuelve a leer completo por la vía normal (getDocument).
  const activeDocProjectId = doc?.projectId;
  const activeDocId = doc?.id;
  const activeDocRevision = doc?.revision;
  useEffect(() => {
    if (!active || !activeDocProjectId || !activeDocId || activeDocRevision === undefined) return;
    let cancelled = false;
    const unsubscribe = api.onChanged(event => {
      if (event.projectId !== activeDocProjectId || event.documentId !== activeDocId) return;
      if (event.kind === 'deleted' || event.kind === 'conflict') return;
      if (event.revision <= activeDocRevision) return;
      void api
        .getDocument({ projectId: activeDocProjectId, documentId: activeDocId })
        .then(next => {
          if (!cancelled) setDoc(cur => (cur && cur.id === next.id && next.revision > cur.revision ? next : cur));
        })
        .catch(cause => {
          if (!cancelled) setError(stripIpcErrorPrefix(cause, 'No se pudo actualizar el documento abierto.'));
        });
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [active, api, activeDocProjectId, activeDocId, activeDocRevision]);

  /**
   * Ejecuta una acción sobre el documento y resuelve `true` si se aplicó.
   * Por defecto se descarta si hay otra en curso; con `queued` espera su turno
   * (así no se pierden las ediciones del inspector al pasar de un campo a otro).
   */
  async function runDocAction(work: () => Promise<void>, options: { queued?: boolean } = {}): Promise<boolean> {
    let applied = false;
    const guarded = async (waited: boolean) => {
      setBusy(true);
      // Una acción que esperó su turno no borra el error de la anterior.
      if (!waited) {
        setError('');
        setNotice('');
      }
      try {
        await work();
        applied = true;
      } catch (cause) {
        setError(stripIpcErrorPrefix(cause, 'No se pudo aplicar la operación en LIENZO.'));
      } finally {
        setBusy(false);
      }
    };
    await (options.queued ? actionTurn.runQueued(guarded) : actionTurn.run(guarded));
    return applied;
  }

  /**
   * Ediciones de video: van con la revisión que el panel tiene a la vista. Si otro
   * actor (un agente por MCP en vivo) cambió el documento, la edición no se aplica
   * sobre una línea de tiempo vieja: se carga la versión actual y se pide repetirla.
   */
  async function applyVideoOperations(current: LienzoDocument, operations: LienzoOperation[]): Promise<boolean> {
    return runDocAction(async () => {
      try {
        const next = await api.applyOperations({
          projectId: current.projectId,
          documentId: current.id,
          actor: 'user',
          expectedRevision: current.revision,
          operations,
        });
        setDoc(next);
      } catch (cause) {
        if (!isLienzoRevisionConflict(cause)) throw cause;
        const fresh = await api.getDocument({ projectId: current.projectId, documentId: current.id });
        setDoc(latest => (latest && latest.id === fresh.id && fresh.revision >= latest.revision ? fresh : latest));
        throw new Error('El documento cambió mientras editabas. Se cargó la versión actual: revisa la línea de tiempo y repite la edición.');
      }
    });
  }

  async function handleCreateDocument(event: FormEvent) {
    event.preventDefault();
    if (!projectId) return;
    const title = newDocName.trim() || 'Maqueta principal';
    await runDocAction(async () => {
      const request = ++documentRequest.current;
      const created = await api.createDocument({ projectId, name: title });
      if (request !== documentRequest.current) return;
      creatingIn.current = null;
      setDoc(created);
      setNewDocName('');
      setSelectedNodeId(null);
      setTargetFrameId(undefined);
      const list = await api.listDocuments(projectId);
      if (request !== documentRequest.current) return;
      setSummaries(list);
      setNotice(`Documento «${created.name}» creado.`);
    });
  }

  function insertWireframe(kind: 'login' | 'dashboard') {
    if (!doc) return;
    void runDocAction(async () => {
      const next = await api.applyOperations({ projectId: doc.projectId, documentId: doc.id, expectedRevision: doc.revision,
        actor: 'user', operations: wireframeOperations(doc, kind) });
      acceptUpdate(next);
      const added = next.frames.find(item => !doc.frames.some(prev => prev.id === item.id));
      setSelectedNodeId(null);
      setTargetFrameId(added?.id);
      setNotice('Maqueta añadida. Ajusta sus capas o abre Prototipo para convertirla.');
    });
  }

  async function handleAddFrame(frame: Pick<LienzoFrame, 'name' | 'width' | 'height'>) {
    if (!doc) return;
    const x = Math.max(80, ...doc.frames.map(item => item.x + item.width + 64));
    const id = `frame-${crypto.randomUUID()}`;
    await runDocAction(async () => {
      const next = await api.applyOperations({
        projectId: doc.projectId,
        documentId: doc.id,
        expectedRevision: doc.revision,
        operations: [
          {
            type: 'add-frame',
            frame: {
              ...frame,
              id,
              x,
              y: 80,
              background: '#262421',
              gridColumns: 12,
            },
          },
        ],
      });
      setDoc(next);
      setTargetFrameId(id);
      setSelectedNodeId(null);
      setNotice(`Marco ${frame.name} añadido.`);
    });
  }

  async function insertNode(current: LienzoDocument, template: NodeTemplate, destinationFrameId = targetFrame?.id ?? null) {
    const frame = current.frames.find(item => item.id === destinationFrameId) ?? null;
    if (destinationFrameId !== null && !frame) throw new Error('El marco de destino ya no existe. Selecciona otro para insertar el elemento.');
    const frameId = frame?.id ?? null;
    const nodes = current.nodes.filter(node => node.frameId === frameId && !node.hidden);
    const scale = frame ? Math.min(1, frame.width / template.width, frame.height / template.height) : 1;
    const width = Math.max(2, Math.floor(template.width * scale));
    const height = Math.max(2, Math.floor(template.height * scale));
    const { x, y } = placeNode(frame, nodes, width, height);
    const id = `node-${crypto.randomUUID()}`;
    const next = await api.applyOperations({
      projectId: current.projectId,
      documentId: current.id,
      expectedRevision: current.revision,
      operations: [{ type: 'add-node', node: { ...template, id, frameId, x, y, width, height } }],
    });
    setDoc(latest => latest?.id === next.id && latest.revision <= next.revision ? next : latest);
    setSelectedNodeId(id);
    setNotice(`${template.name} se añadió a Maqueta.`);
  }

  function addTemplate(template: NodeTemplate) {
    if (doc) void runDocAction(() => insertNode(doc, template));
  }

  function addButton(variant: LienzoButtonVariant) {
    addTemplate({
      kind: 'button',
      name: `Botón ${lienzoButtonLabels[variant].toLowerCase()}`,
      width: variant === 'icon-only' ? 44 : 144,
      height: 42,
      text: variant === 'icon-only' ? '↗' : 'Acción',
      buttonVariant: variant,
      ...(variant === 'icon-only' ? { accessibleName: 'Abrir' } : {}),
    });
  }

  async function insertImage(current: LienzoDocument, asset: VisualImageAsset, name: string, frameId = targetFrame?.id ?? null) {
    if (asset.projectId !== current.projectId) throw new Error('La imagen pertenece a otro proyecto.');
    const scale = Math.min(1, 320 / asset.width, 220 / asset.height);
    rememberAsset(asset);
    await insertNode(current, {
      kind: 'image',
      name: name.slice(0, 120),
      width: Math.max(2, Math.round(asset.width * scale)),
      height: Math.max(2, Math.round(asset.height * scale)),
      imageRelativePath: asset.relativePath,
      imageSha256: asset.currentSha256,
    }, frameId);
    generatedImageIntent.current = null;
    setCanvasSubView('wireframe');
    setGalleryOpen(false);
  }

  function pickImage() {
    if (!doc) return;
    void runDocAction(async () => {
      const picked = await api.pickImage(doc.projectId);
      if (!picked) return;
      const current = await api.getDocument({ projectId: doc.projectId, documentId: doc.id });
      await insertImage(current, picked.asset, picked.name);
    });
  }

  async function importBlenderFrame(input: LienzoBlenderSceneRef & { frameId: string }) {
    if (!doc || doc.projectId !== input.projectId) return;
    const destinationFrameId = targetFrame?.id ?? null;
    await runDocAction(async () => {
      const { asset, name } = await api.importBlenderFrame(input);
      const current = await api.getDocument({ projectId: doc.projectId, documentId: doc.id });
      if (openDocument.current?.id !== doc.id || openDocument.current.projectId !== doc.projectId) {
        setNotice('El fotograma de Blender quedó en la galería del proyecto donde lo renderizaste.');
        return;
      }
      await insertImage(current, asset, name, destinationFrameId);
    });
  }

  function showBlender() {
    if (!doc) return;
    generatedImageIntent.current = null;
    setShowConnectors(false);
    setGalleryOpen(false);
    setMode('canvas');
    setCanvasSubView('wireframe');
    setBlenderDocumentId(doc.id);
  }

  function insertGalleryImage(asset: VisualImageAsset) {
    if (!doc || openDocument.current?.id !== doc.id) return;
    if (actionTurn.busy) {
      setNotice('La imagen está en la galería. Puedes insertarla cuando termine la acción en curso.');
      return;
    }
    void runDocAction(async () => {
      const current = await api.getDocument({ projectId: doc.projectId, documentId: doc.id });
      if (openDocument.current?.id !== doc.id) return;
      await insertImage(current, asset, visualAssetName(asset));
    });
  }

  function generatedIntentIsCurrent(intent: GeneratedImageIntent) {
    return generatedImageIntent.current?.id === intent.id && imageStudioActiveRef.current
      && openDocument.current?.projectId === intent.projectId && openDocument.current.id === intent.documentId;
  }

  function keepGeneratedInGallery(asset: VisualImageAsset) {
    if (openDocument.current?.projectId === asset.projectId) rememberAsset(asset);
    setNotice('La imagen quedó en la galería de su proyecto. No se insertó porque la vista o el destino cambiaron. Puedes añadirla desde Maqueta.');
  }

  function insertGeneratedImage(asset: VisualImageAsset, intentId: string | undefined, viewIsCurrent: boolean) {
    if (intentId === undefined) {
      // El estudio se abrió desde su propia pestaña: nadie pidió insertar en Maqueta.
      if (openDocument.current?.projectId === asset.projectId) rememberAsset(asset);
      setNotice('La imagen quedó guardada en la galería de su proyecto.');
      return;
    }
    const intent = generatedImageIntent.current;
    if (!viewIsCurrent || !intent || intent.id !== intentId || asset.projectId !== intent.projectId || !generatedIntentIsCurrent(intent)) {
      keepGeneratedInGallery(asset);
      return;
    }
    if (actionTurn.busy) {
      generatedImageIntent.current = null;
      rememberAsset(asset);
      setNotice('La imagen está en la galería. Puedes insertarla cuando termine la acción en curso.');
      return;
    }
    void runDocAction(async () => {
      const current = await api.getDocument({ projectId: intent.projectId, documentId: intent.documentId });
      if (!generatedIntentIsCurrent(intent) || current.id !== intent.documentId || current.projectId !== intent.projectId
        || (intent.frameId !== null && !current.frames.some(frame => frame.id === intent.frameId))) {
        if (generatedImageIntent.current?.id === intent.id) generatedImageIntent.current = null;
        keepGeneratedInGallery(asset);
        return;
      }
      generatedImageIntent.current = null;
      await insertImage(current, asset, visualAssetName(asset), intent.frameId);
    });
  }

  /**
   * Aplica un cambio del inspector al nodo seleccionado. Captura documento y
   * nodo al confirmar y espera su turno si hay otra acción en curso.
   */
  function handleUpdateSelectedNode(patch: Partial<Omit<LienzoNode, 'id' | 'kind'>>): Promise<boolean> {
    if (!doc || !selectedNodeId) return Promise.resolve(false);
    const target = { projectId: doc.projectId, id: doc.id };
    const nodeId = selectedNodeId;
    return runDocAction(async () => {
      const next = await api.applyOperations({
        projectId: target.projectId,
        documentId: target.id,
        actor: 'user',
        operations: [{ type: 'update-node', nodeId, patch }],
      });
      setDoc(current => (isSameLienzoDocument(current, next) && current!.revision <= next.revision ? next : current));
    }, { queued: true });
  }

  async function handleDeleteSelectedNode() {
    if (!doc || !selectedNodeId) return;
    await runDocAction(async () => {
      const next = await api.applyOperations({
        projectId: doc.projectId,
        documentId: doc.id,
        actor: 'user',
        operations: [{ type: 'delete-node', nodeId: selectedNodeId }],
      });
      setDoc(next);
      setSelectedNodeId(null);
    });
  }

  const selectedNode = doc?.nodes.find(n => n.id === selectedNodeId && !n.hidden) ?? null;
  const selectedKind = selectedNode?.kind;
  const inspectorTitle = selectedKind === 'image' ? 'Imagen'
    : selectedKind === 'button' ? 'Botón'
      : selectedKind ? shapes[selectedKind].name : null;
  function acceptUpdate(next: LienzoDocument) {
    setDoc(current => (isSameLienzoDocument(current, next) && current!.revision <= next.revision ? next : current));
  }

  function moveNode(nodeId: string, x: number, y: number, revision: number) {
    if (!doc) return Promise.resolve(false);
    return runDocAction(async () => {
      acceptUpdate(await api.applyOperations({
        projectId: doc.projectId, documentId: doc.id, expectedRevision: revision, actor: 'user',
        operations: [{ type: 'update-node', nodeId, patch: { x, y } }],
      }));
    });
  }

  async function handleRetouchSelectedImage() {
    if (!doc || !selectedNode || selectedNode.kind !== 'image' || !selectedNode.imageRelativePath) return;
    if (!retouchInstruction.trim()) {
      setError('Escribe una instrucción breve para registrar el retoque localizado.');
      return;
    }
    await runDocAction(async () => {
      const width = Math.max(1, Math.round(selectedNode.width));
      const height = Math.max(1, Math.round(selectedNode.height));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No se pudo crear el lienzo de máscara.');
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#ffffff';
      if (retouchRegion === 'left') ctx.fillRect(0, 0, Math.max(1, Math.floor(width / 2)), height);
      else if (retouchRegion === 'right') ctx.fillRect(Math.floor(width / 2), 0, Math.max(1, width - Math.floor(width / 2)), height);
      else ctx.fillRect(Math.floor(width * 0.25), Math.floor(height * 0.25), Math.max(1, Math.floor(width * 0.5)), Math.max(1, Math.floor(height * 0.5)));
      const maskPngBase64 = canvas.toDataURL('image/png');
      const result = await api.retouchImageNode({
        projectId: doc.projectId,
        documentId: doc.id,
        nodeId: selectedNode.id,
        maskPngBase64,
        fillHex: retouchFillHex,
        instruction: retouchInstruction.trim(),
      });
      setDoc(result.document);
      setRetouchInstruction('');
      setNotice(`Retoque aplicado. Pulsa «Deshacer» para revertirlo. Huella SHA ${result.patchSha256.slice(0, 8)}.`);
    });
  }

  function prepareDocument() {
    if (!projectId || busy) return;
    documentRequest.current++;
    creatingIn.current = projectId;
    generatedImageIntent.current = null;
    setMode('canvas');
    setCanvasSubView('wireframe');
    setDoc(null);
    setSelectedNodeId(null);
    setTargetFrameId(undefined);
    setGalleryOpen(false);
    setNotice('');
    setError('');
    requestAnimationFrame(() => document.getElementById('lienzo-new-name')?.focus());
  }

  function showCanvas(view: 'wireframe' | 'prototype') {
    generatedImageIntent.current = null;
    setMode('canvas');
    setNotice('');
    setCanvasSubView(view);
  }

  function switchDocument(nextId: string) {
    if (!projectId || busy) return;
    if (!nextId) return prepareDocument();
    generatedImageIntent.current = null;
    documentRequest.current++;
    setNotice('');
    setError('');
    setGalleryOpen(false);
    void runDocAction(async () => {
      const request = documentRequest.current;
      const next = await api.getDocument({ projectId, documentId: nextId });
      if (request !== documentRequest.current) return;
      creatingIn.current = null;
      setDoc(next);
      setSelectedNodeId(null);
      setTargetFrameId(undefined);
      setGalleryOpen(false);
    });
  }

  function chooseView(next: LienzoMode, view: typeof canvasSubView = 'wireframe') {
    generatedImageIntent.current = null;
    setNotice('');
    setMode(next);
    setCanvasSubView(view);
    requestAnimationFrame(() => {
      const start = !doc && document.getElementById('lienzo-new-name');
      const destination = start || (!projectId && document.querySelector<HTMLElement>('.lienzo-starter button'))
        || (next === 'canvas' && document.querySelector<HTMLElement>('.lienzo-subviews [aria-pressed=true]'))
        || document.getElementById('lienzo-mode-' + next);
      destination?.focus();
    });
  }
  const recentDocuments = summaries.filter(item => item.projectId === projectId && item.id !== doc?.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3);

  const steps = lienzoSteps({
    projectId, doc, frameId: targetFrame?.id, busy, inPrototype: prototypeActive, practice,
    openProjects: onOpenProjects,
    newDocument: () => {
      prepareDocument();
      const base = 'Práctica de acceso';
      let label = base;
      for (let i = 2; summaries.some(item => item.name === label); i++) label = base + ' ' + i;
      setNewDocName(value => value.trim() ? value : label);
    },
    addLogin: () => { showCanvas('wireframe'); insertWireframe('login'); },
    selectTitle: id => {
      showCanvas('wireframe');
      setSelectedNodeId(id);
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.lienzo-inspector textarea')?.focus());
    },
    openPrototype: () => showCanvas('prototype'),
  });

  const project = projects.find(item => item.id === projectId);
  if (studio11) return (
    <section className="lienzo-shell is-studio-11" data-testid="lienzo-workspace" aria-label="LIENZO · Estudio creativo">
      <header className="lienzo-header">
        <div className="lienzo-topbar">
          <div className="lienzo-topbar-group">
            <div className="lienzo-brand" translate="no">
              <LienzoMark size={20} />
              <LienzoWordmark width={68} height={13} />
            </div>
            <select aria-label="Proyecto de LIENZO" value={projectId} disabled={leaving || !projects.length}
              onChange={event => { const next = event.target.value; void afterStudio11(() => openProject(next)); }}>
              {listed && projects.length === 0 && <option value="">Sin proyectos registrados</option>}
              {projects.map(p => <option key={p.id} value={p.id}>
                {p.name}{projects.some(other => other.id !== p.id && other.name.toLowerCase() === p.name.toLowerCase()) ? ` · ${p.root}` : ''}
              </option>)}
            </select>
          </div>
          <div className="lienzo-topbar-group">
            {project && team && <div className="lc-segment lienzo-front" role="group" aria-label="Qué se ve">
              <button type="button" aria-pressed={front === 'design'} onClick={() => setFront('design')}>Diseño</button>
              <button type="button" aria-pressed={front === 'team'} onClick={() => setFront('team')}>Agentes{teamWaits && <i role="img" aria-label="Espera tu respuesta" title="Espera tu respuesta" />}</button>
            </div>}
            {project && <button type="button" className="lienzo-action" data-testid="lienzo-live" aria-pressed={team}
              onClick={() => showTeam(!team)}><ActionIcon name="chat" />Trabajar con agentes</button>}
            {project && team && onOpenChat && <button type="button" className="lienzo-action" data-testid="lienzo-to-chat" title="La misma conversación, a toda la ventana"
              onClick={() => onOpenChat(projectId)}>Abrir en el chat</button>}
            <button type="button" className="lienzo-action" data-testid="lienzo-version" disabled={leaving}
              title="Maquetas, prototipos, galería y video de la versión anterior. LIENZO 1.1 te espera donde lo dejes."
              onClick={() => void afterStudio11(() => chooseStudio('1.0'))}>{!summaries.length ? 'LIENZO 1.0' : summaries.length === 1 ? 'LIENZO 1.0, un documento' : `LIENZO 1.0, ${summaries.length} documentos`}</button>
          </div>
        </div>
      </header>
      {error && <p className="status-banner is-error" role="alert">{error}</p>}
      {project ? <div className="lienzo-room" data-team={team ? front : undefined}>
        <AskAgents11 value={askAgents}><DesktopStudio11 key={projectId} projectId={projectId} leave={leaveStudio11} goTo={goTo} /></AskAgents11>
        {team && <aside className="direct-workspace lienzo-team" aria-label="Agentes de este diseño">
          <div className="lc-tools" ref={setTeamToolbar} />
          <LiveWorkspace key={projectId} project={project} active={active} toolbar={teamToolbar} inStudio showDesign={showDesign} waits={setTeamWaits} />
        </aside>}
      </div> : listed ? <div className="lienzo-starter">
        <div className="lienzo-start-content">
          <h2>Elige dónde guardar tus diseños</h2>
          <p>Cada diseño pertenece a la carpeta de un proyecto. Registra una en Proyectos y vuelve para empezar.</p>
          {onOpenProjects && <button type="button" className="button primary" onClick={onOpenProjects}>Ir a Proyectos</button>}
        </div>
        <LienzoCover />
      </div> : <p className="lienzo-notice" role="status">Abriendo LIENZO…</p>}
    </section>
  );

  return (
    <section className="lienzo-shell" data-testid="lienzo-workspace" aria-label="LIENZO · Estudio creativo">
      <header className="lienzo-header">
        <div className="lienzo-topbar">
          <div className="lienzo-topbar-group">
            <div className="lienzo-brand" translate="no">
              <LienzoMark size={20} />
              <LienzoWordmark width={68} height={13} />
            </div>

            <select
              aria-label="Proyecto de LIENZO"
              value={projectId}
              disabled={busy}
              onChange={event => openProject(event.target.value)}
            >
              {projects.length === 0 && <option value="">Sin proyectos registrados</option>}
              {projects.map(p => <option key={p.id} value={p.id}>
                {p.name}{projects.some(other => other.id !== p.id && other.name.toLowerCase() === p.name.toLowerCase()) ? ` · ${p.root}` : ''}
              </option>)}
            </select>

            {summaries.length > 0 && (
              <select
                aria-label="Documento de LIENZO"
                value={doc?.id ?? ''}
                disabled={busy}
                onChange={event => switchDocument(event.target.value)}
              >
                <option value="">Nuevo documento…</option>
                {summaries.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="lienzo-topbar-group">
            <button
              type="button"
              hidden={prototypeActive} className="lienzo-action" aria-label="Deshacer" title="Deshacer"
              disabled={!doc?.canUndo || busy}
              onClick={() => doc && void runDocAction(async () => setDoc(await api.undo({ projectId: doc.projectId, documentId: doc.id })))}
            >
              <LienzoIcon name="undo" />
            </button>
            <button
              type="button"
              hidden={prototypeActive} className="lienzo-action" aria-label="Rehacer" title="Rehacer"
              disabled={!doc?.canRedo || busy}
              onClick={() => doc && void runDocAction(async () => setDoc(await api.redo({ projectId: doc.projectId, documentId: doc.id })))}
            >
              <LienzoIcon name="redo" />
            </button>
            <button
              type="button"
              className="lienzo-action" title="Conectores" aria-label="Conectores"
              aria-expanded={showConnectors}
              onClick={() => setShowConnectors(prev => !prev)}
            >
              <LienzoIcon name="connectors" /><span>Conectores</span>
            </button>
            {projectId && <button type="button" className="lienzo-action" data-testid="lienzo-live" disabled={busy}
              title="Tus agentes diseñan en LIENZO 1.1. Este documento se queda aquí."
              onClick={() => { chooseStudio('1.1'); showTeam(true); }}><ActionIcon name="chat" />Trabajar con agentes</button>}
            <button type="button" className="lienzo-action" data-testid="lienzo-version" disabled={busy}
              title="El estudio actual, donde también trabajan tus agentes. Este documento se queda aquí."
              onClick={() => chooseStudio('1.1')}>Volver a LIENZO 1.1</button>
          </div>
        </div>
        <div className="lienzo-modes">
          <div className="lienzo-mode-switch" role="tablist" onKeyDown={navigateTabs} aria-label="Modos de LIENZO">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'canvas'} id="lienzo-mode-canvas"
              tabIndex={mode === 'canvas' ? 0 : -1} aria-controls="lienzo-mode-panel"
              className={`lienzo-mode-btn${mode === 'canvas' ? ' is-active' : ''}`}
              onClick={() => { setNotice(''); setMode('canvas'); }}
            >
              <LienzoIcon name="canvas" />Lienzo
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'code'} id="lienzo-mode-code"
              tabIndex={mode === 'code' ? 0 : -1} aria-controls="lienzo-mode-panel"
              className={`lienzo-mode-btn${mode === 'code' ? ' is-active' : ''}`}
              onClick={() => { generatedImageIntent.current = null; setNotice(''); setMode('code'); }}
            >
              <LienzoIcon name="code" />{prototypeActive ? 'Código de maqueta' : 'Código y vista previa de maqueta'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'video'} id="lienzo-mode-video"
              tabIndex={mode === 'video' ? 0 : -1} aria-controls="lienzo-mode-panel"
              className={`lienzo-mode-btn${mode === 'video' ? ' is-active' : ''}`}
              onClick={() => { generatedImageIntent.current = null; setNotice(''); setMode('video'); }}
            >
              <LienzoIcon name="video" />Video
            </button>
          </div>
          {doc && mode === 'canvas' && (
              <div className="lienzo-subviews" role="group" aria-label="Vistas del lienzo">
                <button
                  type="button"
                  aria-pressed={canvasSubView === 'wireframe'}
                  className="lienzo-action"
                  onClick={() => { generatedImageIntent.current = null; setNotice(''); setCanvasSubView('wireframe'); }}
                >
                  Maqueta
                </button>
                <button type="button" className="lienzo-action" data-testid="lienzo-prototype" aria-pressed={prototypeActive}
                  onClick={() => { setNotice(''); setCanvasSubView('prototype'); }}>Prototipo</button>
                <button
                  type="button"
                  aria-pressed={canvasSubView === 'images'}
                  className="lienzo-action"
                  onClick={() => { generatedImageIntent.current = null; setNotice(''); setCanvasSubView('images'); }}
                >
                  Imágenes y galería
                </button>
              </div>
          )}
        </div>
      </header>

      <ProductGuide product="lienzo" onOpenChange={setGuided} active={active} context={projectId} steps={steps} />
      {!prototypeActive && <StudioGoals product="lienzo" active={active} guided={guided} busy={busy}
        current={doc?.name ?? 'Nuevo documento'} initial={!doc && !newDocName && mode === 'canvas'}
        intro={doc ? 'Elige una vista para trabajar sobre el documento abierto.' : projectId
          ? 'Elige una vista y pon nombre al documento. Solo se guardará al pulsar «Crear documento».'
          : 'Elige qué quieres diseñar y registra una carpeta en Proyectos para guardar tu trabajo.'}
        actions={[
          { id: 'wireframe', icon: 'rename', label: 'Diseñar una maqueta', hint: 'Empieza con una pantalla de acceso. En Insertar maqueta elige Acceso.', run: () => chooseView('canvas') },
          { id: 'prototype', icon: 'play', label: 'Conectar pantallas', hint: 'En Prototipo aplica tu marca y enlaza un acceso con un panel.', run: () => chooseView('canvas', 'prototype') },
          { id: 'images', icon: 'panel', label: 'Explorar la galería', hint: 'Encuentra una imagen del proyecto para añadirla al diseño.', run: () => chooseView('canvas', 'images') },
          { id: 'video', icon: 'list', label: 'Editar un video', hint: 'Añade clips a una pista y ajusta sus tiempos.', run: () => chooseView('video') },
          { id: 'code', icon: 'open', label: 'Ver el código de la maqueta', hint: 'Compara el diseño con la vista previa de su código.', run: () => chooseView('code') },
        ]}
        recent={[
          ...(doc ? [{ id: 'resume', icon: 'undo' as const, label: doc.name, hint: 'Continuar en la vista actual.', run: () => chooseView(mode, canvasSubView) }] : []),
          ...recentDocuments.map(item => ({
            id: 'doc-' + item.id, icon: 'history' as const, label: item.name, hint: 'Modificado el ' + new Date(item.updatedAt).toLocaleDateString('es-MX'),
            run: () => { switchDocument(item.id); requestAnimationFrame(() => document.querySelector<HTMLElement>('.lienzo-header select[aria-label="Documento de LIENZO"]')?.focus()); },
          })),
          ...(doc ? [{ id: 'new', icon: 'plus' as const, label: 'Otro documento', hint: 'Preparar una maqueta en este proyecto.', run: prepareDocument }] : []),
        ]} />}
      <div className="lienzo-desk">
      {!prototypeActive && ((doc && renderChat) || notice) && (
        <div className="lienzo-activity">
          {doc && renderChat?.({
            doc, selectedNodeId: selectedNode?.id ?? null, frameId: targetFrame?.id ?? null, busy,
            apply: async (operations, revision) => {
              if (!isSameLienzoDocument(openDocument.current, doc) || openDocument.current?.revision !== revision) {
                throw new Error('La maqueta cambió. Revisa el documento y vuelve a pedir los cambios.');
              }
              let failure: unknown;
              const applied = await runDocAction(async () => {
                try {
                  const next = await api.applyOperations({
                    projectId: doc.projectId, documentId: doc.id, expectedRevision: revision, actor: 'user', operations,
                  });
                  acceptUpdate(next);
                } catch (cause) {
                  failure = cause;
                  throw cause;
                }
              });
              if (!applied) throw failure ?? new Error('Hay otro cambio en curso. Vuelve a intentarlo cuando termine.');
            },
          })}
          {doc && mode === 'canvas' && canvasSubView === 'wireframe' && <div className="lz-wireframes">
            <label>Insertar maqueta
              <select aria-label="Insertar maqueta" data-testid="prototype-wireframe" disabled={busy} value=""
                onChange={e => { if (e.target.value === 'login' || e.target.value === 'dashboard') insertWireframe(e.target.value); }}>
                <option value="" disabled>Elige plantilla…</option>
                <option value="login">Acceso</option>
                <option value="dashboard">Panel</option>
              </select>
            </label>
            <button className="button" data-testid="prototype-from-frame" type="button" disabled={busy || !targetFrame}
              onClick={() => showCanvas('prototype')}>Abrir Prototipo</button>
          </div>}
          {notice && <p className="lienzo-notice" role="status">{notice}</p>}
        </div>
      )}

      <div className="lienzo-work-area">
      {error && <p className="status-banner is-error" role="alert">{error}</p>}

      {showConnectors && (
        <LienzoConnectorsDrawer
          doc={doc}
          busy={busy}
          onOpenBlender={showBlender}
          onDocumentUpdated={(updatedDoc, msg) => {
            // El conector puede tardar varios segundos: si entretanto se abrió
            // otro documento o proyecto, el resultado no sustituye al abierto.
            const stillOpen = isSameLienzoDocument(openDocument.current, updatedDoc);
            if (stillOpen) {
              setDoc(current => (isSameLienzoDocument(current, updatedDoc) && current!.revision <= updatedDoc.revision ? updatedDoc : current));
            }
            setError('');
            setNotice(stillOpen ? msg : `${msg} El cambio quedó en «${updatedDoc.name}», que ya no es el documento abierto.`);
          }}
          onError={msg => setError(msg)}
        />
      )}

      <div id="lienzo-mode-panel" className="lienzo-mode-panel" role="tabpanel" aria-labelledby={`lienzo-mode-${mode}`}>
      {!doc && (
        <form className="lienzo-starter" onSubmit={handleCreateDocument}>
          <div className="lienzo-start-content">
            <h2>{!projectId ? (guided ? 'Tu primera pantalla' : 'Elige dónde guardar tu trabajo') : mode === 'video' ? 'Prepara tu línea de tiempo'
              : mode === 'code' ? 'Del diseño al código' : canvasSubView === 'prototype' ? 'Prepara tu prototipo'
              : canvasSubView === 'images' ? 'Prepara tu galería' : 'Crea una maqueta'}</h2>
            <p className="acp-note">
              {!projectId ? (guided ? 'Personaliza un formulario de acceso y prueba cómo responde en móvil. La práctica se guarda en el proyecto que elijas.'
                : 'Primero registra una carpeta en Proyectos. Al volver, elige el proyecto donde guardarás el documento.')
                : mode === 'code' ? 'Crea el documento y añade elementos en Lienzo para revisar el código y la vista previa.'
                : mode === 'video' ? 'Crea el documento para añadir pistas y ordenar los clips de video.'
                : canvasSubView === 'prototype' ? 'Crea el documento y elige el marco de partida en Prototipo.'
                : canvasSubView === 'images' ? 'Crea el documento para acceder a las imágenes de este proyecto.'
                : 'Empieza con un marco de escritorio. Añade texto, formas o imágenes y revisa el resultado en Código y vista previa.'}
            </p>
            {!projectId && onOpenProjects ? (
              !guided && <button type="button" className="button primary" onClick={onOpenProjects}>Ir a Proyectos</button>
            ) : (
            <div className="lienzo-topbar-group lienzo-create">
              <label className="acp-field">Nombre del documento
              <input
                type="text"
                id="lienzo-new-name" placeholder="Maqueta principal"
                value={newDocName}
                onChange={event => setNewDocName(event.target.value)}
                maxLength={120}
              />
              </label>
              <button type="submit" className="button primary" disabled={!projectId || busy}>
                <LienzoIcon name="plus" />Crear documento
              </button>
            </div>
            )}
          </div>
          <LienzoCover />
        </form>
      )}

      {doc && mode === 'canvas' && (
        <>
          {prototypeActive ? (
            <PrototypeWorkspace key={projectId} active={active} doc={doc} frameId={targetFrame?.id ?? null}
              guided={guided} onPractice={setPractice} onBack={() => setCanvasSubView('wireframe')} />
          ) : canvasSubView === 'images' ? (
            <VisualStudioPanel
              active={active && mode === 'canvas' && canvasSubView === 'images'}
              initialProjectId={projectId}
              onGeneratedForLienzo={(asset, viewIsCurrent) => insertGeneratedImage(asset, generationIntentId, viewIsCurrent)}
            />
          ) : (
            <>
            <LienzoInsertBar
              disabled={busy}
              availableFrames={doc.frames}
              frameId={targetFrame?.id ?? null}
              selectFrame={id => {
                setTargetFrameId(id);
                setSelectedNodeId(null);
              }}
              addFrame={frame => void handleAddFrame(frame)}
              addShape={kind => addTemplate(shapes[kind])}
              addButton={addButton}
              pickImage={pickImage}
              showGallery={() => { setGalleryOpen(true); setGalleryAssetId(''); }}
              showBlender={showBlender}
              showGenerator={() => {
                generatedImageIntent.current = {
                  id: crypto.randomUUID(), projectId: doc.projectId, documentId: doc.id, frameId: targetFrame?.id ?? null,
                };
                setCanvasSubView('images');
              }}
            />
            {active && blenderDocumentId === doc.id && (
              <LienzoBlenderPanel key={`${doc.projectId}:${doc.id}`} projectId={doc.projectId}
                destination={targetFrame?.name ?? 'Fuera de marco'} disabled={busy}
                onImport={importBlenderFrame} onClose={() => setBlenderDocumentId(null)} />
            )}
            {galleryOpen && (
              <div className="lienzo-gallery-picker" role="group" aria-label="Galería de Maqueta">
                <label className="lienzo-field">
                  Imagen de la galería
                  <select value={galleryAssetId} onChange={event => setGalleryAssetId(event.target.value)}>
                    <option value="">Selecciona una imagen</option>
                    {assets.filter(asset => asset.projectId === projectId).map(asset => (
                      <option value={asset.id} key={asset.id}>{visualAssetName(asset)}</option>
                    ))}
                  </select>
                </label>
                <button type="button" className="button" disabled={busy || !galleryAssetId} onClick={() => {
                  const asset = assets.find(item => item.id === galleryAssetId && item.projectId === projectId);
                  if (asset) insertGalleryImage(asset);
                }}>Insertar imagen</button>
                <button type="button" className="button" onClick={() => setGalleryOpen(false)}>Cerrar galería</button>
              </div>
            )}
            <LienzoBoard key={`${doc.projectId}:${doc.id}`} doc={doc} active={active} busy={busy}
              assets={assets} selectedNode={selectedNode} targetFrame={targetFrame} move={moveNode}
              select={(node, frame) => { setSelectedNodeId(node?.id ?? null); setTargetFrameId(frame); }}>
              {selectedNode && (
                <aside className="lienzo-inspector" aria-label="Inspector de selección">
                  <h3><LienzoIcon name={selectedNode.kind} />Propiedades · {inspectorTitle}</h3>
                  <fieldset className="lienzo-properties" disabled={selectedNode.locked} aria-label="Propiedades de la capa">
                    {/* La clave es el nodo: un cambio de revisión no remonta los campos ni les quita el foco. */}
                    <InspectorField
                      key={`${selectedNode.id}-name`}
                      label="Nombre"
                      value={selectedNode.name}
                      resolve={resolveRequiredText}
                      onCommit={name => handleUpdateSelectedNode({ name })}
                    />
                    <div className="lienzo-field-row">
                      <InspectorField
                        key={`${selectedNode.id}-x`}
                        label="X"
                        type="number"
                        value={String(selectedNode.x)}
                        resolve={resolvePosition}
                        onCommit={x => handleUpdateSelectedNode({ x })}
                      />
                      <InspectorField
                        key={`${selectedNode.id}-y`}
                        label="Y"
                        type="number"
                        value={String(selectedNode.y)}
                        resolve={resolvePosition}
                        onCommit={y => handleUpdateSelectedNode({ y })}
                      />
                    </div>
                    <div className="lienzo-field-row">
                      <InspectorField
                        key={`${selectedNode.id}-w`}
                        label="Ancho"
                        type="number"
                        value={String(selectedNode.width)}
                        resolve={resolveSize}
                        onCommit={width => handleUpdateSelectedNode({ width })}
                      />
                      <InspectorField
                        key={`${selectedNode.id}-h`}
                        label="Alto"
                        type="number"
                        value={String(selectedNode.height)}
                        resolve={resolveSize}
                        onCommit={height => handleUpdateSelectedNode({ height })}
                      />
                    </div>
                    {selectedNode.kind === 'text' && (
                      <InspectorField
                        key={`${selectedNode.id}-font`}
                        label="Tamaño de letra (px)"
                        type="number"
                        value={String(selectedNode.style?.fontSize ?? 18)}
                        resolve={resolveFont}
                        onCommit={fontSize => handleUpdateSelectedNode({ style: { fontSize } })}
                      />
                    )}
                    {['rect', 'ellipse', 'line', 'arrow'].includes(selectedNode.kind) && (
                      <div className="lienzo-field-row">
                        {(['fill', 'stroke'] as const).map(property => {
                          const value = selectedNode.style?.[property];
                          if (!value || !/^#[0-9a-f]{6}$/i.test(value)) return null;
                          return (
                            <InspectorField
                              key={`${selectedNode.id}-${property}`}
                              label={property === 'fill' ? 'Relleno' : 'Trazo'}
                              type="color"
                              value={value}
                              resolve={resolveRequiredText}
                              onCommit={color => handleUpdateSelectedNode({ style: { [property]: color } })}
                            />
                          );
                        })}
                      </div>
                    )}
                    {(selectedNode.kind === 'text' || selectedNode.kind === 'button') && (
                      <InspectorField
                        key={`${selectedNode.id}-txt`}
                        label={selectedNode.kind === 'button' ? 'Etiqueta visible' : 'Texto'}
                        multiline
                        maxLength={2000}
                        value={selectedNode.text ?? ''}
                        resolve={resolveLiteralText}
                        onCommit={text => handleUpdateSelectedNode({ text })}
                      />
                    )}
                    {selectedNode.kind === 'button' && (
                      <>
                        <label className="lienzo-field">
                          Variante de botón
                          <select value={selectedNode.buttonVariant ?? 'primary'} disabled={busy} onChange={event => {
                            const variant = event.target.value as LienzoButtonVariant;
                            void handleUpdateSelectedNode({
                              buttonVariant: variant,
                              ...(variant === 'icon-only' && !selectedNode.accessibleName
                                ? { accessibleName: (selectedNode.text?.trim() || selectedNode.name).slice(0, 120) }
                                : {}),
                            });
                          }}>
                            {lienzoButtonVariants.map(variant => <option value={variant} key={variant}>{lienzoButtonLabels[variant]}</option>)}
                          </select>
                        </label>
                        {selectedNode.buttonVariant === 'icon-only' && (
                          <InspectorField
                            key={`${selectedNode.id}-access`}
                            label="Nombre accesible"
                            maxLength={120}
                            required
                            value={selectedNode.accessibleName ?? ''}
                            resolve={resolveAccessibleName}
                            onCommit={accessibleName => handleUpdateSelectedNode({ accessibleName })}
                            onInvalid={setError}
                          />
                        )}
                        <InspectorField
                          key={`${selectedNode.id}-dest`}
                          label="Destino del botón"
                          maxLength={260}
                          placeholder="#seccion"
                          value={selectedNode.buttonHref ?? ''}
                          resolve={resolveOptionalText}
                          onCommit={buttonHref => handleUpdateSelectedNode({ buttonHref })}
                        />
                      </>
                    )}
                    {selectedNode.kind === 'image' && selectedNode.imageRelativePath && (
                      <div className="lienzo-connector-form">
                        <strong>Retoque localizado por máscara</strong>
                        <label className="lienzo-field">
                          Zona de máscara
                          <select
                            aria-label="Zona de máscara"
                            value={retouchRegion}
                            onChange={e => setRetouchRegion(e.target.value as 'left' | 'right' | 'center')}
                          >
                            <option value="center">Centro (50%)</option>
                            <option value="left">Mitad izquierda</option>
                            <option value="right">Mitad derecha</option>
                          </select>
                        </label>
                        <label className="lienzo-field">
                          Tono local
                          <input
                            type="color"
                            value={retouchFillHex}
                            onChange={e => setRetouchFillHex(e.target.value)}
                          />
                        </label>
                        <label className="lienzo-field">
                          Instrucción del retoque
                          <input
                            type="text"
                            maxLength={240}
                            placeholder="Ej. ajustar iluminación del centro"
                            value={retouchInstruction}
                            onChange={e => setRetouchInstruction(e.target.value)}
                          />
                        </label>
                        <button
                          type="button"
                          className="button"
                          disabled={busy || !retouchInstruction.trim()}
                          onClick={() => void handleRetouchSelectedImage()}
                        >
                          Aplicar retoque local
                        </button>
                      </div>
                    )}
                    <button type="button" className="button lienzo-remove" disabled={busy || selectedNode.locked} onClick={() => void handleDeleteSelectedNode()}>
                      Eliminar elemento
                    </button>
                  </fieldset>
                </aside>
              )}
            </LienzoBoard>
            </>
          )}
        </>
      )}

      {doc && mode === 'code' && (
        <LienzoCodePanel
          key={`${doc.projectId}:${doc.id}`}
          doc={doc}
          exportTarget={exportTarget}
          onExportTargetChange={setExportTarget}
        />
      )}

      {doc && mode === 'video' && (
        <LienzoVideoPanel
          key={`${doc.projectId}:${doc.id}`}
          doc={doc}
          busy={busy}
          onAddTrack={async (kind, name) => {
            await applyVideoOperations(doc, [{ type: 'add-track', track: { kind, name } }]);
          }}
          onAddClip={(trackId, label, startSec, durationSec, text) => (
            applyVideoOperations(doc, [{ type: 'add-clip', clip: { trackId, label, startSec, durationSec, ...(text ? { text } : {}) } }])
          )}
          onDeleteClip={async clipId => {
            await applyVideoOperations(doc, [{ type: 'delete-clip', clipId }]);
          }}
        />
      )}
      </div>
      </div>
      </div>
      <details className="lz-practices" data-testid="lienzo-practices">
        <summary>Más prácticas de LIENZO</summary>
        {practiceTopics.map(([title, body]) => (
          <details key={title}><summary>{title}</summary><p>{body}</p></details>
        ))}
      </details>
    </section>
  );
}
