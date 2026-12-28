import { composerKey, composerKeys } from './ui/composer-key.ts';
import { useEffect, useId, useRef, useState } from 'react';
import { supervisedAccessNote } from '../../../../packages/contracts/src/agent-capabilities.ts';
import { useProjectCommands, type ProjectCommand } from './chat-commands.tsx';
import { useMentionChoice } from './chat-work-modes.tsx';
import { createPortal } from 'react-dom';
import type { AcpHistoryEntry, AcpProjectEntry, AcpTask, AcpWorkspaceSnapshot, AgentConfig } from '../../../../packages/contracts/src/acp-workspace.ts';
import { parseConversationForm, type ConversationForm } from '../../../../packages/contracts/src/conversation-form.ts';
import { History, PermissionRequest, choices, isReasoning } from './acp-workspace.tsx';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { ChatProvider, type DirectClient } from './chat-provider.tsx';
import { ChatTransfer } from './chat-transfer.tsx';
import type { FormContext } from './conversation-form.tsx';
import type { ChatDestination } from './direct-chat.tsx';
import { agyAnswers, agyDrafts, agyThreads, moveAgyDraft } from './chat-drafts.ts';
import { useKept } from './kept-state.ts';
import { ActionIcon } from './ui/icons.tsx';
import { Signal } from './ui/signal.tsx';
import { ModelChoice, ModelLabel, ModelPicker } from './ui/model-identity.tsx';
import { useDispatchIntent } from './ui/use-dispatch-intent.ts';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import './antigravity-chat.css';

const working = (task: AcpTask) => ['running', 'waiting-permission', 'cancelling'].includes(task.state);

// ACP owns both the option vocabulary and the project preference. Never infer
// a setting from the model name or translate one provider's effort to another.
function reasoningOption(configs: AgentConfig[]) {
  const candidates = configs.filter(isReasoning);
  if (candidates.length !== 1) return;
  const config = candidates[0]!;
  const valid = (text: unknown) => typeof text === 'string' && !!text.trim() && !/[\p{Cc}\p{Cf}]/u.test(text);
  if (!valid(config.id) || ['model', 'mode', '__proto__', 'constructor', 'prototype'].includes(config.id) ||
      config.category === 'model' || config.category === 'mode' ||
      configs.some(other => other !== config && config.id === other.id) ||
      !Array.isArray(config.options) || config.options.some(row => !row || typeof row !== 'object' ||
        ('group' in row && !Array.isArray(row.options)))) return;
  const items = choices(config);
  if (!items.length || items.some(row => !row || !valid(row.value) || !valid(row.name)) ||
      new Set(items.map(row => row.value)).size !== items.length ||
      !items.some(row => row.value === config.currentValue)) return;
  return { id: config.id, value: config.currentValue, items };
}
const labels = {
  ready: 'Listo para empezar', running: 'Trabajando', 'waiting-permission': 'Necesita tu permiso',
  cancelling: 'Cancelando', completed: 'Respuesta recibida', cancelled: 'Cancelada',
  interrupted: 'Interrumpida', failed: 'No completada',
};

function activity(task: AcpTask) {
  if (task.state === 'waiting-permission') return 'Revisa la solicitud en el diálogo de permisos de ARCONTE.';
  if (task.state !== 'running') return labels[task.state];
  const entry = task.history.at(-1);
  if (entry?.kind === 'assistant') return 'Escribiendo la respuesta';
  if (entry?.kind === 'tool') {
    if (entry.data?.status === 'completed') return 'Procesando el resultado';
    if (entry.data?.status === 'failed') return 'La herramienta informó un error';
    return 'Herramienta · ' + entry.text.slice(0, 110);
  }
  return 'Esperando respuesta de Antigravity';
}

// Only the active view polls the local snapshot. No discovery, connection or model change on mount.
function useProjectChat(projectId: string, active: boolean) {
  const [view, setView] = useState<{ id: string; data?: AcpWorkspaceSnapshot; error?: string }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!active || !projectId) { setView(undefined); return; }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const data = await window.arconte.acp.snapshot();
        if (!live) return;
        setView({ id: projectId, data });
        const busy = data.tasks.some(t => t.projectId === projectId && working(t));
        timer = setTimeout(refresh, busy ? 700 : 3000);
      } catch (cause) {
        if (live) setView({ id: projectId, error: stripIpcErrorPrefix(cause, 'No se pudo actualizar el proyecto.') });
      }
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [projectId, active, revision]);
  return { view: view?.id === projectId ? view : undefined, refresh: () => setRevision(i => i + 1) };
}

