import { useCallback, useEffect, useRef, useState } from 'react';
import type { ForgePreparation, ForgePreparationReceipt } from '../../../../../../packages/contracts/src/forge.ts';
import { useLiveAnnounce } from '../../ui/use-live-announce.ts';

export type PrepareAdapter = (id: string, version: string) => void;

function openVerifier() {
  const verifier = document.getElementById('forge-signatures');
  if (verifier instanceof HTMLDetailsElement) {
    verifier.open = true;
    verifier.querySelector<HTMLInputElement>('#forge-verifier-file')?.focus();
  }
}

export function usePackageReview(projectId: string, catalog: boolean, active: boolean, revision: number) {
  const [state, setState] = useState<{ project: string; receipt?: ForgePreparationReceipt; message?: string; error?: string }>();
  const [busy, setBusy] = useState(false);
  const operation = useRef(0);
  const currentProject = useRef(projectId);
  currentProject.current = projectId;
  const current = state?.project === projectId ? state : undefined;
  const receiptId = current?.receipt?.receiptId;

  useEffect(() => {
    operation.current++;
    setState(undefined);
    setBusy(false);
    return () => { operation.current++; };
  }, [projectId]);

  const prepare = useCallback(async (input: ForgePreparation, focus = false) => {
    if (!projectId || projectId !== input.projectId) return;
    const serial = ++operation.current;
    setBusy(true);
    const isCurrent = () => operation.current === serial && currentProject.current === projectId;
    try {
      const receipt = await window.arconte.forge.preparePackage(input);
      if (!isCurrent()) return;
      if (receipt) {
        const message = receipt.savedName
          ? (input.action === 'export' ? 'Solicitud guardada en el proyecto · ' : 'Paquete creado sin ejecutar · ') + receipt.savedName
          : undefined;
        setState({ project: projectId, receipt, message });
        if (focus) requestAnimationFrame(() => {
          if (isCurrent()) document.getElementById('forge-review-' + receipt.target)?.focus();
        });
      }
      return receipt;
    } catch (reason) {
      const message = reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?(?:\[forge:[\w-]+\] )?/, '') : 'No se pudo preparar la revisión.';
      if (isCurrent()) {
        setState({ project: projectId, error: message });
        if (focus) requestAnimationFrame(() => {
          if (isCurrent()) document.getElementById('forge-review-error-' + (catalog ? 'catalog' : 'isolated-json'))?.focus();
        });
      }
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }, [projectId, catalog]);

  useEffect(() => {
    if (!active || !projectId) return;
    if (catalog) void prepare({ projectId, action: 'catalog' });
    else if (receiptId) void prepare({ projectId, action: 'refresh', receiptId });
    // Solo al volver o importar la firma. No sustituir una selección recién hecha.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, active, catalog, revision, prepare]);

  return { ...current, prepare, projectId, catalog, busy };
}

export function PackageReview({ model, locked = false }: { model: ReturnType<typeof usePackageReview>; locked?: boolean }) {
  const { receipt, projectId, prepare, catalog, busy, message, error } = model;
  const announce = useLiveAnnounce();
  const target = catalog ? 'catalog' : 'isolated-json';
  const disabled = busy || locked || !projectId;
  const supported = receipt?.localAdapter === (catalog ? 'crc' : 'csv');
  return <div className="forge-package-review" data-testid={'forge-review-' + target}>
    {!catalog && <div className="acp-actions">
      <button type="button" className="button" disabled={disabled}
        onClick={() => void prepare({ projectId, action: 'inspect' }, true)}>Revisar paquete existente</button>
      <button type="button" className="button" disabled={disabled}
        onClick={() => void prepare({ projectId, action: 'csv', id: 'csv-json', version: '1.0.0' }, true)}>Crear ejemplo CSV a JSON</button>
    </div>}
    {error && <p className="status-banner is-error" role="alert" tabIndex={-1} id={'forge-review-error-' + target}>{error}</p>}
    {catalog && error && <button type="button" className="button" disabled={disabled}
      onClick={() => void prepare({ projectId, action: 'catalog' })}>Volver a revisar el catálogo</button>}
    <div role="status" aria-live={announce ? 'polite' : 'off'} aria-atomic="true">
      {busy ? 'Preparando la revisión…' : message}
    </div>
    {receipt && <div className="forge-proof">
      <h3 tabIndex={-1} id={'forge-review-' + target}>{receipt.id} · {receipt.version}</h3>
      <p data-testid={'forge-runtime-' + target}>
        {supported
          ? <><strong>Compatible con la ejecución local.</strong> FORJA usará su adaptador WebAssembly para {catalog ? 'calcular CRC-32' : 'convertir CSV a JSON'}.</>
          : <><strong>Solo revisión.</strong> Esta versión no coincide con un adaptador local de FORJA. Puedes guardar la solicitud, pero la firma por sí sola no habilita la ejecución. {catalog ? 'Comprueba que tienes la versión compatible del catálogo.' : 'Para probar una tabla, elige «Crear ejemplo CSV a JSON».'}</>}
      </p>
      <p className="acp-note">SHA-256 del paquete <code>{receipt.sha256}</code></p>
      <p>{receipt.trust === 'verified' ? 'Firma válida para esta versión y estos permisos.'
        : !supported ? 'Puedes conservar la ficha y el paquete para su revisión independiente.'
        : receipt.trust === 'no-key' ? 'Esta instalación aún no tiene una clave pública de confianza. Puedes preparar la solicitud. La ejecución sigue bloqueada.'
        : 'Falta una firma vigente que coincida con el paquete y sus permisos. Importa la atestación del verificador.'}</p>
      {receipt.keyIds.length > 0 && <p className="acp-note">Claves de confianza · {receipt.keyIds.join(', ')}</p>}
      <details>
        <summary>Qué incluye la solicitud de verificación</summary>
        <p>La solicitud contiene el identificador, la versión, las huellas y los permisos declarados. {supported && 'Incluye las huellas del paquete y del adaptador WebAssembly. '}Excluye el código y los archivos de entrada.</p>
        <p>En este equipo solo se usan adaptadores integrados que coincidan con la huella exacta del paquete. Reciben los datos de entrada sin acceso a la red, a comandos ni a otros archivos. FORJA no ejecuta los scripts del paquete.</p>
        {receipt.sources.length > 0 && <><p>Revisa estas URL antes de compartirlas. FORJA no descarga recursos externos durante la prueba local.</p>
          <ul>{receipt.sources.map(source => <li key={source.url}>{source.url} · SHA-256 <code>{source.sha256}</code></li>)}</ul></>}
        <p>La persona que verifica necesita la solicitud, {catalog ? 'la versión exacta del catálogo' : 'el paquete original por separado'} y evidencia de las pruebas. La firma se realiza fuera de ARCONTE.</p>
      </details>
      <div className="acp-actions">
        <button type="button" className="button" disabled={disabled} onClick={() => void prepare({ projectId, action: 'export', receiptId: receipt.receiptId })}>Guardar solicitud de verificación</button>
        <button type="button" className="button" disabled={disabled} onClick={openVerifier}>Importar atestación</button>
      </div>
    </div>}
  </div>;
}
