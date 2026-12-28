import { ModelChoice, ModelLabel, ModelPicker } from '../ui/model-identity.tsx';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  TEAM_LIMITS,
  validateTeamTemplate,
  type ApiConnection,
  type ApiConnectionsApi,
  type MemberRef,
  type SeatBudget,
  type TeamLevel,
  type TeamSeat,
  type TeamTemplate,
  type TeamTemplatesApi,
  type TeamTemplatesSnapshot,
} from '../../../../../packages/contracts/src/api-workers.ts';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { canTakeTeamRole } from '../../../../../packages/contracts/src/agent-capabilities.ts';
import {
  READONLY_CLI_AGENTS,
  STALE_REVISION_MESSAGE,
  TEAM_AGENT_LABELS,
  TEAM_CLI_AGENTS,
  apiMember,
  cliMember,
  cloneTemplate,
  defaultModelFor,
  describeMember,
  organigramParts,
  friendlyError,
  groupTemplateErrors,
  modelsForAgent,
  newSeat,
  nextId,
  seatKey,
  usedSeatIds,
  type TeamCliAgent,
} from './teams-model.ts';

export { describeOrganigram } from './teams-model.ts';

const ROLE_LABELS: Record<TeamLevel['role'], string> = {
  orchestration: 'Orquestación',
  supervision: 'Supervisión',
  workers: 'Frentes',
};

function ErrorList({ id, errors }: { id: string; errors: readonly string[] }) {
  if (!errors.length) return null;
  return (
    <ul id={id} className="teams-errors" data-testid="team-template-errors">
      {errors.map(error => <li key={error}>{error}</li>)}
    </ul>
  );
}

// ── Miembro ────────────────────────────────────────────────────────────────────────────

interface MemberFieldsProps {
  idBase: string;
  title: string;
  member: MemberRef;
  onChange(member: MemberRef): void;
  agents: readonly TeamCliAgent[];
  allowApi: boolean;
  connections: readonly ApiConnection[];
  codexModels: readonly string[];
  invalid?: boolean;
  errorId?: string;
}

