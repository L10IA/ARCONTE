import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  forgeSuggestionMinRecurrences,
  forgeSuggestionsSchemaVersion,
  ForgeSuggestionsError,
  type DecideForgeSuggestionInput,
  type ForgeArtifactLineageObservation,
  type ForgeFrictionObservation,
  type ForgeGlueCodeObservation,
  type ForgeObservationInputs,
  type ForgeObservationScope,
  type ForgeQaFailureObservation,
  type ForgeSilenceRule,
  type ForgeSuggestionBenefit,
  type ForgeSuggestionCard,
  type ForgeSuggestionDecisionResult,
  type ForgeSuggestionDetectionLevel,
  type ForgeSuggestionMinimalPermissions,
  type ForgeSuggestionRecord,
  type ForgeSuggestionsApi,
  type ForgeSuggestionsSnapshot,
  type ForgeSuggestionStatus,
  type ForgeSuggestionStrategy,
} from '../../contracts/src/forge-suggestions.ts';
import { maxProjectStateBytes, writeProjectState } from '../../storage/src/acp-workspace-store.ts';
import { assertNoSymlinkSegments, ensurePlainDirectory, readBoundedFileByFd } from './security-primitives.ts';

const STATE_FORMAT = 'arconte-forge-suggestions' as const;
const MAX_POSTPONE_HOURS = 720;
const MAX_EVIDENCE_REFS = 24;
const VALID_LEVELS = new Set<ForgeSuggestionDetectionLevel>(['glue-code', 'repetitive-friction', 'qa-gap', 'lineage-reuse']);
const VALID_STATUSES = new Set<ForgeSuggestionStatus>(['pending', 'queued-for-forge', 'postponed', 'dismissed']);
const VALID_STRATEGIES = new Set<ForgeSuggestionStrategy>(['adopt-oss', 'adapt-wrapper', 'build-new', 'reuse-existing']);

interface PersistedForgeSuggestionsState {
  format: typeof STATE_FORMAT;
  version: typeof forgeSuggestionsSchemaVersion;
  updatedAt: string;
  suggestions: ForgeSuggestionRecord[];
  silenceRules: ForgeSilenceRule[];
}

export interface ForgeSuggestionsServiceOptions {
  now?: () => Date;
}

interface CandidateGroup {
  patternFingerprint: string;
  projectId: string;
  level: ForgeSuggestionDetectionLevel;
  canonicalKey: string;
  seenObservationIds: Set<string>;
  occurrences: number;
  blockingIssue: boolean;
  title: string;
  summaries: string[];
  evidenceRefs: string[];
  stepsSaved: number;
  tokensSaved: number;
  strategy: ForgeSuggestionStrategy;
  origin: string;
  expectedLicense: string;
  existingCapabilityId: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(v => typeof v === 'string');
}

function isIsoDateString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function sanitizeText(value: unknown, maxLen = 240): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[<>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeSlug(value: string, fallback = 'capability'): string {
  const cleaned = sanitizeText(value, 80)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), 1_000_000) : 0;
}

function computeFingerprint(level: ForgeSuggestionDetectionLevel, canonicalKey: string): string {
  return createHash('sha256').update(`${level}\0${canonicalKey.toLowerCase()}`).digest('hex');
}

function resolveNowIso(nowOption: (() => Date) | undefined, explicitNow?: string): { iso: string; ms: number } {
  if (explicitNow !== undefined) {
    const parsed = Date.parse(explicitNow);
    if (!Number.isFinite(parsed)) {
      throw new ForgeSuggestionsError('invalid-input', 'Marca temporal inválida.');
    }
    return { iso: new Date(parsed).toISOString(), ms: parsed };
  }
  const current = nowOption ? nowOption() : new Date();
  const ms = current.getTime();
  if (!Number.isFinite(ms)) {
    throw new ForgeSuggestionsError('invalid-input', 'Reloj de servicio inválido.');
  }
  return { iso: current.toISOString(), ms };
}

