import { useCallback, useEffect, useRef, useState } from 'react';
import './research-guide.css';
import type { ArconteHubProjectInfo } from '../../../../../../packages/contracts/src/arconte-hub.ts';
import type { DatasetIntegrityCheckResult, ExperimentComparisonResult, ExperimentParameters, ExperimentVerdict, ResearchExperimentsSnapshot } from '../../../../../../packages/contracts/src/research-experiment.ts';

const emptyDraft = {
  label: '', version: '', path: '', hash: '',
  stepName: '', description: '', inputs: '', output: '', stepParams: '{}',
  verdict: 'pending' as ExperimentVerdict, metricText: '{}', notes: '',
};
type ExperimentDraft = typeof emptyDraft;

function parseObject(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('El JSON debe ser un objeto.');
  return value as Record<string, unknown>;
}

function parameters(text: string): ExperimentParameters {
  const value = parseObject(text);
  if (Object.values(value).some(v => v !== null && !['string', 'number', 'boolean'].includes(typeof v))) throw new Error('Los parámetros deben contener valores simples.');
  return value as ExperimentParameters;
}

function metrics(text: string): Record<string, number> {
  const value = parseObject(text);
  const entries = Object.entries(value);
  if (entries.length === 0) throw new Error('Ingresa al menos una métrica JSON.');
  if (entries.some(([, v]) => typeof v !== 'number' || !Number.isFinite(v))) throw new Error('Las métricas deben ser números finitos.');
  return value as Record<string, number>;
}

