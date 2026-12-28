import { ModelChoice, ModelPicker } from '../../ui/model-identity.tsx';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useForgeProjectState } from '../forge/use-forge-project-state.ts';
import type { ApiConnection } from '../../../../../../packages/contracts/src/api-workers.ts';
import {
  apiImageAspectRatios,
  apiImageProtocols,
  apiImageSizes,
  type ApiImageAspectRatio,
  type ApiImageProtocol,
  type ApiImageSize,
  type GenerateApiImageResult,
} from '../../../../../../packages/contracts/src/visual-studio.ts';

const PROTOCOL_LABELS: Record<ApiImageProtocol, string> = {
  auto: 'Automático según proveedor',
  'openrouter-chat': 'OpenRouter (chat multimodal)',
  'openai-images': 'Compatible OpenAI (/images/generations)',
};

export interface ApiImageGeneratorSectionProps {
  projectId: string;
  active: boolean;
  busy: boolean;
  runAction: (work: () => Promise<void>, successMessage?: string) => void;
  onGenerated: (result: GenerateApiImageResult) => void;
}

export function ApiImageGeneratorSection({
  projectId,
  active,
  busy,
  runAction,
  onGenerated,
}: ApiImageGeneratorSectionProps) {
  const [connections, setConnections] = useState<ApiConnection[]>([]);
  const [loadingConns, setLoadingConns] = useState(false);
  const [connError, setConnError] = useState('');
  const [connectionId, setConnectionId] = useForgeProjectState(projectId, '');
  const [modelId, setModel] = useForgeProjectState(projectId, '');
  const [protocol, setProtocol] = useForgeProjectState<ApiImageProtocol>(projectId, 'auto');
  const [aspectRatio, setAspectRatio] = useForgeProjectState<ApiImageAspectRatio>(projectId, '1:1');
  const [size, setSize] = useForgeProjectState<ApiImageSize>(projectId, '1024x1024');
  const [relativePath, setRelativePath] = useForgeProjectState(projectId, '');
  const [prompt, setPrompt] = useForgeProjectState(projectId, '');
  const [lastResult, setLastResult] = useForgeProjectState<GenerateApiImageResult | null>(projectId, null, 'latest');
  const [approved, setApproved] = useState('');
  const connectionRequest = useRef(0);

  const loadConnections = useCallback(async () => {
    const request = ++connectionRequest.current;
    setApproved('');
    setLoadingConns(true);
    setConnError('');
    try {
      const snap = await window.arconte.apiConnections.getSnapshot();
      if (request !== connectionRequest.current) return;
      const usable = snap.connections.filter(
        c => c.enabledModels.length > 0 && (c.hasKey || !c.dataLeavesDevice),
      );
      setConnections(usable);
    } catch (err) {
      if (request !== connectionRequest.current) return;
      setConnError(
        err instanceof Error ? err.message : 'No se pudieron consultar las conexiones por API.',
      );
    } finally {
      if (request === connectionRequest.current) setLoadingConns(false);
    }
  }, []);

  useEffect(() => {
    if (active) void loadConnections();
    return () => { connectionRequest.current++; };
  }, [active, loadConnections]);

  const selectedConnection = connectionId ? connections.find(c => c.id === connectionId) : connections[0];
  const model = modelId || selectedConnection?.enabledModels[0] || '';
  const modelAvailable = !!selectedConnection?.enabledModels.includes(model);

  // Un cambio de orden del catálogo no debe redirigir un borrador a otro proveedor.
  useEffect(() => {
    if (!active || !projectId || !selectedConnection || loadingConns || connError) return;
    if (!connectionId) setConnectionId(selectedConnection.id);
    if (!modelId && model) setModel(model);
  }, [active, projectId, selectedConnection, loadingConns, connError, connectionId, modelId, model, setConnectionId, setModel]);

  const effectiveProtocol = useMemo(() => {
    if (protocol !== 'auto') return protocol;
    if (!selectedConnection) return 'openai-images';
    return selectedConnection.preset === 'openrouter' ||
      selectedConnection.host === 'openrouter.ai' ||
      selectedConnection.host.endsWith('.openrouter.ai')
      ? 'openrouter-chat'
      : 'openai-images';
  }, [protocol, selectedConnection]);

  // La autorización vale para un solo envío y nunca forma parte del borrador recuperable.
  const consent = JSON.stringify([projectId, selectedConnection?.id, selectedConnection?.baseUrl,
    selectedConnection?.updatedAt, model, protocol, size, aspectRatio, relativePath, prompt]);
  useEffect(() => { setApproved(''); }, [consent, active]);
  const ackBilling = active && approved === consent;
  const blocked = !active || !projectId || busy || loadingConns || !!connError || !modelAvailable || !prompt.trim();
  const canSubmit = !blocked && !!selectedConnection && (!selectedConnection.dataLeavesDevice || ackBilling);

  const handleConnectionChange = (nextId: string) => {
    setConnectionId(nextId);
    setModel('');
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || !selectedConnection) return;
    setApproved('');
    runAction(async () => {
      const result = await window.arconte.visualStudio.generateImageViaApi({
        projectId,
        connectionId: selectedConnection.id,
        model: model.trim(),
        prompt: prompt.trim(),
        protocol,
        ...(effectiveProtocol === 'openrouter-chat' ? { aspectRatio } : { size }),
        ...(relativePath.trim() ? { relativePath: relativePath.trim() } : {}),
        ...(selectedConnection.dataLeavesDevice ? { acknowledgeExternalBilling: ackBilling } : {}),
      });
      if (result.asset.projectId !== projectId) throw new Error('La imagen no corresponde al proyecto seleccionado.');
      setLastResult(result);
      onGenerated(result);
    }, 'Imagen generada y registrada en Estudio Visual.');
  };

  return (
    <form onSubmit={handleSubmit} className="acp-entry" data-testid="vs-api-image-generator">
      <div className="acp-section-heading">
        <h3>Generación por API del usuario (Nano Banana, GPT Image y compatibles)</h3>
        <button
          type="button"
          className="button"
          disabled={busy || loadingConns}
          data-testid="vs-api-refresh-btn"
          onClick={() => void loadConnections()}
        >
          {loadingConns ? 'Cargando…' : 'Recargar conexiones'}
        </button>
      </div>
      <p className="acp-note">
        Reutiliza tus conexiones configuradas (por ejemplo OpenRouter o endpoints compatibles). ARCONTE nunca incluye llaves ni realiza cargos sin tu confirmación explícita.
      </p>

      {connError && (
        <div className="status-banner is-error" role="alert">
          {connError}
        </div>
      )}

      {connections.length === 0 ? (
        <p className="acp-note" data-testid="vs-api-empty-notice">
          No hay conexiones listas con modelos habilitados. Añade tu propia API key y habilita un modelo de imagen en{' '}
          <strong>Configuración → Integraciones → Conexiones por API</strong>.
        </p>
      ) : (
        <>
          <div className="forge-form-grid" style={{ marginTop: 8 }}>
            <div className="acp-field">
              <label htmlFor="vs-api-conn">Conexión API</label>
              <select
                id="vs-api-conn"
                data-testid="vs-api-conn-select"
                value={selectedConnection?.id ?? ''}
                disabled={busy || loadingConns}
                onChange={e => handleConnectionChange(e.target.value)}
              >
                {!selectedConnection && <option value="" disabled>Elige una conexión disponible</option>}
                {connections.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.label} ({c.host})
                  </option>
                ))}
              </select>
            </div>

            <div className="acp-field">
              <label htmlFor="vs-api-model">Modelo habilitado</label>
              <ModelPicker
                id="vs-api-model"
                data-testid="vs-api-model-select"
                value={modelAvailable ? model : ''}
                disabled={busy || loadingConns || !selectedConnection}
                onChange={e => setModel(e.target.value)}
              >
                {!modelAvailable && <option value="" disabled>Elige un modelo disponible</option>}
                {(selectedConnection?.enabledModels ?? []).map(m => (
                  <ModelChoice key={m} value={m}>
                    {m}
                  </ModelChoice>
                ))}
              </ModelPicker>
            </div>

            <div className="acp-field">
              <label htmlFor="vs-api-protocol">Protocolo</label>
              <select
                id="vs-api-protocol"
                data-testid="vs-api-protocol-select"
                value={protocol}
                disabled={busy}
                onChange={e => setProtocol(e.target.value as ApiImageProtocol)}
              >
                {apiImageProtocols.map(p => (
                  <option key={p} value={p}>
                    {PROTOCOL_LABELS[p]}
                  </option>
                ))}
              </select>
            </div>

            {effectiveProtocol === 'openrouter-chat' ? (
              <div className="acp-field">
                <label htmlFor="vs-api-aspect">Relación de aspecto</label>
                <select
                  id="vs-api-aspect"
                  data-testid="vs-api-aspect-select"
                  value={aspectRatio}
                  disabled={busy}
                  onChange={e => setAspectRatio(e.target.value as ApiImageAspectRatio)}
                >
                  {apiImageAspectRatios.map(r => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="acp-field">
                <label htmlFor="vs-api-size">Tamaño</label>
                <select
                  id="vs-api-size"
                  data-testid="vs-api-size-select"
                  value={size}
                  disabled={busy}
                  onChange={e => setSize(e.target.value as ApiImageSize)}
                >
                  {apiImageSizes.map(s => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="acp-field">
              <label htmlFor="vs-api-path">Ruta relativa en el proyecto (opcional)</label>
              <input
                id="vs-api-path"
                data-testid="vs-api-path-input"
                placeholder="assets/generated/portada.png"
                value={relativePath}
                disabled={busy}
                onChange={e => setRelativePath(e.target.value)}
              />
            </div>
          </div>

          <div className="acp-field" style={{ marginTop: 8 }}>
            <label htmlFor="vs-api-prompt">Descripción de la imagen (prompt)</label>
            <textarea
              id="vs-api-prompt"
              data-testid="vs-api-prompt-input"
              rows={2}
              maxLength={4000}
              required
              disabled={busy}
              placeholder="Describe la imagen que quieres generar…"
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
            />
          </div>

          {selectedConnection && !selectedConnection.dataLeavesDevice && (
            <p className="acp-badge" style={{ width: 'fit-content', marginTop: 8 }} data-testid="vs-api-local-badge">
              Los datos no salen del equipo ({selectedConnection.host})
            </p>
          )}

          {selectedConnection?.dataLeavesDevice && (
            <div className="status-banner" style={{ marginTop: 8 }} data-testid="vs-api-billing-notice">
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={ackBilling}
                  disabled={blocked}
                  data-testid="vs-api-billing-checkbox"
                  onChange={e => setApproved(e.target.checked ? consent : '')}
                />
                <span>
                  Confirmo enviar el prompt a <strong>{selectedConnection.host}</strong> usando mi propia API key (esta llamada puede facturarse en mi cuenta).
                </span>
              </label>
            </div>
          )}

          <div className="acp-actions" style={{ marginTop: 8 }}>
            <button
              type="submit"
              className="button primary"
              data-testid="vs-api-generate-btn"
              disabled={!canSubmit}
            >
              Generar y registrar imagen
            </button>
          </div>

          {lastResult && (
            <p className="acp-note" style={{ marginTop: 8 }} data-testid="vs-api-last-result">
              Guardada en <strong>{lastResult.relativePath}</strong> · {lastResult.asset.format.toUpperCase()} ({lastResult.asset.width}×{lastResult.asset.height}) · SHA-256{' '}
              <span className="forge-meta-mono">{lastResult.version.sha256.slice(0, 12)}</span>
            </p>
          )}
        </>
      )}
    </form>
  );
}
