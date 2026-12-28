import { composerKey, composerKeys } from './ui/composer-key.ts';
import { createElement, lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { supervisedAccessNote } from '../../../../packages/contracts/src/agent-capabilities.ts';
import type { AcpApproval, AcpHistoryEntry, AcpOutput, AcpProject, AcpRunState, AcpWorkspaceSnapshot, AgentChoice, AgentConfig } from '../../../../packages/contracts/src/acp-workspace.ts';
import { cliAgentProviderLabels, cliAgentProviders, type CliAgentProvider } from '../../../../packages/contracts/src/cli-agent-project.ts';
import { conversationForms, parseConversationForm, validateFormAnswers, type ConversationForm } from '../../../../packages/contracts/src/conversation-form.ts';
import { workspaceError, type WorkspaceError } from './acp-feedback.ts';
import { AgentMarkdown } from './acp-markdown.tsx';
import { CliAgentProject } from './cli-agent-project.tsx';
import { CodexProject } from './codex-project.tsx';
import type { FormContext } from './conversation-form.tsx';
import { ProjectRecords } from './project-records.tsx';
import { ProjectDirectory } from './project-directory.tsx';
import { ProjectActivity } from './project-activity.tsx';
import { ProjectMessages } from './project-messages.tsx';
import type { ProjectProductionView as ProjectProductionViewType } from './production/ProjectProductionView.tsx';

// «Producción y calidad» y sus estudios se cargan bajo demanda o se precargan en idle.
let productionViewPromise: Promise<{ default: typeof ProjectProductionViewType }> | null = null;
let resolvedProductionView: typeof ProjectProductionViewType | null = null;

function loadProjectProductionView() {
  if (!productionViewPromise) {
    const attempt = import('./production/ProjectProductionView.tsx').then(module => {
      resolvedProductionView = module.ProjectProductionView;
      return { default: module.ProjectProductionView };
    });
    productionViewPromise = attempt;
    // Una carga fallida no se conserva: el siguiente intento vuelve a importar el módulo.
    void attempt.catch(() => { if (productionViewPromise === attempt) productionViewPromise = null; });
  }
  return productionViewPromise;
}

export function prefetchProjectProductionView(): void {
  void loadProjectProductionView();
}

const ProjectProductionView = lazy(loadProjectProductionView);

/**
 * Decide la vía de pintado una sola vez, al montarse, para no desmontar la vista a mitad de uso.
 * Tras un fallo de carga, el reintento vuelve a importar el módulo y esta superficie se monta
 * de nuevo ya con la vista resuelta.
 */
const ProductionSurface = memo(function ProductionSurface({
  project,
  active,
  labSimulatorsEnabled,
  onOpenForge,
}: {
  project: AcpProject;
  active: boolean;
  labSimulatorsEnabled: boolean;
  onOpenForge?: (tab: 'workflows' | 'visual-studio', projectId?: string) => void;
}) {
  const [resolvedView] = useState(() => resolvedProductionView);
  if (resolvedView) {
    return createElement(resolvedView, { key: project.id, project, active, labSimulatorsEnabled, onOpenForge });
  }
  return (
    <Suspense fallback={<p className="acp-note" role="status">Cargando producción y calidad…</p>}>
      <ProjectProductionView
        key={project.id}
        project={project}
        active={active}
        labSimulatorsEnabled={labSimulatorsEnabled}
        onOpenForge={onOpenForge}
      />
    </Suspense>
  );
});
import { ScreenControlPanel } from './screen-control-panel.tsx';
import { ProposedDiff } from './ui/code-review.tsx';
import { ErrorBoundary } from './ui/error-boundary.tsx';
import { SupervisedHandoff } from './ui/supervised-handoff.tsx';
import { readStoredValue, writeStoredValue } from './ui/safe-storage.ts';
import { migrationFolderKey } from './ui/workspace-migration.ts';
import { useDispatchIntent } from './ui/use-dispatch-intent.ts';
import { confirmedModel, ModelChoice, ModelIdentity, ModelLabel, ModelPicker } from './ui/model-identity.tsx';
import { FileIcon, projectScene, WorkspaceScene } from './ui/workspace-art.tsx';
import { ProductLabel } from './ui/product-label.tsx';
import { toolProduct } from './ui/product-origin.ts';
import { DecisionButton } from './ui/decision-button.tsx';
import { ActionIcon } from './ui/icons.tsx';
import { useKept } from './kept-state.ts';
import { acpAnswers, acpDrafts, acpTaskTitles } from './project-drafts.ts';
import './acp-workspace.css';
import './conversation.css';
import './project-hub.css';

const runLabels: Record<AcpRunState, string> = {
  ready: 'Lista', running: 'En curso', 'waiting-permission': 'Revisa el diálogo de permisos de ARCONTE',
  cancelling: 'Cancelando', completed: 'Finalizada', cancelled: 'Cancelada',
  interrupted: 'Interrumpida', failed: 'Falló',
};
const historyLabels: Record<AcpHistoryEntry['kind'], string> = {
  user: 'Tú', assistant: 'Agente', tool: 'Herramienta', permission: 'Permiso', status: 'Estado',
};
const permissionScope: Record<string, string> = {
  allow_once: 'Permitir esta vez', allow_always: 'Permitir de forma persistente',
  reject_once: 'Rechazar esta vez', reject_always: 'Rechazar de forma persistente',
};
const operationLabels: Record<string, string> = { read: 'Lectura de archivos', edit: 'Edición de archivos', delete: 'Eliminación', execute: 'Ejecución de comandos', search: 'Búsqueda', move: 'Movimiento de archivos', fetch: 'Acceso a red', think: 'Razonamiento', other: 'Acción del agente' };
const timeFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });

function isWorking(state: AcpRunState) {
  return state === 'running' || state === 'waiting-permission' || state === 'cancelling';
}

export function choices(config: AgentConfig): AgentChoice[] {
  return config.options.flatMap(option => 'group' in option ? option.options : [option]);
}

function isModel(config: AgentConfig) {
  return config.category === 'model' || config.id === 'model';
}

export function isReasoning(config: AgentConfig) {
  return /^(thought_level|thinking|reasoning|reasoning_effort)$/.test(config.category ?? '')
    || /^(thought_level|thinking|reasoning|reasoning_effort)$/.test(config.id);
}

function catalogName(id: string | null, catalog: unknown): string | undefined {
  if (!id || !Array.isArray(catalog)) return undefined;
  const config = catalog.find(entry => entry && (entry.id === 'model' || entry.category === 'model'));
  if (!Array.isArray(config?.options)) return undefined;
  for (const group of config.options) {
    const options = Array.isArray(group?.options) ? group.options : [group];
    for (const option of options) {
      if (option?.value === id && typeof option.name === 'string' && option.name) return option.name;
    }
  }
  return undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function textField(value: Record<string, unknown> | undefined, keys: string[]) {
  for (const key of keys) if (typeof value?.[key] === 'string') return value[key] as string;
  return undefined;
}

function permissionPreview(tool: Record<string, unknown>) {
  const input = record(tool.rawInput) ?? record(tool.args);
  const locations = Array.isArray(tool.locations) ? tool.locations.map(record).filter(item => !!item) : [];
  const content = Array.isArray(tool.content) ? tool.content.map(record).filter(item => !!item) : [];
  const changes = content.filter(item => item.type === 'diff').map(item => ({
    path: textField(item, ['path', 'filePath']),
    before: textField(item, ['oldText']),
    after: textField(item, ['newText']),
  })).filter(item => item.before !== undefined || item.after !== undefined);
  if (!changes.length) {
    const after = textField(input, ['newText', 'new_text', 'Content', 'content', 'text']);
    const before = textField(input, ['oldText', 'old_text']);
    if (after !== undefined || before !== undefined) changes.push({ path: textField(input, ['Path', 'path', 'filePath', 'file_path']), before, after });
  }
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const item of [...locations, ...content, input, record(tool.args), tool]) {
    const path = textField(item, ['Path', 'path', 'filePath', 'file_path', 'TargetFile', 'target_file']);
    if (path && !seen.has(path.replaceAll('\\', '/'))) { paths.push(path); seen.add(path.replaceAll('\\', '/')); }
  }
  return { paths, changes, overwrite: input?.Overwrite === true || input?.overwrite === true };
}

function ErrorMessage({ error }: { error: WorkspaceError }) {
  return <><p>{error.message}</p><details><summary>Detalles técnicos</summary><pre className="acp-json">{error.detail}</pre></details></>;
}

function timestamp(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? timeFormat.format(date) : value;
}

// --- reconciliación de la instantánea: inicio ---
/** Igualdad estructural de datos planos, como los que llegan por IPC. */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) if (!sameData(a[index], b[index])) return false;
    return true;
  }
  const prototype: unknown = Object.getPrototypeOf(a);
  // Fechas, mapas y demás objetos con estado interno no se comparan por sus claves.
  if (prototype !== Object.getPrototypeOf(b) || (prototype !== Object.prototype && prototype !== null)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) if (!Object.hasOwn(right, key) || !sameData(left[key], right[key])) return false;
  return true;
}

function keepUnchanged<T>(previous: T[], next: T[], idOf: (item: T) => string): T[] {
  const known = new Map(previous.map(item => [idOf(item), item] as const));
  let same = previous.length === next.length;
  const merged = next.map((item, index) => {
    const before = known.get(idOf(item));
    const kept = before !== undefined && sameData(before, item) ? before : item;
    if (kept !== previous[index]) same = false;
    return kept;
  });
  return same ? previous : merged;
}

