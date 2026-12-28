import { memo, startTransition, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AcpProject } from '../../../../../packages/contracts/src/acp-workspace.ts';
import { CollaborationPanel } from '../collaboration-panel.tsx';
import { DeliverablesPanel } from '../deliverables-panel.tsx';
import { QaQueuePanel as RawQaQueuePanel } from '../qa-queue-panel.tsx';
import { WorkflowStudioPanel } from '../workflow-studio-panel.tsx';
import { ProjectEditorPanel } from '../studios/project-editor/ProjectEditorPanel.tsx';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { filterProjectAssets, loadProjectAssets, type ProjectAssets } from './project-assets.ts';

const QaQueuePanel = memo(RawQaQueuePanel);

export type ProjectProductionTab = 'deliverables' | 'workflows' | 'qa' | 'collaboration' | 'editor';

const PRODUCTION_TABS: ReadonlyArray<{ id: ProjectProductionTab; testId: string; label: string }> = [
  { id: 'editor', testId: 'project-prod-tab-editor', label: 'Editor de proyecto' },
  { id: 'deliverables', testId: 'project-prod-tab-deliverables', label: 'Entregables' },
  { id: 'workflows', testId: 'project-prod-tab-workflows', label: 'Flujos activos e impacto' },
  { id: 'qa', testId: 'project-prod-tab-qa', label: 'Calidad y restauración' },
  { id: 'collaboration', testId: 'project-prod-tab-collaboration', label: 'Colaboración y decisiones' },
];

function ProjectAssetSummary({ projectId }: { projectId: string }) {
  const announce = useLiveAnnounce();
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [assets, setAssets] = useState<ProjectAssets | null>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(6);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void loadProjectAssets(window.arconte, projectId, controller.signal).then(result => {
      if (result && !controller.signal.aborted) setAssets(result);
    });
    return () => controller.abort();
  }, [projectId, open, refresh]);

  useEffect(() => {
    if (!open) return;
    const invalidate = (event: Event) => {
      if ((event as CustomEvent).detail === projectId) setRefresh(value => value + 1);
    };
    window.addEventListener('arconte:registry-changed', invalidate);
    return () => window.removeEventListener('arconte:registry-changed', invalidate);
  }, [open, projectId]);

  const matches = filterProjectAssets(assets?.items ?? [], query);
  return (
    <details className="acp-settings" style={{ marginBlock: 10 }} data-testid="project-assets"
      onToggle={event => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) setAssets(null);
      }}>
      <summary><strong>Activos del proyecto</strong></summary>
      {open && <div className="acp-task-list">
        <div className="acp-actions">
          <div className="acp-field" style={{ flex: '1 1 240px' }}>
            <label htmlFor="project-assets-query">Buscar entregables y maquetas por nombre o estado</label>
            <input id="project-assets-query" type="search" value={query} maxLength={160}
              onChange={event => { setQuery(event.target.value); setLimit(6); }} />
          </div>
          <button type="button" className="button" style={{ alignSelf: 'end' }} disabled={!assets}
            onClick={() => { setAssets(null); setRefresh(value => value + 1); }}>Actualizar resumen</button>
        </div>
        <div className="acp-note" role="status" aria-live={announce ? 'polite' : 'off'} aria-atomic="true">
          {!assets ? 'Consultando los registros del proyecto…' : <>
            {assets.unavailable.length > 0 && <p className="acp-warning">
              No se pudo consultar {assets.unavailable.join(', ')}. Pulsa «Actualizar resumen» para volver a intentarlo.
            </p>}
            {matches.length > 0 && <p>{matches.length === 1 ? '1 resultado.' : `Se muestran ${Math.min(limit, matches.length)} de ${matches.length} resultados.`}</p>}
            {!matches.length && assets.items.length > 0 && <p>Sin coincidencias. Prueba con otro nombre o estado.</p>}
            {!assets.items.length && !assets.unavailable.length && <p>Este proyecto aún no tiene entregables ni maquetas.</p>}
          </>}
        </div>
        {matches.length > 0 && <ul className="acp-config-grid" aria-label="Entregables y maquetas">
          {matches.slice(0, limit).map(item => (
            <li key={item.id} style={{ overflowWrap: 'anywhere' }}>
              <strong><bdi>{item.name}</bdi></strong>
              <p className="acp-note">{item.status}</p>
            </li>
          ))}
        </ul>}
        {matches.length > limit && <button type="button" className="button" onClick={() => setLimit(limit + 6)}>Mostrar más</button>}
        {assets && <div className="acp-note">
          <p>Para continuar, abre Entregables en esta vista o selecciona el mismo proyecto en LIENZO.</p>
          {assets.registered !== null && <p>Calidad y restauración → Archivos registrados ({assets.registered}).</p>}
        </div>}
      </div>}
    </details>
  );
}

