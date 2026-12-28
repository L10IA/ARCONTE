import { useCallback, useEffect, useState } from 'react';
import type { SlashEntry } from '../../../../../../packages/contracts/src/extension-review.ts';
import type { LocalExtensionKind } from '../../../../../../packages/contracts/src/local-extensions.ts';
import type { ForgeTab } from '../../forge-workspace.tsx';

export interface ForgeTool {
  id: string;
  kind: SlashEntry['kind'] | 'included';
  name: string;
  description: string;
  state: string;
  command?: SlashEntry;
  target?: ForgeTab;
  extension?: { kind: LocalExtensionKind; id: string };
  serverId?: string;
}

const included: ForgeTool[] = [
  { id: 'pdf', kind: 'included', target: 'pdf', name: 'Compositor PDF', state: 'Local',
    description: 'Combina documentos, extrae páginas o cambia su orden.' },
  { id: 'image', kind: 'included', target: 'image', name: 'Optimizador de imágenes', state: 'Local',
    description: 'Reduce imágenes o cambia el formato a WebP, JPEG o PNG.' },
  { id: 'external', kind: 'included', target: 'external', name: 'Adaptar una herramienta', state: 'Revisión',
    description: 'Prepara una ficha o revisa los adaptadores de CSV a JSON y CRC-32.' },
  { id: 'workflows', kind: 'included', target: 'workflows', name: 'Plantillas de flujo y comparación', state: 'Plantillas',
    description: 'Compara alternativas y revisa los pasos de un flujo.' },
  { id: 'visual', kind: 'included', target: 'visual-studio', name: 'Estudio visual y cola global', state: 'Recursos',
    description: 'Anota cambios en imágenes y consulta la cola de producción.' },
];

export { searchTools } from './forge-search.ts';

async function inventory(projectId: string | null): Promise<ForgeTool[]> {
  // This only reads ARCONTE's registries. No scanning, network discovery or model call.
  const { extensions, localExtensions, localMcp } = window.arconte;
  const [locals, servers, remote, active] = await Promise.all([
    localExtensions.list(), localMcp.list(), extensions.remote(), extensions.commands(projectId),
  ]);
  const byId = new Map(active.map(row => [row.id, row]));
  const result: ForgeTool[] = [];
  for (const item of locals) {
    const id = item.kind + ':' + item.id;
    const command = item.enabled ? byId.get(id) : undefined;
    result.push({ id, kind: item.kind, name: item.name, description: item.description,
      state: command ? 'Disponible' : item.capability === 'catalog' ? 'Solo catálogo' :
        item.scope.mode === 'pending' ? 'Por asignar' : item.enabled ? 'Fuera de este ámbito' : 'Inactivo',
      extension: { kind: item.kind, id: item.id }, command });
  }
  for (const item of servers) {
    const id = 'mcp:' + item.id;
    const command = item.enabled ? byId.get(id) : undefined;
    result.push({ id, kind: 'mcp', name: item.name, description: item.description, serverId: item.id,
      state: command ? 'Disponible' : 'Inactivo', command });
  }
  for (const item of remote) {
    const command = item.needsReview ? undefined : byId.get(item.id);
    result.push({ id: item.id, kind: 'remote', name: item.name, description: item.description,
      state: command ? 'Disponible' : 'Revisión pendiente', command });
  }
  return [...result, ...included];
}

type View = { projectId: string | null; tools: ForgeTool[]; failed: boolean };

export function useForgeInventory(active: boolean, projectId: string | null) {
  const [data, setData] = useState<View | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => { setData(null); setRevision(value => value + 1); }, []);
  useEffect(() => {
    if (!active) { setData(null); return; }
    let current = true;
    void inventory(projectId).then(tools => {
      if (current) setData({ projectId, tools, failed: false });
    }).catch(() => {
      if (current) setData({ projectId, tools: included, failed: true });
    });
    window.addEventListener('arconte:local-extensions-changed', refresh);
    return () => {
      current = false;
      window.removeEventListener('arconte:local-extensions-changed', refresh);
    };
  }, [active, projectId, revision, refresh]);
  const view = active && data?.projectId === projectId ? data : null;
  return { tools: view?.tools ?? included, ready: !!view, failed: !!view?.failed, refresh };
}
