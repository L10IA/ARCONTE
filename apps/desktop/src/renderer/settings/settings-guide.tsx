import { useRef } from 'react';
import type { SettingsCategoryId } from './SettingsWorkspace.tsx';
import { ActionIcon, type ActionIconName } from '../ui/icons.tsx';

type Category = { id: SettingsCategoryId; label: string; icon: ActionIconName };
type Topic = readonly [name: string, target: string, aliases: string];
type Guide = { title: string; hint: string; topics: readonly Topic[] };

// A static index keeps typing independent from panels that query accounts or load data.
const guides: Record<SettingsCategoryId, Guide> = {
  'appearance-a11y': {
    title: 'Adapta la lectura',
    hint: 'Los cambios se ven al instante. Prueba el texto grande o el contraste reforzado y revisa la muestra.',
    topics: [
      ['Cambiar el idioma', '[data-testid="settings-language-select"]', 'language english inglés español spanish traducción'],
      ['Cambiar el tema', '#appearance', 'aspecto claro oscuro sistema windows color'],
      ['Tamaño de lectura', '.reading-prefs label:has(option[value="large"]) select', 'fuente texto letra grande aumentar'],
      ['Densidad de las listas', '.reading-prefs label:has(option[value="compact"]) select', 'compacta cómoda espacio'],
      ['Contraste reforzado', '.reading-prefs select:has(option[value="more"])', 'alto visibilidad'],
      ['Reducir movimiento', '.reading-prefs select:has(option[value="reduced"])', 'animaciones transiciones reducido'],
      ['Anuncios para el lector de pantalla', '.reading-prefs .prefs-check input', 'avisos anunciar actividad proyecto'],
      ['Guía de primeros pasos', '#settings-guide-toggle', 'inicio ayuda bienvenida mostrar tutorial onboarding'],
      ['Aviso al cerrar', '#settings-close-toggle', 'confirmación procesos activos'],
      ['Restablecer lectura y avisos', '.prefs-preview h2', 'reiniciar predeterminados'],
    ],
  },
  models: {
    title: 'Elige con quién empezar',
    hint: 'El cliente es la aplicación que usas. El modelo es la IA que responde. Puedes elegir otra opción en cada proyecto.',
    topics: [
      ['Cliente inicial de Proyectos', '#settings-preferred-agent', 'agente antigravity gemini opencode deepseek kimi'],
      ['Modelo predeterminado de Claude Code', '#settings-default-model-claude', 'anthropic'],
      ['Modelo predeterminado de Codex', '#settings-default-model-codex', 'openai'],
      ['Continuar el último hilo de Claude Code', '#settings-thread-toggle', 'historial sesión proyecto'],
      ['Umbral para el reinicio de cuota', '#settings-quota-auto-reset-percent', 'créditos uso límite automático'],
      ['Perfiles y uso de modelos', '#settings-profiles', 'presupuesto eficiencia consumo'],
      ['Memoria inteligente y ahorro de tokens', '#settings-savings', 'contexto compactar recorte duplicados recuerdos chat consumo ahorrar proyecto permisos'],
    ],
  },
  'privacy-security': {
    title: 'Controla el acceso de los agentes',
    hint: 'Revisa las reglas antes de conceder acceso. La vista previa te permite evaluar un permiso sin aplicarlo.',
    topics: [
      ['Cómo se guardan tus datos', '#settings-privacy', 'privacidad historial local borradores'],
      ['Consultar y revocar permisos', '#settings-policy', 'reglas acceso autorizar retirar permisos persistentes archivos red'],
      ['Auditar la seguridad', '#settings-audit', 'licencias secretos empaquetado auditoría'],
    ],
  },
  'backups-data': {
    title: 'Protege tu trabajo',
    hint: 'Haz una copia de los datos de ARCONTE y guarda aparte las carpetas de tus proyectos. Para cambiar de equipo, revisa la exportación portable.',
    topics: [
      ['Carpeta de datos locales', '#settings-data-root', 'ubicación ruta almacenamiento explorar'],
      ['Crear o restaurar una copia de seguridad', '#settings-backup', 'respaldos recuperar verificar historial'],
      ['Exportar un paquete portable', '#settings-portable', 'exportación cifrar migrar transferencia'],
      ['Verificar e importar un paquete', '.acp-entry:has([data-testid="portable-preview-btn"]) h3', 'portable traslado comprobar previsualizar'],
    ],
  },
  'bar-shortcuts': {
    title: 'Usa ARCONTE desde Windows',
    hint: 'Comprueba si la Barra está disponible y consulta cómo volver a ARCONTE desde otra ventana.',
    topics: [
      ['Notificaciones de escritorio', '#settings-notifications', 'push avisos preguntas permisos tarea terminada actualización'],
      ['Estado y aspecto de la Barra', '#settings-bar', 'tema sincronizar monitor notificaciones'],
      ['Recuperar la ventana', '[data-testid="diag-shortcut-card"] h3', 'atajo global ctrl shift a'],
      ['Atajos de teclado', '#settings-keys', 'teclas ctrl enter escape permisos portapapeles búsqueda'],
    ],
  },
  integrations: {
    title: 'Conecta tus herramientas',
    hint: 'Comprueba las sesiones que ya usas en este equipo. Si eliges una API, revisa el proveedor, el destino de los datos y los posibles cargos.',
    topics: [
      ['Comprobar sesión local', '#settings-clients', 'clientes cli conectar claude code codex antigravity gemini opencode deepseek'],
      ['Conexiones por API', '#integration-api', 'llave clave proveedor modelos openrouter nim omniroute'],
      ['Puente local', '#integration-hub', 'hub'],
      ['Puentes MCP', '#integration-mcp', 'stdio herramientas servidores'],
      ['Diagnóstico de herramientas', '#integration-diagnostics', 'soporte reparar conectores errores'],
      ['Agenda local', '#integration-calendar', 'calendario ics'],
      ['Apagado automático', '#integration-power', 'energía apagar equipo'],
    ],
  },
  'local-extensions': {
    title: 'Organiza tus extensiones',
    hint: 'Revisa las instrucciones de cada extensión y elige en qué proyectos podrá utilizarse antes de activarla.',
    topics: [['Importar y gestionar skills y plugins', '#extension-library-title', 'habilidades complementos biblioteca extensiones alcance']],
  },
  team: {
    title: 'Reparte el trabajo',
    hint: 'Empieza con el equipo base o personaliza los roles. Elige quién coordina, quién hace el trabajo y quién lo revisa.',
    topics: [['Configurar las plantillas de equipo', '#settings-intent', 'agentes orquestador verificar coordinador supervisor obrero roles']]
  },
  updates: {
    title: 'Mantén ARCONTE al día',
    hint: 'Decide si ARCONTE busca versiones nuevas. Nada se descarga ni se instala sin que lo pulses.',
    topics: [['Buscar versiones nuevas', '#settings-updates', 'actualizar actualización versión descargar novedades']]
  },
};

