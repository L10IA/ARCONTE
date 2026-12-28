import { DELEGATION_AGENT_IDS, orderAgentIds } from '../../contracts/src/agent.ts';
import { cliAgentModels } from '../../contracts/src/cli-agent-project.ts';
import type { PolicyAgentId } from '../../contracts/src/policy-broker.ts';
import type {
  EgmPackMetadata,
  EgmProjectWorkflowConfig,
  EgmReviewerPersonaId,
  EgmReviewerPersonaSummary,
  EgmStageAction,
  EgmStageConfig,
  EgmStageRole,
  EgmStandardId,
  EgmStandardSummary,
  WorkflowTemplate,
} from '../../contracts/src/workflow-studio.ts';

export const EGM_FACTORY_PACK_VERSION = '0.1.1';
export const EGM_BUILTIN_TEMPLATE_ID = 'builtin-egm-design-review';
export const EGM_LICENSE_ID = 'Apache-2.0' as const;
export const EGM_SOURCE_PACKAGE = 'google/elephant-goldfish-model';
export const EGM_NOTICE_LOCATION = 'resources/egm/LICENSE';

export const EGM_STAGE_ROLES: readonly EgmStageRole[] = [
  'draft',
  'review',
  'propose-adjustments',
];

export const EGM_STAGE_ACTIONS: readonly EgmStageAction[] = [
  'redactar',
  'revisar',
  'evaluar-y-proponer',
  'sintetizar',
];

export const EGM_CONFIGURABLE_AGENTS: readonly PolicyAgentId[] = orderAgentIds(DELEGATION_AGENT_IDS, ['claude-code', 'codex']);

export const EGM_DEFAULT_MODELS: Record<PolicyAgentId, string> = {
  'claude-code': 'claude-opus-5-5',
  codex: 'gpt-6.2-astra',
  antigravity: 'gemini-4-neon-high',
  opencode: 'omniroute/auto/best-coding',
  kimi: 'omniroute/cfp/moonshotai/kimi-k2.7-code',
  deepseek: 'omniroute/cfp/deepseek-ai/deepseek-v4-pro-0813',
  forja: 'forja-local',
};

export const EGM_STANDARDS: readonly EgmStandardSummary[] = [
  {
    id: 'feature-spec',
    name: 'Especificación de funcionalidad',
    summary:
      'Evalúa alternativas reales, riesgos cuantificados, límites de escala/latencia y criterios de verificación sin sesgo retrospectivo.',
    checklist: [
      'Enuncia el problema raíz y restricciones no negociables antes de proponer diseño.',
      'Documenta al menos dos alternativas descartadas con concesiones reales.',
      'Identifica riesgos operativos, modos de fallo, latencia y supuestos reversibles.',
      'Define pruebas o comprobaciones objetivas para dar el diseño por válido.',
    ],
  },
  {
    id: 'heilmeier',
    name: 'Catecismo de Heilmeier',
    summary:
      'Contrasta objetivo, estado del arte, novedad, impacto medible, riesgos técnicos, costo y hitos intermedios/finales.',
    checklist: [
      'Qué intentas hacer con claridad técnica y sin jerga vaga.',
      'Cómo se resuelve hoy y cuáles son sus límites concretos.',
      'Qué es genuinamente nuevo en tu enfoque y por qué tendrá éxito.',
      'A quién impacta si funciona, cuánto cuesta y qué hitos permiten validarlo.',
    ],
  },
  {
    id: 'implementation-readiness',
    name: 'Listo para implementar',
    summary:
      'Regla de cero decisiones implícitas: rutas exactas, contratos, manejo de errores y orden de pasos verificable por otro agente.',
    checklist: [
      'Cero decisiones arquitectónicas o nombres de contratos dejados al implementador.',
      'Especifica rutas de archivo, tipos públicos, invariantes de seguridad y manejo de errores.',
      'Divide la ejecución en fases con criterio de comprobación determinista tras cada fase.',
      'Declara explícitamente qué queda fuera de alcance para evitar expansión involuntaria.',
    ],
  },
  {
    id: 're-implementation',
    name: 'Especificación de reimplementación',
    summary:
      'Regla de cero supuestos: comportamiento observable completo, esquema de datos y casos límite sin inferencias implícitas.',
    checklist: [
      'Cubre entradas, salidas, invariantes de estado y condiciones de borde sin omitir pasos.',
      'Documenta dependencias externas, restricciones de entorno y garantías de compatibilidad.',
      'Evita depender de memoria tácita del código original; cada contrato debe bastarse solo.',
    ],
  },
  {
    id: 'zoom-out',
    name: 'Zoom-Out arquitectónico',
    summary:
      'Simplicidad radical, reutilización de módulos existentes del repositorio y control de complejidad innecesaria (YAGNI).',
    checklist: [
      'Confirma que la solución ataca el problema raíz y no un síntoma secundario.',
      'Reutiliza conectores, almacenes, políticas y utilidades existentes antes de crear capas nuevas.',
      'Elimina abstracciones especulativas o configuraciones que nadie pidió aún.',
      'Verifica que cada nuevo componente justifica su costo de mantenimiento y pruebas.',
    ],
  },
];

