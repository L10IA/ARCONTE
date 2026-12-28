import { ModelLabel } from '../../ui/model-identity.tsx';
import type { FormEvent } from 'react';
import { useForgeProjectState } from '../forge/use-forge-project-state.ts';
import type {
  DelegatedImageGenerationStatus,
  GenerateCodexImageResult,
} from '../../../../../../packages/contracts/src/visual-studio.ts';

export interface CodexImageGeneratorSectionProps {
  projectId: string;
  busy: boolean;
  delegatedStatus: DelegatedImageGenerationStatus | null;
  runAction: (work: () => Promise<void>, successMessage?: string) => void;
  onGenerated: (result: GenerateCodexImageResult) => void;
}

export function CodexImageGeneratorSection({
  projectId,
  busy,
  delegatedStatus,
  runAction,
  onGenerated,
}: CodexImageGeneratorSectionProps) {
  const [prompt, setPrompt] = useForgeProjectState(projectId, '');
  const [model, setModel] = useForgeProjectState(projectId, '');
  const [relativePath, setRelativePath] = useForgeProjectState(projectId, '');
  const [notes, setNotes] = useForgeProjectState(projectId, '');
  const [lastResult, setLastResult] = useForgeProjectState<GenerateCodexImageResult | null>(projectId, null, 'latest');

  const codexReady = delegatedStatus?.status === 'available-via-codex-desktop';

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!projectId || !codexReady || !prompt.trim()) return;
    runAction(async () => {
      const result = await window.arconte.visualStudio.generateImageViaCodex({
        projectId,
        prompt: prompt.trim(),
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(relativePath.trim() ? { relativePath: relativePath.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      if (result.asset.projectId !== projectId) throw new Error('La imagen no corresponde al proyecto seleccionado.');
      setLastResult(result);
      onGenerated(result);
    }, 'Imagen generada con tu suscripción de Codex (sin API facturada) y registrada en Estudio Visual.');
  };

  return (
    <form onSubmit={handleSubmit} className="acp-entry" data-testid="vs-codex-image-generator">
      <div className="acp-section-heading">
        <h3>Generación con GPT vía Codex (sin API)</h3>
        <span className="acp-badge" data-testid="vs-codex-image-badge">
          Suscripción Codex · Sin API facturada
        </span>
      </div>
      <p className="acp-note">
        Usa tu suscripción de Codex en modo efímero de solo lectura (sin cargos a API keys).{' '}
        {!codexReady &&
          'Conecta o autentica Codex CLI en este equipo para habilitar la generación sin API.'}
      </p>

      <div className="forge-form-grid" style={{ marginTop: 8 }}>
        <div className="acp-field">
          <label htmlFor="vs-codex-model"><ModelLabel id={model || 'codex'}>Modelo Codex (opcional)</ModelLabel></label>
          <input
            id="vs-codex-model"
            data-testid="vs-codex-model-input"
            placeholder="Predeterminado de tu cuenta (ej. gpt-6.2-astra)"
            value={model}
            disabled={busy || !codexReady}
            onChange={e => setModel(e.target.value)}
          />
        </div>

        <div className="acp-field">
          <label htmlFor="vs-codex-path">Ruta relativa en el proyecto (opcional)</label>
          <input
            id="vs-codex-path"
            data-testid="vs-codex-path-input"
            placeholder="assets/generated/codex-portada.png"
            value={relativePath}
            disabled={busy || !codexReady}
            onChange={e => setRelativePath(e.target.value)}
          />
        </div>

        <div className="acp-field">
          <label htmlFor="vs-codex-notes">Notas (opcional)</label>
          <input
            id="vs-codex-notes"
            data-testid="vs-codex-notes-input"
            placeholder="Uso o contexto de la imagen"
            value={notes}
            disabled={busy || !codexReady}
            onChange={e => setNotes(e.target.value)}
          />
        </div>
      </div>

      <div className="acp-field" style={{ marginTop: 8 }}>
        <label htmlFor="vs-codex-prompt">Descripción de la imagen (prompt)</label>
        <textarea
          id="vs-codex-prompt"
          data-testid="vs-codex-prompt-input"
          rows={2}
          maxLength={4000}
          required
          disabled={busy || !codexReady}
          placeholder="Describe la imagen que quieres generar con tu suscripción de Codex…"
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
        />
      </div>

      <div className="acp-actions" style={{ marginTop: 8 }}>
        <button
          type="submit"
          className="button primary"
          data-testid="vs-codex-generate-btn"
          disabled={busy || !projectId || !codexReady || !prompt.trim()}
        >
          Generar imagen con Codex (sin API)
        </button>
      </div>

      {lastResult && (
        <p className="acp-note" style={{ marginTop: 8 }} data-testid="vs-codex-last-result">
          Guardada en <strong>{lastResult.relativePath}</strong> · {lastResult.asset.format.toUpperCase()} ({lastResult.asset.width}×{lastResult.asset.height}) · Modelo{' '}
          <ModelLabel id={lastResult.model || 'codex'}>{lastResult.model}</ModelLabel> · SHA-256 <span className="forge-meta-mono">{lastResult.version.sha256.slice(0, 12)}</span>
        </p>
      )}
    </form>
  );
}
