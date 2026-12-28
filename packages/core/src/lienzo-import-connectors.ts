import type { LienzoOperation } from '../../contracts/src/lienzo.ts';
import {
  downloadLienzoCdnAsset,
  type LienzoCdnAssetResult,
  type LienzoDnsLookup,
  type LienzoPinnedTransfer,
} from './lienzo-cdn-network.ts';

export interface FigmaAuthCredential {
  mode: 'pat' | 'oauth';
  token: string;
}

export interface FigmaImportOptions {
  fileKey: string;
  nodeId: string;
  format?: 'png' | 'svg';
  scale?: number;
  auth: FigmaAuthCredential;
  fetchImpl?: typeof fetch;
  lookupImpl?: LienzoDnsLookup;
  transferImpl?: LienzoPinnedTransfer;
  maxBytes?: number;
}

export interface FigmaImportResult {
  fileKey: string;
  nodeId: string;
  frameName: string;
  width: number;
  height: number;
  asset: LienzoCdnAssetResult;
  /** Ruta relativa al proyecto donde quien llama debe guardar `asset.bytes` antes de aplicar `operations`. */
  assetRelativePath: string;
  operations: LienzoOperation[];
}

export interface CanvaImportOptions {
  designId: string;
  exportUrl?: string;
  format?: 'png' | 'mp4';
  oauthAccessToken: string;
  fetchImpl?: typeof fetch;
  lookupImpl?: LienzoDnsLookup;
  transferImpl?: LienzoPinnedTransfer;
  maxBytes?: number;
}

export interface CanvaImportResult {
  designId: string;
  title: string;
  width: number;
  height: number;
  asset: LienzoCdnAssetResult;
  /** Ruta relativa al proyecto donde quien llama debe guardar `asset.bytes` antes de aplicar `operations`. */
  assetRelativePath: string;
  operations: LienzoOperation[];
}

/** Nombre por contenido de un recurso importado desde un conector, dentro del proyecto. */
function connectorAssetPath(connector: 'figma' | 'canva', sha256: string, extension: string): string {
  return `assets/lienzo/connectors/${connector}/${sha256}.${extension}`;
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9:_-]{2,128}$/;

function assertSafeIdentifier(value: string, label: string): string {
  const trimmed = value.trim();
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    throw new Error(`[lienzo:import:invalid-id] ${label} inválido.`);
  }
  return trimmed;
}

function buildFigmaAuthHeaders(auth: FigmaAuthCredential): Record<string, string> {
  const token = auth.token.trim();
  if (!token) {
    throw new Error('[lienzo:import:missing-token] Se requiere un token de Figma (PAT o OAuth) configurado por el usuario.');
  }
  return auth.mode === 'pat'
    ? { 'X-Figma-Token': token, Accept: 'application/json' }
    : { Authorization: `Bearer ${token}`, Accept: 'application/json' };
}

/**
 * Imports a Figma frame via scoped PAT or OAuth PKCE token, fetches the rendered
 * asset exclusively through the LIENZO anti-SSRF CDN profile, and builds atomic
 * LienzoOperation[] ready to apply onto LienzoService.
 */
export async function importFigmaFrame(options: FigmaImportOptions): Promise<FigmaImportResult> {
  const fileKey = assertSafeIdentifier(options.fileKey, 'Figma fileKey');
  const typedNodeId = assertSafeIdentifier(options.nodeId, 'Figma nodeId');
  // En la URL de Figma el nodo aparece como «12-34», pero la API lo indexa como
  // «12:34». Sin esta conversión la respuesta nunca coincidía con lo escrito.
  const nodeId = /^\d+-\d+$/.test(typedNodeId) ? typedNodeId.replace('-', ':') : typedNodeId;
  const format = options.format ?? 'png';
  const scale = Math.min(Math.max(1, Math.round(options.scale ?? 2)), 4);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const headers = buildFigmaAuthHeaders(options.auth);

  // 1. Fetch node metadata (frame name, dimensions, optional text children)
  const metaUrl = `https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}/nodes?ids=${encodeURIComponent(nodeId)}`;
  const metaRes = await fetchImpl(metaUrl, { method: 'GET', headers, redirect: 'error' });
  if (!metaRes.ok) {
    throw new Error(`[lienzo:import:figma-meta] Figma respondió HTTP ${metaRes.status} al consultar el nodo.`);
  }
  const metaJson = (await metaRes.json()) as {
    nodes?: Record<string, { document?: { name?: string; absoluteBoundingBox?: { width?: number; height?: number } } }>;
  };
  const docNode = metaJson.nodes?.[nodeId]?.document;
  const frameName = (docNode?.name?.trim() || `Figma ${nodeId}`).slice(0, 80);
  const width = Math.max(160, Math.min(4096, Math.round(docNode?.absoluteBoundingBox?.width ?? 1280)));
  const height = Math.max(120, Math.min(4096, Math.round(docNode?.absoluteBoundingBox?.height ?? 720)));

  // 2. Request export URL from Figma Images API
  const imageApiUrl = `https://api.figma.com/v1/images/${encodeURIComponent(fileKey)}?ids=${encodeURIComponent(nodeId)}&format=${format}&scale=${scale}`;
  const imgRes = await fetchImpl(imageApiUrl, { method: 'GET', headers, redirect: 'error' });
  if (!imgRes.ok) {
    throw new Error(`[lienzo:import:figma-image] Figma respondió HTTP ${imgRes.status} al solicitar render.`);
  }
  const imgJson = (await imgRes.json()) as { images?: Record<string, string | null> };
  const cdnUrl = imgJson.images?.[nodeId];
  if (!cdnUrl) {
    throw new Error('[lienzo:import:figma-image] Figma no devolvió URL de descarga para el nodo.');
  }

  // 3. Download asset through LIENZO anti-SSRF CDN profile (resolve once, pin IP, no redirects, sanitize SVG)
  const asset = await downloadLienzoCdnAsset({
    connector: 'figma',
    url: cdnUrl,
    maxBytes: options.maxBytes,
    lookupImpl: options.lookupImpl,
    transferImpl: options.transferImpl,
  });

  const assetRelativePath = connectorAssetPath('figma', asset.sha256, format);
  const frameId = `figma-frame-${asset.sha256.slice(0, 10)}`;
  const imageNodeId = `figma-img-${asset.sha256.slice(0, 10)}`;
  const operations: LienzoOperation[] = [
    {
      type: 'add-frame',
      frame: {
        id: frameId,
        name: frameName,
        x: 80,
        y: 80,
        width,
        height,
        background: '#ffffff',
      },
    },
    {
      type: 'add-node',
      node: {
        id: imageNodeId,
        kind: 'image',
        frameId,
        x: 0,
        y: 0,
        width,
        height,
        name: `${frameName} (${format.toUpperCase()})`,
        imageSha256: asset.sha256,
        imageRelativePath: assetRelativePath,
      },
    },
  ];

  return {
    fileKey,
    nodeId,
    frameName,
    width,
    height,
    asset,
    assetRelativePath,
    operations,
  };
}

