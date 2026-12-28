import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  TaskContextBundleError,
  type BuildTaskContextBundleInput,
  type TaskContextBundleFilter,
  type TaskContextBundleIntegrityResult,
  type TaskContextBundleItemRecord,
  type TaskContextBundleRecord,
} from '../../contracts/src/task-context-bundle.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_BUNDLE_BYTES = 1024 * 1024;

interface TaskContextBundleStoreState {
  schemaVersion: 1;
  bundles: TaskContextBundleRecord[];
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function canonicalBundleHash(record: Omit<TaskContextBundleRecord, 'bundleSha256'>): string {
  return sha256Hex(
    JSON.stringify({
      bundleId: record.bundleId,
      projectId: record.projectId,
      taskId: record.taskId,
      executionId: record.executionId,
      targetAgent: record.targetAgent,
      level: record.level,
      items: record.items,
      totalBytes: record.totalBytes,
      totalRedactions: record.totalRedactions,
      createdAt: record.createdAt,
    }),
  );
}

export class TaskContextBundleService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly statePath: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: { now?: () => Date } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new TaskContextBundleError('invalid-input', 'TaskContextBundleService requiere dataRoot absoluto y local.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'task-context-bundles');
    this.statePath = join(this.baseDir, 'bundles-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): TaskContextBundleStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, bundles: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as TaskContextBundleStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.bundles)) {
      throw new TaskContextBundleError('invalid-input', 'Almacén de paquetes de contexto corrupto.');
    }
    return parsed;
  }

  private saveState(state: TaskContextBundleStoreState): void {
    ensurePlainDirectory(this.baseDir);
    writeBytesAtomic(this.statePath, JSON.stringify(state, null, 2) + '\n');
  }

  buildAndRecordBundle(input: BuildTaskContextBundleInput): TaskContextBundleRecord {
    const projectId = input.projectId?.trim();
    const taskId = input.taskId?.trim();
    const executionId = input.executionId?.trim();
    const targetAgent = input.targetAgent?.trim();
    if (!projectId || !taskId || !executionId || !targetAgent) {
      throw new TaskContextBundleError('invalid-input', 'projectId, taskId, executionId y targetAgent son obligatorios.');
    }
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new TaskContextBundleError('invalid-input', 'El paquete debe incluir al menos un elemento de contexto.');
    }

    let totalBytes = 0;
    let totalRedactions = 0;
    const items: TaskContextBundleItemRecord[] = input.items.map(rawItem => {
      const sourceRef = rawItem.sourceRef?.trim();
      if (!sourceRef || typeof rawItem.sourceContent !== 'string') {
        throw new TaskContextBundleError('invalid-input', 'Cada elemento requiere sourceRef y sourceContent.');
      }
      const stats = { redactionCount: 0, summary: {} };
      const dispatchedContent = redactSensitiveText(rawItem.sourceContent, stats);
      totalBytes += Buffer.byteLength(dispatchedContent, 'utf8');
      totalRedactions += stats.redactionCount;
      return {
        id: randomUUID(),
        kind: rawItem.kind,
        sourceRef,
        sourceSha256: sha256Hex(rawItem.sourceContent),
        dispatchedContent,
        dispatchedSha256: sha256Hex(dispatchedContent),
        wasRedacted: stats.redactionCount > 0,
        redactionCount: stats.redactionCount,
      };
    });

    if (totalBytes > MAX_BUNDLE_BYTES) {
      throw new TaskContextBundleError('size-limit-exceeded', `El paquete excede el máximo de ${MAX_BUNDLE_BYTES} bytes.`);
    }

    const baseRecord: Omit<TaskContextBundleRecord, 'bundleSha256'> = {
      bundleId: randomUUID(),
      projectId,
      taskId,
      executionId,
      targetAgent,
      level: input.level,
      items,
      totalBytes,
      totalRedactions,
      createdAt: this.now().toISOString(),
    };
    const record: TaskContextBundleRecord = {
      ...baseRecord,
      bundleSha256: canonicalBundleHash(baseRecord),
    };

    const state = this.loadState();
    state.bundles.push(record);
    this.saveState(state);
    return structuredClone(record);
  }

  getBundle(bundleId: string): TaskContextBundleRecord {
    const found = this.loadState().bundles.find(b => b.bundleId === bundleId);
    if (!found) throw new TaskContextBundleError('not-found', `Paquete no encontrado: ${bundleId}`);
    return structuredClone(found);
  }

  listBundles(filter: TaskContextBundleFilter = {}): TaskContextBundleRecord[] {
    return structuredClone(
      this.loadState().bundles.filter(bundle => {
        if (filter.projectId && bundle.projectId !== filter.projectId) return false;
        if (filter.taskId && bundle.taskId !== filter.taskId) return false;
        if (filter.executionId && bundle.executionId !== filter.executionId) return false;
        if (filter.targetAgent && bundle.targetAgent !== filter.targetAgent) return false;
        if (filter.level && bundle.level !== filter.level) return false;
        return true;
      }),
    );
  }

  verifyBundleIntegrity(bundleId: string): TaskContextBundleIntegrityResult {
    const bundle = this.getBundle(bundleId);
    for (const item of bundle.items) {
      if (sha256Hex(item.dispatchedContent) !== item.dispatchedSha256) {
        return { bundleId, valid: false, reason: `Contenido alterado en elemento "${item.sourceRef}".` };
      }
    }
    const { bundleSha256, ...rest } = bundle;
    if (canonicalBundleHash(rest) !== bundleSha256) {
      return { bundleId, valid: false, reason: 'La huella canónica del paquete no coincide.' };
    }
    return { bundleId, valid: true, reason: null };
  }
}
