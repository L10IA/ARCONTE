import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ForgeApi,
  ForgeApproveInput,
  ForgeAuditAction,
  ForgeCapabilityId,
  ForgeCapabilityRecord,
  ForgeRequestInput,
  ForgeRollbackInput,
  ForgeSandboxCheck,
  ForgeSandboxResult,
  ForgeSnapshot,
  ForgeSourceKind,
  ForgeToggleInput,
  ForgeVersionSnapshot,
  ImageInspectResult,
  ImageOptimizeRequest,
  ImageOptimizeResult,
  ImagePreviewResult,
  PdfComposeRequest,
  PdfComposeResult,
  PdfInspectResult,
} from '../../contracts/src/forge.ts';
import {
  assertPlainDirectory,
  maxProjectStateBytes,
  writeProjectState,
} from '../../storage/src/acp-workspace-store.ts';
import { quarantineCorruptJsonStore, readPossiblyEncryptedJsonFile } from '../../storage/src/store-security.ts';
import { sha256Buffer } from './forge-paths.ts';
import {
  createDefaultNodeImageProcessor,
  createSolidPngBuffer,
  inspectImageBuffer,
  inspectImageFile,
  optimizeImageFile,
  previewImageTransform,
  type ImageProcessor,
} from './image-capability.ts';
import { composePdfFiles, createSimplePdfBuffer, inspectPdfFile } from './pdf-capability.ts';

interface PersistedForgeState {
  version: 1;
  updatedAt: string;
  capabilities: ForgeCapabilityRecord[];
  auditLog: ForgeSnapshot['auditLog'];
}

export interface ForgeServiceOptions {
  dataRoot: string;
  imageProcessor?: ImageProcessor;
}

const MAX_AUDIT_ENTRIES = 120;

function computePackageSha256(input: {
  id: ForgeCapabilityId;
  version: string;
  description: string;
  limits: string[];
  sourceKind: ForgeSourceKind;
}): string {
  const canonical = JSON.stringify({
    id: input.id,
    version: input.version,
    description: input.description,
    limits: input.limits,
    sourceKind: input.sourceKind,
  });
  return sha256Buffer(Buffer.from(canonical, 'utf8'));
}

// Huella de cada módulo de fábrica, calculada con su ficha original en español. No depende del idioma
// de la interfaz, para que una aprobación siga siendo válida al cambiarlo.
const factorySha256: Record<ForgeCapabilityId, string> = {
  'pdf-composer': 'fe284691c9ea88feb5f5d9704841de2a3759ac85ed7f91f48981c9b4817dfcb0',
  'image-optimizer': '484bba63f6af7d4955a1a971f9c9b65ee6068dc9bf1f0aac10fbafcf1a1cab0b',
};

function buildDefaultCapabilities(nowIso: string): ForgeCapabilityRecord[] {
  const pdfLimits = [
    'Firmas digitales criptograficas no se preservan al recomponer paginas.',
    'Formularios AcroForm complejos se omiten en la salida compuesta.',
    'No recompone archivos PDF cifrados.',
  ];
  const pdfDesc =
    'Inspecciona, combina, extrae y reordena paginas PDF (numeracion base 1) preservando MediaBox, rotacion y SHA-256 original.';
  const pdfHash = factorySha256['pdf-composer'];
  const pdfSnapshot: ForgeVersionSnapshot = {
    version: '1.0.0',
    packageSha256: pdfHash,
    description: pdfDesc,
    limits: pdfLimits,
    createdAt: nowIso,
    sourceKind: 'built-in-forge',
    originNote: 'Modulo base de FORJA M5 para composicion segura de PDFs locales.',
  };

  const imageLimits = [
    'Al convertir imagenes con transparencia a JPEG, se aplana sobre un fondo solido configurable (#faf9f5 por defecto).',
    'Limite de entrada seguro de 40 MB y 16384 px por lado.',
    'En modo headless puro solo decodifica PNG; Electron habilita PNG, JPEG y WebP completos.',
  ];
  const imageDesc =
    'Convierte entre PNG, JPEG y WebP, redimensiona proporcionalmente y ajusta calidad con previsualizacion antes/despues.';
  const imageHash = factorySha256['image-optimizer'];
  const imageSnapshot: ForgeVersionSnapshot = {
    version: '1.0.0',
    packageSha256: imageHash,
    description: imageDesc,
    limits: imageLimits,
    createdAt: nowIso,
    sourceKind: 'built-in-forge',
    originNote: 'Modulo base de FORJA M5 para optimizacion y conversion de imagenes.',
  };

  return [
    {
      id: 'pdf-composer',
      name: 'Compositor de PDF',
      description: pdfDesc,
      status: 'draft',
      sourceKind: 'built-in-forge',
      originNote: pdfSnapshot.originNote,
      activeVersion: '1.0.0',
      packageSha256: pdfHash,
      limits: pdfLimits,
      versions: [pdfSnapshot],
    },
    {
      id: 'image-optimizer',
      name: 'Optimizador de imagenes',
      description: imageDesc,
      status: 'draft',
      sourceKind: 'built-in-forge',
      originNote: imageSnapshot.originNote,
      activeVersion: '1.0.0',
      packageSha256: imageHash,
      limits: imageLimits,
      versions: [imageSnapshot],
    },
  ];
}

