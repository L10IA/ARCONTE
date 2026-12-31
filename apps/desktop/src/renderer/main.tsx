import { RecentConversations } from './recent-conversations.tsx';
import { memo, useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import type { SystemBarStatus } from '../../../../packages/contracts/src/system-bar.ts';
import type { DesktopApi, DesktopSnapshot } from '../desktop-api.ts';
import { ActionIcon, ArconteMark, ForjaWordmark, LienzoMark, LienzoWordmark, type ActionIconName } from './ui/icons.tsx';
import { BrandSignal, useWorkSignal } from './ui/signal.tsx';
import { AppearanceControl } from './ui/appearance.tsx';
import { ContextualHelpControl as RawContextualHelpControl } from './ui/contextual-help.tsx';
import { ErrorBoundary } from './ui/error-boundary.tsx';
import './ui/model-identity.css';
import { ModelSymbol } from './ui/model-identity.tsx';
import { navigateTabs } from './ui/tab-navigation.ts';
import { products, productSlots, type Product } from './ui/product-catalog.ts';
import { OnboardingGuide } from './ui/onboarding-guide.tsx';
import { UpdateNotice } from './ui/desktop-update.tsx';
import { LocalExtensionImporter, type ExtensionLibraryTarget } from './ui/local-extension-importer.tsx';
import { QuotaCheckpointNotice, QuotaCheckpointProvider } from './governance/quota-checkpoint.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import { WorkspaceScene } from './ui/workspace-art.tsx';
import { AcpWorkspace, focusProjectsIfOutside, prefetchProjectProductionView, type ProjectJumpRequest } from './acp-workspace.tsx';
import { ForgeWorkspace as RawForgeWorkspace, type ForgeJumpRequest } from './forge-workspace.tsx';
import { LienzoWorkspace, type DesignVisit } from './lienzo-workspace.tsx';
import { OrganizationWorkspace, focusOrganizationIfOutside } from './OrganizationWorkspace.tsx';
import { SettingsWorkspace, type SettingsCategoryId } from './settings/SettingsWorkspace.tsx';
import { SideChatPanel } from './side-chat-panel.tsx';
import { clientAt } from './chat-drafts.ts';
import { DirectChatWorkspace, focusDirectChatIfOutside, type ChatDestination } from './direct-chat.tsx';
import { ForgeChat, LienzoChat } from './studio-chat.tsx';
import type { ForgeChatArgs, LienzoChatArgs } from './studio-chat-targets.ts';
import { loadKept, useKept, useKeptSafe } from './kept-state.ts';
import { localTaskTitle } from './project-drafts.ts';
import './ui/tokens.css';
import './ui/signal.css';
import './style.css';

const MemoAppearanceControl = memo(AppearanceControl);
const ContextualHelpControl = memo(RawContextualHelpControl);
const MemoOnboardingGuide = memo(OnboardingGuide);
const MemoQuotaCheckpointNotice = memo(QuotaCheckpointNotice);
const MemoWorkspaceScene = memo(WorkspaceScene);
const MemoOrganizationWorkspace = memo(OrganizationWorkspace);
const MemoLienzoWorkspace = memo(LienzoWorkspace);
const ForgeWorkspace = memo(RawForgeWorkspace);
const MemoSideChatPanel = memo(SideChatPanel);

declare global {
  interface Window { arconte: DesktopApi }
}

type Task = DesktopSnapshot['tasks'][number];
const productBar = productSlots(products);
type View = { kind: 'home' | 'chat' | 'tasks' | 'projects' | 'organization' | Product | 'preferences' } | { kind: 'task'; id: string };

const dayFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' });
const momentFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeStyle: 'short' });
const countFormat = new Intl.NumberFormat('es-MX');
const wideDesk = '(min-width: 1000px)';

/** Fecha legible; si el valor guardado no es una fecha válida se muestra tal cual en lugar de fallar al pintar. */
function formatDate(format: Intl.DateTimeFormat, value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? format.format(date) : value;
}

const toolLabels: Record<DesktopSnapshot['tools'][number]['availability'], string> = {
  verified: 'Conectado',
  'available-unverified': 'Detectado',
  unavailable: 'Sin detectar',
  'needs-user-login': 'Requiere acceso',
  unsupported: 'Necesita atención',
};

const iconNames = { plus: 'plus', home: 'home', list: 'list', panel: 'panel', right: 'open', left: 'undo', search: 'search', task: 'history' } as const satisfies Record<string, ActionIconName>;

function Icon({ name }: { name: keyof typeof iconNames }) {
  return <ActionIcon name={iconNames[name]} />;
}

const TaskRows = memo(function TaskRows({ tasks, label, openTask }: { tasks: Task[]; label: string; openTask: (task: Task) => void }) {
  return (
    <ul className="task-rows" aria-label={label}>
      {tasks.map(task => (
        <li key={task.id}>
          <button
            type="button"
            className={`task-row${task.completed ? ' is-completed' : ''}`}
            onClick={() => openTask(task)}
          >
            <Icon name="task" />
            <span className="row-title">{task.title}</span>
            <time dateTime={task.createdAt}>{formatDate(dayFormat, task.createdAt)}</time>
            <Icon name="right" />
          </button>
        </li>
      ))}
    </ul>
  );
});

