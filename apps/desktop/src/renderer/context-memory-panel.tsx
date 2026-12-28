import { ModelChoice, ModelLabel, ModelPicker } from './ui/model-identity.tsx';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  classifyMemoryAuthority, type ContextMemoryCitation, type ContextMemoryClaimStatus, type ContextMemoryVerification,
  type ContextMemoryImportResult,
  type ContextMemoryKind,
  type ContextMemoryProject,
  type ContextMemoryProvider,
  type ContextMemoryDecisionHistory,
  type ContextMemoryResumeItem,
  type ContextMemoryResumeSummary,
  type ContextMemorySearchResult,
  type ContextMemorySnapshot,
} from '../../../../packages/contracts/src/context-memory.ts';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import { openLocalExtensionImporter } from './ui/local-extension-entry.ts';
import { ActionIcon } from './ui/icons.tsx';
import { PeriodicMemoryControls } from './periodic-memory.tsx';

const kindLabels: Record<ContextMemoryKind, string> = {
  'implemented-fact': 'Implementación afirmada',
  proposal: 'Propuesta / plan',
  decision: 'Decisión',
  question: 'Pregunta',
  context: 'Contexto',
};

const reasonLabels: Record<string, string> = {
  manual: 'Corrección manual',
  'cwd-exact': 'Carpeta exacta (cwd)',
  'cwd-subdirectory': 'Subcarpeta del proyecto',
  'claude-slug': 'Slug de Claude',
  'mentioned-path': 'Ruta citada',
  'folder-name': 'Nombre de carpeta coincidente',
  'previous-root': 'Carpeta anterior del proyecto',
  'session-context': 'Contexto de la conversación',
  unclassified: 'Sin proyecto asignado',
};

const errorText = (error: unknown): string =>
  error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : 'No se pudo consultar la memoria de contexto.';

function shortSource(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length <= 2 ? path : `…/${parts.slice(-2).join('/')}`;
}

function SourceCitation({ citation, onOpen }: { citation: ContextMemoryCitation; onOpen: (citation: ContextMemoryCitation) => void }) {
  return <span>
    {citation.timestamp ? <time dateTime={citation.timestamp} title={citation.timestamp}>{new Date(citation.timestamp).toLocaleString('es-MX')}</time> : 'Sin fecha en la fuente'}
    {' · '}<button className="button" type="button" onClick={() => onOpen(citation)} title={citation.sourcePath}>
      <ModelLabel id={citation.provider}>{citation.provider}</ModelLabel> · {shortSource(citation.sourcePath)}:{citation.lineNumber}
    </button>
  </span>;
}

function Evidence({ value }: { value?: ContextMemoryVerification }) {
  if (!value) return null;
  const labels = { supported: 'Respaldado', unsupported: 'Sin respaldo', unverifiable: 'No comprobable' };
  return <details>
    <summary>{labels[value.status]}</summary>
    <p>{value.reason}</p>
    {value.files.map(file => <p key={file.path}>
      <code>{file.path}</code> · {file.exists === null ? 'Lectura no comprobada' : file.exists ? 'Archivo presente' : 'Archivo ausente'}
      {file.literals.map(literal => <span key={literal}> · {file.matched.includes(literal) ? 'Encontrado' : 'Sin confirmar'} «{literal}»</span>)}
      {file.commit && <span> · Commit <code>{file.commit}</code></span>}
    </p>)}
  </details>;
}

function ResumeColumn({
  title,
  items,
  emptyLabel,
  testId,
  onOpen,
}: {
  title: string;
  items: ContextMemoryResumeItem[];
  emptyLabel: string;
  testId: string;
  onOpen: (citation: ContextMemoryCitation) => void;
}) {
  const [limit, setLimit] = useState(10);
  const headingId = `${testId}-heading`;
  const claimStatusLabels: Record<ContextMemoryClaimStatus, string> = {
    'implemented-verified': 'Implementación verificada',
    'proposed-unverified': 'Propuesta sin verificar',
    unverified: 'Sin verificar',
  };
  return (
    <section className="acp-entry" aria-labelledby={headingId} data-testid={testId}>
      <div className="acp-entry-heading">
        <h4 id={headingId}>{title}</h4>
        <span className="acp-badge">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <p className="meta">{emptyLabel}</p>
      ) : (
        <ul className="org-tasks">
          {items.slice(0, limit).map((item, idx) => {
            const statusTag = 'verificationStatus' in item
              ? (item as { verificationStatus?: ContextMemoryClaimStatus }).verificationStatus
              : item.claimStatus;
            return (
              <li key={`${item.citation.messageKey}:${idx}`}>
                <strong>{item.text}</strong>
                {item.provisional && <span>Asociación provisional</span>}
                <SourceCitation citation={item.citation} onOpen={onOpen} />
                {statusTag && <span className="acp-badge">{claimStatusLabels[statusTag]}</span>}
                <Evidence value={item.verification} />
              </li>
            );
          })}
        </ul>
      )}
      {items.length > limit && <button className="button" type="button" onClick={() => setLimit(limit + 10)}>Ver más</button>}
    </section>
  );
}

