import { useEffect, useId, useRef, useState } from 'react';
import type { DesktopSnapshot } from '../../desktop-api.ts';
import { ActionIcon } from './icons.tsx';
import { ModelSymbol } from './model-identity.tsx';
import { WorkspaceScene } from './workspace-art.tsx';
import { WorkspaceMigrationDialog } from './workspace-migration-dialog.tsx';
import { openLocalExtensionImporter } from './local-extension-entry.ts';
import { FeatureMap, type GuideNavigation } from './feature-map.tsx';
import { DelegationPractice } from './delegation-practice.tsx';
import './onboarding-guide.css';

type ToolAvailability = DesktopSnapshot['tools'][number]['availability'];

const storageKey = 'arconte.onboarding.dismissed';
const statusLabels: Record<ToolAvailability, string> = {
  verified: 'Perfil local encontrado',
  'available-unverified': 'Detectado',
  unavailable: 'Sin detectar',
  'needs-user-login': 'Requiere acceso',
  unsupported: 'No compatible',
};
const steps = [
  { name: 'Bienvenida', title: '¿Qué quieres hacer?', scene: 'welcome', description: 'Empieza con un agente o combina varios en el mismo proyecto. Puedes practicar sin conectar una cuenta.' },
  { name: 'Primer encargo', title: 'Prueba con tu primer encargo', scene: 'connections', description: 'Abre Proyectos para delegar una tarea. Indica el resultado que esperas, dónde buscar y qué debe quedar intacto.' },
  { name: 'Trae tu trabajo', title: 'Trae tus conversaciones y proyectos', scene: 'progress', description: 'Este paso es opcional. Importa los historiales locales y elige qué carpetas guardar como proyectos. Los originales se conservan.' },
  { name: 'LIENZO y FORJA', title: 'Conoce los productos de ARCONTE', scene: 'progress', description: 'Cada producto tiene su propia guía. Puedes pausarla y retomarla desde Ayuda en cualquier momento.' },
  { name: 'Permisos', title: 'Decide qué cambios autorizar', scene: 'review', description: 'Si aparece una solicitud, revisa la acción, la carpeta y los archivos afectados. Recházala si algo no coincide con tu encargo.' },
  { name: 'Continuidad', title: 'Retoma el hilo cuando vuelvas', scene: 'complete', description: 'En Organización, busca la conversación y sus acuerdos. En Proyectos, abre Producción y calidad para revisar entregas y versiones.' },
] as const;

function readDismissed(): boolean {
  try { return localStorage.getItem(storageKey) === 'true'; } catch { return false; }
}

function writeDismissed(): boolean {
  try {
    localStorage.setItem(storageKey, 'true');
    return true;
  } catch { return false; }
}

function LearningButton({ practice = false, onNavigate }: { practice?: boolean; onNavigate: GuideNavigation }) {
  const title = practice ? 'Practicar una delegación' : 'Mapa de funciones';
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLElement>(practice ? 'h3' : 'input')?.focus();
  }, [open, practice]);

  function close() {
    dialog.current?.close();
    setOpen(false);
    // Inicio remembers the focused element as the return target.
    trigger.current?.focus();
  }
  const visit: GuideNavigation = (...route) => { close(); onNavigate(...route); };

  return <>
    <button type="button" className="button" ref={trigger} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <ActionIcon name={practice ? 'play' : 'search'} />{title}
    </button>
    {open && <dialog className="learning-dialog" ref={dialog} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); close(); }}>
      <header>
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="button" onClick={close}><ActionIcon name="close" />Cerrar</button>
      </header>
      {practice ? <DelegationPractice onStart={() => visit('projects')} /> : <FeatureMap onSelect={visit} />}
    </dialog>}
  </>;
}

