import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ExtensionScope } from '../../../../../packages/contracts/src/local-extensions.ts';
import type { OrganizationSnapshot } from '../../../../../packages/contracts/src/organization.ts';
import { ActionIcon } from './icons.tsx';
import { useLiveAnnounce } from './use-live-announce.ts';

export function extensionError(cause: unknown, fallback: string) {
  if (!(cause instanceof Error) || !cause.message.trim()) return fallback;
  return cause.message.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/i, '').slice(0, 420);
}

export function useScopeDirectory() {
  const [snapshot, setSnapshot] = useState<OrganizationSnapshot | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setError('');
    void window.arconte.organization.snapshot().then(next => {
      if (current) setSnapshot(next);
    }).catch(cause => {
      if (current) setError(extensionError(cause, 'No se pudieron cargar las organizaciones y los proyectos.'));
    });
    return () => { current = false; };
  }, [attempt]);
  return { snapshot, error, retry: () => setAttempt(value => value + 1) };
}

export function scopeName(scope: ExtensionScope, graph: OrganizationSnapshot | null) {
  if (scope.mode === 'pending') return 'Por asignar';
  if (scope.mode === 'global') return 'En todo ARCONTE';
  const ids = [...scope.organizationIds, ...scope.projectIds];
  const names = ids.map(id => graph?.entities.find(e => e.id === id)?.name).filter(Boolean);
  if (names.length === ids.length && names.length <= 2) return names.join(' y ');
  return [scope.organizationIds.length && formatCount(scope.organizationIds.length, 'organización', 'organizaciones'),
    scope.projectIds.length && formatCount(scope.projectIds.length, 'proyecto', 'proyectos')].filter(Boolean).join(' y ');
}

export function formatCount(count: number, singular: string, plural: string) {
  return count + ' ' + (count === 1 ? singular : plural);
}

export function matchesDestination(scope: ExtensionScope, destination: string, graph: OrganizationSnapshot | null) {
  if (!destination) return true;
  if (destination === 'pending' || destination === 'global') return scope.mode === destination;
  if (scope.mode === 'global') return true;
  if (scope.mode === 'pending') return false;
  return scope.projectIds.includes(destination) || scope.organizationIds.includes(destination) ||
    !!graph?.relations.some(link => link.childId === destination && scope.organizationIds.includes(link.parentId)
      && graph.entities.some(entity => entity.id === link.parentId && !entity.archivedAt));
}

