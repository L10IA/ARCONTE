import { join } from 'node:path';
import {
  assertNoSymlinkSegments as checkSegments,
  readBoundedFileByFd,
} from './security-primitives.ts';
import type { WorkflowTrackedFile } from '../../contracts/src/policy-broker.ts';
import type {
  EgmWorkflowRun,
  ParallelComparisonResult,
  WorkflowRun,
  WorkflowRunStep,
} from '../../contracts/src/workflow-studio.ts';
import { sha256Buffer } from './forge-paths.ts';

// Compatibility for callers that validate a destination before creating it.
export function assertNoSymlinkSegments(targetPath: string): void {
  checkSegments(targetPath, { allowMissingSuffix: true });
}

export function readBoundedProjectFile(projectRoot: string, filePath: string, maxBytes: number): Buffer {
  try {
    return readBoundedFileByFd(filePath, maxBytes, { projectRoot });
  } catch (error) {
    switch ((error as NodeJS.ErrnoException).code) {
      case 'ERR_UNSAFE_FILE': throw new Error('[project:unsafe-path] Se requiere un archivo regular único dentro del proyecto.', { cause: error });
      case 'ERR_FILE_TOO_LARGE': throw new Error('[project:source-too-large] El archivo supera el límite de ' + maxBytes + ' bytes.', { cause: error });
      case 'ERR_FILE_CHANGED': throw new Error('[project:source-changed] La identidad o el contenido cambió durante la lectura.', { cause: error });
      default: throw error;
    }
  }
}

export function evidenceText(bytes: Buffer): string {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.includes('\0')) return text;
  } catch { /* La vista hexadecimal conserva los bytes de evidencia binaria. */ }
  return 'Hexadecimal\n' + bytes.toString('hex');
}

export function readGateArchive(dataRoot: string, sha256: string): string | null {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Sello de archivo inválido.');
  const path = join(dataRoot, 'workflows', 'evidence', sha256 + '.json');
  try {
    const encoded = JSON.parse(readBoundedProjectFile(dataRoot, path, 3 * 1024 * 1024).toString('utf8'));
    const bytes = Buffer.from(encoded, 'base64');
    if (sha256Buffer(bytes) !== sha256) throw new Error('La copia de evidencia perdió integridad.');
    return evidenceText(bytes);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function readSealedEvidence(root: string | null, path: string, sha256: string | null): string {
  if (!root || !sha256) throw new Error('Falta la raíz o el sello de la evidencia.');
  const bytes = readBoundedProjectFile(root, path, 2 * 1024 * 1024);
  if (sha256Buffer(bytes) !== sha256) throw new Error('[decisions:stale-version] La evidencia difiere de la versión sellada.');
  return evidenceText(bytes);
}

export function collectTrackedFiles(run: WorkflowRun, targetStep: WorkflowRunStep): WorkflowTrackedFile[] {
  const byId = new Map(run.steps.map(step => [step.id, step]));
  const visited = new Set<string>();
  const postOrderSteps: WorkflowRunStep[] = [];
  const visit = (step: WorkflowRunStep): void => {
    for (const depId of step.dependsOn) {
      if (visited.has(depId)) continue;
      visited.add(depId);
      const dep = byId.get(depId);
      if (!dep) continue;
      visit(dep);
      if (
        dep.kind !== 'review' &&
        dep.kind !== 'verification' &&
        dep.status !== 'failed' &&
        dep.status !== 'invalidated'
      ) {
        postOrderSteps.push(dep);
      }
    }
  };
  visit(targetStep);

  const topoIndex = new Map(postOrderSteps.map((step, index) => [step.id, index]));
  const orderedSteps = [...postOrderSteps].sort((a, b) => {
    const aTime = a.finishedAt ? Date.parse(a.finishedAt) : Number.NEGATIVE_INFINITY;
    const bTime = b.finishedAt ? Date.parse(b.finishedAt) : Number.NEGATIVE_INFINITY;
    const aValid = Number.isFinite(aTime) ? aTime : Number.NEGATIVE_INFINITY;
    const bValid = Number.isFinite(bTime) ? bTime : Number.NEGATIVE_INFINITY;
    if (aValid !== bValid) return aValid - bValid;
    return (topoIndex.get(a.id) ?? 0) - (topoIndex.get(b.id) ?? 0);
  });

  const sealedEntries = new Map<string, WorkflowTrackedFile>();
  for (const step of orderedSteps) {
    for (const file of step.trackedFiles) {
      sealedEntries.set(file.path, file);
    }
  }
  return [...sealedEntries.values()];
}

export function gateTrackedFiles(run: WorkflowRun, step: WorkflowRunStep): WorkflowTrackedFile[] {
  const latest = new Map(collectTrackedFiles(run, step).map(file => [file.path, file]));
  for (const file of step.trackedFiles) latest.set(file.path, file);
  return [...latest.values()];
}

export function egmVersionTag(run: EgmWorkflowRun): string {
  return sha256Buffer(Buffer.from(JSON.stringify([run.id, run.updatedAt, run.stages.map(s =>
    [s.id, s.status, s.deliverableId, s.deliverablePath, s.deliverableSha256])])));
}

export function comparisonVersionTag(cmp: ParallelComparisonResult): string {
  return sha256Buffer(Buffer.from(JSON.stringify([cmp.id, cmp.createdAt, cmp.left.outputSha256, cmp.right.outputSha256])));
}

export function gateVersionTag(run: WorkflowRun, step: WorkflowRunStep): string {
  return sha256Buffer(Buffer.from(JSON.stringify([
    run.projectId, run.taskId, run.id, run.templateId, run.templateVersion, run.title, run.updatedAt,
    step.id, step.outputExcerpt, gateTrackedFiles(run, step),
    run.steps.filter(item => item.id === step.id || item.dependsOn.includes(step.id)).map(item => [
      item.id, item.kind, item.title, item.agentId, item.requiredCapabilities,
      item.promptTemplate, item.dependsOn, !!item.gateRequiresApproval, !!item.gateApproved,
    ]),
  ])));
}
