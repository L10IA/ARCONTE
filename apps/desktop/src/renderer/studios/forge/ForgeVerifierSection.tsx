import { useEffect, useState } from 'react';
import type { DesktopForgeActivationGateSnapshot } from '../../../desktop-api/governance.ts';
import type { ForgeActivationReviewPacket, SignedForgeAttestation } from '../../../../../../packages/contracts/src/forge-verifier.ts';
import { readPublicForgeAttestation } from '../../../../../../packages/contracts/src/forge-attestation-file.ts';
import { useLiveAnnounce } from '../../ui/use-live-announce.ts';

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : fallback;
}

export function ForgeVerifierSection({ active, onImported }: { active: boolean; onImported?: () => void }) {
  const api = typeof window === 'undefined' ? undefined : window.arconte?.forgeVerifier;
  const announce = useLiveAnnounce();
  const [snapshot, setSnapshot] = useState<DesktopForgeActivationGateSnapshot | null>(null);
  const [attestationId, setAttestationId] = useState('');
  const [preview, setPreview] = useState<SignedForgeAttestation | null>(null);
  const [review, setReview] = useState<ForgeActivationReviewPacket | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!active || !api) return;
    let cancelled = false;
    void api.getSnapshot().then(value => { if (!cancelled) setSnapshot(value); }).catch(reason => { if (!cancelled) setError(errorMessage(reason, 'No se pudo cargar el verificador.')); });
    return () => { cancelled = true; };
  }, [active, api]);
  const selected = snapshot?.attestations.find(item => item.payload.attestationId === attestationId);
  const payload = (preview ?? selected)?.payload;
  const local = payload?.acquisitionId.startsWith('local-wasm-v1:');
  const isolated = local || (payload && /^(catalog|isolated-json):/.test(payload.acquisitionId));
  const unavailable = !active || !api || busy || !snapshot?.trustedKeyIds.length;
  const canApprove = !unavailable && !!review?.approvalReady && !review.activationReady;
  const select = (id: string) => {
    setAttestationId(id); setPreview(null); setReview(null);
    setConfirmed(false); setNote(''); setNotice(''); setError('');
  };
  const inspect = async (file: File) => {
    if (busy || !active) return;
    select('');
    setBusy(true);
    try { setPreview(await readPublicForgeAttestation(file)); }
    catch (reason) { setError(errorMessage(reason, 'No se pudo leer la atestación pública.')); }
    finally { setBusy(false); }
  };
  const importAttestation = async () => {
    if (!api || !preview || unavailable) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const stored = await api.recordAttestation({ attestation: preview });
      setSnapshot(await api.getSnapshot());
      select(stored.payload.attestationId);
      onImported?.();
      setNotice('Firma verificada y registrada. La importación no aprueba, activa ni ejecuta el paquete.');
    } catch (reason) { setError(errorMessage(reason, 'No se pudo verificar la firma.')); }
    finally { setBusy(false); }
  };
  const reviewProposal = async () => {
    if (!api || !selected || unavailable || isolated) return;
    setBusy(true); setError(''); setNotice(''); setConfirmed(false); setReview(null);
    try {
      const packet = await api.buildReviewPacket({ acquisitionId: selected.payload.acquisitionId, attestationId });
      if (packet.attestation?.payloadSha256 !== selected.payloadSha256) throw new Error('Cambió la firma. Vuelve a abrir el verificador.');
      setReview(packet);
    } catch (reason) { setError(errorMessage(reason, 'No se pudo revisar la propuesta.')); }
    finally { setBusy(false); }
  };
  const approve = async () => {
    if (!api || !canApprove || !selected || !confirmed || isolated) return;
    setError(''); setNotice('');
    const cleanNote = note.replace(/[\0\r\n]+/g, ' ').trim();
    setBusy(true);
    try {
      await api.recordHumanApproval({ attestationId, approvedBy: 'Usuario local', rollbackPlanConfirmed: confirmed, ...(cleanNote ? { note: cleanNote } : {}) });
      setConfirmed(false);
      setNote('');
      setReview(null);
      setSnapshot(await api.getSnapshot());
      setNotice('Aprobación registrada como Usuario local. Revisa la propuesta de nuevo para habilitar su activación.');
    } catch (reason) { setError(errorMessage(reason, 'No se pudo registrar la aprobación.')); }
    finally { setBusy(false); }
  };
  const activate = async () => {
    if (!api || unavailable || !selected || isolated || !review?.activationReady ||
        review.approval?.attestationPayloadSha256 !== selected.payloadSha256) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await api.verifyAndActivate({ acquisitionId: selected.payload.acquisitionId, attestationId, approvalId: review.approval.approvalId });
      select('');
      setSnapshot(await api.getSnapshot());
      setNotice('Versión verificada y activada. La herramienta no se ha ejecutado.');
    } catch (reason) { setReview(null); setError(errorMessage(reason, 'No se pudo activar la versión.')); }
    finally { setBusy(false); }
  };
  return <details id="forge-signatures" className="forge-workbench forge-advanced" data-testid="forge-verifier-section">
    <summary>Verificación independiente y aprobación</summary>
    <p id="forge-verifier-help" className="acp-note">Elige la atestación pública firmada en formato JSON, de hasta 256 KiB. Puedes revisar los permisos en local antes de importarla. Conserva la clave privada fuera de ARCONTE.</p>
    <label htmlFor="forge-verifier-file">Archivo de atestación</label>
    <input id="forge-verifier-file" type="file" accept=".json,application/json" aria-describedby="forge-verifier-help" disabled={busy || !active}
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void inspect(file);
      }} />
    {error && <p role="alert" className="status-banner is-error">{error}</p>}
    {notice && <p role="status" aria-live={announce ? 'polite' : 'off'} className="status-banner is-notice">{notice}</p>}
    {!api && <p>Servicio de verificación no disponible.</p>}
    {snapshot && snapshot.trustedKeyIds.length === 0 && <p className="status-banner is-notice">Faltan claves públicas de confianza en esta instalación. La verificación y la activación de estas propuestas están bloqueadas.</p>}
    {snapshot && snapshot.trustedKeyIds.length > 0 && !snapshot.attestations.length && <p className="acp-note">Aún no hay verificaciones firmadas para aprobar.</p>}
    <h3>Atestaciones ({snapshot?.attestations.length ?? 0})</h3>
    <ul>{snapshot?.attestations.map(item => <li key={item.payload.attestationId}>{item.payload.attestationId} · {item.payload.capabilityId}@{item.payload.version} · SHA-256 {item.payload.packageSha256.slice(0, 12)}</li>)}</ul>
    <h3>Aprobaciones ({snapshot?.approvals.length ?? 0})</h3>
    <ul>{snapshot?.approvals.map(item => <li key={item.approvalId}>{item.approvalId} · {item.approvedBy} · SHA-256 {item.packageSha256.slice(0, 12)}</li>)}</ul>
    <h3>Activaciones ({snapshot?.activations.length ?? 0})</h3>
    <ul>{snapshot?.activations.map(item => <li key={item.activationId}>{item.capabilityId}@{item.version} · {item.approvedBy} · SHA-256 {item.packageSha256.slice(0, 12)}</li>)}</ul>
    <label htmlFor="forge-verifier-attestation">Atestación firmada</label>
    <select id="forge-verifier-attestation" required value={attestationId} disabled={busy || !snapshot?.attestations.length}
      onChange={event => select(event.target.value)}>
      <option value="">Selecciona la versión verificada</option>
      {snapshot?.attestations.map(({ payload }) => <option key={payload.attestationId} value={payload.attestationId}>
        {payload.capabilityId} · {payload.version} · {payload.packageSha256.slice(0, 12)} · {payload.attestationId}
      </option>)}
    </select>
    {payload && <section aria-label="Revisión de permisos" style={{ overflowWrap: 'anywhere' }}>
      <h3>{preview ? 'Vista previa local · firma sin verificar' : 'Atestación registrada'}</h3>
      <p>{payload.capabilityId} · versión {payload.version} · verificador {payload.verifierId} · clave {payload.keyId}</p>
      <p>Vigencia de {payload.issuedAt} a {payload.expiresAt}</p>
      <p>SHA-256 del paquete <code>{payload.packageSha256}</code></p>
      {local && <p>SHA-256 del adaptador local <code>{payload.fileSha256s['adapter.wasm'] || 'Sin declarar'}</code></p>}
      <h4>Permisos declarados</h4>
      <dl>
        <dt>Archivos</dt><dd>{payload.effectivePermissions.files.join(' · ') || 'Ninguno'}</dd>
        <dt>Procesos</dt><dd>{payload.effectivePermissions.processes.join(' · ') || 'Ninguno'}</dd>
        <dt>Red</dt><dd>{payload.effectivePermissions.network.join(' · ') || 'Sin acceso'}</dd>
        <dt>Cuentas</dt><dd>{payload.effectivePermissions.accounts.join(' · ') || 'Ninguna'}</dd>
      </dl>
      <p>Sin elevación de privilegios ni control de energía.</p>
      {preview && <>
        <button type="button" className="button" disabled={unavailable} onClick={() => void importAttestation()}>Verificar e importar firma</button>
        <button type="button" className="button" disabled={busy} onClick={() => select('')}>Descartar vista previa</button>
      </>}
    </section>}
    {isolated && selected && <p className="acp-note">{local
      ? 'El adaptador solo recibe los datos que autorices. FORJA comprueba por separado los permisos del proyecto antes de cada operación.'
      : 'Esta atestación no incluye el adaptador local. Si el paquete es compatible, guarda una solicitud nueva para verificar ambas huellas.'}</p>}
    {selected && !isolated && <button type="button" className="button" disabled={unavailable} onClick={() => void reviewProposal()}>Revisar propuesta sin ejecutar</button>}
    {review && <div style={{ overflowWrap: 'anywhere' }}>
      <p>Licencia {review.licensing.spdxExpression} · prueba {review.qaSummary.runId}</p>
      <p>Cómo desactivar la versión · {review.disableStrategy}</p>
      <p>Plan de reversión · {review.rollbackStrategy}</p>
      {review.blockingReasons.map((reason, index) => <p key={index} className="acp-note">{reason}</p>)}
    </div>}
    {selected && !isolated && <><h3>Aprobación humana explícita</h3>
    <p className="acp-note">La ventana de confirmación registra la aprobación como Usuario local. La activación requiere una acción posterior.</p>
    <label htmlFor="forge-verifier-confirm"><input id="forge-verifier-confirm" type="checkbox" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={!canApprove} /> Confirmo el plan de reversión</label>
    <label htmlFor="forge-verifier-note">Nota opcional</label>
    <input id="forge-verifier-note" type="text" maxLength={1000} value={note} onChange={event => setNote(event.target.value)} disabled={!canApprove} />
    <button type="button" className="button" disabled={!canApprove || !confirmed} onClick={() => void approve()}>Registrar aprobación</button>
    {review?.activationReady && <button type="button" className="button" disabled={unavailable} onClick={() => void activate()}>Verificar y activar esta versión</button>}
    </>}
  </details>;
}