export const EGM_REVIEWER_PERSONAS: readonly EgmReviewerPersonaSummary[] = [
  {
    id: 'design_critic',
    name: 'Crítico de diseño (Design Critic)',
    summary: 'Cuestiona arquitectura, supuestos ocultos, seguridad, concurrencia y costos operativos.',
    focusPrompt: 'Identifica fallas estructurales, puntos únicos de falla, riesgos de seguridad y supuestos sin evidencia.',
  },
  {
    id: 'codebase_details',
    name: 'Detalles de código (Codebase Details)',
    summary: 'Verifica exactitud contra contratos reales, tipos, rutas y oportunidades de reutilización en el repo.',
    focusPrompt: 'Compara el borrador contra los archivos fuente adjuntos buscando rutas inexistentes, firmas desalineadas y duplicación.',
  },
  {
    id: 'implementation_readiness',
    name: 'Preparación de implementación',
    summary: 'Comprueba que no queden decisiones ambiguas, huecos de estado ni criterios de verificación sin especificar.',
    focusPrompt: 'Marca cualquier ambigüedad que obligaría al implementador a adivinar contratos, errores o validaciones.',
  },
  {
    id: 'comprehension',
    name: 'Lectura sin contexto (Comprehension)',
    summary: 'Lee con cero conocimiento implícito previo para detectar siglas, saltos lógicos y términos sin definir.',
    focusPrompt: 'Señala dónde un lector nuevo se pierde por referencias tácitas o pasos no explicados.',
  },
  {
    id: 'zoom_out',
    name: 'Vista panorámica (Zoom Out)',
    summary: 'Cuestiona sobreingeniería, YAGNI y complejidad que pueda resolverse reutilizando piezas existentes.',
    focusPrompt: 'Propón simplificaciones concretas si existen capas redundantes o abstracciones prematuras.',
  },
  {
    id: 'structural',
    name: 'Arquitectura estructural',
    summary: 'Audita jerarquía lógica, coherencia entre secciones, simetría y trazabilidad de requisitos.',
    focusPrompt: 'Verifica que cada sección fluya lógicamente y que los criterios de aceptación cubran todo lo propuesto.',
  },
  {
    id: 'style',
    name: 'Precisión editorial (Style)',
    summary: 'Elimina ambigüedades retóricas y exige lenguaje técnico preciso, directo y verificable.',
    focusPrompt: 'Señala afirmaciones vagas o promesas sin métrica o mecanismo verificable.',
  },
  {
    id: 'inventive_catalyst',
    name: 'Catalizador inventivo (TRIZ)',
    summary: 'Detecta contradicciones técnicas entre seguridad, latencia o flexibilidad y busca cómo eliminarlas.',
    focusPrompt: 'Identifica compromisos forzados y sugiere diseños que resuelvan la contradicción raíz.',
  },
  {
    id: 'synthesizer',
    name: 'Sintetizador (Synthesizer)',
    summary: 'Consolida hallazgos por severidad (P0/P1/P2), deduplica repeticiones y prioriza correcciones.',
    focusPrompt: 'Agrupa y prioriza los hallazgos críticos frente a observaciones menores.',
  },
];