/**
 * Imports a Canva design export via OAuth PKCE Bearer token through the LIENZO
 * anti-SSRF CDN profile and builds atomic LienzoOperation[] ready for LienzoService.
 */
export async function importCanvaDesign(options: CanvaImportOptions): Promise<CanvaImportResult> {
  const designId = assertSafeIdentifier(options.designId, 'Canva designId');
  const token = options.oauthAccessToken.trim();
  if (!token) {
    throw new Error('[lienzo:import:missing-token] Se requiere un token OAuth de Canva autorizado por el usuario.');
  }
  const format = options.format ?? 'png';
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };

  const designRes = await fetchImpl(`https://api.canva.com/rest/v1/designs/${encodeURIComponent(designId)}`, {
    method: 'GET',
    headers,
    redirect: 'error',
  });
  if (!designRes.ok) {
    throw new Error(`[lienzo:import:canva-meta] Canva respondió HTTP ${designRes.status} al consultar el diseño.`);
  }
  const designJson = (await designRes.json()) as {
    design?: { title?: string; width?: number; height?: number; export_url?: string };
  };
  const title = (designJson.design?.title?.trim() || `Canva ${designId}`).slice(0, 80);
  const width = Math.max(160, Math.min(4096, Math.round(designJson.design?.width ?? 1080)));
  const height = Math.max(120, Math.min(4096, Math.round(designJson.design?.height ?? 1080)));
  const cdnUrl = options.exportUrl ?? designJson.design?.export_url;
  if (!cdnUrl) {
    throw new Error('[lienzo:import:canva-export] No se recibió URL de exportación de Canva.');
  }

  const asset = await downloadLienzoCdnAsset({
    connector: 'canva',
    url: cdnUrl,
    maxBytes: options.maxBytes,
    lookupImpl: options.lookupImpl,
    transferImpl: options.transferImpl,
  });

  const assetRelativePath = connectorAssetPath('canva', asset.sha256, format);
  const frameId = `canva-frame-${asset.sha256.slice(0, 10)}`;
  const operations: LienzoOperation[] =
    format === 'mp4'
      ? [
          {
            type: 'add-track',
            track: { id: `canva-track-${asset.sha256.slice(0, 8)}`, kind: 'video', name: title },
          },
          {
            type: 'add-clip',
            clip: {
              id: `canva-clip-${asset.sha256.slice(0, 10)}`,
              trackId: `canva-track-${asset.sha256.slice(0, 8)}`,
              label: title,
              startSec: 0,
              durationSec: 5,
              assetSha256: asset.sha256,
              assetRelativePath,
            },
          },
        ]
      : [
          {
            type: 'add-frame',
            frame: {
              id: frameId,
              name: title,
              x: 120,
              y: 120,
              width,
              height,
              background: '#ffffff',
            },
          },
          {
            type: 'add-node',
            node: {
              id: `canva-img-${asset.sha256.slice(0, 10)}`,
              kind: 'image',
              frameId,
              x: 0,
              y: 0,
              width,
              height,
              name: `${title} (PNG)`,
              imageSha256: asset.sha256,
              imageRelativePath: assetRelativePath,
            },
          },
        ];

  return {
    designId,
    title,
    width,
    height,
    asset,
    assetRelativePath,
    operations,
  };
}
