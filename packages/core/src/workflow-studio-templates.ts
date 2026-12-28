import { AGENT_IDS, POLICY_CAPABILITIES } from '../../contracts/src/agent.ts';
import type { PolicyAgentId, PolicyCapability } from '../../contracts/src/policy-broker.ts';
import type {
  WorkflowRun,
  WorkflowStepKind,
  WorkflowStepTemplate,
  WorkflowTemplate,
} from '../../contracts/src/workflow-studio.ts';
import { buildBuiltinEgmTemplate } from './egm-factory-pack.ts';

export const VALID_AGENTS = new Set<PolicyAgentId>(AGENT_IDS);

export const VALID_CAPABILITIES = new Set<PolicyCapability>(POLICY_CAPABILITIES);

export const VALID_STEP_KINDS = new Set<WorkflowStepKind>([
  'plan',
  'implementation',
  'review',
  'verification',
  'parallel-compare',
]);

export function buildBuiltinTemplates(nowIso: string): WorkflowTemplate[] {
  return [
    {
      id: 'builtin-plan-impl-review',
      name: 'Plan → Implementación → Revisión',
      description:
        'Flujo secuencial estándar con sellado SHA-256 en implementación e invalidación ante cambios externos antes de revisión.',
      version: 1,
      builtIn: true,
      steps: [
        {
          id: 'plan',
          title: 'Planificación técnica',
          kind: 'plan',
          agentId: 'antigravity',
          dependsOn: [],
          promptTemplate: 'Analiza {{projectName}} y define alcance, archivos y riesgos.',
          requiredCapabilities: ['file-read'],
        },
        {
          id: 'implementation',
          title: 'Implementación acotada',
          kind: 'implementation',
          agentId: 'claude-code',
          dependsOn: ['plan'],
          promptTemplate: 'Implementa el plan aprobado en {{targetFiles}} preservando invariantes.',
          requiredCapabilities: ['file-read', 'file-write'],
        },
        {
          id: 'review',
          title: 'Revisión cruzada independiente',
          kind: 'review',
          agentId: 'codex',
          dependsOn: ['implementation'],
          promptTemplate: 'Audita los archivos sellados ({{targetFiles}}) y emite veredicto.',
          requiredCapabilities: ['file-read'],
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'builtin-parallel-impl-review',
      name: 'Plan → Dual Paralelo → Comparación → Revisión',
      description:
        'Ejecuta dos propuestas independientes en paralelo, compara sus diffs estructurados y exige confirmación antes de revisar.',
      version: 1,
      builtIn: true,
      steps: [
        {
          id: 'plan',
          title: 'Plan base',
          kind: 'plan',
          agentId: 'antigravity',
          dependsOn: [],
          promptTemplate: 'Define criterios y alcance para {{projectName}}.',
          requiredCapabilities: ['file-read'],
        },
        {
          id: 'impl-a',
          title: 'Propuesta paralela A',
          kind: 'implementation',
          agentId: 'claude-code',
          dependsOn: ['plan'],
          promptTemplate: 'Genera propuesta A para {{targetFiles}}.',
          requiredCapabilities: ['file-read', 'file-write'],
        },
        {
          id: 'impl-b',
          title: 'Propuesta paralela B',
          kind: 'implementation',
          agentId: 'codex',
          dependsOn: ['plan'],
          promptTemplate: 'Genera propuesta B para {{targetFiles}}.',
          requiredCapabilities: ['file-read', 'file-write'],
        },
        {
          id: 'compare',
          title: 'Comparación estructurada y elección',
          kind: 'parallel-compare',
          agentId: 'antigravity',
          dependsOn: ['impl-a', 'impl-b'],
          promptTemplate: 'Compara los diffs de {{previousOutputs}} y elige rama ganadora.',
          requiredCapabilities: ['file-read'],
          gateRequiresApproval: true,
        },
        {
          id: 'review',
          title: 'Revisión final',
          kind: 'review',
          agentId: 'codex',
          dependsOn: ['compare'],
          promptTemplate: 'Verifica integridad SHA-256 y calidad final.',
          requiredCapabilities: ['file-read'],
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    buildBuiltinEgmTemplate(nowIso),
  ];
}

export function validateTemplateSteps(steps: WorkflowStepTemplate[]): WorkflowStepTemplate[] {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('La plantilla de flujo debe incluir al menos un paso.');
  }
  const seenIds = new Set<string>();
  const normalized: WorkflowStepTemplate[] = steps.map(step => {
    const id = step.id?.trim();
    const title = step.title?.trim();
    if (!id || !/^[a-zA-Z0-9._-]+$/.test(id) || id.length > 80) {
      throw new Error(`Identificador de paso inválido: ${String(step.id)}`);
    }
    if (seenIds.has(id)) {
      throw new Error(`Paso duplicado en la plantilla: ${id}`);
    }
    seenIds.add(id);
    if (!title || title.length > 200) {
      throw new Error(`Título inválido en el paso ${id}.`);
    }
    if (!VALID_STEP_KINDS.has(step.kind)) {
      throw new Error(`Tipo de paso desconocido en ${id}: ${String(step.kind)}`);
    }
    if (!VALID_AGENTS.has(step.agentId)) {
      throw new Error(`Agente desconocido en ${id}: ${String(step.agentId)}`);
    }
    const deps = Array.isArray(step.dependsOn) ? [...new Set(step.dependsOn.map(d => d.trim()).filter(Boolean))] : [];
    const caps = Array.isArray(step.requiredCapabilities)
      ? [...new Set(step.requiredCapabilities)]
      : [];
    for (const cap of caps) {
      if (!VALID_CAPABILITIES.has(cap)) {
        throw new Error(`Capacidad inválida en paso ${id}: ${String(cap)}`);
      }
    }
    return {
      id,
      title,
      kind: step.kind,
      agentId: step.agentId,
      dependsOn: deps,
      promptTemplate: typeof step.promptTemplate === 'string' ? step.promptTemplate.trim() : '',
      requiredCapabilities: caps,
      ...(step.gateRequiresApproval ? { gateRequiresApproval: true } : {}),
    };
  });

  // Topological sort to verify all references exist and the graph is a strict DAG (acyclic).
  const byId = new Map(normalized.map(step => [step.id, step]));
  for (const step of normalized) {
    for (const dep of step.dependsOn) {
      if (dep === step.id) {
        throw new Error(`El paso "${step.id}" no puede depender de sí mismo.`);
      }
      if (!byId.has(dep)) {
        throw new Error(`El paso "${step.id}" depende de un paso inexistente: "${dep}".`);
      }
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      throw new Error(`Dependencia cíclica detectada en el flujo alrededor de "${id}".`);
    }
    visiting.add(id);
    const step = byId.get(id)!;
    for (const dep of step.dependsOn) visit(dep);
    visiting.delete(id);
    visited.add(id);
  };
  for (const step of normalized) visit(step.id);

  return normalized;
}

export function recomputeRunReadiness(run: WorkflowRun): void {
  const byId = new Map(run.steps.map(step => [step.id, step]));
  for (const step of run.steps) {
    if (step.status !== 'blocked' && step.status !== 'pending') continue;
    const depsSatisfied = step.dependsOn.every(depId => {
      const dep = byId.get(depId);
      if (!dep || dep.status !== 'completed') return false;
      if (dep.gateRequiresApproval && !dep.gateApproved) return false;
      return true;
    });
    step.status = depsSatisfied ? 'ready' : 'blocked';
  }

  if (run.steps.some(step => step.status === 'invalidated')) {
    run.stage = 'invalidated';
    return;
  }
  const reviewSteps = run.steps.filter(step => step.kind === 'review');
  if (
    reviewSteps.length > 0 &&
    reviewSteps.every(step => step.status === 'completed' && step.verdict === 'approved') &&
    run.steps.every(step => step.status === 'completed')
  ) {
    run.stage = 'approved';
    return;
  }
  if (reviewSteps.some(step => step.status === 'ready' || step.status === 'running')) {
    run.stage = 'review';
    return;
  }
  if (
    run.steps.some(
      step =>
        (step.kind === 'implementation' || step.kind === 'parallel-compare') &&
        (step.status === 'ready' || step.status === 'running' || step.status === 'completed'),
    )
  ) {
    run.stage = 'implementation';
    return;
  }
  run.stage = 'plan';
}
