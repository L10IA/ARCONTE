import { ModelChoice, ModelLabel, ModelPicker } from '../ui/model-identity.tsx';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  API_CONNECTION_PRESETS,
  API_CONNECTION_PRESET_INFO,
  API_MODEL_ID_PATTERN,
  MAX_API_CONNECTIONS,
  MAX_ENABLED_MODELS,
  type ApiConnection,
  type ApiConnectionPreset,
  type ApiConnectionsApi,
  type ApiConnectionsSnapshot,
  type ApiConnectionTestResult,
  type CreateApiConnectionInput,
  type SetApiConnectionKeyInput,
} from '../../../../../packages/contracts/src/api-workers.ts';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { friendlyError } from './teams-model.ts';

export const BILLING_NOTICE =
  'Las llamadas a un proveedor por API pueden facturarse en tu propia cuenta de ese proveedor. ARCONTE no paga ni estima ese costo.';

export function destinationLine(connection: Pick<ApiConnection, 'dataLeavesDevice' | 'host'>): string {
  return connection.dataLeavesDevice ? `Los datos salen a ${connection.host}` : 'Los datos no salen del equipo';
}

export function keyStatusLabel(connection: Pick<ApiConnection, 'hasKey' | 'keyStorage' | 'dataLeavesDevice'>): string {
  if (connection.hasKey && connection.keyStorage === 'encrypted') return 'Llave guardada cifrada';
  if (connection.hasKey && connection.keyStorage === 'session') return 'Llave solo durante esta sesión';
  return connection.dataLeavesDevice ? 'Sin llave' : 'Sin llave (opcional en una conexión local)';
}

export interface ApiConnectionsViewProps {
  snapshot: ApiConnectionsSnapshot | null;
  busy?: boolean;
  error?: string | null;
  notice?: string | null;
  announce?: boolean;
  /** Modelos descubiertos por conexión en esta sesión (aún no habilitados). */
  discovered?: Readonly<Record<string, readonly string[]>>;
  testResults?: Readonly<Record<string, ApiConnectionTestResult>>;
  onCreate(input: CreateApiConnectionInput): Promise<boolean> | boolean | void;
  onSetKey(input: SetApiConnectionKeyInput): Promise<boolean> | boolean | void;
  onForgetKey(id: string): void;
  onRemove(id: string): void;
  onTest(id: string): void;
  onDiscover(id: string): void;
  onSetEnabledModels(id: string, models: string[]): void;
}

/** Vista presentacional de «Conexiones por API». No llama a `window.arconte`. */
export function ApiConnectionsView(props: ApiConnectionsViewProps) {
  const { snapshot, busy = false, error = null, notice = null, announce = true } = props;
  const connections = snapshot?.connections ?? [];
  return (
    <section className="settings-card teams-panel" aria-labelledby="api-connections-title" data-testid="api-connections-panel">
      <h2 id="api-connections-title">Conexiones por API</h2>
      <p className="meta">
        Conecta modelos a los que accedes con tu propia API (NVIDIA NIM, OpenRouter u otro compatible con OpenAI) o con un
        servidor local. Trabajan como obreros sin herramientas: redactan propuestas que un superior revisa.
      </p>
      <p className="teams-billing-notice" data-testid="api-connections-billing">{BILLING_NOTICE}</p>
      {connections.length > 0 && connections.length < MAX_API_CONNECTIONS && (
        <div className="teams-actions">
          <button type="button" className="button" onClick={() => document.getElementById('api-connection-preset')?.focus()} disabled={busy}>
            Configurar otra conexión
          </button>
        </div>
      )}

      {error && <p role="alert" className="status-banner is-error" data-testid="api-connections-error">{error}</p>}
      <p role="status" aria-live={announce ? 'polite' : 'off'} className="teams-live" data-testid="api-connections-status">{notice ?? ''}</p>

      {snapshot === null ? (
        <p className="meta">Cargando conexiones…</p>
      ) : connections.length === 0 ? (
        <div className="teams-empty" data-testid="api-connections-empty">
          <p><strong>Aún no tienes conexiones.</strong></p>
          <p className="meta">
            ARCONTE no incluye llaves, conexiones activas ni modelos preconfigurados. Tú traes tu propia llave y eliges
            qué modelos habilitar. Una conexión sin llave no hace llamadas, salvo una local que no la pida.
          </p>
        </div>
      ) : (
        <ul className="teams-connection-list" aria-label="Conexiones registradas">
          {connections.map(connection => (
            <li key={connection.id}>
              <ConnectionCard
                connection={connection}
                encryptionAvailable={snapshot.encryptionAvailable}
                busy={busy}
                discovered={props.discovered?.[connection.id] ?? []}
                testResult={props.testResults?.[connection.id] ?? null}
                onSetKey={props.onSetKey}
                onForgetKey={props.onForgetKey}
                onRemove={props.onRemove}
                onTest={props.onTest}
                onDiscover={props.onDiscover}
                onSetEnabledModels={props.onSetEnabledModels}
              />
            </li>
          ))}
        </ul>
      )}

      <CreateConnectionForm
        busy={busy}
        disabled={connections.length >= MAX_API_CONNECTIONS}
        onCreate={props.onCreate}
      />
    </section>
  );
}

