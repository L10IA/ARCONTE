import { useEffect, useState } from 'react';
import type { AcpTask } from '../../../../packages/contracts/src/acp-workspace.ts';
import type { CodexProjectRun } from '../../../../packages/contracts/src/codex-project.ts';
import type { CliAgentRun } from '../../../../packages/contracts/src/cli-agent-project.ts';
import { ModelLabel, ModelSymbol } from './ui/model-identity.tsx';

import { useChatWork, inProgress } from './use-chat-work.ts';
import type { ChatWorkSnapshot, WorkMode } from '../../../../packages/contracts/src/chat-work.ts';
import { ActionIcon } from './ui/icons.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';

const jobLabels = { planned: 'Planificado', waiting: 'En espera', running: 'Trabajando', done: 'Respuesta recibida', failed: 'Con error', cancelled: 'Cancelado' };
const actionLabels = { pending: 'Pendiente', reviewing: 'En revisión', running: 'En ejecución', done: 'Hecha', failed: 'Con error', rejected: 'Rechazada', cancelled: 'Cancelada' };
const workLabels = { planning: 'Preparando el reparto', ready: 'Plan para revisar', running: 'Trabajo en curso', cancelling: 'Cancelación solicitada', review: 'Acciones para revisar', done: 'Encargo terminado', failed: 'Encargo con errores', cancelled: 'Encargo cancelado' };
const clock = new Intl.DateTimeFormat('es-MX', { timeStyle: 'medium' });
type OpenWork = (agent: 'codex' | 'claude', mode: WorkMode, id: string) => void;

function WorkReport({ work, open }: { work: ChatWorkSnapshot; open?: OpenWork }) {
  const completed = work.jobs.filter(job => job.status === 'done').length;
  const decisions = work.jobs.flatMap(job => job.actions).filter(action => action.status === 'pending').length;
  return <section className="ph-work" aria-label="Último encargo del chat">
    <strong>Último encargo del chat</strong>
    {work.jobs.length > 0 && <p className="acp-note">Respuestas recibidas · {completed} de {work.jobs.length}{decisions > 0 ? ' · ' + decisions + ' por decidir' : ''}</p>}
    {work.error && <p className="acp-warning">{work.error}</p>}
    {work.jobs.map((job, i) => <div key={job.id} className="ph-job">
      <strong>{i + 1}. <ModelLabel id={job.model || job.agent}>{job.agent === 'codex' ? 'Codex' : 'Claude Code'}</ModelLabel></strong> · {jobLabels[job.status]}
      <p>{job.instruction.slice(0, 160)}{job.instruction.length > 160 ? '…' : ''}</p>
      {job.actions.map(action => <p className="acp-note" key={action.id}>
        {{ write: 'Escribir', check: 'Sintaxis', test: 'Prueba', json: 'Validar JSON' }[action.kind]} · {action.path} · {actionLabels[action.status]}
      </p>)}
    </div>)}
    {open && <button className="pd-link" type="button" onClick={() => open(work.agent === 'codex' ? 'codex' : 'claude', work.mode, work.id)}>
      <ActionIcon name="open" />{inProgress(work) ? 'Revisar encargo en el chat' : 'Ver resultado en el chat'}</button>}
  </section>;
}

const phases = {
  ready: 'Sin enviar', running: 'En curso', 'waiting-permission': 'Espera tu permiso',
  cancelling: 'Cancelando', cancelled: 'Cancelada', failed: 'No completada',
  interrupted: 'Interrumpida', completed: 'Completada',
};

type Activity = { state: string; title?: string; file?: string; model?: string | null; detail?: string; active?: boolean };
type Agent = 'antigravity' | 'codex' | 'claude';

const agents: [Agent, string][] = [['antigravity', 'Antigravity'], ['codex', 'Codex'], ['claude', 'Claude Code']];

function describeRun(projectId: string, run?: CodexProjectRun | CliAgentRun): Activity {
  if (!run) return { state: 'Sin tareas' };
  if (run.projectId !== projectId) return { state: 'Estado no disponible' };
  return { state: phases[run.status], title: run.prompt.slice(0, 120), file: run.file, model: run.model,
    active: run.status === 'running' || run.status === 'cancelling',
    detail: run.status === 'running' ? (run.output ? 'Respuesta en curso' : 'Esperando respuesta') : undefined };
}

