import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type {
  LienzoConnectorAuthMode,
  LienzoConnectorKind,
  LienzoConnectorPublicMeta,
  LienzoDocument,
  LienzoHiggsfieldJob,
  LienzoHiggsfieldPollResult,
} from '../../../../packages/contracts/src/lienzo.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';
import { clampElevenLabsSfxDuration, elevenLabsCostLabel, HIGGSFIELD_COST_LABEL } from './lienzo-ui-helpers.ts';

interface ConnectorSpec {
  id: LienzoConnectorKind;
  name: string;
  role: string;
  defaultAuthMode: LienzoConnectorAuthMode;
  authModes: LienzoConnectorAuthMode[];
  credential: string;
}

const videoStates: Record<LienzoHiggsfieldJob['status'], string> = {
  queued: 'En cola', running: 'Generando video', completed: 'Video generado', failed: 'No se pudo generar el video',
};

const CONNECTORS_SPEC: ConnectorSpec[] = [
  {
    id: 'elevenlabs',
    name: 'ElevenLabs',
    role: 'Añade locución, subtítulos sincronizados o efectos de sonido al documento.',
    defaultAuthMode: 'api-key',
    authModes: ['api-key'],
    credential: 'Llave de API de ElevenLabs',
  },
  {
    id: 'higgsfield',
    name: 'Higgsfield',
    role: 'Genera un video a partir de una descripción y consulta su avance.',
    defaultAuthMode: 'api-key',
    authModes: ['api-key'],
    credential: 'Llave de API de Higgsfield',
  },
  {
    id: 'figma',
    name: 'Figma',
    role: 'Importa un marco de Figma como PNG o SVG.',
    defaultAuthMode: 'pat',
    authModes: ['pat', 'oauth-pkce'],
    credential: 'Token de Figma',
  },
  {
    id: 'canva',
    name: 'Canva',
    role: 'Importa un diseño de Canva en el documento abierto.',
    defaultAuthMode: 'oauth-pkce',
    authModes: ['oauth-pkce'],
    credential: 'Token OAuth de Canva',
  },
];

export interface LienzoConnectorsDrawerProps {
  doc: LienzoDocument | null;
  busy: boolean;
  onOpenBlender: () => void;
  onDocumentUpdated: (doc: LienzoDocument, notice: string) => void;
  onError: (message: string) => void;
}