function CreateConnectionForm({ busy, disabled, onCreate }: {
  busy: boolean;
  disabled: boolean;
  onCreate: ApiConnectionsViewProps['onCreate'];
}) {
  const [preset, setPreset] = useState<ApiConnectionPreset>('nvidia-nim');
  const [label, setLabel] = useState<string>(API_CONNECTION_PRESET_INFO['nvidia-nim'].label);
  const [baseUrl, setBaseUrl] = useState<string>(API_CONNECTION_PRESET_INFO['nvidia-nim'].suggestedBaseUrl);
  const [touched, setTouched] = useState(false);
  const info = API_CONNECTION_PRESET_INFO[preset];
  const labelError = touched && !label.trim() ? 'Escribe un nombre para la conexión.' : null;
  const urlError = touched && !baseUrl.trim() ? 'Escribe la URL base del proveedor.' : null;

  const changePreset = (next: ApiConnectionPreset) => {
    const prevInfo = API_CONNECTION_PRESET_INFO[preset];
    const nextInfo = API_CONNECTION_PRESET_INFO[next];
    setPreset(next);
    if (!label.trim() || label === prevInfo.label) setLabel(nextInfo.label);
    if (!baseUrl.trim() || baseUrl === prevInfo.suggestedBaseUrl) setBaseUrl(nextInfo.suggestedBaseUrl);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!label.trim() || !baseUrl.trim()) return;
    const ok = await onCreate({ preset, label: label.trim(), baseUrl: baseUrl.trim() });
    if (ok !== false) {
      setTouched(false);
      setLabel(API_CONNECTION_PRESET_INFO[preset].label);
      setBaseUrl(API_CONNECTION_PRESET_INFO[preset].suggestedBaseUrl);
    }
  };

  return (
    <form className="teams-create-form" onSubmit={submit} aria-labelledby="api-connection-create-title" noValidate>
      <h3 id="api-connection-create-title">Añadir conexión</h3>
      <p className="teams-tip" id="api-preset-tip">
        {preset === 'local'
          ? 'Inicia el servidor en este equipo y comprueba el puerto. La dirección sugerida corresponde a Ollama.'
          : preset === 'openai-compatible'
            ? 'Copia la URL base que indica tu proveedor. Omite la ruta de chat y guarda la llave por separado después del alta.'
            : 'Confirma la dirección con tu proveedor y usa un nombre fácil de reconocer, por ejemplo «Análisis de costos». La llave se añade después.'}
      </p>
      <div className="teams-field-grid">
        <div className="teams-field">
          <label htmlFor="api-connection-preset">Plantilla</label>
          <ModelPicker id="api-connection-preset" aria-describedby="api-preset-tip" value={preset} disabled={busy || disabled} onChange={e => changePreset(e.target.value as ApiConnectionPreset)}>
            {API_CONNECTION_PRESETS.map(id => id === 'nvidia-nim' || id === 'openrouter'
              ? <ModelChoice key={id} value={id}>{API_CONNECTION_PRESET_INFO[id].label}</ModelChoice>
              : <option key={id} value={id}>{API_CONNECTION_PRESET_INFO[id].label}</option>)}
          </ModelPicker>
        </div>
        <div className="teams-field">
          <label htmlFor="api-connection-label">Nombre</label>
          <input
            id="api-connection-label"
            type="text"
            maxLength={60}
            value={label}
            disabled={busy || disabled}
            aria-invalid={labelError ? true : undefined}
            aria-describedby={labelError ? 'api-connection-label-error' : undefined}
            onChange={e => setLabel(e.target.value)}
          />
          {labelError && <p id="api-connection-label-error" className="form-error">{labelError}</p>}
        </div>
        <div className="teams-field teams-field-wide">
          <label htmlFor="api-connection-base-url">URL base</label>
          <input
            id="api-connection-base-url"
            type="url"
            inputMode="url"
            spellCheck={false}
            value={baseUrl}
            disabled={busy || disabled}
            aria-invalid={urlError ? true : undefined}
            aria-describedby={urlError ? 'api-connection-base-url-hint api-connection-base-url-error' : 'api-connection-base-url-hint'}
            onChange={e => setBaseUrl(e.target.value)}
          />
          <p id="api-connection-base-url-hint" className="meta">
            Se exige HTTPS, salvo en 127.0.0.1, ::1 y localhost. Los datos solo van al host de esta URL.
            {info.docsUrl ? ` Documentación del proveedor: ${info.docsUrl}` : ''}
          </p>
          {urlError && <p id="api-connection-base-url-error" className="form-error">{urlError}</p>}
        </div>
      </div>
      {disabled && <p className="meta">Llegaste al máximo de {MAX_API_CONNECTIONS} conexiones.</p>}
      <div className="teams-actions">
        <button type="submit" className="button primary" disabled={busy || disabled}>Añadir conexión</button>
      </div>
    </form>
  );
}

