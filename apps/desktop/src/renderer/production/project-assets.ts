import type { DesktopApi } from '../../desktop-api.ts';
import type { ProjectDeliverableSummary } from '../../../../../packages/contracts/src/deliverables.ts';

type AssetApi = Pick<DesktopApi, 'deliverables' | 'lienzo' | 'artifactRegistry'>;
type Asset = { id: string; name: string; status: string };
export type ProjectAssets = { items: Asset[]; registered: number | null; unavailable: string[] };

function lastCheck(status: ProjectDeliverableSummary['sourceStatus']) {
  if (status === 'missing') return ' · Faltaba una fuente en la última revisión';
  if (status === 'changed') return ' · Se detectaron cambios en las fuentes';
  return '';
}

async function loadDeliverables(api: AssetApi, projectId: string) {
  const rows = await api.deliverables.listProjectSummaries(projectId);
  return rows.filter(item => item.projectId === projectId).map(item => ({
    id: 'deliverable-' + item.id,
    name: item.title,
    status: `Entregable · Versión ${item.currentVersion}${lastCheck(item.sourceStatus)}`,
  }));
}

async function loadDocuments(api: AssetApi, projectId: string) {
  const documents = await api.lienzo.listDocuments(projectId);
  return documents.filter(item => item.projectId === projectId).map(item => ({
    id: 'lienzo-' + item.id,
    name: item.name,
    status: `Maqueta de LIENZO · Revisión ${item.revision} · ${item.frameCount === 1 ? '1 marco' : item.frameCount + ' marcos'}`,
  }));
}

async function countRegistered(api: AssetApi, projectId: string) {
  const result = await api.artifactRegistry.countByProject(projectId);
  if (result.projectId !== projectId || !Number.isSafeInteger(result.count) || result.count < 0) {
    throw new Error('No se pudo verificar el recuento del proyecto.');
  }
  return result.count;
}

// Solo metadatos. El estudio visual relee archivos anotados y el de prototipos devuelve el contenido completo.
export async function loadProjectAssets(api: AssetApi, projectId: string, signal: AbortSignal): Promise<ProjectAssets | null> {
  if (signal.aborted || !projectId || projectId.trim() !== projectId) return null;
  const [deliverables, documents, registry] = await Promise.allSettled([
    loadDeliverables(api, projectId),
    loadDocuments(api, projectId),
    countRegistered(api, projectId),
  ]);
  if (signal.aborted) return null;
  const result: ProjectAssets = { items: [], registered: null, unavailable: [] };
  if (deliverables.status === 'fulfilled') result.items.push(...deliverables.value);
  else result.unavailable.push('Entregables');
  if (documents.status === 'fulfilled') result.items.push(...documents.value);
  else result.unavailable.push('LIENZO');
  if (registry.status === 'fulfilled') result.registered = registry.value;
  else result.unavailable.push('Archivos registrados');
  const order = new Intl.Collator('es', { numeric: true });
  result.items.sort((a, b) => order.compare(a.name, b.name));
  return result;
}

function normalizeSearch(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function filterProjectAssets(items: Asset[], query: string) {
  const key = normalizeSearch(query.trim());
  return key ? items.filter(item => normalizeSearch(item.name + ' ' + item.status).includes(key)) : items;
}
