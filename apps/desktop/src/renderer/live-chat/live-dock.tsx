import { useEffect, useState } from 'react';
import type { LiveAction, LiveAgentView, LiveAnswer, LiveClashSides, LiveSessionView } from '../../../../../packages/contracts/src/live-chat.ts';
import { stripIpcErrorPrefix } from '../acp-feedback.ts';
import { ConnectButton } from '../agent-accounts.tsx';
import { LocalDialog } from '../chat-requests.tsx';
import { compareLines } from '../ui/code-review.tsx';
import { designStep, doing, isOf, renewal, type ItemOf } from './live-model.ts';
import { Do, Mark, Menu } from './live-parts.tsx';
import { ModelFields, type Choice } from './live-team.tsx';
import { live, useLiveTools } from './use-live.ts';

const wants: Record<LiveAction, (name: string) => string> = {
  command: name => `${name} quiere ejecutar`, edit: name => `${name} quiere cambiar`, read: name => `${name} quiere leer`,
  search: name => `${name} quiere buscar`, web: name => `${name} quiere consultar`, design: name => `${name} quiere usar LIENZO`, skill: name => `${name} quiere leer la skill`, tool: name => `${name} quiere usar`,
};

/** Una orden, sin nada invisible: esos caracteres pueden ocultar o cambiar de sitio lo que se va a ejecutar. */
const visible = (order: string) => order.replaceAll('\r\n', '\n').replace(/(?![\t\n])[\p{Cc}\p{Cf}\u2028\u2029]/gu, char => `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`);

function Ask({ item, agent, answered }: { item: ItemOf<'permission'>; agent: LiveAgentView; answered: () => void }) {
  const { id, act } = useLiveTools();
  const answer = (value: LiveAnswer) => ({
    'data-live-answer': [id, item.id, value].join(':'), act, run: () => live().answer(id, item.id, value).then(answered),
  });
  const covers = item.covers?.join(', '), order = visible(item.title);
  return <section className="lc-ask" data-agent={agent.provider} aria-label={`Permiso para ${agent.name}`}>
    <p className="lc-row"><Mark agent={agent} /><b>{wants[item.action](agent.name)}</b>{item.action === 'design' ? <span>{designStep(item.title)}</span> : <code>{order}</code>}{item.detail && <span>{`Su explicación: ${visible(item.detail)}`}</span>}</p>
    {(order.length > 400 || order.split('\n').length > 7) && <p className="lc-row"><b>Es una petición larga. Desplázate para leerla entera antes de decidir.</b></p>}
    <div className="lc-row">
      <Do {...answer('once')} className="button lc-allow">Permitir una vez</Do>
      <Do {...answer('session')} title={covers ? 'Con cualquier opción que no salga de la copia, la pida quien la pida' : 'Vale para esta misma petición, la haga quien la haga'}>{covers ? `Permitir ${covers} en esta conversación` : 'Permitir en esta conversación'}</Do>
      {covers && !item.network && <Do {...answer('always')} title={item.action === 'command'
        ? 'También en las próximas conversaciones de este proyecto, aunque los agentes cambien lo que esa orden ejecuta. Puedes retirarlo en los permisos del chat'
        : 'También en las próximas conversaciones de este proyecto. Puedes retirarlo en los permisos del chat'}>Siempre en este proyecto</Do>}
      <Do {...answer('deny')} className="button lc-danger">No permitir</Do>
      <small>{item.action !== 'command' ? '' : agent.provider === 'codex' ? 'Se ejecuta fuera de su espacio protegido, con tu usuario de Windows' : 'Se ejecuta con tu usuario de Windows: puede salir de su copia'}</small>
    </div>
  </section>;
}

function Side({ clash: { path, folder, agent: mine }, agent }: { clash: LiveClashSides; agent: LiveAgentView }) {
  const { id, act } = useLiveTools();
  const lines = folder !== null && mine !== null ? compareLines(folder.replace(/\n$/, ''), mine.replace(/\n$/, '')) : undefined;
  const choose = (side: 'folder' | 'agent') => () => live().settle(id, agent.id, path, side);
  return <section className="lc-clash" aria-label={path}>
    <h3><bdi>{path}</bdi></h3>
    {lines ? <pre className="lc-patch" tabIndex={0} role="region" aria-label="Diferencias entre las dos versiones">{lines.map((line, i) =>
      <span key={i} data-kind={line.kind}>{line.kind === 'same' ? ' ' : line.kind === 'added' ? '+' : '−'} {line.text}{'\n'}</span>)}</pre>
      : <p>{folder === null && mine === null ? 'Ninguna de las dos se puede mostrar como texto.'
        : folder === null ? 'En tu carpeta ya no está, o no es texto.' : mine === null ? `${agent.name} lo borró, o no es texto.` : 'Las dos versiones son demasiado largas para compararlas aquí.'}</p>}
    <div className="lc-row">
      <Do act={act} run={choose('folder')}>Conservar la de mi carpeta</Do>
      <Do act={act} run={choose('agent')}>{`Usar la de ${agent.name}`}</Do>
    </div>
  </section>;
}

