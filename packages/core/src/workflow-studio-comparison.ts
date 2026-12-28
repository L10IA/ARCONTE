import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import type {
  ParallelCompareCandidateInput,
  ParallelComparisonResult,
  ParallelFileDiffEntry,
  ParallelProposedFile,
  ParallelRunBranch,
  RunParallelComparisonInput,
} from '../../contracts/src/workflow-studio.ts';
import { sha256Buffer } from './forge-paths.ts';
import type { PolicyBrokerService } from './policy-broker-service.ts';
import { computeStructuredTextDiff } from './workflow-studio-diff.ts';
import { VALID_AGENTS } from './workflow-studio-templates.ts';

export interface WorkflowExecutorResult {
  outputText: string;
  model?: string | null;
  proposedFiles?: { relativePath: string; content: string }[];
}

export type WorkflowAgentExecutor = (input: {
  slot: 'A' | 'B';
  projectId: string;
  projectRoot: string | null;
  agentId: PolicyAgentId;
  model: string | null;
  prompt: string;
  targetFiles: string[];
}) => Promise<WorkflowExecutorResult>;

export interface ParallelComparisonContext {
  policyBroker?: PolicyBrokerService;
  executor?: WorkflowAgentExecutor;
  resolveProjectRoot: (projectId: string) => string | null;
  assertNotUntrusted: (authority?: string) => void;
  now: () => Date;
}

export function defaultDeterministicExecutor(input: {
  slot: 'A' | 'B';
  agentId: PolicyAgentId;
  model: string | null;
  prompt: string;
  targetFiles: string[];
}): WorkflowExecutorResult {
  const targets = input.targetFiles.length > 0 ? input.targetFiles.join(', ') : 'alcance general';
  const promptHash = createHash('sha256').update(input.prompt).digest('hex').slice(0, 10);
  return {
    model: input.model,
    outputText: [
      `Propuesta ${input.slot} (${input.agentId}) · prompt:${promptHash}`,
      `Alcance analizado: ${targets}`,
      `Resumen: ${input.prompt.trim().slice(0, 240)}`,
    ].join('\n'),
    proposedFiles: input.targetFiles.map(file => ({
      relativePath: file,
      content: `// Propuesta ${input.slot} (${input.agentId}) para ${file}\n`,
    })),
  };
}