/**
 * Conserva la identidad de lo que no cambió entre dos lecturas. Si nada cambió devuelve la
 * instantánea anterior, de modo que el sondeo no vuelve a pintar ninguna vista.
 */
function reconcileSnapshot(previous: AcpWorkspaceSnapshot | null, next: AcpWorkspaceSnapshot): AcpWorkspaceSnapshot {
  if (!previous) return next;
  const projects = keepUnchanged(previous.projects, next.projects, item => item.id);
  const tasks = keepUnchanged(previous.tasks, next.tasks, item => item.id);
  const connections = keepUnchanged(previous.connections, next.connections, item => item.projectId);
  const approvals = keepUnchanged(previous.approvals, next.approvals, item => item.id);
  return projects === previous.projects && tasks === previous.tasks
    && connections === previous.connections && approvals === previous.approvals
    ? previous
    : { ...next, projects, tasks, connections, approvals };
}
// --- reconciliación de la instantánea: fin ---

/** Intervalo del sondeo mientras se muestra «Producción y calidad». */
const PRODUCTION_POLL_MS = 2500;

const Configuration = memo(function Configuration({ config, value, disabled, onChange }: { config: AgentConfig; value?: string; disabled: boolean; onChange: (value: string) => void }) {
  const model = isModel(config);
  const label = model ? 'Modelo' : isReasoning(config) ? 'Razonamiento' : config.name;
  const available = choices(config);
  const selectedValue = value ?? config.currentValue;
  const selected = available.find(choice => choice.value === selectedValue);
  const id = `acp-config-${encodeURIComponent(config.id)}`;
  const Picker = model ? ModelPicker : 'select';
  const Choice = model ? ModelChoice : 'option';
  const renderOption = (choice: AgentChoice) => <Choice key={choice.value} value={choice.value}>{choice.name}</Choice>;
  return <div className="acp-field">
    <label htmlFor={id}>{label}</label>
    <Picker id={id} value={selectedValue} disabled={disabled}
      aria-describedby={selected?.description ? `${id}-description` : undefined}
      onChange={event => onChange(event.target.value)}>
      {!selected && <Choice value={selectedValue} disabled>{selectedValue || (model ? 'Elige un modelo' : 'Sin confirmar')}</Choice>}
      {config.options.map(option => 'group' in option
        ? <optgroup key={`group-${option.group}`} label={option.name ?? option.group}>
          {option.options.map(renderOption)}
        </optgroup>
        : renderOption(option))}
    </Picker>
    {selected?.description && <p className="acp-note" id={`${id}-description`}>{selected.description}</p>}
  </div>;
});

function permissionConsequence(kind?: string): string {
  switch (kind) {
    case 'read': return 'El agente solicita leer el contenido de los archivos indicados. Comprueba que puede conocer esos datos.';
    case 'edit': return 'El agente solicita cambiar archivos. Compara la propuesta con el contenido anterior antes de decidir.';
    case 'delete': return 'El agente solicita eliminar archivos. Comprueba que podrás recuperarlos antes de autorizar.';
    case 'execute': return 'El agente solicita ejecutar un comando en tu equipo. Revisa la instrucción completa en los detalles.';
    case 'move': return 'El agente solicita mover archivos. Comprueba tanto el origen como el destino.';
    case 'fetch': return 'El agente solicita acceder a la red. Comprueba el destino y los datos que compartiría.';
    default: return 'Revisa el alcance en los detalles. Si el efecto no está claro, rechaza la solicitud.';
  }
}

export const PermissionRequest = memo(function PermissionRequest({ approval, taskTitle, disabled, respond }: {
  approval: AcpApproval; taskTitle: string; disabled: boolean; respond: (optionId: string | null) => void;
}) {
  const preview = permissionPreview(approval.toolCall);
  const kind = textField(approval.toolCall, ['kind']);
  const kindLabel = kind ? operationLabels[kind] : undefined;
  const operation = textField(approval.toolCall, ['name']);
  const persistent = approval.options.filter(option => option.kind === 'allow_always' || option.kind === 'reject_always');
  const once = approval.options.filter(option => !persistent.includes(option));
  const optionButton = (option: AcpApproval['options'][number]) => {
    const decision = option.kind === 'allow_once' || option.kind === 'allow_always' ? 'allow'
      : option.kind === 'reject_once' || option.kind === 'reject_always' ? 'deny' : 'neutral';
    return <DecisionButton key={option.optionId} className="acp-permission-option" decision={decision}
      data-option-id={option.optionId} disabled={disabled} onClick={() => respond(option.optionId)}>
      {Object.hasOwn(permissionScope, option.kind) ? permissionScope[option.kind] : option.name}
      {approval.options.filter(item => item.kind === option.kind).length > 1 && <small>{option.name}</small>}
    </DecisionButton>;
  };
  return <section className="acp-approval" data-permission-id={approval.id} aria-labelledby={`acp-approval-${approval.id}`}>
    <p className="acp-eyebrow"><ActionIcon name="shield" /> Permiso pendiente · Antigravity · {taskTitle}</p>
    <h3 id={`acp-approval-${approval.id}`} tabIndex={-1}>{kindLabel ?? (approval.title || 'Acción del agente')}</h3>
    {kindLabel && approval.title && approval.title !== operation && !/^File\s/i.test(approval.title) && <p className="acp-note">{approval.title}</p>}
    {preview.paths.length > 0 ? <div className="acp-request-paths"><strong>Rutas de la acción</strong><ul>
      {preview.paths.map(path => <li key={path}><code>{path}</code></li>)}
    </ul></div> : <p className="acp-note">El agente no informó rutas para esta acción.</p>}
    {preview.overwrite && <p className="acp-note acp-warning">La solicitud permite reemplazar el archivo si ya existe.</p>}
    <p className="ph-consequence">{permissionConsequence(kind)}</p>
    {preview.changes.length > 0 && <details open className="acp-proposed-content">
      <summary>Contenido propuesto</summary>
      {preview.changes.map((change, index) => <div className="acp-proposed-file" key={`${index}-${change.path ?? ''}`}>
        {change.path && <p className="acp-proposed-path workspace-file-label"><FileIcon path={change.path} /><code>{change.path}</code></p>}
        {change.before !== undefined && <div><p className="acp-content-label">Antes</p><pre className="acp-preview" tabIndex={0} role="region" aria-label={`Contenido anterior${change.path ? `: ${change.path}` : ''}`}>{change.before}</pre></div>}
        {change.after !== undefined && <div><p className="acp-content-label">{change.before !== undefined ? 'Después' : 'Contenido nuevo'}</p><pre className="acp-preview" tabIndex={0} role="region" aria-label={`Contenido propuesto${change.path ? `: ${change.path}` : ''}`}>{change.after}</pre></div>}
        {change.before !== undefined && change.after !== undefined && <ProposedDiff before={change.before} after={change.after} />}
      </div>)}
    </details>}
    <details><summary>Detalles técnicos</summary><pre className="acp-json">{JSON.stringify(approval.toolCall, null, 2)}</pre></details>
    <div className="acp-permission-choices" role="group" aria-label="Decidir sobre esta solicitud">
      {!once.some(option => option.kind === 'reject_once') &&
        <DecisionButton decision="deny" disabled={disabled} onClick={() => respond(null)}>Rechazar solicitud</DecisionButton>}
      {once.map(optionButton)}
    </div>
    {persistent.length > 0 && <div className="acp-permission-persistent">
      <p className="acp-note"><ActionIcon name="history" /> Estas opciones también afectan a futuras solicitudes del agente.</p>
      <div className="acp-permission-choices" role="group" aria-label="Decisiones persistentes">{persistent.map(optionButton)}</div>
    </div>}
  </section>;
});

function ResponseSummary({ entry, entries }: { entry: AcpHistoryEntry; entries: AcpHistoryEntry[] }) {
  const response = record(entry.data?.formResponse);
  const source = entries.find(e => e.id === response?.entryId && e.kind === 'assistant');
  const form = source && conversationForms(source.text).find(f => f.id === response?.formId);
  const validated = form && validateFormAnswers(form, response);
  if (!form || !validated || Object.keys(validated.errors).length) return <>{entry.text}</>;
  const answer = validated.answers;
  return <div className="conversation-response-summary"><h3>{form.title}</h3><dl>{form.fields.map(field => {
    const value = answer.values[field.id]; const label = (v: string) => field.options?.find(o => o.id === v)?.label ?? v;
    const shown = Array.isArray(value) ? value.map(label).join(', ') : typeof value === 'boolean' ? (value ? 'Sí' : 'No') : label(value ?? '');
    return shown ? <div key={field.id}><dt>{field.label}</dt><dd>{shown}</dd></div> : null;
  })}</dl>{answer.comment && <p>{answer.comment}</p>}<p className="acp-note">Respuesta registrada · el estado de la tarea indica si el agente pudo continuar.</p></div>;
}

