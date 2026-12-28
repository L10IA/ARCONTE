import { composerKey } from './ui/composer-key.ts';
import { useProjectCommands, type ProjectCommand } from './chat-commands.tsx';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { AcpProjectEntry } from '../../../../packages/contracts/src/acp-workspace.ts';
import { cliAgentModels } from '../../../../packages/contracts/src/cli-agent-project.ts';
import type { CodexModelsCatalog } from '../../../../packages/contracts/src/codex-project.ts';
import { chatDefaultModel, effortLabel } from '../../../../packages/contracts/src/model-effort.ts';
import { EffortPicker, useChatEffort } from './chat-effort.tsx';
import type { ChatWorkAction, ChatWorkItem, ChatWorkSnapshot, WorkAgent, WorkJob } from '../../../../packages/contracts/src/chat-work.ts';
import { ActionIcon, ArconteMark } from './ui/icons.tsx';
import { ModelChoice, ModelLabel, ModelPicker } from './ui/model-identity.tsx';
import { DecisionButton } from './ui/decision-button.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import { modeNames, type ChatMode } from './chat-work-modes.tsx';
import { inProgress, useChatWork } from './use-chat-work.ts';
import { ContextUsage } from './studios/savings/ContextUsage.tsx';

const names = { codex: 'Codex', 'claude-code': 'Claude Code' };
const labels = {
  planning: 'Preparando el reparto', ready: 'Plan para revisar', running: 'Trabajo en curso', review: 'Revisa las propuestas',
  done: 'Encargo terminado', failed: 'No se completó el encargo', cancelling: 'Cancelación solicitada', cancelled: 'Encargo cancelado',
};
const jobLabels = {
  planned: 'Propuesto', waiting: 'En espera', running: 'En curso', done: 'Informe listo', failed: 'Sin completar', cancelled: 'Cancelado',
};
const actionLabels = { write: 'Modificar archivo', check: 'Comprobar sintaxis', json: 'Validar JSON', test: 'Ejecutar prueba con Node' };
const actionStates = {
  pending: 'Sin decidir', reviewing: 'En revisión', running: 'En curso', done: 'Completada',
  rejected: 'Rechazada', failed: 'No completada', cancelled: 'Cancelada',
};
const hints = {
  individual: 'Elige quién hará el trabajo. Revisa su encargo antes de enviarlo.',
  mentions: 'Escribe el contexto común al principio. Después de cada @agente, indica su tarea. Puedes repartir hasta ocho trabajos.',
  auto: 'El coordinador recibirá el objetivo y las fuentes cuando lo autorices. Podrás editar el reparto antes de iniciar las tareas.',
};
const examples = {
  individual: 'Revisa el formulario de acceso y propón un cambio para que el error sea claro.',
  mentions: 'Revisa el acceso en móvil. @Codex revisa el foco del teclado. @Claude comprueba los mensajes de error.',
  auto: 'Quiero mejorar la pantalla de acceso. Reparte la revisión del formulario y de sus pruebas.',
};
export type PlanEdit = { id: string; jobs: WorkJob[] };
export type WorkDraft = {
  prompt: string; files: string; agent: WorkAgent;
  models?: Partial<Record<WorkAgent, string>>; edit?: PlanEdit; pendingEdit?: PlanEdit;
  /** Encargo terminado que se dejó para volver al borrador. */
  closed?: string;
};
export type WorkDrafts = Record<string, WorkDraft>;
type Props = {
  onCommand: ProjectCommand;
  workTarget?: { workId?: string; mode?: ChatMode };
  project: AcpProjectEntry; mode: Exclude<ChatMode, 'live'>; active: boolean; select: (mode: ChatMode) => void;
  drafts: WorkDrafts; setDrafts: Dispatch<SetStateAction<WorkDrafts>>; initialAgent: WorkAgent;
  transfer?: string; clearTransfer: () => void; contextOpen: boolean; codexModels?: CodexModelsCatalog;
};

