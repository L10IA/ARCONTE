import { Fragment } from 'react';
import type { InboxParticipant } from '../../../../packages/contracts/src/chat-inbox.ts';
import { cliAgentModels } from '../../../../packages/contracts/src/cli-agent-project.ts';
import { ActionIcon } from './ui/icons.tsx';
import { ModelLabel, ModelSymbol } from './ui/model-identity.tsx';
import './chat-participants.css';

type Props = {
  members: InboxParticipant[];
  onChange: (next: InboxParticipant[]) => void;
  active: InboxParticipant;
  models: string[];
  disabled: boolean;
};
const maxMembers = 6;
const keyOf = ({client, model}: InboxParticipant) => client + ':' + model;
const labelOf = ({client, model}: InboxParticipant) => client === 'claude'
  ? cliAgentModels.claude.find(m => m.id === model)?.name ?? model : model;

export function ParticipantNames({ members, showId = false }: { members: InboxParticipant[]; showId?: boolean }) {
  return members.map((member, index) => <Fragment key={keyOf(member)}>
    {index > 0 && ' · '}<ModelLabel id={member.model}>{showId ? member.model : labelOf(member)}</ModelLabel>
  </Fragment>);
}

export function ChatParticipants({ members, onChange, active, models, disabled }: Props) {
  const selected = new Set(members.map(keyOf));
  const full = members.length >= maxMembers;
  // The current model leads the list, but joining the group is always explicit.
  const options = new Map<string, InboxParticipant>();
  function add(p: InboxParticipant) {
    if (p.model && !options.has(keyOf(p))) options.set(keyOf(p), p);
  }
  add(active);
  add({ client: 'codex', model: 'gpt-6.3-astra' });
  for (const {id} of cliAgentModels.claude) add({client:'claude', model:id});
  for (const model of models) add({client:'codex', model});
  // Members must remain removable even when the current catalogue omits them.
  for (const p of members) add(p);
  const names = members.map(labelOf).join(' · ');

  return <details className="ci-participants" data-testid="chat-participants"
    onKeyDown={event => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.querySelector('summary')?.focus();
    }}>
    <summary data-testid="group-toggle">
      <ActionIcon name="team" />
      <strong>Grupo</strong>
      <span className="ci-group-count">{members.length} de {maxMembers}</span>
      <span className="ci-group-names" title={names}>{names ? <ParticipantNames members={members} /> : 'Añade modelos para usar @all'}</span>
    </summary>
    <div className="ci-group-body">
      <p>Por defecto, escribes al modelo activo. Empieza con <strong>@all</strong> para consultar a todo el grupo.
        Solo recibirán el mensaje los modelos que autorices.</p>
      <div className="ci-group-options" role="group" aria-label="Modelos del grupo">
        {Array.from(options, ([key, participant]) => {
          const {client, model} = participant;
          const included = selected.has(key);
          const name = labelOf(participant);
          const current = key === keyOf(active);
          return <button key={key} type="button" aria-pressed={included} disabled={disabled || (full && !included)}
            data-testid={'group-' + client + '-' + model}
            onClick={() => {
              if (disabled) return;
              if (included) onChange(members.filter(p => keyOf(p) !== key));
              else if (!full) onChange([...members, {client, model}]);
            }}>
            <span aria-hidden="true"><ModelSymbol model={{id:model, name:client}}/></span>
            <span className="ci-group-model">
              <span translate="no" title={model}>{name}</span>
              <small>{client === 'codex' ? 'Codex' : 'Claude Code'}{current && ' · Activo'}</small>
            </span>
            <span className="ci-group-action" aria-hidden="true">{included ? 'Quitar' : 'Añadir'}</span>
          </button>;
        })}
      </div>
      <p role="status">{full ? 'Grupo completo. Quita un modelo para añadir otro.' :
        models.length < 2 ? 'Puedes elegir varios modelos del mismo agente. Para ver más opciones de Codex, abre su catálogo.' :
        'Puedes elegir varios modelos del mismo agente.'}</p>
    </div>
  </details>;
}