export function ProjectMemorySummary({ resume, decisions, onOpen }: {
  resume: ContextMemoryResumeSummary; decisions?: ContextMemoryDecisionHistory; onOpen: (citation: ContextMemoryCitation) => void;
}) {
  const [timelineLimit, setTimelineLimit] = useState(10);
  return (
    <div style={{ display: 'grid', gap: 10, marginTop: 12 }} data-testid="memory-resume-summary">
      <div className="acp-section-heading">
        <h4>Resumen de reanudación: hechos afirmados frente a propuestas</h4>
        <span className="acp-badge">{resume.conversationCount} conversaciones · {resume.messageCount} mensajes</span>
      </div>
      <p className="meta">{resume.notice}</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
        <ResumeColumn
          title="Implementaciones afirmadas en el historial"
          items={resume.implementedFacts}
          emptyLabel="Sin hechos afirmados en el historial."
          testId="memory-resume-facts"
          onOpen={onOpen}
        />
        <ResumeColumn
          title="Propuestas y planes pendientes"
          items={resume.proposals}
          emptyLabel="Sin propuestas registradas."
          testId="memory-resume-proposals"
          onOpen={onOpen}
        />
        <ResumeColumn
          title="Pendientes"
          items={resume.openItems}
          emptyLabel="Sin pendientes abiertos."
          testId="memory-resume-open"
          onOpen={onOpen}
        />
      </div>
      <ResumeColumn title="Historial de decisiones del proyecto" items={decisions?.decisions ?? resume.decisions}
        emptyLabel="Sin decisiones registradas." testId="memory-resume-decisions" onOpen={onOpen} />
      <details className="acp-entry">
        <summary>Cronología del proyecto ({resume.chronology.length})</summary>
        <ul className="org-tasks">{resume.chronology.slice(0, timelineLimit).map(entry => <li key={entry.citation.messageKey}>
          <strong>{entry.text}</strong>
          {entry.provisional && <span>Asociación provisional</span>}
          <SourceCitation citation={entry.citation} onOpen={onOpen} />
          {entry.links.map(link => <span key={link}>Enlace · {link}</span>)}
          {entry.artifacts.map(path => <span key={path}>Artefacto · {path}</span>)}
        </li>)}</ul>
        {timelineLimit < resume.chronology.length && <button type="button" className="button"
          onClick={() => setTimelineLimit(timelineLimit + 10)}>Ver más mensajes</button>}
      </details>
    </div>
  );
}