function AgentChoice({ agent, change, label, disabled }: {
  agent: WorkAgent; change: (agent: WorkAgent) => void; label: string; disabled: boolean;
}) {
  return <label>{label}<ModelPicker aria-label={label} value={agent} disabled={disabled} onChange={event => change(event.currentTarget.value as WorkAgent)}>
    <ModelChoice value="codex">Codex</ModelChoice><ModelChoice value="claude-code">Claude Code</ModelChoice>
  </ModelPicker></label>;
}

function PlanEditor({ jobs, update, finish, close }: {
  jobs: WorkJob[]; update: (value: WorkJob[]) => void; finish: () => void; close: () => void;
}) {
  const invalid = jobs.some(job => !job.instruction.trim() || job.instruction.length > 8000);
  function patch(index: number, changes: Partial<WorkJob>) {
    update(jobs.map((job, i) => i === index ? { ...job, ...changes } : job));
  }
  return <div className="cw-body" onKeyDown={e => { if (e.key === 'Escape') close(); }}>
    {jobs.map((job, i) => <div key={i} className="cw-edit">
      <AgentChoice agent={job.agent} label={'Responsable ' + (i + 1)} change={agent => patch(i, { agent })} disabled={false} />
      <label>Trabajo {i + 1}<textarea aria-label={'Trabajo ' + (i + 1)} rows={2} maxLength={8000} value={job.instruction}
        onChange={e => patch(i, { instruction: e.currentTarget.value })} /></label>
    </div>)}
    {invalid && <p className="acp-warning">Completa la instrucción de cada trabajo.</p>}
    <div className="cw-tools">
      <button type="button" className="button" onClick={close}>Descartar edición</button>
      <button type="button" className="button primary" disabled={invalid} onClick={finish}>Guardar reparto</button>
    </div>
  </div>;
}

function ProposalAction({ action, disabled, decide }: {
  action: ChatWorkAction; disabled: boolean; decide: (allow: boolean) => void;
}) {
  return <div className="cw-action" data-testid="work-action">
    <strong>{actionLabels[action.kind]}</strong>
    <code>{action.path}</code>
    <span className="acp-note">{actionStates[action.status]}</span>
    {action.result && <pre>{action.result}</pre>}
    {action.status === 'pending' && <>
      <p>{action.kind === 'test' ? 'Solo autoriza una prueba de confianza. Node ejecutará una copia del archivo sin dependencias locales.' :
        action.kind === 'write' ? 'Compara el contenido en la ventana de ARCONTE antes de autorizar la escritura.' :
        'Confirma esta comprobación en la ventana de ARCONTE.'}</p>
      <div className="cw-tools">
        <DecisionButton decision="deny" disabled={disabled} onClick={() => decide(false)}>Rechazar</DecisionButton>
        <DecisionButton decision="allow" disabled={disabled} onClick={() => decide(true)}>Revisar y decidir</DecisionButton>
      </div>
    </>}
  </div>;
}

function Report({ job, task, index }: { job: ChatWorkItem; task: WorkJob; index: number }) {
  const model = task.agent === job.agent ? job.model : '';
  return <details className="cw-job" data-testid="work-job">
    <summary>
      <span className="cw-number">{index + 1}</span>
      <span className="cw-description"><b>{task.instruction}</b><small><ModelLabel id={model || task.agent}>{names[task.agent]}</ModelLabel>
        {model ? ' · ' + model : ' · Modelo por confirmar'}
        {task.agent === job.agent && job.effort && ' · Esfuerzo solicitado · ' + effortLabel(job.effort)}</small></span>
      <span className="cw-phase" data-status={job.status}>
        <ActionIcon name={job.status === 'done' ? 'check' : job.status === 'running' ? 'play' : 'info'} />{jobLabels[job.status]}
      </span>
    </summary>
    <div className="cw-body">
      <p className="cw-literal">{task.instruction}</p>
      {job.summary ? <p className="cw-literal">{job.summary}</p> : <p className="acp-note">Todavía no hay informe para este trabajo.</p>}
      <ContextUsage data={job.efficiency} />
    </div>
  </details>;
}

