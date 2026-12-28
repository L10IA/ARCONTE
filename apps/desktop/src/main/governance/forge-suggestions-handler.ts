import type { DecideForgeSuggestionInput, ForgeObservationInputs, ForgeObservationScope, ForgeSuggestionsApi, ForgeSuggestionsSnapshot } from '../../../../../packages/contracts/src/forge-suggestions.ts';
import { asRecord, rejectUnsafeIpcInput, sanitizeIpcError } from './ipc-input.ts';

const methods = new Set(['getSnapshot', 'listPending', 'evaluateAuthorized', 'decide', 'unsilence']);
const EXTRA_FORBIDDEN = ['projectRoot', 'rootDir', 'filePath', 'inputs'] as const;
function filterSnapshot(snapshot: ForgeSuggestionsSnapshot, known: Set<string>): ForgeSuggestionsSnapshot {
  const suggestions = snapshot.suggestions.filter(suggestion => known.has(suggestion.projectId));
  const fingerprints = new Set(suggestions.map(suggestion => suggestion.patternFingerprint));
  const silenceRules = snapshot.silenceRules.filter(rule =>
    rule.scope === 'global' ? fingerprints.has(rule.patternFingerprint) : rule.projectId !== null && known.has(rule.projectId));
  return { ...snapshot, statePath: 'forge-suggestions-v1.json', suggestions, silenceRules, totalCount: suggestions.length, pendingCount: suggestions.filter(suggestion => suggestion.status === 'pending').length };
}
function fields(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error('Parámetros inválidos.');
}
function safeError(error: unknown): Error {
  return sanitizeIpcError(error, 'No se pudo completar la operación de sugerencias.');
}
export function createForgeSuggestionsHandler(service: ForgeSuggestionsApi, getKnownProjectIds: () => string[], collectInputs: (ids: string[]) => Promise<ForgeObservationInputs>): (method: unknown, input?: unknown) => Promise<unknown> {
  let queue: Promise<unknown> = Promise.resolve();
  return async (method, input) => {
    try {
      if (typeof method !== 'string' || !methods.has(method)) throw new Error('Operación desconocida.');
      rejectUnsafeIpcInput(input, EXTRA_FORBIDDEN);
      if (method === 'getSnapshot' && input !== undefined) throw new Error('Parámetros inválidos.');
      if (method === 'listPending' && input !== undefined && (typeof input !== 'string' || !input.trim())) throw new Error('Proyecto inválido.');
      if (method === 'unsilence' && (typeof input !== 'string' || !input.trim())) throw new Error('Regla inválida.');
      let scope: ForgeObservationScope | undefined;
      if (method === 'evaluateAuthorized') {
        const value = asRecord(input);
        fields(value, ['authorizedProjectIds', 'authorizedSessionIds', 'allowImportedSessions', 'allowQaFailures', 'allowArtifactReuse']);
        if (!Array.isArray(value.authorizedProjectIds) || !value.authorizedProjectIds.every(id => typeof id === 'string' && !!id.trim()) ||
          (value.authorizedSessionIds !== undefined && (!Array.isArray(value.authorizedSessionIds) || !value.authorizedSessionIds.every(id => typeof id === 'string' && !!id.trim()))) ||
          ['allowImportedSessions', 'allowQaFailures', 'allowArtifactReuse'].some(key => value[key] !== undefined && typeof value[key] !== 'boolean')) throw new Error('Alcance inválido.');
        const known = new Set(getKnownProjectIds());
        scope = { ...value, authorizedProjectIds: [...new Set((value.authorizedProjectIds as string[]).map(id => id.trim()).filter(id => known.has(id)))] } as ForgeObservationScope;
      }
      if (method === 'decide') {
        const value = asRecord(input);
        fields(value, ['suggestionId', 'action', 'postponeHours', 'silenceScope', 'note']);
        if (typeof value.suggestionId !== 'string' || !value.suggestionId.trim() || !['create-in-forge', 'postpone', 'dismiss-here'].includes(value.action as string) ||
          (value.postponeHours !== undefined && (typeof value.postponeHours !== 'number' || !Number.isFinite(value.postponeHours))) ||
          (value.silenceScope !== undefined && value.silenceScope !== 'project' && value.silenceScope !== 'global') ||
          (value.note !== undefined && typeof value.note !== 'string')) throw new Error('Decisión inválida.');
      }
      const run = async (): Promise<unknown> => {
        switch (method) {
          case 'getSnapshot': {
            const snapshot = await service.getSnapshot();
            const known = new Set(getKnownProjectIds());
            return filterSnapshot(snapshot, known);
          }
          case 'listPending': {
            const known = new Set(getKnownProjectIds());
            const projectId = typeof input === 'string' ? input.trim() : undefined;
            if (projectId && !known.has(projectId)) return [];
            return (await service.listPending(projectId)).filter(suggestion => known.has(suggestion.projectId));
          }
          case 'evaluateAuthorized': {
            if (!scope!.authorizedProjectIds.length) return { schemaVersion: 1, statePath: 'forge-suggestions-v1.json', pendingCount: 0, totalCount: 0, suggestions: [], silenceRules: [], updatedAt: new Date().toISOString() };
            return filterSnapshot(await service.evaluate(scope!, await collectInputs(scope!.authorizedProjectIds)), new Set(getKnownProjectIds()));
          }
          case 'decide': {
            const known = new Set(getKnownProjectIds());
            const snapshot = await service.getSnapshot();
            const suggestion = snapshot.suggestions.find(item => item.suggestionId === (input as DecideForgeSuggestionInput).suggestionId);
            if (!suggestion || !known.has(suggestion.projectId)) throw new Error('Sugerencia fuera de alcance.');
            const result = await service.decide(input as DecideForgeSuggestionInput);
            return { ...result, snapshot: filterSnapshot(result.snapshot, known) };
          }
          case 'unsilence': {
            const known = new Set(getKnownProjectIds());
            const snapshot = await service.getSnapshot();
            const rule = snapshot.silenceRules.find(item => item.ruleId === input);
            if (!rule || (rule.scope === 'global'
              ? !snapshot.suggestions.some(item => known.has(item.projectId) && item.patternFingerprint === rule.patternFingerprint)
              : rule.projectId === null || !known.has(rule.projectId))) throw new Error('Regla fuera de alcance.');
            return filterSnapshot(await service.unsilence(input as string), known);
          }
        }
      };
      const current = queue.catch(() => undefined).then(run);
      queue = current;
      return await current;
    } catch (error) { throw safeError(error); }
  };
}