export const EGM_DEFAULT_PERSONAS: readonly EgmReviewerPersonaId[] = [
  'design_critic',
  'codebase_details',
  'implementation_readiness',
];

const STANDARD_MAP = new Map<EgmStandardId, EgmStandardSummary>(
  EGM_STANDARDS.map(item => [item.id, item]),
);
const PERSONA_MAP = new Map<EgmReviewerPersonaId, EgmReviewerPersonaSummary>(
  EGM_REVIEWER_PERSONAS.map(item => [item.id, item]),
);
const CONFIGURABLE_AGENT_SET = new Set<PolicyAgentId>(EGM_CONFIGURABLE_AGENTS);
const ACTION_SET = new Set<EgmStageAction>(EGM_STAGE_ACTIONS);
const SAFE_MODEL_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
export const EGM_MAX_INSTRUCTIONS_CHARS = 2500;

/** Checks whether a trimmed model identifier conforms to the authorized catalog for an agent. */
export function isAllowedEgmModelForAgent(agentId: PolicyAgentId, model: string): boolean {
  const clean = model.trim();
  if (!clean || !SAFE_MODEL_PATTERN.test(clean) || clean.startsWith('-')) {
    return false;
  }
  const catalogByAgent: Partial<Record<PolicyAgentId, ReadonlyArray<{ id: string }>>> = {
    'claude-code': cliAgentModels.claude,
    antigravity: cliAgentModels.gemini,
    opencode: cliAgentModels.opencode,
    kimi: cliAgentModels.kimi,
    deepseek: cliAgentModels.deepseek,
  };
  const catalog = catalogByAgent[agentId];
  if (catalog) {
    if (agentId === 'antigravity' && clean.includes('orchestrator')) return false;
    return catalog.some(entry => entry.id === clean);
  }
  if (agentId === 'codex') {
    return !(clean.includes('/') || /^(?:claude-|gemini-|omniroute|opencode)/i.test(clean));
  }
  return true;
}

function assertAllowedAgentModel(stageId: EgmStageRole, agentId: PolicyAgentId, model: string): void {
  if (!model || !SAFE_MODEL_PATTERN.test(model) || model.startsWith('-')) {
    throw new Error(`[egm:invalid-model] Modelo inválido en etapa ${stageId}: "${model}".`);
  }
  if (!isAllowedEgmModelForAgent(agentId, model)) {
    if (agentId === 'codex') {
      throw new Error(
        `[egm:invalid-model] El modelo "${model}" no es compatible con Codex en etapa ${stageId}.`,
      );
    }
    throw new Error(
      `[egm:invalid-model] El modelo "${model}" no pertenece al catálogo autorizado de ${agentId} en etapa ${stageId}.`,
    );
  }
}

export function buildDefaultEgmConfig(projectId: string, updatedAt: string): EgmProjectWorkflowConfig {
  return {
    projectId,
    standardId: 'feature-spec',
    personas: [...EGM_DEFAULT_PERSONAS],
    updatedAt,
    stages: [
      {
        id: 'draft',
        title: '1. Redacción del borrador (Elefante)',
        enabled: true,
        action: 'redactar',
        agentId: 'claude-code',
        model: 'claude-opus-5-5',
        instructions:
          'Redacta una especificación técnica clara, verificable y alineada al estándar EGM elegido usando solo evidencia presente en el objetivo y los archivos fuente adjuntos.',
        freshSession: true,
        readOnly: true,
      },
      {
        id: 'review',
        title: '2. Revisión independiente (Pez dorado · sesión nueva)',
        enabled: true,
        action: 'revisar',
        agentId: 'codex',
        model: 'gpt-6.2-astra',
        instructions:
          'Audita el borrador desde cero en solo lectura sin conocimiento previo de la redacción. Clasifica hallazgos por severidad (P0/P1/P2) con evidencia concreta y veredicto.',
        freshSession: true,
        readOnly: true,
      },
      {
        id: 'propose-adjustments',
        title: '3. Evaluación y propuesta de ajustes (Elefante)',
        enabled: true,
        action: 'evaluar-y-proponer',
        agentId: 'claude-code',
        model: 'claude-opus-5-5',
        instructions:
          'Evalúa cada hallazgo del informe de revisión: indica cuáles aceptas, cuáles rechazas con justificación y redacta los ajustes propuestos listos para aprobación humana sin modificar código.',
        freshSession: false,
        readOnly: true,
      },
    ],
  };
}