export function ContextMemoryPanel({
  active,
  selectedProjectId,
  projects = [],
}: {
  active: boolean;
  selectedProjectId?: string | null;
  projects?: ContextMemoryProject[];
}) {
  const api = window.arconte.contextMemory;
  const announce = useLiveAnnounce();
  const authorityPolicy = classifyMemoryAuthority();
  const [snapshot, setSnapshot] = useState<ContextMemorySnapshot | null>(null);
  const [importReceipt, setImportReceipt] = useState<ContextMemoryImportResult | null>(null);
  const [decisions, setDecisions] = useState<ContextMemoryDecisionHistory | null>(null);
  const [resume, setResume] = useState<ContextMemoryResumeSummary | null>(null);
  const [resumePosition, setResumePosition] = useState<{ projectId: string; revision: number; offset: number } | null>(null);
  const [search, setSearchResult] = useState<{ project: string; result: ContextMemorySearchResult } | null>(null);
  const [queryText, setQueryText] = useState('');
  const [kindFilter, setKindFilter] = useState<ContextMemoryKind | 'all'>('all');
  const [providerFilter, setProviderFilter] = useState<ContextMemoryProvider | 'all'>('all');
  const [activeProjectId, setActiveProjectId] = useState<string | undefined>(selectedProjectId ?? undefined);
  const [reassignments, setReassignments] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [browse, setBrowse] = useState<{ conversationKey: string; messageKey?: string; offset: number } | null>(null);
  const [originals, setOriginals] = useState<ContextMemorySearchResult | null>(null);
  const originalHeading = useRef<HTMLHeadingElement>(null);
  const [conversationLimit, setConversationLimit] = useState(10);

  const availableProjects = (() => {
    const merged = new Map<string, ContextMemoryProject>();
    for (const p of snapshot?.projects ?? []) merged.set(p.id, p);
    for (const p of projects) merged.set(p.id, p);
    return [...merged.values()];
  })();

  const resolvedProjectId =
    activeProjectId === '' ? '' : activeProjectId && availableProjects.some(p => p.id === activeProjectId)
      ? activeProjectId
      : selectedProjectId && availableProjects.some(p => p.id === selectedProjectId)
        ? selectedProjectId
        : availableProjects[0]?.id ?? '';

  const searchResult = search?.project === resolvedProjectId ? search.result : null;
  const searchInput = useRef<HTMLInputElement>(null);
  const projectNames = new Map<string, number>();
  for (const project of availableProjects) projectNames.set(project.name, (projectNames.get(project.name) ?? 0) + 1);
  const listedProjects = availableProjects.map(project => ({
    ...project,
    label: projectNames.get(project.name) !== 1
      ? project.name + ' · ' + (project.root || project.id.slice(-8)) : project.name,
  }));
  const scope = listedProjects.find(project => project.id === resolvedProjectId)?.label ?? 'Todos los proyectos';
  const resumeOffset = resumePosition?.projectId === resolvedProjectId && resumePosition.revision === snapshot?.revision
    ? resumePosition.offset : 0;
  const page = resume?.page;
  const showResumePage = (offset: number | null) => {
    if (offset !== null && snapshot) setResumePosition({ projectId: resolvedProjectId, revision: snapshot.revision, offset });
  };

  const refresh = useCallback(async () => {
    try {
      const next = await api.getSnapshot();
      setSnapshot(next);
    } catch (err) {
      setError(errorText(err));
    }
  }, [api]);

  useEffect(() => {
    setSearchResult(null);
    setBrowse(null);
  }, [resolvedProjectId]);

  useEffect(() => {
    setOriginals(null);
    if (!active || !browse) return;
    let current = true;
    void api.search({ ...browse, query: '', limit: 10 }).then(result => {
      if (current) { setOriginals(result); originalHeading.current?.focus(); }
    }).catch(err => { if (current) setError(errorText(err)); });
    return () => { current = false; };
  }, [active, api, browse, snapshot]);

  const openCitation = (citation: ContextMemoryCitation) => setBrowse({
    conversationKey: citation.conversationKey, messageKey: citation.messageKey, offset: 0,
  });

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  useEffect(() => {
    if (selectedProjectId) setActiveProjectId(selectedProjectId);
  }, [selectedProjectId]);

  useEffect(() => {
    setResume(null);
    if (!active || !resolvedProjectId || !snapshot || snapshot.totals.conversations === 0) {
      return;
    }
    let cancelled = false;
    void api
      .getResumeSummary(resolvedProjectId, resumeOffset)
      .then(summary => {
        if (!cancelled) setResume(summary);
      })
      .catch(err => {
        if (!cancelled) { setResume(null); setError(errorText(err)); }
      });
    return () => {
      cancelled = true;
    };
  }, [active, api, resolvedProjectId, resumeOffset, snapshot]);

  useEffect(() => {
    setDecisions(null);
    if (!active || !resolvedProjectId || !snapshot || snapshot.totals.conversations === 0) return;
    let cancelled = false;
    void api.listProjectDecisions(resolvedProjectId).then(result => {
      if (!cancelled) setDecisions(result);
    }).catch(err => { if (!cancelled) setError(errorText(err)); });
    return () => { cancelled = true; };
  }, [active, api, resolvedProjectId, snapshot]);

  const runAction = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImport = () =>
    void runAction(async () => {
      const res = await api.importIncremental({ projects: availableProjects });
      setImportReceipt(res);
      setSnapshot(res.snapshot);
      setSearchResult(null);
    });

  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    void runAction(async () => {
      if (!queryText.trim()) {
        setSearchResult(null);
        return;
      }
      const res = await api.search({
        query: queryText.trim(),
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
        ...(providerFilter !== 'all' ? { provider: providerFilter } : {}),
        limit: 12,
      });
      setSearchResult({ project: resolvedProjectId, result: res });
    });
  };

  const handleReassign = (conversationKey: string, currentProjectId: string | null, messageKey?: string) =>
    void runAction(async () => {
      const target = reassignments[messageKey ?? conversationKey] ?? currentProjectId ?? '';
      const next = await api.reassignConversation({
        conversationKey,
        messageKey,
        projectId: target ? target : null,
        reason: 'Corrección manual desde Organización',
      });
      setSnapshot(next);
      setReassignments({});
      setSearchResult(null);
    });

  return (
    <section className="org-detail" aria-labelledby="context-memory-heading" data-testid="context-memory-panel">
      <div className="memory-guide">
        <h3 id="context-memory-heading">Memoria de contexto</h3>
        <p>Recupera decisiones de conversaciones anteriores. Cada resultado incluye su fuente para que puedas comprobarlo.</p>
        <p data-testid="memory-authority-notice">{authorityPolicy.reason} ({authorityPolicy.authority})</p>
        <details>
          <summary>¿Qué se importa y dónde se busca?</summary>
          <p>La importación local revisa historiales compatibles de este equipo y omite duplicados. Puede incluir varios proyectos. El selector de proyecto limita el resumen y la búsqueda.</p>
          <p>Para actualizar solo los archivos que elijas durante esta sesión, abre «Actualización periódica». Las habilidades y los complementos se revisan por separado.</p>
        </details>
        <div className="acp-actions">
          <button className="button" type="button" disabled={busy} onClick={() => searchInput.current?.focus()}><ActionIcon name="search" />Ir a la búsqueda</button>
          {!!snapshot?.conversations.length && <button type="button" className="button" onClick={() => document.getElementById('memory-classify')?.focus()}>Revisar asignaciones</button>}
        </div>
      </div>
      <div className="memory-import">
        <p className="meta">La importación puede incluir historiales de varios proyectos de este equipo.</p>
        <div className="extension-import-actions" role="group" aria-label="Importar desde este equipo">
          <button type="button" className="button primary" disabled={busy} data-testid="memory-import-btn" onClick={handleImport}>
            {busy ? 'Importando…' : 'Importar historiales locales'}
          </button>
          <button type="button" className="button" onClick={() => openLocalExtensionImporter('skill')}><ActionIcon name="download" />Importar skills</button>
          <button type="button" className="button" onClick={() => openLocalExtensionImporter('plugin')}><ActionIcon name="download" />Importar plugins</button>
        </div>
        <PeriodicMemoryControls active={active} busy={busy} refresh={refresh} revision={snapshot?.revision} />
      </div>
      {error && <div className="status-banner is-error" role="alert" data-testid="memory-error">{error}</div>}

      {snapshot && (
        <p className="meta" data-testid="memory-totals">
          {snapshot.totals.conversations} conversaciones · {snapshot.totals.messages} mensajes · {snapshot.totals.files} archivos indexados · {snapshot.totals.unclassified} sin asignar
        </p>
      )}

      {importReceipt && (
        <p className="acp-note" role="status" aria-live={announce ? 'polite' : 'off'} data-testid="memory-import-receipt">
          Última importación: {importReceipt.messagesImported} mensajes nuevos, {importReceipt.duplicatesSkipped} duplicados omitidos, {importReceipt.filesUnchanged} archivos sin cambios ({importReceipt.filesScanned} escaneados).
          {importReceipt.budgetExhausted ? ' Límite de lote alcanzado: ejecuta otra importación para reanudar desde el cursor guardado.' : ''}
        </p>
      )}

      {availableProjects.length > 0 && (
        <div className="acp-field" style={{ maxWidth: 360 }}>
          <label htmlFor="memory-project-select">Proyecto para resumen y búsqueda</label>
          <select
            id="memory-project-select"
            value={resolvedProjectId}
            disabled={busy}
            onChange={e => setActiveProjectId(e.target.value)}
          >
            <option value="">Todos los proyectos</option>
            {listedProjects.map(project => (
              <option key={project.id} value={project.id}>
                {project.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <form className="org-relate-form memory-search" onSubmit={handleSearch} style={{ marginTop: 8 }}>
        <label htmlFor="memory-search-input">Buscar por intención o decisiones</label>
        <input
          id="memory-search-input"
          ref={searchInput}
          aria-describedby="memory-search-scope"
          type="search"
          value={queryText}
          disabled={busy}
          placeholder="Ej. ¿qué decisiones quedaron implementadas o propuestas?"
          onChange={e => { setQueryText(e.target.value); setSearchResult(null); }}
        />
        <p className="meta" id="memory-search-scope">Buscarás en «{scope}» dentro del historial ya importado.</p>
        <div className="memory-search-options">
        <label>Tipo de fragmento
        <select
          aria-label="Filtrar por tipo de fragmento"
          value={kindFilter}
          disabled={busy}
          onChange={e => { setKindFilter(e.target.value as ContextMemoryKind | 'all'); setSearchResult(null); }}
        >
          <option value="all">Todos los tipos</option>
          <option value="implemented-fact">Implementación afirmada</option>
          <option value="proposal">Propuesta / plan</option>
          <option value="decision">Decisión</option>
          <option value="question">Pregunta</option>
        </select></label>
        <label>Cliente de origen
        <ModelPicker
          aria-label="Filtrar por cliente"
          value={providerFilter}
          disabled={busy}
          onChange={e => { setProviderFilter(e.target.value as ContextMemoryProvider | 'all'); setSearchResult(null); }}
        >
          <option value="all">Todos los clientes</option>
          <ModelChoice value="claude-code">Claude Code</ModelChoice>
          <ModelChoice value="codex">Codex</ModelChoice>
          <ModelChoice value="antigravity">Antigravity</ModelChoice>
          <ModelChoice value="opencode">OpenCode</ModelChoice>
          <ModelChoice value="gemini">Gemini CLI</ModelChoice>
        </ModelPicker></label>
        <button type="submit" className="button" disabled={busy || !queryText.trim()} data-testid="memory-search-btn">
          Buscar en memoria
        </button>
        </div>
      </form>

      {searchResult && (
        <div className="acp-entry" style={{ marginTop: 10 }} data-testid="memory-search-results">
          <div className="acp-entry-heading">
            <h4>Resultados ({searchResult.hits.length} de {searchResult.totalMatches})</h4>
            <span className="acp-badge">
              {searchResult.intents.length > 0 ? `Intención: ${searchResult.intents.join(', ')}` : 'Búsqueda léxica'}
            </span>
          </div>
          {searchResult.hits.length === 0 ? (
            <p className="meta">Sin coincidencias para «{searchResult.query}». Comprueba el proyecto o prueba con menos filtros.</p>
          ) : (
            <ul className="org-tasks">
              {searchResult.hits.map((hit, index) => (
                <li key={`${hit.messageKey}:${index}`}>
                  <strong>[{kindLabels[hit.kind]}] {hit.text}</strong>
                  {hit.provisional && <span>Asociación provisional</span>}
                  <SourceCitation citation={hit} onOpen={openCitation} />
                  <Evidence value={hit.verification} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {snapshot && resume && resume.projectId === resolvedProjectId && (
        <>
          <ProjectMemorySummary key={`${resume.projectId}:${resumeOffset}`} resume={resume} decisions={decisions?.projectId === resolvedProjectId ? decisions : undefined} onOpen={openCitation} />
          {page && resume.messageCount > page.size && (
            <nav aria-label="Páginas del resumen de memoria">
              <span>Mensajes {page.offset + 1}–{page.offset + resume.chronology.length} de {resume.messageCount}</span>
              <button type="button" className="button" disabled={page.offset === 0}
                onClick={() => showResumePage(Math.max(0, page.offset - page.size))}>Página anterior</button>
              <button type="button" className="button" disabled={page.nextOffset === null}
                onClick={() => showResumePage(page.nextOffset)}>Página siguiente</button>
            </nav>
          )}
        </>
      )}

      {snapshot && snapshot.conversations.length > 0 && (
        <div style={{ display: 'grid', gap: 8, marginTop: 12 }} data-testid="memory-conversations">
          <h4 id="memory-classify" tabIndex={-1}>Conversaciones indexadas y clasificación</h4>
          <p className="meta">La lista abarca todos los proyectos. Corrige una conversación completa o revisa cada mensaje por separado.</p>
          <ul className="org-tasks">
            {snapshot.conversations.slice(0, conversationLimit).map(conv => {
              const selectedTarget = reassignments[conv.key] ?? conv.classification.projectId ?? '';
              return (
                <li key={conv.key} data-testid={`memory-conv-${conv.sessionId}`}>
                  <strong>{conv.title || conv.sessionId}</strong>
                  <span>
                    <ModelLabel id={conv.provider}>{conv.provider}</ModelLabel> · {conv.messageCount} mensajes · {reasonLabels[conv.classification.matchReason] ?? conv.classification.matchReason} · {conv.authority === 'imported-untrusted' ? 'material importado de referencia' : conv.authority}
                  </span>
                  <span>{conv.projectIds.map(id => availableProjects.find(project => project.id === id)?.name ?? id ?? 'Sin proyecto').join(' · ')}
                    {conv.provisionalMessages > 0 && ` · Asociación provisional en ${conv.provisionalMessages} mensajes`}
                  </span>
                  <div className="acp-actions" style={{ marginTop: 6 }}>
                    <button type="button" className="button" onClick={() => setBrowse({ conversationKey: conv.key, offset: 0 })}>
                      Consultar mensajes y corregir asignaciones
                    </button>
                    <select
                      aria-label={`Asignar proyecto a ${conv.title || conv.sessionId}`}
                      value={selectedTarget}
                      disabled={busy}
                      onChange={e =>
                        setReassignments(current => ({ ...current, [conv.key]: e.target.value }))
                      }
                    >
                      <option value="">Sin proyecto asignado</option>
                      {listedProjects.map(project => (
                        <option key={project.id} value={project.id}>
                          {project.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      data-testid={`memory-reassign-${conv.sessionId}`}
                      onClick={() => handleReassign(conv.key, conv.classification.projectId)}
                    >
                      Reasignar proyecto
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {conversationLimit < snapshot.conversations.length && <button type="button" className="button"
            onClick={() => setConversationLimit(conversationLimit + 10)}>Ver más conversaciones</button>}
        </div>
      )}
      {browse && <section className="acp-entry" aria-labelledby="memory-originals">
        <h4 id="memory-originals" ref={originalHeading} tabIndex={-1}>{browse.messageKey ? 'Mensaje citado' : 'Mensajes de la conversación'}</h4>
        {originals ? <ul className="org-tasks">{originals.hits.map(hit => <li key={hit.messageKey}>
          <strong style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{hit.text}</strong>
          {hit.truncated && <span>Extracto del mensaje original</span>}
          <span><ModelLabel id={hit.provider}>{hit.provider}</ModelLabel> · {hit.sourcePath}:{hit.lineNumber} · {hit.timestamp ?? 'Sin fecha en la fuente'} · {hit.authority}</span>
          {hit.provisional && <span>Asociación provisional</span>}
          <div className="acp-actions">
            <select aria-label={`Proyecto del mensaje en la línea ${hit.lineNumber}`} disabled={busy}
              value={reassignments[hit.messageKey] ?? hit.projectId ?? ''}
              onChange={e => setReassignments(current => ({ ...current, [hit.messageKey]: e.target.value }))}>
              <option value="">Sin proyecto asignado</option>
              {listedProjects.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <button type="button" className="button" disabled={busy}
              onClick={() => handleReassign(hit.conversationKey, hit.projectId, hit.messageKey)}>Reasignar mensaje</button>
          </div>
        </li>)}</ul> : <p>Consultando mensajes…</p>}
        <div className="acp-actions">
          {browse.messageKey && <button type="button" className="button"
            onClick={() => setBrowse({ conversationKey: browse.conversationKey, offset: 0 })}>Ver conversación</button>}
          {browse.offset > 0 && <button type="button" className="button"
            onClick={() => setBrowse({ ...browse, offset: browse.offset - 10 })}>Anteriores</button>}
          {originals && browse.offset + originals.hits.length < originals.totalMatches && <button type="button" className="button"
            onClick={() => setBrowse({ ...browse, offset: browse.offset + 10 })}>Siguientes</button>}
          <button type="button" className="button" onClick={() => setBrowse(null)}>Cerrar mensajes</button>
        </div>
      </section>}
    </section>
  );
}