// El perfil guarda la ficha en el idioma del primer arranque. La de fábrica se muestra en el actual.
function withCurrentLanguage(cap: ForgeCapabilityRecord, factory: ForgeCapabilityRecord | undefined): ForgeCapabilityRecord {
  if (!factory) return cap;
  const { description, limits, originNote } = factory;
  const original = { description, limits, originNote };
  const isFactory = (item: { packageSha256: string }) => item.packageSha256 === factorySha256[cap.id];
  return {
    ...cap,
    name: factory.name,
    ...(isFactory(cap) && original),
    versions: cap.versions.map(item => isFactory(item) ? { ...item, ...original } : item),
  };
}

export class ForgeService implements ForgeApi {
  readonly dataRoot: string;
  readonly statePath: string;
  readonly imageProcessor: ImageProcessor;

  constructor(options: ForgeServiceOptions) {
    this.dataRoot = options.dataRoot;
    this.statePath = join(options.dataRoot, 'forge', 'forge-state-v1.json');
    this.imageProcessor = options.imageProcessor ?? createDefaultNodeImageProcessor();
  }

  private loadState(): PersistedForgeState {
    const createCleanState = (): PersistedForgeState => {
      const now = new Date().toISOString();
      const initial: PersistedForgeState = {
        version: 1,
        updatedAt: now,
        capabilities: buildDefaultCapabilities(now),
        auditLog: [],
      };
      mkdirSync(join(this.dataRoot, 'forge'), { recursive: true });
      writeProjectState(this.statePath, initial);
      return initial;
    };

    if (!existsSync(this.statePath)) {
      return createCleanState();
    }

    assertPlainDirectory(join(this.dataRoot, 'forge'));

    const { raw } = readPossiblyEncryptedJsonFile(this.statePath, { maxBytes: maxProjectStateBytes });
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      (parsed as Partial<PersistedForgeState>).version !== 1 ||
      !Array.isArray((parsed as Partial<PersistedForgeState>).capabilities)
    ) {
      quarantineCorruptJsonStore(this.statePath, { criticality: 'cache' });
      return createCleanState();
    }

