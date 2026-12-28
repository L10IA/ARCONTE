import { ModelChoice, ModelPicker } from './ui/model-identity.tsx';
import { useEffect, useState } from 'react';
import type { ForgeExternalActor, ForgeExternalReview } from '../../../../packages/contracts/src/forge.ts';
import { ForgeVerifierSection } from './studios/forge/ForgeVerifierSection.tsx';
import { ForgeAcquisitionSection, type ForgeChatRenderer } from './studios/forge/ForgeAcquisitionSection.tsx';
import { useLiveAnnounce } from './ui/use-live-announce.ts';
import { PackageReview, usePackageReview, type PrepareAdapter } from './studios/forge/ForgePackageReview.tsx';

const actors: Record<ForgeExternalActor, string> = {
  desktop: 'ARCONTE Desktop', codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity',
};

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : 'La operación de FORJA falló.';
}

export function ForgeAdaptationPanel({ active, projectId, renderChat, prepareAdapter, preparing, onImported }: {
  prepareAdapter?: PrepareAdapter;
  preparing?: boolean;
  onImported?: () => void;
  active: boolean;
  projectId: string;
  renderChat?: ForgeChatRenderer;
}) {
  return <>
    <ForgeAcquisitionSection active={active} projectId={projectId} renderChat={renderChat} prepareAdapter={prepareAdapter} preparing={preparing} />
    <ForgeVerifierSection key={projectId} active={active} onImported={onImported} />
  </>;
}

