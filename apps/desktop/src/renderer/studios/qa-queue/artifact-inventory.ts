import type { ArtifactKind, ArtifactRecord, DesktopArtifactRegistryApi } from '../../../../../../packages/contracts/src/artifact.ts';

export const kindLabels: Record<ArtifactKind, string> = {
  log: 'Registro', trace: 'Traza', screenshot: 'Captura de pantalla', video: 'Video', document: 'Documento',
  report: 'Informe', package: 'Paquete', diff: 'Diferencias', dataset: 'Conjunto de datos', binary: 'Binario', other: 'Otro',
};
export const orderLabels = {
  newest: 'Más recientes', oldest: 'Más antiguos', name: 'Nombre de A a Z', size: 'Mayor tamaño', kind: 'Tipo de archivo',
};
export type Order = keyof typeof orderLabels;
export type Scope = 'project' | 'unassigned' | 'global';
const collator = new Intl.Collator('es-MX', { numeric: true, sensitivity: 'base' });
const normalize = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export async function listInventory(
  api: Pick<DesktopArtifactRegistryApi, 'listArtifacts'>, scope: Scope, projectId: string,
) {
  if (scope === 'project') {
    if (!projectId) return [];
    const records = await api.listArtifacts({ projectId });
    return records.filter(record => record.projectId === projectId);
  }
  if (scope !== 'unassigned' && scope !== 'global') return [];
  const records = scope === 'unassigned' ? await api.listArtifacts({ projectId: null }) : await api.listArtifacts();
  return scope === 'unassigned' ? records.filter(record => record.projectId === null) : records;
}

export function inventoryPage(records: ArtifactRecord[], query: string, order: Order, requested: number) {
  const terms = normalize(query.trim()).split(/\s+/).filter(Boolean);
  const matches = records.filter(record => {
    if (!terms.length) return true;
    const index = normalize([record.originalName, kindLabels[record.kind], record.kind, record.mimeType, record.sha256].join(' '));
    return terms.every(term => index.includes(term));
  });
  matches.sort((a, b) => {
    const date = b.createdAt.localeCompare(a.createdAt);
    const first = order === 'name' ? collator.compare(a.originalName, b.originalName)
      : order === 'size' ? b.byteSize - a.byteSize
      : order === 'kind' ? collator.compare(kindLabels[a.kind], kindLabels[b.kind])
      : order === 'oldest' ? -date : date;
    return first || date || a.id.localeCompare(b.id);
  });
  const limit = 10;
  const pages = Math.max(1, Math.ceil(matches.length / limit));
  const page = Math.min(pages, Math.max(1, requested));
  return { page, pages, count: matches.length, rows: matches.slice((page - 1) * limit, page * limit) };
}

export function formatBytes(size: number) {
  if (size === 1) return '1 byte';
  const unit = size >= 1024 ** 3 ? 3 : size >= 1024 ** 2 ? 2 : size >= 1024 ? 1 : 0;
  const value = (size / 1024 ** unit).toLocaleString('es-MX', { maximumFractionDigits: 1 });
  return value + ' ' + ['bytes', 'KiB', 'MiB', 'GiB'][unit];
}

// El diálogo describe un registro concreto. Si ya se reemplazó o cambió de
// proyecto mientras estaba abierto, su confirmación deja de ser válida.
export async function deleteReviewed(
  api: Pick<DesktopArtifactRegistryApi, 'getArtifact' | 'deleteArtifact'>,
  row: ArtifactRecord, stillCurrent: () => boolean,
) {
  if (!stillCurrent()) return;
  const current = await api.getArtifact(row.id);
  if (!stillCurrent()) return;
  if (row.id !== current.id || row.projectId !== current.projectId || row.originalName !== current.originalName ||
      row.sha256 !== current.sha256 || row.byteSize !== current.byteSize || row.createdAt !== current.createdAt ||
      row.kind !== current.kind || row.mimeType !== current.mimeType) {
    throw new Error('El registro cambió. Actualiza la lista y revisa el archivo antes de eliminarlo.');
  }
  return api.deleteArtifact(row.id);
}
