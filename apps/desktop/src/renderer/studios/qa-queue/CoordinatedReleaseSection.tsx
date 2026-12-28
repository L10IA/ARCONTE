import { useEffect, useState, type FormEvent } from 'react';
import type { ArconteHubProjectInfo } from '../../../../../../packages/contracts/src/arconte-hub.ts';
import type { CoordinatedReleaseApi, CoordinatedReleaseSnapshot, ExtendedCoherenceAssetKind } from '../../../../../../packages/contracts/src/coordinated-release.ts';

const familyLabels: Record<ExtendedCoherenceAssetKind, string> = { code: 'Código', content: 'Contenido', document: 'Documento', image: 'Imagen', instruction: 'Instrucciones' };
const issueLabels: Record<string, string> = { 'dirty-repo': 'Repositorio con cambios', 'commit-moved': 'Commit cambiado', 'branch-mismatch': 'Rama distinta', 'missing-artifact': 'Artefacto ausente', 'artifact-mismatch': 'Artefacto modificado', 'contract-incompatible': 'Contrato incompatible', 'unsafe-repo': 'Repositorio inseguro', 'missing-asset': 'Activo ausente', 'unsafe-asset': 'Activo inseguro', 'corrupt-image': 'Imagen corrupta', 'image-bounds': 'Dimensiones de imagen', 'version-mismatch': 'Versión distinta', 'broken-reference': 'Referencia rota' };
const families: ExtendedCoherenceAssetKind[] = ['code', 'content', 'document', 'image', 'instruction'];
export function CoordinatedReleaseSection({ api, active, projectId, projects }: { api?: CoordinatedReleaseApi; active: boolean; projectId: string; projects: ArconteHubProjectInfo[] }) {
  const [snapshot, setSnapshot] = useState<CoordinatedReleaseSnapshot | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const projectName = (id: string) => projects.find(p => p.id === id)?.name ?? 'Proyecto desconocido';
  const [busy, setBusy] = useState(false);
  const [releaseId, setReleaseId] = useState('');
  const [name, setName] = useState('');
  const [version, setVersion] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [paths, setPaths] = useState<Record<ExtendedCoherenceAssetKind, string>>({ code: '', content: '', document: '', image: '', instruction: '' });
  const [expectedVersion, setExpectedVersion] = useState('');
  useEffect(() => { if (active && api) { setError(''); void api.getSnapshot().then(setSnapshot).catch(err => setError(err instanceof Error ? err.message : String(err))); } }, [active, api]);
  const run = async (action: () => Promise<unknown>, message: string) => { if (!api || busy) return; setBusy(true); setError(''); setNotice(''); try { await action(); setSnapshot(await api.getSnapshot()); setNotice(message); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } };
  const create = (e: FormEvent) => { e.preventDefault(); if (!api) return; void run(() => api.createCoordinatedDeliverySet({ releaseId: releaseId.trim(), name: name.trim(), version: version.trim(), repos: selected.map(id => ({ repoId: id, projectId: id })) }), 'Conjunto fijado.'); };
  const evaluate = (e: FormEvent) => { e.preventDefault(); if (!api) return; void run(() => api.evaluateExtendedCoherence({ scopeId: projectId, projectId, ...(expectedVersion.trim() ? { expectedVersion: expectedVersion.trim() } : {}), assets: families.flatMap(kind => paths[kind].split(/\r?\n/).map(s => s.trim()).filter(Boolean).map((relativePath, i) => ({ id: `${kind}-${i + 1}`, kind, relativePath }))) }), 'Coherencia evaluada.'); };
  const report = snapshot?.coherenceReports.filter(r => r.scopeId === projectId).slice(-1)[0];
  return <details className="forge-panel" data-testid="qa-coordinated-release-section"><summary>Entregas coordinadas y coherencia ampliada</summary>
    {notice && <p className="acp-note" role="status" aria-live="polite">{notice}</p>}
    {error && <p role="alert" className="status-banner is-error">{error}</p>}
    {!api && <p className="acp-note">Servicio no disponible.</p>}
    <form className="acp-entry" onSubmit={create}><h3>Fijar conjunto de repositorios</h3><div className="forge-form-grid">
      <div className="acp-field"><label htmlFor="cr-id">Identificador</label><input id="cr-id" required value={releaseId} onChange={e => setReleaseId(e.target.value)} /></div>
      <div className="acp-field"><label htmlFor="cr-name">Nombre</label><input id="cr-name" required value={name} onChange={e => setName(e.target.value)} /></div>
      <div className="acp-field"><label htmlFor="cr-version">Versión</label><input id="cr-version" required value={version} onChange={e => setVersion(e.target.value)} /></div></div>
      <fieldset><legend>Proyectos conocidos</legend>{projects.map(p => <label key={p.id} style={{ display: 'block' }}><input type="checkbox" checked={selected.includes(p.id)} onChange={e => setSelected(e.target.checked ? [...selected, p.id] : selected.filter(id => id !== p.id))} /> {p.name}</label>)}</fieldset>
      <button className="button primary" disabled={!api || busy || !selected.length}>Fijar conjunto</button></form>
    <div className="forge-audit-list">{snapshot?.deliverySets.map(set => <div className="forge-audit-item" key={set.id}><strong>{set.name} · {set.version}</strong><p>{set.repos.map(r => `${projectName(r.repoId)}: ${r.branch} @ ${r.commitSha}`).join(' · ')}</p><button type="button" className="button" disabled={!api || busy} onClick={() => void run(() => api!.verifyCoordinatedCompatibility(set.id), 'Compatibilidad verificada.')}>Verificar compatibilidad</button>{set.lastCompatibility && <><p>{set.lastCompatibility.summary}</p><ul>{set.lastCompatibility.conflicts.map((c, i) => <li key={i}>{projectName(c.repoId)} · {issueLabels[c.kind]}: {c.detail}</li>)}</ul></>}</div>)}</div>
    <form className="acp-entry" onSubmit={evaluate}><h3>Evaluar coherencia ampliada</h3><p className="acp-note">Introduce hasta una ruta relativa por línea para cada familia (máximo 32 en total).</p><div className="acp-field"><label htmlFor="cr-expected">Versión esperada (opcional)</label><input id="cr-expected" value={expectedVersion} onChange={e => setExpectedVersion(e.target.value)} /></div><div className="forge-form-grid">{families.map(kind => <div className="acp-field" key={kind}><label htmlFor={`cr-${kind}`}>{familyLabels[kind]}</label><textarea id={`cr-${kind}`} value={paths[kind]} onChange={e => setPaths({ ...paths, [kind]: e.target.value })} /></div>)}</div><button className="button" disabled={!api || busy || !projectId || families.reduce((n, k) => n + paths[k].split(/\r?\n/).filter(s => s.trim()).length, 0) < 1 || families.reduce((n, k) => n + paths[k].split(/\r?\n/).filter(s => s.trim()).length, 0) > 32}>Evaluar coherencia</button></form>
    {report && <div className="forge-audit-item"><strong>{report.summary}</strong><ul>{report.divergences.map((d, i) => <li key={i}>{familyLabels[d.assetKind]} · {d.assetId} · {issueLabels[d.kind]}: {d.detail}</li>)}</ul></div>}
  </details>;
}