const LocalTaskComposer = memo(function LocalTaskComposer({
  titleInput,
  hidden,
  onCreated,
}: {
  titleInput: RefObject<HTMLInputElement | null>;
  hidden: boolean;
  onCreated: (task: Task) => void;
}) {
  const [kept, setKept] = useKept(localTaskTitle);
  const title = kept.title ?? '';
  const setTitle = (value: string) => setKept({ title: value });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  async function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (!title.trim()) {
      setSaveError('Escribe un título para guardar la tarea.');
      titleInput.current?.focus();
      return;
    }
    setSaving(true);
    setSaveError('');
    const field = titleInput.current;
    try {
      const task = await window.arconte.createTask(title);
      setTitle('');
      onCreated(task);
    } catch {
      setSaveError('No se pudo guardar la tarea. Vuelve a intentarlo.');
    } finally {
      setSaving(false);
      if (titleInput.current === field && document.activeElement === document.body) field?.focus();
    }
  }

  return (
    <form className="composer" hidden={hidden} aria-labelledby="new-task" onSubmit={event => void createTask(event)}>
      <h2 id="new-task" className="desk-section-title">Nueva tarea local</h2>
      <label htmlFor="task-title">Título</label>
      <input id="task-title" name="title" ref={titleInput} maxLength={180} value={title} readOnly={saving}
        autoComplete="off" placeholder="Por ejemplo, revisar las pruebas del formulario" aria-invalid={!!saveError && !title.trim()}
        aria-describedby={saveError ? 'composer-note save-error' : 'composer-note'}
        onChange={event => { setTitle(event.target.value); setSaveError(''); }} />
      {saveError && <p id="save-error" role="alert" className="form-error">{saveError}</p>}
      <div className="composer-footer">
        <span id="composer-note">Solo se guarda en este equipo. Ningún agente recibe la tarea.</span>
        <button className="button primary" type="submit" disabled={saving}>{saving ? 'Guardando…' : 'Guardar tarea'}</button>
      </div>
    </form>
  );
});

const EnvRailContent = memo(function EnvRailContent({
  snapshot,
  probingSessions,
  loadError,
  onProbeAuth,
}: {
  snapshot: DesktopSnapshot | null;
  probingSessions: boolean;
  loadError: boolean;
  onProbeAuth: () => void;
}) {
  return (
    <>
      {snapshot && <p className="platform" translate="no">{snapshot.platform.replace(/^win32 /, 'Windows ')}</p>}
      <section className="agent-section" aria-labelledby="runtime-heading">
        <div className="section-title">
          <h3 id="runtime-heading">Clientes de agentes</h3>
          <button
            type="button"
            className="button"
            data-testid="env-probe-auth-btn"
            disabled={probingSessions || !snapshot}
            onClick={onProbeAuth}
          >
            {probingSessions ? 'Comprobando…' : 'Comprobar sesión'}
          </button>
        </div>
        <p className="agent-session-hint">«Comprobar sesión» le pregunta a cada cliente si puede contestar. No gasta cuota.</p>
        {snapshot ? <ul className="agent-list">{snapshot.tools.map(tool => (
          <li key={tool.id}>
            <div className="agent-row">
              <span className="agent-name">
                <ModelSymbol model={{ id: tool.id, name: tool.id }} />
                <strong translate="no">{tool.id}</strong>
              </span>
              <span className={`agent-state state-${tool.availability}`}>{toolLabels[tool.availability]}</span>
            </div>
            {(tool.availability === 'needs-user-login' || tool.availability === 'unsupported') && <small>{tool.detail}</small>}
            {tool.id === 'Gemini CLI' && <small>Cliente independiente. Para usar Gemini en el chat, elige «Gemini · Antigravity». Puedes hacerlo sin Gemini CLI.</small>}
          </li>
        ))}</ul> : <p className="meta">{loadError ? 'Entorno sin datos.' : 'Consultando el entorno…'}</p>}
      </section>
    </>
  );
});

function searchKey(text: string) {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-MX');
}