function defaultMinimalPermissions(files: string[]): ForgeSuggestionMinimalPermissions {
  return {
    files: Array.from(new Set(files.map(f => sanitizeText(f, 160)).filter(Boolean))).slice(0, 12),
    processes: [],
    network: [],
    accounts: [],
    allowPrivilegeEscalation: false,
    allowPowerControl: false,
    injectsIntoPrivilegedRenderer: false,
  };
}

function isValidMinimalPermissions(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isStringArray(value.files) &&
    isStringArray(value.processes) &&
    isStringArray(value.network) &&
    isStringArray(value.accounts) &&
    value.allowPrivilegeEscalation === false &&
    value.allowPowerControl === false &&
    value.injectsIntoPrivilegedRenderer === false
  );
}

function isValidPersistedState(value: unknown): value is PersistedForgeSuggestionsState {
  if (!isRecord(value)) return false;
  if (value.format !== STATE_FORMAT || value.version !== forgeSuggestionsSchemaVersion) return false;
  if (!isIsoDateString(value.updatedAt)) return false;
  if (!Array.isArray(value.suggestions) || !Array.isArray(value.silenceRules)) return false;
  for (const item of value.suggestions) {
    if (!isRecord(item)) return false;
    if (typeof item.suggestionId !== 'string' || !item.suggestionId.trim()) return false;
    if (typeof item.patternFingerprint !== 'string' || !/^[a-f0-9]{64}$/i.test(item.patternFingerprint)) return false;
    if (typeof item.projectId !== 'string' || !item.projectId.trim()) return false;
    if (typeof item.level !== 'string' || !VALID_LEVELS.has(item.level as ForgeSuggestionDetectionLevel)) return false;
    if (typeof item.status !== 'string' || !VALID_STATUSES.has(item.status as ForgeSuggestionStatus)) return false;
    if (typeof item.occurrences !== 'number' || !Number.isInteger(item.occurrences) || item.occurrences < 1) return false;
    if (typeof item.blockingIssue !== 'boolean') return false;
    if (!isIsoDateString(item.createdAt) || !isIsoDateString(item.updatedAt)) return false;
    if (item.postponedUntil !== null && !isIsoDateString(item.postponedUntil)) return false;
    if (item.decisionNote !== null && typeof item.decisionNote !== 'string') return false;
    if (item.requiresHumanForgeApproval !== true || item.requiresIndependentAttestationBeforeActivation !== true || item.readOnlyOrigin !== true) {
      return false;
    }
    if (!isRecord(item.card) || typeof item.card.summary !== 'string' || !isStringArray(item.card.evidenceRefs)) return false;
    const ben = item.card.estimatedBenefit;
    if (
      !isRecord(ben) ||
      typeof ben.summary !== 'string' ||
      typeof ben.determinismGain !== 'boolean' ||
      typeof ben.reproducibilityGain !== 'boolean' ||
      typeof ben.stepsSaved !== 'number' ||
      !Number.isFinite(ben.stepsSaved) ||
      ben.stepsSaved < 0 ||
      typeof ben.tokensSaved !== 'number' ||
      !Number.isFinite(ben.tokensSaved) ||
      ben.tokensSaved < 0 ||
      typeof ben.blockingResolved !== 'boolean'
    ) {
      return false;
    }
    const cap = item.card.proposedCapability;
    if (
      !isRecord(cap) ||
      typeof cap.suggestedId !== 'string' ||
      typeof cap.name !== 'string' ||
      !VALID_STRATEGIES.has(cap.strategy as ForgeSuggestionStrategy) ||
      typeof cap.origin !== 'string' ||
      typeof cap.expectedLicense !== 'string' ||
      !isValidMinimalPermissions(cap.minimalPermissions)
    ) {
      return false;
    }
    if (cap.acquisitionDraft !== undefined) {
      const draft = cap.acquisitionDraft;
      if (!isRecord(draft)) return false;
      if (draft.capabilityId !== undefined && typeof draft.capabilityId !== 'string') return false;
      if (draft.version !== undefined && typeof draft.version !== 'string') return false;
      if (draft.name !== undefined && typeof draft.name !== 'string') return false;
      if (draft.goal !== undefined && typeof draft.goal !== 'string') return false;
      if (draft.examples !== undefined && !isStringArray(draft.examples)) return false;
      if (draft.acceptanceCriteria !== undefined && (!Array.isArray(draft.acceptanceCriteria) || !draft.acceptanceCriteria.every(isRecord))) return false;
      if (draft.source !== undefined && !isRecord(draft.source)) return false;
      if (draft.overwriteDraft !== undefined && typeof draft.overwriteDraft !== 'boolean') return false;
    }
  }
  for (const rule of value.silenceRules) {
    if (!isRecord(rule)) return false;
    if (typeof rule.ruleId !== 'string' || !rule.ruleId.trim()) return false;
    if (typeof rule.patternFingerprint !== 'string' || !/^[a-f0-9]{64}$/i.test(rule.patternFingerprint)) return false;
    if (rule.scope !== 'project' && rule.scope !== 'global') return false;
    if (rule.scope === 'project' && (typeof rule.projectId !== 'string' || !rule.projectId.trim())) return false;
    if (rule.scope === 'global' && rule.projectId !== null) return false;
    if (typeof rule.level !== 'string' || !VALID_LEVELS.has(rule.level as ForgeSuggestionDetectionLevel)) return false;
    if (rule.reason !== null && typeof rule.reason !== 'string') return false;
    if (!isIsoDateString(rule.createdAt)) return false;
  }
  return true;
}