export function getEgmPackMetadata(nowIso = new Date().toISOString()): EgmPackMetadata {
  return {
    id: 'egm',
    displayName: 'Elephant-Goldfish Model (EGM)',
    version: EGM_FACTORY_PACK_VERSION,
    license: EGM_LICENSE_ID,
    sourcePackage: EGM_SOURCE_PACKAGE,
    noticeLocation: EGM_NOTICE_LOCATION,
    builtinTemplateId: EGM_BUILTIN_TEMPLATE_ID,
    standards: EGM_STANDARDS.map(s => ({ ...s, checklist: [...s.checklist] })),
    personas: EGM_REVIEWER_PERSONAS.map(p => ({ ...p })),
    defaultConfig: buildDefaultEgmConfig('default', nowIso),
  };
}

export function buildBuiltinEgmTemplate(nowIso: string): WorkflowTemplate {
  return {
    id: EGM_BUILTIN_TEMPLATE_ID,
    name: 'EGM · Revisión de diseño (Elephant-Goldfish)',
    description:
      'Flujo preinstalado EGM v0.1.1 (Apache-2.0): borrador inicial → revisión independiente en sesión nueva (solo lectura) → evaluación y propuesta de ajustes con compuerta de aprobación humana.',
    version: 1,
    builtIn: true,
    steps: [
      {
        id: 'draft',
        title: 'Redacción del borrador (Elefante)',
        kind: 'plan',
        agentId: 'claude-code',
        dependsOn: [],
        promptTemplate: 'Redacta el borrador de diseño para {{projectName}} con estándar EGM.',
        requiredCapabilities: ['file-read'],
      },
      {
        id: 'review',
        title: 'Revisión independiente (Pez dorado)',
        kind: 'review',
        agentId: 'codex',
        dependsOn: ['draft'],
        promptTemplate: 'Audita en sesión nueva y solo lectura el borrador y {{targetFiles}}.',
        requiredCapabilities: ['file-read'],
      },
      {
        id: 'propose-adjustments',
        title: 'Propuesta de ajustes (Elefante)',
        kind: 'verification',
        agentId: 'claude-code',
        dependsOn: ['review'],
        promptTemplate: 'Evalúa hallazgos del informe y propón ajustes sujetos a aprobación humana.',
        requiredCapabilities: ['file-read'],
        gateRequiresApproval: true,
      },
    ],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function validateAndNormalizeEgmConfig(input: {
  projectId: string;
  standardId: EgmStandardId;
  personas: EgmReviewerPersonaId[];
  stages: EgmStageConfig[];
  updatedAt: string;
}): EgmProjectWorkflowConfig {
  const projectId = input.projectId?.trim();
  if (!projectId) {
    throw new Error('[egm:invalid-config] Indica el proyecto para guardar la configuración EGM.');
  }
  if (!STANDARD_MAP.has(input.standardId)) {
    throw new Error(`[egm:invalid-standard] Estándar EGM desconocido: ${String(input.standardId)}`);
  }
  if (!Array.isArray(input.personas) || input.personas.length === 0) {
    throw new Error('[egm:invalid-personas] Selecciona al menos una perspectiva de revisión EGM.');
  }
  const uniquePersonas: EgmReviewerPersonaId[] = [];
  for (const persona of input.personas) {
    if (!PERSONA_MAP.has(persona)) {
      throw new Error(`[egm:invalid-personas] Perspectiva EGM desconocida: ${String(persona)}`);
    }
    if (!uniquePersonas.includes(persona)) uniquePersonas.push(persona);
  }
  if (!Array.isArray(input.stages) || input.stages.length !== 3) {
    throw new Error('[egm:invalid-stages] La configuración EGM requiere exactamente las 3 etapas definidas.');
  }

  const byRole = new Map<EgmStageRole, EgmStageConfig>();
  for (const rawStage of input.stages) {
    if (!rawStage || !EGM_STAGE_ROLES.includes(rawStage.id)) {
      throw new Error(`[egm:invalid-stages] Rol de etapa EGM inválido: ${String(rawStage?.id)}`);
    }
    if (byRole.has(rawStage.id)) {
      throw new Error(`[egm:invalid-stages] Etapa EGM duplicada: ${rawStage.id}`);
    }
    if (!CONFIGURABLE_AGENT_SET.has(rawStage.agentId)) {
      throw new Error(`[egm:invalid-agent] Proveedor no compatible en etapa ${rawStage.id}: ${String(rawStage.agentId)}`);
    }
    if (!ACTION_SET.has(rawStage.action)) {
      throw new Error(`[egm:invalid-action] Acción no válida en etapa ${rawStage.id}: ${String(rawStage.action)}`);
    }
    const model = typeof rawStage.model === 'string' ? rawStage.model.trim() : '';
    assertAllowedAgentModel(rawStage.id, rawStage.agentId, model);
    const title = typeof rawStage.title === 'string' ? rawStage.title.trim() : '';
    if (!title || title.length > 160) {
      throw new Error(`[egm:invalid-stages] Título inválido en etapa ${rawStage.id}.`);
    }
    const instructions =
      typeof rawStage.instructions === 'string'
        ? rawStage.instructions.replace(/\0/g, '').toWellFormed().trim()
        : '';
    if (!instructions || instructions.length > EGM_MAX_INSTRUCTIONS_CHARS) {
      throw new Error(
        `[egm:invalid-stages] Las instrucciones de ${rawStage.id} deben tener entre 1 y ${EGM_MAX_INSTRUCTIONS_CHARS} caracteres.`,
      );
    }

    const isReview = rawStage.id === 'review';
    const isDraft = rawStage.id === 'draft';
    byRole.set(rawStage.id, {
      id: rawStage.id,
      title,
      enabled: isDraft || isReview ? true : Boolean(rawStage.enabled),
      action: rawStage.action,
      agentId: rawStage.agentId,
      model,
      instructions,
      // Invariants: reviewer ALWAYS runs fresh and read-only; no stage edits project source files automatically.
      freshSession: isReview ? true : isDraft ? true : Boolean(rawStage.freshSession),
      readOnly: true,
    });
  }

  return {
    projectId,
    standardId: input.standardId,
    personas: uniquePersonas,
    updatedAt: input.updatedAt,
    stages: EGM_STAGE_ROLES.map(role => byRole.get(role)!),
  };
}

function sanitizeWellFormed(text: string): string {
  return text.replace(/\0/g, '').toWellFormed();
}

function clampBlock(text: string, maxChars: number, label: string): string {
  const clean = sanitizeWellFormed(text).trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars).toWellFormed()}\n\n[${label} acotado a ${maxChars} caracteres de ${clean.length}]`;
}

function safeMarkdownFence(content: string): string {
  let maxTicks = 2;
  for (const m of content.matchAll(/`{3,}/g)) {
    if (m[0].length > maxTicks) maxTicks = m[0].length;
  }
  return '`'.repeat(Math.min(12, maxTicks + 1));
}

