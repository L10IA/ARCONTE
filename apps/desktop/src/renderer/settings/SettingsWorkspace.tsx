import { ModelChoice, ModelPicker } from '../ui/model-identity.tsx';
import { createContext, memo, startTransition, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  cliAgentModels,
  cliAgentProviderLabels,
  type CliAgentProvider,
} from '../../../../../packages/contracts/src/cli-agent-project.ts';
import type { CapabilityInspection } from '../../../../../packages/contracts/src/capability.ts';
import type { CodexModelOption } from '../../../../../packages/contracts/src/codex-project.ts';
import {
  DEFAULT_CLAUDE_MODEL,
  type UpdateUserPreferencesInput,
  type UserPreferencesV1,
} from '../../../../../packages/contracts/src/preferences.ts';
import type { SystemBarStatus } from '../../../../../packages/contracts/src/system-bar.ts';
import { DiagnosticsPortablePanel } from '../diagnostics-portable-panel.tsx';
import { ContinuityBackupPanel, ArconteHubPanel, PolicyBrokerPanel, PowerAndAlertsPanel, ShutdownDrainPanel } from '../governance-panel.tsx';
import { ProfilesAndSecurityPanel } from '../profiles-security-panel.tsx';
import { TeamsSettingsSection as RawTeamsSettingsSection } from '../teams/teams-settings-section.tsx';
import { readAppearance } from '../ui/appearance.tsx';
import { ActionIcon, type ActionIconName } from '../ui/icons.tsx';
import { LanguageControl } from '../ui/language-control.tsx';
import { ReadingPreferencesPanel } from '../ui/reading-preferences.tsx';
import { parseQuotaThresholdDraft } from './quota-threshold-draft.ts';
import { LocalExtensionLibrary } from './local-extension-library.tsx';
import type { ExtensionLibraryTarget } from '../ui/local-extension-importer.tsx';
import { useLiveAnnounce } from '../ui/use-live-announce.ts';
import { SettingsFinder, SettingsIntent, type Jump } from './settings-guide.tsx';
import './settings.css';
import { NotificationSettings } from './notification-settings.tsx';
import { UpdateSettings } from '../ui/desktop-update.tsx';

const TeamCategoryReadyContext = createContext(true);

function TeamsSettingsSection({ view }: { view: 'connections' | 'team' }) {
  const teamReady = useContext(TeamCategoryReadyContext);
  if (view === 'team' && !teamReady) return null;
  return <RawTeamsSettingsSection view={view} />;
}

export type SettingsCategoryId =
  | 'appearance-a11y'
  | 'models'
  | 'privacy-security'
  | 'backups-data'
  | 'bar-shortcuts'
  | 'integrations'
  | 'local-extensions'
  | 'team'
  | 'updates';

interface SettingsCategoryDef {
  id: SettingsCategoryId;
  testId: string;
  label: string;
  icon: ActionIconName;
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryDef[] = [
  {
    id: 'appearance-a11y',
    testId: 'settings-nav-appearance-a11y',
    label: 'Apariencia y accesibilidad',
    icon: 'settings',
  },
  {
    id: 'models',
    testId: 'settings-nav-models',
    label: 'Modelos y suscripciones',
    icon: 'chat',
  },
  {
    id: 'privacy-security',
    testId: 'settings-nav-privacy-security',
    label: 'Privacidad y seguridad',
    icon: 'shield',
  },
  {
    id: 'backups-data',
    testId: 'settings-nav-backups-data',
    label: 'Datos y respaldos',
    icon: 'history',
  },
  {
    id: 'bar-shortcuts',
    testId: 'settings-nav-bar-shortcuts',
    label: 'Barra ARCONTE y atajos',
    icon: 'open',
  },
  {
    id: 'integrations',
    testId: 'settings-nav-integrations',
    label: 'Integraciones',
    icon: 'link',
  },
  {
    id: 'local-extensions',
    testId: 'settings-nav-local-extensions',
    label: 'Skills y plugins',
    icon: 'folder',
  },
  {
    id: 'team',
    testId: 'settings-nav-team',
    label: 'Equipo',
    icon: 'team',
  },
  {
    id: 'updates',
    testId: 'settings-nav-updates',
    label: 'Actualizaciones',
    icon: 'download',
  },
] as const;

const PROJECT_AGENT_STORAGE_KEY = 'arconte.projectAgent';
const ONBOARDING_DISMISSED_KEY = 'arconte.onboarding.dismissed';

const PREFERRED_CLIENTS: Array<{ id: string; label: string }> = [
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'codex', label: 'Codex' },
  { id: 'claude', label: cliAgentProviderLabels.claude },
  { id: 'opencode', label: `${cliAgentProviderLabels.opencode} (turno único)` },
  { id: 'kimi', label: `${cliAgentProviderLabels.kimi} (turno único)` },
  { id: 'deepseek', label: `${cliAgentProviderLabels.deepseek} (turno único)` },
];

