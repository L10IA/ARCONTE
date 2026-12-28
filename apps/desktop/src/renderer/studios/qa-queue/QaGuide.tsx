import { ActionIcon } from '../../ui/icons.tsx';
import './qa-guide.css';

type QaGuideProps = {
  globalMode: boolean;
  hasProject: boolean;
  loaded: boolean;
  plans: number;
  evidence: number;
  files: number;
  open: number;
  incomplete: number;
  points: number;
};

// Navega dentro de este panel, sin cambiar el proyecto, los borradores ni los filtros.
function jump(button: HTMLButtonElement, id: string) {
  const heading = button.closest('.qa-workbench')?.querySelector<HTMLElement>('#' + id);
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: 'start', inline: 'nearest' });
}

export function QaGuide({ globalMode, hasProject, loaded, plans, evidence, files, open, incomplete, points }: QaGuideProps) {
  const destinations = [
    { id: 'qa-plan-heading', icon: 'list', action: 'Planear pruebas', label: 'Planes', count: plans },
    { id: 'qa-evidence-heading', icon: 'check', action: 'Registrar evidencia', label: 'Registros', count: evidence },
    { id: 'qa-files-heading', icon: 'folder', action: 'Revisar archivos', label: 'Rutas indicadas', count: files },
    { id: 'qa-dis-heading', icon: 'team', action: 'Resolver desacuerdos', label: 'Abiertos', count: open },
    { id: 'queue-heading', icon: 'history', action: 'Organizar tareas', label: 'Sin terminar', count: incomplete },
    { id: 'rp-heading', icon: 'undo', action: 'Respaldar archivos', label: 'Puntos guardados', count: points },
  ] as const;

  return (
    <nav className="qa-guide" aria-label="Accesos de calidad y tareas" data-testid="qa-guide">
      <p className="acp-note">
        {!loaded ? 'Consultando planes y tareas…'
          : !hasProject ? 'Registra una carpeta en Proyectos para crear planes y tareas.'
          : globalMode ? 'El proyecto elegido recibe los nuevos planes y tareas. La cola y los registros muestran todos los proyectos.'
          : 'Elige qué quieres hacer en este proyecto. Puedes gestionar tareas y respaldos sin crear un plan de pruebas.'}
      </p>
      <div className="qa-guide-grid">
        {destinations.map(({ id, icon, action, label, count }) => (
          <button key={id} type="button" aria-controls={id}
            onClick={event => jump(event.currentTarget, id)}>
            <ActionIcon name={icon} size={18} />
            <strong>{action}</strong>
            <small>{label} · {loaded ? count : '…'}</small>
          </button>
        ))}
      </div>
    </nav>
  );
}
