import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { hashBoundedFileByFd, isPathWithinRoot } from './security-primitives.ts';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import type {
  AnalyzeFileImpactInput,
  FileDependencyEdge,
  FileDependencyKind,
  FileImpactMap,
  FileImpactTouch,
  OverlapRisk,
  ParallelComparisonResult,
  WorkflowRun,
} from '../../contracts/src/workflow-studio.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import { assertNoSymlinkSegments, readBoundedProjectFile } from './workflow-studio-evidence.ts';

export const IGNORED_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  '.next',
  'coverage',
  '.turbo',
  '.cache',
]);

export const JS_TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
export const MAX_SCANNED_FILES = 2000;
export const MAX_ANALYZED_FILE_BYTES = 512 * 1024;

export function toPosixRelative(projectRoot: string, absPath: string): string {
  return relative(projectRoot, absPath).split(sep).join('/');
}

export function normalizeLookupKey(relPath: string): string {
  const posix = relPath.replaceAll('\\', '/').replace(/^\.\//, '');
  return process.platform === 'win32' ? posix.toLowerCase() : posix;
}

export function normalizeRelativeCandidate(projectRoot: string, rawPath: string): { absPath: string; relPath: string } {
  const cleaned = rawPath.trim();
  if (!cleaned || cleaned.includes('\0')) {
    throw new Error(`Ruta relativa inválida: ${rawPath}`);
  }
  const absPath = isAbsolute(cleaned) ? resolve(cleaned) : resolve(projectRoot, cleaned);
  const rel = relative(projectRoot, absPath);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(`La ruta "${rawPath}" queda fuera de la carpeta del proyecto.`);
  }
  assertNoSymlinkSegments(absPath);
  if (!isPathWithinRoot(projectRoot, absPath)) {
    throw new Error(`La ruta "${rawPath}" queda fuera de la carpeta del proyecto.`);
  }
  return { absPath, relPath: toPosixRelative(projectRoot, absPath) };
}

export function scanProjectPlainFiles(projectRoot: string): {
  byKey: Map<string, string>;
  absByRel: Map<string, string>;
  truncated: boolean;
} {
  const byKey = new Map<string, string>();
  const absByRel = new Map<string, string>();
  let truncated = false;

  const walk = (dir: string): void => {
    if (truncated) return;
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      if (truncated) return;
      const fullPath = join(dir, name);
      let stat;
      try {
        stat = lstatSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (IGNORED_SCAN_DIRS.has(name)) continue;
        walk(fullPath);
      } else if (stat.isFile()) {
        if (byKey.size >= MAX_SCANNED_FILES) {
          truncated = true;
          return;
        }
        const rel = toPosixRelative(projectRoot, fullPath);
        byKey.set(normalizeLookupKey(rel), rel);
        absByRel.set(rel, fullPath);
      }
    }
  };

  walk(projectRoot);
  return { byKey, absByRel, truncated };
}