function Clash({ agent, close }: { agent: LiveAgentView; close: () => void }) {
  const { id } = useLiveTools();
  const [sides, setSides] = useState<LiveClashSides[]>();
  const [problem, setProblem] = useState('');
  const open = sides?.filter(side => agent.pause?.files?.includes(side.path));
  const settled = agent.pause?.reason !== 'clash' || open?.length === 0;
  useEffect(() => { live().clash(id, agent.id).then(setSides, cause => setProblem(stripIpcErrorPrefix(cause, 'No se pudieron leer las dos versiones.'))); }, [id, agent.id]);
  useEffect(() => { if (settled) close(); }, [settled, close]);
  return <LocalDialog title="Elige qué versión se queda" close={close}>
    <p>{`− Solo en tu carpeta. + Solo en la versión de ${agent.name}. Al elegir la última, su trabajo se une.`}</p>
    {problem ? <p role="alert">{problem}</p> : !open ? <p role="status">Leyendo las dos versiones…</p> : open.map(side => <Side key={side.path} clash={side} agent={agent} />)}
  </LocalDialog>;
}

function Paused({ agent }: { agent: LiveAgentView }) {
  const { id, act, confirm } = useLiveTools();
  const { reason, message, resetsAt } = agent.pause!;
  const [choosing, setChoosing] = useState(false);
  const [choice, setChoice] = useState<Choice>({ model: agent.model });
  const again = (label: string) => <Do act={act} run={() => live().retry(id, agent.id)}>{label}</Do>;
  // El detalle de estos tres lo escribe el cliente, casi siempre en inglés: antes se dice qué pasa.
  const named = reason === 'quota' || reason === 'account' || reason === 'model';
  return <section className="lc-ask" data-agent={agent.provider} aria-label={`${agent.name} está en pausa`}>
    <p className="lc-row"><Mark agent={agent} /><span>{named && <b>{doing(agent)}</b>}{message}</span>{resetsAt && <small>{renewal(resetsAt)}</small>}</p>
    <div className="lc-row">
      {reason === 'clash' && <button type="button" className="button" onClick={() => setChoosing(true)}>Elegir versión</button>}
      {reason === 'model' && <Menu name={`Modelo de ${agent.name}`} label="Elegir otro modelo">{close => <>
        <ModelFields provider={agent.provider} value={choice} change={setChoice} />
        <Do act={act} className="button primary" run={() => live().configure(id, agent.id, choice.model, choice.effort).then(close)}>Usar este modelo</Do>
      </>}</Menu>}
      {reason === 'check' && <Do act={act} run={() => live().join(id, agent.id, true)}>Unir de todos modos</Do>}
      {reason === 'account' && <ConnectButton provider={agent.provider} done={info => { if (!info.problem) void act(() => live().retry(id, agent.id)); }} />}
      {again(reason === 'clash' || reason === 'check' ? 'Que lo intente otra vez' : 'Reintentar')}
      {(reason === 'clash' || reason === 'check') && <button type="button" className="button lc-danger" onClick={() => confirm({
        title: `¿Descartar el trabajo de ${agent.name}?`, text: 'Se borra lo que no ha unido. Lo que ya está en tu carpeta no cambia.', action: 'Descartar', run: () => live().discard(id, agent.id),
      })}>Descartar su trabajo</button>}
    </div>
    {choosing && <Clash agent={agent} close={() => setChoosing(false)} />}
  </section>;
}

/** Lo que espera a la persona, siempre a la vista y sin parar a los demás. */
export function Dock({ view, answered }: { view: LiveSessionView; answered: () => void }) {
  const asks = view.items.filter(isOf('permission')).filter(item => item.state === 'waiting');
  const paused = view.agents.filter(agent => agent.pause);
  if (!asks.length && !paused.length) return null;
  return <div className="lc-dock" role="region" aria-label="Lo que espera tu respuesta">
    {asks.map(item => {
      const agent = view.agents.find(entry => entry.id === item.agent);
      return agent && <Ask key={item.id} item={item} agent={agent} answered={answered} />;
    })}
    {paused.map(agent => <Paused key={agent.id} agent={agent} />)}
  </div>;
}