export function MemberFields(props: MemberFieldsProps) {
  const { idBase, member, agents, allowApi, connections, codexModels } = props;
  const connection = member.kind === 'api-worker' ? connections.find(c => c.id === member.connectionId) : undefined;
  const apiHelp = member.kind !== 'api-worker' || !allowApi ? null
    : !connection?.enabledModels.length
      ? 'Elige una conexión con modelos habilitados o habilita uno en Ajustes → Integraciones → Conexiones por API.'
      : connection.dataLeavesDevice && !connection.hasKey
        ? 'Antes de usar este puesto, guarda la llave del proveedor en Conexiones por API.'
        : null;
  const invalidAttrs = props.invalid && props.errorId ? { 'aria-invalid': true as const, 'aria-describedby': props.errorId } : {};
  const changeKind = (kind: MemberRef['kind']) => {
    if (kind === member.kind) return;
    props.onChange(kind === 'cli-agent' ? cliMember(agents[0] ?? 'claude-code', codexModels) : apiMember(connections.filter(c => c.enabledModels.length)));
  };
  return (
    <div className="teams-member" role="group" aria-labelledby={`${idBase}-title`}
      aria-describedby={apiHelp ? `${idBase}-guide` : undefined}>
      <p id={`${idBase}-title`} className="teams-member-title">{props.title}</p>
      {apiHelp && <p id={`${idBase}-guide`} className="meta">{apiHelp}</p>}
      <div className="teams-field-grid">
        <div className="teams-field">
          <label htmlFor={`${idBase}-kind`}>Tipo de miembro</label>
          <select id={`${idBase}-kind`} value={member.kind} onChange={e => changeKind(e.target.value as MemberRef['kind'])} {...(member.kind === 'api-worker' && !allowApi ? invalidAttrs : {})}>
            <option value="cli-agent">Agente CLI</option>
            {(allowApi || member.kind === 'api-worker') && (
              <option value="api-worker">{allowApi ? 'Obrero por API' : 'Obrero por API (no admitido aquí)'}</option>
            )}
          </select>
        </div>
        {member.kind === 'cli-agent' ? (
          <>
            <div className="teams-field">
              <label htmlFor={`${idBase}-agent`}>Agente</label>
              <ModelPicker
                id={`${idBase}-agent`}
                value={member.agentId}
                onChange={e => {
                  const agentId = e.target.value as TeamCliAgent;
                  props.onChange({ kind: 'cli-agent', agentId, model: defaultModelFor(agentId, codexModels) });
                }}
                {...invalidAttrs}
              >
                {agents.map(agent => <ModelChoice key={agent} value={agent}>{TEAM_AGENT_LABELS[agent]}</ModelChoice>)}
                {!agents.includes(member.agentId) && (
                  <ModelChoice value={member.agentId} disabled>{TEAM_AGENT_LABELS[member.agentId] ?? member.agentId} (requiere relevo)</ModelChoice>
                )}
              </ModelPicker>
            </div>
            <div className="teams-field">
              <label htmlFor={`${idBase}-model`}>Modelo</label>
              <ModelSelect
                id={`${idBase}-model`}
                value={member.model}
                options={modelsForAgent(member.agentId, codexModels)}
                emptyLabel="Sin modelos"
                missingSuffix="fuera del catálogo"
                onChange={model => props.onChange({ ...member, model })}
              />
            </div>
          </>
        ) : (
          <>
            <div className="teams-field">
              <label htmlFor={`${idBase}-connection`}>Conexión</label>
              <select
                id={`${idBase}-connection`}
                value={member.connectionId}
                onChange={e => {
                  const connection = connections.find(c => c.id === e.target.value);
                  props.onChange({ kind: 'api-worker', connectionId: e.target.value, model: connection?.enabledModels[0] ?? '' });
                }}
                {...invalidAttrs}
              >
                {!connections.some(c => c.id === member.connectionId) && (
                  <option value={member.connectionId}>{connections.length ? 'Conexión no disponible' : 'Sin conexiones: añade una en Conexiones por API'}</option>
                )}
                {connections.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </div>
            <div className="teams-field">
              <label htmlFor={`${idBase}-model`}>Modelo</label>
              <ModelSelect
                id={`${idBase}-model`}
                value={member.model}
                options={connection?.enabledModels ?? []}
                emptyLabel="Sin modelos habilitados"
                missingSuffix="no habilitado"
                onChange={model => props.onChange({ ...member, model })}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ModelSelect({ id, value, options, emptyLabel, missingSuffix, onChange }: {
  id: string; value: string; options: readonly string[]; emptyLabel: string; missingSuffix: string; onChange(model: string): void;
}) {
  return (
    <ModelPicker id={id} value={value} onChange={e => onChange(e.target.value)}>
      {!options.includes(value) && (value
        ? <ModelChoice value={value}>{`${value} (${missingSuffix})`}</ModelChoice>
        : <option value="">{emptyLabel}</option>)}
      {options.map(model => <ModelChoice key={model} value={model}>{model}</ModelChoice>)}
    </ModelPicker>
  );
}

// ── Puesto ─────────────────────────────────────────────────────────────────────────────

interface SeatEditorProps {
  idBase: string;
  seat: TeamSeat;
  onChange(seat: TeamSeat): void;
  agents: readonly TeamCliAgent[];
  allowApi: boolean;
  showAccess: boolean;
  connections: readonly ApiConnection[];
  codexModels: readonly string[];
  errors: readonly string[];
  onRemove?: () => void;
  removeDisabled?: boolean;
}

const BUDGET_FIELDS: ReadonlyArray<{ key: keyof SeatBudget; label: string; min: number; max: number }> = [
  { key: 'maxOutputTokens', label: 'Tokens de salida por llamada', min: 256, max: 131_072 },
  { key: 'maxCalls', label: 'Llamadas por ejecución', min: 1, max: 64 },
  { key: 'maxConcurrent', label: 'Llamadas simultáneas', min: 1, max: 4 },
];

export function SeatEditor(props: SeatEditorProps) {
  const { idBase, seat, connections, codexModels } = props;
  const errorId = `${idBase}-errors`;
  const invalid = props.errors.length > 0;
  const labelInvalid = props.errors.some(e => /nombre de puesto/i.test(e));
  const memberProps = { agents: props.agents, allowApi: props.allowApi, connections, codexModels, invalid, errorId };
  const setFallback = (fallback: MemberRef[]) => props.onChange({ ...seat, fallback });
  const move = (index: number, delta: number) => {
    const next = [...seat.fallback];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    setFallback(next);
  };
  return (
    <fieldset className="teams-seat" aria-describedby={invalid ? errorId : undefined} data-testid="team-seat">
      <legend>{seat.label || 'Puesto sin nombre'}</legend>
      <div className="teams-field">
        <label htmlFor={`${idBase}-label`}>Nombre del puesto</label>
        <input
          id={`${idBase}-label`}
          type="text"
          maxLength={60}
          value={seat.label}
          aria-invalid={labelInvalid ? true : undefined}
          aria-describedby={labelInvalid ? errorId : undefined}
          onChange={e => props.onChange({ ...seat, label: e.target.value })}
        />
      </div>
      <MemberFields idBase={`${idBase}-member`} title="Titular" member={seat.member} onChange={member => props.onChange({ ...seat, member })} {...memberProps} />

      <div className="teams-fallbacks">
        <p className="teams-member-title">Respaldo ({seat.fallback.length} de {TEAM_LIMITS.maxFallbacks})</p>
        {seat.fallback.length === 0 ? (
          <p className="meta">Sin respaldo. Si el titular no está disponible, el puesto espera.</p>
        ) : (
          <ol className="teams-fallback-list">
            {seat.fallback.map((member, index) => (
              <li key={index}>
                <MemberFields
                  idBase={`${idBase}-fallback-${index}`}
                  title={`Respaldo ${index + 1}`}
                  member={member}
                  onChange={next => setFallback(seat.fallback.map((m, i) => (i === index ? next : m)))}
                  {...memberProps}
                />
                <div className="teams-actions">
                  <button type="button" className="button" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Subir respaldo ${index + 1}`}>Subir</button>
                  <button type="button" className="button" disabled={index === seat.fallback.length - 1} onClick={() => move(index, 1)} aria-label={`Bajar respaldo ${index + 1}`}>Bajar</button>
                  <button type="button" className="button" onClick={() => setFallback(seat.fallback.filter((_, i) => i !== index))} aria-label={`Quitar respaldo ${index + 1}`}>Quitar</button>
                </div>
              </li>
            ))}
          </ol>
        )}
        <button
          type="button"
          className="button"
          disabled={seat.fallback.length >= TEAM_LIMITS.maxFallbacks}
          onClick={() => setFallback([...seat.fallback, cliMember(props.agents.find(a => !(seat.member.kind === 'cli-agent' && seat.member.agentId === a)) ?? props.agents[0] ?? 'claude-code', codexModels)])}
        >
          Añadir respaldo
        </button>
      </div>

      <div className="teams-field-grid">
        {props.showAccess && (
          <div className="teams-field">
            <label htmlFor={`${idBase}-access`}>Acceso máximo</label>
            <select id={`${idBase}-access`} value={seat.access} onChange={e => props.onChange({ ...seat, access: e.target.value as TeamSeat['access'] })}>
              <option value="read-only">Solo lectura</option>
              <option value="propose-write">Proponer escritura</option>
            </select>
          </div>
        )}
        {BUDGET_FIELDS.map(field => {
          const id = `${idBase}-budget-${field.key}`;
          const value = seat.budget[field.key];
          const bad = !Number.isInteger(value) || value < field.min || value > field.max;
          return (
            <div className="teams-field" key={field.key}>
              <label htmlFor={id}>{field.label}</label>
              <input
                id={id}
                type="number"
                inputMode="numeric"
                min={field.min}
                max={field.max}
                step={1}
                value={Number.isFinite(value) ? value : ''}
                aria-invalid={bad ? true : undefined}
                aria-describedby={bad ? errorId : `${id}-range`}
                onChange={e => {
                  const parsed = Number.parseInt(e.target.value, 10);
                  props.onChange({ ...seat, budget: { ...seat.budget, [field.key]: Number.isNaN(parsed) ? 0 : parsed } });
                }}
              />
              <p id={`${id}-range`} className="meta">De {field.min.toLocaleString('es-MX')} a {field.max.toLocaleString('es-MX')}.</p>
            </div>
          );
        })}
      </div>
      <ErrorList id={errorId} errors={props.errors} />
      {props.onRemove && (
        <div className="teams-actions">
          <button type="button" className="button" disabled={props.removeDisabled} onClick={props.onRemove}>Quitar puesto</button>
        </div>
      )}
    </fieldset>
  );
}

// ── Editor de plantilla ────────────────────────────────────────────────────────────────

export interface TeamTemplateEditorProps {
  template: TeamTemplate;
  connections: readonly ApiConnection[];
  codexModels?: readonly string[];
  busy?: boolean;
  announce?: boolean;
  onSave?(draft: TeamTemplate): Promise<boolean> | boolean | void;
}

/** Editor de una plantilla. «Equipo base» (builtin) se muestra en solo lectura. */
export function TeamTemplateEditor({ template, connections, codexModels = [], busy = false, announce = true, onSave }: TeamTemplateEditorProps) {
  const readOnly = template.builtin;
  const [draft, setDraft] = useState<TeamTemplate>(() => cloneTemplate(template));
  const errors = useMemo(() => validateTeamTemplate(draft), [draft]);
  const grouped = useMemo(() => groupTemplateErrors(draft, errors), [draft, errors]);
  const usableConnections = connections;
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(template), [draft, template]);

  const updateLevel = (index: number, level: TeamLevel) => setDraft(d => ({ ...d, levels: d.levels.map((l, i) => (i === index ? level : l)) }));
  const updateSeat = (li: number, si: number, seat: TeamSeat) =>
    setDraft(d => ({ ...d, levels: d.levels.map((l, i) => (i === li ? { ...l, seats: l.seats.map((s, j) => (j === si ? seat : s)) } : l)) }));

  const supervisionCount = draft.levels.filter(l => l.role === 'supervision').length;
  const addSupervision = () => setDraft(d => {
    const used = usedSeatIds(d);
    const levelId = nextId('supervision', new Set(d.levels.map(l => l.id)));
    const n = d.levels.filter(l => l.role === 'supervision').length + 1;
    const level: TeamLevel = { id: levelId, name: `Supervisión ${n}`, role: 'supervision', seats: [newSeat(nextId('supervisor', used), 'Supervisor', cliMember('claude-code', codexModels))] };
    const at = Math.max(1, d.levels.length - 1);
    return { ...d, levels: [...d.levels.slice(0, at), level, ...d.levels.slice(at)] };
  });
  const addSeat = (li: number) => setDraft(d => {
    const level = d.levels[li]!;
    const used = usedSeatIds(d);
    const withModels = connections.filter(c => c.enabledModels.length);
    const member = level.role === 'workers' && withModels.length ? apiMember(withModels) : cliMember(level.role === 'workers' ? 'codex' : 'claude-code', codexModels);
    const seat = level.role === 'workers'
      ? newSeat(nextId('ws', used), `Línea ${level.seats.length + 1}`, member)
      : newSeat(nextId('supervisor', used), `Supervisor ${level.seats.length + 1}`, member);
    return { ...d, levels: d.levels.map((l, i) => (i === li ? { ...l, seats: [...l.seats, seat] } : l)) };
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (readOnly || errors.length || !onSave) return;
    await onSave(draft);
  };

  const templateErrorId = 'team-template-errors';
  const jumpTo = (id: string) => {
    const target = document.getElementById(id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  };
  return (
    <form className="teams-editor" onSubmit={submit} aria-labelledby="team-template-editor-title" data-testid="team-template-editor" noValidate>
      <h3 id="team-template-editor-title">{readOnly ? `«${template.name}» · de fábrica` : `Editar «${template.name}»`}</h3>
      {readOnly && (
        <p id="team-template-readonly" className="status-banner is-warning" data-testid="team-template-readonly">
          «{template.name}» es de fábrica y no se edita. Duplícala para personalizarla.
        </p>
      )}
      <div className="teams-map" role="group" aria-label="Ir a una parte del equipo">
        {draft.levels.map((level, index) => (
          <button key={level.id} type="button" className="teams-stop" aria-controls={`team-level-${index}`}
            onClick={() => jumpTo(`team-level-${index}`)}>
            <strong>{level.role === 'supervision' ? level.name.trim() || ROLE_LABELS.supervision : ROLE_LABELS[level.role]}</strong>
            <span>{level.seats.length === 1 ? 'Un puesto' : `${level.seats.length} puestos`}</span>
          </button>
        ))}
        <button type="button" className="teams-stop" aria-controls="team-check" onClick={() => jumpTo('team-check')}>
          <strong>Verificación</strong>
          <span>{draft.secondOpinion ? 'Con segunda opinión' : 'Un verificador'}</span>
        </button>
      </div>
      <details className="teams-example">
        <summary>Ver el reparto y un ejemplo</summary>
        <p className="teams-organigram" data-testid="team-organigram">
          <strong>Organigrama:</strong> {organigramParts(draft).map((part, index) => typeof part === 'string' ? part :
            <ModelLabel key={index} id={part.model || (part.kind === 'cli-agent' ? part.agentId : '')}>
              {describeMember(part, connections)}
            </ModelLabel>)}
        </p>
        <p>Para comparar proveedores, asigna precios a un frente y plazos de entrega a otro. Pide al verificador que contraste las cifras con las cotizaciones originales.</p>
      </details>
      <p role="status" aria-live={announce ? 'polite' : 'off'} className="teams-live">
        {errors.length ? `La plantilla tiene ${errors.length} ${errors.length === 1 ? 'problema' : 'problemas'} por corregir.` : 'Estructura válida. Al preparar el plan, comprueba qué agentes están disponibles y quién ocupa cada puesto.'}
      </p>

      <fieldset className="teams-editor-body" disabled={readOnly || busy} aria-describedby={readOnly ? 'team-template-readonly' : undefined}>
        <legend className="teams-visually-hidden">Contenido de la plantilla</legend>
        <div className="teams-field-grid">
          <div className="teams-field">
            <label htmlFor="team-template-name">Nombre de la plantilla</label>
            <input
              id="team-template-name"
              type="text"
              maxLength={80}
              value={draft.name}
              aria-invalid={grouped.name.length ? true : undefined}
              aria-describedby={grouped.name.length ? 'team-template-name-errors' : undefined}
              onChange={e => setDraft(d => ({ ...d, name: e.target.value }))}
            />
            <ErrorList id="team-template-name-errors" errors={grouped.name} />
          </div>
          <div className="teams-field">
            <label htmlFor="team-template-cap">Tope de tokens por ejecución (opcional)</label>
            <input
              id="team-template-cap"
              type="number"
              inputMode="numeric"
              min={1000}
              max={TEAM_LIMITS.maxRunTokenCap}
              step={1000}
              value={draft.runTokenCap ?? ''}
              aria-invalid={grouped.cap.length ? true : undefined}
              aria-describedby={grouped.cap.length ? 'team-template-cap-errors' : 'team-template-cap-hint'}
              onChange={e => {
                const parsed = Number.parseInt(e.target.value, 10);
                setDraft(d => ({ ...d, runTokenCap: e.target.value === '' ? null : Number.isNaN(parsed) ? 0 : parsed }));
              }}
            />
            <p id="team-template-cap-hint" className="meta">Los puestos por API comparten este límite de tokens. Déjalo vacío si prefieres usar solo los límites de cada puesto.</p>
            <ErrorList id="team-template-cap-errors" errors={grouped.cap} />
          </div>
        </div>

        <h4>Niveles</h4>
        <ErrorList id="team-template-structure-errors" errors={grouped.structure} />
        <ol className="teams-levels" aria-label="Niveles del equipo, de arriba abajo">
          {draft.levels.map((level, li) => {
            const levelErrorsId = `team-level-${li}-errors`;
            const levelErrors = grouped.levels[li] ?? [];
            const min = level.role === 'workers' ? 2 : 1;
            const max = level.role === 'orchestration' ? 1 : level.role === 'supervision' ? TEAM_LIMITS.maxSeatsPerSupervisionLevel : TEAM_LIMITS.maxWorkerSeats;
            const nameInvalid = levelErrors.some(e => /nombre/i.test(e));
            return (
              <li key={level.id + li} className="teams-level" data-role={level.role} id={`team-level-${li}`} tabIndex={-1}
                aria-labelledby={`team-level-${li}-title`}>
                <fieldset aria-describedby={levelErrors.length ? levelErrorsId : undefined}>
                  <legend id={`team-level-${li}-title`}>Nivel {li + 1} · {level.role === 'supervision' ? level.name : ROLE_LABELS[level.role]}</legend>
                  <p className="meta">
                    {level.role === 'orchestration' && 'Elige quién coordina. Con un cliente local, ARCONTE prepara el reparto. Si eliges un modelo por API, puedes pedirle una propuesta con tu autorización y revisarla antes de lanzar el equipo.'}
                    {level.role === 'supervision' && `De 1 a ${TEAM_LIMITS.maxSeatsPerSupervisionLevel} puestos. Revisa lo que entregan los niveles inferiores.`}
                    {level.role === 'workers' && `De 2 a ${TEAM_LIMITS.maxWorkerSeats} puestos de investigación. Puedes usar el mismo cliente en varios frentes o combinar clientes con suscripción y modelos por API; solo reciben el texto aprobado.`}
                  </p>
                  {level.role === 'supervision' && (
                    <div className="teams-field">
                      <label htmlFor={`team-level-${li}-name`}>Nombre del nivel</label>
                      <input
                        id={`team-level-${li}-name`}
                        type="text"
                        maxLength={60}
                        value={level.name}
                        aria-invalid={nameInvalid ? true : undefined}
                        aria-describedby={nameInvalid ? levelErrorsId : undefined}
                        onChange={e => updateLevel(li, { ...level, name: e.target.value })}
                      />
                    </div>
                  )}
                  <ErrorList id={levelErrorsId} errors={levelErrors} />
                  <ol className="teams-seats">
                    {level.seats.map((seat, si) => (
                      <li key={seat.id + si}>
                        <SeatEditor
                          idBase={`team-l${li}-s${si}`}
                          seat={seat}
                          onChange={next => updateSeat(li, si, next)}
                          agents={level.role === 'workers'
                            ? READONLY_CLI_AGENTS.filter(id => canTakeTeamRole(id, 'researcher'))
                            : TEAM_CLI_AGENTS.filter(id => canTakeTeamRole(id, 'reviewer'))}
                          allowApi
                          showAccess
                          connections={usableConnections}
                          codexModels={codexModels}
                          errors={grouped.seats[seatKey(li, si)] ?? []}
                          onRemove={level.role === 'orchestration' ? undefined : () => updateLevel(li, { ...level, seats: level.seats.filter((_, j) => j !== si) })}
                          removeDisabled={level.seats.length <= min}
                        />
                      </li>
                    ))}
                  </ol>
                  <div className="teams-actions">
                    {level.role !== 'orchestration' && (
                      <button type="button" className="button" disabled={level.seats.length >= max} onClick={() => addSeat(li)}>
                        {level.role === 'workers' ? 'Añadir frente' : 'Añadir puesto de supervisión'}
                      </button>
                    )}
                    {level.role === 'supervision' && (
                      <button type="button" className="button" onClick={() => setDraft(d => ({ ...d, levels: d.levels.filter((_, i) => i !== li) }))}>
                        Quitar nivel
                      </button>
                    )}
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ol>
        <div className="teams-actions">
          <button type="button" className="button" disabled={supervisionCount >= TEAM_LIMITS.maxSupervisionLevels || draft.levels.length >= TEAM_LIMITS.maxLevels} onClick={addSupervision}>
            Añadir nivel de supervisión
          </button>
          <span className="meta">{supervisionCount} de {TEAM_LIMITS.maxSupervisionLevels} niveles de supervisión.</span>
        </div>

        <h4 id="team-check" tabIndex={-1}>Verificación</h4>
        <p className="meta">Elige un cliente compatible distinto de los que investigan. Cambiar de modelo dentro del mismo cliente no basta. Si el titular no está disponible al preparar el plan, entrará su respaldo.</p>
        <SeatEditor
          idBase="team-verifier"
          seat={draft.verifier}
          onChange={verifier => setDraft(d => ({ ...d, verifier: { ...verifier, access: 'read-only' } }))}
          agents={READONLY_CLI_AGENTS.filter(id => canTakeTeamRole(id, 'verifier'))}
          allowApi={false}
          showAccess={false}
          connections={usableConnections}
          codexModels={codexModels}
          errors={grouped.verifier}
        />

        <h4>Segunda opinión</h4>
        <div className="teams-check">
          <input
            id="team-second-opinion-enabled"
            type="checkbox"
            checked={draft.secondOpinion !== null}
            aria-describedby="team-second-opinion-hint"
            onChange={e => setDraft(d => {
              if (!e.target.checked) return { ...d, secondOpinion: null };
              const withModels = connections.filter(c => c.enabledModels.length);
              const member = withModels.length ? apiMember(withModels) : cliMember('claude-code', codexModels);
              return { ...d, secondOpinion: newSeat(nextId('segunda-opinion', usedSeatIds(d)), 'Segunda opinión', member) };
            })}
          />
          <label htmlFor="team-second-opinion-enabled">Añadir una segunda opinión</label>
        </div>
        <p id="team-second-opinion-hint" className="meta">
          Al verificar el trabajo, el agente que elijas puede recibir los informes y el contenido de las fuentes del proyecto.
          La consulta puede consumir cuota o generar cargos de API. Su opinión es orientativa. El verificador emite el dictamen y tú decides si aceptas el resultado.
        </p>
        {draft.secondOpinion && (
          <SeatEditor
            idBase="team-second-opinion"
            seat={draft.secondOpinion}
            onChange={secondOpinion => setDraft(d => ({ ...d, secondOpinion }))}
            agents={TEAM_CLI_AGENTS.filter(id => canTakeTeamRole(id, 'reviewer'))}
            allowApi
            showAccess
            connections={usableConnections}
            codexModels={codexModels}
            errors={grouped.secondOpinion}
          />
        )}
        <ErrorList id={templateErrorId} errors={grouped.other} />
      </fieldset>

      {!readOnly && (
        <div className="teams-actions">
          <button type="submit" className="button primary" disabled={busy || errors.length > 0 || !dirty}>Guardar plantilla</button>
          <button type="button" className="button" disabled={busy || !dirty} onClick={() => setDraft(cloneTemplate(template))}>Descartar cambios</button>
        </div>
      )}
    </form>
  );
}

// ── Lista de plantillas ────────────────────────────────────────────────────────────────

export interface TeamTemplatesViewProps {
  snapshot: TeamTemplatesSnapshot | null;
  connections: readonly ApiConnection[];
  codexModels?: readonly string[];
  selectedId: string | null;
  busy?: boolean;
  error?: string | null;
  notice?: string | null;
  announce?: boolean;
  onSelect(id: string): void;
  onDuplicate(id: string): void;
  onSetDefault(id: string): void;
  onRemove(id: string): void;
  onSave(draft: TeamTemplate): Promise<boolean> | boolean | void;
  onReload?(): void;
}

/** Vista presentacional de «Equipo». No llama a `window.arconte`. */
export function TeamTemplatesView(props: TeamTemplatesViewProps) {
  const { snapshot, busy = false, error = null, notice = null, announce = true } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [pendingRemoval, setPendingRemoval] = useState<TeamTemplate | null>(null);
  const templates = snapshot?.templates ?? [];
  const selected = templates.find(t => t.id === props.selectedId) ?? templates.find(t => t.id === snapshot?.defaultTemplateId) ?? templates[0] ?? null;
  const stale = error === STALE_REVISION_MESSAGE;
  const customCount = templates.filter(t => !t.builtin).length;

  return (
    <section className="settings-card teams-panel" aria-labelledby="team-templates-title" data-testid="team-templates-panel">
      <h2 id="team-templates-title">Equipo</h2>
      <p className="meta">
        Elige los agentes y modelos para cada tarea. Asigna quién coordina, investiga, revisa y verifica
        según las capacidades de cada conexión. La decisión final sigue siendo tuya.
      </p>
      {error && (
        <div role="alert" className="status-banner is-error" data-testid="team-templates-error">
          <p>{error}</p>
          {stale && props.onReload && <button type="button" className="button" onClick={props.onReload}>Volver a cargar plantillas</button>}
        </div>
      )}
      <p role="status" aria-live={announce ? 'polite' : 'off'} className="teams-live" data-testid="team-templates-status">{notice ?? ''}</p>

      {snapshot === null ? (
        <p className="meta">Cargando plantillas…</p>
      ) : (
        <>
          <div className="teams-field">
            <label htmlFor="team-default-template">Plantilla predeterminada</label>
            <select id="team-default-template" value={snapshot.defaultTemplateId} disabled={busy} onChange={e => props.onSetDefault(e.target.value)}>
              {templates.map(t => <option key={t.id} value={t.id}>{t.name}{t.builtin ? ' (de fábrica)' : ''}</option>)}
            </select>
          </div>
          <ul className="teams-template-list" aria-label="Plantillas de equipo">
            {templates.map(t => (
              <li key={t.id} className="teams-template-item" aria-current={selected?.id === t.id ? 'true' : undefined}>
                <span className="teams-template-name">{t.name}</span>
                {t.builtin && <span className="teams-badge">De fábrica</span>}
                {snapshot.defaultTemplateId === t.id && <span className="teams-badge">Predeterminada</span>}
                <span className="teams-actions">
                  <button type="button" className="button" aria-pressed={selected?.id === t.id} onClick={() => props.onSelect(t.id)}>
                    {t.builtin ? 'Ver' : 'Editar'}
                  </button>
                  <button type="button" className="button" disabled={busy || customCount >= TEAM_LIMITS.maxTemplates} onClick={() => props.onDuplicate(t.id)}>Duplicar</button>
                  {!t.builtin && (
                    <button type="button" className="button teams-danger" disabled={busy} onClick={() => { setPendingRemoval(t); dialog.current?.showModal(); }}>Eliminar</button>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {selected && (
            <TeamTemplateEditor
              key={`${selected.id}:${selected.revision}`}
              template={selected}
              connections={props.connections}
              codexModels={props.codexModels}
              busy={busy}
              announce={announce}
              onSave={props.onSave}
            />
          )}
        </>
      )}

      <dialog ref={dialog} className="teams-dialog" aria-labelledby="team-template-remove-title" onClose={() => setPendingRemoval(null)}>
        <div className="teams-dialog-body">
          <h3 id="team-template-remove-title">¿Eliminar la plantilla «{pendingRemoval?.name ?? ''}»?</h3>
          <p>Las ejecuciones ya lanzadas conservan su reparto sellado. Esta acción no se puede deshacer.</p>
          <div className="teams-actions">
            <button type="button" className="button" onClick={() => dialog.current?.close()}>Cancelar</button>
            <button
              type="button"
              className="button teams-danger"
              onClick={() => {
                const target = pendingRemoval;
                dialog.current?.close();
                if (target) props.onRemove(target.id);
              }}
            >
              Eliminar plantilla
            </button>
          </div>
        </div>
      </dialog>
    </section>
  );
}

// ── Contenedor ─────────────────────────────────────────────────────────────────────────

function resolveTemplatesApi(api?: TeamTemplatesApi): TeamTemplatesApi | undefined {
  if (api) return api;
  return typeof window !== 'undefined' ? window.arconte?.teamTemplates : undefined;
}

export interface TeamTemplatesPanelProps {
  api?: TeamTemplatesApi;
  /** Si se omite, el panel carga las conexiones por su cuenta. */
  connections?: readonly ApiConnection[];
  connectionsApi?: ApiConnectionsApi;
}

/** Contenedor: carga y guarda plantillas a través de `window.arconte.teamTemplates`. */
export function TeamTemplatesPanel({ api, connections, connectionsApi }: TeamTemplatesPanelProps) {
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<TeamTemplatesSnapshot | null>(null);
  const [ownConnections, setOwnConnections] = useState<ApiConnection[]>([]);
  const [codexModels, setCodexModels] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const client = resolveTemplatesApi(api);
    if (!client) { setError('Las plantillas de equipo no están disponibles en esta ventana.'); return; }
    try {
      setSnapshot(await client.getSnapshot());
      setError(null);
    } catch (err) {
      setError(friendlyError(err));
    }
  }, [api]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (connections) return;
    const client = connectionsApi ?? (typeof window !== 'undefined' ? window.arconte?.apiConnections : undefined);
    let cancelled = false;
    client?.getSnapshot().then(s => { if (!cancelled) setOwnConnections(s.connections); }, () => { /* sin conexiones */ });
    return () => { cancelled = true; };
  }, [connections, connectionsApi]);

  useEffect(() => {
    let cancelled = false;
    const codex = typeof window !== 'undefined' ? window.arconte?.codex : undefined;
    codex?.listModels?.().then(catalog => {
      if (!cancelled) setCodexModels((catalog.models ?? []).map(m => m.id));
    }, () => { /* Codex opcional si no está instalado */ });
    return () => { cancelled = true; };
  }, []);

  const run = async (task: (client: TeamTemplatesApi) => Promise<TeamTemplatesSnapshot>, message: string, select?: (before: TeamTemplatesSnapshot | null, after: TeamTemplatesSnapshot) => string | null) => {
    const client = resolveTemplatesApi(api);
    if (!client) return false;
    setBusy(true);
    setError(null);
    const before = snapshot;
    try {
      const after = await task(client);
      setSnapshot(after);
      const nextSelected = select?.(before, after);
      if (nextSelected) setSelectedId(nextSelected);
      setNotice(message);
      return true;
    } catch (err) {
      setError(friendlyError(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const newTemplateId = (before: TeamTemplatesSnapshot | null, after: TeamTemplatesSnapshot) =>
    after.templates.find(t => !before?.templates.some(b => b.id === t.id))?.id ?? null;

  return (
    <TeamTemplatesView
      snapshot={snapshot}
      connections={connections ?? ownConnections}
      codexModels={codexModels}
      selectedId={selectedId}
      busy={busy}
      error={error}
      notice={notice}
      announce={announce}
      onSelect={setSelectedId}
      onReload={() => { void load(); }}
      onDuplicate={id => { void run(c => c.duplicate({ id }), 'Plantilla duplicada. Ya puedes editar la copia.', newTemplateId); }}
      onSetDefault={id => { void run(c => c.setDefault({ id }), 'Plantilla predeterminada actualizada.'); }}
      onRemove={id => { void run(c => c.remove({ id }), 'Plantilla eliminada.', () => null).then(ok => { if (ok && selectedId === id) setSelectedId(null); }); }}
      onSave={draft => run(
        c => c.save({ template: { id: draft.id, name: draft.name.trim(), levels: draft.levels, verifier: draft.verifier, secondOpinion: draft.secondOpinion, runTokenCap: draft.runTokenCap, revision: draft.revision } }),
        `Plantilla «${draft.name.trim()}» guardada.`,
      )}
    />
  );
}