interface ConnectionCardProps {
  connection: ApiConnection;
  encryptionAvailable: boolean;
  busy: boolean;
  discovered: readonly string[];
  testResult: ApiConnectionTestResult | null;
  onSetKey: ApiConnectionsViewProps['onSetKey'];
  onForgetKey(id: string): void;
  onRemove(id: string): void;
  onTest(id: string): void;
  onDiscover(id: string): void;
  onSetEnabledModels(id: string, models: string[]): void;
}

function ConnectionCard(props: ConnectionCardProps) {
  const { connection: c, encryptionAvailable, busy } = props;
  const base = `api-connection-${c.id}`;
  const [keyDraft, setKeyDraft] = useState('');
  const [sessionOnly, setSessionOnly] = useState(!encryptionAvailable);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [manualModel, setManualModel] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const submitKey = async (event: FormEvent) => {
    event.preventDefault();
    const apiKey = keyDraft;
    // La llave no se conserva en el estado: se limpia antes de esperar la respuesta.
    setKeyDraft('');
    if (apiKey.trim().length < 8) { setKeyError('La llave debe tener al menos 8 caracteres.'); return; }
    if (!encryptionAvailable && !sessionOnly) {
      setKeyError('Este sistema no ofrece cifrado: marca «Solo durante esta sesión» para usar la llave.');
      return;
    }
    setKeyError(null);
    await props.onSetKey({ id: c.id, apiKey, sessionOnly: encryptionAvailable ? sessionOnly : true });
  };

  const models = [...new Set([...c.enabledModels, ...props.discovered])];
  const toggleModel = (model: string, enabled: boolean) => {
    const next = enabled ? [...c.enabledModels, model] : c.enabledModels.filter(m => m !== model);
    props.onSetEnabledModels(c.id, [...new Set(next)]);
  };
  const addManual = () => {
    const model = manualModel.trim();
    if (!API_MODEL_ID_PATTERN.test(model)) { setManualError('Identificador de modelo inválido.'); return; }
    if (c.enabledModels.includes(model)) { setManualError('Ese modelo ya está habilitado.'); return; }
    if (c.enabledModels.length >= MAX_ENABLED_MODELS) { setManualError(`Hasta ${MAX_ENABLED_MODELS} modelos por conexión.`); return; }
    setManualError(null);
    setManualModel('');
    props.onSetEnabledModels(c.id, [...c.enabledModels, model]);
  };
  const atModelLimit = c.enabledModels.length >= MAX_ENABLED_MODELS;
  // Los accesos solo mueven el foco. La persona decide cuándo contactar al proveedor.
  const nextStep = c.dataLeavesDevice && !c.hasKey
    ? { text: 'Comprueba el destino antes de guardar la llave del proveedor.', label: 'Ir al campo de llave', id: `${base}-key` }
    : c.enabledModels.length
      ? { text: 'En Equipo, edita una plantilla y elige «Obrero por API» para asignar un modelo habilitado.', label: 'Revisar modelos', id: `${base}-model-0` }
      : models.length
        ? { text: 'Marca los modelos que quieras ofrecer al equipo.', label: 'Elegir modelos', id: `${base}-model-0` }
        : { text: 'Consulta el catálogo del servidor o escribe el identificador de un modelo.', label: 'Ir a la búsqueda', id: `${base}-discover` };

  return (
    <article className="teams-connection" aria-labelledby={`${base}-title`} data-testid="api-connection">
      <header className="teams-connection-header">
        <h3 id={`${base}-title`}>{c.label}</h3>
        <span className="teams-badge">
          {c.preset === 'nvidia-nim' || c.preset === 'openrouter'
            ? <ModelLabel id={c.preset}>{API_CONNECTION_PRESET_INFO[c.preset].label}</ModelLabel>
            : API_CONNECTION_PRESET_INFO[c.preset].label}
        </span>
      </header>
      <dl className="teams-facts">
        <div><dt>Destino</dt><dd data-testid="api-connection-destination">{destinationLine(c)}</dd></div>
        <div><dt>URL base</dt><dd className="teams-mono">{c.baseUrl}</dd></div>
        <div><dt>Llave</dt><dd data-testid="api-connection-key-status">{keyStatusLabel(c)}</dd></div>
      </dl>
      {c.dataLeavesDevice && <p className="meta">Las llamadas de esta conexión pueden facturarse en tu cuenta de {c.host}.</p>}
      <div className="teams-tip">
        <span id={`${base}-tip`}>{nextStep.text}</span>
        <button type="button" className="button" disabled={busy} aria-describedby={`${base}-tip`}
          onClick={() => document.getElementById(nextStep.id)?.focus()}>{nextStep.label}</button>
      </div>

      <form className="teams-key-form" onSubmit={submitKey} aria-labelledby={`${base}-key-title`} noValidate>
        <h4 id={`${base}-key-title`}>{c.hasKey ? 'Reemplazar llave' : 'Añadir tu llave'}</h4>
        <div className="teams-field">
          <label htmlFor={`${base}-key`}>Llave de API</label>
          <input
            id={`${base}-key`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={keyDraft}
            disabled={busy}
            aria-invalid={keyError ? true : undefined}
            aria-describedby={keyError ? `${base}-key-hint ${base}-key-error` : `${base}-key-hint`}
            onChange={e => setKeyDraft(e.target.value)}
          />
          <p id={`${base}-key-hint`} className="meta">
            {encryptionAvailable
              ? 'Se guarda cifrada en este equipo y nunca se vuelve a mostrar.'
              : 'Este sistema no ofrece cifrado: la llave solo puede usarse en memoria durante esta sesión.'}
          </p>
          {keyError && <p id={`${base}-key-error`} className="form-error">{keyError}</p>}
        </div>
        {!encryptionAvailable && (
          <div className="teams-check">
            <input
              id={`${base}-session-only`}
              type="checkbox"
              required
              checked={sessionOnly}
              disabled={busy}
              aria-describedby={`${base}-key-hint`}
              onChange={e => setSessionOnly(e.target.checked)}
            />
            <label htmlFor={`${base}-session-only`}>Solo durante esta sesión</label>
          </div>
        )}
        <div className="teams-actions">
          <button type="submit" className="button" disabled={busy}>Guardar llave</button>
          {c.hasKey && (
            <button type="button" className="button" disabled={busy} onClick={() => props.onForgetKey(c.id)}>Olvidar llave</button>
          )}
        </div>
      </form>

      <div className="teams-actions">
        <button type="button" className="button" disabled={busy} onClick={() => props.onTest(c.id)}>Probar conexión</button>
        <button type="button" className="button" id={`${base}-discover`} disabled={busy} onClick={() => props.onDiscover(c.id)}>Buscar modelos</button>
      </div>
      {props.testResult && (
        <p className={props.testResult.ok ? 'teams-result is-ok' : 'teams-result is-error'} data-testid="api-connection-test-result">
          {props.testResult.ok
            ? `Conexión correcta${props.testResult.latencyMs !== null ? ` · ${props.testResult.latencyMs.toLocaleString('es-MX')} ms` : ''}.`
            : `Falló la prueba: ${props.testResult.detail}`}
        </p>
      )}

      <fieldset className="teams-models" aria-describedby={`${base}-models-hint`}>
        <legend>Modelos habilitados ({c.enabledModels.length} de {MAX_ENABLED_MODELS})</legend>
        <p id={`${base}-models-hint`} className="meta">
          Solo los modelos habilitados pueden ocupar un puesto de equipo. Usa «Buscar modelos» o escribe el identificador.
        </p>
        {models.length === 0 ? (
          <p className="meta">Sin modelos todavía.</p>
        ) : (
          <ul className="teams-model-list">
            {models.map((model, index) => {
              const enabled = c.enabledModels.includes(model);
              const id = `${base}-model-${index}`;
              return (
                <li key={model} className="teams-check">
                  <input
                    id={id}
                    type="checkbox"
                    checked={enabled}
                    disabled={busy || (!enabled && atModelLimit)}
                    onChange={e => toggleModel(model, e.target.checked)}
                  />
                  <label htmlFor={id} className="teams-mono"><ModelLabel id={model}>{model}</ModelLabel></label>
                </li>
              );
            })}
          </ul>
        )}
        <div className="teams-inline">
          <div className="teams-field">
            <label htmlFor={`${base}-manual-model`}>Identificador de modelo</label>
            <input
              id={`${base}-manual-model`}
              type="text"
              spellCheck={false}
              maxLength={160}
              value={manualModel}
              disabled={busy || atModelLimit}
              aria-invalid={manualError ? true : undefined}
              aria-describedby={manualError ? `${base}-manual-model-error` : undefined}
              onChange={e => setManualModel(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addManual(); } }}
            />
            {manualError && <p id={`${base}-manual-model-error`} className="form-error">{manualError}</p>}
          </div>
          <button type="button" className="button" disabled={busy || atModelLimit || !manualModel.trim()} onClick={addManual}>Habilitar modelo</button>
        </div>
      </fieldset>

      <div className="teams-actions teams-danger-zone">
        <button type="button" className="button teams-danger" disabled={busy} onClick={() => dialog.current?.showModal()}>Eliminar conexión</button>
      </div>
      <dialog ref={dialog} className="teams-dialog" aria-labelledby={`${base}-remove-title`} aria-describedby={`${base}-remove-body`}>
        <div className="teams-dialog-body">
          <h3 id={`${base}-remove-title`}>¿Eliminar «{c.label}»?</h3>
          <p id={`${base}-remove-body`}>
            Se borran su llave y sus modelos habilitados. Los puestos de equipo que la usen quedarán inválidos hasta que
            elijas otro miembro. No se puede deshacer.
          </p>
          <div className="teams-actions">
            <button type="button" className="button" onClick={() => dialog.current?.close()}>Cancelar</button>
            <button type="button" className="button teams-danger" onClick={() => { dialog.current?.close(); props.onRemove(c.id); }}>Eliminar conexión</button>
          </div>
        </div>
      </dialog>
    </article>
  );
}

