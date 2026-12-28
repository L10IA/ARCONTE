import { existsSync, lstatSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import type { ImageFormat } from '../../contracts/src/forge.ts';
import {
  apiImageAspectRatios,
  apiImageProtocols,
  apiImageSizes,
  visualStudioLimits,
  VisualStudioError,
  type DelegatedImageGenerationStatus,
  type GenerateApiImageInput,
  type GenerateApiImageResult,
  type GenerateAutoImageAttempt,
  type GenerateAutoImageInput,
  type GenerateAutoImageResult,
  type GenerateCodexImageInput,
  type GenerateCodexImageResult,
  type VisualImageAsset,
  type VisualImageVersion,
  type VisualStudioSnapshot,
} from '../../contracts/src/visual-studio.ts';
import type { ApiConnectionService } from './api-connection-service.ts';
import { inspectImageBuffer } from './image-capability.ts';
import { describeOutboundBlock, findOutboundPrivateData } from './outbound-privacy.ts';
import {
  assertCanonicalProjectPath,
  assertLocalPath,
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  resolveCodexExecutable,
  writeBytesAtomic,
} from './security-primitives.ts';
import { upsertImageAsset } from './visual-studio-assets.ts';
import {
  assertSafeProjectRelativePath,
  CREATE_ONLY_EXISTS,
  IMAGE_EXT_SET,
  requireNonEmptyText,
  toPosixRelative,
  unsafeAgentSegment,
  writeBytesExclusive,
} from './visual-studio-paths.ts';
import { isPlainObject, type PersistedVisualStudioState } from './visual-studio-state.ts';

export interface CodexGeneratedImagePayload {
  buffer: Buffer;
  format: ImageFormat;
  width: number;
  height: number;
  hasAlpha: boolean;
  sha256: string;
  sizeBytes: number;
  model: string;
  cliVersion: string;
  revisedPrompt: string | null;
  generationId: string | null;
}

/**
 * Control interno de una generación (no viaja por IPC): cancelación hasta el proveedor y creación
 * exclusiva para el puente de agentes, que nunca reemplaza un archivo existente.
 */
export interface VisualGenerationControl {
  signal?: AbortSignal;
  createOnly?: boolean;
}

export const AUTO_IMAGE_ROUTES = new Set<string>(['codex-subscription', 'user-api']);
export const AUTO_IMAGE_INPUT_KEYS = new Set<string>([
  'projectId',
  'prompt',
  'relativePath',
  'aspectRatio',
  'size',
  'assetKey',
  'notes',
  'preferredRoute',
  'codexModel',
  'apiPreference',
  'allowBilledApiFallback',
  'createOnly',
]);
export const AUTO_IMAGE_API_PREFERENCE_KEYS = new Set<string>([
  'connectionId',
  'model',
  'protocol',
  'acknowledgeExternalBilling',
]);
export const BILLING_CONSENT_REQUIRED =
  'Se requiere autorización explícita del usuario para usar API externa facturable.';

export function defaultCodexAvailable(): boolean {
  return !!resolveCodexExecutable({ requireExisting: true });
}

export function getDelegatedGenerationStatus(checkCodexAvailability?: () => boolean): DelegatedImageGenerationStatus {
  const available = checkCodexAvailability ? checkCodexAvailability() : defaultCodexAvailable();
  return available
    ? {
        status: 'available-via-codex-desktop',
        reason: 'Binario local de Codex localizado; requiere sesión autenticada al ejecutar, sin APIs facturadas.',
        usesBilledApi: false,
      }
    : {
        status: 'unavailable',
        reason:
          'Cliente Codex local no localizado; la generación delegada permanece deshabilitada sin simular resultados ni facturar APIs.',
        usesBilledApi: false,
      };
}

/** Motivo apto para registro y para el agente: sin data URLs, base64, secretos largos ni el prompt. */
export function sanitizeAttemptReason(error: unknown, prompt: string): string {
  let message = error instanceof Error && error.message ? error.message : 'La ruta no completó la generación.';
  const promptHead = prompt.trim().slice(0, 64);
  if (promptHead.length >= 8 && message.includes(promptHead)) message = 'La ruta rechazó la instrucción.';
  return message
    .replace(/data:[^\s"']+/gi, '[datos omitidos]')
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi, '[credencial omitida]')
    .replace(/[A-Za-z0-9+/_=-]{40,}/g, '[omitido]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 240);
}

export function normalizeNotesAndAssetKey(
  notes: unknown,
  assetKey: unknown,
): { trimmedNotes: string | null; normalizedAssetKey: string | undefined } {
  let trimmedNotes: string | null = null;
  if (notes !== undefined) {
    if (typeof notes !== 'string') {
      throw new VisualStudioError('invalid-input', 'notes debe ser texto.');
    }
    trimmedNotes = notes.trim().slice(0, 500) || null;
  }

  let normalizedAssetKey: string | undefined;
  if (assetKey !== undefined) {
    if (typeof assetKey !== 'string') {
      throw new VisualStudioError('invalid-input', 'assetKey debe ser texto.');
    }
    normalizedAssetKey = assetKey.trim().slice(0, 160) || undefined;
  }

  return { trimmedNotes, normalizedAssetKey };
}

export function prevalidateGeneratedRelativePath(
  projectRoot: string,
  relativePath: unknown,
  createOnly = false,
): { rawRel: string; existingExt: string } {
  let rawRel = '';
  let existingExt = '';
  if (relativePath === undefined) return { rawRel, existingExt };
  if (typeof relativePath !== 'string') {
    throw new VisualStudioError('invalid-input', 'relativePath debe ser texto.');
  }
  rawRel = relativePath.trim();
  if (!rawRel) return { rawRel, existingExt };

  try {
    assertLocalPath(rawRel);
    if (isAbsolute(rawRel)) throw new Error();
  } catch {
    throw new VisualStudioError('unsafe-source', 'La ruta del archivo debe ser relativa al proyecto.');
  }
  const preCandidate = resolve(projectRoot, rawRel);
  assertSafeProjectRelativePath(projectRoot, rawRel, preCandidate, { createOnly });
  existingExt = extname(preCandidate).toLowerCase();
  if (existingExt && !IMAGE_EXT_SET.has(existingExt)) {
    throw new VisualStudioError(
      'unsupported-format',
      `Extensión de destino no admitida (${existingExt}). Usa .png, .jpg, .jpeg o .webp.`,
    );
  }
  return { rawRel, existingExt };
}

export async function persistGeneratedImageAsset(params: {
  projectId: string;
  projectRoot: string;
  rawRel: string;
  existingExt: string;
  normalizedAssetKey?: string;
  buffer: Buffer;
  format: ImageFormat;
  sha256: string;
  provenance: string;
  notes: string | null;
  createOnly?: boolean;
  now: () => Date;
  loadState: () => PersistedVisualStudioState;
  refreshAllStaleFlags: (state: PersistedVisualStudioState, projectIdFilter?: string) => Promise<void>;
  saveState: (state: PersistedVisualStudioState, projectIdFilter?: string) => VisualStudioSnapshot;
}): Promise<{
  snapshot: VisualStudioSnapshot;
  asset: VisualImageAsset;
  version: VisualImageVersion;
  status: 'created' | 'new-version' | 'unchanged';
  relativePath: string;
}> {
  const formatExt = params.format === 'jpeg' ? 'jpg' : params.format;
  const createOnly = params.createOnly === true;
  let targetRel: string;
  if (params.rawRel) {
    const matchesFormat =
      (params.existingExt === '.png' && params.format === 'png') ||
      ((params.existingExt === '.jpg' || params.existingExt === '.jpeg') && params.format === 'jpeg') ||
      (params.existingExt === '.webp' && params.format === 'webp');
    targetRel = !params.existingExt
      ? `${params.rawRel}.${formatExt}`
      : matchesFormat
        ? params.rawRel
        : `${params.rawRel.slice(0, -params.existingExt.length)}.${formatExt}`;
  } else {
    const nowMs = params.now().getTime();
    const base = `assets/generated/img-${nowMs}-${params.sha256.slice(0, 8)}`;
    targetRel = `${base}.${formatExt}`;
    // Nombre automático en modo exclusivo: la misma imagen en el mismo milisegundo recibe un sufijo.
    for (let n = 2; createOnly && n <= 50 && existsSync(resolve(params.projectRoot, targetRel)); n++) {
      targetRel = `${base}-${n}.${formatExt}`;
    }
  }

  const absPath = resolve(params.projectRoot, targetRel);
  assertSafeProjectRelativePath(params.projectRoot, targetRel, absPath, { createOnly });
  assertSafeProjectRelativePath(params.projectRoot, toPosixRelative(params.projectRoot, absPath), absPath, {
    createOnly,
  });
  try {
    assertNoSymlinkSegments(absPath, { allowMissingSuffix: true });
    if (existsSync(absPath)) {
      if (createOnly) throw new VisualStudioError('invalid-input', CREATE_ONLY_EXISTS);
      const stat = lstatSync(absPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('Destino no regular');
      }
    }
    ensurePlainDirectory(dirname(absPath));
    assertCanonicalProjectPath(params.projectRoot, absPath);
  } catch (error) {
    if (error instanceof VisualStudioError) throw error;
    throw new VisualStudioError(
      'unsafe-source',
      error instanceof Error ? error.message : 'La ruta de destino no es segura.',
    );
  }

  // En modo exclusivo la publicación tampoco reemplaza un archivo creado entre la comprobación y la escritura.
  if (createOnly) writeBytesExclusive(absPath, params.buffer);
  else writeBytesAtomic(absPath, params.buffer);
  const finalRelPath = toPosixRelative(params.projectRoot, absPath);
  const state = params.loadState();
  const outcome = upsertImageAsset(state, {
    projectId: params.projectId,
    relPath: finalRelPath,
    assetKey: params.normalizedAssetKey || finalRelPath,
    buffer: params.buffer,
    absPath,
    provenance: params.provenance,
    notes: params.notes,
    nowIso: params.now().toISOString(),
  });

  await params.refreshAllStaleFlags(state, params.projectId);
  const snapshot = params.saveState(state, params.projectId);
  const savedAsset = snapshot.assets.find(a => a.id === outcome.asset.id)!;
  const savedVersion = savedAsset.versions.find(v => v.version === outcome.version.version)!;
  return {
    snapshot,
    asset: savedAsset,
    version: savedVersion,
    status: outcome.status,
    relativePath: finalRelPath,
  };
}

export interface VisualGenerationDeps {
  apiConnections?: Pick<ApiConnectionService, 'generateImage' | 'seal' | 'getSnapshot'>;
  generateCodexImage?: (input: {
    projectRoot: string;
    prompt: string;
    model?: string;
    signal?: AbortSignal;
  }) => Promise<CodexGeneratedImagePayload>;
  getDelegatedStatus: () => DelegatedImageGenerationStatus;
  now: () => Date;
  withLock: <T>(work: () => Promise<T> | T) => Promise<T>;
  withGenerationLock: <T>(work: () => Promise<T> | T) => Promise<T>;
  resolveProjectRoot: (projectIdInput: unknown, rawInput?: unknown) => Promise<{ projectId: string; projectRoot: string }>;
  loadState: () => PersistedVisualStudioState;
  refreshAllStaleFlags: (state: PersistedVisualStudioState, projectIdFilter?: string) => Promise<void>;
  saveState: (state: PersistedVisualStudioState, projectIdFilter?: string) => VisualStudioSnapshot;
}

export async function executeApiImage(
  deps: VisualGenerationDeps,
  input: GenerateApiImageInput,
  control: VisualGenerationControl,
): Promise<GenerateApiImageResult> {
  return deps.withGenerationLock(async () => {
    // Se comprueba tras obtener el turno de generación: una solicitud en cola cancelada no llega al proveedor.
    // El mutex de estado (`withLock`) no se retiene durante la llamada de red externa para no bloquear `getSnapshot`.
    control.signal?.throwIfAborted();
    const apiConnections = deps.apiConnections;
    if (!apiConnections) {
      throw new VisualStudioError(
        'not-configured',
        'El servicio de Conexiones por API no está conectado en Estudio Visual.',
      );
    }

    const { projectId, projectRoot } = await deps.resolveProjectRoot(input?.projectId, input);
    const connectionId = requireNonEmptyText(input.connectionId, 120, 'connectionId');
    const model = requireNonEmptyText(input.model, 160, 'model');
    const prompt = requireNonEmptyText(input.prompt, 4000, 'prompt');

    if (input.protocol !== undefined && !(apiImageProtocols as readonly string[]).includes(input.protocol)) {
      throw new VisualStudioError('invalid-input', 'Protocolo de generación de imagen inválido.');
    }
    if (input.size !== undefined && !(apiImageSizes as readonly string[]).includes(input.size)) {
      throw new VisualStudioError('invalid-input', 'Tamaño de imagen inválido.');
    }
    if (input.aspectRatio !== undefined && !(apiImageAspectRatios as readonly string[]).includes(input.aspectRatio)) {
      throw new VisualStudioError('invalid-input', 'Relación de aspecto inválida.');
    }

    const { trimmedNotes, normalizedAssetKey } = normalizeNotesAndAssetKey(input.notes, input.assetKey);

    const seal = apiConnections.seal(connectionId);
    if (!seal) {
      throw new VisualStudioError(
        'not-configured',
        'La conexión seleccionada no existe o no tiene una llave válida configurada.',
      );
    }
    if (!seal.enabledModels.includes(model)) {
      throw new VisualStudioError(
        'invalid-input',
        'El modelo seleccionado no está habilitado en esa conexión.',
      );
    }
    if (seal.dataLeavesDevice && input.acknowledgeExternalBilling !== true) {
      throw new VisualStudioError(
        'invalid-input',
        `Debes confirmar explícitamente el envío a ${seal.host} con tu propia API key (puede facturarse en tu cuenta).`,
      );
    }
    if (seal.dataLeavesDevice) {
      const hits = findOutboundPrivateData([{ source: 'prompt', text: prompt }]);
      if (hits.length > 0) {
        throw new VisualStudioError('unsafe-source', describeOutboundBlock(hits));
      }
    }

    const { rawRel, existingExt } = prevalidateGeneratedRelativePath(
      projectRoot,
      input.relativePath,
      control.createOnly === true,
    );

    let generated;
    try {
      generated = await apiConnections.generateImage({
        connectionId,
        model,
        prompt,
        protocol: input.protocol,
        size: input.size,
        aspectRatio: input.aspectRatio,
        expected: { host: seal.host, accountKey: seal.accountKey },
        ...(control.signal ? { signal: control.signal } : {}),
      });
    } catch (error) {
      control.signal?.throwIfAborted();
      throw new VisualStudioError(
        'provider-error',
        error instanceof Error ? error.message : 'No se pudo generar la imagen con la conexión API.',
      );
    }
    control.signal?.throwIfAborted();

    if (generated.buffer.length > visualStudioLimits.maxImageBytes) {
      throw new VisualStudioError(
        'payload-too-large',
        `La imagen generada supera el límite seguro de ${Math.round(visualStudioLimits.maxImageBytes / (1024 * 1024))} MB.`,
      );
    }

    const effectiveModel = generated.model || model;
    const persisted = await deps.withLock(async () => {
      control.signal?.throwIfAborted();
      const current = await deps.resolveProjectRoot(projectId, input);
      if (current.projectRoot !== projectRoot) {
        throw new VisualStudioError('unsafe-source', 'La carpeta del proyecto cambió durante la generación.');
      }
      return await persistGeneratedImageAsset({
        projectId,
        projectRoot,
        rawRel,
        existingExt,
        normalizedAssetKey,
        buffer: generated.buffer,
        format: generated.format,
        sha256: generated.sha256,
        provenance: `API (${generated.connectionLabel} · ${effectiveModel} · ${generated.protocolUsed})`,
        notes:
          trimmedNotes ??
          (generated.revisedPrompt ? `Prompt revisado: ${generated.revisedPrompt.slice(0, 420)}` : null),
        createOnly: control.createOnly === true,
        now: deps.now,
        loadState: deps.loadState,
        refreshAllStaleFlags: deps.refreshAllStaleFlags,
        saveState: deps.saveState,
      });
    });

    return {
      ...persisted,
      model: effectiveModel,
      protocolUsed: generated.protocolUsed,
      host: generated.host,
      dataLeavesDevice: generated.dataLeavesDevice,
      revisedPrompt: generated.revisedPrompt,
    };
  });
}

export async function executeCodexImage(
  deps: VisualGenerationDeps,
  input: GenerateCodexImageInput,
  control: VisualGenerationControl,
): Promise<GenerateCodexImageResult> {
  return deps.withGenerationLock(async () => {
    control.signal?.throwIfAborted();
    const generateCodexImage = deps.generateCodexImage;
    if (!generateCodexImage) {
      throw new VisualStudioError(
        'not-configured',
        'La generación de imágenes con Codex no está configurada en Estudio Visual.',
      );
    }

    const { projectId, projectRoot } = await deps.resolveProjectRoot(input?.projectId, input);
    const prompt = requireNonEmptyText(input.prompt, 4000, 'prompt');

    let model: string | undefined;
    if (input.model !== undefined) {
      if (typeof input.model !== 'string') {
        throw new VisualStudioError('invalid-input', 'model debe ser texto.');
      }
      const trimmedModel = input.model.trim();
      if (trimmedModel) {
        if (!/^[a-zA-Z0-9._:/-]{1,128}$/.test(trimmedModel) || trimmedModel.startsWith('-')) {
          throw new VisualStudioError('invalid-input', 'Identificador de modelo Codex inválido.');
        }
        model = trimmedModel;
      }
    }

    const { trimmedNotes, normalizedAssetKey } = normalizeNotesAndAssetKey(input.notes, input.assetKey);
    const { rawRel, existingExt } = prevalidateGeneratedRelativePath(
      projectRoot,
      input.relativePath,
      control.createOnly === true,
    );

    const hits = findOutboundPrivateData([{ source: 'prompt', text: prompt }]);
    if (hits.length > 0) {
      throw new VisualStudioError('unsafe-source', describeOutboundBlock(hits));
    }

    let generated: CodexGeneratedImagePayload;
    try {
      generated = await generateCodexImage({
        projectRoot,
        prompt,
        ...(model ? { model } : {}),
        ...(control.signal ? { signal: control.signal } : {}),
      });
    } catch (error) {
      control.signal?.throwIfAborted();
      if (error instanceof VisualStudioError) throw error;
      throw new VisualStudioError(
        'provider-error',
        error instanceof Error ? error.message : 'No se pudo generar la imagen con Codex.',
      );
    }

    if (generated.buffer.length > visualStudioLimits.maxImageBytes) {
      throw new VisualStudioError(
        'payload-too-large',
        `La imagen generada supera el límite seguro de ${Math.round(visualStudioLimits.maxImageBytes / (1024 * 1024))} MB.`,
      );
    }

    let inspected;
    try {
      inspected = inspectImageBuffer(generated.buffer, '<codex-generated-image>');
    } catch (error) {
      throw new VisualStudioError(
        'unsupported-format',
        error instanceof Error ? error.message : 'La imagen devuelta por Codex no es válida.',
      );
    }

    const effectiveModel = generated.model || model || 'codex';
    const persisted = await deps.withLock(async () => {
      control.signal?.throwIfAborted();
      const current = await deps.resolveProjectRoot(projectId, input);
      if (current.projectRoot !== projectRoot) {
        throw new VisualStudioError('unsafe-source', 'La carpeta del proyecto cambió durante la generación.');
      }
      return await persistGeneratedImageAsset({
        projectId,
        projectRoot,
        rawRel,
        existingExt,
        normalizedAssetKey,
        buffer: generated.buffer,
        format: inspected.format,
        sha256: inspected.sha256,
        provenance: `Codex suscripción (${effectiveModel} · sin API facturada)`,
        notes:
          trimmedNotes ??
          (generated.revisedPrompt ? `Prompt revisado: ${generated.revisedPrompt.slice(0, 420)}` : null),
        createOnly: control.createOnly === true,
        now: deps.now,
        loadState: deps.loadState,
        refreshAllStaleFlags: deps.refreshAllStaleFlags,
        saveState: deps.saveState,
      });
    });

    return {
      ...persisted,
      model: effectiveModel,
      cliVersion: generated.cliVersion,
      usesBilledApi: false,
      revisedPrompt: generated.revisedPrompt,
      generationId: generated.generationId,
    };
  });
}

export async function executeAutoImage(
  deps: VisualGenerationDeps & {
    generateViaApi: (input: GenerateApiImageInput, control?: VisualGenerationControl) => Promise<GenerateApiImageResult>;
    generateViaCodex: (input: GenerateCodexImageInput, control?: VisualGenerationControl) => Promise<GenerateCodexImageResult>;
  },
  input: GenerateAutoImageInput,
  control: Pick<VisualGenerationControl, 'signal'>,
): Promise<GenerateAutoImageResult> {
  const signal = control.signal;
  signal?.throwIfAborted();
  if (!isPlainObject(input)) {
    throw new VisualStudioError('invalid-input', 'La solicitud de imagen debe ser un objeto.');
  }
  if ('projectRoot' in input) {
    throw new VisualStudioError(
      'unsafe-source',
      'No se admite projectRoot en la entrada; especifica únicamente un projectId autorizado.',
    );
  }
  if (Object.keys(input).some(key => !AUTO_IMAGE_INPUT_KEYS.has(key))) {
    throw new VisualStudioError('invalid-input', 'La solicitud de imagen contiene campos no admitidos.');
  }
  const projectId = requireNonEmptyText(input.projectId, 200, 'projectId');
  const prompt = requireNonEmptyText(input.prompt, 4000, 'prompt');
  const preferredRoute = input.preferredRoute;
  if (preferredRoute !== undefined && (typeof preferredRoute !== 'string' || !AUTO_IMAGE_ROUTES.has(preferredRoute))) {
    throw new VisualStudioError('invalid-input', 'preferredRoute debe ser "codex-subscription" o "user-api".');
  }
  if (input.allowBilledApiFallback !== undefined && typeof input.allowBilledApiFallback !== 'boolean') {
    throw new VisualStudioError('invalid-input', 'allowBilledApiFallback debe ser booleano.');
  }
  if (input.createOnly !== undefined && typeof input.createOnly !== 'boolean') {
    throw new VisualStudioError('invalid-input', 'createOnly debe ser booleano.');
  }
  if (input.size !== undefined && !(apiImageSizes as readonly string[]).includes(input.size)) {
    throw new VisualStudioError('invalid-input', 'Tamaño de imagen inválido.');
  }
  if (input.aspectRatio !== undefined && !(apiImageAspectRatios as readonly string[]).includes(input.aspectRatio)) {
    throw new VisualStudioError('invalid-input', 'Relación de aspecto inválida.');
  }
  const apiPreference = input.apiPreference;
  if (apiPreference !== undefined) {
    if (!isPlainObject(apiPreference) || Object.keys(apiPreference).some(key => !AUTO_IMAGE_API_PREFERENCE_KEYS.has(key))) {
      throw new VisualStudioError('invalid-input', 'La preferencia de conexión API no es válida.');
    }
    requireNonEmptyText(apiPreference.connectionId, 120, 'apiPreference.connectionId');
    requireNonEmptyText(apiPreference.model, 160, 'apiPreference.model');
    if (apiPreference.protocol !== undefined && !(apiImageProtocols as readonly string[]).includes(apiPreference.protocol)) {
      throw new VisualStudioError('invalid-input', 'Protocolo de generación de imagen inválido.');
    }
    if (
      apiPreference.acknowledgeExternalBilling !== undefined &&
      typeof apiPreference.acknowledgeExternalBilling !== 'boolean'
    ) {
      throw new VisualStudioError('invalid-input', 'acknowledgeExternalBilling debe ser booleano.');
    }
  }
  // Errores de entrada comunes a todas las rutas: se rechazan antes de intentar ninguna.
  const { projectRoot } = await deps.resolveProjectRoot(projectId);
  const { rawRel, existingExt } = prevalidateGeneratedRelativePath(projectRoot, input.relativePath);
  normalizeNotesAndAssetKey(input.notes, input.assetKey);
  const createOnly = input.createOnly === true;
  if (createOnly && rawRel) {
    if (rawRel.split(/[\\/]+/).some(unsafeAgentSegment)) {
      throw new VisualStudioError(
        'unsafe-source',
        'Un agente no puede guardar imágenes en carpetas ocultas o reservadas del proyecto.',
      );
    }
    // El destino final depende del formato que devuelva el proveedor: se comprueban todas las variantes posibles.
    // Es solo un aviso temprano; la garantía es la escritura exclusiva al persistir.
    const base = existingExt ? rawRel.slice(0, -existingExt.length) : rawRel;
    const candidates = [rawRel, ...['.png', '.jpg', '.jpeg', '.webp'].map(ext => base + ext)];
    if (candidates.some(candidate => existsSync(resolve(projectRoot, candidate)))) {
      throw new VisualStudioError(
        'invalid-input',
        'Ya existe un archivo en esa ruta del proyecto; elige otro nombre para la imagen nueva.',
      );
    }
  }

  const attempts: GenerateAutoImageAttempt[] = [];
  const record = (attempt: GenerateAutoImageAttempt) => {
    attempts.push(attempt);
  };
  const codexModel = typeof input.codexModel === 'string' && input.codexModel.trim() ? input.codexModel.trim() : null;
  const generation: VisualGenerationControl = { ...(signal ? { signal } : {}), createOnly };
  // La suscripción de Codex no recibe tamaño ni proporción como parámetros: se le piden en el propio prompt.
  const formatHint = [
    input.aspectRatio !== undefined ? `relación de aspecto ${input.aspectRatio}` : '',
    input.size !== undefined ? `tamaño ${input.size} píxeles` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const codexPrompt = formatHint ? `${prompt}\n\nFormato solicitado: ${formatHint}.` : prompt;

  const tryCodex = async (): Promise<GenerateAutoImageResult | null> => {
    let available = false;
    try {
      available = !!deps.generateCodexImage && deps.getDelegatedStatus().status === 'available-via-codex-desktop';
    } catch {
      available = false;
    }
    if (!available) {
      record({
        route: 'codex-subscription',
        model: codexModel,
        status: 'skipped',
        reason: 'La suscripción de Codex no está disponible en este equipo.',
      });
      return null;
    }
    if (codexPrompt.length > 4000) {
      record({
        route: 'codex-subscription',
        model: codexModel,
        status: 'skipped',
        reason: 'El prompt con el formato solicitado supera 4000 caracteres.',
      });
      return null;
    }
    try {
      const result = await deps.generateViaCodex(
        {
          projectId,
          prompt: codexPrompt,
          ...(codexModel ? { model: codexModel } : {}),
          ...(input.relativePath !== undefined ? { relativePath: input.relativePath } : {}),
          ...(input.assetKey !== undefined ? { assetKey: input.assetKey } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        },
        generation,
      );
      record({ route: 'codex-subscription', model: result.model, status: 'succeeded', reason: null });
      return {
        snapshot: result.snapshot,
        asset: result.asset,
        version: result.version,
        status: result.status,
        relativePath: result.relativePath,
        routeUsed: 'codex-subscription',
        model: result.model,
        usesBilledApi: false,
        revisedPrompt: result.revisedPrompt,
        attempts,
      };
    } catch (error) {
      // Cancelado: no se intenta ninguna otra ruta.
      signal?.throwIfAborted();
      record({
        route: 'codex-subscription',
        model: codexModel,
        status: 'failed',
        reason: sanitizeAttemptReason(error, prompt),
      });
      return null;
    }
  };

  const tryApi = async (explicitRoute: boolean): Promise<GenerateAutoImageResult | null> => {
    const apiConnections = deps.apiConnections;
    if (!apiConnections) {
      record({
        route: 'user-api',
        model: apiPreference?.model ?? null,
        status: 'skipped',
        reason: 'El servicio de Conexiones por API no está conectado.',
      });
      return null;
    }
    let connectionId: string;
    let model: string;
    if (apiPreference) {
      connectionId = apiPreference.connectionId.trim();
      model = apiPreference.model.trim();
    } else if (explicitRoute) {
      record({
        route: 'user-api',
        model: null,
        status: 'skipped',
        reason: 'Elige una conexión API y un modelo para usar esta ruta.',
      });
      return null;
    } else {
      // Sin preferencia explícita solo se admite una conexión local cuyo tráfico no sale del equipo.
      let local: { id: string; enabledModels: string[] } | undefined;
      try {
        const snapshot = await apiConnections.getSnapshot();
        local = snapshot.connections.find(c => c.dataLeavesDevice === false && c.enabledModels.length > 0);
      } catch {
        local = undefined;
      }
      if (!local) {
        record({
          route: 'user-api',
          model: null,
          status: 'skipped',
          reason: 'No hay una conexión API elegida por el usuario ni una conexión local habilitada.',
        });
        return null;
      }
      connectionId = local.id;
      model = local.enabledModels[0]!;
    }
    const seal = apiConnections.seal(connectionId);
    if (!seal) {
      record({
        route: 'user-api',
        model,
        status: 'skipped',
        reason: 'La conexión API no existe o no tiene una llave válida configurada.',
      });
      return null;
    }
    if (!apiPreference && seal.dataLeavesDevice !== false) {
      record({ route: 'user-api', model, status: 'skipped', reason: BILLING_CONSENT_REQUIRED });
      return null;
    }
    if (!seal.enabledModels.includes(model)) {
      record({
        route: 'user-api',
        model,
        status: 'skipped',
        reason: 'El modelo elegido no está habilitado en esa conexión.',
      });
      return null;
    }
    if (seal.dataLeavesDevice) {
      const acknowledged = apiPreference?.acknowledgeExternalBilling === true;
      const consented = explicitRoute ? acknowledged : acknowledged && input.allowBilledApiFallback === true;
      if (!consented) {
        record({ route: 'user-api', model, status: 'skipped', reason: BILLING_CONSENT_REQUIRED });
        return null;
      }
    }
    try {
      const result = await deps.generateViaApi(
        {
          projectId,
          connectionId,
          model,
          prompt,
          ...(apiPreference?.protocol !== undefined ? { protocol: apiPreference.protocol } : {}),
          ...(input.size !== undefined ? { size: input.size } : {}),
          ...(input.aspectRatio !== undefined ? { aspectRatio: input.aspectRatio } : {}),
          ...(input.relativePath !== undefined ? { relativePath: input.relativePath } : {}),
          ...(input.assetKey !== undefined ? { assetKey: input.assetKey } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(seal.dataLeavesDevice ? { acknowledgeExternalBilling: true } : {}),
        },
        generation,
      );
      record({ route: 'user-api', model: result.model, status: 'succeeded', reason: null });
      return {
        snapshot: result.snapshot,
        asset: result.asset,
        version: result.version,
        status: result.status,
        relativePath: result.relativePath,
        routeUsed: 'user-api',
        model: result.model,
        usesBilledApi: result.dataLeavesDevice,
        revisedPrompt: result.revisedPrompt,
        attempts,
      };
    } catch (error) {
      signal?.throwIfAborted();
      record({
        route: 'user-api',
        model,
        status: 'failed',
        reason: sanitizeAttemptReason(error, prompt),
      });
      return null;
    }
  };

  const order = preferredRoute === 'user-api' ? [() => tryApi(true), tryCodex] : [tryCodex, () => tryApi(false)];
  for (const attempt of order) {
    signal?.throwIfAborted();
    const result = await attempt();
    if (result) return result;
  }

  const summary = attempts
    .map(a => `${a.route === 'codex-subscription' ? 'Codex suscripción' : 'API del usuario'}: ${a.reason ?? 'sin detalle'}`)
    .join(' · ');
  throw new VisualStudioError(
    attempts.some(a => a.status === 'failed') ? 'provider-error' : 'not-configured',
    `No se pudo generar la imagen con ninguna ruta disponible. ${summary}`.slice(0, 900),
  );
}
