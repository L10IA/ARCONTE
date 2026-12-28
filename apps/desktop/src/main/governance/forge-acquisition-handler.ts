import { CapabilityManifestError } from '../../../../../packages/contracts/src/capability.ts';
import type {
  ForgeAcquisitionRecord,
  ForgeAcquisitionSnapshot,
  StartForgeAcquisitionInput,
} from '../../../../../packages/contracts/src/forge-acquisition.ts';
import type { ForgeAcquisitionService } from '../../../../../packages/core/src/forge-acquisition-service.ts';
import {
  asRecord,
  redactIpcPaths,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';

const methods = new Set(['getSnapshot', 'startAcquisition']);
const EXTRA_FORBIDDEN = [
  'projectRoot',
  'rootDir',
  'filePath',
  'workspaceDir',
  'sourceDir',
  'sourceFiles',
] as const;
const engines = new Set(['node', 'powershell', 'cscript', 'python', 'native', 'wasm']);
const sourceKinds = new Set(['local-workspace', 'git-repository', 'archive-file', 'built-in-forge', 'imported-untrusted']);
const actionEffects = new Set(['read-project-files', 'write-declared-output', 'process-execution', 'network-allowlisted', 'ui-extension']);
const extensionPoints = new Set(['document-action', 'panel', 'command', 'viewer', 'editor', 'workflow-tool']);
const CAPABILITY_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const maskedStatePath = 'acquisitions-v1.json';

class ForgeAcquisitionIpcValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForgeAcquisitionIpcValidationError';
  }
}

function invalid(message = 'Parámetros inválidos.'): never {
  throw new ForgeAcquisitionIpcValidationError(message);
}

function record(value: unknown, label = 'Parámetros inválidos.'): Record<string, unknown> {
  return asRecord(value, () => invalid(label));
}

function fields(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid();
}

function nonemptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) return invalid(label);
  return value.trim();
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string') return invalid(label);
  return value;
}

function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') return invalid(label);
  return value;
}

function stringArray(value: unknown, label: string, requireNonEmpty = false): string[] {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) return invalid(label);
  if (requireNonEmpty && (!value.length || !value.every(item => item.trim().length > 0))) return invalid(label);
  return value;
}

function safeError(error: unknown): Error {
  return sanitizeIpcError(error, 'No se pudo completar la operación de adquisición.', {
    preserveErrorClasses: [CapabilityManifestError, ForgeAcquisitionIpcValidationError],
    preserveName: true,
  });
}

function sanitizeRecord(item: ForgeAcquisitionRecord): ForgeAcquisitionRecord {
  const { sourceDir: _sd, sourceFiles: _sf, ...cleanSource } = item.request.source;
  return {
    ...item,
    request: {
      ...item.request,
      source: cleanSource,
    },
    workspaceDir: item.workspaceDir ? `acquisitions/${item.id}/workspace` : null,
    error: item.error ? redactIpcPaths(item.error) : null,
  };
}

function sanitizeSnapshot(snapshot: ForgeAcquisitionSnapshot): ForgeAcquisitionSnapshot {
  return {
    ...snapshot,
    statePath: maskedStatePath,
    acquisitions: snapshot.acquisitions.map(sanitizeRecord),
  };
}