export function buildEgmStagePromptAndContext(params: {
  stage: EgmStageConfig;
  objective: string;
  standardId: EgmStandardId;
  personas: EgmReviewerPersonaId[];
  sourceDocuments: Array<{ relativePath: string; content: string }>;
  draftOutput?: string;
  reviewOutput?: string;
}): { prompt: string; contextMarkdown: string } {
  const standard = STANDARD_MAP.get(params.standardId) ?? EGM_STANDARDS[0]!;
  const personaList = params.personas
    .map(id => PERSONA_MAP.get(id))
    .filter((p): p is EgmReviewerPersonaSummary => Boolean(p));

  const headerLines: string[] = [
    `# Contexto EGM (${EGM_SOURCE_PACKAGE} v${EGM_FACTORY_PACK_VERSION})`,
    '',
    `**Etapa actual:** ${params.stage.title} (rol \`${params.stage.id}\`, acción \`${params.stage.action}\`)`,
    `**Estándar:** ${standard.name} (\`${standard.id}\`) — ${standard.summary}`,
    '',
    '## Criterios del estándar',
    ...standard.checklist.map(item => `- ${item}`),
    '',
    '## Objetivo ingresado por el usuario',
    clampBlock(params.objective, 3500, 'objetivo'),
  ];

  // Reserve priority stage outputs FIRST so source excerpts never push draft/review past context budget.
  const priorityBlocks: string[] = [];
  if (params.stage.id === 'review') {
    priorityBlocks.push(
      '',
      '## Perspectivas Goldfish activas (evaluación independiente en sesión nueva)',
      ...personaList.map(p => `- **${p.name}**: ${p.focusPrompt}`),
      '',
      '## Borrador a auditar',
      clampBlock(params.draftOutput ?? '', 6500, 'borrador'),
    );
  } else if (params.stage.id === 'propose-adjustments') {
    priorityBlocks.push(
      '',
      '## Borrador original',
      clampBlock(params.draftOutput ?? '', 4800, 'borrador'),
      '',
      '## Informe de revisión independiente',
      clampBlock(params.reviewOutput ?? '', 6500, 'informe de revisión'),
    );
  }

  const maxContextChars = 17_500;
  const fixedLen = headerLines.join('\n').length + priorityBlocks.join('\n').length;
  const remainingForSources = Math.max(0, maxContextChars - fixedLen - 400);

  const sourceBlocks: string[] = [];
  if (
    params.sourceDocuments.length > 0 &&
    params.stage.id !== 'propose-adjustments' &&
    remainingForSources >= 300
  ) {
    const perFileLimit = Math.max(200, Math.floor((remainingForSources - params.sourceDocuments.length * 80) / params.sourceDocuments.length));
    sourceBlocks.push('', '## Archivos de referencia del proyecto (solo lectura)');
    for (const doc of params.sourceDocuments) {
      const clamped = clampBlock(doc.content, perFileLimit, doc.relativePath);
      const fence = safeMarkdownFence(clamped);
      sourceBlocks.push(`### ${doc.relativePath}`, fence, clamped, fence);
    }
  }

  const rawContext = [...headerLines, ...sourceBlocks, ...priorityBlocks].join('\n');
  const contextMarkdown =
    rawContext.length <= maxContextChars
      ? sanitizeWellFormed(rawContext)
      : sanitizeWellFormed(rawContext.slice(0, maxContextChars));

  const cleanInstructions = sanitizeWellFormed(params.stage.instructions).trim();
  const prompt = sanitizeWellFormed(
    [
      `[EGM ${EGM_FACTORY_PACK_VERSION} · ${params.stage.id} · acción:${params.stage.action}]`,
      `Modo estricto de solo lectura: NO modifiques archivos del repositorio ni ejecutes escritura directa; entrega únicamente tu análisis/propuesta en Markdown.`,
      `Instrucciones específicas de etapa:\n${cleanInstructions}`,
      'Trabaja exclusivamente sobre el contexto EGM proporcionado sin asumir decisiones ni inventario fuera de esa evidencia.',
    ].join('\n\n'),
  );

  return { prompt, contextMarkdown };
}
