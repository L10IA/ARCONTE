import {
  lienzoActors,
  lienzoConnectorKinds,
  lienzoExportTargets,
  lienzoLimits,
  type ApplyLienzoOperationsInput,
  type CompileLienzoDocumentInput,
  type CreateLienzoDocumentInput,
  type LienzoActor,
  type LienzoCanvaImportInput,
  type LienzoChangeEvent,
  type LienzoConnectorKind,
  type LienzoDocument,
  type LienzoDocumentRefInput,
  type LienzoElevenLabsSfxInput,
  type LienzoElevenLabsSpeechInput,
  type LienzoExportTarget,
  type LienzoFigmaImportInput,
  type LienzoHiggsfieldPollInput,
  type LienzoHiggsfieldSubmitInput,
  type LienzoOperation,
  type LienzoTouchedTargets,
  type PrototypeRevisionInput,
  type SavePrototypeStudioInput,
  type SetLienzoConnectorSecretInput,
} from '../../../../../packages/contracts/src/lienzo.ts';
import { inspectImageBuffer } from '../../../../../packages/core/src/image-capability.ts';
import { compileLienzoDocument } from '../../../../../packages/core/src/lienzo-codegen.ts';
import {
  buildLienzoAudioOperations,
  generateElevenLabsSfx,
  pollHiggsfieldVideoJob,
  submitHiggsfieldVideoJob,
  synthesizeElevenLabsSpeech,
} from '../../../../../packages/core/src/lienzo-connectors-api.ts';
import type { LienzoConnectorVault } from '../../../../../packages/core/src/lienzo-connectors-vault.ts';
import { importCanvaDesign, importFigmaFrame } from '../../../../../packages/core/src/lienzo-import-connectors.ts';
import { LienzoError, type LienzoService } from '../../../../../packages/core/src/lienzo-service.ts';
import { rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';
import { prepareProjectAssetDirectory, saveProjectAssetByContent } from './lienzo-connector-assets.ts';

/**
 * Dónde se guardan los archivos que traen los conectores. Sin este almacén las
 * operaciones de pago y las importaciones se rechazan antes de salir a la red:
 * antes el audio y las imágenes se descargaban, se anotaban en el documento y
 * se descartaban, así que el documento apuntaba a archivos que no existían.
 */
export interface LienzoConnectorAssetStore {
  /** Carpeta local del proyecto, o null si el proyecto no tiene una. */
  getProjectRoot(projectId: string): string | null;
  /** Registra una imagen de mapa de bits en la galería del proyecto para que LIENZO pueda mostrarla. */
  registerImage?(
    project: { id: string; root: string },
    image: { content: Buffer; sha256: string; format: ReturnType<typeof inspectImageBuffer>['format'] },
    name: string,
    provenance: string,
  ): Promise<{ asset: { relativePath: string; currentSha256: string } }>;
}

/** Todo lo que llega por IPC desde la ventana se atribuye a la persona usuaria. */
const IPC_ACTOR: LienzoActor = 'user';

const CHANGE_KINDS = new Set<LienzoChangeEvent['kind']>(['created', 'operations', 'undo', 'redo', 'deleted', 'conflict']);
const TOUCHED_KEYS = ['frameIds', 'nodeIds', 'trackIds', 'clipIds', 'tokenIds'] as const;

/**
 * Copia acotada de un aviso de cambio para enviarlo al renderer: solo metadatos
 * (ids, revisión, actor, tipo), nunca el documento. Devuelve null si no es válido.
 */
export function toLienzoChangePayload(event: LienzoChangeEvent): LienzoChangeEvent | null {
  if (!event || typeof event !== 'object') return null;
  if (typeof event.projectId !== 'string' || typeof event.documentId !== 'string') return null;
  if (!Number.isSafeInteger(event.revision) || !CHANGE_KINDS.has(event.kind)) return null;
  if (!(lienzoActors as readonly string[]).includes(event.actor) || typeof event.updatedAt !== 'string') return null;
  const payload: LienzoChangeEvent = {
    projectId: event.projectId.slice(0, 1000),
    documentId: event.documentId.slice(0, 128),
    revision: event.revision,
    actor: event.actor,
    kind: event.kind,
    updatedAt: event.updatedAt.slice(0, 40),
  };
  if (event.touched && typeof event.touched === 'object') {
    const touched: LienzoTouchedTargets = {};
    for (const key of TOUCHED_KEYS) {
      const ids = event.touched[key];
      if (Array.isArray(ids)) touched[key] = ids.filter((id): id is string => typeof id === 'string').slice(0, 600);
    }
    payload.touched = touched;
  }
  return payload;
}

const ALLOWED_METHODS = new Set([
  'getPrototypeStudio',
  'savePrototypeStudio',
  'undoPrototypeStudio',
  'redoPrototypeStudio',
  'listDocuments',
  'createDocument',
  'getDocument',
  'applyOperations',
  'undo',
  'redo',
  'deleteDocument',
  'compileDocument',
  'listConnectors',
  'setConnectorSecret',
  'deleteConnectorSecret',
  'synthesizeElevenLabsSpeech',
  'generateElevenLabsSfx',
  'submitHiggsfieldVideoJob',
  'pollHiggsfieldVideoJob',
  'importFigmaFrame',
  'importCanvaDesign',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function sanitizeLienzoIpcError(error: unknown): Error {
  const sanitized = sanitizeIpcError(error, 'No se pudo completar la operación en LIENZO.');
  if (sanitized instanceof LienzoError) {
    return new Error(sanitized.message);
  }
  const message = sanitized.message
    ? sanitized.message.slice(0, 320)
    : 'No se pudo completar la operación en LIENZO.';
  return new Error(message);
}

export function createLienzoHandler(
  service: Pick<
    LienzoService,
    'listDocuments' | 'createDocument' | 'getDocument' | 'applyOperations' | 'undo' | 'redo' | 'deleteDocument'
    | 'getPrototypeStudio' | 'savePrototypeStudio' | 'undoPrototypeStudio' | 'redoPrototypeStudio'
  >,
  getKnownProjectIds?: () => readonly string[],
  connectorVault?: Pick<LienzoConnectorVault, 'listConnectors' | 'getConnectorMeta' | 'setSecret' | 'getSecret' | 'deleteSecret'>,
  assetStore?: LienzoConnectorAssetStore,
) {
  const assertProjectKnown = (projectId: unknown, requireRegistration = false): string => {
    if (typeof projectId !== 'string' || !projectId.trim() || projectId.length > 1000) {
      throw new Error('Selecciona un proyecto válido.');
    }
    const known = getKnownProjectIds?.();
    if ((requireRegistration || known?.length) && !known?.includes(projectId)) {
      throw new Error('El proyecto seleccionado no está registrado en ARCONTE.');
    }
    return projectId;
  };

  const assertDocumentId = (documentId: unknown): string => {
    if (typeof documentId !== 'string' || !documentId.trim() || documentId.length > 128) {
      throw new Error('Identificador de documento inválido.');
    }
    return documentId;
  };

  /** Carpeta del proyecto lista para recibir el archivo; se comprueba antes de gastar o descargar. */
  const requireAssetRoot = (projectId: string, relativeDirectory: string, what: string): string => {
    const root = assetStore?.getProjectRoot(projectId) ?? null;
    if (!root) throw new Error(`Selecciona un proyecto con carpeta local para guardar ${what}.`);
    try {
      prepareProjectAssetDirectory(root, relativeDirectory);
    } catch {
      throw new Error(`No se puede escribir en la carpeta del proyecto para guardar ${what}. Revisa sus permisos.`);
    }
    return root;
  };

  /** Rechaza antes de la llamada de pago lo que el documento ya no podría recibir. */
  const assertRoom = (doc: LienzoDocument, need: { tracks?: number; clips?: number; frames?: number; nodes?: number }): void => {
    if (doc.tracks.length + (need.tracks ?? 0) > lienzoLimits.maxTracksPerDocument) {
      throw new Error('El documento ya tiene el máximo de pistas. Elimina una pista antes de continuar; no se hizo ninguna llamada al proveedor.');
    }
    if (doc.clips.length + (need.clips ?? 0) > lienzoLimits.maxClipsPerDocument) {
      throw new Error('El documento ya tiene el máximo de clips. Elimina clips antes de continuar; no se hizo ninguna llamada al proveedor.');
    }
    if (doc.frames.length + (need.frames ?? 0) > lienzoLimits.maxFramesPerDocument) {
      throw new Error('El documento ya tiene el máximo de marcos. Elimina un marco antes de importar.');
    }
    if (doc.nodes.length + (need.nodes ?? 0) > lienzoLimits.maxNodesPerDocument) {
      throw new Error('El documento ya tiene el máximo de elementos. Elimina elementos antes de importar.');
    }
  };

  const saveAsset = (root: string, relativePath: string, bytes: Uint8Array, sha256: string, what: string): void => {
    try {
      saveProjectAssetByContent(root, relativePath, bytes, sha256);
    } catch {
      throw new Error(`No se pudo guardar ${what} en la carpeta del proyecto. Revisa sus permisos; el documento no se modificó.`);
    }
  };

  /** Aplica las operaciones; si fallan, deja claro que el archivo ya está guardado para no repetir el gasto. */
  const applyWithSavedAsset = async (projectId: string, documentId: string, operations: LienzoOperation[], relativePath: string) => {
    try {
      return await service.applyOperations({ projectId, documentId, actor: IPC_ACTOR, operations });
    } catch (cause) {
      const detail = cause instanceof LienzoError ? ` (${cause.message})` : '';
      throw new Error(`El archivo quedó guardado en ${relativePath}, pero no se pudo añadir al documento${detail}. No hace falta generarlo de nuevo.`);
    }
  };

  /** Guarda lo importado: las imágenes de mapa de bits van a la galería; el resto, a su ruta por contenido. */
  const storeImportedAsset = async (
    project: { id: string; root: string },
    imported: { asset: { bytes: Buffer; sha256: string }; assetRelativePath: string; operations: LienzoOperation[] },
    name: string,
    provenance: string,
  ): Promise<{ operations: LienzoOperation[]; relativePath: string }> => {
    const isVector = imported.assetRelativePath.endsWith('.svg');
    const isVideo = imported.assetRelativePath.endsWith('.mp4');
    if (isVector || isVideo || !assetStore?.registerImage) {
      saveAsset(project.root, imported.assetRelativePath, imported.asset.bytes, imported.asset.sha256, 'el archivo importado');
      return { operations: imported.operations, relativePath: imported.assetRelativePath };
    }
    let format: ReturnType<typeof inspectImageBuffer>['format'];
    try {
      format = inspectImageBuffer(imported.asset.bytes, name).format;
    } catch {
      throw new Error('El archivo descargado no es una imagen PNG, JPEG o WebP válida; el documento no se modificó.');
    }
    const { asset } = await assetStore.registerImage(project, { content: imported.asset.bytes, sha256: imported.asset.sha256, format }, name, provenance);
    const operations = imported.operations.map((operation): LienzoOperation => operation.type === 'add-node' && operation.node.kind === 'image'
      ? { ...operation, node: { ...operation.node, imageRelativePath: asset.relativePath, imageSha256: asset.currentSha256 } }
      : operation);
    return { operations, relativePath: asset.relativePath };
  };

  return async (method: unknown, input?: unknown): Promise<unknown> => {
    if (typeof method !== 'string' || !ALLOWED_METHODS.has(method)) {
      throw new Error('Operación de LIENZO desconocida.');
    }
    try {
      rejectUnsafeIpcInput(input, [], {
        onError: msg => new Error(`${msg} (propiedad no permitida)`),
      });
      switch (method) {
        case 'getPrototypeStudio':
          return await service.getPrototypeStudio(assertProjectKnown(input, true));
        case 'savePrototypeStudio':
        case 'undoPrototypeStudio':
        case 'redoPrototypeStudio': {
          if (!isPlainObject(input)) throw new Error('La solicitud de prototipos no es válida.');
          assertProjectKnown(input.projectId, true);
          if (method === 'savePrototypeStudio') return await service.savePrototypeStudio(input as unknown as SavePrototypeStudioInput);
          return await service[method](input as unknown as PrototypeRevisionInput);
        }
        case 'listDocuments': {
          const projectId = assertProjectKnown(input);
          return await service.listDocuments(projectId);
        }
        case 'createDocument': {
          if (!isPlainObject(input)) throw new Error('Entrada inválida para crear documento en LIENZO.');
          assertProjectKnown(input.projectId);
          return await service.createDocument(input as unknown as CreateLienzoDocumentInput);
        }
        case 'getDocument': {
          if (!isPlainObject(input)) throw new Error('Referencia de documento inválida.');
          const ref = input as unknown as LienzoDocumentRefInput;
          assertProjectKnown(ref.projectId);
          return await service.getDocument(ref.projectId, ref.documentId);
        }
        case 'applyOperations': {
          if (!isPlainObject(input)) throw new Error('Entrada inválida para aplicar operaciones en LIENZO.');
          assertProjectKnown(input.projectId);
          // La ventana solo habla en nombre de la persona usuaria: nunca se confía
          // en un `actor` enviado por IPC, aunque intente suplantar a un agente.
          return await service.applyOperations({
            ...(input as unknown as ApplyLienzoOperationsInput),
            actor: IPC_ACTOR,
          });
        }
        case 'undo': {
          if (!isPlainObject(input)) throw new Error('Referencia de documento inválida.');
          const ref = input as unknown as LienzoDocumentRefInput;
          assertProjectKnown(ref.projectId);
          return await service.undo(ref.projectId, ref.documentId, IPC_ACTOR);
        }
        case 'redo': {
          if (!isPlainObject(input)) throw new Error('Referencia de documento inválida.');
          const ref = input as unknown as LienzoDocumentRefInput;
          assertProjectKnown(ref.projectId);
          return await service.redo(ref.projectId, ref.documentId, IPC_ACTOR);
        }
        case 'deleteDocument': {
          if (!isPlainObject(input)) throw new Error('Referencia de documento inválida.');
          const ref = input as unknown as LienzoDocumentRefInput;
          assertProjectKnown(ref.projectId);
          return await service.deleteDocument(ref.projectId, ref.documentId);
        }
        case 'compileDocument': {
          if (!isPlainObject(input)) throw new Error('Entrada inválida para compilar documento de LIENZO.');
          const req = input as unknown as CompileLienzoDocumentInput;
          assertProjectKnown(req.projectId);
          if (typeof req.documentId !== 'string' || !req.documentId.trim() || req.documentId.length > 128) {
            throw new Error('Identificador de documento inválido.');
          }
          if (typeof req.target !== 'string' || !(lienzoExportTargets as readonly string[]).includes(req.target)) {
            throw new Error('Destino de compilación inválido. Usa html-css o react-tailwind.');
          }
          const frameId = req.frameId === undefined || req.frameId === null
            ? null
            : typeof req.frameId === 'string' && req.frameId.trim().length <= 128
              ? req.frameId.trim()
              : (() => { throw new Error('frameId inválido.'); })();
          const componentName = req.componentName === undefined
            ? undefined
            : typeof req.componentName === 'string' && req.componentName.length <= 64
              ? req.componentName
              : (() => { throw new Error('componentName inválido.'); })();
          const doc = await service.getDocument(req.projectId, req.documentId);
          return compileLienzoDocument(doc, {
            target: req.target as LienzoExportTarget,
            frameId,
            componentName,
          });
        }
        case 'listConnectors': {
          if (!connectorVault) return [];
          return connectorVault.listConnectors();
        }
        case 'setConnectorSecret': {
          if (!connectorVault) throw new Error('Bóveda de conectores no disponible en esta sesión.');
          if (!isPlainObject(input)) throw new Error('Entrada inválida para guardar credencial de conector.');
          const req = input as unknown as SetLienzoConnectorSecretInput;
          return connectorVault.setSecret({
            provider: req.provider,
            label: req.label,
            authMode: req.authMode,
            secret: req.secret,
            scopes: req.scopes,
            expiresAt: req.expiresAt,
          });
        }
        case 'deleteConnectorSecret': {
          if (!connectorVault) throw new Error('Bóveda de conectores no disponible en esta sesión.');
          if (typeof input !== 'string' || !(lienzoConnectorKinds as readonly string[]).includes(input)) {
            throw new Error('Proveedor de conector inválido.');
          }
          const provider = input as LienzoConnectorKind;
          return { deleted: connectorVault.deleteSecret(provider), provider };
        }
        case 'synthesizeElevenLabsSpeech': {
          if (!connectorVault) throw new Error('Bóveda de conectores no disponible en esta sesión.');
          if (!isPlainObject(input)) throw new Error('Entrada inválida para ElevenLabs.');
          const req = input as unknown as LienzoElevenLabsSpeechInput;
          const projectId = assertProjectKnown(req.projectId);
          const documentId = assertDocumentId(req.documentId);
          const secret = connectorVault.getSecret('elevenlabs');
          if (!secret) throw new Error('Configura tu API key de ElevenLabs en el cajón de Conectores.');
          // Todo lo que puede fallar en local se comprueba antes de la llamada de pago.
          const before = await service.getDocument(projectId, documentId);
          assertRoom(before, { tracks: 2, clips: 1 });
          const root = requireAssetRoot(projectId, 'assets/lienzo/audio', 'el audio');
          const result = await synthesizeElevenLabsSpeech({
            secret,
            voiceId: req.voiceId,
            text: req.text,
            modelId: req.modelId,
            consent: req.consent,
          });
          saveAsset(root, result.assetRelativePath, result.audioBytes, result.sha256, 'el audio generado');
          // Los subtítulos que no caben no deben impedir insertar un audio ya pagado.
          const clipRoom = lienzoLimits.maxClipsPerDocument - before.clips.length - 1;
          const subtitles = result.subtitles.length <= clipRoom ? result.subtitles : [];
          const operations = subtitles.length === result.subtitles.length
            ? result.operations
            : buildLienzoAudioOperations(result.sha256, result.durationSec, result.assetRelativePath);
          const document = await applyWithSavedAsset(projectId, documentId, operations, result.assetRelativePath);
          return {
            document,
            sha256: result.sha256,
            durationSec: result.durationSec,
            subtitleCount: subtitles.length,
            assetRelativePath: result.assetRelativePath,
          };
        }
        case 'generateElevenLabsSfx': {
          if (!connectorVault) throw new Error('Bóveda de conectores no disponible en esta sesión.');
          if (!isPlainObject(input)) throw new Error('Entrada inválida para ElevenLabs SFX.');
          const req = input as unknown as LienzoElevenLabsSfxInput;
          const projectId = assertProjectKnown(req.projectId);
          const documentId = assertDocumentId(req.documentId);
          const secret = connectorVault.getSecret('elevenlabs');
          if (!secret) throw new Error('Configura tu API key de ElevenLabs en el cajón de Conectores.');
          assertRoom(await service.getDocument(projectId, documentId), { tracks: 1, clips: 1 });
          const root = requireAssetRoot(projectId, 'assets/lienzo/audio', 'el audio');
          const result = await generateElevenLabsSfx({
            secret,
            text: req.text,
            durationSec: req.durationSec,
            consent: req.consent,
          });
          saveAsset(root, result.assetRelativePath, result.audioBytes, result.sha256, 'el audio generado');
          const document = await applyWithSavedAsset(projectId, documentId, result.operations, result.assetRelativePath);
          return {
            document,
            sha256: result.sha256,
            durationSec: result.durationSec,
            assetRelativePath: result.assetRelativePath,
          };
        }
        case 'submitHiggsfieldVideoJob': {
          if (!connectorVault) throw new Error('Bóveda de conectores no disponible en esta sesión.');
          if (!isPlainObject(input)) throw new Error('Entrada inválida para Higgsfield.');
          const req = input as unknown as LienzoHiggsfieldSubmitInput;
          const secret = connectorVault.getSecret('higgsfield');
          if (!secret) throw new Error('Configura tu API key de Higgsfield en el cajón de Conectores.');
          return await submitHiggsfieldVideoJob({
            secret,
            prompt: req.prompt,
            consent: req.consent,
          });
        }
        case 'pollHiggsfieldVideoJob': {
          if (!connectorVault) throw new Error('Bóveda de conectores no disponible en esta sesión.');
          if (!isPlainObject(input)) throw new Error('Entrada inválida para consultar Higgsfield.');
          const req = input as unknown as LienzoHiggsfieldPollInput;
          const secret = connectorVault.getSecret('higgsfield');
          if (!secret) throw new Error('Configura tu API key de Higgsfield en el cajón de Conectores.');
          return await pollHiggsfieldVideoJob({
            secret,
            jobId: req.jobId,
            consent: req.consent,
          });
        }
        case 'importFigmaFrame': {
          if (!connectorVault) throw new Error('Bóveda de conectores no disponible en esta sesión.');
          if (!isPlainObject(input)) throw new Error('Entrada inválida para importar de Figma.');
          const req = input as unknown as LienzoFigmaImportInput;
          const projectId = assertProjectKnown(req.projectId);
          const documentId = assertDocumentId(req.documentId);
          const secret = connectorVault.getSecret('figma');
          const meta = connectorVault.getConnectorMeta('figma');
          if (!secret) throw new Error('Configura tu token de Figma (PAT o OAuth) en el cajón de Conectores.');
          assertRoom(await service.getDocument(projectId, documentId), { frames: 1, nodes: 1 });
          const root = requireAssetRoot(projectId, 'assets/lienzo/connectors/figma', 'la importación');
          const imported = await importFigmaFrame({
            fileKey: req.fileKey,
            nodeId: req.nodeId,
            format: req.format === 'svg' ? 'svg' : 'png',
            scale: req.scale,
            auth: { mode: meta?.authMode === 'oauth-pkce' ? 'oauth' : 'pat', token: secret },
          });
          const stored = await storeImportedAsset({ id: projectId, root }, imported, imported.frameName, 'Importación desde Figma');
          const document = await applyWithSavedAsset(projectId, documentId, stored.operations, stored.relativePath);
          return {
            document,
            frameName: imported.frameName,
            sha256: imported.asset.sha256,
            assetRelativePath: stored.relativePath,
          };
        }
        case 'importCanvaDesign': {
          if (!connectorVault) throw new Error('Bóveda de conectores no disponible en esta sesión.');
          if (!isPlainObject(input)) throw new Error('Entrada inválida para importar de Canva.');
          const req = input as unknown as LienzoCanvaImportInput;
          const projectId = assertProjectKnown(req.projectId);
          const documentId = assertDocumentId(req.documentId);
          const secret = connectorVault.getSecret('canva');
          if (!secret) throw new Error('Configura tu token OAuth de Canva en el cajón de Conectores.');
          assertRoom(await service.getDocument(projectId, documentId), req.format === 'mp4' ? { tracks: 1, clips: 1 } : { frames: 1, nodes: 1 });
          const root = requireAssetRoot(projectId, 'assets/lienzo/connectors/canva', 'la importación');
          const imported = await importCanvaDesign({
            designId: req.designId,
            exportUrl: req.exportUrl,
            format: req.format === 'mp4' ? 'mp4' : 'png',
            oauthAccessToken: secret,
          });
          const stored = await storeImportedAsset({ id: projectId, root }, imported, imported.title, 'Importación desde Canva');
          const document = await applyWithSavedAsset(projectId, documentId, stored.operations, stored.relativePath);
          return {
            document,
            title: imported.title,
            sha256: imported.asset.sha256,
            assetRelativePath: stored.relativePath,
          };
        }
        default:
          throw new Error('Operación de LIENZO desconocida.');
      }
    } catch (error) {
      throw sanitizeLienzoIpcError(error);
    }
  };
}
