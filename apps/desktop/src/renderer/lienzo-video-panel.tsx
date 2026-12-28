import { ModelChoice, ModelPicker } from './ui/model-identity.tsx';
import { useEffect, useMemo, useState } from 'react';
import type {
  LienzoActor,
  LienzoDocument,
  LienzoFfmpegRenderResult,
  LienzoLiveMcpSession,
  LienzoVideoTrackKind,
} from '../../../../packages/contracts/src/lienzo.ts';
import {
  sampleLienzoVideoAtTime,
  validateLienzoVideoTimeline,
} from '../../../../packages/core/src/lienzo-video-motion.ts';
import { stripIpcErrorPrefix } from './acp-feedback.ts';

const trackLabels: Record<LienzoVideoTrackKind, string> = {
  video: 'Video', graphics: 'Gráficos', text: 'Texto', audio: 'Audio',
};

export function LienzoVideoPanel({
  doc,
  busy,
  onAddClip,
  onAddTrack,
  onDeleteClip,
}: {
  doc: LienzoDocument;
  busy: boolean;
  /** Resuelve `true` solo si el clip se añadió al documento. */
  onAddClip: (trackId: string, label: string, startSec: number, durationSec: number, text?: string) => Promise<boolean>;
  onAddTrack: (kind: LienzoVideoTrackKind, name: string) => Promise<void>;
  onDeleteClip: (clipId: string) => Promise<void>;
}) {
  const [timeSec, setTimeSec] = useState(0);
  const [newTrackKind, setNewTrackKind] = useState<LienzoVideoTrackKind>('graphics');
  const [newTrackName, setNewTrackName] = useState('Gráficos');
  const [selectedTrackId, setSelectedTrackId] = useState<string>(doc.tracks[0]?.id ?? '');
  const [clipLabel, setClipLabel] = useState('Escena nueva');
  const [clipDuration, setClipDuration] = useState('4');
  const [clipText, setClipText] = useState('');
  const [liveSessions, setLiveSessions] = useState<LienzoLiveMcpSession[]>([]);
  const [liveActor, setLiveActor] = useState<Exclude<LienzoActor, 'user'>>('codex');
  const [renderFormat, setRenderFormat] = useState<'mp4' | 'webm'>('mp4');
  const [rendering, setRendering] = useState(false);
  const [startingLive, setStartingLive] = useState(false);
  const [renderResult, setRenderResult] = useState<LienzoFfmpegRenderResult | null>(null);
  const [panelError, setPanelError] = useState('');

  useEffect(() => {
    let active = true;
    void window.arconte.lienzo.listLiveMcpSessions(doc.projectId).then(sessions => {
      if (active) setLiveSessions(sessions);
    }).catch(cause => {
      if (active) setPanelError(stripIpcErrorPrefix(cause, 'No se pudieron consultar las sesiones MCP en vivo.'));
    });
    return () => { active = false; };
  }, [doc.projectId]);

  async function handleStartLiveMcp() {
    // Un doble clic no debe abrir dos sesiones.
    if (startingLive) return;
    setStartingLive(true);
    setPanelError('');
    try {
      await window.arconte.lienzo.startLiveMcpSession({ projectId: doc.projectId, actor: liveActor });
      setLiveSessions(await window.arconte.lienzo.listLiveMcpSessions(doc.projectId));
    } catch (err) {
      setPanelError(stripIpcErrorPrefix(err, 'No se pudo activar la sesión MCP en vivo.'));
    } finally {
      setStartingLive(false);
    }
  }

  async function handleStopLiveMcp(sessionId: string) {
    setPanelError('');
    try {
      await window.arconte.lienzo.stopLiveMcpSession(sessionId);
      setLiveSessions(await window.arconte.lienzo.listLiveMcpSessions(doc.projectId));
    } catch (err) {
      setPanelError(stripIpcErrorPrefix(err, 'No se pudo detener la sesión MCP.'));
    }
  }

  async function handleRenderFfmpeg() {
    setPanelError('');
    setRendering(true);
    try {
      const res = await window.arconte.lienzo.renderVideoFfmpeg({
        projectId: doc.projectId,
        documentId: doc.id,
        format: renderFormat,
      });
      setRenderResult(res);
    } catch (err) {
      setPanelError(stripIpcErrorPrefix(err, 'No se pudo renderizar con FFmpeg LGPL.'));
    } finally {
      setRendering(false);
    }
  }

  const report = useMemo(() => validateLienzoVideoTimeline(doc, 30), [doc]);
  const effectiveTime = Math.min(timeSec, report.durationSec || 0);
  const activeClips = useMemo(() => sampleLienzoVideoAtTime(doc, effectiveTime), [doc, effectiveTime]);

  const activeTrackId = doc.tracks.some(t => t.id === selectedTrackId) ? selectedTrackId : doc.tracks[0]?.id ?? '';

  async function handleInsertClip() {
    if (!activeTrackId) return;
    const trackClips = doc.clips.filter(c => c.trackId === activeTrackId);
    const nextStart = trackClips.reduce((acc, c) => Math.max(acc, c.startSec + c.durationSec), 0);
    const dur = Number(clipDuration);
    if (!Number.isFinite(dur) || dur < 0.25 || dur > 120) {
      setPanelError('Indica una duración de entre 0.25 y 120 segundos.');
      return;
    }
    setPanelError('');
    const added = await onAddClip(
      activeTrackId,
      clipLabel.trim() || `Escena ${doc.clips.length + 1}`,
      Number(nextStart.toFixed(2)),
      dur,
      clipText.trim() || undefined,
    );
    // Si la operación falló, el texto se conserva para reintentar.
    if (added) {
      setClipText('');
      setTimeSec(nextStart);
    }
  }

  return (
    <section className="lienzo-video-panel" data-testid="lienzo-video-panel" aria-label="Editor de video multipista asistido por IA">
      <div className="lienzo-topbar lienzo-panel-topbar">
        <div>
          <strong>Línea de tiempo</strong>
          <p className="acp-note lienzo-video-status">
            {report.durationSec.toFixed(2)} s · {report.fps} fps · {doc.clips.length === 0 ? 'Sin clips' : report.valid ? 'Sin errores' : 'Requiere revisión'}
          </p>
        </div>
        <div className="lienzo-topbar-group">
          <label className="lienzo-field">Tipo de pista
            <select
              aria-label="Tipo de pista nueva"
              value={newTrackKind}
              onChange={e => {
                const kind = e.target.value as LienzoVideoTrackKind;
                if (newTrackName === trackLabels[newTrackKind]) setNewTrackName(trackLabels[kind]);
                setNewTrackKind(kind);
              }}
            >
              <option value="video">Video</option>
              <option value="graphics">Gráficos</option>
              <option value="text">Títulos / Subtítulos</option>
              <option value="audio">Audio / Voz</option>
            </select>
          </label>
          <label className="lienzo-field">Nombre de la pista
            <input
              type="text"
              aria-label="Nombre de pista nueva"
              value={newTrackName}
              onChange={e => setNewTrackName(e.target.value)}
              className="lienzo-track-name-input"
            />
          </label>
          <button
            type="button"
            className="button"
            disabled={busy || !newTrackName.trim()}
            onClick={() => void onAddTrack(newTrackKind, newTrackName.trim())}
          >
            + Añadir pista
          </button>
        </div>
      </div>

      <div className="lienzo-code-split">
        <div className="lienzo-preview-pane">
          <div className="lienzo-pane-header">
            <span>Vista previa de video</span>
            <small>{activeClips.length === 1 ? '1 clip activo' : `${activeClips.length} clips activos`}</small>
          </div>
          <div className="lienzo-iframe-host">
            <div
              className="lienzo-vid-stage"
              data-testid="lienzo-video-preview-stage"
              role="region"
              data-duration={report.durationSec}
              data-time={effectiveTime.toFixed(2)}
              aria-label={`Vista previa de video ${doc.name}`}
            >
              <header className="lienzo-vid-stage-bar">
                <span>{doc.name}</span>
                <span>{effectiveTime.toFixed(2)}s / {report.durationSec.toFixed(2)}s · {report.fps} fps</span>
              </header>
              {doc.clips.length === 0 ? (
                <p className="lienzo-vid-empty">Añade un clip para ver la primera escena.</p>
              ) : (
                doc.clips.map(clip => {
                  const isActive = activeClips.some(item => item.clip.id === clip.id);
                  const track = doc.tracks.find(tr => tr.id === clip.trackId);
                  return (
                    <div
                      key={clip.id}
                      className={`lienzo-vid-clip${isActive ? ' is-active' : ''}`}
                      data-clip-id={clip.id}
                    >
                      <span className="lienzo-vid-badge">{track?.name ?? track?.kind ?? 'video'}</span>
                      <strong>{clip.label}</strong>
                      {clip.text && <p>{clip.text}</p>}
                      {clip.assetRelativePath && <small>{clip.assetRelativePath}</small>}
                    </div>
                  );
                })
              )}
            </div>
          </div>
          <div className="lienzo-pane-footer">
            <label className="lienzo-scrubber">
              <span>Tiempo</span>
              <input
                type="range"
                min={0}
                max={Math.max(1, report.durationSec)}
                step={0.1}
                value={effectiveTime}
                onChange={e => setTimeSec(Number(e.target.value))}
                className="lienzo-scrubber-range"
                aria-label="Scrubber de tiempo"
              />
              <code>{effectiveTime.toFixed(2)}s</code>
            </label>
          </div>
        </div>

        <div className="lienzo-source-pane lienzo-video-editor">
          <strong>Añadir al final de una pista</strong>
          <div className="lienzo-topbar-group lienzo-clip-controls lienzo-clip-form">
            <label className="lienzo-field">Pista
              <select
                aria-label="Pista para nuevo clip"
                value={activeTrackId}
                onChange={e => setSelectedTrackId(e.target.value)}
              >
                {doc.tracks.map(track => (
                    <option key={track.id} value={track.id}>{track.name}{track.name !== trackLabels[track.kind] && ` (${trackLabels[track.kind]})`}</option>
                ))}
              </select>
            </label>
            <label className="lienzo-field">Etiqueta del clip
              <input
                type="text"
                aria-label="Etiqueta del clip"
                value={clipLabel}
                onChange={e => setClipLabel(e.target.value)}
                placeholder="Etiqueta del clip"
                className="lienzo-clip-label-input"
              />
            </label>
            <label className="lienzo-field">Duración en segundos
              <input
                type="number"
                aria-label="Duración en segundos"
                value={clipDuration}
                onChange={e => setClipDuration(e.target.value)}
                min={0.25}
                max={120}
                step="any"
                className="lienzo-clip-duration-input"
              />
            </label>
            <label className="lienzo-field">Texto o subtítulo (opcional)
              <input
                type="text"
                aria-label="Texto o nota del clip"
                value={clipText}
                onChange={e => setClipText(e.target.value)}
                placeholder="Ej. Descubre el proyecto"
                className="lienzo-clip-text-input"
              />
            </label>
            <button type="button" className="button primary" disabled={busy || !activeTrackId} onClick={() => void handleInsertClip()}>
              + Añadir clip
            </button>
          </div>

          <div className="lienzo-timeline">
            {doc.tracks.map(track => {
              const trackClips = doc.clips
                .filter(c => c.trackId === track.id)
                .sort((a, b) => a.startSec - b.startSec);
              return (
                <div key={track.id} className={`lienzo-track-row lienzo-track-${track.kind}`}>
                  <div>
                    <strong>{track.name}</strong>
                    <div>
                      <small>{trackLabels[track.kind]}{track.lockedBy ? ` · bloqueo: ${track.lockedBy}` : ''}</small>
                    </div>
                  </div>
                  <div className="lienzo-track-lane">
                    {trackClips.map(clip => {
                      const isCurrent = activeClips.some(item => item.clip.id === clip.id);
                      return (
                        <span
                          key={clip.id}
                          className={`lienzo-clip-pill${isCurrent ? ' is-current' : ''}`}
                        >
                          {clip.label} ({clip.startSec}s–{(clip.startSec + clip.durationSec).toFixed(1)}s)
                          {' '}
                          <button
                            type="button"
                            aria-label={`Eliminar clip ${clip.label}`}
                            onClick={() => void onDeleteClip(clip.id)}
                            disabled={busy}
                            className="lienzo-clip-remove"
                          >
                            ×
                          </button>
                        </span>
                      );
                    })}
                    {trackClips.length === 0 && (
                      <small className="lienzo-track-empty">Sin clips todavía</small>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {report.issues.length > 0 && (
            <ul className="lienzo-compile-warnings" aria-label="Avisos de la línea de tiempo">
              {report.issues.map((issue, idx) => (
                <li key={`${issue.code}-${issue.clipId ?? idx}`}>
                  <strong>{issue.severity === 'error' ? 'Error' : 'Aviso'}.</strong> {issue.code === 'empty-timeline' ? 'Añade un clip a una pista antes de exportar.' : issue.message}
                </li>
              ))}
            </ul>
          )}

          <p className="acp-note lienzo-video-note">
            Al activar MCP en vivo, el agente elegido podrá modificar los documentos del proyecto. Detén la sesión cuando termines.
          </p>
          <div className="lienzo-topbar-group lienzo-clip-controls">
            <ModelPicker
              aria-label="Agente para edición en vivo MCP"
              value={liveActor}
              onChange={e => setLiveActor(e.target.value as Exclude<LienzoActor, 'user'>)}
            >
              <ModelChoice value="codex">MCP en vivo: Codex</ModelChoice>
              <ModelChoice value="claude-code">MCP en vivo: Claude Code</ModelChoice>
              <ModelChoice value="antigravity">MCP en vivo: Antigravity</ModelChoice>
            </ModelPicker>
            <button type="button" className="button" disabled={busy || startingLive} onClick={() => void handleStartLiveMcp()}>
              Activar MCP en vivo
            </button>
            <select
              aria-label="Formato de exportación FFmpeg LGPL"
              value={renderFormat}
              onChange={e => setRenderFormat(e.target.value as 'mp4' | 'webm')}
            >
              <option value="mp4">Exportar MP4 (LGPL)</option>
              <option value="webm">Exportar WebM (LGPL)</option>
            </select>
            <button type="button" className="button primary" disabled={busy || rendering || !report.valid} onClick={() => void handleRenderFfmpeg()}>
              {rendering ? 'Renderizando…' : 'Exportar vía FORJA'}
            </button>
          </div>

          {panelError && <p className="status-banner is-error" role="alert">{panelError}</p>}

          {liveSessions.length > 0 && (
            <div className="lienzo-connector-actions">
              {liveSessions.map(s => (
                <span key={s.sessionId} className="lienzo-clip-pill is-current">
                  MCP {s.actor} :{s.port}
                  {' '}
                  <button
                    type="button"
                    className="lienzo-clip-remove"
                    aria-label={`Detener sesión MCP ${s.actor}`}
                    onClick={() => void handleStopLiveMcp(s.sessionId)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          {renderResult && (
            <p className="status-banner" role="status">
              Exportado ({renderResult.license} · {renderResult.format.toUpperCase()}): <code>{renderResult.relativePath}</code> · SHA-256 <code>{renderResult.sha256.slice(0, 12)}</code>
            </p>
          )}

          <p className="acp-note lienzo-video-note">
            FORJA verifica FFmpeg antes de exportar el video de forma local.
          </p>
        </div>
      </div>
    </section>
  );
}
