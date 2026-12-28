/** A missing effort leaves the runtime in control, including on resumed sessions. */
const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type ModelEffort = typeof levels[number];
const names: Record<ModelEffort, string> = {
  minimal: 'Mínimo', low: 'Bajo', medium: 'Medio', high: 'Alto', xhigh: 'Muy alto', max: 'Máximo', ultra: 'Ultra',
};
export function effortLabel(value?: ModelEffort): string {
  return value ? names[value] : 'Según el cliente';
}
export function isModelEffort(value: unknown): value is ModelEffort {
  return typeof value === 'string' && levels.some(level => level === value);
}

export function chatDefaultModel(agent: 'codex' | 'claude' | 'claude-code'): string {
  return agent === 'codex' ? 'gpt-6.2-astra' : 'claude-opus-5-5';
}

/** Codex validates the requested level against the actual session before dispatch.
 * The offline picker can suggest common levels without probing an account. An
 * explicitly empty list from a client never falls back to these suggestions. */
export function availableEfforts(agent: string, model: string, advertised?: readonly ModelEffort[]): ModelEffort[] {
  if (agent === 'codex') {
    if (advertised !== undefined) return levels.filter(level => advertised.includes(level));
    return /^gpt-[56](?:[.-]|$)/i.test(model) ? ['low', 'medium', 'high', 'xhigh'] : [];
  }
  if (agent !== 'claude-code' && agent !== 'claude') return [];
  if (/^claude-(opus|sonnet)-4-6(?:-\d{8})?$/.test(model)) return ['low', 'medium', 'high', 'max'];
  if (/^claude-(?:fable-5-2|opus-5-6|(?:opus|sonnet|haiku)-5-5|(?:opus|sonnet)-5|opus-4-[78])(?:-\d{8})?$/.test(model)) {
    return ['low', 'medium', 'high', 'xhigh', 'max'];
  }
  return [];
}

export function checkModelEffort(agent: string, model: string, value: unknown): ModelEffort | undefined {
  if (value === undefined) return;
  if (!isModelEffort(value) || !model.trim() || (agent !== 'codex' && !availableEfforts(agent, model).includes(value))) {
    throw new Error('El esfuerzo solicitado no es compatible con el modelo. Revisa la selección.');
  }
  return value;
}