export function ForgeExternalPanel({
  projectId,
  active = true,
  revision = 0,
  childProcessGranted,
  onBusy,
  onOpenPermissions,
}: {
  projectId: string;
  active?: boolean;
  revision?: number;
  childProcessGranted: boolean | null;
  onBusy: (value: boolean) => void;
  onOpenPermissions?: () => void;
}) {
  const api = window.arconte.forge;
  const catalog = usePackageReview(projectId, true, active, revision);
  const verified = catalog.receipt?.localAdapter === 'crc' && catalog.receipt.trust === 'verified' && !catalog.busy;
  const announce = useLiveAnnounce();
  const [review, setReview] = useState<ForgeExternalReview | null>(null);
  const [actor, setActor] = useState<ForgeExternalActor>('desktop');
  const [input, setInput] = useState('');
  const [output, setOutput] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [reverting, setReverting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    void api.reviewExternal(projectId).then(state => { if (current) setReview(state); })
      .catch(reason => { if (current) setError(errorMessage(reason)); });
    return () => { current = false; };
  }, [api, projectId, revision, active]);

  useEffect(() => {
    onBusy(Boolean(busy) || reverting);
    return () => onBusy(false);
  }, [busy, reverting, onBusy]);

  async function run(label: string, operation: () => Promise<void>) {
    setBusy(label);
    setError('');
    setOutput(null);
    try {
      await operation();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      try { setReview(await api.reviewExternal(projectId)); }
      catch (reason) { setError(errorMessage(reason)); setReview(null); }
      setBusy('');
    }
  }

  async function rollback(rollbackId: string) {
    setReverting(true);
    setError('');
    try {
      await api.rollbackExternal(projectId, rollbackId);
      const current = await api.reviewExternal(projectId);
      setReview(current);
      if (!current.active) setOutput(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setReverting(false);
    }
  }

  const inputBytes = new TextEncoder().encode(input).byteLength;
  const ready = verified && childProcessGranted === true && !busy && !reverting;
  return <section className="forge-workbench" aria-labelledby="forge-external-title">
    <h2 id="forge-external-title" tabIndex={-1}>Capacidad externa</h2>
    <p className="acp-note">Revisa el origen y la licencia de SheetJS CRC-32 1.2.0. FORJA calcula la suma de comprobación con su adaptador local, sin ejecutar el script externo. Prueba el resultado antes de decidir si lo activas en este proyecto.</p>
    <PackageReview model={catalog} locked={!!busy || reverting} />
    {error && <p role="alert" className="status-banner is-error">{error}</p>}
    {busy && <p role="status" aria-live={announce ? 'polite' : 'off'} className="status-banner is-notice">{busy}</p>}
    <div className="acp-entry" data-testid="forge-external-semaphore">
      <h3>Antes de probar CRC-32</h3>
      <ul className="forge-meta-row" aria-label="Estado de los requisitos">
        <li className="acp-badge" data-testid="forge-req-permission">
          Permiso de ejecución local ·{' '}
          {childProcessGranted === null ? 'sin consultar' : childProcessGranted ? 'concedido' : 'falta autorizarlo'}
        </li>
        <li className="acp-badge">Adaptador · {catalog.busy ? 'comprobando' : catalog.receipt?.localAdapter === 'crc' ? 'local' : 'sin confirmar'}</li>
        <li className="acp-badge">Firma · {catalog.busy ? 'comprobando' : catalog.receipt?.trust === 'verified' ? 'válida' : 'pendiente'}</li>
      </ul>
      {childProcessGranted !== true && (
        <p className="acp-note">En Permisos, elige «forja» y este proyecto. ARCONTE requiere el permiso de ejecución de procesos. El adaptador local funciona sin acceso a comandos, archivos ni red.</p>
      )}
      {onOpenPermissions && childProcessGranted !== true && (
        <div className="acp-actions">
          <button
            type="button"
            className="button"
            data-testid="forge-open-permissions-btn"
            onClick={onOpenPermissions}
          >
            Autorizar en Configuración
          </button>
        </div>
      )}
    </div>
    {review && <>
      <div className="forge-cap-head">
        <h3>{review.name} · {review.version}</h3>
        <span>{review.active ? 'Activa en este proyecto' : review.qaPassed ? 'Prueba aislada superada' : 'Pendiente de prueba aislada'}</span>
      </div>
      <dl className="forge-external-metadata">
        <dt>Acción</dt><dd>{review.action}</dd>
        <dt>Origen</dt><dd>{review.origin}</dd>
        <dt>Revisión de origen</dt><dd><code>{review.revision}</code></dd>
        <dt>Licencia</dt><dd>{review.license}</dd>
        <dt>SHA-256 del aviso de licencia</dt><dd><code>{review.licenseSha256}</code></dd>
        <dt>SHA-256 del código externo</dt><dd><code>{review.sourceSha256}</code></dd>
        <dt>SHA-256 del paquete</dt><dd><code>{review.packageSha256}</code></dd>
        <dt>Prueba funcional</dt><dd><code>{review.qaInput == null ? 'Sin entrada' : JSON.stringify(review.qaInput)} → {review.qaOutput ?? 'Sin salida'}</code></dd>
      </dl>
      <details className="forge-external-license">
        <summary>Leer el aviso y los términos de la licencia</summary>
        <pre>{review.licenseNotice}</pre>
        <pre>{review.licenseText}</pre>
      </details>
      <div className="acp-actions">
        <button type="button" className="button" disabled={!ready || review.active}
          onClick={() => void run('Comprobando el resultado de CRC-32 en este equipo…', () => api.qualifyExternal(projectId))}>Probar en aislamiento</button>
        <button type="button" className="button" disabled={!ready || !review.qaPassed || review.active}
          onClick={() => void run('Esperando aprobación…', () => api.activateExternal(projectId, review.packageSha256))}>Revisar y activar</button>
        <button type="button" className="button" disabled={reverting || !review.rollbackId}
          onClick={() => { if (review.rollbackId) void rollback(review.rollbackId); }}>Revertir incorporación</button>
        {busy && <button type="button" className="button" onClick={() => {
          void api.cancelExternal(projectId).catch(reason => setError(errorMessage(reason)));
        }}>Cancelar operación</button>}
      </div>
      {review.active && review.activationId && <>
        <label htmlFor="forge-external-text">Texto de entrada</label>
        <textarea id="forge-external-text" value={input} maxLength={8192} disabled={!!busy || reverting} aria-invalid={inputBytes > 8192}
          onChange={event => { setInput(event.target.value); setOutput(null); }} aria-describedby="forge-external-bytes" />
        <span id="forge-external-bytes" className="acp-note">{inputBytes} de 8192 bytes UTF-8{inputBytes > 8192 ? '. Acorta el texto para continuar.' : ''}</span>
        <div className="acp-actions">
          <label htmlFor="forge-external-client">Ejecutar desde</label>
          <ModelPicker id="forge-external-client" value={actor} disabled={!!busy || reverting}
            onChange={event => { setActor(event.target.value as ForgeExternalActor); setOutput(null); }}>
            {Object.entries(actors).filter(([id]) => id === 'desktop' || review.agentInvocation === true)
              .map(([id, name]) => id === 'desktop' ? <option key={id} value={id}>{name}</option> : <ModelChoice key={id} value={id}>{name}</ModelChoice>)}
          </ModelPicker>
          <button type="button" className="button" disabled={!ready || inputBytes > 8192}
            onClick={() => { if (review.activationId) {
              const activation = review.activationId;
              void run(`Ejecutando desde ${actors[actor]}…`, async () => {
                setOutput(await api.invokeExternal(projectId, activation, actor, input));
              });
            } }}>Ejecutar capacidad</button>
        </div>
        {output !== null && <output aria-label="Resultado de la capacidad externa"><code>{output}</code></output>}
      </>}
    </>}
  </section>;
}