export function ProjectProgress({ agent, current, pending }: {
  agent: string;
  current?: CodexProjectRun | CliAgentRun;
  pending: boolean;
}) {
  const running = current?.status === 'running' || current?.status === 'cancelling';
  if (!pending && !running) return null;
  const phase = !running ? 'Esperando confirmación' : current.status === 'cancelling'
    ? 'Cancelación solicitada' : current.output ? 'Respuesta en curso' : 'Esperando respuesta';
  return <p className="project-progress" role="status" aria-live={document.documentElement.dataset.announce === 'false' ? 'off' : 'polite'}>
    <span><ModelLabel id={running && current.model ? current.model : agent}>{agent}</ModelLabel> · {phase}{running && current.file ? ' · ' + current.file : ''}</span>
  </p>;
}

export function ProjectActivity({ projectId, active, task, detail, selected, view, openWork }: {
  projectId: string;
  active: boolean;
  task?: AcpTask;
  detail?: string;
  openWork?: OpenWork;
  selected: string;
  view: (agent: Agent) => void;
}) {
  const announce = useLiveAnnounce();
  const feed = useChatWork(projectId, active);
  const work = feed.checked && feed.snapshot?.projectId === projectId ? feed.snapshot : null;
  const [checkedAt, setCheckedAt] = useState<Date>();
  const [expanded, setExpanded] = useState(false);
  const [activity, setActivity] = useState<Partial<Record<Agent, Activity>>>({});
  useEffect(() => {
    if (!expanded || !active) return;
    let disposed = false;
    setActivity({}); setCheckedAt(undefined);
    let timer: ReturnType<typeof setTimeout>;
    // Solo registros locales por proyecto. La lista no conecta ni consulta catálogos.
    async function poll() {
      const [codex, claude] = await Promise.allSettled([
        window.arconte.codex.snapshot(projectId, 1),
        window.arconte.cliAgent.snapshot(projectId, 'claude', 1),
      ]);
      if (disposed) return;
      const unavailable = { state: 'Estado no disponible' };
      setCheckedAt(new Date());
      setActivity({
        codex: codex.status === 'fulfilled' ? describeRun(projectId, codex.value.runs[0]) : unavailable,
        claude: claude.status === 'fulfilled' && (!claude.value.runs.length || claude.value.runs[0]?.provider === 'claude')
          ? describeRun(projectId, claude.value.runs[0]) : unavailable,
      });
      timer = setTimeout(poll, 1800);
    }
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [projectId, expanded, active]);

  const latest: Partial<Record<Agent, Activity>> = { ...activity, antigravity: task?.projectId === projectId ? {
    state: phases[task.state], title: task.title, detail, model: task.confirmedModel,
    active: ['running', 'waiting-permission', 'cancelling'].includes(task.state),
  } : { state: 'Sin tareas' } };
  return <>
    <button className="ph-intent" type="button" aria-controls="project-activity" aria-expanded={expanded} aria-labelledby="ph-activity-title" aria-describedby="ph-activity-note"
      onClick={() => { setExpanded(!expanded); setActivity({}); setCheckedAt(undefined); }}>
      <ActionIcon name="list" size={20}/><span><strong id="ph-activity-title">Actividad de los agentes</strong>
      <span id="ph-activity-note" aria-live={announce ? 'polite' : 'off'}>{work ? workLabels[work.status] : feed.error ? 'Encargo sin confirmar' :
        detail ? 'Antigravity · ' + detail : 'Consulta el último trabajo de cada agente y sus archivos.'}</span></span>
      <span aria-hidden="true">{expanded ? '−' : '+'}</span>
    </button>
    <section hidden={!expanded} id="project-activity" aria-label="Actividad de los agentes" className="project-activity">
      {work && <WorkReport work={work} open={openWork} />}
      {feed.error && <p className="acp-note">{feed.error} <button type="button" className="pd-link" onClick={feed.refresh}>Actualizar encargo</button></p>}
      <div className="ph-stamp"><strong>Conversaciones del proyecto</strong>{checkedAt && <span>Última lectura local · {clock.format(checkedAt)}</span>}</div>
      <p className="acp-note">Se muestra la última tarea de cada cliente. Elige uno para ver su conversación. La continuidad del hilo depende del cliente.</p>
      <ul>{agents.map(([id, label]) => {
        const status = latest[id];
        return <li key={id}><button type="button" className="button" onClick={() => view(id)}
          aria-current={selected === id ? 'true' : undefined}>
          <span className="agent-name"><ModelSymbol model={{ id: status?.model || id, name: label }} />{label}</span>
          <span className="ph-state" data-active={status?.active} role="status" aria-live={announce ? 'polite' : 'off'}>
            {status?.state ?? 'Comprobando…'}
          </span>
          {status?.title && <span className="acp-note">{status.title}</span>}
          {status?.detail && <span className="acp-note">{status.detail}</span>}
          {status?.file && <span className="acp-note">Archivo adjunto · {status.file}</span>}
          {status?.model && <span className="acp-note">{status.model}</span>}
        </button></li>;
      })}</ul>
    </section>
  </>;
}