function Activity({ snapshot, error, plan }: { snapshot: ChatWorkSnapshot | null; error?: string; plan?: WorkJob[] }) {
  if (!snapshot) return <p>{error ? 'No se pudo consultar el estado.' : 'Aquí verás el estado de los trabajos del proyecto.'}</p>;
  const at = new Date(snapshot.updatedAt);
  return <>
    <div className="cw-current"><i aria-hidden className="cw-square" /><b>{error ? 'Último estado conocido' : labels[snapshot.status]}</b></div>
    {Number.isFinite(at.valueOf()) && <time dateTime={snapshot.updatedAt}>Actualizado a las {at.toLocaleTimeString('es-MX')}</time>}
    <p>{modeNames[snapshot.mode]}{snapshot.mode === 'auto' && <>{' · Coordina '}<ModelLabel id={snapshot.models?.[snapshot.agent] || snapshot.agent}>{names[snapshot.agent]}</ModelLabel></>}</p>
    {snapshot.jobs.map((job, i) => {
      const agent = plan?.[i]?.agent ?? job.agent;
      const model = agent === job.agent ? job.model : '';
      return <div className="cw-event" key={job.id}>
        <strong>{i + 1} · <ModelLabel id={model || agent}>{names[agent]}</ModelLabel></strong>
        <p>{jobLabels[job.status]}{job.actions.length === 1 ? ' · 1 acción' : job.actions.length > 1 && ' · ' + job.actions.length + ' acciones'}</p>
        {job.actions.some(action=>action.status==='pending') && <p className="ci-decision">Requiere tu decisión</p>}
        {job.summary && <details><summary>Ver informe</summary><p className="cw-literal">{job.summary}</p></details>}
      </div>;
    })}
    {!!snapshot.files.length && <div className="cw-event"><strong>Fuentes seleccionadas</strong>
      {snapshot.files.map(path => <p key={path}>{path}</p>)}</div>}
  </>;
}
export function WorkConversation({ project, mode, active, select, initialAgent, drafts, setDrafts, transfer, clearTransfer, contextOpen, codexModels, workTarget, onCommand }: Props) {
  const { snapshot, act, busy, checked, error, refresh, locked } = useChatWork(project.id, active);
  const announcer = useLiveAnnounce() && active;
  const [activity, setActivity] = useState(false);
  const [editing, setEditing] = useState('');
  const [cancelId, setCancelId] = useState('');
  const [openedTarget,setOpenedTarget] = useState<Props['workTarget']>();
  const locating = !!workTarget && workTarget !== openedTarget && workTarget.mode === mode;
  useEffect(() => {
    if (!locating || !active || !checked || !snapshot || snapshot.id !== workTarget.workId || snapshot.mode !== mode) return;
    update({ closed: undefined });
    setOpenedTarget(workTarget);
  }, [active, checked, locating, mode, snapshot, workTarget]);
  const field = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const focusAfterDecision = useRef<string | null>(null);
  const key = JSON.stringify([project.id, project.root, mode]);
  const draft: WorkDraft = drafts[key] ?? { prompt: '', files: '', agent: initialAgent };
  const codexChoices = Array.from(new Set([codexModels?.effectiveDefaultModel || '',
    ...(codexModels?.models.map(m => m.model || m.id) ?? [])].filter(id => /^[\w][\w.-]{0,126}$/.test(id))));
  const modelMissing = !!draft.models?.codex && !codexChoices.includes(draft.models.codex);
  const codexId = draft.models?.codex || chatDefaultModel('codex');
  const claudeId = draft.models?.['claude-code'] || chatDefaultModel('claude-code');
  const codex = useChatEffort(project.id, 'codex', modelMissing ? '' : codexId, codexModels);
  const claude = useChatEffort(project.id, 'claude-code', claudeId);
  const efforts = { ...(codex.value ? { codex: codex.value } : {}), ...(claude.value ? { 'claude-code': claude.value } : {}) };
  function update(patch: Partial<WorkDraft>) {
    setDrafts(all => ({ ...all, [key]: { ...(all[key] ?? draft), ...patch } }));
  }
  const request = snapshot?.mode === mode && (snapshot.id !== draft.closed || inProgress(snapshot)) ? snapshot : null;
  const other = snapshot && inProgress(snapshot) && snapshot.mode !== mode ? snapshot : null;
  const terminal = request && !inProgress(request);
  const deciding = request?.jobs.some(job =>
    job.actions.some(a => a.status === 'reviewing' || a.status === 'running'));
  const canStop = request && !terminal && request.status !== 'cancelling';
  const jobs = request && draft.edit?.id === request.id ? draft.edit.jobs :
    request?.jobs.map(({ agent, instruction }) => ({ agent, instruction })) ?? [];
  const done = request?.jobs.filter(job => job.status === 'done').length ?? 0;
  const ready = request?.status === 'ready';
  const pendingEdit = ready && draft.pendingEdit?.id === request.id ? draft.pendingEdit : undefined;
  const edit = ready && (editing === request.id || !!pendingEdit);
  const cancelKey = request ? request.id + ':' + request.status : '';
  const confirmStop = canStop && cancelId === cancelKey;
  const paths = draft.files.split(/\r?\n/).map(path => path.trim()).filter(Boolean);
  const invalid = paths.length > 8 || new Set(paths.map(path => path.toLowerCase().replaceAll('\\', '/'))).size !== paths.length ||
    paths.some(path => path.length > 512 || /^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(path));
  const incoming = mode !== 'direct' ? transfer : undefined;
  const conflict = !!incoming && (!!draft.files.trim() || (!!draft.prompt && incoming !== draft.prompt));
  const prompt = incoming && !conflict ? incoming : draft.prompt;
  const commands=useProjectCommands({
    text:prompt, active:active && mode!=='direct' && !request && !other, locked:!!busy || conflict,
    canHelp:false, editor:field, projectId:project.id, scope:JSON.stringify([key,draft.agent,draft.models,draft.files]),
    setText:value=>{update({prompt:value}); if(incoming) clearTransfer();}, open:onCommand, max:8000,
  });
  const valid = commands.reserved ? commands.allowed :
    !locked && !other && !conflict && !invalid && !modelMissing && !!prompt.trim() && prompt.length <= 8000;
  const waiting = busy || (error ? 'Estado no disponible' : !checked ? 'Consultando el encargo…' : '');
  const count = jobs.length === 1 ? (done ? 'Informe listo' : 'Informe pendiente') : done + ' de ' + jobs.length + ' informes';
  const status = waiting || (request ? labels[request.status] + (jobs.length ? ' · ' + count : '') : '');

  useLayoutEffect(() => {
    const id = focusAfterDecision.current;
    if (!id) return;
    if (!active || !request || error) { focusAfterDecision.current = null; return; }
    const action = request.jobs.flatMap(job => job.actions).find(a => a.id === id);
    if (action?.status === 'pending') return;
    focusAfterDecision.current = null;
    // Only repair focus lost when the review buttons actually disappear.
    if (action && document.activeElement === document.body) panel.current?.querySelector<HTMLElement>('[data-work-status]')?.focus();
  }, [active, request, error]);

  useEffect(() => {
    if (incoming && !conflict && !request && active && checked) {
      update({ prompt: incoming });
      clearTransfer();
    }
  }, [incoming, conflict, request, active, checked]);

  useEffect(() => { setActivity(false); setEditing(''); setCancelId(''); }, [mode, active, request?.id]);
  useEffect(() => {
    if (!canStop || request?.status === 'review') setCancelId('');
    if (!ready) setEditing('');
  }, [request?.status, ready, canStop]);

  if (locating) {
    if (error) return <p className="acp-warning" role="alert">{error}
      <button className="button" type="button" onClick={refresh}>Consultar estado</button></p>;
    if (!checked || (snapshot?.id === workTarget.workId && snapshot?.mode === mode)) {
      return <p role="status">Buscando el encargo…</p>;
    }
    return <p className="acp-warning" role="alert">Ese encargo ya no está disponible. Aquí se conserva el último encargo del proyecto.
      <button className="button" type="button" onClick={() => setOpenedTarget(workTarget)}>Ver estado actual</button></p>;
  }
  // Keep observing the same job while the user consults Directo. There is no
  // second tracker and selecting this notice cannot launch or repeat anything.
  if (mode === 'direct') {
    if (!snapshot || !inProgress(snapshot)) return null;
    return <div className="cw-hint" data-testid="work-notice">
      <span aria-hidden className="cw-square" />
      <span role="status" aria-live={announcer ? 'polite' : 'off'}>
        {modeNames[snapshot.mode]} · {waiting || labels[snapshot.status]}
      </span>
      <button type="button" className="button" onClick={() => select(snapshot.mode)}>Ver encargo</button>
    </div>;
  }
  function focusNext(selector: string) {
    requestAnimationFrame(() => {
      const target = panel.current?.querySelector<HTMLElement>(selector);
      if (target?.getClientRects().length) target.focus();
    });
  }
  function dismissStop() {
    setCancelId('');
    focusNext('[data-testid="work-cancel"]');
  }
  function takeTransfer(text: string) {
    update({ prompt: text, ...(conflict ? { files: '' } : {}) });
    clearTransfer();
    field.current?.focus();
  }
  function addMention(name: string) {
    const input = field.current;
    if (!input) return;
    const start = input.selectionStart, end = input.selectionEnd;
    const before = prompt.slice(0, start).replace(/(^|[\s,;:])@[\w-]*$/, '$1');
    const prefix = before + (before && !/\s$/.test(before) ? ' ' : '') + name + ' ';
    const next = prefix + prompt.slice(end);
    if (next.length > 8000) return;
    takeTransfer(next);
    requestAnimationFrame(() => { if (input.isConnected) input.setSelectionRange(prefix.length, prefix.length); });
  }
  function prepare() {
    if (!valid || request || mode === 'direct') return;
    if (commands.handle()) return;
    update({ prompt, edit: undefined, pendingEdit: undefined });
    clearTransfer();
    const models = Object.fromEntries(Object.entries(draft.models ?? {}).filter(([, id]) => id));
    if (codex.value) models.codex = codexId;
    if (claude.value) models['claude-code'] = claudeId;
    void act(mode === 'auto' ? 'Esperando al coordinador…' : 'Preparando el encargo…', null, api =>
      api.prepare({ projectId: project.id, mode, prompt: prompt.trim(), files: paths, agent: draft.agent,
        ...(Object.keys(models).length ? { models } : {}), ...(Object.keys(efforts).length ? { efforts } : {}) }));
  }
  function decide(id: string, allow: boolean) {
    if (!request || locked || deciding || request.status !== 'review' || confirmStop) return;
    focusAfterDecision.current = id;
    void act(allow ? 'Revisa la acción en la ventana de ARCONTE.' : 'Descartando propuesta…', request.id, api =>
      api.decide(project.id, request.id, id, allow));
  }
  function resumeDraft() {
    if (!request) return;
    update({ closed: request.id });
    requestAnimationFrame(() => field.current?.focus());
  }
  const annotation = <div className="cw-feed"><Activity snapshot={snapshot} error={error} plan={ready ? jobs : undefined} /></div>;
  return <div className={'chat-layout cw-layout' + (contextOpen ? ' with-chat-context' : '')}
    data-testid="work-conversation" onKeyDown={event => {
      if (event.key === 'Escape' && confirmStop) { event.preventDefault(); dismissStop(); }
    }}>
    <section ref={panel} className="chat-center" aria-label={'Encargos de ' + project.name}>
      <div className="cw-tools cw-top">
        <h2><ArconteMark size={22} />{modeNames[mode]}</h2>
        {contextOpen && <button type="button" className="button cw-activity-link"
          onClick={() => document.getElementById('chat-context-heading')?.focus()}><ActionIcon name="history" />Ver actividad</button>}
        {!contextOpen && <button type="button" className="button" aria-expanded={activity} data-testid="work-activity"
          onClick={() => setActivity(v => !v)}><ActionIcon name="history" />Actividad</button>}
      </div>
      {!contextOpen && activity && annotation}
      <span role="status" aria-live={announcer ? 'polite' : 'off'} className="visually-hidden">{status}</span>
      {waiting && !error && <p className="acp-note">{waiting}</p>}
      {error && <div role="alert" className="acp-warning">{error}
        <button className="button" type="button" onClick={refresh} disabled={!!busy}>Consultar estado</button></div>}
      {other && <div className="cw-hint">Ya tienes un encargo abierto en {modeNames[other.mode]}. Conserva este borrador mientras terminas el anterior.
        <button className="button" type="button" onClick={() => select(other.mode)}>Ver encargo</button></div>}
      {!request ? <>
        <div className="cw-intro">
          <h3>{mode === 'auto' ? '¿Qué debe organizar el coordinador?' : mode === 'mentions' ? '¿Cómo quieres repartir el trabajo?' : '¿Qué quieres delegar?'}</h3>
          <p>{hints[mode]}</p>
          {mode==='mentions' && <p className="ci-example">Ejemplo · @Codex revisa el formulario. @Claude prepara una prueba.</p>}
          {!prompt && <button type="button" className="chat-example" onClick={() => takeTransfer(examples[mode])}>
            <ActionIcon name="rename" />{examples[mode]}</button>}
        </div>
        {conflict && <div className="cw-hint">Ya tienes un borrador en {mode === 'mentions' ? 'Menciones' : modeNames[mode]}. Reemplazarlo también quitará las fuentes seleccionadas. El original seguirá en Directo.
          <button type="button" className="button" onClick={clearTransfer}>Mantener borrador</button>
          <button type="button" className="button" onClick={() => takeTransfer(incoming)}>Reemplazar con el texto de Directo</button></div>}
        <form className="chat-composer cw-compose" onSubmit={e => { e.preventDefault(); prepare(); }}>
          {mode === 'mentions' && <div className="cw-tools">
            {['@Codex', '@Claude'].map(name => <button key={name} className="button" type="button" disabled={!!busy || conflict}
              onClick={() => addMention(name)}><ModelLabel id={name.slice(1)}>{name}</ModelLabel></button>)}
            <span className="acp-note">Insertar agente</span>
          </div>}
          <textarea rows={3} data-testid="work-prompt" aria-keyshortcuts="Control+Enter Shift+Enter"
            onKeyDown={event => composerKey(event, valid)} aria-label="Objetivo del encargo" ref={field} value={prompt} readOnly={!!busy || conflict}
            placeholder={mode === 'mentions' ? '@Codex revisa… @Claude corrige…' : 'Describe el resultado que necesitas…'}
            maxLength={8000} onChange={e => { update({ prompt: e.target.value }); if (incoming) clearTransfer(); }} />
          {commands.controls}
          {prompt.length > 8000 && <p role="alert">Reduce el mensaje a 8.000 caracteres antes de continuar.</p>}
          <p className="acp-note">Enter para preparar · Ctrl + Enter para un salto de línea</p>
          <div className="cw-options">
            <details className="cw-sources">
              <summary><ActionIcon name="folder" />Fuentes del proyecto · {paths.length} de 8</summary>
              <label>Rutas relativas, una por línea. Hasta 48 KiB en total.
                <textarea rows={2} readOnly={!!busy || conflict} data-testid="work-files" value={draft.files} maxLength={4200}
                  placeholder="src/acceso.ts" onChange={e => update({ files: e.target.value })} /></label>
            </details>
            <details className="cw-sources">
              <summary><ActionIcon name="settings" />Modelos · {draft.models?.codex || draft.models?.['claude-code']
                ? Object.values(draft.models).filter(Boolean).map((id, i) => <Fragment key={id}>
                  {i > 0 && ' · '}<ModelLabel id={id}>{id}</ModelLabel>
                </Fragment>) : 'Predeterminados'}
                {codex.value && ' · Codex · ' + effortLabel(codex.value)}
                {claude.value && ' · Claude · ' + effortLabel(claude.value)}</summary>
              <div className="cw-models">
                <div>
                <label>Codex<ModelPicker aria-label="Modelo de Codex" disabled={!!busy} value={draft.models?.codex ?? ''}
                  onChange={e => update({ models: { ...draft.models, codex: e.currentTarget.value } })}>
                  <ModelChoice value="" model={chatDefaultModel('codex')}>Predeterminado</ModelChoice>
                  {modelMissing && <option value={draft.models?.codex} disabled>Revisa el modelo</option>}
                  {codexChoices.map(id => <ModelChoice key={id} value={id}>{id}</ModelChoice>)}
                </ModelPicker></label>
                <EffortPicker testId="work-effort-codex" setting={codex} disabled={!!busy} />
                </div>
                <div>
                <label>Claude Code<ModelPicker aria-label="Modelo de Claude Code" disabled={!!busy} value={draft.models?.['claude-code'] ?? ''}
                  onChange={e => update({ models: { ...draft.models, 'claude-code': e.currentTarget.value } })}>
                  <ModelChoice value="" model={chatDefaultModel('claude-code')}>Predeterminado</ModelChoice>
                  {cliAgentModels.claude.map(item => <ModelChoice key={item.id} value={item.id}>{item.name}</ModelChoice>)}
                </ModelPicker></label>
                <EffortPicker testId="work-effort-claude" setting={claude} disabled={!!busy} />
                </div>
              </div>
              <p className="acp-note">El esfuerzo se recuerda por proyecto y modelo. Los niveles altos pueden consumir más tiempo y cuota.</p>
              <p className="acp-note">{codexChoices.length ? 'Puedes elegir un modelo por agente para este reparto.' :
                'Para ver más modelos de Codex, abre Directo y consulta su catálogo.'} Confirma el modelo en cada autorización.</p>
            </details>
          </div>
          {invalid && <p role="alert">Elige hasta ocho rutas distintas dentro del proyecto. Cada ruta admite hasta 512 caracteres.</p>}
          {modelMissing && <p role="alert">El modelo elegido ya no figura en el catálogo de Codex. Elige otro en Modelos.</p>}
          <div className="cw-tools cw-spread">
            {mode !== 'mentions' && <AgentChoice agent={draft.agent} disabled={!!busy} change={agent => update({ agent })}
              label={mode === 'auto' ? 'Coordinador' : 'Agente'} />}
            <button type="submit" className="button primary" data-testid="work-prepare" aria-keyshortcuts="Enter" disabled={!valid}>
              {commands.label ?? (mode === 'auto' ? 'Revisar solicitud al coordinador' : mode === 'individual' ? 'Preparar tarea' : 'Preparar reparto')}<ActionIcon name="send" />
            </button>
          </div>
        </form>
        <p className="cw-note"><ActionIcon name="shield" />{mode === 'auto'
          ? 'El coordinador necesita permiso para recibir tu mensaje y las fuentes. Su consulta puede consumir cuota.'
          : 'Preparar el plan no envía mensajes. Revisarás los destinatarios y las fuentes antes de empezar.'}</p>
      </> : <>
        {incoming && <p className="cw-hint">El texto sigue en Directo. Termina o descarta el encargo actual antes de usar otro mensaje.</p>}
        <div className="chat-question">{request.prompt}</div>
        <div className="cw-sheet" data-testid="work-plan">
          <header className="cw-tools cw-spread">
            <h3 tabIndex={-1} data-work-status>{labels[request.status]}</h3>
            {ready && !edit ? <button className="button" data-testid="work-edit" type="button" disabled={locked || !!confirmStop}
              onClick={() => { setEditing(request.id); focusNext('.cw-edit select'); }}>
              <ActionIcon name="rename" />Editar reparto</button> :
              jobs.length > 0 && <span className="acp-note">{count}</span>}
          </header>
          {request.error && <p className="acp-error" role="alert">{request.error}</p>}
          {request.mode === 'auto' && request.efforts?.[request.agent] &&
            <p className="acp-note">Coordinador · <ModelLabel id={request.models?.[request.agent] || request.agent}>{names[request.agent]}</ModelLabel> · Esfuerzo solicitado · {effortLabel(request.efforts[request.agent])}</p>}
          {request.mode === 'auto' && <ContextUsage planning data={request.efficiency} />}
          {edit ? <PlanEditor key={request.id} jobs={pendingEdit?.jobs ?? jobs}
            update={next => update({ pendingEdit: { id: request.id, jobs: next } })}
            finish={() => { update({ edit: pendingEdit ?? draft.edit, pendingEdit: undefined }); setEditing(''); focusNext('[data-testid="work-edit"]'); }}
            close={() => { update({ pendingEdit: undefined }); setEditing(''); focusNext('[data-testid="work-edit"]'); }} /> :
            request.jobs.map((job, i) => <div key={job.id}>
              <Report task={ready ? jobs[i] ?? job : job} job={job} index={i} />
              {job.actions.map(action => <ProposalAction key={action.id} action={action}
                disabled={locked || deciding === true || request.status !== 'review' || !!confirmStop} decide={allow => decide(action.id, allow)} />)}
            </div>)}
          <footer className="cw-body">
            <p className="acp-note">El seguimiento muestra el último encargo del proyecto y se conserva al cerrar ARCONTE. Los cambios guardados permanecen en tus archivos.</p>
            {ready && !edit && <>
              <p>{request.files.length ? 'Fuentes del encargo · ' + request.files.join(' · ') : 'Sin archivos seleccionados.'}</p>
              <p className="cw-note">Cada envío requiere autorización y puede consumir cuota. Las propuestas de cambio y las pruebas se deciden después, una por una.</p>
            </>}
            {confirmStop ? <>
              <p>¿Descartar lo pendiente? Lo que ya se compartió o ejecutó no se puede retirar.</p>
              <div className="cw-tools">
                <button className="button" type="button" data-testid="work-keep" onClick={dismissStop}>Volver</button>
                <DecisionButton decision="deny" disabled={locked} data-testid="work-confirm-cancel" onClick={() => {
                  setCancelId('');
                  void act('Cancelación solicitada…', request.id, api => api.cancel(project.id, request.id));
                }}>Sí, descartar lo pendiente</DecisionButton>
              </div>
            </> : !edit && <div className="cw-tools cw-spread">
              {canStop && <DecisionButton decision="deny" disabled={locked} data-testid="work-cancel"
                onClick={() => { setCancelId(cancelKey); focusNext('[data-testid="work-keep"]'); }}>
                {ready ? 'Descartar plan' : 'Cancelar encargo'}</DecisionButton>}
              {ready && <button type="button" className="button primary" data-testid="work-launch"
                disabled={locked || !jobs.length || jobs.some(job => !job.instruction.trim())} onClick={() =>
                  void act('Esperando autorización…', request.id, api => api.launch(project.id, request.id, jobs))}>
                <ActionIcon name="shield" />Revisar permisos e iniciar</button>}
              {terminal && <button className="button" type="button" disabled={locked} onClick={resumeDraft}>Volver al borrador</button>}
              {request.status === 'cancelling' && <p>Esperando confirmación de la cancelación.</p>}
            </div>}
          </footer>
        </div>
      </>}
    </section>
    {contextOpen && <aside id="chat-context" className="chat-context" aria-labelledby="chat-context-heading">
      <h2 id="chat-context-heading" tabIndex={-1}>Actividad</h2>
      {annotation}
    </aside>}
  </div>;
}
