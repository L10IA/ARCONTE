import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ContextSegmentError,
  type ConfirmNaturalLanguageReassignmentInput,
  type ConversationSegmentLink,
  type KnownProjectOption,
  type LinkSegmentInput,
  type NaturalLanguageReassignmentProposal,
  type ProposeNaturalLanguageReassignmentInput,
  type ReassignmentAuditEntry,
} from '../../contracts/src/context-segment-linking.ts';
import { redactSensitiveText } from './privacy-redaction.ts';
import {
  assertNoSymlinkSegments,
  ensurePlainDirectory,
  isLocalAbsolutePath,
  readBoundedFileByFd,
  writeBytesAtomic,
} from './security-primitives.ts';

const MAX_STORE_BYTES = 2 * 1024 * 1024;
const SEGMENT_RANGE_PATTERNS = [
  /\b(?:mensajes?|messages?|msgs?)\s*(?:del?\s+)?(\d+)\s*(?:al|a|-|to|through)\s*(\d+)\b/i,
  /\bdel\s+(\d+)\s+al\s+(\d+)\b/i,
  /\b(?:mensaje|message|msg)\s*#?\s*(\d+)\b/i,
];
const REASON_PATTERN = /\b(?:porque|motivo\s*:?|because|raz[oó]n\s*:?)\s+(.+)$/i;

interface SegmentStoreState {
  schemaVersion: 1;
  segments: ConversationSegmentLink[];
  conversationLinks: Record<string, string>;
  proposals: NaturalLanguageReassignmentProposal[];
  auditLog: ReassignmentAuditEntry[];
}