const normalize = (value: string) => value.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').trim();
export type Jump = { category: SettingsCategoryId; target: string };

export function SettingsFinder({ categories, text, onText, onJump, announce }: {
  categories: readonly Category[]; text: string; onText: (value: string) => void; onJump: (jump: Jump) => void; announce: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const clear = () => { onText(''); input.current?.focus(); };
  const query = normalize(text);
  const words = query.split(/\s+/).filter(word => !['de', 'el', 'la', 'los', 'las', 'un', 'una', 'en', 'por', 'para'].includes(word));
  const results = query ? categories.flatMap(category => guides[category.id].topics.flatMap(([name, target, aliases]) => {
    const match = normalize([name, aliases, category.label, guides[category.id].title].join(' '));
    if (!(words.length ? words : [query]).every(word => match.includes(word))) return [];
    return [{ category, target, name, priority: normalize(name).includes(query) ? 0 : 1 }];
  })).sort((a,b) => a.priority - b.priority) : [];
  return <div role="search" aria-label="Ajustes de ARCONTE" className="settings-finder"
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || !text || event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); clear();
    }}>
    <div className="settings-query">
      <ActionIcon name="search" />
      <input id="settings-search" type="search" ref={input} value={text} maxLength={100} autoComplete="off"
        aria-label="Buscar ajustes" placeholder="Buscar ajustes, por ejemplo, permisos o respaldo"
        onChange={event => onText(event.target.value)}
        onKeyDown={event => {
          const first = results[0];
          if (event.key === 'Enter' && first && !event.nativeEvent.isComposing) {
            event.preventDefault(); onJump({category: first.category.id, target: first.target});
          }
        }} />
      {text && <button type="button" className="settings-quiet" onClick={clear}>Limpiar</button>}
    </div>
    <p className={query ? 'meta' : 'visually-hidden'} role="status" aria-live={announce ? 'polite' : 'off'}>
      {query && (results.length ? (results.length === 1 ? '1 ajuste encontrado' : results.length + ' ajustes encontrados') + '. Intro abre el primero.'
        : 'Sin coincidencias. Prueba con «contraste», «permisos» o «respaldo».')}
    </p>
    {!!results.length && <ul className="settings-results">{results.map(({ category, name, target }) =>
      <li key={target}><button type="button" onClick={() => onJump({ category: category.id, target })}>
        <ActionIcon name={category.icon} /><span>{name}<small>{category.label}</small></span><span aria-hidden="true">→</span>
      </button></li>)}</ul>}
  </div>;
}

export function SettingsIntent({ category, onJump }: { category: SettingsCategoryId; onJump: (jump: Jump) => void }) {
  const guide = guides[category];
  return <section className="settings-intent" aria-labelledby="settings-intent">
    <h2 id="settings-intent" tabIndex={-1}>{guide.title}</h2>
    <p>{guide.hint}</p>
    {guide.topics.length > 1 && category !== 'integrations' &&
      <details key={category}><summary>Ir a un ajuste de esta sección</summary>
        <ul>{guide.topics.map(([name, target]) => <li key={target}>
          <button type="button" className="settings-quiet" onClick={() => onJump({category, target})}>{name}</button>
        </li>)}</ul>
      </details>}
  </section>;
}