export function ExtensionDialog({ title, subtitle, children, footer, onClose, busy = false, compact = false }: {
  title: string; subtitle?: string; children: ReactNode; footer: ReactNode;
  onClose: () => void; busy?: boolean; compact?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const subtitleId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    heading.current?.focus();
    return () => {
      element.close();
      if (invoker?.isConnected) invoker.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={subtitle ? subtitleId : undefined}
    className={'extension-dialog' + (compact ? ' extension-compact' : '')}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="extension-dialog-layout">
      <header className="extension-heading"><div><h2 id={titleId} ref={heading} tabIndex={-1}>{title}</h2>
        {subtitle && <p id={subtitleId}>{subtitle}</p>}</div>
        <button type="button" className="button extension-close" aria-label="Cerrar diálogo" disabled={busy} onClick={onClose}><ActionIcon name="close" /></button>
      </header>
      <div className="extension-dialog-body">{children}</div>
      <footer className="extension-dialog-footer">{footer}</footer>
    </div>
  </dialog>;
}

export function ScopeDialog({ scope, directory, label, requireScope = false, busy = false, error, onCancel, onSave }: {
  scope: ExtensionScope; directory: ReturnType<typeof useScopeDirectory>; label: string; requireScope?: boolean;
  busy?: boolean; error?: string; onCancel: () => void; onSave: (scope: ExtensionScope) => void;
}) {
  const [mode, setMode] = useState(scope.mode);
  const [selection, setSelection] = useState(() => scope.mode === 'selected'
    ? { organizationIds: scope.organizationIds, projectIds: scope.projectIds } : { organizationIds: [] as string[], projectIds: [] as string[] });
  const announce = useLiveAnnounce();
  const groupId = useId();
  const graph = directory.snapshot;
  const entities = (graph?.entities ?? []).filter(entity => !entity.archivedAt);
  const organizations = entities.filter(entity => entity.kind === 'organization');
  const projects = entities.filter(entity => entity.kind === 'project');
  const { organizationIds: selectedOrganizations, projectIds: selectedProjects } = selection;
  const activeOrganizations = new Map(organizations.filter(e => selectedOrganizations.includes(e.id)).map(e => [e.id, e.name]));
  const inherited = new Map<string, string[]>();
  for (const link of graph?.relations ?? []) {
    if (!activeOrganizations.has(link.parentId)) continue;
    const names = inherited.get(link.childId) ?? [];
    names.push(activeOrganizations.get(link.parentId)!);
    inherited.set(link.childId, names);
  }
  const direct = projects.filter(e => selectedProjects.includes(e.id) && !inherited.has(e.id)).map(e => e.id);
  const effective = projects.filter(e => direct.includes(e.id) || inherited.has(e.id)).length;
  const unavailable = graph && (selectedOrganizations.some(id => !organizations.some(e => e.id === id))
    || selectedProjects.some(id => !projects.some(e => e.id === id)));
  const chosen: ExtensionScope = mode === 'selected'
    ? { mode, organizationIds: [...activeOrganizations.keys()], projectIds: direct } : { mode };
  const valid = mode === 'selected' ? !!graph && (activeOrganizations.size > 0 || direct.length > 0)
    : mode === 'global' || !requireScope;
  function toggle(id: string, which: 'organizationIds' | 'projectIds') {
    const current = which === 'organizationIds' ? selectedOrganizations : selectedProjects;
    const ids = current.includes(id) ? current.filter(i => i !== id) : [...current, id];
    setSelection(previous => ({ ...previous, [which]: ids }));
  }
  return <ExtensionDialog compact title="Alcance de uso" subtitle={label} busy={busy} onClose={onCancel}
    footer={<><button className="button" type="button" disabled={busy} onClick={onCancel}>Cancelar</button>
      <button className="button primary" type="button" disabled={busy || !valid} onClick={() => onSave(chosen)}>
        {busy ? 'Guardando…' : requireScope ? 'Guardar y activar' : 'Guardar alcance'}</button></>}>
    <fieldset className="extension-scope" disabled={busy}>
      <legend className="visually-hidden">Dónde se podrá usar</legend>
      <label className="extension-choice"><input type="radio" name={groupId} checked={mode === 'global'} onChange={() => setMode('global')} />
        <span><strong>En todo ARCONTE</strong><small>Disponible para los agentes de escritorio compatibles en todos tus proyectos.</small></span></label>
      <label className="extension-choice"><input type="radio" name={groupId} checked={mode === 'selected'} onChange={() => setMode('selected')} />
        <span><strong>Solo en organizaciones o proyectos elegidos</strong><small>Una organización incluye sus proyectos actuales y futuros.</small></span></label>
      {mode === 'selected' && <div className="extension-destinations">
        {directory.error && <p role="alert">{directory.error} <button className="extension-link" type="button" onClick={directory.retry}>Reintentar</button></p>}
        {!graph && !directory.error && <p role="status" aria-live={announce ? 'polite' : 'off'}>Cargando destinos…</p>}
        {graph && <>
          {organizations.length > 0 && <fieldset><legend>Organizaciones</legend>{organizations.map(entity =>
            <label className="extension-check" key={entity.id}><input type="checkbox" checked={activeOrganizations.has(entity.id)}
              onChange={() => toggle(entity.id, 'organizationIds')} />{entity.name}</label>)}</fieldset>}
          {projects.length > 0 && <fieldset><legend>Proyectos</legend>{projects.map(entity =>
            <label className="extension-check" key={entity.id}><input type="checkbox" disabled={inherited.has(entity.id)}
              checked={inherited.has(entity.id) || selectedProjects.includes(entity.id)} onChange={() => toggle(entity.id, 'projectIds')} />
              <span>{entity.name}{inherited.has(entity.id) && <small>Incluido por {inherited.get(entity.id)!.join(', ')}</small>}</span></label>)}</fieldset>}
          {!organizations.length && !projects.length
            ? <p>Agrega una organización o un proyecto en Organización para poder elegirlo aquí.</p>
            : <p role="status" aria-live={announce ? 'polite' : 'off'}>{formatCount(effective, 'proyecto incluido', 'proyectos incluidos')}</p>}
          {unavailable && <p>Al guardar se retirarán del alcance los destinos archivados o ausentes.</p>}
        </>}
      </div>}
      {!requireScope && <label className="extension-choice"><input type="radio" name={groupId} checked={mode === 'pending'} onChange={() => setMode('pending')} />
        <span><strong>Por asignar</strong><small>Se guarda en la biblioteca y queda pendiente de activación.</small></span></label>}
    </fieldset>
    {error && <p className="form-error" role="alert">{error}</p>}
  </ExtensionDialog>;
}
