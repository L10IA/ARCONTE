import type { LienzoDocument, LienzoVideoClip, LienzoVideoTrack } from '../../contracts/src/lienzo.ts';
import { buildIsolatedPreviewDocument, sha256Utf8Hex } from './isolated-preview-policy.ts';

export interface LienzoVideoIssue {
  severity: 'error' | 'warning';
  code: 'track-overlap' | 'missing-track' | 'empty-timeline' | 'missing-asset';
  message: string;
  trackId?: string;
  clipId?: string;
}

export interface LienzoVideoValidationReport {
  valid: boolean;
  durationSec: number;
  fps: number;
  totalFrames: number;
  trackCount: number;
  clipCount: number;
  issues: LienzoVideoIssue[];
}

export interface LienzoActiveClipAtTime {
  track: LienzoVideoTrack;
  clip: LienzoVideoClip;
  localTimeSec: number;
  progress: number;
}

export interface LienzoVideoRenderPlan {
  documentId: string;
  documentName: string;
  revision: number;
  durationSec: number;
  fps: number;
  totalFrames: number;
  width: number;
  height: number;
  previewHtml: string;
  previewSha256: string;
  audioTracks: Array<{
    trackId: string;
    clipId: string;
    label: string;
    startSec: number;
    durationSec: number;
    assetRelativePath: string | null;
  }>;
  issues: LienzoVideoIssue[];
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function validateLienzoVideoTimeline(
  doc: Pick<LienzoDocument, 'tracks' | 'clips'>,
  fps = 30,
): LienzoVideoValidationReport {
  const safeFps = Number.isInteger(fps) && fps >= 1 && fps <= 120 ? fps : 30;
  const issues: LienzoVideoIssue[] = [];
  const trackMap = new Map(doc.tracks.map(t => [t.id, t]));

  let durationSec = 0;
  const byTrack = new Map<string, LienzoVideoClip[]>();
  for (const clip of doc.clips) {
    const end = Number((clip.startSec + clip.durationSec).toFixed(3));
    if (end > durationSec) durationSec = end;
    if (!trackMap.has(clip.trackId)) {
      issues.push({
        severity: 'error',
        code: 'missing-track',
        clipId: clip.id,
        trackId: clip.trackId,
        message: `El clip «${clip.label}» apunta a una pista inexistente (${clip.trackId}).`,
      });
      continue;
    }
    const list = byTrack.get(clip.trackId) ?? [];
    list.push(clip);
    byTrack.set(clip.trackId, list);
  }

  for (const [trackId, clips] of byTrack.entries()) {
    const sorted = [...clips].sort((a, b) => a.startSec - b.startSec || a.id.localeCompare(b.id));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const curr = sorted[i]!;
      if (curr.startSec < prev.startSec + prev.durationSec - 0.0005) {
        issues.push({
          severity: 'error',
          code: 'track-overlap',
          trackId,
          clipId: curr.id,
          message: `Solapamiento en pista ${trackId}: «${curr.label}» (${curr.startSec}s) se cruza con «${prev.label}» (termina en ${(prev.startSec + prev.durationSec).toFixed(2)}s).`,
        });
      }
    }
  }

  if (doc.clips.length === 0) {
    issues.push({
      severity: 'warning',
      code: 'empty-timeline',
      message: 'El timeline de video aún no contiene clips.',
    });
  }

  const hasErrors = issues.some(i => i.severity === 'error');
  return {
    valid: !hasErrors,
    durationSec: Number(durationSec.toFixed(3)),
    fps: safeFps,
    totalFrames: Math.max(1, Math.ceil(durationSec * safeFps)),
    trackCount: doc.tracks.length,
    clipCount: doc.clips.length,
    issues,
  };
}

export function sampleLienzoVideoAtTime(
  doc: Pick<LienzoDocument, 'tracks' | 'clips'>,
  timeSec: number,
): LienzoActiveClipAtTime[] {
  const t = Number.isFinite(timeSec) && timeSec >= 0 ? timeSec : 0;
  const trackMap = new Map(doc.tracks.map(tr => [tr.id, tr]));
  const active: LienzoActiveClipAtTime[] = [];
  for (const clip of doc.clips) {
    const track = trackMap.get(clip.trackId);
    if (!track) continue;
    if (t >= clip.startSec && t < clip.startSec + clip.durationSec) {
      const localTimeSec = Number((t - clip.startSec).toFixed(3));
      const progress = clip.durationSec > 0 ? Math.min(1, Math.max(0, localTimeSec / clip.durationSec)) : 1;
      active.push({ track, clip, localTimeSec, progress });
    }
  }
  return active;
}