function App() {
  const announceLive = useLiveAnnounce();
  const [view, setView] = useState<View>({ kind: 'chat' });
  const draftsSafe = useKeptSafe();
  const [returnPoint,setReturnPoint] = useState<{view:View;label:string;trigger:HTMLElement}|null>(null);
  const currentView = useRef(view);
  currentView.current = view;
  const [chatVisit, setChatVisit] = useState(0);
  const [freshChat, setFreshChat] = useState(0);
  const [chatJump, setChatJump] = useState<ChatDestination | null>(null);
  const [projectsVisited, setProjectsVisited] = useState(false);
  const [searchRequest, setSearchRequest] = useState(0);
  const [projectJump, setProjectJump] = useState<ProjectJumpRequest | null>(null);
  const [forgeJump, setForgeJump] = useState<ForgeJumpRequest | null>(null);
  const [settingsCategoryReq, setSettingsCategoryReq] = useState<{ seq: number; category: SettingsCategoryId; section?: string; extension?: ExtensionLibraryTarget } | null>(null);
  const [organizationVisited, setOrganizationVisited] = useState(false);
  const [lienzoVisited, setLienzoVisited] = useState(false);
  const [designVisit, setDesignVisit] = useState<DesignVisit>();
  const [forgeVisited, setForgeVisited] = useState(false);
  const [forgePendingCount, setForgePendingCount] = useState(0);
  const forgeCountRevision = useRef(0);
  const onPendingSuggestionsChange = useCallback((count: number) => {
    forgeCountRevision.current++;
    setForgePendingCount(count);
  }, []);
  const work = useWorkSignal();
  const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [taskActionError, setTaskActionError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [query, setQuery] = useState('');
  const [editingTaskTitle, setEditingTaskTitle] = useState('');
  const [isRenamingTask, setIsRenamingTask] = useState(false);
  const [confirmDeleteTask, setConfirmDeleteTask] = useState(false);
  const [probingSessions, setProbingSessions] = useState(false);
  const [barStatus, setBarStatus] = useState<SystemBarStatus | null>(null);
  const [barBusy, setBarBusy] = useState(false);
  const [barError, setBarError] = useState('');
  const [deskContext, setDeskContext] = useState(() => window.matchMedia(wideDesk).matches);
  const [lienzoContext, setLienzoContext] = useState(false);
  const [forgeContext, setForgeContext] = useState(false);
  const [chatContext, setChatContext] = useState(false);
  const [chatMenu, setChatMenu] = useState(false);
  const isChat = view.kind === 'chat';
  const contextOpen = isChat ? chatContext : view.kind === 'lienzo' ? lienzoContext : view.kind === 'forge' ? forgeContext : deskContext;
  const setContextOpen = isChat ? setChatContext : view.kind === 'lienzo' ? setLienzoContext : view.kind === 'forge' ? setForgeContext : setDeskContext;
  const [railTab, setRailTab] = useState<'env' | 'side-chat'>('env');
  const [sideChatVisited, setSideChatVisited] = useState(false);
  const [sideChatActive, setSideChatActive] = useState(false);
  const [settledViewKind, setSettledViewKind] = useState<View['kind']>('chat');
  const titleInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const guideReturnTarget = useRef<HTMLElement | null>(null);
  const lienzoHeading = useRef<HTMLHeadingElement>(null);
  const contextHeading = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);

  const tasks = snapshot?.tasks ?? [];
  const activeTask = view.kind === 'task' ? tasks.find(task => task.id === view.id) : undefined;
  const term = searchKey(query.trim());
  const filtered = view.kind === 'tasks' && term ? tasks.filter(task => searchKey(task.title).includes(term)) : tasks;

  const inspect = useCallback(async (probeAuth = false) => {
    setLoadError(false);
    if (probeAuth) setProbingSessions(true);
    try {
      const next = await window.arconte.inspect(probeAuth ? { probeAuth: true } : undefined);
      setSnapshot(next);
      if (probeAuth) setAnnouncement('Comprobación de sesión de clientes CLI actualizada.');
    } catch {
      setLoadError(true);
    } finally {
      if (probeAuth) setProbingSessions(false);
    }
  }, []);

  useEffect(() => { void inspect(); }, [inspect]);

  // Precarga el módulo de Producción y calidad en idle tras estabilizarse el arranque inicial.
  const hasSnapshot = snapshot !== null;
  useEffect(() => {
    if (!hasSnapshot) return;
    let cancelled = false;
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const timer = setTimeout(() => {
      if (cancelled) return;
      if (typeof w.requestIdleCallback === 'function') {
        w.requestIdleCallback(() => { if (!cancelled) prefetchProjectProductionView(); }, { timeout: 1000 });
      } else {
        prefetchProjectProductionView();
      }
    }, 1200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [hasSnapshot]);

  // Evita consultar listPending() en cada cambio de vista o durante el arranque inmediato.
  const isForgeView = view.kind === 'forge';
  useEffect(() => {
    if (!hasSnapshot && !isForgeView) return;
    let cancelled = false;
    const revision = forgeCountRevision.current;
    const timer = setTimeout(() => {
      if (cancelled) return;
      void window.arconte?.forgeSuggestions?.listPending().then(pending => {
        if (!cancelled && revision === forgeCountRevision.current) setForgePendingCount(pending.length);
      }).catch(() => { /* El indicador es opcional y no interrumpe el trabajo. */ });
    }, isForgeView ? 150 : 1500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [hasSnapshot, isForgeView]);

  // Permite pintar primero el encabezado de vistas pesadas antes de disparar sus sondeos IPC.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) setSettledViewKind(view.kind);
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [view.kind]);

  // Mantiene SideChatPanel montado tras la primera visita y difiere su activación IPC tras el pintado.
  useEffect(() => {
    if (isChat || !contextOpen || railTab !== 'side-chat') {
      setSideChatActive(false);
      return;
    }
    setSideChatVisited(true);
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) setSideChatActive(true);
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [contextOpen, railTab, isChat]);
  // La categoría pedida desde FORJA vale para una visita: al salir de Configuración se olvida.
  useEffect(() => { if (view.kind !== 'preferences') setSettingsCategoryReq(null); }, [view.kind]);
  useEffect(() => {
    if (barBusy) return;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void window.arconte.systemBar?.getStatus()
        .then(status => { if (request === revision) setBarStatus(status); })
        .catch(() => { /* Barra del sistema opcional */ });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { revision++; window.removeEventListener('focus', refresh); };
  }, [barBusy]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k' || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      setReturnPoint(null); setProjectsVisited(true); setView({ kind: 'projects' }); setSearchRequest(n => n + 1);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  useEffect(() => {
    const dialogEl = deleteDialogRef.current;
    if (!dialogEl) return;
    if (confirmDeleteTask) {
      if (!dialogEl.open && typeof dialogEl.showModal === 'function') dialogEl.showModal();
    } else if (dialogEl.open) {
      dialogEl.close();
    }
  }, [confirmDeleteTask]);

  const navigate = useCallback((next: View, focusTitle = false, restore?:HTMLElement) => {
    setChatMenu(false);
    const trigger = document.activeElement;
    const source = currentView.current;
    const names: Partial<Record<View['kind'],string>> = {home:'Inicio',chat:'Chat',projects:'Proyectos',
      organization:'Organización',lienzo:'LIENZO',forge:'FORJA'};
    const label = names[source.kind];
    setReturnPoint(!restore && label && source.kind!==next.kind && trigger instanceof HTMLElement &&
      content.current?.contains(trigger) && next.kind!=='home' && next.kind!=='task'
      ? {view:source,label,trigger} : null);
    if (next.kind === 'chat') setChatVisit(count => count + 1);
    if (next.kind === 'projects') setProjectsVisited(true);
    if (next.kind === 'organization') setOrganizationVisited(true);
    if (next.kind === 'lienzo') setLienzoVisited(true);
    if (next.kind === 'forge') setForgeVisited(true);
    setIsRenamingTask(false);
    setConfirmDeleteTask(false);
    setTaskActionError('');
    setView(next);
    requestAnimationFrame(() => {
      if (currentView.current !== next) return;
      // LIENZO no tiene encabezado visible propio: el foco va a su título oculto, al inicio del estudio.
      const guideTarget = next.kind === 'home' ? guideReturnTarget.current : null;
      if (next.kind === 'home') guideReturnTarget.current = null;
      const target = guideTarget?.isConnected ? guideTarget : next.kind === 'lienzo' ? lienzoHeading.current
        : focusTitle ? titleInput.current ?? heading.current : heading.current;
      if (restore?.isConnected && !restore.closest('[hidden]') && !restore.matches(':disabled')) {
        restore.focus();
        return;
      }
      if (next.kind === 'projects') {
        // El panel enfoca el título al activarse y puede haber elegido ya un campo.
        // Al volver a pulsar Proyectos, solo hace falta trasladar el foco desde fuera.
        focusProjectsIfOutside();
        return;
      }
      if (next.kind === 'chat') {
        // Un usuario puede llegar al editor o al resumen antes del siguiente cuadro.
        focusDirectChatIfOutside();
        return;
      }
      if (next.kind === 'organization') {
        focusOrganizationIfOutside();
        return;
      }
      (target ?? content.current)?.focus();
    });
  }, []);

  useEffect(() => window.arconte.systemBar?.onNavigate?.((kind,target) => {
    if (kind==='notification-settings') {
      setSettingsCategoryReq({seq: Date.now(), category:'bar-shortcuts', section:'notifications'});
      navigate({kind:'preferences'});
      return;
    }
    if (kind==='chat' && target) setChatJump(target);
    navigate({kind});
  }), [navigate]);

  // Un agente trabaja en el diseño sin sacar a la persona de lo que está haciendo.
  useEffect(() => window.arconte.lienzo11?.onAsk(ask => {
    if (ask.kind !== 'open') return;
    setLienzoVisited(true);
    setDesignVisit(last => ({ n: (last?.n ?? 0) + 1, projectId: ask.projectId, agent: true }));
  }), []);
  const showDesign = useCallback((projectId: string, pages: string[]) => {
    setDesignVisit(last => ({ n: (last?.n ?? 0) + 1, projectId, pages }));
    navigate({ kind: 'lienzo' });
  }, [navigate]);

  /** Abre LIENZO con sus agentes al lado y lo pedido ya escrito. */
  const askDesign = useCallback((projectId: string, ask: string) => {
    setDesignVisit(last => ({ n: (last?.n ?? 0) + 1, projectId, team: true, ask }));
    navigate({ kind: 'lienzo' });
  }, [navigate]);

  const openProjects = useCallback(() => navigate({ kind: 'projects' }), [navigate]);
  const openProjectChat = useCallback((acpProjectId: string, taskId: string, name: string) => {
    setProjectJump({ seq: Date.now(), acpProjectId, taskId, name });
    navigate({ kind: 'projects' });
  }, [navigate]);
  const openDirectChat = useCallback((projectId: string, client: ChatDestination['client'], taskId?: string, mode?: ChatDestination['mode'], workId?: string, text?: string) => {
    setChatJump({ projectId, client, taskId, mode, workId, text });
    navigate({ kind: 'chat' });
  }, [navigate]);
  const openDesignChat = useCallback((projectId: string) => openDirectChat(projectId, 'codex', undefined, 'live'), [openDirectChat]);
  const renderForgeChat = useCallback((selection: ForgeChatArgs) =>
    <ForgeChat active={isForgeView} selection={selection} />, [isForgeView]);
  const inLienzo = view.kind === 'lienzo';
  const renderLienzoChat = useCallback((selection: LienzoChatArgs) =>
    <LienzoChat active={inLienzo} selection={selection} />, [inLienzo]);

  const openTask = useCallback((task: Task) => {
    setEditingTaskTitle(task.title);
    navigate({ kind: 'task', id: task.id });
  }, [navigate]);

  function toggleContext() {
    setContextOpen(!contextOpen);
    if (!contextOpen && !window.matchMedia(wideDesk).matches) {
      requestAnimationFrame(() => (isChat ? document.getElementById('chat-context-heading') : contextHeading.current)?.focus());
    }
  }

  const handleToggleSystemBar = useCallback(() => {
    const barApi = window.arconte.systemBar;
    if (!barApi || barBusy) return;
    setBarBusy(true);
    setBarError('');
    void (barStatus?.running ? barApi.stop() : barApi.launch())
      .then(next => {
        setBarStatus(next);
        if (!barStatus?.running && !next.running) {
          setBarError(next.detail);
          return;
        }
        setAnnouncement(next.running ? 'Barra ARCONTE conectada.' : 'Barra ARCONTE cerrada.');
      })
      .catch(err => {
        setBarError(
          err instanceof Error && err.message
            ? `No se pudo cambiar el estado de Barra ARCONTE: ${err.message}`
            : 'No se pudo abrir o cerrar Barra ARCONTE.',
        );
      })
      .finally(() => setBarBusy(false));
  }, [barBusy, barStatus]);

  const handleTaskCreated = useCallback((task: Task) => {
    setSnapshot(current => current ? { ...current, tasks: [task, ...current.tasks] } : current);
    setQuery('');
    setAnnouncement(`Se guardó «${task.title}».`);
  }, []);

  const handleOpenForgeFromProjects = useCallback((tab: 'workflows' | 'visual-studio', projectId?: string) => {
    setForgeVisited(true);
    setForgeJump({ seq: Date.now(), tab, projectId });
    navigate({ kind: 'forge' });
  }, [navigate]);

  const handleAskForge = useCallback((from?: { projectId: string; text: string }) => {
    setForgeVisited(true);
    setForgeJump({ seq: Date.now(), projectId: from?.projectId || undefined, text: from?.text });
    navigate({ kind: 'forge' });
  }, [navigate]);
  const handleUseInChat = useCallback((projectId: string, command: string) =>
    openDirectChat(projectId, clientAt({ projectId }), undefined, 'live', undefined, '/' + command + ' '), [openDirectChat]);

  const handleOpenProjectFromOrg = useCallback((target: { acpProjectId?: string; name: string; root?: string; taskId?: string }) => {
    setProjectJump({ seq: Date.now(), ...target });
    navigate({ kind: 'projects' });
  }, [navigate]);

  const handleOpenSettingsCategory = useCallback((category: SettingsCategoryId, extension?: ExtensionLibraryTarget, section?: string) => {
    setSettingsCategoryReq({ seq: Date.now(), category, extension, section });
    navigate({ kind: 'preferences' });
  }, [navigate]);

  const handleOpenProjectFromForge = useCallback((target: { id: string; name: string; root: string }) => {
    setProjectJump({ seq: Date.now(), acpProjectId: target.id, name: target.name, root: target.root });
    navigate({ kind: 'projects' });
  }, [navigate]);

  const handleProbeSessions = useCallback(() => inspect(true), [inspect]);
  const handleInspectSimple = useCallback(() => { void inspect(); }, [inspect]);
  const handleProbeSessionsVoid = useCallback(() => { void inspect(true); }, [inspect]);
  const handleNavigateKind = useCallback((kind: 'chat' | 'tasks' | 'projects' | 'organization' | 'lienzo' | 'forge' | 'preferences', category?: SettingsCategoryId, section?: string) => {
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.onboarding-guide')) {
      guideReturnTarget.current = document.activeElement;
    }
    if (kind === 'preferences' && category) handleOpenSettingsCategory(category, undefined, section);
    else navigate({ kind }, kind==='tasks');
  }, [navigate, handleOpenSettingsCategory]);
  const handleOpenSideChat = useCallback(() => {
    setDeskContext(true);
    setRailTab('side-chat');
    requestAnimationFrame(() => contextHeading.current?.focus());
  }, []);

  async function handleToggleTaskCompleted(task: Task) {
    setTaskActionError('');
    try {
      const updated = await window.arconte.updateTask(task.id, { completed: !task.completed });
      setSnapshot(current =>
        current ? { ...current, tasks: current.tasks.map(t => (t.id === updated.id ? updated : t)) } : current,
      );
      setAnnouncement(updated.completed ? `Se marcó «${updated.title}» como completada.` : `Se reabrió «${updated.title}».`);
    } catch {
      setTaskActionError('No se pudo actualizar el estado de la tarea.');
    }
  }

  async function handleRenameTask(event: FormEvent<HTMLFormElement>, task: Task) {
    event.preventDefault();
    if (!editingTaskTitle.trim()) {
      setTaskActionError('Escribe un título válido para la tarea.');
      return;
    }
    setTaskActionError('');
    try {
      const updated = await window.arconte.updateTask(task.id, { title: editingTaskTitle.trim() });
      setSnapshot(current =>
        current ? { ...current, tasks: current.tasks.map(t => (t.id === updated.id ? updated : t)) } : current,
      );
      setIsRenamingTask(false);
      setAnnouncement(`Se actualizó el título a «${updated.title}».`);
    } catch {
      setTaskActionError('No se pudo renombrar la tarea.');
    }
  }

  async function handleDeleteTask(task: Task) {
    setConfirmDeleteTask(false);
    setTaskActionError('');
    try {
      await window.arconte.deleteTask(task.id);
      setSnapshot(current =>
        current ? { ...current, tasks: current.tasks.filter(t => t.id !== task.id) } : current,
      );
      setAnnouncement(`Se eliminó «${task.title}».`);
      navigate({ kind: 'tasks' });
    } catch {
      setTaskActionError('No se pudo eliminar la tarea.');
    }
  }

  return (
    <div className={'shell'+(isChat?' shell-chat':'')+(chatMenu?' chat-menu-open':'')}>
      <LocalExtensionImporter onLibrary={target => handleOpenSettingsCategory('local-extensions', target)} />
      <a className="skip-link" href="#contenido" onClick={event => { event.preventDefault(); content.current?.focus(); }}>Ir al contenido</a>
      <aside className="sidebar" aria-label="Barra de trabajo">
        <div className="brand" translate="no"><ArconteMark size={28} signal={work.state} />ARCONTE<BrandSignal {...work} /></div>
        {isChat && <button type="button" className="button chat-menu" aria-expanded={chatMenu}
          aria-controls="desktop-navigation" onClick={()=>setChatMenu(value=>!value)}>Menú</button>}
        <button className="button new-task" type="button" data-testid="new-free-chat" onClick={() => {
          setChatJump(null); setFreshChat(count => count + 1); navigate({ kind: 'chat' });
        }}>
          <Icon name="plus" /> Nuevo chat
        </button>
        <nav id="desktop-navigation" className="destinations" aria-label="Espacio de trabajo">
          <button type="button" className="rail-button" data-testid="nav-direct-chat" onClick={() => navigate({ kind: 'chat' })} aria-current={isChat ? 'page' : undefined}>
            <ActionIcon name="chat" /> Chat
          </button>
          <button type="button" className="rail-button" onClick={() => navigate({ kind: 'home' })} aria-current={view.kind === 'home' ? 'page' : undefined}>
            <Icon name="home" /> Inicio
          </button>
          <button type="button" className="rail-button" onClick={() => navigate({ kind: 'tasks' })} aria-current={view.kind === 'tasks' || view.kind === 'task' ? 'page' : undefined}>
            <Icon name="list" /> Tareas locales
          </button>
          <button type="button" className="rail-button" onClick={() => navigate({ kind: 'projects' })} aria-current={view.kind === 'projects' ? 'page' : undefined}>
            <ActionIcon name="folder" /> Proyectos
          </button>
          <button type="button" className="rail-button" onClick={() => navigate({ kind: 'organization' })} aria-current={view.kind === 'organization' ? 'page' : undefined}>
            <ActionIcon name="link" /> Organización
          </button>
          <button className="rail-button" type="button" disabled={!snapshot} onClick={() => navigate({ kind: 'tasks' }, true)}>
            <Icon name="plus" /> Nueva tarea local
          </button>
          <button
            type="button"
            className="rail-button"
            data-testid="nav-settings"
            aria-label="Configuración"
            onClick={() => navigate({ kind: 'preferences' })}
            aria-current={view.kind === 'preferences' ? 'page' : undefined}
          >
            <ActionIcon name="settings" /> Configuración
          </button>
        </nav>
        <div className="sidebar-history">
          <RecentConversations watch={view} open={item => {
            setChatJump(item.kind === 'live' ? { projectId: item.projectId, client: 'codex', mode: 'live', conversationId: item.id } : { projectId: item.projectId, client: 'codex', threadId: item.id });
            navigate({ kind: 'chat' });
          }} />
          {tasks.length > 0 && (
            <nav aria-labelledby="history-title">
              <p id="history-title" className="sidebar-history-title">Tareas recientes</p>
              <ul>{tasks.slice(0, 8).map(task => (
                <li key={task.id}>
                  <button type="button" className="rail-button history-task" onClick={() => openTask(task)}
                    title={task.title} aria-current={activeTask?.id === task.id ? 'page' : undefined}>
                    <Icon name="task" /><span>{task.title}</span>
                  </button>
                </li>
              ))}</ul>
            </nav>
          )}
        </div>
        {productBar.extra.length > 0 && <details className="additional-products">
          <summary>Más productos</summary>
          {productBar.extra.map(product=><button type="button" key={product.id} className={'rail-button '+product.mark}
            aria-current={view.kind===product.id?'page':undefined} onClick={()=>navigate({kind:product.id})}>{product.label}</button>)}
        </details>}
        {productBar.fixed.map(product => {
          const forge = product.id === 'forge';
          const pending = forge && forgePendingCount > 0;
          const label = forge ? (forgePendingCount === 0 ? 'FORJA · Capacidades locales' : forgePendingCount === 1
            ? 'FORJA · 1 propuesta pendiente' : `FORJA · ${forgePendingCount} propuestas pendientes`) : product.label+' · '+product.subtitle;
          return <button type="button" key={product.id}
            className={'module-brand module-brand-button '+product.mark+(pending?' is-hot':'')}
            data-testid={'nav-'+product.id} aria-label={label}
            data-pending-suggestions={forgePendingCount > 0 && forge ? forgePendingCount : undefined}
            aria-current={view.kind===product.id?'page':undefined}
            onClick={()=>navigate({kind:product.id})}>
            <div className="module-mark" translate="no">
              {forge ? <><img src="./forja.svg" alt="" width="24" height="24" /><ForjaWordmark /></> :
                <><LienzoMark size={16} /><LienzoWordmark /></>}
            </div>
            <small>{product.subtitle}</small>
            {pending && <span className="forge-hot-badge" data-testid="nav-forge-badge" aria-hidden="true">{forgePendingCount}</span>}
          </button>;
        })}
      </aside>

      <div className="desk">
        <header className="command-bar">
          {returnPoint ? <button type="button" className="button" data-testid="return-to-origin"
            onClick={()=>navigate(returnPoint.view,false,returnPoint.trigger)}>Volver a {returnPoint.label}</button>
            : <div className="scope"><span className="scope-mark" aria-hidden="true" />Espacio local</div>}
          {view.kind !== 'preferences' && <MemoAppearanceControl />}
          <button className="button context-toggle" type="button" aria-expanded={contextOpen} aria-controls={isChat ? 'chat-context' : 'entorno'} onClick={toggleContext}>
            <Icon name="panel" /> Entorno
          </button>
          <button
            className="button"
            type="button"
            data-testid="system-bar-toggle"
            disabled={barBusy}
            aria-pressed={barStatus?.available ? barStatus.running : undefined}
            title={barStatus?.detail ?? 'Barra ARCONTE del sistema'}
            onClick={barStatus?.available === false ? () => handleOpenSettingsCategory('bar-shortcuts') : handleToggleSystemBar}
          >
            {barStatus?.running ? 'Cerrar Barra ARCONTE' : 'Barra ARCONTE'}
          </button>
          <ContextualHelpControl viewKind={view.kind} />
        </header>

        <div
          className={
            isChat ? 'desk-grid direct-layout' : inLienzo || isForgeView ? 'desk-grid studio-layout' + (contextOpen ? ' has-context' + (railTab === 'side-chat' ? ' has-side-chat' : '') : '') :
            contextOpen
              ? railTab === 'side-chat'
                ? 'desk-grid has-context has-side-chat'
                : 'desk-grid has-context'
              : 'desk-grid'
          }
        >
          <main id="contenido" ref={content} tabIndex={-1}>
            <UpdateNotice quiet={view.kind === 'preferences' || inLienzo || isForgeView} />
            <MemoQuotaCheckpointNotice onResume={handleInspectSimple} />
            {!draftsSafe && (
              <p role="alert" className="status-banner is-error" data-testid="drafts-unsafe">
                Lo que escribas ahora se perderá al cerrar ARCONTE. Windows no permite guardarlo cifrado en este momento.
              </p>
            )}
            {barError && view.kind !== 'preferences' && (
              <p role="alert" className="status-banner is-error" data-testid="system-bar-error">
                {barError}
              </p>
            )}
            <div hidden={!isChat}>
              <DirectChatWorkspace onTool={(tool,from)=>{
                if (tool==='skills'||tool==='plugins') handleOpenSettingsCategory('local-extensions',{kind:tool==='skills'?'skill':'plugin'});
                else if (tool==='forja') handleAskForge(from);
                else if (from) askDesign(from.projectId,from.text);
                else handleNavigateKind('lienzo');
              }} onDesign={showDesign} active={isChat} destination={chatJump} contextOpen={chatContext} onProjects={openProjects}
                visit={chatVisit} fresh={freshChat} onProjectChat={openProjectChat} />
            </div>
            {projectsVisited && (
              <div hidden={view.kind !== 'projects'}>
                <AcpWorkspace
                  active={view.kind === 'projects'}
                  searchRequest={searchRequest}
                  projectJump={projectJump}
                  labSimulatorsEnabled={snapshot?.labSimulatorsEnabled ?? false}
                  onDirectChat={openDirectChat}
                  onOrganize={() => navigate({kind:'organization'})}
                  onOpenForge={handleOpenForgeFromProjects}
                />
              </div>
            )}
            {organizationVisited && <div hidden={view.kind !== 'organization'}><MemoOrganizationWorkspace active={settledViewKind === 'organization'} onOpenProject={handleOpenProjectFromOrg} /></div>}
            {lienzoVisited && (
              <div hidden={view.kind !== 'lienzo'}>
                <h1 ref={lienzoHeading} tabIndex={-1} className="visually-hidden">LIENZO · Estudio creativo</h1>
                <MemoLienzoWorkspace active={settledViewKind === 'lienzo'} visit={designVisit} onOpenProjects={openProjects} onOpenChat={openDesignChat} renderChat={renderLienzoChat} />
              </div>
            )}
            {forgeVisited && (
              <div hidden={view.kind !== 'forge'}>
                <ForgeWorkspace
                  active={view.kind === 'forge' && (forgeJump !== null || settledViewKind === 'forge')}
                  onPendingSuggestionsChange={onPendingSuggestionsChange}
                  labSimulatorsEnabled={snapshot?.labSimulatorsEnabled ?? false}
                  jumpRequest={forgeJump}
                  onOpenSettings={handleOpenSettingsCategory}
                  renderChat={renderForgeChat}
                  onOpenProject={handleOpenProjectFromForge}
                  onUseInChat={handleUseInChat}
                />
              </div>
            )}
            {view.kind === 'preferences' && (
              <>
                <header className="page-heading">
                  <h1 ref={heading} tabIndex={-1}>Configuración</h1>
                </header>
                <SettingsWorkspace
                  active={view.kind === 'preferences'}
                  dataRoot={snapshot?.dataRoot ?? ''}
                  labSimulatorsEnabled={snapshot?.labSimulatorsEnabled ?? false}
                  tools={snapshot?.tools ?? []}
                  barStatus={barStatus}
                  barBusy={barBusy}
                  barError={barError}
                  onToggleSystemBar={handleToggleSystemBar}
                  onProbeSessions={handleProbeSessions}
                  probingSessions={probingSessions}
                  categoryRequest={settingsCategoryReq}
                />
              </>
            )}
            {isChat || view.kind === 'projects' || view.kind === 'organization' || view.kind === 'lienzo' || view.kind === 'forge' || view.kind === 'preferences' ? null : view.kind === 'home' ? (
              <header className="workspace-banner">
                <div className="banner-copy">
                  <h1 ref={heading} tabIndex={-1} className="desk-section-title">Tu espacio de trabajo</h1>
                  <p>Empieza en el chat. Puedes investigar sin carpeta o elegir un proyecto para trabajar con archivos.</p>
                </div>
                <MemoWorkspaceScene scene="welcome" placement="banner" />
              </header>
            ) : (
              <header className="page-heading">
                {view.kind === 'task' && <button className="button back-button" type="button" onClick={() => navigate({ kind: 'tasks' })}><Icon name="left" /> Tareas</button>}
                <h1 ref={heading} tabIndex={-1} className="desk-section-title">{view.kind === 'tasks' ? 'Tareas locales' : activeTask?.title ?? 'Tarea local'}</h1>
                {view.kind==='tasks' && <p className="desk-task-note">Anota un pendiente privado y márcalo al terminar. Para encargarlo a un agente, usa el chat.</p>}
              </header>
            )}

            {loadError && <div role="alert" className="notice">
              <MemoWorkspaceScene scene="recovery" placement="notice" />
              <div><p>No se pudo leer el estado local.</p><button className="button" type="button" onClick={() => void inspect()}><ActionIcon name="retry" />Reintentar</button></div>
            </div>}
            {!snapshot && !loadError && <p role="status">Cargando el espacio local…</p>}
            <p role="status" aria-live={announceLive ? 'polite' : 'off'} className="visually-hidden">{announcement}</p>

            {snapshot && (
              <div hidden={view.kind !== 'home'}>
                <MemoOnboardingGuide
                  onNavigate={handleNavigateKind}
                  onOpenSideChat={handleOpenSideChat}
                />
              </div>
            )}
            {view.kind === 'home' && <section className="agent-start" aria-labelledby="agent-start-title">
              <div><h2 id="agent-start-title">Delegar una tarea</h2>
                <p>Describe el objetivo en el chat o abre la carpeta si quieres revisar primero el proyecto.</p></div>
              <button className="button" type="button" onClick={()=>navigate({kind:'chat'})}>Volver al chat</button>
              <button className="button primary" type="button" onClick={() => navigate({ kind: 'projects' })}>Abrir proyectos con agente <Icon name="right" /></button>
            </section>}
            {snapshot && (
              // Sigue montado, oculto, fuera de Inicio y Tareas: así se conserva el título a medio escribir.
              <LocalTaskComposer titleInput={titleInput} hidden={view.kind !== 'home' && view.kind !== 'tasks'} onCreated={handleTaskCreated} />
            )}
            {snapshot && view.kind === 'home' && (
              <section className="task-section" aria-labelledby="recent-heading">
                <div className="section-title">
                  <h2 id="recent-heading" className="desk-section-title">Tareas recientes</h2>
                  <button className="button text-button" type="button" onClick={() => navigate({ kind: 'tasks' })}>Abrir tareas <Icon name="right" /></button>
                </div>
                {tasks.length ? <TaskRows tasks={tasks.slice(0, 3)} label="Tareas recientes" openTask={openTask} />
                  : <p className="empty">Guarda una tarea local para encontrarla aquí.</p>}
              </section>
            )}
            {snapshot && view.kind === 'tasks' && (
              <section className="task-section" aria-labelledby="saved-heading">
                <div className="section-title"><h2 id="saved-heading" className="desk-section-title">Tareas guardadas</h2>
                  <span className="meta">{countFormat.format(filtered.length)} {filtered.length === 1 ? 'tarea' : 'tareas'}</span>
                </div>
                <p className="meta">Las tareas de cada proyecto se consultan en Organización.</p>
                {tasks.length > 0 && <div className="task-search">
                  <Icon name="search" />
                  <label className="visually-hidden" htmlFor="task-search">Buscar tareas</label>
                  <input id="task-search" type="search" name="buscar-tareas" autoComplete="off" value={query}
                    placeholder="Buscar por título…" onChange={event => setQuery(event.target.value)} />
                </div>}
                {filtered.length ? <TaskRows tasks={filtered} label="Tareas guardadas" openTask={openTask} />
                  : <p className="empty" role={term ? 'status' : undefined}>{term ? 'Ninguna tarea coincide con la búsqueda.' : 'Todavía no hay tareas guardadas.'}</p>}
              </section>
            )}
            {snapshot && view.kind === 'task' && (
              activeTask ? (
                <section className="task-detail" aria-labelledby="activity-heading">
                  {taskActionError && <p role="alert" className="status-banner is-error">{taskActionError}</p>}
                  <div className="task-detail-actions">
                    {activeTask.completed && <span className="task-completed-badge">Completada</span>}
                    <button
                      type="button"
                      className="button primary"
                      data-testid="task-toggle-complete-btn"
                      onClick={() => void handleToggleTaskCompleted(activeTask)}
                    >
                      <ActionIcon name="check" /> {activeTask.completed ? 'Reabrir tarea' : 'Marcar completada'}
                    </button>
                    <button
                      type="button"
                      className="button"
                      data-testid="task-rename-btn"
                      onClick={() => {
                        setEditingTaskTitle(activeTask.title);
                        setIsRenamingTask(cur => !cur);
                      }}
                    >
                      <ActionIcon name="rename" /> Renombrar
                    </button>
                    <button
                      type="button"
                      className="button"
                      data-testid="task-delete-btn"
                      onClick={() => setConfirmDeleteTask(true)}
                    >
                      <ActionIcon name="trash" /> Eliminar
                    </button>
                  </div>

                  {isRenamingTask && (
                    <form className="task-rename-form" onSubmit={e => void handleRenameTask(e, activeTask)}>
                      <label htmlFor="task-rename-input" className="visually-hidden">Nuevo título de la tarea</label>
                      <input
                        id="task-rename-input"
                        type="text"
                        maxLength={180}
                        value={editingTaskTitle}
                        onChange={e => setEditingTaskTitle(e.target.value)}
                      />
                      <button type="submit" className="button primary" data-testid="task-rename-save-btn">
                        Guardar título
                      </button>
                      <button type="button" className="button" onClick={() => setIsRenamingTask(false)}>
                        Cancelar
                      </button>
                    </form>
                  )}

                  <h2 id="activity-heading">Actividad</h2>
                  <ol>
                    <li>
                      <span className="activity-mark" aria-hidden="true" />
                      <div>
                        <strong>Tarea guardada en este equipo</strong>
                        <time dateTime={activeTask.createdAt}>{formatDate(momentFormat, activeTask.createdAt)}</time>
                      </div>
                    </li>
                    {activeTask.completed && activeTask.completedAt && (
                      <li>
                        <span className="activity-mark" aria-hidden="true" />
                        <div>
                          <strong>Marcada como completada</strong>
                          <time dateTime={activeTask.completedAt}>{formatDate(momentFormat, activeTask.completedAt)}</time>
                        </div>
                      </li>
                    )}
                  </ol>

                  <dialog
                    ref={deleteDialogRef}
                    data-testid="task-delete-confirm-dialog"
                    aria-labelledby="task-delete-dialog-title"
                    className="settings-confirm-dialog"
                    onCancel={event => {
                      event.preventDefault();
                      setConfirmDeleteTask(false);
                    }}
                  >
                    <div className="settings-dialog-body">
                      <h3 id="task-delete-dialog-title">Confirmar eliminación</h3>
                      <p>¿Seguro que deseas eliminar «{activeTask.title}» de tus tareas locales?</p>
                      <div className="acp-actions">
                        <button type="button" className="button" onClick={() => setConfirmDeleteTask(false)}>
                          Cancelar
                        </button>
                        <button
                          type="button"
                          className="button primary"
                          data-testid="task-delete-confirm-btn"
                          onClick={() => void handleDeleteTask(activeTask)}
                        >
                          Eliminar tarea
                        </button>
                      </div>
                    </div>
                  </dialog>
                </section>
              ) : (
                <p>Esta tarea no está disponible en el espacio local.</p>
              )
            )}
          </main>

          <aside className="context-rail" id="entorno" aria-labelledby="context-heading" hidden={!contextOpen || isChat}>
            <div className="rail-tabs" role="tablist" onKeyDown={navigateTabs} aria-label="Panel lateral derecho">
              <button
                type="button"
                role="tab"
                className={`rail-tab-btn${railTab === 'env' ? ' is-active' : ''}`}
                data-testid="rail-tab-env" id="rail-tab-env"
                tabIndex={railTab === 'env' ? 0 : -1} aria-controls="rail-panel"
                aria-selected={railTab === 'env'}
                onClick={() => setRailTab('env')}
              >
                Entorno
              </button>
              <button
                type="button"
                role="tab"
                className={`rail-tab-btn${railTab === 'side-chat' ? ' is-active' : ''}`}
                data-testid="rail-tab-side-chat" id="rail-tab-side-chat"
                tabIndex={railTab === 'side-chat' ? 0 : -1} aria-controls="rail-panel"
                aria-selected={railTab === 'side-chat'}
                onClick={() => setRailTab('side-chat')}
              >
                Chat lateral
              </button>
            </div>

            <div id="rail-panel" role="tabpanel" aria-labelledby={`rail-tab-${railTab}`}>
            {railTab === 'env' ? (
              <>
                <h2 id="context-heading" ref={contextHeading} tabIndex={-1}>Entorno local</h2>
                <EnvRailContent
                  snapshot={snapshot}
                  probingSessions={probingSessions}
                  loadError={loadError}
                  onProbeAuth={handleProbeSessionsVoid}
                />
              </>
            ) : (
              <h2 id="context-heading" ref={contextHeading} tabIndex={-1} className="visually-hidden">
                Chat lateral de solo lectura
              </h2>
            )}
            {sideChatVisited && (
              <div hidden={railTab !== 'side-chat'}>
                <MemoSideChatPanel
                  active={sideChatActive}
                  onTaskPromoted={handleInspectSimple}
                />
              </div>
            )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (root) {
  // Lo escrito antes de cerrar debe estar listo en el primer dibujo. Si tarda, se incorpora al llegar.
  void Promise.race([loadKept(), new Promise(done => setTimeout(done, 2000))]).then(() => createRoot(root).render(
    <ErrorBoundary fullWindow message="ARCONTE no pudo mostrar esta ventana. Tu trabajo guardado no se modificó.">
      <QuotaCheckpointProvider><App /></QuotaCheckpointProvider>
    </ErrorBoundary>,
  ));
}