const SHORTCUTS_LIST: ReadonlyArray<{ keys: string; scope: string; action: string }> = [
  { keys: 'Ctrl + Shift + A', scope: 'Windows (global)', action: 'Traer ARCONTE al frente' },
  { keys: 'Ctrl + K', scope: 'ARCONTE Desktop', action: 'Buscar en el proyecto activo' },
  { keys: 'Enter', scope: 'Chat y Proyectos', action: 'Enviar el mensaje o preparar el encargo' },
  { keys: 'Ctrl + Enter', scope: 'Chat y Proyectos', action: 'Insertar un salto de línea' },
  { keys: 'Escape', scope: 'Encuadre', action: 'Pausar o retomar el control del documento' },
  { keys: 'Ctrl + Alt + Espacio', scope: 'Barra ARCONTE', action: 'Abrir la búsqueda de la Barra (atajo predeterminado)' },
  { keys: 'Ctrl + Alt + N', scope: 'Barra ARCONTE', action: 'Abrir notificaciones y permisos si Windows concede este atajo' },
  { keys: 'Ctrl + Alt + V', scope: 'Barra ARCONTE', action: 'Abrir historial del portapapeles' },
];

const DEFAULT_PREFS: UserPreferencesV1 = {
  schemaVersion: 1,
  defaultCliModels: { claude: DEFAULT_CLAUDE_MODEL },
  defaultCodexModel: '',
  claudeContinueSessionByDefault: true,
  confirmCloseWithActiveTasks: true,
  syncThemeToSystemBar: true,
  quotaAutoResetEnabled: false,
  quotaAutoResetTriggerUsedPercent: 99,
  language: 'system',
  updateChecks: 'ask',
  updatedAt: null,
};

function readProjectAgent(): string {
  try {
    return localStorage.getItem(PROJECT_AGENT_STORAGE_KEY) || 'antigravity';
  } catch {
    return 'antigravity';
  }
}