export async function executeParallelComparison(
  ctx: ParallelComparisonContext,
  input: RunParallelComparisonInput,
): Promise<ParallelComparisonResult> {
  ctx.assertNotUntrusted(input.authority);
  const projectId = input.projectId?.trim();
  if (!projectId) throw new Error('Indica el proyecto para la comparación paralela.');
  const validateBranch = (branch: ParallelCompareCandidateInput, expectedSlot: 'A' | 'B'): void => {
    if (!branch || branch.slot !== expectedSlot) {
      throw new Error(`La rama paralela debe declararse con slot "${expectedSlot}".`);
    }
    if (!VALID_AGENTS.has(branch.agentId)) {
      throw new Error(`Agente inválido en rama ${expectedSlot}: ${String(branch.agentId)}`);
    }
    if (!branch.prompt?.trim() || branch.prompt.length > 32000) {
      throw new Error(`Escribe una instrucción válida para la rama ${expectedSlot}.`);
    }
  };
  validateBranch(input.left, 'A');
  validateBranch(input.right, 'B');

  const projectRoot = ctx.resolveProjectRoot(projectId);
  if (ctx.policyBroker) {
    for (const branch of [input.left, input.right]) {
      const decision = await ctx.policyBroker.evaluateAccess({
        projectId,
        agentId: branch.agentId,
        capability: 'file-read',
        ...(projectRoot ? { targetPath: projectRoot } : {}),
        authority: input.authority,
      });
      if (!decision.allowed) {
        throw new Error(
          `[workflow-studio:permission-denied] Rama ${branch.slot} (${branch.agentId}) sin permiso file-read: ${decision.reason}`,
        );
      }
    }
  }

  const sanitizeTargetFiles = (files?: string[]): string[] => {
    if (!Array.isArray(files)) return [];
    return files.map(raw => {
      const trimmed = raw.trim().replaceAll('\\', '/');
      if (!trimmed || trimmed.includes('\0') || isAbsolute(trimmed) || trimmed.includes(':')) {
        throw new Error(`Ruta propuesta inválida en comparación paralela: ${raw}`);
      }
      const parts = trimmed.split('/').filter(Boolean);
      if (parts.length === 0 || parts.some(p => p === '.' || p === '..')) {
        throw new Error(`La ruta "${raw}" no puede salir de la carpeta del proyecto.`);
      }
      return parts.join('/');
    });
  };

  const leftTargets = sanitizeTargetFiles(input.left.targetFiles);
  const rightTargets = sanitizeTargetFiles(input.right.targetFiles);
  const executorKind = ctx.executor ? 'external' : 'deterministic';
  const execute = ctx.executor ?? (args => Promise.resolve(defaultDeterministicExecutor(args)));

  const runBranch = async (
    candidate: ParallelCompareCandidateInput,
    targets: string[],
  ): Promise<ParallelRunBranch> => {
    const start = Date.now();
    try {
      const res = await execute({
        slot: candidate.slot,
        projectId,
        projectRoot,
        agentId: candidate.agentId,
        model: candidate.model?.trim() || null,
        prompt: candidate.prompt.trim(),
        targetFiles: targets,
      });
      const outputText = (res.outputText ?? '').slice(0, 48000);
      const proposedFiles: ParallelProposedFile[] = [];
      for (const file of res.proposedFiles ?? []) {
        const [cleanRel] = sanitizeTargetFiles([file.relativePath]);
        const content = String(file.content ?? '').slice(0, 256 * 1024);
        proposedFiles.push({
          relativePath: cleanRel!,
          sha256: sha256Buffer(Buffer.from(content, 'utf8')),
          content,
        });
      }
      return {
        slot: candidate.slot,
        agentId: candidate.agentId,
        model: res.model ?? candidate.model?.trim() ?? null,
        status: executorKind === 'deterministic' ? 'simulated' : 'completed',
        outputText,
        outputSha256: sha256Buffer(Buffer.from(outputText, 'utf8')),
        durationMs: Math.max(0, Date.now() - start),
        proposedFiles,
        error: null,
      };
    } catch (error) {
      return {
        slot: candidate.slot,
        agentId: candidate.agentId,
        model: candidate.model?.trim() || null,
        status: 'failed',
        outputText: '',
        outputSha256: sha256Buffer(Buffer.alloc(0)),
        durationMs: Math.max(0, Date.now() - start),
        proposedFiles: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const [leftBranch, rightBranch] = await Promise.all([
    runBranch(input.left, leftTargets),
    runBranch(input.right, rightTargets),
  ]);

  const responseDiff = computeStructuredTextDiff(
    leftBranch.outputText,
    rightBranch.outputText,
    null,
  );

  const leftMap = new Map(leftBranch.proposedFiles.map(f => [f.relativePath, f]));
  const rightMap = new Map(rightBranch.proposedFiles.map(f => [f.relativePath, f]));
  const allPaths = [...new Set([...leftMap.keys(), ...rightMap.keys()])].sort();

  const fileDiffs: ParallelFileDiffEntry[] = allPaths.map(relPath => {
    const l = leftMap.get(relPath);
    const r = rightMap.get(relPath);
    if (l && r) {
      return {
        relativePath: relPath,
        presence: 'both',
        diff: computeStructuredTextDiff(l.content, r.content, relPath),
      };
    }
    if (l) {
      return {
        relativePath: relPath,
        presence: 'left-only',
        diff: computeStructuredTextDiff(l.content, '', relPath),
      };
    }
    return {
      relativePath: relPath,
      presence: 'right-only',
      diff: computeStructuredTextDiff('', r!.content, relPath),
    };
  });

  return {
    id: `cmp-${Date.now()}-${randomUUID().slice(0, 6)}`,
    executorKind,
    projectId,
    taskId: input.taskId?.trim() || null,
    workflowRunId: input.workflowRunId?.trim() || null,
    promptSummary: input.left.prompt.trim().split(/\r?\n/)[0]!.slice(0, 140),
    left: leftBranch,
    right: rightBranch,
    responseDiff,
    fileDiffs,
    chosenSlot: null,
    decisionNote: null,
    createdAt: ctx.now().toISOString(),
  };
}