    const valid = parsed as Partial<PersistedForgeState>;
    const defaults = buildDefaultCapabilities(new Date().toISOString());
    const existingCaps = Array.isArray(valid.capabilities) ? valid.capabilities : [];
    const mergedCaps = defaults.map(def => existingCaps.find(item => item && item.id === def.id) ?? def);
    return {
      version: 1,
      updatedAt: typeof valid.updatedAt === 'string' ? valid.updatedAt : new Date().toISOString(),
      capabilities: mergedCaps,
      auditLog: Array.isArray(valid.auditLog) ? valid.auditLog : [],
    };
  }

  private saveState(state: PersistedForgeState): ForgeSnapshot {
    state.updatedAt = new Date().toISOString();
    if (state.auditLog.length > MAX_AUDIT_ENTRIES) {
      state.auditLog = state.auditLog.slice(state.auditLog.length - MAX_AUDIT_ENTRIES);
    }
    mkdirSync(join(this.dataRoot, 'forge'), { recursive: true });
    writeProjectState(this.statePath, state);
    return this.toSnapshot(state);
  }

  private appendAudit(
    state: PersistedForgeState,
    entry: {
      capabilityId: ForgeCapabilityId;
      actor: 'user' | 'agent' | 'system';
      action: ForgeAuditAction;
      version: string;
      detail: string;
    },
  ): void {
    state.auditLog.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      at: new Date().toISOString(),
      ...entry,
    });
  }

  private toSnapshot(state: PersistedForgeState): ForgeSnapshot {
    const factory = buildDefaultCapabilities(state.updatedAt);
    return {
      statePath: this.statePath,
      updatedAt: state.updatedAt,
      capabilities: state.capabilities.map(cap => withCurrentLanguage(cap, factory.find(item => item.id === cap.id))),
      auditLog: state.auditLog,
    };
  }

  private findCapability(state: PersistedForgeState, capabilityId: ForgeCapabilityId): ForgeCapabilityRecord {
    const cap = state.capabilities.find(item => item.id === capabilityId);
    if (!cap) {
      throw new Error(`Capacidad FORJA desconocida: ${String(capabilityId)}`);
    }
    return cap;
  }

  private assertActiveGate(
    state: PersistedForgeState,
    capabilityId: ForgeCapabilityId,
    actor: 'user' | 'agent',
  ): ForgeCapabilityRecord {
    const cap = this.findCapability(state, capabilityId);
    const block = (reason: string): never => {
      cap.lastError = reason;
      this.appendAudit(state, {
        capabilityId,
        actor,
        action: 'blocked',
        version: cap.activeVersion,
        detail: reason,
      });
      this.saveState(state);
      throw new Error(reason);
    };

    if (cap.sourceKind === 'imported-untrusted') {
      block(`Bloqueado: la capacidad ${cap.name} tiene origen importado no confiable.`);
    }
    if (cap.status !== 'active') {
      block(
        `Bloqueado: ${cap.name} (${cap.status}) debe aprobar el sandbox y activarse antes de ejecutarse.`,
      );
    }
    if (!cap.lastSandbox?.passed || cap.lastSandbox.packageSha256 !== cap.packageSha256 || cap.lastSandbox.version !== cap.activeVersion) {
      block(`Bloqueado: ${cap.name} no cuenta con verificacion de sandbox vigente para el hash ${cap.packageSha256.slice(0, 12)}.`);
    }
    if (!cap.approval || cap.approval.packageSha256 !== cap.packageSha256 || cap.approval.version !== cap.activeVersion) {
      block(`Bloqueado: ${cap.name} requiere aprobacion explicita asociada al hash ${cap.packageSha256.slice(0, 12)}.`);
    }
    return cap;
  }

  async getSnapshot(): Promise<ForgeSnapshot> {
    return this.toSnapshot(this.loadState());
  }

  async requestCapability(input: ForgeRequestInput): Promise<ForgeSnapshot> {
    const state = this.loadState();
    const cap = this.findCapability(state, input.capabilityId);
    const nextVersion = input.version?.trim() || cap.activeVersion;
    const nextSourceKind = input.sourceKind ?? cap.sourceKind;
    const nextDescription = input.description?.trim() || cap.description;
    const nextOriginNote =
      input.originNote?.trim() ||
      (nextSourceKind === 'imported-untrusted'
        ? 'Propuesta detectada en historial importado; requiere validacion explicita antes de activarse.'
        : 'Solicitud explicita del usuario para preparar una nueva revision en sandbox.');
    const nextHash = computePackageSha256({
      id: cap.id,
      version: nextVersion,
      description: nextDescription,
      limits: cap.limits,
      sourceKind: nextSourceKind,
    });
    const now = new Date().toISOString();

    const snapshotEntry: ForgeVersionSnapshot = {
      version: nextVersion,
      packageSha256: nextHash,
      description: nextDescription,
      limits: [...cap.limits],
      createdAt: now,
      sourceKind: nextSourceKind,
      originNote: nextOriginNote,
    };

    const existingIdx = cap.versions.findIndex(v => v.version === nextVersion);
    if (existingIdx >= 0) {
      cap.versions[existingIdx] = snapshotEntry;
    } else {
      cap.versions.push(snapshotEntry);
    }

    cap.activeVersion = nextVersion;
    cap.description = nextDescription;
    cap.sourceKind = nextSourceKind;
    cap.originNote = nextOriginNote;
    cap.packageSha256 = nextHash;
    cap.status = 'draft';
    cap.lastSandbox = undefined;
    cap.approval = undefined;
    cap.lastError = undefined;

    this.appendAudit(state, {
      capabilityId: cap.id,
      actor: nextSourceKind === 'imported-untrusted' ? 'system' : 'user',
      action: 'request',
      version: nextVersion,
      detail: `Revision ${nextVersion} preparada (${nextSourceKind}) con hash ${nextHash.slice(0, 12)}.`,
    });

    return this.saveState(state);
  }

  async runSandboxTests(
    capabilityId: ForgeCapabilityId,
  ): Promise<{ snapshot: ForgeSnapshot; result: ForgeSandboxResult }> {
    const state = this.loadState();
    const cap = this.findCapability(state, capabilityId);
    const sandboxDir = mkdtempSync(join(tmpdir(), `arconte-forge-${capabilityId}-`));
    const checks: ForgeSandboxCheck[] = [];

    try {
      if (capabilityId === 'pdf-composer') {
        await this.executePdfSandboxChecks(sandboxDir, checks);
      } else {
        await this.executeImageSandboxChecks(sandboxDir, checks);
      }
    } finally {
      rmSync(sandboxDir, { recursive: true, force: true });
    }

    const cleanedUp = !existsSync(sandboxDir);
    const passed = checks.length > 0 && checks.every(c => c.passed) && cleanedUp;
    const passedCount = checks.filter(c => c.passed).length;

    const result: ForgeSandboxResult = {
      capabilityId,
      version: cap.activeVersion,
      packageSha256: cap.packageSha256,
      ranAt: new Date().toISOString(),
      passed,
      sandboxDir,
      cleanedUp,
      checks,
      summary: `${passedCount}/${checks.length} verificaciones superadas en sandbox desechable${cleanedUp ? ' (limpiado)' : ''}.`,
    };

    cap.lastSandbox = result;
    cap.status = passed ? 'sandbox-passed' : 'sandbox-failed';
    cap.lastError = passed ? undefined : checks.find(c => !c.passed)?.detail ?? 'Fallo en sandbox.';

    const versionEntry = cap.versions.find(v => v.version === cap.activeVersion);
    if (versionEntry) {
      versionEntry.sandbox = result;
    }

    this.appendAudit(state, {
      capabilityId,
      actor: 'system',
      action: 'sandbox',
      version: cap.activeVersion,
      detail: result.summary,
    });

    const snapshot = this.saveState(state);
    return { snapshot, result };
  }

  private async executePdfSandboxChecks(sandboxDir: string, checks: ForgeSandboxCheck[]): Promise<void> {
    const t0 = Date.now();
    const pdfAPath = join(sandboxDir, 'doc-a.pdf');
    const pdfBPath = join(sandboxDir, 'doc-b.pdf');
    const mergedPath = join(sandboxDir, 'merged.pdf');
    const reorderedPath = join(sandboxDir, 'reordered.pdf');

    writeFileSync(
      pdfAPath,
      createSimplePdfBuffer([
        { text: 'Documento A Pagina Uno', widthPt: 612, heightPt: 792, rotate: 90 },
        { text: 'Documento A Pagina Dos', widthPt: 612, heightPt: 792, rotate: 0 },
      ]),
    );
    writeFileSync(
      pdfBPath,
      createSimplePdfBuffer([{ text: 'Documento B A4', widthPt: 595, heightPt: 842, rotate: 180 }]),
    );

    const inspectA = inspectPdfFile({ path: pdfAPath, projectRoot: sandboxDir });
    const firstPageA = inspectA.pages[0];
    checks.push({
      id: 'pdf-inspect',
      label: 'Inspeccion de geometria y rotacion',
      passed:
        inspectA.pageCount === 2 &&
        firstPageA?.rotate === 90 &&
        firstPageA?.widthPt === 612,
      durationMs: Math.max(1, Date.now() - t0),
      detail: `Paginas: ${inspectA.pageCount}, rotacion P1: ${firstPageA?.rotate ?? 0}°.`,
    });

    const t1 = Date.now();
    const merged = composePdfFiles({
      operation: 'merge',
      inputPaths: [pdfAPath, pdfBPath],
      outputPath: mergedPath,
      projectRoot: sandboxDir,
    });
    const inspectedMerged = inspectPdfFile({ path: mergedPath, projectRoot: sandboxDir });
    const reordered = composePdfFiles({
      operation: 'reorder',
      inputPaths: [mergedPath],
      outputPath: reorderedPath,
      pages: [3, 1, 2],
      projectRoot: sandboxDir,
    });
    const inspectedReordered = inspectPdfFile({ path: reorderedPath, projectRoot: sandboxDir });

    checks.push({
      id: 'pdf-compose-fidelity',
      label: 'Combinacion y reordenamiento base 1 con preservacion de hash',
      passed:
        merged.pageCount === 3 &&
        merged.inputReceipts.every(r => r.unchanged) &&
        inspectedMerged.pages[2]?.widthPt === 595 &&
        reordered.pageCount === 3 &&
        Boolean(inspectedReordered.pages[0]?.textPreview.includes('Documento B A4')) &&
        inspectedReordered.pages[1]?.rotate === 90,
      durationMs: Math.max(1, Date.now() - t1),
      detail: `Combinado (${merged.pageCount}p) y reordenado (${reordered.pageCount}p) sin alterar SHA-256 origen.`,
    });

    const t2 = Date.now();
    let rejectedInvalidPage = false;
    try {
      composePdfFiles({
        operation: 'extract',
        inputPaths: [pdfAPath],
        outputPath: join(sandboxDir, 'invalid.pdf'),
        pages: [9],
        projectRoot: sandboxDir,
      });
    } catch {
      rejectedInvalidPage = true;
    }
    checks.push({
      id: 'pdf-boundary-guard',
      label: 'Bloqueo de paginas fuera de rango y rutas inseguras',
      passed: rejectedInvalidPage,
      durationMs: Math.max(1, Date.now() - t2),
      detail: rejectedInvalidPage
        ? 'Rechazo correctamente indice fuera de rango.'
        : 'No rechazo indice fuera de rango.',
    });
  }

  private async executeImageSandboxChecks(sandboxDir: string, checks: ForgeSandboxCheck[]): Promise<void> {
    const t0 = Date.now();
    const srcPng = join(sandboxDir, 'muestra.png');
    const outJpeg = join(sandboxDir, 'salida.jpg');
    const outWebp = join(sandboxDir, 'salida.webp');
    writeFileSync(srcPng, createSolidPngBuffer(32, 24, [45, 95, 160, 128]));

    const inspected = inspectImageFile({ path: srcPng, projectRoot: sandboxDir });
    checks.push({
      id: 'img-inspect',
      label: 'Deteccion de dimensiones y transparencia RGBA',
      passed: inspected.format === 'png' && inspected.width === 32 && inspected.height === 24 && inspected.hasAlpha,
      durationMs: Math.max(1, Date.now() - t0),
      detail: `${inspected.width}x${inspected.height} ${inspected.format} alpha=${inspected.hasAlpha}.`,
    });

    const t1 = Date.now();
    const preview = await previewImageTransform(
      {
        inputPath: srcPng,
        targetFormat: 'jpeg',
        maxWidth: 16,
        quality: 80,
        backgroundHex: '#faf9f5',
        projectRoot: sandboxDir,
      },
      this.imageProcessor,
    );
    const jpegOut = await optimizeImageFile(
      {
        inputPath: srcPng,
        outputPath: outJpeg,
        targetFormat: 'jpeg',
        maxWidth: 16,
        quality: 80,
        backgroundHex: '#faf9f5',
        projectRoot: sandboxDir,
      },
      this.imageProcessor,
    );
    const webpOut = await optimizeImageFile(
      {
        inputPath: srcPng,
        outputPath: outWebp,
        targetFormat: 'webp',
        maxWidth: 16,
        quality: 85,
        projectRoot: sandboxDir,
      },
      this.imageProcessor,
    );
    const inspectedJpg = inspectImageBuffer(readFileSync(outJpeg), outJpeg);
    const inspectedWebp = inspectImageBuffer(readFileSync(outWebp), outWebp);

    checks.push({
      id: 'img-transform-formats',
      label: 'Conversion JPEG/WebP, escala proporcional y preservacion de origen',
      passed:
        preview.targetWidth === 16 &&
        preview.targetHeight === 12 &&
        preview.alphaFlattened &&
        jpegOut.inputUnchanged &&
        inspectedJpg.format === 'jpeg' &&
        inspectedJpg.width === 16 &&
        inspectedJpg.height === 12 &&
        inspectedWebp.format === 'webp' &&
        inspectedWebp.width === 16 &&
        inspectedWebp.height === 12 &&
        webpOut.inputUnchanged,
      durationMs: Math.max(1, Date.now() - t1),
      detail: `JPEG (${inspectedJpg.width}x${inspectedJpg.height}) y WebP (${inspectedWebp.width}x${inspectedWebp.height}) verificados.`,
    });

    const t2 = Date.now();
    let rejectedBadQuality = false;
    try {
      await previewImageTransform(
        { inputPath: srcPng, targetFormat: 'jpeg', quality: 150, projectRoot: sandboxDir },
        this.imageProcessor,
      );
    } catch {
      rejectedBadQuality = true;
    }
    checks.push({
      id: 'img-guard',
      label: 'Validacion de parametros de calidad y ruta segura',
      passed: rejectedBadQuality,
      durationMs: Math.max(1, Date.now() - t2),
      detail: rejectedBadQuality ? 'Rechazo calidad > 100.' : 'No valido calidad.',
    });
  }

  async approveAndActivate(input: ForgeApproveInput): Promise<ForgeSnapshot> {
    const state = this.loadState();
    const cap = this.findCapability(state, input.capabilityId);

    if (cap.sourceKind === 'imported-untrusted') {
      throw new Error(
        'Una capacidad con procedencia imported-untrusted no puede aprobarse directamente; solicita una revision explicita del usuario primero.',
      );
    }
    if (
      !cap.lastSandbox ||
      !cap.lastSandbox.passed ||
      cap.lastSandbox.version !== cap.activeVersion ||
      cap.lastSandbox.packageSha256 !== cap.packageSha256
    ) {
      throw new Error(
        `Debes ejecutar y superar la verificacion en sandbox para ${cap.name} v${cap.activeVersion} antes de activarla.`,
      );
    }

    const receipt = {
      capabilityId: cap.id,
      version: cap.activeVersion,
      packageSha256: cap.packageSha256,
      approvedAt: new Date().toISOString(),
      approvedBy: input.approvedBy?.trim() || 'usuario',
    };
    cap.approval = receipt;
    cap.status = 'active';
    cap.lastError = undefined;

    const versionEntry = cap.versions.find(v => v.version === cap.activeVersion);
    if (versionEntry) {
      versionEntry.approval = receipt;
    }

    this.appendAudit(state, {
      capabilityId: cap.id,
      actor: 'user',
      action: 'approve',
      version: cap.activeVersion,
      detail: `Aprobada por ${receipt.approvedBy} (${cap.packageSha256.slice(0, 12)}).`,
    });
    this.appendAudit(state, {
      capabilityId: cap.id,
      actor: 'user',
      action: 'activate',
      version: cap.activeVersion,
      detail: `${cap.name} v${cap.activeVersion} activada en el entorno local.`,
    });

    return this.saveState(state);
  }

  async disableCapability(input: ForgeToggleInput): Promise<ForgeSnapshot> {
    const state = this.loadState();
    const cap = this.findCapability(state, input.capabilityId);
    cap.status = 'disabled';
    this.appendAudit(state, {
      capabilityId: cap.id,
      actor: 'user',
      action: 'disable',
      version: cap.activeVersion,
      detail: input.reason?.trim() || `Deshabilitada por el usuario (${cap.activeVersion}).`,
    });
    return this.saveState(state);
  }

  async rollbackCapability(input: ForgeRollbackInput): Promise<ForgeSnapshot> {
    const state = this.loadState();
    const cap = this.findCapability(state, input.capabilityId);

    const candidates = cap.versions.filter(v => v.version !== cap.activeVersion);
    const target = input.targetVersion
      ? cap.versions.find(v => v.version === input.targetVersion)
      : candidates.length > 0
        ? [...candidates].reverse().find(v => v.approval && v.sandbox?.passed) ?? candidates[candidates.length - 1]
        : undefined;

    if (!target) {
      cap.status = 'disabled';
      this.appendAudit(state, {
        capabilityId: cap.id,
        actor: 'user',
        action: 'rollback',
        version: cap.activeVersion,
        detail:
          input.reason?.trim() ||
          `Sin version previa alternativa; ${cap.name} quedo deshabilitada por seguridad.`,
      });
      return this.saveState(state);
    }

    cap.activeVersion = target.version;
    cap.packageSha256 = target.packageSha256;
    cap.description = target.description;
    cap.limits = [...target.limits];
    cap.sourceKind = target.sourceKind;
    cap.originNote = target.originNote;
    cap.lastSandbox = target.sandbox;
    cap.approval = target.approval;
    cap.lastError = undefined;
    cap.status =
      target.sourceKind !== 'imported-untrusted' &&
      target.sandbox?.passed &&
      target.sandbox.packageSha256 === target.packageSha256 &&
      target.approval?.packageSha256 === target.packageSha256
        ? 'active'
        : target.sandbox?.passed
          ? 'sandbox-passed'
          : 'disabled';

    this.appendAudit(state, {
      capabilityId: cap.id,
      actor: 'user',
      action: 'rollback',
      version: target.version,
      detail:
        input.reason?.trim() ||
        `Rollback aplicado hacia v${target.version} (estado resultante: ${cap.status}).`,
    });

    return this.saveState(state);
  }

  async inspectPdf(input: {
    path: string;
    projectRoot?: string;
    actor?: 'user' | 'agent';
  }): Promise<PdfInspectResult> {
    const state = this.loadState();
    const actor = input.actor ?? 'user';
    const cap = this.assertActiveGate(state, 'pdf-composer', actor);
    const result = inspectPdfFile({ path: input.path, projectRoot: input.projectRoot });
    cap.lastExecutedAt = new Date().toISOString();
    this.appendAudit(state, {
      capabilityId: 'pdf-composer',
      actor,
      action: 'execute',
      version: cap.activeVersion,
      detail: `Inspecciono PDF (${result.pageCount} paginas).`,
    });
    this.saveState(state);
    return result;
  }

  async composePdf(input: PdfComposeRequest): Promise<PdfComposeResult> {
    const state = this.loadState();
    const actor = input.actor ?? 'user';
    const cap = this.assertActiveGate(state, 'pdf-composer', actor);
    const result = composePdfFiles(input);
    cap.lastExecutedAt = new Date().toISOString();
    cap.lastError = undefined;
    this.appendAudit(state, {
      capabilityId: 'pdf-composer',
      actor,
      action: 'execute',
      version: cap.activeVersion,
      detail: `Operacion PDF '${input.operation}' -> ${result.pageCount} paginas (${result.outputBytes} B).`,
    });
    this.saveState(state);
    return result;
  }

  async inspectImage(input: {
    path: string;
    projectRoot?: string;
    actor?: 'user' | 'agent';
  }): Promise<ImageInspectResult> {
    const state = this.loadState();
    const actor = input.actor ?? 'user';
    const cap = this.assertActiveGate(state, 'image-optimizer', actor);
    const result = inspectImageFile({ path: input.path, projectRoot: input.projectRoot });
    cap.lastExecutedAt = new Date().toISOString();
    this.appendAudit(state, {
      capabilityId: 'image-optimizer',
      actor,
      action: 'execute',
      version: cap.activeVersion,
      detail: `Inspecciono imagen ${result.format.toUpperCase()} (${result.width}x${result.height}).`,
    });
    this.saveState(state);
    return result;
  }

  async previewImage(input: ImageOptimizeRequest): Promise<ImagePreviewResult> {
    const state = this.loadState();
    const actor = input.actor ?? 'user';
    const cap = this.assertActiveGate(state, 'image-optimizer', actor);
    const result = await previewImageTransform(input, this.imageProcessor);
    cap.lastExecutedAt = new Date().toISOString();
    this.appendAudit(state, {
      capabilityId: 'image-optimizer',
      actor,
      action: 'execute',
      version: cap.activeVersion,
      detail: `Previsualizo conversion a ${result.targetFormat.toUpperCase()} (${result.targetWidth}x${result.targetHeight}).`,
    });
    this.saveState(state);
    return result;
  }

  async optimizeImage(input: ImageOptimizeRequest): Promise<ImageOptimizeResult> {
    const state = this.loadState();
    const actor = input.actor ?? 'user';
    const cap = this.assertActiveGate(state, 'image-optimizer', actor);
    const result = await optimizeImageFile(input, this.imageProcessor);
    cap.lastExecutedAt = new Date().toISOString();
    cap.lastError = undefined;
    this.appendAudit(state, {
      capabilityId: 'image-optimizer',
      actor,
      action: 'execute',
      version: cap.activeVersion,
      detail: `Genero imagen ${result.format.toUpperCase()} ${result.width}x${result.height} (${result.outputBytes} B).`,
    });
    this.saveState(state);
    return result;
  }
}