export function OnboardingGuide({ tools, onNavigate, onOpenSideChat, onProbeSessions, probingSessions = false }: {
  tools: DesktopSnapshot['tools'];
  onNavigate: GuideNavigation;
  onOpenSideChat?: () => void;
  onProbeSessions?: () => void;
  probingSessions?: boolean;
}) {
  const [dismissed, setDismissed] = useState(readDismissed);
  useEffect(() => {
    const sync = () => { setDismissed(readDismissed()); setSaved(true); };
    window.addEventListener('arconte:onboarding-visibility', sync);
    return () => window.removeEventListener('arconte:onboarding-visibility', sync);
  }, []);
  const [saved, setSaved] = useState(true);
  const [step, setStep] = useState(() => {
    try {
      const value=Number(localStorage.getItem('arconte.onboarding.step.v1'));
      return Number.isInteger(value) && value>=0 && value<steps.length ? value : 0;
    } catch { return 0; }
  });
  const reopenButton = useRef<HTMLButtonElement>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const storageNotice = !saved && <p role="status">La visibilidad de la guía cambió solo para esta sesión.</p>;

  function go(next: number) {
    setStep(next);
    try { localStorage.setItem('arconte.onboarding.step.v1',String(next)); } catch { setSaved(false); }
    requestAnimationFrame(() => stepHeading.current?.focus());
  }

  function hide() {
    setSaved(writeDismissed());
    setDismissed(true);
    requestAnimationFrame(() => reopenButton.current?.focus());
  }

  function reopen() {
    // Opening the guide again does not undo the user's first-run preference.
    setDismissed(false);
    go(step);
  }

  if (dismissed) return <section className="onboarding-collapsed" aria-label="Guía rápida de ARCONTE">
    {storageNotice}
    <strong>Primeros pasos</strong>
    <LearningButton onNavigate={onNavigate} />
    <button ref={reopenButton} className="button" type="button" onClick={reopen}>
      <ActionIcon name="info" />Ver recorrido de bienvenida
    </button>
  </section>;

  const current = steps[step]!;
  return <section className="onboarding-guide" aria-labelledby="onboarding-guide-title">
    <header className="onboarding-header">
      <h2 id="onboarding-guide-title">Cómo funciona ARCONTE</h2>
      <LearningButton onNavigate={onNavigate} />
      <button className="button text-button" type="button" onClick={hide}>Cerrar guía</button>
    </header>
    {storageNotice}
    <div className="onboarding-layout">
      <div className="onboarding-rail">
        <div className="onboarding-progress"><span className="meta">Paso {step + 1} de {steps.length}</span>
          <progress aria-label="Progreso de la guía" max={steps.length} value={step + 1} />
        </div>
        <select className="onboarding-step-select" aria-label="Elegir paso del recorrido" value={step}
          onChange={event => go(Number(event.currentTarget.value))}>
          {steps.map((item, index) => <option key={item.name} value={index}>{item.name}</option>)}
        </select>
        <div className="onboarding-navigation" role="group" aria-label="Navegar por la guía">
          {step > 0 && <button className="button" type="button" onClick={() => go(step - 1)}>Paso anterior</button>}
          {step < steps.length - 1
            ? <button className={step === 2 ? 'button' : 'button primary'} type="button" onClick={() => go(step + 1)}>Siguiente paso <span aria-hidden="true">→</span></button>
            : <button className="button primary" type="button" onClick={() => { go(0); hide(); }}>Finalizar recorrido</button>}
        </div>
        <nav className="onboarding-steps" aria-label="Pasos del recorrido de bienvenida">
          {steps.map((item, index) => <button className="onboarding-step-tab" key={item.name} type="button"
            aria-current={index === step ? 'step' : undefined} onClick={() => go(index)}>
            <span className="onboarding-step-num" aria-hidden="true">{index + 1}</span>{item.name}
          </button>)}
        </nav>
      </div>
      <div className="onboarding-content">
        <div className="onboarding-stage" key={current.name}>
          <div className="onboarding-hero">
            <div className="onboarding-lead"><h3 ref={stepHeading} tabIndex={-1}>{current.title}</h3><p>{current.description}</p></div>
            <div className="onboarding-visual"><WorkspaceScene scene={current.scene} placement="banner" /></div>
          </div>
          {step === 0 && <>
            <ul className="onboarding-benefits onboarding-intents">
              <li><button className="button" type="button" onClick={() => onNavigate('chat')}><ActionIcon name="chat" />Preguntar a un modelo</button>
                <p>Abre Chat directo para hacer una consulta o explorar una idea.</p></li>
              <li><button className="button" type="button" onClick={() => onNavigate('projects')}><ActionIcon name="folder" />Delegar a un agente</button>
                <p>Elige una carpeta en Proyectos, escribe el encargo y sigue los avances.</p></li>
              <li><button className="button" type="button" onClick={() => onNavigate('tasks')}><ActionIcon name="list" />Anotar una tarea</button>
                <p>Guarda un pendiente en este equipo. No necesitas conectar un modelo.</p></li>
            </ul>
            <div className="onboarding-quick-actions">
              <LearningButton practice onNavigate={onNavigate} />
              {!tools.some(tool=>tool.availability==='verified' || tool.availability==='available-unverified') && <button className="button" type="button" onClick={()=>go(1)}>Cómo conectar un cliente</button>}
              <button type="button" className="button" onClick={() => go(2)}><ActionIcon name="history" />Ya tengo conversaciones</button>
              <button type="button" className="button" onClick={() => go(4)}><ActionIcon name="shield" />Cómo funcionan los permisos</button>
            </div>
          </>}
          {step === 1 && <>
            <ol className="onboarding-instructions">
              <li>Abre un proyecto. Si es nuevo, elige una carpeta, ponle un nombre y pulsa <strong>Guardar proyecto</strong>.</li>
              <li>Elige el agente y confirma el modelo. Con Antigravity, pulsa <strong>Conectar agente</strong> y revisa el permiso.</li>
              <li>Escribe tu instrucción y comprueba el destino antes de enviarla. Sigue la respuesta en la conversación y revisa cada permiso en el diálogo de ARCONTE.</li>
            </ol>
            <blockquote className="onboarding-example">«Busca en la carpeta del proyecto las instrucciones de instalación. Resume los pasos y cita el archivo sin modificarlo».</blockquote>
            <div className="onboarding-quick-actions">
              <button className="button primary" type="button" onClick={() => onNavigate('projects')}>Abrir Proyectos</button>
              <LearningButton practice onNavigate={onNavigate} />
            </div>
            <div className="guide-gemini">
              <p>Para conversar con Gemini, inicia sesión en Antigravity. En Chat directo elige <strong>Gemini · Antigravity</strong> y revisa los modelos disponibles. No necesitas instalar Gemini CLI.</p>
              <button className="button" type="button" onClick={() => onNavigate('chat')}>Abrir Chat directo</button>
            </div>
            <h4>Clientes de este equipo</h4>
            <p className="acp-note">Inicia sesión en el cliente que elijas. Comprobar sesiones busca perfiles locales. El acceso se confirma al conectar. Para usar un modelo por API, abre «Conexiones y llaves».</p>
            <ul className="onboarding-tools" aria-label="Clientes detectados en el recorrido">
              {tools.map(tool => <li className="onboarding-tool-card" key={tool.id}>
                <span className="agent-name"><ModelSymbol model={{ id: tool.id, name: tool.id }} /><strong translate="no">{tool.id}</strong></span>
                <span className={`agent-state state-${tool.availability}`}>{statusLabels[tool.availability]}</span>
              </li>)}
            </ul>
            <div className="onboarding-quick-actions">
              {onProbeSessions && <button type="button" className="button" data-testid="onboarding-probe-auth-btn" disabled={probingSessions} onClick={onProbeSessions}>
                {probingSessions ? 'Comprobando sesiones…' : 'Comprobar sesiones ahora'}
              </button>}
              <button type="button" className="button" onClick={() => onNavigate('preferences', 'integrations', 'api')}>Conexiones y llaves</button>
              <button type="button" className="button" onClick={() => onNavigate('preferences', 'team')}>Configurar equipo</button>
            </div>
          </>}
          {step === 2 && <>
            <p>Las sugerencias provienen de las rutas guardadas en tus conversaciones. Si aparecen muchas, revisa su origen y guarda solo las que uses. También puedes conservar únicamente los historiales.</p>
            <div className="onboarding-quick-actions"><WorkspaceMigrationDialog onOpenHistory={() => onNavigate('organization')} /></div>
            <section className="onboarding-extension-options" aria-labelledby="onboarding-extensions-title">
              <h4 id="onboarding-extensions-title">Skills y plugins</h4>
              <p>Trae también tus instrucciones reutilizables y extensiones. Podrás revisar cuáles importar y dónde usarlas.</p>
              <button type="button" className="button" onClick={() => openLocalExtensionImporter('skill')}>Migrar skills</button>
              <button type="button" className="button" onClick={() => openLocalExtensionImporter('plugin')}>Migrar plugins</button>
            </section>
          </>}
          {step === 3 && <>
            <ul className="onboarding-products" aria-label="Productos de ARCONTE">
              <li>
                <h4 className="guide-lienzo"><ActionIcon name="rename" />LIENZO</h4>
                <p id="guide-lienzo-description">Diseña pantallas a mano, conéctalas y pruébalas. Tus agentes pueden trabajar contigo en el mismo diseño, a la vez.</p>
                <button type="button" className="button module-lienzo" aria-describedby="guide-lienzo-description"
                  onClick={() => onNavigate('lienzo')}>Abrir LIENZO</button>
              </li>
              <li>
                <h4 className="guide-forge"><ActionIcon name="settings" />FORJA</h4>
                <p id="guide-forge-description">Prepara una herramienta externa para usarla en tu equipo. Revisa su ficha con el agente antes de probar el paquete.</p>
                <button type="button" className="button module-forge" aria-describedby="guide-forge-description"
                  onClick={() => onNavigate('forge')}>Abrir FORJA</button>
              </li>
            </ul>
            <div className="onboarding-connectors" role="note">
              <ActionIcon name="link" />
              <div>
                <h4>Conectores</h4>
                <p>Antes de usar un servicio externo, revisa qué datos recibirá y si puede generar cargos.</p>
              </div>
            </div>
          </>}
          {step === 4 && <>
            <ul className="onboarding-instructions">
              <li>Compara el antes y el después si la solicitud incluye cambios de código.</li>
              <li>Si solo autorizas esta acción, elige el permiso de una vez cuando esté disponible. Un permiso recordado puede aplicarse a futuras solicitudes.</li>
              <li><strong>En el Chat lateral</strong>, fija un fragmento y anota tu pregunta sin enviarla a un agente. Puedes convertirla en tarea después.</li>
            </ul>
            <div className="onboarding-quick-actions">
              <button type="button" className="button" onClick={() => onNavigate('projects')}>Abrir Proyectos</button>
              <LearningButton practice onNavigate={onNavigate} />
              {onOpenSideChat && <button type="button" className="button" onClick={onOpenSideChat}>Abrir Chat lateral</button>}
            </div>
          </>}
          {step === 5 && <>
            <p>En <strong>Equipo</strong>, elige quién coordina, investiga y revisa. Puedes repartir lecturas en paralelo, por ejemplo, comparar el texto de una guía con sus fuentes y revisar los enlaces. Un agente independiente verifica los resultados. Revisa el reparto y los permisos antes de lanzar el equipo.</p>
            <p>Desde la <strong>Barra ARCONTE</strong> puedes enviar un borrador al proyecto con el <strong>Puente local</strong>. Actívalo en Integraciones. Revisa el borrador antes de enviarlo a un agente.</p>
            <div className="onboarding-quick-actions">
              <button type="button" className="button" onClick={() => onNavigate('organization')}>Abrir Organización</button>
              <button type="button" className="button" onClick={() => onNavigate('preferences', 'backups-data')}>Ver opciones de respaldo</button>
              <button type="button" className="button" onClick={() => onNavigate('preferences', 'integrations', 'hub')}>Configurar Puente local</button>
            </div>
          </>}
        </div>
      </div>
    </div>
  </section>;
}