function matchesSilenceRule(
  rule: ForgeSilenceRule,
  patternFingerprint: string,
  projectId: string,
): boolean {
  if (rule.patternFingerprint !== patternFingerprint) return false;
  return rule.scope === 'global' || rule.projectId === projectId;
}

function addObservationEvidence(group: CandidateGroup, refs: string[]): void {
  for (const raw of refs) {
    const ref = sanitizeText(raw, 180);
    if (!ref || group.evidenceRefs.includes(ref)) continue;
    if (group.evidenceRefs.length < MAX_EVIDENCE_REFS) group.evidenceRefs.push(ref);
  }
}

export class ForgeSuggestionsService implements ForgeSuggestionsApi {
  readonly statePath: string;
  private readonly nowOption?: () => Date;
  private state: PersistedForgeSuggestionsState;

  constructor(dataRoot: string, options: ForgeSuggestionsServiceOptions = {}) {
    if (typeof dataRoot !== 'string' || !dataRoot.trim()) {
      throw new ForgeSuggestionsError('invalid-input', 'Se requiere una carpeta dataRoot válida.');
    }
    ensurePlainDirectory(dataRoot);
    this.nowOption = options.now;
    this.statePath = join(resolve(dataRoot), 'forge-suggestions-v1.json');
    this.state = this.loadState();
  }