function readOnboardingDismissed(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_DISMISSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export interface SettingsWorkspaceProps {
  active: boolean;
  dataRoot: string;
  labSimulatorsEnabled: boolean;
  tools: CapabilityInspection[];
  barStatus: SystemBarStatus | null;
  barBusy: boolean;
  barError: string;
  onToggleSystemBar: () => void;
  onProbeSessions: () => Promise<void>;
  probingSessions: boolean;
  initialCategory?: SettingsCategoryId;
  categoryRequest?: { seq: number; category: SettingsCategoryId; section?: string; extension?: ExtensionLibraryTarget } | null;
}

const integrationSections = [
  ['api', 'Conexiones por API'], ['hub', 'Puente local'], ['mcp', 'Puentes MCP'],
  ['diagnostics', 'Diagnóstico'], ['calendar', 'Agenda'], ['power', 'Apagado automático'],
] as const;

function focusIntegration(section: string) {
  const target = document.getElementById('integration-' + section);
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start' });
}

export const SettingsWorkspace = memo(function SettingsWorkspace({
  active,
  dataRoot,
  labSimulatorsEnabled,
  tools,
  barStatus,
  barBusy,
  barError,
  onToggleSystemBar,
  onProbeSessions,
  probingSessions,
  initialCategory = 'appearance-a11y',
  categoryRequest = null,
}: SettingsWorkspaceProps) {
  const announce = useLiveAnnounce();
  const [category, setCategory] = useState<SettingsCategoryId>(initialCategory);
  // Renderiza la barra y selección al instante; difiere paneles pesados y consultas IPC tras pintar.
  const [renderedCategory, setRenderedCategory] = useState<SettingsCategoryId | null>(null);
  const [search, setSearch] = useState('');
  const [jump, setJump] = useState<Jump | null>(null);
  const detail = useRef<HTMLDivElement>(null);
  const navigate = (next: Jump) => {
    setSearch('');
    setCategory(next.category);
    setJump(next);
  };
  const choose = (id: SettingsCategoryId) => navigate({category: id, target: '#settings-intent'});

  useEffect(() => {
    if (categoryRequest) {
      setSearch('');
      setJump(categoryRequest.category==='bar-shortcuts' && categoryRequest.section==='notifications'
        ? {category:'bar-shortcuts',target:'#settings-notifications'} : null);
      setCategory(categoryRequest.category);
    }
  }, [categoryRequest]);

  useEffect(() => {
    if (!active) {
      setRenderedCategory(null);
      return;
    }
    if (renderedCategory === category) return;
    let cancelled = false;
    // Difiere paneles pesados y sondeos de red/CLI para mantener fluida la navegación entre categorías.
    const timer = setTimeout(() => {
      if (cancelled) return;
      startTransition(() => {
        if (!cancelled) setRenderedCategory(category);
      });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, category, renderedCategory]);

  const lastJump = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (category !== 'integrations' || renderedCategory !== category || !categoryRequest?.section ||
        categoryRequest.seq === lastJump.current) return;
    lastJump.current = categoryRequest.seq;
    focusIntegration(categoryRequest.section);
  }, [category, categoryRequest, renderedCategory]);

  useEffect(() => {
    if (!active || !jump || renderedCategory !== jump.category || category !== jump.category) return;
    const panel = detail.current;
    const target = panel?.querySelector<HTMLElement>(jump.target);
    const destination = target && !target.matches(':disabled') ? target : panel?.querySelector<HTMLElement>('#settings-intent');
    if (destination) {
      if (destination.id === 'settings-savings' && destination.parentElement instanceof HTMLDetailsElement) {
        destination.parentElement.open = true;
      }
      if (destination.tabIndex < 0) destination.tabIndex = -1;
      destination.focus({ preventScroll: true });
      destination.scrollIntoView({ block: destination.matches('input,select') ? 'center' : 'start' });
    }
    setJump(null);
  }, [active, category, renderedCategory, jump]);

  const [prefs, setPrefs] = useState<UserPreferencesV1>(DEFAULT_PREFS);
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [closingDraft, setClosingDraft] = useState<boolean | null>(null);
  const preferenceRequest = useRef(0);
  const [prefsNotice, setPrefsNotice] = useState('');
  const [prefsError, setPrefsError] = useState('');
  const [quotaPercentDraft, setQuotaPercentDraft] = useState<string | null>(null);
  const [projectAgent, setProjectAgent] = useState<string>(readProjectAgent);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(readOnboardingDismissed);
  const [codexModels, setCodexModels] = useState<CodexModelOption[]>([]);
  const [codexDefaultHint, setCodexDefaultHint] = useState<string | null>(null);

  const loadPreferences = useCallback(async () => {
    const request = ++preferenceRequest.current;
    try {
      if (window.arconte?.preferences?.get) {
        const nextPrefs = await window.arconte.preferences.get();
        if (request === preferenceRequest.current) setPrefs(nextPrefs);
      }
    } catch (err) {
      setPrefsError(err instanceof Error ? err.message : 'No se pudieron cargar las preferencias locales.');
    }
  }, []);

  useEffect(() => {
    if (!active || renderedCategory === null) return;
    void loadPreferences();
  }, [active, renderedCategory, loadPreferences]);

  // Browsing local project permissions should never start a client.
  const [catalogStatus, setCatalogStatus] = useState<'idle' | 'loading' | 'loaded' | 'empty' | 'failed'>('idle');
  const catalogRequest = useRef(0);
  useEffect(() => {
    if (active && category === 'models') return;
    catalogRequest.current++;
    setCatalogStatus('idle');
    setCodexModels([]);
    setCodexDefaultHint(null);
  }, [active, category]);
  async function loadCodexCatalog() {
    if (catalogStatus === 'loading') return;
    const seq = ++catalogRequest.current;
    setCatalogStatus('loading');
    try {
      const catalog = await window.arconte.codex.listModels();
      if (seq !== catalogRequest.current) return;
      setCodexModels(catalog.models);
      setCodexDefaultHint(catalog.effectiveDefaultModel ?? null);
      setCatalogStatus(catalog.models.length ? 'loaded' : 'empty');
    } catch {
      if (seq === catalogRequest.current) setCatalogStatus('failed');
    }
  }

  function commitQuotaPercentDraft() {
    if (quotaPercentDraft === null) return;
    const parsed = parseQuotaThresholdDraft(quotaPercentDraft);
    setQuotaPercentDraft(null);
    if (parsed === null) {
      setPrefsNotice('');
      setPrefsError('El umbral debe ser un número entero entre 1 y 99. Se conserva el valor anterior.');
      return;
    }
    if (parsed === prefs.quotaAutoResetTriggerUsedPercent) return;
    void savePreferences(
      { quotaAutoResetTriggerUsedPercent: parsed },
      `Umbral de reinicio automático actualizado al ${parsed} % usado (${100 - parsed} % restante).`,
    );
  }

  async function savePreferences(patch: UpdateUserPreferencesInput, successText: string) {
    ++preferenceRequest.current;
    setPrefsBusy(true);
    setPrefsError('');
    setPrefsNotice('');
    try {
      if (window.arconte?.preferences?.update) {
        const next = await window.arconte.preferences.update(patch);
        setPrefs(next);
      } else {
        setPrefs(cur => ({
          ...cur,
          ...patch,
          defaultCliModels: { ...cur.defaultCliModels, ...patch.defaultCliModels },
        }));
      }
      setPrefsNotice(successText);
      return true;
    } catch (err) {
      setPrefsError(err instanceof Error ? err.message : 'No se pudo guardar la preferencia.');
      return false;
    } finally {
      setPrefsBusy(false);
    }
  }

  function handleProjectAgentChange(nextAgent: string) {
    setProjectAgent(nextAgent);
    try {
      localStorage.setItem(PROJECT_AGENT_STORAGE_KEY, nextAgent);
      setPrefsNotice('Cliente inicial preferido actualizado.');
      setPrefsError('');
    } catch {
      setPrefsError('No se pudo guardar el cliente inicial preferido en este equipo.');
    }
  }

  function handleOnboardingToggle(showGuide: boolean) {
    try {
      if (showGuide) {
        localStorage.removeItem(ONBOARDING_DISMISSED_KEY);
      } else {
        localStorage.setItem(ONBOARDING_DISMISSED_KEY, 'true');
      }
      setOnboardingDismissed(!showGuide);
      window.dispatchEvent(new Event('arconte:onboarding-visibility'));
      setPrefsNotice(
        showGuide
          ? 'La guía de primeros pasos volverá a mostrarse en Inicio.'
          : 'La guía de primeros pasos quedará oculta en Inicio.',
      );
      setPrefsError('');
    } catch {
      setPrefsError('No se pudo actualizar la preferencia de la guía de primeros pasos.');
    }
  }

  async function handleOpenDataRoot() {
    setPrefsBusy(true);
    setPrefsError('');
    setPrefsNotice('');
    try {
      const res = await window.arconte.preferences.openDataRoot();
      if (!res.opened) {
        setPrefsError(res.detail || 'No se pudo abrir la carpeta de datos locales.');
      } else {
        setPrefsNotice('Carpeta de datos locales abierta en el Explorador.');
      }
    } catch (err) {
      setPrefsError(err instanceof Error ? err.message : 'No se pudo abrir la carpeta de datos locales.');
    } finally {
      setPrefsBusy(false);
    }
  }

  async function handleToggleBarThemeSync(checked: boolean) {
    const saved = await savePreferences(
      { syncThemeToSystemBar: checked },
      checked
        ? 'Sincronización de tema con Barra ARCONTE activada.'
        : 'Sincronización de tema con Barra ARCONTE desactivada.',
    );
    if (checked && saved) {
      try {
        const result = await window.arconte.systemBar?.syncTheme?.(readAppearance());
        if (!result?.synced) setPrefsError('La preferencia se guardó, pero la barra no pudo sincronizar el tema.');
      } catch {
        setPrefsError('La preferencia se guardó, pero la barra no pudo sincronizar el tema.');
      }
    }
  }

  return (
    <div className="settings-workspace" data-testid="settings-workspace">
      <SettingsFinder categories={SETTINGS_CATEGORIES} text={search} onText={value => { setJump(null); setSearch(value); }} onJump={navigate} announce={announce} />
      <div className="settings-mobile-nav">
        <label htmlFor="settings-category-select">Sección de Configuración</label>
        <select
          id="settings-category-select"
          data-testid="settings-category-select"
          value={category}
          onChange={e => choose(e.target.value as SettingsCategoryId)}
        >
          {SETTINGS_CATEGORIES.map(item => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </div>

      <nav className="settings-nav" aria-label="Categorías de Configuración">
        {SETTINGS_CATEGORIES.map(item => (
          <button
            key={item.id}
            type="button"
            className="settings-nav-item"
            data-testid={item.testId}
            aria-current={category === item.id ? 'true' : undefined}
            onClick={() => choose(item.id)}
          >
            <ActionIcon name={item.icon} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="settings-detail" ref={detail}>
        <SettingsIntent category={category} onJump={navigate} />
        {prefsError && (
          <p role="alert" className="status-banner is-error" data-testid="settings-error">
            {prefsError}
          </p>
        )}
        {prefsNotice && (
          <p
            aria-live={announce ? 'polite' : 'off'}
            className="status-banner is-notice"
            data-testid="settings-notice"
          >
            {prefsNotice}
          </p>
        )}

        {renderedCategory !== category && (
          <p className="meta" role="status">Cargando sección…</p>
        )}

        {renderedCategory === 'appearance-a11y' && category === 'appearance-a11y' && (
          <>
            <ReadingPreferencesPanel
              languageControl={
                <LanguageControl
                  value={prefs.language}
                  disabled={prefsBusy}
                  onChange={language => void savePreferences({ language }, 'Idioma guardado.')}
                />
              }
              extraControls={
                <>
                  <label className="prefs-check">
                    <input
                      type="checkbox"
                      data-testid="settings-onboarding-toggle"
                      id="settings-guide-toggle"
                      checked={!onboardingDismissed}
                      onChange={e => handleOnboardingToggle(e.target.checked)}
                    />
                    Mostrar la guía de primeros pasos en Inicio
                  </label>
                  <label className="prefs-check">
                    <input
                      type="checkbox"
                      data-testid="settings-confirm-close-toggle"
                      id="settings-close-toggle"
                      checked={closingDraft ?? prefs.confirmCloseWithActiveTasks}
                      disabled={prefsBusy}
                      onChange={e => {
                        const checked = e.target.checked;
                        setClosingDraft(checked);
                        void savePreferences(
                          { confirmCloseWithActiveTasks: checked },
                          'Preferencia de aviso al cerrar actualizada.',
                        ).finally(() => setClosingDraft(null));
                      }}
                    />
                    Pedir confirmación al cerrar ARCONTE si hay procesos activos
                  </label>
                </>
              }
            />
          </>
        )}

        {renderedCategory === 'models' && category === 'models' && (
          <>
            <section className="settings-card">
              <h2>Clientes y modelos predeterminados</h2>
              <p className="meta">
                Elige el modelo inicial para cada cliente. Puedes cambiarlo dentro de un proyecto sin afectar a los demás.
              </p>
              <div className="settings-field-grid">
                <div className="settings-field">
                  <label htmlFor="settings-preferred-agent">Cliente inicial al abrir Proyectos</label>
                  <ModelPicker
                    id="settings-preferred-agent"
                    data-testid="settings-preferred-agent"
                    value={projectAgent}
                    onChange={e => handleProjectAgentChange(e.target.value)}
                  >
                    {PREFERRED_CLIENTS.map(client => (
                      <ModelChoice key={client.id} value={client.id}>
                        {client.label}
                      </ModelChoice>
                    ))}
                  </ModelPicker>
                </div>

                <div className="settings-field">
                  <label htmlFor="settings-default-model-claude">Modelo predeterminado de Claude Code</label>
                  <ModelPicker
                    id="settings-default-model-claude"
                    data-testid="settings-default-model-claude"
                    value={prefs.defaultCliModels.claude}
                    disabled={prefsBusy}
                    onChange={e =>
                      void savePreferences(
                        { defaultCliModels: { claude: e.target.value } },
                        `Modelo predeterminado de Claude Code guardado: ${e.target.value}.`,
                      )
                    }
                  >
                    {cliAgentModels.claude.map(option => (
                      <ModelChoice key={option.id} value={option.id}>
                        {option.name}
                      </ModelChoice>
                    ))}
                  </ModelPicker>
                </div>

                <div className="settings-field">
                  <label htmlFor="settings-default-model-codex">Modelo predeterminado de Codex</label>
                  <ModelPicker
                    id="settings-default-model-codex"
                    data-testid="settings-default-model-codex"
                    value={prefs.defaultCodexModel}
                    disabled={prefsBusy}
                    onChange={e =>
                      void savePreferences(
                        { defaultCodexModel: e.target.value },
                        e.target.value
                          ? `Modelo predeterminado de Codex guardado: ${e.target.value}.`
                          : 'Codex usará el predeterminado de su CLI (con confirmación por turno).',
                      )
                    }
                  >
                    <ModelChoice value="" model="codex">Usar el de Codex</ModelChoice>
                    {codexModels.map(model => (
                      <ModelChoice key={model.id} value={model.id} model={model.model || model.id}>
                        {model.displayName || model.id}
                      </ModelChoice>
                    ))}
                    {prefs.defaultCodexModel && !codexModels.some(m => m.id === prefs.defaultCodexModel) && (
                      <ModelChoice value={prefs.defaultCodexModel}>{prefs.defaultCodexModel}</ModelChoice>
                    )}
                  </ModelPicker>
                  <button type="button" className="settings-quiet" disabled={catalogStatus === 'loading'} onClick={() => void loadCodexCatalog()}>
                    {catalogStatus === 'loading' ? 'Consultando modelos…' : 'Consultar modelos de Codex'}
                  </button>
                  <span role="status" aria-live={announce ? 'polite' : 'off'}>
                    {catalogStatus === 'loaded' && (codexModels.length + ' modelos disponibles en el selector.')}
                    {catalogStatus === 'empty' && 'Codex no devolvió modelos.'}
                    {catalogStatus === 'failed' && 'No se pudo consultar el catálogo. Comprueba la conexión de Codex.'}
                  </span>
                </div>
              </div>

              <p className="meta">
                Con «Usar el de Codex»{codexDefaultHint ? ` (${codexDefaultHint})` : ''}, cada turno pide aprobación.
                Elige un modelo concreto para habilitar permisos por sesión o proyecto.
              </p>

              <label className="settings-check">
                <input
                  type="checkbox"
                  data-testid="settings-claude-continue-toggle"
                  id="settings-thread-toggle"
                  checked={prefs.claudeContinueSessionByDefault}
                  disabled={prefsBusy}
                  onChange={e =>
                    void savePreferences(
                      { claudeContinueSessionByDefault: e.target.checked },
                      'Preferencia de continuidad de hilo en Claude Code guardada.',
                    )
                  }
                />
                Continuar el último hilo del proyecto por defecto en Claude Code
              </label>

              <p className="meta">
                Alcance de clientes CLI adicionales ({(['opencode', 'kimi', 'deepseek'] as CliAgentProvider[])
                  .map(p => cliAgentProviderLabels[p])
                  .join(', ')}): funcionan como consulta CLI de un solo turno, fuera del historial continuo y búsqueda
                del proyecto.
              </p>

              <hr />

              <label className="settings-check">
                <input
                  type="checkbox"
                  data-testid="settings-quota-auto-reset-toggle"
                  checked={prefs.quotaAutoResetEnabled}
                  disabled={prefsBusy}
                  onChange={e =>
                    void savePreferences(
                      { quotaAutoResetEnabled: e.target.checked },
                      e.target.checked
                        ? `Reinicio automático de cuota activado al alcanzar ${prefs.quotaAutoResetTriggerUsedPercent} % de uso.`
                        : 'Reinicio automático de cuota desactivado.',
                    )
                  }
                />
                Permitir reinicio automático de cuota al alcanzar el umbral
              </label>

              <div className="settings-field">
                <label htmlFor="settings-quota-auto-reset-percent">
                  Umbral de uso para reinicio automático (%)
                </label>
                <input
                  id="settings-quota-auto-reset-percent"
                  data-testid="settings-quota-auto-reset-percent"
                  type="number"
                  min={1}
                  max={99}
                  step={1}
                  value={quotaPercentDraft ?? String(prefs.quotaAutoResetTriggerUsedPercent)}
                  disabled={prefsBusy}
                  aria-invalid={quotaPercentDraft !== null && parseQuotaThresholdDraft(quotaPercentDraft) === null}
                  onChange={e => setQuotaPercentDraft(e.target.value)}
                  onBlur={commitQuotaPercentDraft}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitQuotaPercentDraft();
                    } else if (e.key === 'Escape') {
                      setQuotaPercentDraft(null);
                    }
                  }}
                />
                <p className="meta">
                  Valor actual: {prefs.quotaAutoResetTriggerUsedPercent} % usado ({100 - prefs.quotaAutoResetTriggerUsedPercent} % restante). El cambio se guarda al salir del campo o al pulsar Intro. Desactivado por defecto para no consumir créditos sin autorización.
                </p>
              </div>
            </section>

            <div id="settings-profiles" tabIndex={-1} role="group" aria-label="Perfiles y uso de modelos">
              <ProfilesAndSecurityPanel active={active && category === 'models'} section="profiles" />
            </div>
          </>
        )}

        {renderedCategory === 'privacy-security' && category === 'privacy-security' && (
          <>
            <section className="settings-card">
              <h2 id="settings-privacy" tabIndex={-1}>Ciclo de vida de datos y transparencia local</h2>
              <p className="meta">
                ARCONTE almacena tareas, proyectos, permisos e historial en tu carpeta local (SQLite y JSON sin
                telemetría externa). Lo que escribes sin enviar se guarda cifrado en este equipo hasta que lo envías o lo
                borras. Al restaurar un respaldo verificado, todos los permisos activos se revocan por seguridad hasta
                que vuelvas a autorizarlos.
              </p>
            </section>

            <div id="settings-policy" tabIndex={-1} role="group" aria-label="Permisos de los agentes">
              <PolicyBrokerPanel active={active && category === 'privacy-security'} />
            </div>
            <div id="settings-audit" tabIndex={-1} role="group" aria-label="Auditoría de seguridad">
              <ProfilesAndSecurityPanel active={active && category === 'privacy-security'} section="security" />
            </div>
          </>
        )}

        {renderedCategory === 'backups-data' && category === 'backups-data' && (
          <>
            <section className="settings-card">
              <h2 id="settings-data-root" tabIndex={-1}>Carpeta de datos locales</h2>
              <p className="meta">
                Aquí se guardan los datos y respaldos de ARCONTE. Los archivos de tus proyectos permanecen en sus carpetas originales. Haz una copia aparte de esas carpetas.
              </p>
              <div className="settings-dataroot-row">
                <code className="settings-path-code" data-testid="settings-dataroot-path">
                  {dataRoot || 'Cargando ubicación local…'}
                </code>
                <button
                  type="button"
                  className="button"
                  disabled={prefsBusy || !dataRoot}
                  data-testid="settings-open-dataroot-btn"
                  onClick={() => void handleOpenDataRoot()}
                >
                  <ActionIcon name="folder" /> Abrir carpeta de datos
                </button>
              </div>
            </section>

            <div id="settings-backup" tabIndex={-1} role="group" aria-label="Copias de seguridad">
              <ContinuityBackupPanel active={active && category === 'backups-data'} />
            </div>
            <div id="settings-portable" tabIndex={-1} role="group" aria-label="Exportación e importación portable">
              <DiagnosticsPortablePanel active={active && category === 'backups-data'} section="portable" />
            </div>
          </>
        )}

        {renderedCategory === 'updates' && category === 'updates' && <UpdateSettings />}

        {renderedCategory === 'bar-shortcuts' && category === 'bar-shortcuts' && (
          <>
            <NotificationSettings value={prefs.notifications} busy={prefsBusy} save={notifications=>
              savePreferences({notifications},'Preferencias de notificaciones guardadas.')}/>
            <section className="settings-card">
              <h2 id="settings-bar" tabIndex={-1}>Barra ARCONTE</h2>
              <p className="meta">
                Estado actual: <strong>{barStatus ? (barStatus.running ? 'En ejecución' : barStatus.available ? 'Disponible' : 'No instalada') : 'Consultando…'}</strong>
                {barStatus?.detail ? ` — ${barStatus.detail}` : ''}
              </p>
              {barStatus?.available && <p className="meta">Abre Chat directo, LIENZO o FORJA desde la parte superior de Windows. Pulsa Actividad para responder en el mismo chat o revisar un permiso. La campana reúne los últimos avisos.</p>}
              {barError && (
                <p role="alert" className="status-banner is-error" data-testid="settings-bar-error">
                  {barError}
                </p>
              )}
              <div className="acp-actions">
                <button
                  type="button"
                  className="button primary"
                  data-testid="settings-bar-toggle-btn"
                  disabled={barBusy || (barStatus !== null && !barStatus.available)}
                  onClick={onToggleSystemBar}
                >
                  {barStatus?.running ? 'Cerrar Barra ARCONTE' : 'Abrir Barra ARCONTE'}
                </button>
              </div>
              <label className="settings-check">
                <input
                  type="checkbox"
                  data-testid="settings-sync-bar-theme-toggle"
                  checked={prefs.syncThemeToSystemBar}
                  disabled={prefsBusy || barStatus?.available === false}
                  onChange={e => void handleToggleBarThemeSync(e.target.checked)}
                />
                Usar el mismo tema en ARCONTE y su barra de Windows
              </label>
              <p className="meta">
                Los ajustes físicos de la barra (monitor, altura, opacidad, orden de botones y exclusiones del
                portapapeles) se configuran directamente desde <strong>Barra ARCONTE → Ajustes</strong>.
              </p>
            </section>

            <DiagnosticsPortablePanel active={active && category === 'bar-shortcuts'} section="shortcut" />

            <section className="settings-card">
              <h2 id="settings-keys" tabIndex={-1}>Atajos de teclado</h2>
              <table className="settings-shortcuts-table">
                <thead>
                  <tr>
                    <th scope="col">Atajo</th>
                    <th scope="col">Alcance</th>
                    <th scope="col">Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {SHORTCUTS_LIST.map(entry => (
                    <tr key={entry.keys}>
                      <td>
                        <kbd>{entry.keys}</kbd>
                      </td>
                      <td>{entry.scope}</td>
                      <td>{entry.action}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}

        {category === 'integrations' && (
          renderedCategory === 'integrations' ? (
          <>
            <nav className="acp-actions" aria-label="Ir a una integración">
              {integrationSections.map(([id, label]) =>
                <button key={id} type="button" className="button" onClick={() => focusIntegration(id)}>{label}</button>)}
            </nav>
            <section className="settings-card">
              <div className="acp-section-heading">
                <h2 id="settings-clients" tabIndex={-1}>Clientes CLI y sesión local</h2>
                <button
                  type="button"
                  className="button"
                  disabled={probingSessions}
                  data-testid="settings-probe-auth-btn"
                  onClick={() => void onProbeSessions()}
                >
                  <ActionIcon name="retry" /> {probingSessions ? 'Comprobando…' : 'Comprobar sesión'}
                </button>
              </div>
              <ul className="org-tasks">
                {tools.map(tool => (
                  <li key={tool.id}>
                    <strong>{tool.id}</strong>
                    <span>{tool.detail}</span>
                  </li>
                ))}
              </ul>
            </section>

            <div className="integration-section" id="integration-api" tabIndex={-1}>
              <TeamsSettingsSection view="connections" />
            </div>

            <div className="integration-section" id="integration-hub" tabIndex={-1}>
              <ArconteHubPanel active={active && category === 'integrations'} />
            </div>
            <div className="integration-section" id="integration-mcp" tabIndex={-1}>
              <ProfilesAndSecurityPanel active={active && category === 'integrations'} section="mcp" />
            </div>
            <div className="integration-section" id="integration-diagnostics" tabIndex={-1}>
              <DiagnosticsPortablePanel active={active && category === 'integrations'} section="diagnostics" />
            </div>

            <section className="settings-card integration-section" id="integration-calendar" tabIndex={-1}>
              <h2>Agenda local (.ics)</h2>
              <p className="meta">
                La importación de calendarios <code>.ics</code> iniciada por el usuario se administra en{' '}
                <strong>Barra ARCONTE → Ajustes → Google / Agenda</strong>. ARCONTE Desktop no mantiene sincronización
                en segundo plano ni credenciales de calendario sin tu confirmación explícita.
              </p>
            </section>

            <div className="integration-section" id="integration-power" tabIndex={-1}>
              <ShutdownDrainPanel active={active && category === 'integrations'} />
            </div>

            {labSimulatorsEnabled && (
              <section className="settings-card settings-dev-block" data-testid="settings-dev-lab-section">
                <h2>Pruebas de laboratorio (solo desarrollo)</h2>
                <p className="meta">
                  Esta sección no se incluye en las versiones distribuidas empaquetadas.
                </p>
                <PowerAndAlertsPanel
                  active={active && category === 'integrations'}
                  labSimulatorsEnabled={labSimulatorsEnabled}
                />
              </section>
            )}
          </>
          ) : null
        )}

        {renderedCategory === 'local-extensions' && category === 'local-extensions' &&
          <LocalExtensionLibrary key={categoryRequest?.seq} initial={categoryRequest?.extension} />}

        <TeamCategoryReadyContext.Provider value={renderedCategory === 'team'}>
          {category === 'team' && <TeamsSettingsSection view="team" />}
        </TeamCategoryReadyContext.Provider>
      </div>
    </div>
  );
});