/**
 * Genera el plan determinista de render y la vista previa aislada (E4-4) para un
 * instante `timeSec` del timeline multipista de LIENZO, compatible con el contrato
 * declarativo estilo HyperFrames (`class="clip"`, `data-start`, `data-duration`, `data-track-index`).
 */
export function buildLienzoVideoRenderPlan(
  doc: LienzoDocument,
  options?: { timeSec?: number; fps?: number; width?: number; height?: number },
): LienzoVideoRenderPlan {
  const fps = options?.fps ?? 30;
  const width = options?.width ?? 1920;
  const height = options?.height ?? 1080;
  const validation = validateLienzoVideoTimeline(doc, fps);
  const timeSec = Math.max(0, Math.min(validation.durationSec || 0, options?.timeSec ?? 0));
  const active = sampleLienzoVideoAtTime(doc, timeSec);

  const trackIndexMap = new Map(doc.tracks.map((tr, idx) => [tr.id, idx]));
  const clipsHtml = doc.clips.map(clip => {
    const idx = trackIndexMap.get(clip.trackId) ?? 0;
    const isActive = active.some(item => item.clip.id === clip.id);
    const track = doc.tracks[idx];
    const kind = track?.kind ?? 'video';
    return [
      `    <div class="clip lz-vid-clip is-${kind}${isActive ? ' is-active' : ''}" data-clip-id="${escapeHtml(clip.id)}" data-start="${clip.startSec}" data-duration="${clip.durationSec}" data-track-index="${idx}">`,
      `      <span class="lz-vid-badge">${escapeHtml(track?.name ?? kind)}</span>`,
      `      <strong>${escapeHtml(clip.label)}</strong>`,
      clip.text ? `      <p>${escapeHtml(clip.text)}</p>` : '',
      clip.assetRelativePath ? `      <small>${escapeHtml(clip.assetRelativePath)}</small>` : '',
      '    </div>',
    ].filter(Boolean).join('\n');
  });

  const htmlBody = [
    `  <main class="lz-stage" data-duration="${validation.durationSec}" data-time="${timeSec.toFixed(2)}">`,
    `    <header class="lz-stage-bar"><span>${escapeHtml(doc.name)}</span><span>${timeSec.toFixed(2)}s / ${validation.durationSec.toFixed(2)}s · ${fps} fps</span></header>`,
    clipsHtml.length > 0 ? clipsHtml.join('\n') : '    <p class="lz-empty">Sin clips activos en este fotograma.</p>',
    '  </main>',
  ].join('\n');

  const css = [
    'body { margin: 0; background: #141210; color: #f1e6d4; font-family: "Segoe UI", sans-serif; }',
    '.lz-stage { min-height: 100vh; padding: 20px; display: flex; flex-direction: column; gap: 12px; }',
    '.lz-stage-bar { display: flex; justify-content: space-between; font-family: "Cascadia Mono", monospace; font-size: 12px; color: #86b1cf; border-bottom: 1px solid rgba(213,197,168,0.2); padding-bottom: 8px; }',
    '.lz-vid-clip { padding: 12px 14px; border: 1px solid rgba(213,197,168,0.2); border-radius: 6px; background: #1f1c18; opacity: 0.42; }',
    '.lz-vid-clip.is-active { opacity: 1; border-color: #86b1cf; background: #26221d; }',
    '.lz-vid-badge { display: inline-block; font-size: 11px; color: #e7ad58; text-transform: uppercase; margin-right: 8px; }',
    '.lz-empty { color: rgba(241,230,212,0.65); font-size: 13px; }',
  ].join('\n');

  const preview = buildIsolatedPreviewDocument({
    title: `${doc.name} · Video`,
    htmlBody,
    css,
  });

  const audioTracks = doc.clips
    .filter(clip => {
      const tr = doc.tracks.find(t => t.id === clip.trackId);
      return tr?.kind === 'audio' && !tr.muted;
    })
    .map(clip => ({
      trackId: clip.trackId,
      clipId: clip.id,
      label: clip.label,
      startSec: clip.startSec,
      durationSec: clip.durationSec,
      assetRelativePath: clip.assetRelativePath ?? null,
    }));

  const previewSha256 = sha256Utf8Hex(preview.html);

  return {
    documentId: doc.id,
    documentName: doc.name,
    revision: doc.revision,
    durationSec: validation.durationSec,
    fps: validation.fps,
    totalFrames: validation.totalFrames,
    width,
    height,
    previewHtml: preview.html,
    previewSha256,
    audioTracks,
    issues: validation.issues,
  };
}