export const History = memo(function History({ entries, outputs, open, disabled, formContext, promptId = 'acp-prompt' }: {
  entries: AcpHistoryEntry[]; outputs: AcpOutput[]; open: (path: string) => void; disabled: boolean;
  formContext?: (entry: AcpHistoryEntry) => FormContext; promptId?: string;
}) {
  const activity = (entry: AcpHistoryEntry) => entry.kind === 'tool' || entry.kind === 'permission';
  const groups: AcpHistoryEntry[][] = [];
  for (const entry of entries) {
    const previous = groups.at(-1);
    if (activity(entry) && previous?.[0] && activity(previous[0])) previous.push(entry);
    else groups.push([entry]);
  }
  const latestMessage = entries.findLast(entry => entry.kind === 'user' || entry.kind === 'assistant');
  const products = (group: AcpHistoryEntry[]) => [...new Set(group.flatMap(entry => {
    const product = entry.kind === 'tool' && toolProduct(entry.data);
    return product ? [product] : [];
  }))];
  const renderEntry = (entry: AcpHistoryEntry) => <li key={entry.id} data-product={entry.kind === 'tool' ? toolProduct(entry.data) : undefined} className={`acp-entry acp-entry-${entry.kind}`}>
      <div className="acp-entry-heading">{entry.kind === 'assistant'
        ? <ModelIdentity compact model={confirmedModel(entry.data?.confirmedModel, entry.data?.confirmedModelName)} detail="Agente" />
        : <strong>{historyLabels[entry.kind]}{products([entry]).map(product => <ProductLabel key={product} product={product} />)}</strong>}<time dateTime={entry.at}>{timestamp(entry.at)}</time></div>
      <div className="acp-message">{entry.kind === 'assistant' ? <AgentMarkdown text={entry.text} outputs={outputs} open={open} disabled={disabled} formContext={formContext?.(entry)}
          onReply={entry === latestMessage && !disabled && !(Array.isArray(entry.data?.forms) && entry.data.forms.length)
            ? () => document.getElementById(promptId)?.focus() : undefined} />
        : entry.kind === 'user' && entry.data?.formResponse ? <ResponseSummary entry={entry} entries={entries} />
          : entry.kind === 'tool' && typeof entry.data?.kind === 'string' ? operationLabels[entry.data.kind] ?? entry.text : entry.text}</div>
      {entry.data && Object.keys(entry.data).some(key => !['forms', 'formResponse', 'formSessionId'].includes(key)) && <details>
        <summary>{entry.kind === 'tool' ? 'Detalles y resultado de la herramienta' : 'Detalles del registro'}</summary>
        <pre className="acp-json">{JSON.stringify(Object.fromEntries(Object.entries(entry.data).filter(([key]) => !['forms', 'formResponse', 'formSessionId'].includes(key))), null, 2)}</pre>
      </details>}
    </li>;
  return entries.length ? <ol className="acp-history" aria-label="Historial de la tarea">
    {groups.map(group => activity(group[0]!) ? <li key={group[0]!.id} className="acp-activity-entry">
      <details open={group.some(entry => entry.data?.status === 'failed')}><summary>Actividad del agente · {group.length} {group.length === 1 ? 'registro' : 'registros'}{products(group).map(product => <ProductLabel key={product} product={product} />)}</summary>
        <ol aria-label="Detalle de la actividad del agente">{group.map(renderEntry)}</ol>
      </details></li> : renderEntry(group[0]!))}
  </ol> : <p className="acp-note">Esta tarea todavía no tiene actividad. Escribe la primera instrucción.</p>;
});

export interface ProjectJumpRequest { seq: number; acpProjectId?: string; name: string; root?: string; taskId?: string }

function projectNameKey(name: string) {
  return name.trim().normalize('NFC').toLowerCase();
}