function validateStartInput(raw: unknown): StartForgeAcquisitionInput {
  const req = record(raw, 'Solicitud de adquisición inválida.');
  fields(req, ['capabilityId', 'version', 'name', 'goal', 'examples', 'acceptanceCriteria', 'source', 'overwriteDraft']);
  const capabilityId = nonemptyString(req.capabilityId, 'Identificador de capacidad requerido.');
  if (!CAPABILITY_ID_RE.test(capabilityId)) {
    invalid('El identificador debe iniciar con letra minúscula o dígito (2-64 caracteres [a-z0-9._-]).');
  }
  const version = nonemptyString(req.version, 'Versión requerida.');
  if (!SEMVER_RE.test(version)) {
    invalid('La versión debe usar formato semver válido (ej. 1.0.0).');
  }
  const name = nonemptyString(req.name, 'name inválido.');
  const goal = nonemptyString(req.goal, 'goal inválido.');
  const examples = stringArray(req.examples, 'examples inválidos.', true).map(item => item.trim());
  if (req.overwriteDraft !== undefined) booleanValue(req.overwriteDraft, 'overwriteDraft inválido.');

  if (!Array.isArray(req.acceptanceCriteria) || !req.acceptanceCriteria.length) invalid('acceptanceCriteria inválido.');
  const acceptanceCriteria = req.acceptanceCriteria.map(rawCriterion => {
    const item = record(rawCriterion, 'Criterio de aceptación inválido.');
    fields(item, ['id', 'title', 'mandatory', 'verificationMethod']);
    return {
      id: nonemptyString(item.id, 'criterion.id inválido.'),
      title: nonemptyString(item.title, 'criterion.title inválido.'),
      mandatory: booleanValue(item.mandatory, 'criterion.mandatory inválido.'),
      verificationMethod: nonemptyString(item.verificationMethod, 'criterion.verificationMethod inválido.'),
    };
  });

  const src = record(req.source, 'source inválido.');
  fields(src, ['sourceKind', 'location', 'commitOrHash', 'authors', 'adaptationMethod', 'binaryAnalysisOnly', 'licensing', 'runtime', 'actions', 'permissions', 'uiExtensions', 'lifecycle']);
  const sourceKind = nonemptyString(src.sourceKind, 'sourceKind inválido.');
  if (!sourceKinds.has(sourceKind)) invalid('sourceKind desconocido.');
  const location = stringValue(src.location, 'location inválida.');
  const commitOrHash = stringValue(src.commitOrHash, 'commitOrHash inválido.');
  const authors = stringArray(src.authors, 'authors inválido.');
  if (src.adaptationMethod !== undefined) stringValue(src.adaptationMethod, 'adaptationMethod inválido.');
  if (src.binaryAnalysisOnly !== undefined) booleanValue(src.binaryAnalysisOnly, 'binaryAnalysisOnly inválido.');

  const lic = record(src.licensing, 'licensing inválido.');
  fields(lic, ['spdxExpression', 'notices', 'attributionPreserved', 'dependencies', 'compatibilityResolved', 'compatibilityNotes']);
  if (!Array.isArray(lic.dependencies)) invalid('dependencies inválido.');
  const dependencies = lic.dependencies.map(rawDep => {
    const dep = record(rawDep, 'dependency inválida.');
    fields(dep, ['name', 'version', 'license', 'sha256']);
    if (dep.sha256 !== undefined) stringValue(dep.sha256, 'dependency.sha256 inválida.');
    return {
      name: stringValue(dep.name, 'dependency.name inválido.'),
      version: stringValue(dep.version, 'dependency.version inválida.'),
      license: stringValue(dep.license, 'dependency.license inválida.'),
      ...(dep.sha256 !== undefined ? { sha256: dep.sha256 as string } : {}),
    };
  });
  if (lic.compatibilityNotes !== undefined) stringValue(lic.compatibilityNotes, 'compatibilityNotes inválido.');

  const runtime = record(src.runtime, 'runtime inválido.');
  fields(runtime, ['entrypoint', 'engine', 'platforms', 'runtimeVersionRange', 'compatibleDependencies']);
  const engine = nonemptyString(runtime.engine, 'runtime.engine inválido.');
  if (!engines.has(engine)) invalid('runtime.engine desconocido.');
  const compat = record(runtime.compatibleDependencies, 'compatibleDependencies inválido.');
  const compatOut: Record<string, string> = {};
  for (const key of Object.keys(compat)) {
    compatOut[key] = stringValue(compat[key], 'compatibleDependencies valor inválido.');
  }

  if (!Array.isArray(src.actions)) invalid('actions inválido.');
  const actions = src.actions.map(rawAction => {
    const action = record(rawAction, 'action inválida.');
    fields(action, ['id', 'description', 'inputSchema', 'outputSchema', 'effects']);
    const inputSchema = record(action.inputSchema, 'action.inputSchema inválido.');
    const outputSchema = record(action.outputSchema, 'action.outputSchema inválido.');
    const effects = stringArray(action.effects, 'action.effects inválido.');
    if (effects.some(effect => !actionEffects.has(effect))) invalid('action.effects desconocido.');
    return {
      id: nonemptyString(action.id, 'action.id inválido.'),
      description: stringValue(action.description, 'action.description inválida.'),
      inputSchema,
      outputSchema,
      effects: effects as StartForgeAcquisitionInput['source']['actions'][number]['effects'],
    };
  });

  const permissions = record(src.permissions, 'permissions inválido.');
  fields(permissions, ['files', 'processes', 'network', 'accounts', 'allowPrivilegeEscalation', 'allowPowerControl']);
  if (permissions.allowPrivilegeEscalation !== false || permissions.allowPowerControl !== false) {
    invalid('Los módulos no pueden elevar privilegios ni controlar energía.');
  }

  const ui = record(src.uiExtensions, 'uiExtensions inválido.');
  fields(ui, ['extensionPoints', 'associatedDocuments', 'injectsIntoPrivilegedRenderer']);
  if (ui.injectsIntoPrivilegedRenderer !== false) {
    invalid('Los módulos no pueden inyectarse en el renderer privilegiado.');
  }
  const points = stringArray(ui.extensionPoints, 'uiExtensions.extensionPoints inválido.');
  if (points.some(point => !extensionPoints.has(point))) invalid('uiExtensions.extensionPoints desconocido.');

  const lifecycle = record(src.lifecycle, 'lifecycle inválido.');
  fields(lifecycle, ['migrations', 'disableStrategy', 'rollbackStrategy', 'previousSafeVersion']);
  if (lifecycle.previousSafeVersion !== null && typeof lifecycle.previousSafeVersion !== 'string') {
    invalid('previousSafeVersion inválido.');
  }

  return {
    capabilityId,
    version,
    name,
    goal,
    examples,
    acceptanceCriteria,
    ...(req.overwriteDraft !== undefined ? { overwriteDraft: req.overwriteDraft as boolean } : {}),
    source: {
      sourceKind: sourceKind as StartForgeAcquisitionInput['source']['sourceKind'],
      location,
      commitOrHash,
      authors,
      ...(src.adaptationMethod !== undefined ? { adaptationMethod: src.adaptationMethod as string } : {}),
      ...(src.binaryAnalysisOnly !== undefined ? { binaryAnalysisOnly: src.binaryAnalysisOnly as boolean } : {}),
      licensing: {
        spdxExpression: stringValue(lic.spdxExpression, 'spdxExpression inválida.'),
        notices: stringArray(lic.notices, 'notices inválidos.'),
        attributionPreserved: booleanValue(lic.attributionPreserved, 'attributionPreserved inválido.'),
        dependencies,
        compatibilityResolved: booleanValue(lic.compatibilityResolved, 'compatibilityResolved inválido.'),
        ...(lic.compatibilityNotes !== undefined ? { compatibilityNotes: lic.compatibilityNotes as string } : {}),
      },
      runtime: {
        entrypoint: stringValue(runtime.entrypoint, 'entrypoint inválido.'),
        engine: engine as StartForgeAcquisitionInput['source']['runtime']['engine'],
        platforms: stringArray(runtime.platforms, 'platforms inválidas.'),
        runtimeVersionRange: stringValue(runtime.runtimeVersionRange, 'runtimeVersionRange inválida.'),
        compatibleDependencies: compatOut,
      },
      actions,
      permissions: {
        files: stringArray(permissions.files, 'permissions.files inválido.'),
        processes: stringArray(permissions.processes, 'permissions.processes inválido.'),
        network: stringArray(permissions.network, 'permissions.network inválido.'),
        accounts: stringArray(permissions.accounts, 'permissions.accounts inválido.'),
        allowPrivilegeEscalation: false,
        allowPowerControl: false,
      },
      uiExtensions: {
        extensionPoints: points as StartForgeAcquisitionInput['source']['uiExtensions']['extensionPoints'],
        associatedDocuments: stringArray(ui.associatedDocuments, 'uiExtensions.associatedDocuments inválido.'),
        injectsIntoPrivilegedRenderer: false,
      },
      lifecycle: {
        migrations: stringArray(lifecycle.migrations, 'lifecycle.migrations inválido.'),
        disableStrategy: stringValue(lifecycle.disableStrategy, 'lifecycle.disableStrategy inválida.'),
        rollbackStrategy: stringValue(lifecycle.rollbackStrategy, 'lifecycle.rollbackStrategy inválida.'),
        previousSafeVersion: lifecycle.previousSafeVersion as string | null,
      },
    },
  };
}

export function createForgeAcquisitionHandler(
  service: Pick<ForgeAcquisitionService, 'getSnapshot' | 'startAcquisition'>,
): (method: unknown, input?: unknown) => Promise<unknown> {
  let queue: Promise<unknown> = Promise.resolve();
  return async (method, input) => {
    try {
      if (typeof method !== 'string' || !methods.has(method)) invalid('Operación desconocida.');
      rejectUnsafeIpcInput(input, EXTRA_FORBIDDEN, {
        onError: msg => new ForgeAcquisitionIpcValidationError(msg),
      });
      if (method === 'getSnapshot' && input !== undefined) invalid('Parámetros inválidos.');
      const validatedInput = method === 'startAcquisition' ? validateStartInput(input) : undefined;
      const run = async (): Promise<unknown> => {
        if (method === 'getSnapshot') {
          return sanitizeSnapshot(await service.getSnapshot());
        }
        return sanitizeRecord(await service.startAcquisition(validatedInput!));
      };
      const current = queue.catch(() => undefined).then(run);
      queue = current;
      return await current;
    } catch (error) {
      throw safeError(error);
    }
  };
}
