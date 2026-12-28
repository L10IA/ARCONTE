/**
 * Campo de proyecto de los estudios. En «Producción y calidad» el proyecto llega fijado por la vista
 * y se muestra como texto: un selector deshabilitado podía enseñar otro proyecto si el fijado no estaba
 * entre los proyectos conocidos. En FORJA es un selector normal.
 */
export interface ProjectFieldProps {
  id: string;
  testId: string;
  label?: string;
  projects: { id: string; name: string }[];
  value: string;
  fixedProjectId?: string;
  /** Nombre del proyecto fijado cuando no está entre `projects` (por ejemplo, el de la conversación activa). */
  fixedProjectName?: string;
  busy: boolean;
  onChange: (projectId: string) => void;
}

export function ProjectField({ id, testId, label = 'Proyecto autorizado', projects, value, fixedProjectId, fixedProjectName, busy, onChange }: ProjectFieldProps) {
  if (fixedProjectId) {
    const name = projects.find(p => p.id === fixedProjectId)?.name ?? fixedProjectName ?? 'Proyecto activo';
    return (
      <p className="acp-field" data-testid={testId + '-fixed'}>
        {label}: <strong>{name}</strong>
      </p>
    );
  }
  return (
    <div className="acp-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} data-testid={testId} value={value} disabled={busy || projects.length === 0} onChange={e => onChange(e.target.value)}>
        {projects.length === 0 ? (
          <option value="">Sin proyectos registrados</option>
        ) : (
          projects.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))
        )}
      </select>
    </div>
  );
}
