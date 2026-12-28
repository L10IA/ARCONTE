import { useState } from 'react';
import type { ApiConnection } from '../../../../../packages/contracts/src/api-workers.ts';
import { ApiConnectionsPanel } from './api-connections-panel.tsx';
import { TeamTemplatesPanel } from './team-templates-panel.tsx';
import './teams.css';

export type TeamsSettingsView = 'all' | 'connections' | 'team';

/**
 * Sección de Configuración para equipos personalizables (docs/specs/equipos-personalizables.md, sección 10).
 * `connections` va en Integraciones; `team` es la categoría nueva «Equipo». `all` muestra ambas.
 * Las conexiones se comparten con el editor de plantillas para ofrecer solo modelos habilitados.
 */
export function TeamsSettingsSection({ view = 'all' }: { view?: TeamsSettingsView }) {
  const [connections, setConnections] = useState<ApiConnection[] | undefined>(undefined);
  return (
    <div className="teams-section" data-testid="teams-settings-section">
      {view !== 'team' && <ApiConnectionsPanel onSnapshot={snapshot => setConnections(snapshot.connections)} />}
      {view !== 'connections' && <TeamTemplatesPanel connections={view === 'all' ? connections ?? [] : undefined} />}
    </div>
  );
}