export function projectLabels(projects: readonly Pick<AcpProject, 'id' | 'name' | 'root'>[]) {
  const counts = new Map<string, number>();
  for (const project of projects) {
    const key = projectNameKey(project.name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map(projects.map(({ id, name, root }) =>
    [id, counts.get(projectNameKey(name)) === 1 ? name : `${name} · ${root}`] as const));
}

// Una referencia con identidad propia nunca se sustituye por un proyecto que solo comparte nombre.
function resolveProjectJump(projects: readonly AcpProject[], target: ProjectJumpRequest) {
  if (target.acpProjectId) return projects.find(item => item.id === target.acpProjectId);
  if (target.root) {
    const root = migrationFolderKey(target.root);
    return projects.find(item => migrationFolderKey(item.root) === root);
  }
  const key = projectNameKey(target.name);
  const matches = projects.filter(item => projectNameKey(item.name) === key);
  return matches.length === 1 ? matches[0] : undefined;
}

const NEW_CONVERSATION_ID = '__new__';
const directCliProviders: readonly CliAgentProvider[] = cliAgentProviders.filter(provider => provider !== 'gemini');
const singleTurnProviders = new Set<CliAgentProvider>(['opencode', 'kimi', 'deepseek']);

const NewProjectForm = memo(function NewProjectForm({
  busy,
  folderError,
  prefill,
  onClearFolderError,
  onChooseFolder,
  onCreateProject,
}: {
  busy: boolean;
  folderError?: string;
  prefill: { seq: number; name: string; root: string } | null;
  onClearFolderError: () => void;
  onChooseFolder: () => Promise<string | null>;
  onCreateProject: (name: string, root: string) => Promise<boolean>;
}) {
  const [name, setName] = useState(prefill?.name ?? '');
  const [root, setRoot] = useState(prefill?.root ?? '');

  useEffect(() => {
    if (!prefill) return;
    setName(prefill.name);
    setRoot(prefill.root);
  }, [prefill]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onCreateProject(name.trim(), root.trim()).then(ok => {
      if (ok) {
        setName('');
        setRoot('');
      }
    });
  }

  return (
    <form className="acp-panel acp-project-form" id="acp-new-project" onSubmit={handleSubmit}>
      <h2>Agregar proyecto</h2>
      <div className="acp-field">
        <label htmlFor="acp-project-name">Nombre del proyecto</label>
        <input
          id="acp-project-name"
          value={name}
          required
          maxLength={100}
          autoComplete="off"
          readOnly={busy}
          onChange={event => setName(event.target.value)}
        />
      </div>
      <div className="acp-field">
        <label htmlFor="acp-project-root">Carpeta del proyecto</label>
        <div className="acp-folder-field">
          <input
            id="acp-project-root"
            value={root}
            required
            autoComplete="off"
            spellCheck={false}
            readOnly={busy}
            aria-invalid={!!folderError}
            aria-describedby={folderError ? 'acp-folder-note acp-folder-error' : 'acp-folder-note'}
            onChange={event => {
              setRoot(event.target.value);
              if (folderError) onClearFolderError();
            }}
          />
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={() => void onChooseFolder().then(folder => {
              if (!folder) return;
              setRoot(folder);
              const suggested = folder.split(/[\\/]/).filter(Boolean).at(-1);
              if (suggested && !suggested.endsWith(':')) setName(current => current.trim() ? current : suggested.slice(0, 100));
            })}
          >
            Elegir carpeta
          </button>
        </div>
        <p id="acp-folder-note" className="acp-note">Elige una carpeta existente para trabajar. Si dejas el nombre vacío, te sugerimos el de la carpeta al elegirla.</p>
        {folderError && <p id="acp-folder-error" className="form-error">{folderError}</p>}
      </div>
      <div className="acp-actions">
        <button className="button primary" type="submit" disabled={busy || !name.trim() || !root.trim()}>Guardar proyecto</button>
      </div>
    </form>
  );
});

export function focusProjectsIfOutside() {
  const title = document.getElementById('acp-workspace-title');
  if (title && !title.closest('.acp-workspace')?.contains(document.activeElement)) title.focus();
}

export const AcpWorkspace = memo(function AcpWorkspace({
  active = true,
  searchRequest = 0,
  projectJump = null,
  labSimulatorsEnabled = false,
  onOpenForge,
  onDirectChat,
  onOrganize,
}: {
  onOrganize?: () => void;
  onDirectChat?: (projectId: string, client: 'antigravity' | 'codex' | Exclude<CliAgentProvider, 'gemini'>, taskId?: string,
    mode?: import('./chat-work-modes.tsx').ChatMode, workId?: string) => void;
  active?: boolean;
  searchRequest?: number;
  projectJump?: ProjectJumpRequest | null;
  labSimulatorsEnabled?: boolean;
  onOpenForge?: (tab: 'workflows' | 'visual-studio', projectId?: string) => void;
}) {
  const api = window.arconte.acp;
  const sendIntent = useDispatchIntent();
  const formIntent = useDispatchIntent();
  const [snapshot, setSnapshot] = useState<AcpWorkspaceSnapshot | null>(null);
  const [loadError, setLoadError] = useState<WorkspaceError | null>(null);
  const [actionError, setActionError] = useState<WorkspaceError | null>(null);
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState('');
  const [formDrafts, setFormDrafts] = useKept(acpAnswers);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [projectPrefill, setProjectPrefill] = useState<{ seq: number; name: string; root: string } | null>(null);
  const [newTaskTitles, setNewTaskTitles] = useKept(acpTaskTitles);
  const [drafts, setDrafts] = useKept(acpDrafts);
  const [projectFormOpen, setProjectFormOpen] = useState(false);

  const [agent, setAgent] = useState<'antigravity' | 'codex' | CliAgentProvider>(() => {
    const saved = readStoredValue('arconte.projectAgent');
    if (saved === 'codex' || directCliProviders.includes(saved as CliAgentProvider)) return saved as 'codex' | CliAgentProvider;
    return 'antigravity';
  });
  const [agentSettings, setAgentSettings] = useState<Record<string, boolean>>({});
  const [focusTarget, setFocusTarget] = useState('');
  const [reviewInView, setReviewInView] = useState(false);
  const observeApprovals = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    // Mantener el atajo al desplazarse, sin tapar el permiso que se está leyendo.
    let activeObserver = true;
    const observer = new IntersectionObserver(entries => {
      // Un mismo lote puede incluir el estado inicial y el desplazamiento al permiso.
      const current = entries.at(-1);
      if (activeObserver && current) setReviewInView(current.isIntersecting);
    });
    observer.observe(element);
    return () => {
      activeObserver = false;
      observer.disconnect();
      setReviewInView(false);
    };
  }, []);
  const [outputState, setOutputState] = useState<{ taskId: string; files: AcpOutput[]; error?: WorkspaceError } | null>(null);
  const [outputRevision, setOutputRevision] = useState(0);
  const [surface, setSurface] = useState<'project' | 'search' | 'history' | 'screen' | 'production'>('project');
  const surfaceRef = useRef(surface);
  surfaceRef.current = surface;
  const projectButton = useRef<HTMLButtonElement>(null);
  const removeDialog = useRef<HTMLDialogElement>(null);
  const [handledJump, setHandledJump] = useState<ProjectJumpRequest | null>(null);
  const [snapshotJump, setSnapshotJump] = useState<ProjectJumpRequest | null>(null);
  const openingProject = projectJump !== null && projectJump !== handledJump;
  const labels = useMemo(() => projectLabels(snapshot?.projects ?? []), [snapshot?.projects]);
  useEffect(() => { if (searchRequest) setSurface('search'); }, [searchRequest]);
  const mounted = useRef(false);
  const hasSnapshotRef = useRef(false);
  hasSnapshotRef.current = snapshot !== null;
  const requestNumber = useRef(0);
  const actionInFlight = useRef(false);
  const pollDelayRef = useRef(800);

  const refresh = useCallback(async () => {
    const request = ++requestNumber.current;
    try {
      const next = await api.snapshot();
      if (mounted.current && request === requestNumber.current) {
        setSnapshot(current => reconcileSnapshot(current, next));
        setSnapshotJump(projectJump);
        setLoadError(null);
      }
    } catch (error) {
      if (mounted.current && request === requestNumber.current) setLoadError(workspaceError(error));
    }
  }, [api, projectJump]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!active) return;
    focusProjectsIfOutside();
    prefetchProjectProductionView();
  }, [active]);

  // El sondeo sigue en todas las superficies: los permisos y el estado de las tareas no pueden
  // congelarse en «Producción y calidad». Allí usa el intervalo lento, no se reinicia al entrar y,
  // como la instantánea conserva su identidad cuando nada cambió, no vuelve a pintar esa vista.
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      await refresh();
      if (!stopped) timer = setTimeout(() => { void poll(); }, surfaceRef.current === 'production' ? PRODUCTION_POLL_MS : pollDelayRef.current);
    }
    if (hasSnapshotRef.current && !openingProject) {
      timer = setTimeout(() => { void poll(); }, surfaceRef.current === 'production' ? PRODUCTION_POLL_MS : 120);
    } else {
      timer = setTimeout(() => { void poll(); }, 30);
    }
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [refresh, active]);

  useEffect(() => {
    if (!active || !focusTarget || pending) return;
    const target = document.getElementById(focusTarget);
    if (target) {
      if (focusTarget.startsWith('acp-approval-')) {
        target.scrollIntoView({ block: 'start', behavior: 'instant' });
        target.focus({ preventScroll: true });
        // Retirar el aviso en este mismo cuadro. El observador sigue el desplazamiento manual.
        const bounds = target.getBoundingClientRect();
        setReviewInView(bounds.height > 0 && bounds.top < window.innerHeight && bounds.bottom > 0);
      } else {
        target.focus();
      }
      setFocusTarget('');
    }
  }, [active, focusTarget, snapshot, pending]);

  const closeProjectForm = useCallback(() => {
    setProjectFormOpen(false);
    setProjectPrefill(null);
  }, []);

  useEffect(() => {
    // La vista puede conservar una lista anterior a la última importación en Inicio.
    if (!active || !projectJump || !openingProject || projectJump !== snapshotJump || !snapshot) return;
    setHandledJump(projectJump);
    const found = resolveProjectJump(snapshot.projects, projectJump);
    setSurface('project');
    setAgent('antigravity');
    if (found) {
      setProjectId(found.id);
      setTaskId(projectJump.taskId ?? null);
      closeProjectForm();
      const missing = projectJump.taskId && !snapshot.tasks.some(item => item.projectId === found.id && item.id === projectJump.taskId);
      setNotice(missing ? '' : `Proyecto «${labels.get(found.id)}» listo para trabajar.`);
      const isFoundConnected = snapshot.connections.find(c => c.projectId === found.id)?.state === 'connected';
      setFocusTarget(missing ? 'acp-active-task' : isFoundConnected ? 'acp-prompt' : 'acp-connect');
    } else {
      // La selección vacía exige elegir una carpeta antes de mostrar instrucciones o acciones.
      setProjectId('');
      setTaskId(null);
      setProjectFormOpen(true);
      setProjectPrefill({ seq: projectJump.seq, name: projectJump.name, root: projectJump.root ?? '' });
      setNotice(snapshot.projects.length
        ? `Elige la carpeta de «${projectJump.name}» en la lista de proyectos o agrega una nueva.`
        : `Completa la carpeta del proyecto «${projectJump.name}» para trabajar con el agente.`);
      setFocusTarget(snapshot.projects.length ? 'acp-project' : projectJump.root ? 'acp-project-name' : 'acp-project-root');
    }
  }, [active, projectJump, snapshotJump, snapshot, labels, closeProjectForm, openingProject]);

  const project = projectId === null ? snapshot?.projects[0] : snapshot?.projects.find(item => item.id === projectId);
  const selectedProjectId = project?.id;
  const newTaskTitle = project ? newTaskTitles[project.id] ?? '' : '';
  const projectTasks = snapshot?.tasks.filter(task => task.projectId === project?.id) ?? [];
  const task = taskId === null ? projectTasks[0] : projectTasks.find(item => item.id === taskId);
  const missingTask = taskId !== null && taskId !== NEW_CONVERSATION_ID && !task;
  const connection = snapshot?.connections.find(item => item.projectId === project?.id);
  const configs = connection?.configOptions ?? [];
  const modelConfig = configs.find(isModel);
  const offersGemini = modelConfig && choices(modelConfig).some(option => /gemini/i.test(option.name + ' ' + option.value) && !/orchestrator/i.test(option.name));
  const suggestedModel = modelConfig ? (choices(modelConfig).find(c => c.value === modelConfig.currentValue) ?? choices(modelConfig)[0]) : undefined;
  const projectModel = confirmedModel(project?.confirmedModel, catalogName(project?.confirmedModel ?? null, configs) ?? project?.confirmedModelName);
  const recordedCatalog = task?.confirmedModel && task.history.findLast(entry => entry.data?.sessionId === task.sessionId
    && entry.data?.confirmedModel === task.confirmedModel && Array.isArray(entry.data?.configOptions))?.data?.configOptions;
  const taskModel = confirmedModel(task?.confirmedModel, task?.confirmedModelName ?? catalogName(task?.confirmedModel ?? null, recordedCatalog));
  const runningTask = projectTasks.find(item => isWorking(item.state));
  const projectWorking = !!runningTask;
  // Storage keeps insertion order. An older task may have received the most recent reply.
  const lastTask = runningTask ?? projectTasks.reduce<typeof task>((latest, candidate) => {
    const stamp = candidate.history.at(-1)?.at ?? candidate.createdAt;
    return !latest || stamp >= (latest.history.at(-1)?.at ?? latest.createdAt) ? candidate : latest;
  }, undefined);
  const lastUpdate = runningTask?.history.at(-1);
  const lastAction = lastUpdate?.kind === 'tool' && typeof lastUpdate.data?.kind === 'string'
    ? operationLabels[lastUpdate.data.kind] : undefined;
  const activity = !runningTask ? '' : runningTask.state !== 'running' ? runLabels[runningTask.state]
    : lastUpdate?.kind === 'assistant' ? 'Respuesta en curso'
    : lastAction ? `Última actividad · ${lastAction}` : 'Esperando respuesta del agente';
  const taskWorking = task ? isWorking(task.state) : false;
  const approvals = snapshot?.approvals.filter(approval => projectTasks.some(item => item.id === approval.taskId)) ?? [];
  const pendingApprovals = snapshot?.approvals ?? [];
  const needsRecovery = !!task?.sessionId && !connection?.activeTaskIds.includes(task.id);
  const busy = !!pending;
  const connected = connection?.state === 'connected';
  pollDelayRef.current = projectWorking || approvals.length > 0 || connection?.state === 'connecting' ? 800 : 2500;
  const compactAgent = connected && !!projectModel && project?.requestedModel === project?.confirmedModel && !connection.error;
  const scene = loadError ? 'recovery' : snapshot && projectScene({
    hasProject: !!project, hasPermission: approvals.length > 0, needsRecovery, connected, state: task?.state,
  });
  // A fresh object also invalidates a pending send on a round trip A → B → A.
  const destination = useMemo(() => ({
    visible: active && !openingProject && surface === 'project' && agent === 'antigravity',
    project: selectedProjectId, root: project?.root, taskId,
  }), [active, openingProject, surface, agent, selectedProjectId, project?.root, taskId]);
  const shown = useRef(destination);
  useLayoutEffect(() => { shown.current = destination; }, [destination]);
  const stillHere = () => mounted.current && destination.visible && shown.current === destination;
  const keyFor = (id?: string) => JSON.stringify([selectedProjectId, project?.root, id]);
  const draftKey = project ? keyFor(missingTask ? taskId : task?.id) : '';
  const prompt = draftKey ? drafts[draftKey] ?? '' : '';
  const canSend = !missingTask && !busy && !projectWorking && connected && !connection.error && !needsRecovery && !!prompt.trim()
    && !!project?.confirmedModel && project.requestedModel === project.confirmedModel;
  const connectionLabel = connection?.state === 'connecting' ? 'Conectando'
    : connected ? 'Conectado' : connection?.state === 'error' ? 'Error de conexión' : 'Sin conexión';
  const announcement = [project?.name, connectionLabel, task ? `${task.title}: ${runLabels[task.state]}` : '',
    approvals.length === 1 ? '1 permiso pendiente' : approvals.length ? `${approvals.length} permisos pendientes` : '', notice].filter(Boolean).join('. ');
  const currentTaskId = task?.id;
  const historyLength = task?.history.length;
  const taskState = task?.state;
  const outputs = outputState?.taskId === currentTaskId ? outputState?.files ?? [] : [];
  useEffect(() => {
    if (!active || !currentTaskId) return;
    let stopped = false;
    void api.listOutputs(currentTaskId).then(files => {
      if (!stopped) setOutputState({ taskId: currentTaskId, files });
    }).catch(error => {
      if (!stopped) setOutputState({ taskId: currentTaskId, files: [], error: workspaceError(error) });
    });
    return () => { stopped = true; };
  }, [api, active, currentTaskId, historyLength, taskState, outputRevision]);

  const act = useCallback(async (label: string, operation: () => Promise<void>) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setPending(label);
    setActionError(null);
    setNotice('');
    try {
      await operation();
      await refresh();
    } catch (error) {
      if (mounted.current) {
        const feedback = workspaceError(error, label);
        setActionError(feedback);
        setFocusTarget(feedback.field === 'folder' ? 'acp-project-root' : 'acp-action-error');
      }
      await refresh();
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setPending('');
    }
  }, [refresh]);

  const openOutput = useCallback((path: string) => {
    if (selectedProjectId) void act('Abriendo resultado…', () => api.openOutput(selectedProjectId, path));
  }, [act, api, selectedProjectId]);

  const openInEncuadre = useCallback((targetTaskId: string, path: string) => {
    if (!selectedProjectId) return;
    void act('Abriendo en Encuadre…', async () => {
      const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
      await window.arconte.screenControl.open(targetTaskId, path, theme);
      setSurface('screen');
      setNotice(`Se abrió «${path}» en Encuadre.`);
    });
  }, [act, selectedProjectId]);

  const handleClearFolderError = useCallback(() => {
    setActionError(current => (current?.field === 'folder' ? null : current));
  }, []);

  const handleChooseFolder = useCallback(async (): Promise<string | null> => {
    if (actionInFlight.current) return null;
    actionInFlight.current = true;
    setPending('Eligiendo carpeta…');
    setActionError(null);
    setNotice('');
    try {
      const folder = await api.chooseFolder();
      return mounted.current ? folder : null;
    } catch (error) {
      if (mounted.current) {
        const feedback = workspaceError(error, 'Eligiendo carpeta…');
        setActionError(feedback);
        setFocusTarget(feedback.field === 'folder' ? 'acp-project-root' : 'acp-action-error');
      }
      return null;
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setPending('');
    }
  }, [api]);

  const handleCreateProject = useCallback(async (name: string, root: string): Promise<boolean> => {
    if (actionInFlight.current) return false;
    actionInFlight.current = true;
    setPending('Guardando proyecto…');
    setActionError(null);
    setNotice('');
    try {
      const created = await api.createProject(name, root);
      if (!mounted.current) return false;
      // Actualiza la lista local con el proyecto recién devuelto sin duplicar lectura IPC de snapshot.
      setSnapshot(current =>
        current
          ? {
              ...current,
              projects: current.projects.some(item => item.id === created.id)
                ? current.projects
                : [...current.projects, created],
            }
          : current,
      );
      setProjectId(created.id);
      setTaskId(null);
      setProjectFormOpen(false);
      setProjectPrefill(null);
      setSurface('project');
      setNotice(`Se guardó el proyecto ${created.name}. Elige un agente para tu primer encargo.`);
      setFocusTarget(agent === 'antigravity' ? 'acp-connect' : 'project-agent');
      return true;
    } catch (error) {
      if (mounted.current) {
        const feedback = workspaceError(error, 'Guardando proyecto…');
        setActionError(feedback);
        setFocusTarget(feedback.field === 'folder' ? 'acp-project-root' : 'acp-action-error');
      }
      void refresh();
      return false;
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setPending('');
    }
  }, [agent, api, refresh]);

  function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project) return;
    const target = project.id;
    const projectDraftKey = keyFor();
    void act('Guardando tarea…', async () => {
      const created = await api.createTask(target, newTaskTitle.trim());
      if (!mounted.current) return;
      if (created.projectId !== target) throw new Error('La tarea corresponde a otro proyecto.');
      if (stillHere()) setTaskId(created.id);
      setNewTaskTitles(current => ({ ...current, [target]: '' }));
      setDrafts(current => {
        const pendingDraft = current[projectDraftKey];
        if (!pendingDraft) return current;
        const next = { ...current, [keyFor(created.id)]: pendingDraft };
        delete next[projectDraftKey];
        return next;
      });
      if (!stillHere()) return;
      setNotice(`Se guardó la tarea ${created.title}.`);
      setFocusTarget('acp-prompt');
    });
  }

  // Chat directo y Proyectos comparten la conexión. El último sondeo de esta
  // vista puede ser anterior a un cambio de modelo o de hilo en la otra.
  async function verifyDestination(expected?: AcpWorkspaceSnapshot['tasks'][number]) {
    const now = await api.snapshot();
    const current = now.projects.find(item => item.id === project?.id);
    const live = now.connections.find(item => item.projectId === project?.id);
    const model = live?.configOptions.find(isModel);
    const selected = project?.confirmedModel;
    const thread = expected && now.tasks.find(item => item.id === expected.id && item.projectId === project?.id);
    if (!stillHere() || !project || !current || current.root !== project.root
      || !selected || current.confirmedModel !== selected || current.requestedModel !== selected
      || !live || live.state !== 'connected' || live.error || live.sessionId !== connection?.sessionId
      || !model || model.id !== modelConfig?.id || model.currentValue !== selected
      || !choices(model).some(option => option.value === selected)
      || now.tasks.some(item => item.projectId === project.id && isWorking(item.state))
      || (expected && (!thread || thread.state !== expected.state || thread.sessionId !== expected.sessionId
        || thread.history.length !== expected.history.length || thread.history.at(-1)?.id !== expected.history.at(-1)?.id
        || (thread.sessionId && !live.activeTaskIds.includes(thread.id))))) {
      throw new Error('Confirma el destino antes de enviar. Cambió el proyecto, el modelo o la conversación. Se conservó tu borrador.');
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (missingTask || !project || !prompt.trim() || projectWorking || needsRecovery || !connected || connection.error
      || !project.requestedModel || project.requestedModel !== project.confirmedModel) return;
    const submitted = prompt;
    const currentDraftKey = draftKey;
    const deliver = (taskId: string) => sendIntent({ taskId, prompt: submitted.trim() },
      request => api.send(request.taskId, request.prompt, request.dispatchId));
    if (!task) {
      const autoTitle = (newTaskTitle.trim() || submitted.trim().split(/\r?\n/)[0] || 'Conversación con agente').slice(0, 120);
      void act('Creando tarea y enviando instrucción…', async () => {
        await verifyDestination();
        const created = await api.createTask(project.id, autoTitle);
        if (!mounted.current) return;
        if (created.projectId !== project.id) throw new Error('Confirma el proyecto de la nueva tarea. Se conservó tu borrador.');
        const createdKey = keyFor(created.id);
        // El borrador y el título pasan a la tarea recién creada: si el envío falla, la instrucción
        // sigue en la caja de esa tarea en lugar de quedar oculta en el borrador del proyecto.
        setNewTaskTitles(current => current[project.id] === newTaskTitle ? { ...current, [project.id]: '' } : current);
        setDrafts(current => {
          const pendingDraft = current[currentDraftKey];
          if (!pendingDraft || currentDraftKey === createdKey) return current;
          const next = { ...current, [createdKey]: pendingDraft };
          delete next[currentDraftKey];
          return next;
        });
        try {
          await verifyDestination(created);
        } finally {
          if (stillHere()) setTaskId(created.id);
        }
        await deliver(created.id);
        if (mounted.current) setDrafts(current => current[createdKey] === submitted ? { ...current, [createdKey]: '' } : current);
      });
      return;
    }
    const target = task.id;
    void act('Enviando instrucción…', async () => {
      await verifyDestination(task);
      await deliver(target);
      if (mounted.current) setDrafts(current => current[currentDraftKey] === submitted ? { ...current, [currentDraftKey]: '' } : current);
    });
  }

  function reviewPermission(approval: AcpApproval) {
    const owner = snapshot?.tasks.find(item => item.id === approval.taskId);
    if (!owner) return;
    setAgent('antigravity');
    setProjectId(owner.projectId);
    setSurface('project');
    setTaskId(owner.id);
    setFocusTarget(`acp-approval-${approval.id}`);
  }

  function formContext(entry: AcpHistoryEntry): FormContext {
    const target = task!;
    const key = `${target.id}:${entry.id}`;
    const index = target.history.indexOf(entry);
    const answered = new Set(target.history.filter(e => e.kind === 'user' && (e.data?.formResponse as { entryId?: string } | undefined)?.entryId === entry.id)
      .map(e => (e.data!.formResponse as { formId: string }).formId));
    const formActive = target.state === 'completed' && entry.data?.formSessionId === target.sessionId
      && !target.history.slice(index + 1).some(e => e.kind === 'user' || (e.kind === 'assistant' && e.turnId !== entry.turnId));
    const blockedReason = busy || projectWorking ? 'Espera a que termine la operación actual.' : !connected ? 'Conecta el agente para enviar tu respuesta.'
      : needsRecovery ? 'Recupera la sesión para responder. Tu borrador se conserva.' : connection?.error ? 'Revisa el error de conexión antes de responder.'
        : !project?.confirmedModel || project.requestedModel !== project.confirmedModel ? 'Selecciona y confirma el modelo antes de responder.' : '';
    return {
      active: formActive, blockedReason, answered, streaming: taskWorking && entry.turnId === target.history.findLast(e => e.kind === 'user')?.turnId,
      forms: Array.isArray(entry.data?.forms) ? entry.data.forms.map(f => parseConversationForm(JSON.stringify(f))).filter((f): f is ConversationForm => !!f) : [], drafts: formDrafts[key] ?? {},
      change: (formId, answers) => setFormDrafts(current => ({ ...current, [key]: { ...current[key], [formId]: answers } })),
      submit: async (formId, answers) => {
        if (!formActive || blockedReason || actionInFlight.current) throw new Error(blockedReason || 'La pregunta ya no está disponible.');
        actionInFlight.current = true; setPending('Enviando respuesta…');
        try {
          await verifyDestination(target);
          await formIntent({ taskId: target.id, entryId: entry.id, formId, answers },
            input => api.respondToForm(input.taskId, input.entryId, input.formId, input.answers, input.dispatchId));
          setFormDrafts(current => { const updated = { ...current[key] }; delete updated[formId]; return { ...current, [key]: updated }; });
          setNotice('Respuesta registrada. Consulta el estado de la tarea para seguir la continuación.');
          setFocusTarget('acp-active-task');
        } finally { actionInFlight.current = false; setPending(''); await refresh(); }
      },
    };
  }

  function selectAgent(selected: typeof agent) {
    setAgent(selected);
    writeStoredValue('arconte.projectAgent', selected);
  }
  const promptId = agent === 'antigravity' ? 'acp-prompt' : agent === 'codex' ? 'codex-prompt' : 'cli-agent-prompt';

  return <section className="acp-workspace" aria-labelledby="acp-workspace-title">
    <header className="page-heading workspace-project-heading">
      <div><h1 id="acp-workspace-title" tabIndex={-1}>Proyectos con agente</h1>
        {!project && <p className="acp-note">Elige una carpeta para trabajar con archivos. Para empezar con una pregunta, abre Nuevo chat.</p>}</div>
      <div className="acp-actions">
        {onOrganize && <button type="button" className="button" onClick={onOrganize}>Organizar proyectos</button>}
        {project && surface === 'project' && <button type="button" className="button" onClick={() => setFocusTarget(promptId)}>Ir al mensaje</button>}
      </div>
      {!project && scene && <WorkspaceScene scene={scene} placement="project" />}
    </header>
    <p className="visually-hidden" role="status" aria-live={document.documentElement.dataset.announce === 'false' ? 'off' : 'polite'} aria-atomic="true">{announcement}</p>
    {loadError && <div className="acp-error" role="alert"><ErrorMessage error={loadError} />
      <button className="button" type="button" onClick={() => void refresh()}>Reintentar lectura</button></div>}
    {actionError && <div className="acp-error" id="acp-action-error" tabIndex={-1} role="alert"><ErrorMessage error={actionError} />
      <button className="button" type="button" onClick={() => setActionError(null)}>Ocultar mensaje</button></div>}
    {!openingProject && (pending || notice) && <p className="acp-feedback">{pending || notice}</p>}
    {(!snapshot || openingProject) && !loadError && <p role="status">Cargando proyectos…</p>}
    {snapshot && <div hidden={openingProject}>
      {pendingApprovals[0] && <div className="acp-permission-indicator" data-reviewing={reviewInView}>
        <p>{pendingApprovals.length === 1 ? 'Una acción espera tu permiso.' : `${pendingApprovals.length} acciones esperan tu permiso.`}</p>
        <button className="button" type="button" onClick={() => reviewPermission(pendingApprovals[0]!)}>Revisar permiso</button>
      </div>}
      <div className="ph-layout" data-overview={!!project && surface === 'project'}>
        <ProjectDirectory projects={snapshot.projects} current={project} active={active && !openingProject}
          select={id => {
            if (projectPrefill) closeProjectForm();
            setProjectId(id); setTaskId(null); setNotice(''); setSurface('project'); setFocusTarget('ph-project-title');
          }}>
        <div className="acp-field">
          <label htmlFor="acp-project">Proyecto</label>
          <select id="acp-project" value={project?.id ?? ''} disabled={!snapshot.projects.length}
            onChange={event => {
              if (projectPrefill) closeProjectForm();
              setProjectId(event.target.value); setTaskId(null); setNotice('');
            }}>
            {!project && <option value="" disabled>{snapshot.projects.length ? 'Elige un proyecto' : 'Todavía no hay proyectos'}</option>}
            {snapshot.projects.map(item => <option value={item.id} key={item.id}>{labels.get(item.id)}</option>)}
          </select>
        </div>
        </ProjectDirectory>
        <div className="ph-options">
        {project && surface === 'project' && <div className="acp-field codex-agent-field">
          <label htmlFor="project-agent">Agente</label>
          <ModelPicker id="project-agent" value={agent} aria-describedby="project-agent-help"
            onChange={event => selectAgent(event.target.value as typeof agent)}>
            <ModelChoice value="antigravity">Antigravity</ModelChoice>
            <ModelChoice value="codex">Codex</ModelChoice>
            {directCliProviders.map(provider => (
              <ModelChoice key={provider} value={provider}>
                {singleTurnProviders.has(provider) ? `${cliAgentProviderLabels[provider]} (consulta CLI de 1 turno)` : cliAgentProviderLabels[provider]}
              </ModelChoice>
            ))}
          </ModelPicker>
        </div>}
          <div className="ph-tools">
        <button className="button" type="button" aria-expanded={projectFormOpen || !project} aria-controls="acp-new-project"
          onClick={() => {
            setProjectFormOpen(!projectFormOpen);
            // Los datos sugeridos por un salto valen para una apertura: al cerrar el formulario se olvidan.
            if (projectFormOpen) setProjectPrefill(null);
            else setFocusTarget('acp-project-name');
          }}>Nuevo proyecto</button>
        {project && <button className="button" type="button" disabled={busy} onClick={() => removeDialog.current?.showModal()}>Quitar proyecto</button>}
          </div>
        </div>
        {project && surface === 'project' && <section className="ph-overview" aria-labelledby="ph-project-title">
          <div className="ph-title">
            <h2 id="ph-project-title" tabIndex={-1}>{project.name}</h2>
            <p dir="auto">{project.root}</p>
          </div>
          {onDirectChat && agent !== 'gemini' && !(agent === 'antigravity' && missingTask) &&
            <button type="button" className="ph-intent" aria-labelledby="ph-chat" aria-describedby="project-chat-switch-note"
              onClick={() => onDirectChat(project.id, agent, agent === 'antigravity' ? task?.id : undefined)}>
              <ActionIcon name="chat" size={20}/><span><strong id="ph-chat">Abrir en Chat directo</strong>
                <span id="project-chat-switch-note">Haz una pregunta con este proyecto. El borrador se queda aquí.</span></span><span aria-hidden="true">→</span>
            </button>}
          {onDirectChat &&
            <button type="button" className="ph-intent" data-testid="project-delegate" aria-labelledby="ph-delegate" aria-describedby="project-delegate-note"
              onClick={() => onDirectChat(project.id, agent === 'gemini' ? 'antigravity' : agent, undefined, 'individual')}>
              <ActionIcon name="team" size={20}/><span><strong id="ph-delegate">Delegar en el chat</strong>
                <span id="project-delegate-note">Elige un agente, reparte con @menciones o pide un plan. Tú autorizas cada acción.</span></span><span aria-hidden="true">→</span>
            </button>}
          <ProjectActivity key={JSON.stringify([project.id, project.root])} projectId={project.id} active={active && surface === 'project'}
            task={lastTask} detail={activity} openWork={onDirectChat && ((client, mode, id) => onDirectChat(project.id, client, undefined, mode, id))} selected={agent} view={next => {
              selectAgent(next);
              if (next === 'antigravity') setTaskId(lastTask?.id ?? null);
              setFocusTarget(next === 'antigravity' ? (lastTask ? 'acp-active-task' : connected ? 'acp-prompt' : 'acp-connect') : next === 'codex' ? 'codex-project-heading' : 'cli-agent-heading');
            }} />
        </section>}
      </div>
      {project && <dialog ref={removeDialog} className="record-dialog" aria-labelledby="acp-remove-title" aria-describedby="acp-remove-body">
        <h2 id="acp-remove-title">¿Quitar «{labels.get(project.id)}» de ARCONTE?</h2>
        <p id="acp-remove-body">La carpeta y sus archivos se quedan en tu equipo. Si vuelves a añadirla, recuperarás sus conversaciones.</p>
        <div className="acp-actions">
          <button className="button" type="button" onClick={() => removeDialog.current?.close()}>Cancelar</button>
          <button className="button primary" type="button" onClick={() => {
            removeDialog.current?.close();
            void act('Quitando proyecto…', async () => {
              await api.removeProject(project.id);
              setProjectId(null);
              setTaskId(null);
              setSurface('project');
              setNotice(`Se quitó «${labels.get(project.id)}». Su carpeta sigue en tu equipo.`);
              setFocusTarget('acp-workspace-title');
            });
          }}>Quitar proyecto</button>
        </div>
      </dialog>}
      {(projectFormOpen || !project) && (
        <NewProjectForm
          busy={busy}
          folderError={actionError?.field === 'folder' ? actionError.message : undefined}
          prefill={projectPrefill}
          onClearFolderError={handleClearFolderError}
          onChooseFolder={handleChooseFolder}
          onCreateProject={handleCreateProject}
        />
      )}
      {project && <>
        <nav className="project-record-nav" aria-label="Herramientas del proyecto">
          <button className="button" ref={projectButton} type="button" aria-current={surface === 'project' ? 'page' : undefined} onClick={() => setSurface('project')}><ActionIcon name="chat" />Conversación</button>
          <button className="button" type="button" aria-current={surface === 'search' ? 'page' : undefined} aria-keyshortcuts="Control+K" title="Buscar en proyecto (Ctrl+K)" onClick={() => setSurface('search')}><ActionIcon name="search" />Buscar en proyecto</button>
          <button className="button" type="button" aria-current={surface === 'history' ? 'page' : undefined} onClick={() => setSurface('history')}><ActionIcon name="history" />Historial y decisiones</button>
          <button className="button" type="button" aria-current={surface === 'screen' ? 'page' : undefined} onClick={() => setSurface('screen')}><ActionIcon name="panel" />Encuadre</button>
          <button className="button" type="button" data-testid="project-nav-production" aria-current={surface === 'production' ? 'page' : undefined} onClick={() => setSurface('production')}><ActionIcon name="check" />Producción y calidad</button>
        </nav>
        {surface === 'project' && <details className="ph-guide">
          <summary>¿Cómo trabajo en este proyecto?</summary>
          <div>
            <p><strong>Consulta.</strong> Elige un agente y escribe abajo o abre el chat. Prueba con «Resume el archivo de requisitos».</p>
            <p><strong>Delegación.</strong> En el chat, prueba «@Codex revisa el texto @Claude propone pruebas». Revisa qué recibirá cada agente antes de autorizarlo.</p>
            <p><strong>Seguimiento.</strong> En Actividad puedes abrir cada conversación. Usa Encuadre para revisar un archivo y Producción y calidad para consultar equipos y entregables.</p>
          </div>
        </details>}
        {(surface === 'search' || surface === 'history') && <ProjectRecords key={JSON.stringify([project.id, surface])} project={project} tasks={projectTasks} task={task} mode={surface}
          close={() => { setSurface('project'); projectButton.current?.focus(); }}
          openConversation={id => { setAgent('antigravity'); setTaskId(id); setSurface('project'); setFocusTarget('acp-active-task'); }} openFile={openOutput} openInEncuadre={openInEncuadre} />}
        {surface === 'screen' && <ScreenControlPanel projectId={project.id} active={active} />}
        {surface === 'production' && (
          <ErrorBoundary key={project.id} message="No se pudo mostrar «Producción y calidad». El proyecto y sus tareas no se modificaron." onRetry={loadProjectProductionView}>
            <ProductionSurface
              project={project}
              active={active && surface === 'production'}
              labSimulatorsEnabled={labSimulatorsEnabled}
              onOpenForge={onOpenForge}
            />
          </ErrorBoundary>
        )}
        <div hidden={surface !== 'project'}>
        <div className="ph-agent-note">
          <p id="project-agent-help" className="acp-note">
            {agent === 'antigravity'
              ? connected
                ? offersGemini
                  ? 'Para usar Gemini, abre «Modelo y configuración» y elige una variante disponible en Antigravity.'
                  : 'Antigravity está conectado. Su catálogo actual no ofrece una opción de Gemini para elegir directamente.'
                : 'Conecta Antigravity para ver los modelos de tu sesión, incluidos los de Gemini que tengas disponibles.'
              : 'Al cambiar de agente, cada uno conserva sus propios mensajes y borradores.'}
            {agent === 'antigravity' && ' ' + supervisedAccessNote}
          </p>
        </div>
        <div hidden={agent !== 'codex'}><CodexProject project={project} active={active && surface === 'project' && agent === 'codex'} /></div>
        <div hidden={!directCliProviders.includes(agent as CliAgentProvider)}>
          <CliAgentProject project={project}
            provider={directCliProviders.includes(agent as CliAgentProvider) ? agent as CliAgentProvider : 'claude'}
            active={active && surface === 'project' && directCliProviders.includes(agent as CliAgentProvider)} />
        </div>
        {agent === 'antigravity' && <>
        <section className={`acp-panel acp-agent${compactAgent ? ' acp-agent-compact' : ''}`} aria-labelledby="acp-agent-title">
          {compactAgent ? (
            <div className="acp-agent-bar">
              <div>
                <div className="acp-section-heading"><h2 id="acp-agent-title">Agente del proyecto</h2><span className="acp-badge">{connectionLabel}</span></div>
                <p className="acp-project-path">{project.root}</p>
              </div>
              <ModelIdentity compact model={projectModel} detail="Antigravity" />
            </div>
          ) : <>
            <div className="acp-section-heading"><h2 id="acp-agent-title">Agente del proyecto</h2><span className="acp-badge">{connectionLabel}</span></div>
            <p className="acp-project-path">{project.root}</p>
            <ModelIdentity model={projectModel} detail={projectModel && !connected ? 'Antigravity · Último modelo confirmado' : 'Antigravity'} />
          </>}
          {!connected && <button className="button" id="acp-connect" type="button" disabled={busy || projectWorking || connection?.state === 'connecting'}
            onClick={() => void act('Conectando agente…', () => api.connect(project.id))}>{connection?.state === 'error' ? 'Reintentar conexión' : 'Conectar agente'}</button>}
          {connection?.error && <div className="acp-error" role="alert"><ErrorMessage error={workspaceError(new Error(connection.error))} /></div>}
          <details className="acp-settings" open={agentSettings[project.id] ?? (connected && !project.requestedModel)}
            onToggle={event => { const open = event.currentTarget.open; setAgentSettings(current => current[project.id] === open ? current : { ...current, [project.id]: open }); }}>
          <summary>Modelo y configuración</summary>
          <p className="acp-note">Estos modelos dependen de tu sesión de Antigravity. Gemini CLI es independiente. Usa el relevo manual si prefieres continuar en la aplicación externa.</p>
          <div className="acp-config-grid">
            {configs.filter(config => isModel(config) || isReasoning(config)).map(config => <Configuration key={config.id}
              config={config} value={isModel(config) ? project.requestedModel ?? '' : undefined} disabled={busy || projectWorking || !connected}
              onChange={value => void act('Confirmando selección…', () => api.configure(project.id, config.id, value))} />)}
          </div>
          <dl className="acp-model-status">
            <div><dt>Modelo solicitado</dt><dd>{project.requestedModel
              ? <ModelLabel id={project.requestedModel}>{catalogName(project.requestedModel, configs) ?? project.requestedModel}</ModelLabel>
              : 'Sin seleccionar'}</dd></div>
            <div><dt>{connected ? 'Modelo confirmado' : 'Último modelo confirmado'}</dt><dd>{projectModel
              ? <ModelLabel id={projectModel.id}>{projectModel.name}</ModelLabel>
              : 'Modelo sin confirmar'}</dd></div>
          </dl>
          {!project.requestedModel && connected && <p className="acp-note">Elige un modelo para este proyecto antes de enviar una instrucción. La selección inicial del agente todavía no es tu preferencia guardada.</p>}
          {connected && connection.error && project.requestedModel && configs.some(config => isModel(config) && choices(config).some(choice => choice.value === project.requestedModel)) && <button
            className="button" type="button" disabled={busy || projectWorking} onClick={() => {
              const config = configs.find(isModel);
              if (config && project.requestedModel) void act('Confirmando selección…', () => api.configure(project.id, config.id, project.requestedModel!));
            }}>Reintentar selección de modelo</button>}
          <p className="acp-note">Si tu sesión ofrece un modelo Gemini con la etiqueta «Orchestrator», puedes pedirle que organice el trabajo en esta conversación. No envía tareas a otros clientes de ARCONTE. En Equipo puedes elegir otros modelos compatibles para coordinar.</p>
          <details className="acp-technical"><summary>Detalles del agente y del modelo</summary>
            <dl><div><dt>Modelo solicitado</dt><dd><code>{project.requestedModel ?? 'Sin seleccionar'}</code></dd></div>
              <div><dt>Modelo confirmado</dt><dd><code>{project.confirmedModel ?? 'Sin confirmar'}</code></dd></div>
              {project.agentVersion && <div><dt>Versión de Antigravity</dt><dd>{project.agentVersion}</dd></div>}</dl>
            <p>El catálogo muestra las opciones de tu sesión. Una tarea completada confirma la ejecución del modelo.</p>
          </details>
          <details className="acp-permission-note"><summary>Cómo se solicitan permisos</summary>
            <p>ARCONTE te pide permiso para conectar, recuperar una sesión o enviar un turno. Antigravity puede leer archivos directamente con los permisos del proceso. Si solicita una operación mediante el protocolo de conexión (ACP), solo puedes autorizar la lectura del archivo indicado. Para editar, compilar o probar, usa la aplicación oficial de Antigravity bajo tu supervisión.</p></details>
          </details>
          {project.requestedModel && project.requestedModel !== project.confirmedModel && <p className="acp-note acp-warning">El modelo solicitado todavía no está confirmado. Revisa «Modelo y configuración» antes de enviar.</p>}
        </section>
        {approvals.length > 0 && <div ref={observeApprovals} className="acp-approvals" aria-label="Permisos pendientes">
          {approvals.map(approval => <PermissionRequest key={approval.id} approval={approval}
            taskTitle={projectTasks.find(item => item.id === approval.taskId)?.title ?? 'Tarea'} disabled={busy}
            respond={optionId => void act('Enviando decisión…', async () => { await api.respondPermission(approval.id, optionId); setTaskId(approval.taskId); setFocusTarget('acp-active-task'); })} />)}
        </div>}
        <div className="acp-task-grid">

          <section className="acp-panel acp-conversation" aria-labelledby="acp-active-task">
            {task ? <>
              <div className="acp-section-heading">
                <h2 id="acp-active-task" tabIndex={-1}>{task.title}</h2>
                <span className="acp-badge">{runLabels[task.state]}</span>
                <button className="button" type="button" disabled={busy}
                  onClick={() => { setTaskId(NEW_CONVERSATION_ID); setNotice(''); setFocusTarget('acp-prompt'); }}>+ Nueva conversación</button>
              </div>
              <ModelIdentity model={taskModel} detail="Modelo de esta tarea" compact />
              {(task.requestedModel || task.confirmedModel || task.stopReason) && <details className="acp-technical"><summary>Detalles de la sesión</summary>
                <dl><div><dt>Modelo solicitado</dt><dd><code>{task.requestedModel ?? 'Sin seleccionar'}</code></dd></div>
                  <div><dt>Modelo confirmado</dt><dd><code>{task.confirmedModel ?? 'Sin confirmar'}</code></dd></div>
                  {task.stopReason && <div><dt>Motivo de cierre</dt><dd><code>{task.stopReason}</code></dd></div>}</dl>
              </details>}
              {needsRecovery && <p className="acp-note acp-warning">El historial está guardado. Recupera la sesión para continuar; no se reenviará la instrucción anterior.</p>}
              <div className="acp-actions">
                {needsRecovery && !taskWorking && <button className="button" type="button" disabled={busy || projectWorking}
                  onClick={() => void act('Recuperando sesión…', () => api.recover(task.id))}>Recuperar sesión</button>}
              </div>
            </> : missingTask ? <>
              <h2 id="acp-active-task" tabIndex={-1}>Conversación no disponible</h2>
              <p className="acp-warning" role="alert">Elige otra conversación del proyecto o empieza una nueva. El borrador de este hilo se conserva por separado.</p>
              <button type="button" className="button" disabled={busy}
                onClick={() => { setTaskId(NEW_CONVERSATION_ID); setNotice(''); setFocusTarget('acp-prompt'); }}>Nueva conversación</button>
            </> : <>
              <div className="acp-section-heading"><h2 id="acp-active-task" tabIndex={-1}>Nueva conversación en {project.name}</h2></div>
              <p className="acp-note">Escribe tu encargo. Al enviarlo se crea la tarea con {newTaskTitle.trim() ? 'el título que elegiste' : 'la primera línea como título'}.</p>
            </>}
            <div className="conversation-layout"><div className="conversation-main">
            {task && <ProjectMessages key={task.id}>
              <History entries={task.history} outputs={outputs} open={openOutput} disabled={busy} formContext={formContext} />
            </ProjectMessages>}
            {runningTask && <div className="project-progress">
              <span role="status" aria-live={document.documentElement.dataset.announce === 'false' ? 'off' : 'polite'}>Antigravity · {activity}</span>
              {runningTask.id !== task?.id && <button className="button" type="button" onClick={() => {
                setTaskId(runningTask.id);
                setFocusTarget('acp-active-task');
              }}>Ver tarea en curso · {runningTask.title}</button>}
            </div>}
            <form className="acp-prompt-form" onSubmit={send}>
              <div className="acp-field"><label htmlFor="acp-prompt">Instrucción para el agente</label>
                <textarea id="acp-prompt" value={prompt} rows={3} required maxLength={50000} readOnly={busy || missingTask}
                  placeholder={task?.history.length ? 'Continúa con esta tarea…' : '¿Qué necesitas? Por ejemplo, revisa el README y resume cómo iniciar el proyecto.'}
                  aria-keyshortcuts="Control+Enter Shift+Enter" onKeyDown={event => composerKey(event, canSend)}
                  aria-describedby="acp-prompt-note" onChange={event => {
                    const value = event.target.value; setDrafts(current => ({ ...current, [draftKey]: value }));
                  }} /></div>
              <p className="acp-note" id="acp-prompt-note">{composerKeys}. El mensaje incluye el contexto y el formato de preguntas para Antigravity. El borrador se conserva aunque cierres ARCONTE.</p>
              {(!connected || !project.requestedModel) && <div className="acp-actions">
                <p className="acp-note acp-warning">{!connected ? 'Conecta el agente de este proyecto para enviar la instrucción.' : 'Elige y confirma un modelo en «Modelo y configuración» para enviar la instrucción.'}</p>
                {!connected && <button className="button" type="button" disabled={busy || projectWorking || connection?.state === 'connecting'}
                  onClick={() => void act('Conectando agente…', () => api.connect(project.id))}>Conectar desde aquí</button>}
                {connected && !project.requestedModel && modelConfig && suggestedModel && <button className="button" type="button" disabled={busy || projectWorking}
                  onClick={() => void act('Confirmando selección…', () => api.configure(project.id, modelConfig.id, suggestedModel.value))}>Confirmar <ModelLabel id={suggestedModel.value}>{suggestedModel.name}</ModelLabel></button>}
              </div>}
              <div className="acp-actions">
                <button className="button primary" type="submit" aria-keyshortcuts="Enter" disabled={!canSend}>Enviar instrucción</button>
                {task && taskWorking && <button className="button" type="button" disabled={busy || task.state === 'cancelling'}
                  onClick={() => void act('Solicitando cancelación…', async () => { await api.cancel(task.id); setFocusTarget('acp-active-task'); })}>{task.state === 'cancelling' ? 'Cancelación solicitada' : 'Cancelar tarea'}</button>}
              </div>
            </form>
            <SupervisedHandoff client="Antigravity" root={project.root} prompt={prompt} model={project.requestedModel} />
            </div>{task && <aside className="acp-outputs" aria-labelledby="acp-outputs-title">
              <div className="acp-section-heading"><h3 id="acp-outputs-title">Archivos de la tarea</h3>
                <button className="button" type="button" onClick={() => setOutputRevision(value => value + 1)}>Actualizar archivos</button></div>
              {outputs.length ? <ul>{outputs.map(output => <li key={output.relativePath} className="acp-actions">
                <button className="button workspace-file-label" type="button" disabled={busy} onClick={() => openOutput(output.relativePath)}>
                  <FileIcon path={output.relativePath} /><span>Abrir {output.relativePath}</span>
                </button>
                <button className="button" type="button" disabled={busy} onClick={() => openInEncuadre(task.id, output.relativePath)}>Abrir en Encuadre</button>
              </li>)}</ul>
                : <p className="acp-note">Aquí aparecerán los documentos de texto que el agente cree o edite y que sigan disponibles en la carpeta del proyecto.</p>}
              {outputState?.taskId === task.id && outputState.error && <div className="acp-error" role="alert"><ErrorMessage error={outputState.error} /></div>}
            </aside>}</div>
          </section>
          <section className="acp-panel acp-task-list" aria-labelledby="acp-tasks-title">
            <h2 id="acp-tasks-title">Tareas del proyecto</h2>
            <form onSubmit={createTask} className="acp-new-task">
              <p className="acp-note" id="acp-task-optional">Opcional. Crea una tarea con nombre para escribir el encargo más tarde.</p>
              <div className="acp-field"><label htmlFor="acp-task-title">Título de la tarea</label><input id="acp-task-title"
                value={newTaskTitle} aria-describedby="acp-task-optional" maxLength={180} required autoComplete="off" readOnly={busy} onChange={event => { const value = event.target.value; setNewTaskTitles(current => ({ ...current, [project.id]: value })); }} /></div>
              <button className="button" type="submit" disabled={busy || !newTaskTitle.trim()}>Crear tarea</button>
            </form>
            {projectTasks.length ? <nav aria-label="Tareas con agente"><ul>
              {projectTasks.map(item => <li key={item.id}><button className="acp-task-button" type="button"
                aria-current={item.id === task?.id ? 'page' : undefined}
                onClick={() => { setTaskId(item.id); setNotice(''); setFocusTarget('acp-active-task'); }}>
                <span>{item.title}</span><small>{runLabels[item.state]}</small>
              </button></li>)}
            </ul></nav> : null}
          </section>
        </div>
        </>}
        </div>
      </>}
      {pending && <p className="acp-pending" role="status">{pending}</p>}
    </div>}
  </section>;
});