export function LienzoConnectorsDrawer({
  doc,
  busy,
  onOpenBlender,
  onDocumentUpdated,
  onError,
}: LienzoConnectorsDrawerProps) {
  const api = window.arconte.lienzo;
  const [connectors, setConnectors] = useState<LienzoConnectorPublicMeta[]>([]);
  const [editing, setEditing] = useState<LienzoConnectorKind | null>(null);
  const [secretInput, setSecretInput] = useState('');
  const [authMode, setAuthMode] = useState<LienzoConnectorAuthMode>('api-key');
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<LienzoConnectorKind | null>(null);
  const submitting = useRef(false);

  // Quick action states
  const [activeAction, setActiveAction] = useState<'elevenlabs' | 'higgsfield' | 'figma' | 'canva' | null>(null);
  const [elevenMode, setElevenMode] = useState<'speech' | 'sfx'>('speech');
  const [voiceId, setVoiceId] = useState('EXAVITQu4vr4xnSDxMaL');
  const [speechText, setSpeechText] = useState('');
  const [sfxDurationSec, setSfxDurationSec] = useState('3');
  const [spendConfirmed, setSpendConfirmed] = useState(false);
  const [higgsPrompt, setHiggsPrompt] = useState('');
  const [higgsConfirmed, setHiggsConfirmed] = useState(false);
  const [higgsJob, setHiggsJob] = useState<LienzoHiggsfieldJob | null>(null);
  const [higgsPoll, setHiggsPoll] = useState<LienzoHiggsfieldPollResult | null>(null);
  const [oauthClientId, setOauthClientId] = useState('');
  const [figmaFileKey, setFigmaFileKey] = useState('');
  const [figmaNodeId, setFigmaNodeId] = useState('');
  const [figmaFormat, setFigmaFormat] = useState<'png' | 'svg'>('png');
  const [canvaDesignId, setCanvaDesignId] = useState('');

  async function refresh() {
    try {
      const list = await api.listConnectors();
      setConnectors(list);
    } catch (err) {
      onError(stripIpcErrorPrefix(err, 'No se pudieron consultar los conectores.'));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  function resetAuthorization() {
    setSpendConfirmed(false);
    setHiggsConfirmed(false);
    setPendingDelete(null);
    setSecretInput('');
    setOauthClientId('');
    setEditing(null);
    setActiveAction(null);
  }

  // El permiso y los textos pertenecen al documento abierto. Una consulta de
  // estado de Higgsfield sigue disponible sin volver a encargar el video.
  useLayoutEffect(() => {
    resetAuthorization();
    setSpeechText('');
    setHiggsPrompt('');
    setFigmaFileKey('');
    setFigmaNodeId('');
    setCanvaDesignId('');
  }, [doc?.projectId, doc?.id]);

  const metaByProvider = new Map(connectors.map(c => [c.provider, c]));
  // La misma estimación que se muestra junto a la casilla viaja en el consentimiento.
  const elevenCostLabel = elevenLabsCostLabel(elevenMode, speechText, sfxDurationSec);

  async function handleSaveSecret(event: FormEvent, spec: ConnectorSpec) {
    event.preventDefault();
    if (saving || !secretInput.trim()) return;
    setSaving(true);
    try {
      await api.setConnectorSecret({
        provider: spec.id,
        label: spec.name,
        authMode,
        secret: secretInput.trim(),
      });
      resetAuthorization();
      await refresh();
    } catch (err) {
      onError(stripIpcErrorPrefix(err, 'Windows no pudo guardar la credencial cifrada. Inténtalo de nuevo.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteSecret(provider: LienzoConnectorKind) {
    if (saving || pendingDelete !== provider) return;
    setSaving(true);
    resetAuthorization();
    try {
      await api.deleteConnectorSecret(provider);
      if (provider === 'higgsfield') {
        setHiggsJob(null);
        setHiggsPoll(null);
      }
      await refresh();
    } catch (err) {
      onError(stripIpcErrorPrefix(err, 'No se pudo eliminar la credencial.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleRunElevenLabs(event: FormEvent) {
    event.preventDefault();
    if (saving || submitting.current || busy || !doc || !spendConfirmed || !speechText.trim()
      || (elevenMode === 'speech' && !voiceId.trim())) return;
    submitting.current = true;
    setSpendConfirmed(false);
    setSaving(true);
    try {
      const consent = {
        confirmed: true as const,
        estimatedCostLabel: elevenCostLabel,
        userConfirmedAt: new Date().toISOString(),
      };
      if (elevenMode === 'sfx') {
        const result = await api.generateElevenLabsSfx({
          projectId: doc.projectId,
          documentId: doc.id,
          text: speechText.trim(),
          durationSec: clampElevenLabsSfxDuration(sfxDurationSec),
          consent,
        });
        setSpeechText('');
        setActiveAction(null);
        onDocumentUpdated(
          result.document,
          `SFX ElevenLabs añadido (${result.durationSec.toFixed(1)}s · SHA ${result.sha256.slice(0, 8)}).`,
        );
      } else {
        const result = await api.synthesizeElevenLabsSpeech({
          projectId: doc.projectId,
          documentId: doc.id,
          voiceId: voiceId.trim(),
          text: speechText.trim(),
          consent,
        });
        setSpeechText('');
        setActiveAction(null);
        onDocumentUpdated(
          result.document,
          `Locución ElevenLabs añadida (${result.durationSec.toFixed(1)}s · ${result.subtitleCount} subtítulos · SHA ${result.sha256.slice(0, 8)}).`,
        );
      }
    } catch (err) {
      onError(stripIpcErrorPrefix(err, 'No se pudo completar la solicitud en ElevenLabs.'));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  async function handleSubmitHiggsfield(event: FormEvent) {
    event.preventDefault();
    if (saving || submitting.current || busy || !higgsConfirmed || !higgsPrompt.trim()) return;
    submitting.current = true;
    setHiggsConfirmed(false);
    setSaving(true);
    try {
      const job = await api.submitHiggsfieldVideoJob({
        prompt: higgsPrompt.trim(),
        consent: {
          confirmed: true,
          estimatedCostLabel: HIGGSFIELD_COST_LABEL,
          userConfirmedAt: new Date().toISOString(),
        },
      });
      setHiggsJob(job);
      setHiggsPoll(null);
    } catch (err) {
      onError(stripIpcErrorPrefix(err, 'No se pudo enviar el trabajo a Higgsfield.'));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  async function handlePollHiggsfield() {
    if (!higgsJob) return;
    setSaving(true);
    try {
      const polled = await api.pollHiggsfieldVideoJob({
        jobId: higgsJob.jobId,
        consent: {
          confirmed: true,
          estimatedCostLabel: 'Consulta de estado sin reenvío facturable',
          userConfirmedAt: new Date().toISOString(),
        },
      });
      setHiggsPoll(polled);
    } catch (err) {
      onError(stripIpcErrorPrefix(err, 'No se pudo consultar el estado en Higgsfield.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleStartOAuth(provider: 'figma' | 'canva') {
    if (saving || !oauthClientId.trim()) return;
    setSaving(true);
    try {
      await api.startOAuthPkce({ provider, clientId: oauthClientId.trim() });
      resetAuthorization();
      await refresh();
    } catch (err) {
      onError(stripIpcErrorPrefix(err, `No se pudo completar OAuth PKCE con ${provider}.`));
    } finally {
      setSaving(false);
    }
  }

  async function handleRunFigma(event: FormEvent) {
    event.preventDefault();
    if (!doc || !figmaFileKey.trim() || !figmaNodeId.trim()) return;
    setSaving(true);
    try {
      const result = await api.importFigmaFrame({
        projectId: doc.projectId,
        documentId: doc.id,
        fileKey: figmaFileKey.trim(),
        nodeId: figmaNodeId.trim(),
        format: figmaFormat,
      });
      setActiveAction(null);
      onDocumentUpdated(
        result.document,
        `Marco "${result.frameName}" importado de Figma (SHA ${result.sha256.slice(0, 8)}).`,
      );
    } catch (err) {
      onError(stripIpcErrorPrefix(err, 'No se pudo importar desde Figma.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleRunCanva(event: FormEvent) {
    event.preventDefault();
    if (!doc || !canvaDesignId.trim()) return;
    setSaving(true);
    try {
      const result = await api.importCanvaDesign({
        projectId: doc.projectId,
        documentId: doc.id,
        designId: canvaDesignId.trim(),
      });
      setActiveAction(null);
      onDocumentUpdated(
        result.document,
        `Diseño "${result.title}" importado de Canva (SHA ${result.sha256.slice(0, 8)}).`,
      );
    } catch (err) {
      onError(stripIpcErrorPrefix(err, 'No se pudo importar desde Canva.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="lienzo-connectors-drawer" aria-label="Conectores de LIENZO">
      <div className="lienzo-connectors-grid">
        <div className="lienzo-connector-card">
          <div className="lienzo-connector-head">
            <strong>Blender</strong>
            <small className="lienzo-connector-status">Local · FORJA</small>
          </div>
          <small>Render local de escenas .blend verificadas en FORJA.</small>
          <button type="button" className="button" disabled={!doc || busy} onClick={onOpenBlender}>
            Abrir conector de Blender
          </button>
        </div>

        {CONNECTORS_SPEC.map(spec => {
          const meta = metaByProvider.get(spec.id);
          const connected = Boolean(meta?.hasSecret);
          const isEditing = editing === spec.id;
          return (
            <div key={spec.id} className="lienzo-connector-card">
              <div className="lienzo-connector-head">
                <strong>{spec.name}</strong>
                <small className={`lienzo-connector-status${connected ? ' is-connected' : ''}`}>{connected ? 'Credencial guardada' : 'Sin configurar'}</small>
              </div>
              <small>{spec.role}</small>
              <div className="lienzo-connector-actions">
                <button
                  type="button"
                  className="button"
                  disabled={saving}
                  aria-expanded={isEditing}
                  aria-label={`${isEditing ? 'Cancelar configuración de' : connected ? 'Cambiar credencial de' : 'Configurar'} ${spec.name}`}
                  onClick={() => {
                    resetAuthorization();
                    setEditing(isEditing ? null : spec.id);
                    setAuthMode(meta?.authMode ?? spec.defaultAuthMode);
                  }}
                >
                  {isEditing ? 'Cancelar' : connected ? 'Cambiar credencial' : 'Configurar'}
                </button>
                {connected && (
                  <button
                    type="button"
                    className="button"
                    disabled={saving}
                    aria-label={`Quitar credencial de ${spec.name}`}
                    aria-expanded={pendingDelete === spec.id}
                    onClick={() => {
                      resetAuthorization();
                      setPendingDelete(pendingDelete === spec.id ? null : spec.id);
                    }}
                  >
                    Quitar
                  </button>
                )}
                {connected && (spec.id === 'higgsfield' || doc) && (
                  <button
                    type="button"
                    className="button"
                    disabled={saving || busy}
                    aria-expanded={activeAction === spec.id}
                    onClick={() => {
                      const actionId = spec.id as 'elevenlabs' | 'higgsfield' | 'figma' | 'canva';
                      resetAuthorization();
                      setActiveAction(activeAction === actionId ? null : actionId);
                    }}
                  >
                    {spec.id === 'elevenlabs' ? 'Voz y sonido' : spec.id === 'higgsfield' ? 'Video con IA' : 'Importar'}
                  </button>
                )}
              </div>

              {pendingDelete === spec.id && (
                <div role="group" aria-label={`Confirmar retiro de ${spec.name}`}>
                  <p className="acp-note">Se eliminará la credencial de {spec.name} de este equipo. Para volver a usar el conector tendrás que configurarlo otra vez.</p>
                  <div className="lienzo-connector-actions">
                    <button type="button" className="button" disabled={saving} onClick={() => setPendingDelete(null)}>Cancelar</button>
                    <button type="button" className="button" disabled={saving} onClick={() => void handleDeleteSecret(spec.id)}>Confirmar y quitar</button>
                  </div>
                </div>
              )}
              {isEditing && (
                <form onSubmit={e => void handleSaveSecret(e, spec)} className="lienzo-connector-form">
                  {spec.authModes.length > 1 && (
                    <label className="acp-field">Tipo de credencial de {spec.name}
                      <select
                        value={authMode}
                        disabled={saving}
                        onChange={e => { setAuthMode(e.target.value as LienzoConnectorAuthMode); setSecretInput(''); }}
                      >
                        {spec.authModes.map(m => (
                          <option key={m} value={m}>{m === 'pat' ? 'Token personal' : m === 'oauth-pkce' ? 'Token OAuth' : 'Llave de API'}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label htmlFor={`lienzo-secret-${spec.id}`}>{spec.credential}</label>
                  <input
                    id={`lienzo-secret-${spec.id}`}
                    type="password"
                    autoComplete="off"
                    disabled={saving}
                    value={secretInput}
                    onChange={e => setSecretInput(e.target.value)}
                    required
                  />
                  <button type="submit" className="button" disabled={saving || !secretInput.trim()}>
                    Guardar credencial cifrada
                  </button>
                </form>
              )}
              {isEditing && (spec.id === 'figma' || spec.id === 'canva') && (
                <form className="lienzo-connector-form" onSubmit={e => {
                  e.preventDefault();
                  void handleStartOAuth(spec.id as 'figma' | 'canva');
                }}>
                  <label htmlFor={`lienzo-oauth-${spec.id}`}>O conecta desde el navegador con el ID de cliente OAuth de {spec.name}</label>
                  <input
                    id={`lienzo-oauth-${spec.id}`}
                    type="text"
                    disabled={saving}
                    value={oauthClientId}
                    onChange={e => setOauthClientId(e.target.value)}
                  />
                  <button type="submit" className="button" disabled={saving || !oauthClientId.trim()}>
                    Conectar en el navegador
                  </button>
                </form>
              )}

              {activeAction === 'elevenlabs' && spec.id === 'elevenlabs' && doc && (
                <form onSubmit={e => void handleRunElevenLabs(e)} className="lienzo-connector-form">
                  <label htmlFor="lienzo-sound-mode">Audio de ElevenLabs</label>
                  <select
                    id="lienzo-sound-mode"
                    disabled={saving || busy}
                    value={elevenMode}
                    onChange={e => {
                      setElevenMode(e.target.value as 'speech' | 'sfx');
                      setSpendConfirmed(false);
                    }}
                  >
                    <option value="speech">Locución con subtítulos</option>
                    <option value="sfx">Efecto de sonido</option>
                  </select>
                  {elevenMode === 'speech' ? (
                    <label className="acp-field">ID de voz de ElevenLabs
                      <input
                        type="text"
                        value={voiceId}
                        disabled={saving || busy}
                        onChange={e => { setVoiceId(e.target.value); setSpendConfirmed(false); }}
                        required
                      />
                    </label>
                  ) : (
                    <label className="acp-field">Duración en segundos (0.5 a 22)
                      <input
                        type="number"
                        min={0.5}
                        max={22}
                        step={0.5}
                        disabled={saving || busy}
                        value={sfxDurationSec}
                        onChange={e => {
                          setSfxDurationSec(e.target.value);
                          setSpendConfirmed(false);
                        }}
                        required
                      />
                    </label>
                  )}
                  <label htmlFor="lienzo-audio-prompt">{elevenMode === 'sfx' ? 'Describe el efecto de sonido' : 'Guion para la locución y los subtítulos'}</label>
                  <textarea
                    id="lienzo-audio-prompt"
                    rows={2}
                    disabled={saving || busy}
                    value={speechText}
                    onChange={e => {
                      setSpeechText(e.target.value);
                      setSpendConfirmed(false);
                    }}
                    required
                  />
                  <label className="lienzo-spend-confirmation">
                    <input
                      type="checkbox"
                      checked={spendConfirmed}
                      disabled={saving || busy || !speechText.trim() || (elevenMode === 'speech' && !voiceId.trim())}
                      onChange={e => setSpendConfirmed(e.target.checked)}
                    />
                    <span>Autorizo enviar el texto a ElevenLabs y usar mi saldo para añadir el audio a «{doc.name}». Consumo estimado de {elevenCostLabel}.</span>
                  </label>
                  <button type="submit" className="button" disabled={saving || busy || !spendConfirmed || !speechText.trim() || (elevenMode === 'speech' && !voiceId.trim())}>
                    {saving ? 'Generando audio…' : elevenMode === 'sfx' ? 'Añadir efecto de sonido' : 'Añadir locución y subtítulos'}
                  </button>
                </form>
              )}

              {activeAction === 'higgsfield' && spec.id === 'higgsfield' && (
                <form onSubmit={e => void handleSubmitHiggsfield(e)} className="lienzo-connector-form">
                  <label htmlFor="lienzo-video-prompt">Describe el video que quieres generar</label>
                  <textarea
                    id="lienzo-video-prompt"
                    rows={2}
                    disabled={saving || busy}
                    value={higgsPrompt}
                    onChange={e => {
                      setHiggsPrompt(e.target.value);
                      setHiggsConfirmed(false);
                    }}
                    required
                  />
                  <label className="lienzo-spend-confirmation">
                    <input
                      type="checkbox"
                      checked={higgsConfirmed}
                      disabled={saving || busy || !higgsPrompt.trim()}
                      onChange={e => setHiggsConfirmed(e.target.checked)}
                    />
                    <span>Autorizo enviar la descripción a Higgsfield y usar mi saldo una sola vez. Consumo estimado de {HIGGSFIELD_COST_LABEL}.</span>
                  </label>
                  <button type="submit" className="button" disabled={saving || busy || !higgsConfirmed || !higgsPrompt.trim()}>
                    Solicitar video
                  </button>
                  {higgsJob && (
                    <div className="lienzo-connector-actions">
                      <small role="status">Solicitud <code>{higgsJob.jobId}</code> · {videoStates[higgsPoll?.status ?? higgsJob.status]}</small>
                      <button type="button" className="button" disabled={saving} onClick={() => void handlePollHiggsfield()}>
                        Consultar estado
                      </button>
                    </div>
                  )}
                </form>
              )}

              {activeAction === 'figma' && spec.id === 'figma' && doc && (
                <form onSubmit={e => void handleRunFigma(e)} className="lienzo-connector-form">
                  <label htmlFor="lienzo-figma-key">Clave del archivo de Figma</label>
                  <input
                    id="lienzo-figma-key"
                    type="text"
                    value={figmaFileKey}
                    onChange={e => setFigmaFileKey(e.target.value)}
                    required
                  />
                  <label htmlFor="lienzo-figma-node">ID del marco</label>
                  <input
                    id="lienzo-figma-node"
                    type="text"
                    placeholder="Ej. 12:34"
                    value={figmaNodeId}
                    onChange={e => setFigmaNodeId(e.target.value)}
                    required
                  />
                  <label htmlFor="lienzo-figma-format">Formato del marco</label>
                  <select id="lienzo-figma-format" value={figmaFormat} onChange={e => setFigmaFormat(e.target.value as 'png' | 'svg')}>
                    <option value="png">PNG</option>
                    <option value="svg">SVG (saneado)</option>
                  </select>
                  <button type="submit" className="button" disabled={saving || !figmaFileKey.trim() || !figmaNodeId.trim()}>
                    Importar marco
                  </button>
                </form>
              )}

              {activeAction === 'canva' && spec.id === 'canva' && doc && (
                <form onSubmit={e => void handleRunCanva(e)} className="lienzo-connector-form">
                  <label htmlFor="lienzo-canva-id">ID del diseño de Canva</label>
                  <input
                    id="lienzo-canva-id"
                    type="text"
                    value={canvaDesignId}
                    onChange={e => setCanvaDesignId(e.target.value)}
                    required
                  />
                  <button type="submit" className="button" disabled={saving || !canvaDesignId.trim()}>
                    Importar diseño
                  </button>
                </form>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