export function resolveRelativeTarget(
  projectRoot: string,
  fromAbsDir: string,
  specifier: string,
  byKey: Map<string, string>,
): string | null {
  const cleanSpec = specifier.split('#')[0]!.split('?')[0]!.trim();
  if (!cleanSpec || /^(?:https?:|mailto:|data:|file:|#)/i.test(cleanSpec)) return null;
  if (!cleanSpec.startsWith('.')) return null;

  const baseTarget = resolve(fromAbsDir, cleanSpec);
  if (!isPathWithinRoot(projectRoot, baseTarget)) return null;
  const relBase = toPosixRelative(projectRoot, baseTarget);

  const ext = extname(relBase).toLowerCase();
  const candidates = [relBase];
  if (!ext) {
    for (const candidateExt of JS_TS_EXTENSIONS) candidates.push(relBase + candidateExt);
    for (const candidateExt of JS_TS_EXTENSIONS) candidates.push(relBase + '/index' + candidateExt);
  } else if (ext === '.js') {
    const stem = relBase.slice(0, -3);
    candidates.push(stem + '.ts', stem + '.tsx');
  } else if (ext === '.jsx') {
    candidates.push(relBase.slice(0, -4) + '.tsx');
  } else if (ext === '.mjs') {
    candidates.push(relBase.slice(0, -4) + '.mts');
  } else if (ext === '.cjs') {
    candidates.push(relBase.slice(0, -4) + '.cts');
  }
  for (const candidate of candidates) {
    const matched = byKey.get(normalizeLookupKey(candidate));
    if (matched) return matched;
  }
  return null;
}

export function extractStaticDependencies(
  projectRoot: string,
  fromRel: string,
  fromAbs: string,
  byKey: Map<string, string>,
): FileDependencyEdge[] {
  const ext = extname(fromRel).toLowerCase();
  const isCode = JS_TS_EXTENSIONS.includes(ext);
  const isMarkdown = ext === '.md' || ext === '.markdown';
  const isJson = ext === '.json';
  if (!isCode && !isMarkdown && !isJson) return [];

  let content: string;
  try {
    content = readBoundedProjectFile(projectRoot, fromAbs, MAX_ANALYZED_FILE_BYTES).toString('utf8');
  } catch {
    return [];
  }

  const fromDir = dirname(fromAbs);
  const edges = new Map<string, FileDependencyEdge>();
  const addEdge = (specifier: string, kind: FileDependencyKind): void => {
    const resolvedRel = resolveRelativeTarget(projectRoot, fromDir, specifier, byKey);
    if (!resolvedRel || resolvedRel === fromRel) return;
    const key = `${fromRel}\0${resolvedRel}\0${kind}\0${specifier}`;
    edges.set(key, { from: fromRel, to: resolvedRel, specifier, kind });
  };

  if (isCode) {
    const staticImport = /\bimport\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    const reExport = /\bexport\s+(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g;
    const dynamicImport = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    for (const match of content.matchAll(staticImport)) addEdge(match[1]!, 'ts-import');
    for (const match of content.matchAll(reExport)) addEdge(match[1]!, 're-export');
    for (const match of content.matchAll(dynamicImport)) addEdge(match[1]!, 'dynamic-import');
  } else if (isMarkdown) {
    const mdLink = /\[[^\]]*\]\(([^)\s]+)\)/g;
    for (const match of content.matchAll(mdLink)) addEdge(match[1]!, 'markdown-link');
  } else if (isJson) {
    const jsonRef = /"(\$ref|path|entry|main|extends)"\s*:\s*"(\.\.?\/[^"]+)"/g;
    for (const match of content.matchAll(jsonRef)) addEdge(match[2]!, 'json-ref');
  }

  return [...edges.values()];
}

export function resolveImpactProjectRoot(
  registeredRoot: string | null,
  explicitRootRaw?: string,
): string {
  const explicitRoot = explicitRootRaw?.trim();
  if (explicitRoot) {
    if (
      explicitRoot.startsWith('\\\\') ||
      explicitRoot.startsWith('//') ||
      explicitRoot.includes('\0') ||
      /[\r\n]/.test(explicitRoot) ||
      !isAbsolute(explicitRoot)
    ) {
      throw new Error(
        '[workflow-studio:unsafe-project-root] La carpeta del proyecto debe ser una ruta absoluta local sin UNC.',
      );
    }
    const resolvedExplicit = resolve(explicitRoot);
    if (registeredRoot) {
      const normReg =
        process.platform === 'win32' ? resolve(registeredRoot).toLowerCase() : resolve(registeredRoot);
      const normExp =
        process.platform === 'win32' ? resolvedExplicit.toLowerCase() : resolvedExplicit;
      if (normReg !== normExp) {
        throw new Error(
          '[workflow-studio:unsafe-project-root] El projectRoot indicado no coincide con la carpeta registrada del proyecto.',
        );
      }
    }
  }
  const rawRoot = explicitRoot || registeredRoot;
  if (
    !rawRoot ||
    rawRoot.startsWith('\\\\') ||
    rawRoot.startsWith('//') ||
    rawRoot.includes('\0') ||
    /[\r\n]/.test(rawRoot) ||
    !isAbsolute(rawRoot)
  ) {
    throw new Error('El mapa de impacto requiere una carpeta de proyecto absoluta.');
  }
  const projectRoot = resolve(rawRoot);
  assertNoSymlinkSegments(projectRoot);
  if (!existsSync(projectRoot)) {
    throw new Error(`La carpeta del proyecto no existe: ${projectRoot}`);
  }
  assertPlainDirectory(projectRoot);
  return projectRoot;
}