export function AntigravityChat({ projectId, project, active, client, onClient, note, contextOpen, toolbar, destination, onProjectChat, onMentions, onCommand }: {
  onCommand?: ProjectCommand;
  onMentions?: (text: string) => void;
  projectId: string; project?: AcpProjectEntry; active: boolean; client: DirectClient; onClient: (next: DirectClient) => void; note: string;
  contextOpen?: boolean; toolbar?: HTMLDivElement | null; destination?: ChatDestination | null;
  onProjectChat?: (projectId: string, taskId: string, name: string) => void;
}) {
  const api = window.arconte.acp;
  const { view, refresh } = useProjectChat(projectId, active);
  const [selected, setSelected] = useKept(agyThreads);
  const [drafts, setDrafts] = useKept(agyDrafts);
  const [answers, setAnswers] = useKept(agyAnswers);
  const [pending, setPending] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [showHistory, setShowHistory] = useState(false);
  const [jump, setJump] = useState<ChatDestination | null>(null);
  const dispatch = useDispatchIntent();
  const formIntent = useDispatchIntent();
  const permissionsId = useId();
  const lock = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const announce = useLiveAnnounce() && active;
  const live = announce ? 'polite' : 'off';
  const data = view?.data;
  const current = data?.projects.find(p => p.id === projectId && p.root === project?.root);
  const connection = data?.connections.find(c => c.projectId === projectId);
  const connected = !!current && connection?.state === 'connected';
  const config = connection?.configOptions.find(c => c.category === 'model' || c.id === 'model');
  const gemini = client === 'gemini';
  // Use only the authenticated project's choices. An orchestrator ID can also start with "gemini-".
  const models = config && connected ? choices(config).filter(m => !gemini ||
    (/^gemini\b/i.test(m.name.trim()) || /^gemini[-_ ]?\d/i.test(m.value)) && !/orchestrator/i.test(m.name + ' ' + m.value)) : [];
  const confirmed = models.find(m => m.value === current?.confirmedModel && m.value === current?.requestedModel &&
    m.value === config?.currentValue && !connection?.error);
  const effort = confirmed && connection?.sessionId ? reasoningOption(connection.configOptions) : undefined;
  const effortScope = effort && JSON.stringify([effort.id, effort.value]);
  const effortPending = !!effort && current?.preferences[effort.id] !== undefined && current.preferences[effort.id] !== effort.value;
  const tasks = current ? data?.tasks.filter(t => t.projectId === projectId) ?? [] : [];
  const running = tasks.find(working);
  const taskId = selected[projectId] ?? running?.id ?? '';
  // Pin the thread on first arrival. A completed run must not move an unsent draft to a new chat.
  useEffect(() => {
    if (active && current && selected[projectId] === undefined) {
      setSelected(old => old[projectId] !== undefined ? old : { ...old, [projectId]: taskId });
    }
  }, [active, current, projectId, selected, taskId]);
  const task = tasks.find(t => t.id === taskId);
  const recovery = !!task?.sessionId && !connection?.activeTaskIds.includes(task.id);
  const approvals = data?.approvals.filter(a => tasks.some(t => t.id === a.taskId)) ?? [];
  const key = JSON.stringify([projectId, taskId]);
  const prompt = drafts[key] ?? '';
  const latest = task?.history.at(-1);
  const busy = !!pending || connection?.state === 'connecting';
  const blocked = busy || !!running || !!approvals.length || !confirmed || effortPending || recovery || (!!taskId && !task);
  const commands=useProjectCommands({text:prompt,active,locked:busy||!!running||!!approvals.length,
    projectId,scope:JSON.stringify([key,project?.root,client,confirmed?.value,effortScope]),
    canHelp:true,editor,setText:text=>setDrafts(old=>({...old,[key]:text})),open:onCommand,max:50000});
  const mentions = useMentionChoice(commands.reserved?'':prompt, JSON.stringify([key, client, confirmed?.value, effortScope]), active && !busy ? onMentions : undefined);
  const ready = commands.reserved ? commands.allowed : !mentions.requiresChoice && !blocked && !!prompt.trim() && prompt.length <= 50000;
  const phase = pending || (approvals.length ? 'Necesita tu permiso' : running ? activity(running) : task ? labels[task.state] : '');
  useEffect(() => {
    if (!active || !destination || destination === jump || destination.projectId !== projectId) return;
    setJump(destination);
    if (destination.client === 'antigravity' || destination.client === 'gemini') {
      setSelected(old => ({ ...old, [projectId]: destination.taskId ?? '' }));
    }
  }, [active, destination, jump, projectId]);
  useEffect(() => { setShowHistory(false); follow.current = true; }, [active, projectId, taskId]);
  useEffect(() => {
    if (active && follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [active, taskId, latest?.id, latest?.text, approvals.length]);
  if (!active) return null;

  function select(id: string) {
    setSelected(old => ({ ...old, [projectId]: id }));
    setShowHistory(false);
    setErrors(old => ({ ...old, [projectId]: '' }));
    requestAnimationFrame(() => editor.current?.focus());
  }

  async function act(label: string, operation: () => Promise<void>) {
    if (lock.current) return false;
    lock.current = true;
    setPending(label);
    setErrors(old => ({ ...old, [projectId]: '' }));
    try {
      await operation();
      return true;
    } catch (cause) {
      setErrors(old => ({ ...old, [projectId]: stripIpcErrorPrefix(cause) }));
      return false;
    } finally {
      refresh();
      lock.current = false;
      setPending('');
    }
  }

  // A different view can change the model, remove a project, or continue this conversation.
  // Do not create a task or send to an unseen destination in that case.
  async function verifyDestination(createdId?: string, resuming = false, expected = effort) {
    const now = await api.snapshot();
    const p = now.projects.find(row => row.id === projectId);
    const c = now.connections.find(row => row.projectId === projectId);
    const previous = now.tasks.find(t => t.projectId === projectId && t.id === taskId);
    const created = createdId && now.tasks.find(t => t.projectId === projectId && t.id === createdId);
    const model = c?.configOptions.find(item => item.id === config?.id);
    const actual = c?.sessionId ? reasoningOption(c.configOptions) : undefined;
    if (JSON.stringify(actual ?? null) !== JSON.stringify(expected ?? null) ||
        (actual && p?.preferences[actual.id] !== undefined && p.preferences[actual.id] !== actual.value)) {
      throw new Error('Cambió el esfuerzo de la sesión. Revisa la selección antes de enviar. Tu borrador sigue aquí.');
    }
    if (!p || p.root !== current?.root || !confirmed || p.confirmedModel !== confirmed.value ||
        p.requestedModel !== confirmed.value || model?.currentValue !== confirmed.value || !choices(model).some(m => m.value === confirmed.value) ||
        !c || c.state !== 'connected' || c.error || connection?.sessionId !== c.sessionId ||
        now.tasks.some(t => t.projectId === projectId && working(t)) ||
        (createdId && (!created || created.history.length || created.state !== 'ready')) ||
        (taskId && (!previous || previous.sessionId !== task?.sessionId || previous.history.at(-1)?.id !== latest?.id ||
          (previous.sessionId && c.activeTaskIds.includes(previous.id) === resuming)))) {
      throw new Error('Cambió el proyecto, el modelo o la conversación. Revisa el destino antes de enviar. Tu borrador sigue aquí.');
    }
  }

  function send() {
    if (!ready || commands.handle()) return;
    follow.current = true;
    void act('Preparando el mensaje…', async () => {
      await verifyDestination();
      const target = task ?? await api.createTask(projectId, prompt.trim().split(/\r?\n/)[0]!.slice(0, 120));
      if (target.projectId !== projectId) throw new Error('La tarea pertenece a otro proyecto.');
      const nextKey = JSON.stringify([projectId, target.id]);
      if (!task) {
        setSelected(old => ({ ...old, [projectId]: target.id }));
        moveAgyDraft(key, nextKey, prompt);
        await verifyDestination(target.id);
      }
      await dispatch({ taskId: target.id, prompt: prompt.trim(), effortScope }, input => api.send(input.taskId, input.prompt, input.dispatchId));
      setDrafts(old => old[nextKey] === prompt ? { ...old, [nextKey]: '' } : old);
    });
  }

  function formContext(entry: AcpHistoryEntry): FormContext {
    const target = task!;
    const id = JSON.stringify([projectId, taskId, entry.id]);
    const activeForm = target.state === 'completed' && target.sessionId === entry.data?.formSessionId &&
      !target.history.slice(target.history.indexOf(entry) + 1).some(e => e.kind === 'user' || (e.kind === 'assistant' && e.turnId !== entry.turnId));
    const answered = target.history.flatMap(e => {
      const response = e.data?.formResponse as { entryId?: string; formId?: string } | undefined;
      return e.kind === 'user' && response?.entryId === entry.id && response.formId ? [response.formId] : [];
    });
    return {
      active: activeForm, streaming: working(target) && entry.turnId === target.history.findLast(e => e.kind === 'user')?.turnId,
      blockedReason: blocked ? 'Comprueba el modelo y espera a que termine la operación para responder.' : '',
      answered: new Set(answered), drafts: answers[id] ?? {},
      forms: Array.isArray(entry.data?.forms) ? entry.data.forms.map(f => parseConversationForm(JSON.stringify(f))).filter((f): f is ConversationForm => !!f) : [],
      change: (formId, value) => setAnswers(old => ({ ...old, [id]: { ...old[id], [formId]: value } })),
      submit: async (formId, value) => {
        if (blocked || !activeForm || lock.current) throw new Error('La pregunta ya no está disponible.');
        const sent = await act('Enviando respuesta…', async () => {
          await verifyDestination();
          await formIntent({ taskId, entryId: entry.id, formId, answers: value, effortScope },
            input => api.respondToForm(taskId, entry.id, formId, value, input.dispatchId));
        });
        if (!sent) throw new Error('No se confirmó la respuesta. Comprueba el historial antes de volver a enviar.');
      },
    };
  }

  const recent = <div className="chat-history" onKeyDown={event => {
    if (event.key === 'Escape' && !contextOpen) {
      setShowHistory(false);
      historyButton.current?.focus();
    }
  }}>
    <h3>Conversaciones de Antigravity</h3>
    {!tasks.length && <p>Las conversaciones de este proyecto también aparecerán en Proyectos.</p>}
    {tasks.map(t => <button type="button" key={t.id} disabled={busy} aria-current={taskId === t.id ? 'true' : undefined}
      onClick={() => select(t.id)}>
      <strong>{t.title}</strong><small>{labels[t.state]} · {t.confirmedModel
        ? <ModelLabel id={t.confirmedModel}>{t.confirmedModelName || t.confirmedModel}</ModelLabel>
        : t.confirmedModelName || 'Sin modelo'}</small>
    </button>)}
  </div>;
  const name = gemini ? 'Gemini' : 'Antigravity';
  const help = !connected ? 'Conecta Antigravity para ver los modelos disponibles en tu sesión.'
    : !models.length ? (gemini ? 'Esta sesión no ofrece variantes de Gemini. Elige Antigravity para ver todos sus modelos.' : 'La sesión no informó modelos disponibles.')
    : !confirmed ? 'Elige un modelo para este proyecto. También se usará en Proyectos.'
    : effortPending ? 'El esfuerzo del proyecto no coincide con el de la sesión. Revisa la selección en Proyectos.'
    : recovery ? 'Recupera la conversación antes de continuar. Tu borrador se conserva.'
    : 'Historial compartido con Proyectos · Modelo confirmado';
  const blockedTask = running && taskId !== running.id;
  return <div className={'chat-layout agy-chat' + (contextOpen ? ' with-chat-context' : '')}>
    <div className="chat-center">
      {toolbar && createPortal(<>
        {task && current && onProjectChat && <button type="button" className="button" disabled={busy}
          onClick={() => onProjectChat(projectId, task.id, current.name)}>Ver en Proyectos <ActionIcon name="open" /></button>}
        {!contextOpen && <button ref={historyButton} type="button" className="button" aria-expanded={showHistory}
          onClick={() => setShowHistory(v => !v)}><ActionIcon name="history" />Hilos del agente</button>}
        <button type="button" className="button" disabled={busy} data-testid="chat-new" onClick={() => select('')}>
          <ActionIcon name="plus" />Nuevo chat</button>
      </>, toolbar)}
      {!contextOpen && showHistory && recent}
      <div className="chat-transcript" ref={log} data-testid="chat-transcript" role="log" tabIndex={0}
        aria-label={'Conversación con ' + name} aria-live="off"
        onScroll={event => { const e = event.currentTarget; follow.current = e.scrollHeight - e.clientHeight - e.scrollTop < 56; }}>
        {task ? <History entries={task.history} outputs={[]} disabled={busy} promptId="chat-agy-prompt"
          open={path => void act('Abriendo archivo…', () => api.openOutput(projectId, path))} formContext={formContext} />
          : taskId && data ? <p className="acp-warning">Esta conversación ya no está disponible. Abre otro hilo o inicia un chat nuevo.</p>
          : <div className="chat-empty">
            <h2><ModelLabel id={client}>{gemini ? 'Gemini en Antigravity' : 'Habla con Antigravity'}</ModelLabel></h2>
            <p>{gemini ? 'Usa tu sesión de Antigravity y elige una variante de Gemini.' : 'Elige entre los modelos que ofrece tu sesión.'} Cada nuevo chat crea una conversación en este proyecto.</p>
            {!prompt && <button type="button" className="chat-example" onClick={() => {
              setDrafts(old => ({ ...old, [key]: 'Ayúdame a planear una tarea. Pregúntame por el resultado que necesito antes de empezar.' }));
              editor.current?.focus();
            }}>Preparar mi primera tarea <ActionIcon name="rename" /></button>}
          </div>}
        {approvals.map(a => <PermissionRequest key={a.id} approval={{ ...a, id: 'chat-' + a.id }}
          taskTitle={tasks.find(t => t.id === a.taskId)!.title} disabled={busy}
          respond={value => void act('Registrando decisión…', () => api.respondPermission(a.id, value))} />)}
      </div>
      {phase && <div className={!busy && task?.state === 'completed' && !running ? 'visually-hidden' : 'chat-activity'}
        data-active={busy || !!running} role="status" aria-live={live} data-testid="chat-phase">
        {approvals.length ? <Signal state="needs" /> : (busy || !!running) && <Signal state="working" />}
        <span>{phase}</span>
        {blockedTask && <button type="button" className="button" onClick={() => select(running.id)}>Ver tarea en curso</button>}
        {!!approvals.length && <button className="button" type="button"
          onClick={() => document.getElementById('acp-approval-chat-' + approvals[0]!.id)?.focus()}>Revisar permiso</button>}
      </div>}
      {(view?.error || errors[projectId] || connection?.error || (data && !current)) &&
        <div role="alert" className="acp-error">{view?.error || errors[projectId] || connection?.error || 'Ya no está disponible este proyecto.'}
          <button type="button" className="button" disabled={busy} onClick={() => {
            setErrors(old => ({ ...old, [projectId]: '' })); refresh();
          }}>Actualizar estado</button>
        </div>}
      {note && <p role="status" aria-live={live} className="acp-note" data-testid="chat-client-note">{note}</p>}
      <div className="chat-mode">
        <span id="agy-guide">{help}</span>
      </div>
      <form className="chat-composer" onSubmit={event => { event.preventDefault(); send(); }}>
        <textarea id="chat-agy-prompt" data-testid="chat-prompt" aria-describedby={`agy-guide ${permissionsId}`} ref={editor} rows={2}
          aria-label={'Mensaje para ' + name} value={prompt} readOnly={busy} maxLength={50000}
          placeholder={'Escribe a ' + name + '…'} onChange={event => {
            const text = event.currentTarget.value;
            setDrafts(old => ({ ...old, [key]: text }));
          }}
          aria-keyshortcuts="Control+Enter Shift+Enter" onKeyDown={event => composerKey(event, ready)} />
        {commands.controls}
        {mentions.suggestion}
        <div className="chat-tools">
          <ChatProvider client={client} disabled={busy} onChange={onClient} describedBy={permissionsId} />
          <ModelPicker aria-label="Modelo del chat" data-testid="chat-model" aria-describedby="agy-guide"
            disabled={busy || !!running || !connected || !models.length} value={confirmed?.value ?? ''}
            onChange={event => {
              const value = event.currentTarget.value;
              if (config && models.some(m => m.value === value)) {
                void act('Confirmando el modelo…', () => api.configure(projectId, config.id, value));
              }
            }}>
            {!confirmed && <ModelChoice value="" disabled>{!connected ? 'Sin conexión' : !models.length ? 'Sin modelos' : 'Elige un modelo'}</ModelChoice>}
            {models.map(m => <ModelChoice key={m.value} value={m.value}>{m.name}</ModelChoice>)}
          </ModelPicker>
          {effort && <label className="chat-effort">Esfuerzo
            <select aria-label="Esfuerzo de Antigravity" data-testid="chat-agy-effort" aria-describedby="agy-effort-note"
              value={effort.value} disabled={blocked} onChange={event => {
                const value = event.currentTarget.value;
                if (blocked || value === effort.value || !effort.items.some(item => item.value === value)) return;
                void act('Confirmando el esfuerzo…', async () => {
                  await verifyDestination();
                  await api.configure(projectId, effort.id, value);
                  await verifyDestination(undefined, false, { ...effort, value });
                });
              }}>
              {effort.items.map(item => <option key={item.value} value={item.value}>{item.name}</option>)}
            </select>
            <span className="visually-hidden" id="agy-effort-note">Se aplica a esta sesión y al proyecto en Antigravity.</span>
          </label>}
          {running && !blockedTask ? <button type="button" className="button" data-testid="chat-cancel" disabled={busy || running.state === 'cancelling'}
            onClick={() => void act('Solicitando cancelación…', () => api.cancel(running.id))}><ActionIcon name="stop" />Cancelar</button>
            : !connected ? <button type="button" data-testid="chat-agy-connect" aria-describedby={permissionsId} className="button primary" disabled={busy || !current}
              onClick={() => void act('Conectando Antigravity…', () => api.connect(projectId))}>Conectar Antigravity</button>
            : recovery && task && current ? <button type="button" className="button primary" aria-describedby={permissionsId} disabled={!confirmed || busy || !!running}
              onClick={() => void act('Recuperando la sesión…', async () => {
                await verifyDestination(undefined, true);
                await api.recover(task.id);
              })}>Recuperar sesión</button>
            : <button type="submit" className="button primary" data-testid="chat-send" aria-keyshortcuts="Enter"
              disabled={!ready}>{commands.label??'Enviar'} <ActionIcon name="send" /></button>}
        </div>
      </form>
      <div className="chat-foot">
        <span id={permissionsId}><ActionIcon name="shield" />Chat supervisado · Antigravity puede leer archivos fuera del proyecto.</span>
        <span>{composerKeys}</span>
        {task && !busy && <ChatTransfer key={key} announce={announce} onOpen={() => {}} />}
      </div>
    </div>
    {contextOpen && <aside id="chat-context" className="chat-context" aria-labelledby="chat-context-heading">
      <h2 id="chat-context-heading" tabIndex={-1}>Entorno</h2>
      <div className="chat-summary">
        <strong><ActionIcon name="folder" />{project?.name}</strong>
        <details><summary>Ruta de la carpeta</summary><p>{project?.root}</p></details>
        <strong>Antigravity · {connected ? 'Conectado' : 'Sin conexión'}</strong>
        <p>{confirmed ? <ModelLabel id={confirmed.value}>{confirmed.name}</ModelLabel> : 'Modelo sin confirmar'}</p>
        <strong><ActionIcon name="shield" />Permisos</strong>
        <p>{supervisedAccessNote} El modelo que elijas también se usará en Proyectos.</p>
      </div>
      {recent}
    </aside>}
  </div>;
}