  private loadState(): PersistedForgeSuggestionsState {
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    let stat;
    try {
      stat = lstatSync(this.statePath, { bigint: true, throwIfNoEntry: false });
    } catch (error) {
      throw new ForgeSuggestionsError('unsafe-state', `No se pudo inspeccionar el estado de sugerencias: ${sanitizeText(error instanceof Error ? error.message : String(error), 160)}`);
    }
    if (!stat) {
      return {
        format: STATE_FORMAT,
        version: forgeSuggestionsSchemaVersion,
        updatedAt: resolveNowIso(this.nowOption).iso,
        suggestions: [],
        silenceRules: [],
      };
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n) {
      throw new ForgeSuggestionsError('unsafe-state', 'El almacén de sugerencias de FORJA debe ser un archivo regular sin enlaces.');
    }
    let rawText: string;
    try {
      rawText = readBoundedFileByFd(this.statePath, maxProjectStateBytes).toString('utf8');
    } catch (error) {
      throw new ForgeSuggestionsError('unsafe-state', `Lectura insegura del estado de sugerencias: ${sanitizeText(error instanceof Error ? error.message : String(error), 160)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new ForgeSuggestionsError('incompatible-store', 'El estado de sugerencias de FORJA está corrupto (JSON inválido).');
    }
    if (!isValidPersistedState(parsed)) {
      throw new ForgeSuggestionsError('incompatible-store', 'El esquema del estado de sugerencias de FORJA es incompatible.');
    }
    return parsed;
  }

  private saveState(): void {
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    writeProjectState(this.statePath, this.state);
  }

  private refreshPostponedExpiry(nowIso: string, nowMs: number): boolean {
    let changed = false;
    for (const suggestion of this.state.suggestions) {
      if (suggestion.status !== 'postponed' || !suggestion.postponedUntil) continue;
      const untilMs = Date.parse(suggestion.postponedUntil);
      if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
        const silenced = this.state.silenceRules.some(rule =>
          matchesSilenceRule(rule, suggestion.patternFingerprint, suggestion.projectId),
        );
        suggestion.status = silenced ? 'dismissed' : 'pending';
        suggestion.postponedUntil = null;
        suggestion.updatedAt = nowIso;
        changed = true;
      }
    }
    return changed;
  }

  private buildSnapshot(
    authorizedProjects?: ReadonlySet<string>,
    activeGroupFingerprints?: ReadonlySet<string>,
  ): ForgeSuggestionsSnapshot {
    const suggestions = authorizedProjects
      ? this.state.suggestions.filter(s => authorizedProjects.has(s.projectId))
      : this.state.suggestions;
    const silenceRules = authorizedProjects
      ? (authorizedProjects.size === 0
          ? []
          : this.state.silenceRules.filter(r =>
              (r.projectId !== null && authorizedProjects.has(r.projectId)) ||
              (r.scope === 'global' && (
                suggestions.some(s => s.patternFingerprint === r.patternFingerprint) ||
                Boolean(activeGroupFingerprints?.has(r.patternFingerprint))
              )),
            ))
      : this.state.silenceRules;
    const pendingCount = suggestions.filter(s => s.status === 'pending').length;
    return {
      schemaVersion: forgeSuggestionsSchemaVersion,
      statePath: this.statePath,
      updatedAt: this.state.updatedAt,
      pendingCount,
      totalCount: suggestions.length,
      suggestions: suggestions.map(s => structuredClone(s)),
      silenceRules: silenceRules.map(r => structuredClone(r)),
    };
  }

  getSnapshot(now?: string): ForgeSuggestionsSnapshot {
    const { iso, ms } = resolveNowIso(this.nowOption, now);
    if (this.refreshPostponedExpiry(iso, ms)) {
      this.state.updatedAt = iso;
      this.saveState();
    }
    return this.buildSnapshot();
  }

  listPending(projectId?: string, now?: string): ForgeSuggestionRecord[] {
    const snapshot = this.getSnapshot(now);
    const trimmed = typeof projectId === 'string' ? projectId.trim() : '';
    return snapshot.suggestions.filter(s => s.status === 'pending' && (!trimmed || s.projectId === trimmed));
  }

  evaluate(scope: ForgeObservationScope, inputs: ForgeObservationInputs, now?: string): ForgeSuggestionsSnapshot {
    if (
      !isRecord(scope as unknown) ||
      !Array.isArray(scope.authorizedProjectIds) ||
      !inputs ||
      typeof inputs !== 'object' ||
      Array.isArray(inputs)
    ) {
      throw new ForgeSuggestionsError('invalid-input', 'El alcance §17 o las entradas de observación son inválidas.');
    }
    const { iso, ms } = resolveNowIso(this.nowOption, now);
    let dirty = this.refreshPostponedExpiry(iso, ms);

    const authorizedProjects = new Set(
      scope.authorizedProjectIds
        .filter((id): id is string => typeof id === 'string')
        .map(id => {
          const trimmed = id.trim();
          return sanitizeText(trimmed, 120) === trimmed ? trimmed : '';
        })
        .filter(Boolean),
    );
    if (authorizedProjects.size === 0) {
      if (dirty) {
        this.state.updatedAt = iso;
        this.saveState();
      }
      return this.buildSnapshot(authorizedProjects);
    }

    const sessionFilter = Array.isArray(scope.authorizedSessionIds)
      ? new Set(scope.authorizedSessionIds.map(id => sanitizeText(id, 120)).filter(Boolean))
      : null;
    const allowImported = scope.allowImportedSessions === true;
    const allowQa = scope.allowQaFailures !== false;
    const allowReuse = scope.allowArtifactReuse !== false;

    const authorizedProjectOf = (obs: { projectId?: unknown; sessionId?: unknown; imported?: unknown }): string | null => {
      if (typeof obs.projectId !== 'string') return null;
      const trimmedPid = obs.projectId.trim();
      const cleanPid = sanitizeText(trimmedPid, 120);
      if (!trimmedPid || cleanPid !== trimmedPid || !authorizedProjects.has(cleanPid)) return null;
      if (obs.imported === true && !allowImported) return null;
      if (sessionFilter) {
        const sid = sanitizeText(obs.sessionId, 120);
        if (!sid || !sessionFilter.has(sid)) return null;
      }
      return cleanPid;
    };

    const groups = new Map<string, CandidateGroup>();
    const ensureGroup = (
      level: ForgeSuggestionDetectionLevel,
      projectId: string,
      canonicalKey: string,
      defaults: { title: string; strategy: ForgeSuggestionStrategy; origin: string; expectedLicense: string; existingCapabilityId?: string | null },
    ): CandidateGroup => {
      const patternFingerprint = computeFingerprint(level, canonicalKey);
      const mapKey = `${projectId}\0${patternFingerprint}`;
      let existing = groups.get(mapKey);
      if (!existing) {
        existing = {
          patternFingerprint,
          projectId,
          level,
          canonicalKey,
          seenObservationIds: new Set<string>(),
          occurrences: 0,
          blockingIssue: false,
          title: sanitizeText(defaults.title, 120) || 'Mejora detectada',
          summaries: [],
          evidenceRefs: [],
          stepsSaved: 0,
          tokensSaved: 0,
          strategy: defaults.strategy,
          origin: sanitizeText(defaults.origin, 120) || 'workspace-observations',
          expectedLicense: sanitizeText(defaults.expectedLicense, 64) || 'MIT',
          existingCapabilityId: defaults.existingCapabilityId ? sanitizeText(defaults.existingCapabilityId, 120) : null,
        };
        groups.set(mapKey, existing);
      }
      return existing;
    };

    const claimObservation = (group: CandidateGroup, obsId: unknown): boolean => {
      const cleanId = sanitizeText(obsId, 160);
      if (!cleanId) return false;
      if (group.seenObservationIds.has(cleanId)) return false;
      group.seenObservationIds.add(cleanId);
      group.occurrences += 1;
      return true;
    };

    const collectList = <T>(raw: T[] | undefined, handle: (item: T, authorizedProjectId: string) => void) => {
      if (!Array.isArray(raw)) return;
      for (const item of raw) {
        if (!isRecord(item)) continue;
        const pid = authorizedProjectOf(item);
        if (!pid) continue;
        handle(item as T, pid);
      }
    };

    collectList<ForgeGlueCodeObservation>(inputs.glueCodeObservations, (item, pid) => {
      const key = sanitizeText(item.patternKey, 120);
      if (!key) return;
      const g = ensureGroup('glue-code', pid, key, {
        title: item.title || key,
        strategy: 'build-new',
        origin: 'local-glue-code',
        expectedLicense: 'MIT',
      });
      if (!claimObservation(g, item.id)) return;
      const summary = sanitizeText(item.summary, 240);
      if (summary && !g.summaries.includes(summary) && g.summaries.length < 4) g.summaries.push(summary);
      g.stepsSaved += nonNegativeInt(item.estimatedStepsSaved);
      g.tokensSaved += nonNegativeInt(item.estimatedTokensSaved);
      const refs: string[] = [];
      if (item.sessionId) refs.push(`sesion:${item.sessionId}`);
      if (Array.isArray(item.fileRefs)) refs.push(...item.fileRefs.map(f => `archivo:${f}`));
      if (refs.length === 0) refs.push(`obs:${sanitizeText(item.id, 160)}`);
      addObservationEvidence(g, refs);
    });

    collectList<ForgeFrictionObservation>(inputs.frictionSequences, (item, pid) => {
      const key = sanitizeText(item.workflowKey, 120);
      if (!key) return;
      const strategy = item.suggestedStrategy && VALID_STRATEGIES.has(item.suggestedStrategy)
        ? item.suggestedStrategy
        : 'adapt-wrapper';
      const g = ensureGroup('repetitive-friction', pid, key, {
        title: item.title || key,
        strategy,
        origin: item.proposedOrigin || 'repetitive-workflow',
        expectedLicense: item.proposedLicense || 'Apache-2.0',
      });
      if (!claimObservation(g, item.id)) return;
      const summary = sanitizeText(item.summary, 240);
      if (summary && !g.summaries.includes(summary) && g.summaries.length < 4) g.summaries.push(summary);
      g.stepsSaved += nonNegativeInt(item.estimatedStepsSaved);
      g.tokensSaved += nonNegativeInt(item.estimatedTokensSaved);
      const refs: string[] = [];
      if (item.sessionId) refs.push(`sesion:${item.sessionId}`);
      if (Array.isArray(item.artifactRefs)) refs.push(...item.artifactRefs.map(a => `artefacto:${a}`));
      if (refs.length === 0) refs.push(`obs:${sanitizeText(item.id, 160)}`);
      addObservationEvidence(g, refs);
    });

    if (allowQa) {
      collectList<ForgeQaFailureObservation>(inputs.qaFailureObservations, (item, pid) => {
        const key = sanitizeText(item.failureKey, 120);
        if (!key) return;
        const g = ensureGroup('qa-gap', pid, key, {
          title: item.title || key,
          strategy: 'build-new',
          origin: 'qa-failures',
          expectedLicense: 'MIT',
        });
        if (!claimObservation(g, item.id)) return;
        if (item.blocking === true) g.blockingIssue = true;
        const summary = sanitizeText(item.summary, 240);
        if (summary && !g.summaries.includes(summary) && g.summaries.length < 4) g.summaries.push(summary);
        const refs: string[] = [];
        if (item.sessionId) refs.push(`sesion:${item.sessionId}`);
        if (item.runId) refs.push(`qa-run:${item.runId}`);
        if (Array.isArray(item.artifactSha256s)) refs.push(...item.artifactSha256s.map(h => `sha256:${h.slice(0, 16)}`));
        if (refs.length === 0) refs.push(`obs:${sanitizeText(item.id, 160)}`);
        addObservationEvidence(g, refs);
      });
    }

    if (allowReuse) {
      collectList<ForgeArtifactLineageObservation>(inputs.artifactLineageObservations, (item, pid) => {
        const key = sanitizeText(item.capabilityKey, 120);
        const sha = sanitizeText(item.artifactSha256, 64).toLowerCase();
        if (!key || !/^[a-f0-9]{64}$/.test(sha)) return;
        const g = ensureGroup('lineage-reuse', pid, key, {
          title: item.title || key,
          strategy: item.existingCapabilityId ? 'reuse-existing' : 'adopt-oss',
          origin: item.stack ? `stack:${item.stack}` : 'lineage-sha256',
          expectedLicense: item.license || 'MIT',
          existingCapabilityId: item.existingCapabilityId ?? null,
        });
        if (!claimObservation(g, item.id)) return;
        const summary = sanitizeText(item.summary, 240);
        if (summary && !g.summaries.includes(summary) && g.summaries.length < 4) g.summaries.push(summary);
        const refs: string[] = [`sha256:${sha}`];
        if (item.sessionId) refs.push(`sesion:${item.sessionId}`);
        if (item.existingCapabilityId) refs.push(`capacidad:${item.existingCapabilityId}`);
        addObservationEvidence(g, refs);
      });
    }

    const activeGroupFingerprints = new Set<string>();
    for (const group of groups.values()) {
      const meetsThreshold = group.occurrences >= forgeSuggestionMinRecurrences;
      if (!meetsThreshold) continue;
      activeGroupFingerprints.add(group.patternFingerprint);

      const silenced = this.state.silenceRules.some(rule =>
        matchesSilenceRule(rule, group.patternFingerprint, group.projectId),
      );
      if (silenced) continue;

      const card = buildCardFromGroup(group);
      const existing = this.state.suggestions.find(
        s => s.patternFingerprint === group.patternFingerprint && s.projectId === group.projectId,
      );

      if (!existing) {
        this.state.suggestions.push({
          suggestionId: `fsug-${randomUUID()}`,
          patternFingerprint: group.patternFingerprint,
          projectId: group.projectId,
          level: group.level,
          status: 'pending',
          occurrences: group.occurrences,
          blockingIssue: group.blockingIssue,
          card,
          createdAt: iso,
          updatedAt: iso,
          postponedUntil: null,
          decisionNote: null,
          requiresHumanForgeApproval: true,
          requiresIndependentAttestationBeforeActivation: true,
          readOnlyOrigin: true,
        });
        dirty = true;
      } else if (existing.status === 'pending') {
        existing.occurrences = Math.max(existing.occurrences, group.occurrences);
        existing.blockingIssue = existing.blockingIssue || group.blockingIssue;
        existing.card = card;
        existing.updatedAt = iso;
        dirty = true;
      } else {
        existing.occurrences = Math.max(existing.occurrences, group.occurrences);
        existing.blockingIssue = existing.blockingIssue || group.blockingIssue;
        existing.updatedAt = iso;
        dirty = true;
      }
    }

    if (dirty) {
      this.state.updatedAt = iso;
      this.saveState();
    }
    return this.buildSnapshot(authorizedProjects, activeGroupFingerprints);
  }

  decide(input: DecideForgeSuggestionInput, now?: string): ForgeSuggestionDecisionResult {
    if (!isRecord(input) || typeof input.suggestionId !== 'string' || !input.suggestionId.trim()) {
      throw new ForgeSuggestionsError('invalid-input', 'Se requiere suggestionId válido.');
    }
    const { iso, ms } = resolveNowIso(this.nowOption, now);
    this.refreshPostponedExpiry(iso, ms);

    const record = this.state.suggestions.find(s => s.suggestionId === input.suggestionId.trim());
    if (!record) {
      throw new ForgeSuggestionsError('not-found', 'Sugerencia de FORJA no encontrada.');
    }

    const note = input.note === undefined ? null : sanitizeText(input.note, 280) || null;
    let silenceRule: ForgeSilenceRule | null = null;

    switch (input.action) {
      case 'create-in-forge': {
        record.status = 'queued-for-forge';
        record.postponedUntil = null;
        record.decisionNote = note;
        record.updatedAt = iso;
        if (!isRecord(record.card.proposedCapability.acquisitionDraft)) {
          record.card.proposedCapability.acquisitionDraft = {
            capabilityId: record.card.proposedCapability.suggestedId,
            name: record.card.proposedCapability.name,
            goal: record.card.summary,
            examples: record.card.evidenceRefs.slice(0, 3),
          };
        }
        break;
      }
      case 'postpone': {
        const hours = input.postponeHours === undefined ? 24 : input.postponeHours;
        if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 1 || hours > MAX_POSTPONE_HOURS) {
          throw new ForgeSuggestionsError('invalid-input', `postponeHours debe estar entre 1 y ${MAX_POSTPONE_HOURS}.`);
        }
        record.status = 'postponed';
        record.postponedUntil = new Date(ms + Math.round(hours) * 3_600_000).toISOString();
        record.decisionNote = note;
        record.updatedAt = iso;
        break;
      }
      case 'dismiss-here': {
        const silenceScope = input.silenceScope === 'global' ? 'global' : 'project';
        record.status = 'dismissed';
        record.postponedUntil = null;
        record.decisionNote = note;
        record.updatedAt = iso;

        const targetProjectId = silenceScope === 'global' ? null : record.projectId;
        const existingRule = this.state.silenceRules.find(r =>
          r.patternFingerprint === record.patternFingerprint &&
          r.scope === silenceScope &&
          r.projectId === targetProjectId,
        );
        if (existingRule) {
          silenceRule = existingRule;
        } else {
          silenceRule = {
            ruleId: `fsil-${randomUUID()}`,
            patternFingerprint: record.patternFingerprint,
            projectId: targetProjectId,
            scope: silenceScope,
            level: record.level,
            reason: note,
            createdAt: iso,
          };
          this.state.silenceRules.push(silenceRule);
        }
        break;
      }
      default:
        throw new ForgeSuggestionsError('invalid-input', 'Acción de decisión desconocida.');
    }

    this.state.updatedAt = iso;
    this.saveState();
    return {
      suggestion: structuredClone(record),
      silenceRule: silenceRule ? structuredClone(silenceRule) : null,
      snapshot: this.buildSnapshot(),
    };
  }

  unsilence(ruleId: string, now?: string): ForgeSuggestionsSnapshot {
    if (typeof ruleId !== 'string' || !ruleId.trim()) {
      throw new ForgeSuggestionsError('invalid-input', 'Se requiere ruleId válido.');
    }
    const { iso, ms } = resolveNowIso(this.nowOption, now);
    this.refreshPostponedExpiry(iso, ms);
    const index = this.state.silenceRules.findIndex(r => r.ruleId === ruleId.trim());
    if (index < 0) {
      throw new ForgeSuggestionsError('not-found', 'Regla de silencio no encontrada.');
    }
    const [removed] = this.state.silenceRules.splice(index, 1);
    for (const suggestion of this.state.suggestions) {
      if (
        suggestion.status === 'dismissed' &&
        matchesSilenceRule(removed!, suggestion.patternFingerprint, suggestion.projectId) &&
        !this.state.silenceRules.some(other =>
          matchesSilenceRule(other, suggestion.patternFingerprint, suggestion.projectId),
        )
      ) {
        suggestion.status = 'pending';
        suggestion.updatedAt = iso;
      }
    }
    this.state.updatedAt = iso;
    this.saveState();
    return this.buildSnapshot();
  }
}

function buildCardFromGroup(group: CandidateGroup): ForgeSuggestionCard {
  const suggestedId = group.existingCapabilityId
    ? sanitizeSlug(group.existingCapabilityId)
    : sanitizeSlug(`forja-${group.level}-${group.canonicalKey}`);
  const mainDetail = group.summaries[0] || group.title;
  const benefitParts: string[] = [];
  if (group.level === 'glue-code' || group.level === 'qa-gap') {
    benefitParts.push('Determinismo y reproducibilidad verificable (0 tokens en uso repetido)');
  }
  if (group.stepsSaved > 0) benefitParts.push(`${group.stepsSaved} pasos ahorrados`);
  if (group.tokensSaved > 0) benefitParts.push(`${group.tokensSaved} tokens ahorrados`);
  if (group.blockingIssue) benefitParts.push('Desbloquea fallo recurrente de QA');
  if (benefitParts.length === 0) {
    benefitParts.push(`${group.occurrences} ocurrencias consolidadas bajo contrato verificable`);
  }

  const benefit: ForgeSuggestionBenefit = {
    summary: sanitizeText(benefitParts.join(' · '), 240),
    determinismGain: group.level === 'glue-code' || group.level === 'qa-gap',
    reproducibilityGain: group.level !== 'repetitive-friction',
    stepsSaved: group.stepsSaved,
    tokensSaved: group.tokensSaved,
    blockingResolved: group.blockingIssue,
  };

  const filePermHints = group.evidenceRefs
    .filter(ref => ref.startsWith('archivo:'))
    .map(ref => ref.slice('archivo:'.length));

  return {
    summary: sanitizeText(`${group.title}: ${mainDetail} (${group.occurrences}x en proyecto)`, 240),
    estimatedBenefit: benefit,
    proposedCapability: {
      suggestedId,
      name: sanitizeText(group.title, 120),
      strategy: group.strategy,
      origin: group.origin,
      expectedLicense: group.expectedLicense,
      minimalPermissions: defaultMinimalPermissions(filePermHints),
      acquisitionDraft: {
        capabilityId: suggestedId,
        name: sanitizeText(group.title, 120),
        goal: sanitizeText(mainDetail, 240),
        examples: group.evidenceRefs.slice(0, 3),
      },
    },
    evidenceRefs: [...group.evidenceRefs],
  };
}