export function computeFileImpactMap(params: {
  projectId: string;
  projectRoot: string;
  input: AnalyzeFileImpactInput;
  runs: readonly WorkflowRun[];
  comparisons: readonly ParallelComparisonResult[];
  nowIso: string;
}): FileImpactMap {
  const { projectId, projectRoot, input, runs, comparisons, nowIso } = params;
  const touchEntries: Array<{
    relPath: string;
    absPath: string;
    touchKind: 'modified' | 'created' | 'referenced';
    sourceAgent: PolicyAgentId | 'user';
    actorLabel: string;
    expectedSha256: string | null;
    taskId?: string;
    workflowRunId?: string;
  }> = [];

  for (const touch of input.touches ?? []) {
    const { absPath, relPath } = normalizeRelativeCandidate(projectRoot, touch.relativePath);
    const actor = touch.sourceAgent ?? 'user';
    touchEntries.push({
      relPath,
      absPath,
      touchKind: touch.touchKind ?? 'modified',
      sourceAgent: actor,
      actorLabel: actor,
      expectedSha256: touch.expectedSha256 ?? null,
      taskId: touch.taskId,
      workflowRunId: touch.workflowRunId,
    });
  }

  if (input.workflowRunId) {
    const run = runs.find(r => r.id === input.workflowRunId);
    if (!run) throw new Error(`Ejecución de flujo no encontrada: ${input.workflowRunId}`);
    for (const step of run.steps) {
      for (const tracked of step.trackedFiles) {
        const { absPath, relPath } = normalizeRelativeCandidate(projectRoot, tracked.path);
        touchEntries.push({
          relPath,
          absPath,
          touchKind: step.kind === 'implementation' ? 'modified' : 'referenced',
          sourceAgent: step.agentId,
          actorLabel: `${step.agentId}:${step.id}`,
          expectedSha256: tracked.sha256AtImplementation,
          workflowRunId: run.id,
        });
      }
    }
  }

  if (input.comparisonId) {
    const cmp = comparisons.find(c => c.id === input.comparisonId);
    if (!cmp) throw new Error(`Comparación no encontrada: ${input.comparisonId}`);
    for (const branch of [cmp.left, cmp.right]) {
      for (const proposed of branch.proposedFiles) {
        const { absPath, relPath } = normalizeRelativeCandidate(projectRoot, proposed.relativePath);
        touchEntries.push({
          relPath,
          absPath,
          touchKind: 'modified',
          sourceAgent: branch.agentId,
          actorLabel: `${branch.slot}:${branch.agentId}`,
          expectedSha256: null,
        });
      }
    }
  }

  const scan = scanProjectPlainFiles(projectRoot);
  const touchedByPath = new Map<string, FileImpactTouch>();
  const actorsByPath = new Map<string, Set<string>>();
  const driftRisks = new Map<string, OverlapRisk>();

  for (const entry of touchEntries) {
    let exists = false;
    let sha256: string | null = null;
    if (existsSync(entry.absPath)) {
      const stat = lstatSync(entry.absPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
        throw new Error(`El archivo tocado no es un archivo regular seguro: ${entry.relPath}`);
      }
      exists = true;
      try {
        sha256 = hashBoundedFileByFd(entry.absPath, stat.size, { projectRoot }).sha256;
      } catch (error) {
        throw new Error(`El archivo tocado no es un archivo regular seguro: ${entry.relPath}`, { cause: error });
      }
    }

    const key = normalizeLookupKey(entry.relPath);
    const canonicalRel = scan.byKey.get(key) ?? entry.relPath;
    if (!touchedByPath.has(canonicalRel)) {
      touchedByPath.set(canonicalRel, {
        relativePath: canonicalRel,
        sha256,
        exists,
        touchKind: exists ? entry.touchKind : 'created',
        sourceAgent: entry.sourceAgent,
        ...(entry.taskId ? { taskId: entry.taskId } : {}),
        ...(entry.workflowRunId ? { workflowRunId: entry.workflowRunId } : {}),
      });
    }

    let actors = actorsByPath.get(canonicalRel);
    if (!actors) {
      actors = new Set();
      actorsByPath.set(canonicalRel, actors);
    }
    actors.add(entry.actorLabel);

    if (entry.expectedSha256 && (!exists || sha256 !== entry.expectedSha256)) {
      driftRisks.set(canonicalRel, {
        relativePath: canonicalRel,
        severity: 'high',
        reason: 'hash-drift-since-seal',
        actors: [...actors].sort(),
        detail: exists
          ? 'El SHA-256 actual en disco difiere del hash sellado previamente.'
          : 'El archivo sellado ya no existe en disco.',
      });
    }
  }

  const touchedFiles = [...touchedByPath.values()].sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath),
  );
  const touchedSet = new Set(touchedFiles.map(t => t.relativePath));

  const directEdges = new Map<string, FileDependencyEdge>();
  const reverseEdges = new Map<string, FileDependencyEdge>();
  const consumersByTouched = new Map<string, Set<string>>();

  for (const [relPath, absPath] of scan.absByRel) {
    const edges = extractStaticDependencies(projectRoot, relPath, absPath, scan.byKey);
    for (const edge of edges) {
      const edgeKey = `${edge.from}\0${edge.to}\0${edge.kind}\0${edge.specifier}`;
      if (touchedSet.has(edge.from)) {
        directEdges.set(edgeKey, edge);
      }
      if (touchedSet.has(edge.to)) {
        reverseEdges.set(edgeKey, edge);
        let targets = consumersByTouched.get(edge.from);
        if (!targets) {
          targets = new Set();
          consumersByTouched.set(edge.from, targets);
        }
        targets.add(edge.to);
      }
    }
  }

  const overlapRisks: OverlapRisk[] = [...driftRisks.values()];

  for (const [relPath, actors] of actorsByPath) {
    if (actors.size >= 2) {
      overlapRisks.push({
        relativePath: relPath,
        severity: 'high',
        reason: 'concurrent-multi-agent-touch',
        actors: [...actors].sort(),
        detail: `Archivo tocado simultáneamente por ${actors.size} actores/ramas (${[...actors].sort().join(', ')}).`,
      });
    }
  }

  for (const [consumerRel, targets] of consumersByTouched) {
    if (targets.size >= 2) {
      const actorSet = new Set<string>();
      for (const target of targets) {
        for (const actor of actorsByPath.get(target) ?? []) actorSet.add(actor);
      }
      overlapRisks.push({
        relativePath: consumerRel,
        severity: 'medium',
        reason: 'shared-direct-dependent',
        actors: [...actorSet].sort(),
        detail: `El consumidor "${consumerRel}" depende directamente de ${targets.size} archivos tocados (${[...targets].sort().join(', ')}).`,
      });
    }
  }

  for (const edge of directEdges.values()) {
    if (!touchedSet.has(edge.to)) continue;
    const fromActors = actorsByPath.get(edge.from) ?? new Set();
    const toActors = actorsByPath.get(edge.to) ?? new Set();
    const union = new Set([...fromActors, ...toActors]);
    if (union.size >= 2) {
      overlapRisks.push({
        relativePath: edge.to,
        severity: 'medium',
        reason: 'shared-direct-dependent',
        actors: [...union].sort(),
        detail: `"${edge.from}" depende directamente de "${edge.to}" y ambos tienen cambios de distintos actores.`,
      });
    }
  }

  const severityOrder = { high: 0, medium: 1, low: 2 };
  overlapRisks.sort(
    (a, b) =>
      severityOrder[a.severity] - severityOrder[b.severity] ||
      a.relativePath.localeCompare(b.relativePath) ||
      a.reason.localeCompare(b.reason),
  );

  const sortEdges = (list: Iterable<FileDependencyEdge>): FileDependencyEdge[] =>
    [...list].sort(
      (a, b) =>
        a.from.localeCompare(b.from) ||
        a.to.localeCompare(b.to) ||
        a.kind.localeCompare(b.kind) ||
        a.specifier.localeCompare(b.specifier),
    );

  return {
    projectId,
    projectRoot,
    generatedAt: nowIso,
    scannedFilesCount: scan.byKey.size,
    truncatedScan: scan.truncated,
    touchedFiles,
    directDependencies: sortEdges(directEdges.values()),
    reverseDependents: sortEdges(reverseEdges.values()),
    overlapRisks,
  };
}