function resolveApi(api?: ApiConnectionsApi): ApiConnectionsApi | undefined {
  if (api) return api;
  return typeof window !== 'undefined' ? window.arconte?.apiConnections : undefined;
}

/** Contenedor: carga y modifica las conexiones a través de `window.arconte.apiConnections`. */
export function ApiConnectionsPanel({ api, onSnapshot }: { api?: ApiConnectionsApi; onSnapshot?: (snapshot: ApiConnectionsSnapshot) => void }) {
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<ApiConnectionsSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [discovered, setDiscovered] = useState<Record<string, string[]>>({});
  const [testResults, setTestResults] = useState<Record<string, ApiConnectionTestResult>>({});
  const operation = useRef(0);
  const clearChecks = (id: string) => {
    setDiscovered(({ [id]: _models, ...rest }) => rest);
    setTestResults(({ [id]: _test, ...rest }) => rest);
  };
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;

  const apply = useCallback((next: ApiConnectionsSnapshot) => {
    setSnapshot(next);
    onSnapshotRef.current?.(next);
  }, []);

  useEffect(() => {
    const client = resolveApi(api);
    if (!client) { setError('Las conexiones por API no están disponibles en esta ventana.'); return; }
    const ticket = ++operation.current;
    client.getSnapshot().then(next => { if (ticket === operation.current) apply(next); }, err => {
      if (ticket === operation.current) setError(friendlyError(err));
    });
    return () => { operation.current++; };
  }, [api, apply]);

  const run = async <T,>(task: (client: ApiConnectionsApi) => Promise<T>, success?: (result: T) => string | null, secret?: string): Promise<T | null> => {
    const client = resolveApi(api);
    if (!client) return null;
    const ticket = ++operation.current;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await task(client);
      if (ticket !== operation.current) return null;
      const message = success?.(result) ?? null;
      if (message) setNotice(message);
      return result;
    } catch (err) {
      if (ticket === operation.current) setError(friendlyError(err, secret));
      return null;
    } finally {
      if (ticket === operation.current) setBusy(false);
    }
  };

  return (
    <ApiConnectionsView
      snapshot={snapshot}
      busy={busy}
      error={error}
      notice={notice}
      announce={announce}
      discovered={discovered}
      testResults={testResults}
      onCreate={async input => {
        const next = await run(c => c.create(input), result =>
          result.connections.some(c => !c.dataLeavesDevice && !snapshot?.connections.some(previous => previous.id === c.id))
            ? 'Conexión local añadida. Comprueba si tu servidor requiere llave.'
            : `Conexión «${input.label}» añadida. Añade tu llave para usarla.`);
        if (next) apply(next);
        return next !== null;
      }}
      onSetKey={async input => {
        const next = await run(c => c.setKey(input), () => input.sessionOnly ? 'Llave en uso solo durante esta sesión.' : 'Llave guardada cifrada.', input.apiKey);
        if (next) { clearChecks(input.id); apply(next); }
        return next !== null;
      }}
      onForgetKey={async id => {
        const next = await run(c => c.forgetKey({ id }), () => 'Llave olvidada.');
        if (next) { clearChecks(id); apply(next); }
      }}
      onRemove={async id => {
        const next = await run(c => c.remove({ id }), () => 'Conexión eliminada.');
        if (next) { clearChecks(id); apply(next); }
      }}
      onTest={async id => {
        const result = await run(c => c.test({ id }), r => r.ok ? 'Prueba de conexión correcta.' : `Falló la prueba de conexión: ${r.detail}`);
        if (result) setTestResults(prev => ({ ...prev, [id]: result }));
      }}
      onDiscover={async id => {
        const result = await run(c => c.discoverModels({ id }), r => r.detail);
        if (result?.ok) setDiscovered(prev => ({ ...prev, [id]: result.models }));
      }}
      onSetEnabledModels={async (id, models) => {
        const next = await run(c => c.setEnabledModels({ id, models }), () => `Modelos habilitados: ${models.length}.`);
        if (next) apply(next);
      }}
    />
  );
}