export const ProjectProductionView = memo(function ProjectProductionView({
  project,
  active,
  labSimulatorsEnabled = false,
  onOpenForge,
}: {
  project: AcpProject;
  active: boolean;
  labSimulatorsEnabled?: boolean;
  onOpenForge?: (tab: 'workflows' | 'visual-studio', projectId?: string) => void;
}) {
  const [tab, setTab] = useState<ProjectProductionTab>('deliverables');
  // Pinta primero el cascarón y la pestaña activa; monta el panel pesado tras el frame inicial.
  const [mountedTab, setMountedTab] = useState<ProjectProductionTab | null>(null);
  const tabRefs = useRef<Partial<Record<ProjectProductionTab, HTMLButtonElement | null>>>({});

  useEffect(() => {
    if (!active) {
      setMountedTab(null);
      return;
    }
    if (mountedTab === tab) return;
    let cancelled = false;
    // Espera tras el cambio de pestaña para no competir con clics consecutivos ni IPC de pestañas previas.
    const timer = setTimeout(() => {
      if (cancelled) return;
      startTransition(() => {
        if (!cancelled) setMountedTab(tab);
      });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, tab, mountedTab]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = PRODUCTION_TABS.findIndex(item => item.id === tab);
    if (idx < 0) return;
    let nextIdx = idx;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % PRODUCTION_TABS.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + PRODUCTION_TABS.length) % PRODUCTION_TABS.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = PRODUCTION_TABS.length - 1;
    else return;
    event.preventDefault();
    const next = PRODUCTION_TABS[nextIdx]!;
    setTab(next.id);
    tabRefs.current[next.id]?.focus();
  };

  const panelActive = active && mountedTab === tab;

  return (
    <section className="acp-panel" data-testid="project-production-view" aria-labelledby="project-production-title">
      <div className="acp-section-heading">
        <div>
          <h2 id="project-production-title">Producción y calidad · {project.name}</h2>
          <p className="acp-note">
            Gestiona entregables, flujos en curso, cola de calidad, puntos de restauración y relevos de este proyecto.
          </p>
        </div>
      </div>

      {active && project.id && project.id.trim() === project.id && <ProjectAssetSummary key={project.id} projectId={project.id} />}

      <div
        className="forge-tabs"
        role="tablist"
        aria-label="Vistas de producción y calidad del proyecto"
        onKeyDown={onTabKeyDown}
        style={{ marginBottom: 12 }}
      >
        {PRODUCTION_TABS.map(item => {
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              ref={el => { tabRefs.current[item.id] = el; }}
              id={`project-prod-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={selected ? `project-prod-panel-${item.id}` : undefined}
              tabIndex={selected ? 0 : -1}
              className="button"
              data-testid={item.testId}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`project-prod-panel-${tab}`}
        aria-labelledby={`project-prod-tab-${tab}`}
        tabIndex={0}
      >
        {/* Sin montar mientras Proyectos está oculto: FORJA reutiliza los mismos identificadores en su cola global. */}
        {active && mountedTab !== tab && (
          <p className="acp-note" role="status">Cargando sección…</p>
        )}
        {panelActive && tab === 'editor' && (
          <ProjectEditorPanel key={project.id} active={panelActive} projectId={project.id} projectName={project.name} />
        )}
        {panelActive && tab === 'deliverables' && (
          <DeliverablesPanel key={project.id} active={panelActive} fixedProjectId={project.id} fixedProjectName={project.name} />
        )}
        {panelActive && tab === 'workflows' && (
          <WorkflowStudioPanel
            key={project.id}
            mode="production"
            active={panelActive}
            fixedProjectId={project.id}
            fixedProjectName={project.name}
            onOpenForge={onOpenForge ? () => onOpenForge('workflows', project.id) : undefined}
          />
        )}
        {panelActive && tab === 'qa' && (
          <QaQueuePanel
            key={project.id}
            active={panelActive}
            fixedProjectId={project.id}
            fixedProjectName={project.name}
            onOpenForge={onOpenForge ? () => onOpenForge('visual-studio', project.id) : undefined}
          />
        )}
        {panelActive && tab === 'collaboration' && (
          <CollaborationPanel
            key={project.id}
            active={panelActive}
            fixedProjectId={project.id}
            fixedProjectName={project.name}
            labSimulatorsEnabled={labSimulatorsEnabled}
          />
        )}
      </div>
    </section>
  );
});
