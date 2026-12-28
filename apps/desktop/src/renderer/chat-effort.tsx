import { useId, useSyncExternalStore } from 'react';
import type { CodexModelsCatalog } from '../../../../packages/contracts/src/codex-project.ts';
import { availableEfforts, effortLabel, isModelEffort, type ModelEffort } from '../../../../packages/contracts/src/model-effort.ts';

// Store only the preference. Model, project and provider are part of its key,
// so a stale choice cannot override a newly selected destination.
const preferences = new Map<string, ModelEffort | undefined>();
const subscribers = new Set<() => void>();
function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => { subscribers.delete(notify); };
}
function read(key: string) {
  if (preferences.has(key)) return preferences.get(key);
  try {
    const saved = localStorage.getItem(key);
    return isModelEffort(saved) ? saved : undefined;
  } catch { return undefined; }
}

export function useChatEffort(projectId: string | null, agent: string, model: string, catalog?: CodexModelsCatalog | null) {
  const provider = agent === 'claude-code' ? 'claude' : agent;
  const key = 'arconte.effort.v1.' + JSON.stringify([projectId || null, provider, model]);
  const supported = provider === 'codex' || provider === 'claude';
  const advertised = provider === 'codex' && catalog
    ? catalog.models.find(m => (m.model || m.id) === model)?.efforts ?? [] : undefined;
  const choices = supported && model ? availableEfforts(provider, model, advertised) : [];
  const saved = useSyncExternalStore(subscribe, () => supported && model ? read(key) : undefined);
  const value = saved && choices.includes(saved) ? saved : undefined;
  function change(next: string) {
    if (next !== '' && (!isModelEffort(next) || !choices.includes(next))) return;
    const choice = isModelEffort(next) ? next : undefined;
    preferences.set(key, choice);
    try {
      if (choice) localStorage.setItem(key, choice);
      else localStorage.removeItem(key);
    } catch { /* Keep the choice in this window when storage is unavailable. */ }
    subscribers.forEach(notify => notify());
  }
  return { supported, choices, value, change, agent: provider === 'codex' ? 'Codex' : 'Claude Code' };
}

export function EffortPicker({ setting, disabled, testId, onChange }: {
  setting: ReturnType<typeof useChatEffort>; disabled: boolean; testId: string; onChange?: () => void;
}) {
  const hint = useId();
  if (!setting.supported) return null;
  const available = setting.choices.length > 0;
  const help = available
    ? 'Los niveles altos pueden consumir más tiempo y cuota. El cliente puede aplicar límites.'
    : 'Selecciona un modelo que permita elegir el esfuerzo.';
  return <label className="chat-effort" title={help}>Esfuerzo
    <select data-testid={testId} aria-label={'Esfuerzo de ' + setting.agent} aria-describedby={hint}
      value={setting.value ?? ''} disabled={disabled || !available}
      onChange={event => { setting.change(event.currentTarget.value); onChange?.(); }}>
      <option value="">{available ? 'Según el cliente' : 'Sin ajuste manual'}</option>
      {setting.choices.map(level => <option key={level} value={level}>{effortLabel(level)}</option>)}
    </select>
    <span id={hint} className="visually-hidden">{help}</span>
  </label>;
}