function normalizeLabel(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

function parseRange(instruction: string): { scope: 'conversation' | 'segment'; start: number | null; end: number | null } {
  for (const pattern of SEGMENT_RANGE_PATTERNS) {
    const match = pattern.exec(instruction);
    if (!match) continue;
    const first = Number(match[1]);
    const second = match[2] !== undefined ? Number(match[2]) : first;
    if (!Number.isInteger(first) || !Number.isInteger(second) || first < 0 || second < first) {
      throw new ContextSegmentError('invalid-input', 'Rango de mensajes inválido en la instrucción.');
    }
    return { scope: 'segment', start: first, end: second };
  }
  return { scope: 'conversation', start: null, end: null };
}

function resolveTargetProject(instruction: string, knownProjects: KnownProjectOption[]): KnownProjectOption {
  if (!Array.isArray(knownProjects) || knownProjects.length === 0) {
    throw new ContextSegmentError('invalid-input', 'knownProjects no puede estar vacío.');
  }
  const normalizedInstruction = normalizeLabel(instruction);
  const matches = knownProjects.filter(project => {
    const idNorm = normalizeLabel(project.id);
    const nameNorm = normalizeLabel(project.name);
    const idPattern = idNorm ? new RegExp(`(?<![a-z0-9_-])${escapeRegExp(idNorm)}(?![a-z0-9_-])`) : null;
    const namePattern = nameNorm ? new RegExp(`(?<![a-z0-9_-])${escapeRegExp(nameNorm)}(?![a-z0-9_-])`) : null;
    return Boolean((idPattern && idPattern.test(normalizedInstruction)) || (namePattern && namePattern.test(normalizedInstruction)));
  });
  if (matches.length === 0) {
    throw new ContextSegmentError('not-found', 'No se identificó ningún proyecto destino conocido en la instrucción.');
  }
  if (matches.length > 1) {
    throw new ContextSegmentError(
      'ambiguous-project',
      `La instrucción coincide con varios proyectos (${matches.map(m => m.name).join(', ')}); especifica uno solo.`,
    );
  }
  return matches[0]!;
}

export class ContextSegmentLinkingService {
  readonly dataRoot: string;
  readonly baseDir: string;
  readonly statePath: string;
  private readonly now: () => Date;

  constructor(dataRoot: string, options: { now?: () => Date } = {}) {
    if (!isLocalAbsolutePath(dataRoot)) {
      throw new ContextSegmentError('invalid-input', 'ContextSegmentLinkingService requiere dataRoot absoluto y local.');
    }
    this.dataRoot = resolve(dataRoot);
    this.baseDir = join(this.dataRoot, 'context-segments');
    this.statePath = join(this.baseDir, 'segments-v1.json');
    this.now = options.now ?? (() => new Date());
  }

  private loadState(): SegmentStoreState {
    assertNoSymlinkSegments(this.dataRoot);
    assertNoSymlinkSegments(this.statePath, { allowMissingSuffix: true });
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, segments: [], conversationLinks: {}, proposals: [], auditLog: [] };
    }
    const parsed = JSON.parse(readBoundedFileByFd(this.statePath, MAX_STORE_BYTES).toString('utf8')) as SegmentStoreState;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.segments)) {
      throw new ContextSegmentError('invalid-state', 'Almacén de segmentos corrupto.');
    }
    return parsed;
  }

  private saveState(state: SegmentStoreState): void {
    ensurePlainDirectory(this.baseDir);
    writeBytesAtomic(this.statePath, JSON.stringify(state, null, 2) + '\n');
  }

  private applySegmentUpsert(state: SegmentStoreState, input: LinkSegmentInput): ConversationSegmentLink {
    const conversationId = input.conversationId?.trim();
    const projectId = input.projectId?.trim();
    const reason = redactSensitiveText(input.reason?.trim() || '');
    const linkedBy = input.linkedBy?.trim();
    if (!conversationId || !projectId || !reason || !linkedBy) {
      throw new ContextSegmentError('invalid-input', 'conversationId, projectId, reason y linkedBy son obligatorios.');
    }
    if (
      !Number.isInteger(input.startMessageIndex) ||
      !Number.isInteger(input.endMessageIndex) ||
      input.startMessageIndex < 0 ||
      input.endMessageIndex < input.startMessageIndex
    ) {
      throw new ContextSegmentError('invalid-input', 'El rango de mensajes debe cumplir 0 <= start <= end.');
    }

    const overlapping = state.segments.filter(
      seg =>
        seg.conversationId === conversationId &&
        rangesOverlap(seg.startMessageIndex, seg.endMessageIndex, input.startMessageIndex, input.endMessageIndex),
    );
    if (overlapping.length > 0 && !input.allowOverride) {
      throw new ContextSegmentError(
        'overlap-conflict',
        `El segmento ${input.startMessageIndex}..${input.endMessageIndex} se solapa con otro enlace existente.`,
      );
    }

    if (overlapping.length > 0) {
      const dropIds = new Set(overlapping.map(s => s.segmentId));
      state.segments = state.segments.filter(s => !dropIds.has(s.segmentId));
    }

    const now = this.now().toISOString();
    const link: ConversationSegmentLink = {
      segmentId: randomUUID(),
      conversationId,
      startMessageIndex: input.startMessageIndex,
      endMessageIndex: input.endMessageIndex,
      projectId,
      reason,
      linkedBy,
      createdAt: now,
      updatedAt: now,
    };
    state.segments.push(link);
    return link;
  }

  linkSegment(input: LinkSegmentInput): ConversationSegmentLink {
    const state = this.loadState();
    const created = this.applySegmentUpsert(state, input);
    this.saveState(state);
    return structuredClone(created);
  }

  resolveProjectForMessage(
    conversationId: string,
    messageIndex: number,
    fallbackProjectId: string | null = null,
  ): string | null {
    const state = this.loadState();
    const match = state.segments.find(
      s => s.conversationId === conversationId && messageIndex >= s.startMessageIndex && messageIndex <= s.endMessageIndex,
    );
    if (match) return match.projectId;
    return state.conversationLinks[conversationId] ?? fallbackProjectId;
  }

  listSegments(filter: { conversationId?: string; projectId?: string } = {}): ConversationSegmentLink[] {
    return structuredClone(
      this.loadState().segments.filter(seg => {
        if (filter.conversationId && seg.conversationId !== filter.conversationId) return false;
        if (filter.projectId && seg.projectId !== filter.projectId) return false;
        return true;
      }),
    );
  }

  proposeNaturalLanguageReassignment(
    input: ProposeNaturalLanguageReassignmentInput,
  ): NaturalLanguageReassignmentProposal {
    const conversationId = input.conversationId?.trim();
    const rawInstruction = redactSensitiveText(input.instruction?.trim() || '');
    if (!conversationId || !rawInstruction) {
      throw new ContextSegmentError('invalid-input', 'conversationId e instruction son obligatorios.');
    }
    const { scope, start, end } = parseRange(rawInstruction);
    const target = resolveTargetProject(rawInstruction, input.knownProjects);
    const reasonMatch = REASON_PATTERN.exec(rawInstruction);
    const reason = reasonMatch?.[1]?.trim() ? reasonMatch[1].trim() : rawInstruction;

    const state = this.loadState();
    const previousProjectId =
      scope === 'segment' && start !== null
        ? this.resolveProjectForMessage(conversationId, start, input.currentProjectId ?? null)
        : (state.conversationLinks[conversationId] ?? input.currentProjectId ?? null);

    const proposal: NaturalLanguageReassignmentProposal = {
      proposalId: randomUUID(),
      conversationId,
      scope,
      startMessageIndex: start,
      endMessageIndex: end,
      previousProjectId,
      targetProjectId: target.id,
      targetProjectName: target.name,
      reason,
      rawInstruction,
      status: 'pending',
      createdAt: this.now().toISOString(),
      resolvedAt: null,
    };
    state.proposals.push(proposal);
    this.saveState(state);
    return structuredClone(proposal);
  }

  confirmNaturalLanguageReassignment(input: ConfirmNaturalLanguageReassignmentInput): {
    proposal: NaturalLanguageReassignmentProposal;
    auditEntry: ReassignmentAuditEntry;
  } {
    if (input.explicitConfirmation !== true || !input.confirmedBy?.trim()) {
      throw new ContextSegmentError('invalid-state', 'Se requiere confirmación explícita del usuario y actor.');
    }
    const state = this.loadState();
    const proposal = state.proposals.find(p => p.proposalId === input.proposalId);
    if (!proposal) {
      throw new ContextSegmentError('not-found', `Propuesta no encontrada: ${input.proposalId}`);
    }
    if (proposal.status !== 'pending') {
      throw new ContextSegmentError('invalid-state', `La propuesta "${proposal.status}" ya no está pendiente.`);
    }

    const confirmedBy = input.confirmedBy.trim();
    const now = this.now().toISOString();
    if (proposal.scope === 'segment' && proposal.startMessageIndex !== null && proposal.endMessageIndex !== null) {
      this.applySegmentUpsert(state, {
        conversationId: proposal.conversationId,
        startMessageIndex: proposal.startMessageIndex,
        endMessageIndex: proposal.endMessageIndex,
        projectId: proposal.targetProjectId,
        reason: proposal.reason,
        linkedBy: confirmedBy,
        allowOverride: true,
      });
    } else {
      state.conversationLinks[proposal.conversationId] = proposal.targetProjectId;
    }

    proposal.status = 'confirmed';
    proposal.resolvedAt = now;
    const auditEntry: ReassignmentAuditEntry = {
      auditId: randomUUID(),
      proposalId: proposal.proposalId,
      conversationId: proposal.conversationId,
      scope: proposal.scope,
      startMessageIndex: proposal.startMessageIndex,
      endMessageIndex: proposal.endMessageIndex,
      previousProjectId: proposal.previousProjectId,
      newProjectId: proposal.targetProjectId,
      reason: proposal.reason,
      confirmedBy,
      confirmedAt: now,
    };
    state.auditLog.push(auditEntry);
    this.saveState(state);
    return {
      proposal: structuredClone(proposal),
      auditEntry: structuredClone(auditEntry),
    };
  }

  cancelNaturalLanguageReassignment(proposalId: string): NaturalLanguageReassignmentProposal {
    const state = this.loadState();
    const proposal = state.proposals.find(p => p.proposalId === proposalId);
    if (!proposal) throw new ContextSegmentError('not-found', `Propuesta no encontrada: ${proposalId}`);
    if (proposal.status !== 'pending') {
      throw new ContextSegmentError('invalid-state', `La propuesta "${proposal.status}" no puede cancelarse.`);
    }
    proposal.status = 'cancelled';
    proposal.resolvedAt = this.now().toISOString();
    this.saveState(state);
    return structuredClone(proposal);
  }

  listAuditLog(conversationId?: string): ReassignmentAuditEntry[] {
    const entries = this.loadState().auditLog;
    return structuredClone(conversationId ? entries.filter(e => e.conversationId === conversationId) : entries);
  }
}