export function ResearchExperimentSection({ active, projects }: { active: boolean; projects: ArconteHubProjectInfo[] }) {
  const notebook = useRef<HTMLDetailsElement>(null);
  const jump = (id: string) => notebook.current?.querySelector<HTMLElement>('#' + id)?.focus();
  const api = window.arconte?.researchExperiment;
  const [snapshot, setSnapshot] = useState<ResearchExperimentsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState('');
  const [project, setProject] = useState('');
  const [title, setTitle] = useState(''); const [hypothesis, setHypothesis] = useState(''); const [method, setMethod] = useState('');
  const [seed, setSeed] = useState(''); const [runtime, setRuntime] = useState(''); const [params, setParams] = useState('{}');
  // Los campos se conservan mientras el cuaderno esté abierto, solo para su experimento.
  const [drafts, setDrafts] = useState(new Map<string, ExperimentDraft>());
  const { label, version, path, hash, stepName, description, inputs, output, stepParams, verdict, metricText, notes } = drafts.get(selected) ?? emptyDraft;
  const edit = (fields: Partial<ExperimentDraft>) => {
    setDrafts(previous => new Map(previous).set(selected, { ...(previous.get(selected) ?? emptyDraft), ...fields }));
    setNotice('');
  };
  const [integrity, setIntegrity] = useState<DatasetIntegrityCheckResult | null>(null); const [markdown, setMarkdown] = useState('');
  const [compareA, setCompareA] = useState(''); const [compareB, setCompareB] = useState(''); const [comparison, setComparison] = useState<ExperimentComparisonResult | null>(null);
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [working, setBusy] = useState(false);
  const busy = loading || working;
  const refresh = useCallback(async () => {
    setComparison(null);
    setMarkdown('');
    setIntegrity(null);
    setSnapshot(await api.getSnapshot());
  }, [api]);
  useEffect(() => {
    if (!active || !api) return;
    let cancelled = false;
    setComparison(null);
    setMarkdown('');
    setIntegrity(null);
    setLoading(true);
    setError('');
    void api.getSnapshot()
      .then(data => { if (!cancelled) setSnapshot(data); })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [active, api]);
  const run = (action: () => Promise<void>, message: string) => {
    if (!api || busy) return;
    void (async () => { setBusy(true); setError(''); setNotice(''); try { await action(); setNotice(message); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); } })();
  };
  const experiment = snapshot?.experiments.find(item => item.experimentId === selected);
  const choices = snapshot?.experiments ?? [];
  const hasMetricInput = metricText.trim().length > 0 && metricText.trim() !== '{}';
  const nameCount = new Map<string, number>();
  for (const p of projects) {
    const key = p.name.toLowerCase();
    nameCount.set(key, (nameCount.get(key) ?? 0) + 1);
  }
  const projectLabels = new Map(projects.map(item => {
    const duplicate = nameCount.get(item.name.toLowerCase()) !== 1;
    return [item.id, duplicate ? item.name + ' · ' + item.id : item.name] as const;
  }));
  const titleCount = new Map<string, number>();
  const titleKey = (item: typeof choices[number]) => JSON.stringify([item.projectId, item.title]);
  for (const item of choices) {
    const key = titleKey(item);
    titleCount.set(key, (titleCount.get(key) ?? 0) + 1);
  }
  const experimentLabel = (item: typeof choices[number]) => {
    const projectLabel = projectLabels.get(item.projectId) ?? item.projectId;
    const duplicate = titleCount.get(titleKey(item)) !== 1;
    return projectLabel + ' · ' + item.title + (duplicate ? ' · ' + item.experimentId : '');
  };
  const selectExperiment = (id: string) => {
    setSelected(id);
    setIntegrity(null);
    setMarkdown('');
    setError('');
    setNotice('');
  };
  const required = [
    ['research-project', project], ['research-title', title], ['research-hypothesis', hypothesis],
    ['research-method', method], ['research-runtime', runtime],
  ] as const;
  const missing = required.filter(([, value]) => !value.trim());
  const nextField = missing[0]?.[0] ?? 'research-create';
  const sources = experiment ? [
    ...experiment.datasets.map(item => ({ id: item.datasetId, label: item.label + ' · ' + item.version, sha: item.sha256 })),
    ...experiment.transformations.map(item => ({ id: item.stepId, label: item.order + '. ' + item.name, sha: item.outputSha256 })),
  ] : [];
  const hashes = inputs.split(',').map(value => value.trim()).filter(Boolean);
  const used = new Set(hashes.map(value => value.toLowerCase()));
  return <details ref={notebook} className="forge-panel research-notebook" data-testid="research-experiment-section">
    <summary title="Cuaderno de experimentos (E10-6)">Cuaderno de experimentos</summary>
    <p className="acp-note">Documenta cómo hiciste una prueba y compara sus resultados con otra. El cuaderno guarda tus datos sin ejecutar el experimento.</p>
    <div className="research-jumps" role="group" aria-label="Atajos del cuaderno">
      <button type="button" onClick={() => jump(nextField)} disabled={!api || !projects.length}>
        <strong>{missing.length ? 'Ir al primer campo pendiente' : 'Revisar antes de crear'}</strong>
        <span>{required.length - missing.length} / {required.length} campos obligatorios</span>
      </button>
      <button type="button" onClick={() => jump('research-active')} disabled={!choices.length}>
        <strong>Retomar una prueba</strong>
        <span>{experiment ? experimentLabel(experiment) : (choices.length ? 'Elige una prueba guardada' : 'Primero crea una prueba')}</span>
      </button>
      <button type="button" onClick={() => jump('research-compare-a')} disabled={choices.length < 2}>
        <strong>Comparar experimentos</strong>
        <span>{choices.length < 2 ? 'Necesitas dos pruebas' : 'Contrasta dos versiones'}</span>
      </button>
    </div>
    {error && <p className="status-banner is-error" role="alert">{error}</p>}
    {notice && <p className="acp-note" role="status">{notice}</p>}
    {!api && <p className="acp-note">Servicio no disponible.</p>}
    {loading && !snapshot && <p className="acp-note">Cargando experimentos…</p>}
    <section className="acp-entry">
      <h3>Crear experimento</h3>
      {projects.length === 0 ? <p className="acp-note">No hay proyectos disponibles.</p> : null}
      <div className="forge-form-grid">
        <div className="acp-field"><label htmlFor="research-project">Proyecto</label><select id="research-project" disabled={busy} value={project} onChange={e => setProject(e.target.value)}><option value="">Selecciona un proyecto</option>{projects.map(p => <option key={p.id} value={p.id}>{projectLabels.get(p.id)}</option>)}</select></div>
        <div className="acp-field"><label htmlFor="research-title">Título</label><input id="research-title" placeholder="Ej. Clasificador de mensajes" value={title} onChange={e => setTitle(e.target.value)} /></div>
        <div className="acp-field"><label htmlFor="research-hypothesis">Hipótesis</label><textarea id="research-hypothesis" placeholder="¿Qué mejora esperas medir?" value={hypothesis} onChange={e => setHypothesis(e.target.value)} /></div>
        <div className="acp-field"><label htmlFor="research-method">Método</label><textarea id="research-method" placeholder="¿Cómo vas a comprobarlo?" value={method} onChange={e => setMethod(e.target.value)} /></div>
        <div className="acp-field"><label htmlFor="research-seed">Seed (opcional)</label><input id="research-seed" aria-describedby="research-seed-help" value={seed} onChange={e => setSeed(e.target.value)} />
          <small id="research-seed-help">Usa la misma semilla para repetir la selección aleatoria.</small></div>
        <div className="acp-field"><label htmlFor="research-runtime">Runtime</label><input id="research-runtime" aria-describedby="research-runtime-help" value={runtime} onChange={e => setRuntime(e.target.value)} />
          <small id="research-runtime-help">Indica el entorno y su versión. Por ejemplo, Python 3.12.</small></div>
        <div className="acp-field"><label htmlFor="research-params">Parámetros JSON (opcional)</label><textarea id="research-params" aria-describedby="research-params-help" value={params} onChange={e => setParams(e.target.value)} />
          <small id="research-params-help">Usa valores simples. Ejemplo <code>{'{"epochs":10}'}</code></small></div>
      </div>
      <button type="button" className="button primary" id="research-create" data-testid="research-exp-create-btn" disabled={busy || !api || !!missing.length} onClick={() => run(async () => { const created = await api.createExperiment({ projectId: project, title: title.trim(), hypothesis: hypothesis.trim(), method: method.trim(), seed: seed.trim() || null, parameters: parameters(params), environment: { runtime: runtime.trim(), dependencies: {} } }); await refresh(); selectExperiment(created.experimentId); }, 'Experimento creado.')}>Crear experimento</button>
    </section>
    <section className="acp-entry" data-testid="research-exp-list">
      <h3>Experimento activo</h3>
      {!loading && choices.length === 0 && <p className="acp-note">No hay experimentos registrados.</p>}
      <label htmlFor="research-active">Seleccionar experimento</label>{' '}<select id="research-active" disabled={busy} value={selected} onChange={e => selectExperiment(e.target.value)}><option value="">Selecciona un experimento</option>{choices.map(item => <option key={item.experimentId} value={item.experimentId}>{experimentLabel(item)}</option>)}</select>
      {experiment && <>
        <p className="research-target" data-testid="research-active-target">
          <strong>{experimentLabel(experiment)}</strong>
          <span>Los datos, las transformaciones y los resultados se guardan en esta prueba. El proyecto de arriba solo se usa al crear una nueva.</span>
        </p>
        <p className="acp-note">Digest: {experiment.reproducibilityDigest} · Seed: {String(experiment.seed ?? 'Sin seed')}</p>
        <h4>Datasets</h4>{experiment.datasets.length === 0 ? <p className="acp-note">Sin datasets registrados.</p> : <ul>{experiment.datasets.map(d => <li key={d.datasetId}>{d.label} · {d.version} · {d.sha256}{d.relativePath ? ` · ${d.relativePath}` : ''}</li>)}</ul>}
        <h4>Transformaciones</h4>{experiment.transformations.length === 0 ? <p className="acp-note">Sin transformaciones registradas.</p> : <ul>{experiment.transformations.map(t => <li key={t.stepId}>{t.order}. {t.name} · {t.description} · {t.lineageSha256}</li>)}</ul>}
        <h4>Resultados</h4>{experiment.results.length === 0 ? <p className="acp-note">Sin resultados registrados.</p> : <ul>{experiment.results.map(r => <li key={r.resultId}>{r.verdict} · {JSON.stringify(r.metrics)} · {r.notes}</li>)}</ul>}
        <h4>Datos de la prueba</h4>
        <p className="acp-note" id="research-dataset-help">{path.trim()
          ? 'ARCONTE calculará la huella del archivo y la comparará con la manual si la proporcionas.'
          : 'Escribe la ruta de un archivo del proyecto o pega su huella SHA-256. Solo la ruta permite comprobar cambios en disco.'}</p>
        <div className="forge-form-grid">
          <div className="acp-field"><label htmlFor="research-dataset-label">Nombre del dataset</label><input id="research-dataset-label" readOnly={busy} value={label} onChange={e => edit({ label: e.target.value })} /></div>
          <div className="acp-field"><label htmlFor="research-dataset-version">Versión</label><input id="research-dataset-version" readOnly={busy} value={version} onChange={e => edit({ version: e.target.value })} /></div>
          <div className="acp-field"><label htmlFor="research-dataset-path">Ruta relativa</label><input id="research-dataset-path" readOnly={busy} aria-describedby="research-dataset-help" placeholder="data/test.csv" value={path} onChange={e => edit({ path: e.target.value })} /></div>
          <div className="acp-field"><label htmlFor="research-dataset-hash">SHA-256 manual</label><input id="research-dataset-hash" readOnly={busy} aria-describedby="research-dataset-help" value={hash} onChange={e => edit({ hash: e.target.value })} /></div>
        </div>
        <button type="button" className="button" disabled={busy || !label.trim() || !version.trim() || (!path.trim() && !hash.trim())} onClick={() => run(async () => { await api.registerDataset({ experimentId: selected, label: label.trim(), version: version.trim(), ...(path.trim() ? { relativePath: path.trim() } : {}), ...(hash.trim() ? { sha256: hash.trim() } : {}) }); await refresh(); }, 'Dataset registrado.')}>Registrar dataset</button>{' '}
        <button type="button" className="button" disabled={busy} onClick={() => run(async () => setIntegrity(await api.verifyDatasetsIntegrity(selected)), 'Integridad verificada.')}>Verificar integridad</button>
        {integrity && <div className="acp-note"><strong>{integrity.allIntact ? 'Todos intactos' : 'Revisar integridad'}</strong><ul>{integrity.items.map(item => <li key={item.datasetId}>{item.label}: {item.status} · esperado {item.expectedSha256} · actual {item.actualSha256 ?? 'no disponible'}</li>)}</ul></div>}
        <h4>Registrar transformación</h4>
        <p className="acp-note" id="research-step-help">{sources.length
          ? 'Añade las entradas que usaste y pega la huella del archivo resultante.'
          : 'Registra primero un dataset para poder usar su huella como entrada.'}</p>
        {sources.length > 0 && <div className="acp-field">
          <label htmlFor="research-add-source">Agregar una entrada registrada</label>
          <select id="research-add-source" value="" disabled={busy} onChange={event => {
            const sha = event.target.value;
            if (sha && !used.has(sha.toLowerCase())) edit({ inputs: [...hashes, sha].join(', ') });
          }}>
            <option value="">Elige un dataset o una salida anterior</option>
            {sources.map(item => <option key={item.id} value={item.sha} disabled={used.has(item.sha.toLowerCase())}>
              {item.label} · {item.sha.slice(0, 12)}
            </option>)}
          </select>
        </div>}
        <div className="forge-form-grid">
          <div className="acp-field"><label htmlFor="research-step-name">Nombre</label><input id="research-step-name" readOnly={busy} value={stepName} onChange={e => edit({ stepName: e.target.value })} /></div>
          <div className="acp-field"><label htmlFor="research-step-description">Descripción</label><input id="research-step-description" readOnly={busy} value={description} onChange={e => edit({ description: e.target.value })} /></div>
          <div className="acp-field"><label htmlFor="research-step-inputs">SHA-256 de entrada (separados por coma)</label><input id="research-step-inputs" readOnly={busy} aria-describedby="research-step-help" value={inputs} onChange={e => edit({ inputs: e.target.value })} /></div>
          <div className="acp-field"><label htmlFor="research-step-output">SHA-256 de salida</label><input id="research-step-output" readOnly={busy} value={output} onChange={e => edit({ output: e.target.value })} /></div>
          <div className="acp-field"><label htmlFor="research-step-params">Parámetros JSON</label><textarea id="research-step-params" readOnly={busy} value={stepParams} onChange={e => edit({ stepParams: e.target.value })} /></div>
        </div><button type="button" className="button" disabled={busy || !stepName.trim() || !description.trim() || !output.trim() || !sources.length || !hashes.length} onClick={() => run(async () => { await api.recordTransformation({ experimentId: selected, name: stepName.trim(), description: description.trim(), inputSha256s: hashes, outputSha256: output.trim(), parameters: parameters(stepParams) }); await refresh(); }, 'Transformación registrada.')}>Registrar transformación</button>
        <h4>Registrar resultado</h4>
        <p className="acp-note" id="research-metrics-help">Escribe al menos una métrica numérica. Usa la misma clave en ambas pruebas para comparar. Ejemplo <code>{'{"f1":0.82}'}</code></p>
        <div className="forge-form-grid">
          <div className="acp-field"><label htmlFor="research-verdict">Veredicto</label><select id="research-verdict" disabled={busy} value={verdict} onChange={e => edit({ verdict: e.target.value as ExperimentVerdict })}><option value="pending">Pendiente</option><option value="supported">Respaldada</option><option value="refuted">Refutada</option><option value="inconclusive">No concluyente</option></select></div>
          <div className="acp-field"><label htmlFor="research-metrics">Métricas JSON</label><textarea id="research-metrics" readOnly={busy} aria-describedby="research-metrics-help" value={metricText} onChange={e => edit({ metricText: e.target.value })} /></div>
          <div className="acp-field"><label htmlFor="research-notes">Notas</label><textarea id="research-notes" readOnly={busy} value={notes} onChange={e => edit({ notes: e.target.value })} /></div>
        </div><button type="button" className="button" disabled={busy || !hasMetricInput} onClick={() => run(async () => { await api.recordResult({ experimentId: selected, verdict, metrics: metrics(metricText), notes }); await refresh(); }, 'Resultado registrado.')}>Registrar resultado</button>
        <h4>Cuaderno Markdown</h4><button type="button" className="button" disabled={busy} onClick={() => run(async () => setMarkdown(await api.exportNotebookMarkdown(selected)), 'Vista previa generada.')}>Previsualizar Markdown</button>{' '}
        <button type="button" className="button" disabled={busy || !markdown} onClick={() => run(async () => navigator.clipboard.writeText(markdown), 'Markdown copiado.')}>Copiar Markdown</button>
        {markdown && <pre className="acp-note" data-testid="research-exp-markdown-preview">{markdown}</pre>}
      </>}
    </section>
    <section className="acp-entry"><h3>Comparar experimentos</h3>
      <p className="acp-note">{choices.length < 2 ? 'Guarda dos pruebas para ver qué cambió entre ellas.'
        : compareA && compareA === compareB ? 'Elige una prueba diferente en B.'
        : 'Usa A como referencia y B como variante. La diferencia se calcula restando A de B.'}</p>
      <div className="forge-form-grid">
      <div className="acp-field"><label htmlFor="research-compare-a">Experimento A</label><select id="research-compare-a" disabled={busy} value={compareA} onChange={e => { setCompareA(e.target.value); setComparison(null); setNotice(''); }}><option value="">Selecciona A</option>{choices.map(item => <option key={item.experimentId} value={item.experimentId}>{experimentLabel(item)}</option>)}</select></div>
      <div className="acp-field"><label htmlFor="research-compare-b">Experimento B</label><select id="research-compare-b" disabled={busy} value={compareB} onChange={e => { setCompareB(e.target.value); setComparison(null); setNotice(''); }}><option value="">Selecciona B</option>{choices.map(item => <option key={item.experimentId} value={item.experimentId}>{experimentLabel(item)}</option>)}</select></div>
    </div><button type="button" className="button" data-testid="research-exp-compare-btn" disabled={busy || !api || !compareA || !compareB || compareA === compareB} onClick={() => run(async () => setComparison(await api.compareExperiments(compareA, compareB)), 'Comparación completada.')}>Comparar</button>
      {comparison && <div className="acp-note" data-testid="research-comparison-result"><p>Seed: {comparison.seedEqual ? 'igual' : 'diferente'} (A: {String(choices.find(x => x.experimentId === compareA)?.seed ?? 'sin seed')}, B: {String(choices.find(x => x.experimentId === compareB)?.seed ?? 'sin seed')})</p><h4>Parámetros</h4><pre>{JSON.stringify(comparison.parameterDiffs, null, 2)}</pre><h4>Datasets</h4><pre>{JSON.stringify(comparison.datasetDiffs, null, 2)}</pre><h4>Delta de métricas (B − A)</h4><pre>{JSON.stringify(comparison.metricDeltas, null, 2)}</pre><h4>Entorno y transformaciones</h4><pre>{JSON.stringify({ entorno: comparison.environmentDiffs, transformaciones: comparison.transformationDiffs }, null, 2)}</pre></div>}
    </section>
  </details>;
}
