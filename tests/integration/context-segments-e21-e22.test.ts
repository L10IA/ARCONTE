import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ContextSegmentError } from '../../packages/contracts/src/context-segment-linking.ts';
import { ContextSegmentLinkingService } from '../../packages/core/src/context-segment-linking-service.ts';

const SYNTH_SECRET = ['Ctx', 'Seg', 'Sec', '4419'].join('_');

test('E2-2: enlaza segmentos de una conversación a proyectos distintos, detecta solapes y persiste', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-seg-e22-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  mkdirSync(dataRoot, { recursive: true });

  const service = new ContextSegmentLinkingService(dataRoot, { now: () => new Date('2026-12-09T12:30:00.000Z') });

  service.linkSegment({
    conversationId: 'conv-1',
    startMessageIndex: 0,
    endMessageIndex: 3,
    projectId: 'proj-alpha',
    reason: 'Bloque inicial de arquitectura',
    linkedBy: 'usuario-local',
  });
  service.linkSegment({
    conversationId: 'conv-1',
    startMessageIndex: 4,
    endMessageIndex: 8,
    projectId: 'proj-beta',
    reason: 'Implementación del módulo de pagos',
    linkedBy: 'usuario-local',
  });

  assert.throws(
    () =>
      service.linkSegment({
        conversationId: 'conv-1',
        startMessageIndex: 2,
        endMessageIndex: 5,
        projectId: 'proj-gamma',
        reason: 'Solape no autorizado',
        linkedBy: 'usuario-local',
      }),
    (err: unknown) => err instanceof ContextSegmentError && err.code === 'overlap-conflict',
  );

  const reopened = new ContextSegmentLinkingService(dataRoot);
  assert.equal(reopened.resolveProjectForMessage('conv-1', 1), 'proj-alpha');
  assert.equal(reopened.resolveProjectForMessage('conv-1', 6), 'proj-beta');
  assert.equal(reopened.resolveProjectForMessage('conv-1', 12, 'proj-default'), 'proj-default');
  assert.equal(reopened.listSegments({ conversationId: 'conv-1' }).length, 2);
});

test('E2-1: traduce petición en lenguaje natural con motivo, exige confirmación explícita y redacta secretos', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-nl-e21-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  mkdirSync(dataRoot, { recursive: true });

  const service = new ContextSegmentLinkingService(dataRoot, { now: () => new Date('2026-12-09T12:32:00.000Z') });
  const projects = [
    { id: 'proj-atlas', name: 'Atlas' },
    { id: 'proj-atlas-ui', name: 'Atlas UI' },
    { id: 'proj-vega', name: 'Vega' },
  ];

  // Rechaza instrucción ambigua que coincide con "Atlas" y "Atlas UI".
  assert.throws(
    () =>
      service.proposeNaturalLanguageReassignment({
        conversationId: 'conv-2',
        instruction: 'Mueve esta conversación a Atlas UI',
        knownProjects: projects,
      }),
    (err: unknown) => err instanceof ContextSegmentError && err.code === 'ambiguous-project',
  );

  const proposal = service.proposeNaturalLanguageReassignment({
    conversationId: 'conv-2',
    instruction: `Mueve los mensajes 4 al 9 a Vega porque tratan el conector (api_key=${SYNTH_SECRET})`,
    knownProjects: [
      { id: 'proj-core', name: 'Nucleo' },
      { id: 'proj-vega', name: 'Vega' },
    ],
    currentProjectId: 'proj-core',
  });

  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.scope, 'segment');
  assert.equal(proposal.startMessageIndex, 4);
  assert.equal(proposal.endMessageIndex, 9);
  assert.equal(proposal.targetProjectId, 'proj-vega');
  assert.equal(proposal.reason.includes(SYNTH_SECRET), false);
  assert.equal(service.resolveProjectForMessage('conv-2', 5, 'proj-core'), 'proj-core');

  assert.throws(
    () =>
      service.confirmNaturalLanguageReassignment({
        proposalId: proposal.proposalId,
        confirmedBy: 'usuario-local',
        explicitConfirmation: false,
      }),
    (err: unknown) => err instanceof ContextSegmentError && err.code === 'invalid-state',
  );

  const confirmed = service.confirmNaturalLanguageReassignment({
    proposalId: proposal.proposalId,
    confirmedBy: 'usuario-local',
    explicitConfirmation: true,
  });
  assert.equal(confirmed.proposal.status, 'confirmed');
  assert.equal(confirmed.auditEntry.previousProjectId, 'proj-core');
  assert.equal(confirmed.auditEntry.newProjectId, 'proj-vega');
  assert.equal(service.resolveProjectForMessage('conv-2', 5, 'proj-core'), 'proj-vega');
  assert.equal(service.listAuditLog('conv-2').length, 1);
  assert.equal(readFileSync(service.statePath, 'utf8').includes(SYNTH_SECRET), false);
});
