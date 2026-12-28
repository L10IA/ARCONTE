import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProfilesAndSecurityService } from '../../packages/core/src/profiles-and-security-service.ts';
import { QaFactoryService } from '../../packages/core/src/qa-factory-service.ts';
import { ArtifactRegistryService } from '../../packages/core/src/artifact-registry-service.ts';
import { ForgeSuggestionsService } from '../../packages/core/src/forge-suggestions-service.ts';
import type { ForgeSuggestionDecisionResult, ForgeSuggestionsSnapshot } from '../../packages/contracts/src/forge-suggestions.ts';
import { createGovernanceForgeSuggestionsCollector } from '../../apps/desktop/src/main/governance/forge-suggestions-collector.ts';
import { createForgeSuggestionsHandler } from '../../apps/desktop/src/main/governance/forge-suggestions-handler.ts';
import { registerForgeSuggestions } from '../../apps/desktop/src/main/governance/forge-suggestions.ts';

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'desktop-forge-suggestions-'));
  try {
    const profilesSecurity = new ProfilesAndSecurityService(root);
    const qaFactory = new QaFactoryService(root);
    const artifactRegistry = new ArtifactRegistryService(root);
    const service = new ForgeSuggestionsService(root);
    for (const projectId of ['authorized', 'other']) {
      const { plan } = await qaFactory.createQaPlan({ projectId, objective: 'Verificar reporte', criteria: [{ id: 'report', title: 'Reporte', verificationMethod: 'Inspección' }] });
      for (let i = 0; i < 3; i++) {
        await profilesSecurity.recordDemonstration({ projectId, title: 'Preparar reporte', provenance: `sesion-${i}`, steps: [{ kind: 'context-query', summary: 'Consultar contexto', targetRef: 'docs/report.md' }] });
        await qaFactory.recordQaEvidence({ planId: plan.id, criterionId: 'report', runId: `run-${i}`, snapshot: 'Verificación fallida', outcome: i === 0 ? 'blocked' : 'failed', artifactSha256s: { report: 'a'.repeat(64) } });
        await artifactRegistry.storeFromBytes({ bytes: Buffer.from(`report-${i}`), originalName: `report-${i}.txt`, kind: 'report', projectId, metadata: { capabilityKey: 'reporter', stack: 'node', license: 'MIT' } });
      }
    }
    const collect = createGovernanceForgeSuggestionsCollector({ profilesSecurity, qaFactory, artifactRegistry });
    return { root, service, collect, profilesSecurity, qaFactory, artifactRegistry };
  } catch (error) { rmSync(root, { recursive: true, force: true }); throw error; }
}

test('servicios reales, IPC, umbrales, persistencia y decisiones', async () => {
  const f = await fixture();
  try {
    let listener: ((event: unknown, method: unknown, input?: unknown) => Promise<unknown>) | undefined;
    let collectorCalls = 0;
    registerForgeSuggestions(() => {}, f.service, () => ['authorized', 'other'], async ids => { collectorCalls++; return f.collect(ids); }, { handle: (_channel: string, cb: typeof listener) => { listener = cb; } } as never);
    assert.ok(listener);
    const call = (method: string, input?: unknown) => listener!({}, method, input);
    const collected = await f.collect(['authorized']);
    assert.equal(collected.glueCodeObservations?.length, 3);
    assert.equal(collected.qaFailureObservations?.length, 3);
    assert.equal(collected.artifactLineageObservations?.length, 3);
    assert.ok(collected.qaFailureObservations?.some(item => item.blocking && item.artifactSha256s?.[0] === 'a'.repeat(64)));
    assert.ok(collected.artifactLineageObservations?.every(item => item.stack === 'node' && item.license === 'MIT'));
    const snapshot = await call('evaluateAuthorized', { authorizedProjectIds: ['authorized'] }) as ForgeSuggestionsSnapshot;
    assert.equal(snapshot.statePath, 'forge-suggestions-v1.json');
    assert.equal(snapshot.pendingCount, 3);
    assert.deepEqual(new Set(snapshot.suggestions.map(s => s.level)), new Set(['glue-code', 'qa-gap', 'lineage-reuse']));
    assert.ok(snapshot.suggestions.every(s => s.projectId === 'authorized' && s.occurrences === 3));
    assert.equal(new ForgeSuggestionsService(f.root).getSnapshot().pendingCount, 3);
    assert.equal((await call('listPending', 'authorized') as unknown[]).length, 3);
    const [first, second, third] = snapshot.suggestions;
    const created = await call('decide', { suggestionId: first!.suggestionId, action: 'create-in-forge' }) as ForgeSuggestionDecisionResult;
    assert.equal(created.suggestion.status, 'queued-for-forge');
    assert.equal(created.snapshot.statePath, 'forge-suggestions-v1.json');
    assert.equal(created.snapshot.pendingCount, 2);
    const postponed = await call('decide', { suggestionId: second!.suggestionId, action: 'postpone', postponeHours: 2 }) as ForgeSuggestionDecisionResult;
    assert.equal(postponed.snapshot.pendingCount, 1);
    const dismissed = await call('decide', { suggestionId: third!.suggestionId, action: 'dismiss-here', silenceScope: 'global' }) as ForgeSuggestionDecisionResult;
    assert.equal(dismissed.snapshot.pendingCount, 0);
    assert.equal(dismissed.silenceRule?.scope, 'global');
    const before = collectorCalls;
    for (const authorizedProjectIds of [[], ['unregistered']]) {
      const empty = await call('evaluateAuthorized', { authorizedProjectIds }) as ForgeSuggestionsSnapshot;
      assert.equal(empty.pendingCount, 0); assert.deepEqual(empty.suggestions, []); assert.deepEqual(empty.silenceRules, []);
    }
    assert.equal(collectorCalls, before);
    const restored = await call('unsilence', dismissed.silenceRule!.ruleId) as ForgeSuggestionsSnapshot;
    assert.equal(restored.pendingCount, 1);
    assert.equal((await call('getSnapshot') as ForgeSuggestionsSnapshot).pendingCount, 1);
    assert.equal(new ForgeSuggestionsService(f.root).getSnapshot().pendingCount, 1);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('sender, validación IPC y errores sin rutas del host', async () => {
  const f = await fixture();
  try {
    let calls = 0;
    let listener: ((event: unknown, method: unknown, input?: unknown) => Promise<unknown>) | undefined;
    const service = new Proxy(f.service, { get(target, key, receiver) { calls++; return Reflect.get(target, key, receiver); } });
    registerForgeSuggestions(() => { throw new Error('sender rechazado'); }, service, () => { calls++; return ['authorized']; }, async ids => { calls++; return f.collect(ids); }, { handle: (_channel: string, cb: typeof listener) => { listener = cb; } } as never);
    await assert.rejects(() => listener!({}, 'evaluateAuthorized', { authorizedProjectIds: ['authorized'] }), /sender rechazado/);
    assert.equal(calls, 0);
    const handler = createForgeSuggestionsHandler(f.service, () => ['authorized'], f.collect);
    for (const method of ['evaluate', 'unknown', '', '__proto__']) await assert.rejects(handler(method, {}));
    for (const payload of [null, [], 'bad', {}, { authorizedProjectIds: 'authorized' }, { authorizedProjectIds: [1] }, { authorizedProjectIds: ['authorized'], allowQaFailures: 'yes' }]) await assert.rejects(handler('evaluateAuthorized', payload));
    for (const field of ['projectRoot', 'rootDir', 'filePath', 'statePath', 'baseDir', 'inputs']) await assert.rejects(handler('evaluateAuthorized', { authorizedProjectIds: ['authorized'], [field]: 'value' }));
    for (const message of ['Error "C:\\Users\\Secret Folder\\file.txt"', "Error '/home/secret folder/file.txt'", 'Error C:\\Users\\Secret Folder\\file.txt', 'Error /home/secret folder/file.txt']) {
      const throwing = createForgeSuggestionsHandler(f.service, () => ['authorized'], async () => { throw new Error(message); });
      await assert.rejects(throwing('evaluateAuthorized', { authorizedProjectIds: ['authorized'] }), (error: Error) => !error.message.includes('Secret') && !error.message.includes('/home/') && !error.message.includes('folder'));
    }
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('colector sin acceso prohibido y evaluaciones concurrentes serializadas', async () => {
  for (const file of ['forge-suggestions-collector.ts', 'forge-suggestions-handler.ts', 'forge-suggestions.ts']) {
    const source = readFileSync(new URL(`../../apps/desktop/src/main/governance/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(?:child_process|forge-extension-registry|(?:from\s*|import\s*\()\s*['"](?:node:)?https?['"]|\bfetch\s*\()/);
  }
  const f = await fixture();
  try {
    let active = 0; let peak = 0; let calls = 0;
    const handler = createForgeSuggestionsHandler(f.service, () => ['authorized'], async ids => {
      active++; peak = Math.max(peak, active); calls++;
      try { await new Promise(resolve => setTimeout(resolve, 10)); return await f.collect(ids); }
      finally { active--; }
    });
    const results = await Promise.all(Array.from({ length: 3 }, () => handler('evaluateAuthorized', { authorizedProjectIds: ['authorized'] }) as Promise<ForgeSuggestionsSnapshot>));
    assert.equal(calls, 3); assert.equal(peak, 1);
    assert.ok(results.every(snapshot => snapshot.pendingCount === 3));
    assert.equal(new ForgeSuggestionsService(f.root).getSnapshot().totalCount, 3);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});


test('filtra proyectos eliminados y reglas, y normaliza identificadores', async () => {
  const f = await fixture();
  try {
    let known = ['authorized', 'other'];
    const handler = createForgeSuggestionsHandler(f.service, () => known, f.collect);
    const all = await handler('evaluateAuthorized', { authorizedProjectIds: [' authorized ', 'other', 'other '] }) as ForgeSuggestionsSnapshot;
    assert.equal(all.pendingCount, 6);
    const removed = all.suggestions.filter(s => s.projectId === 'other');
    const retained = all.suggestions.filter(s => s.projectId === 'authorized');
    await handler('decide', { suggestionId: removed[0]!.suggestionId, action: 'dismiss-here', silenceScope: 'global' });
    await handler('decide', { suggestionId: removed[1]!.suggestionId, action: 'dismiss-here', silenceScope: 'project' });
    await handler('decide', { suggestionId: retained[0]!.suggestionId, action: 'dismiss-here', silenceScope: 'global' });
    await handler('decide', { suggestionId: retained[1]!.suggestionId, action: 'dismiss-here', silenceScope: 'project' });
    known = ['authorized'];
    const snapshot = await handler('getSnapshot') as ForgeSuggestionsSnapshot;
    assert.equal(snapshot.totalCount, 3);
    assert.equal(snapshot.pendingCount, 1);
    assert.ok(snapshot.suggestions.every(s => s.projectId === 'authorized'));
    assert.equal(snapshot.silenceRules.length, 2);
    assert.ok(snapshot.silenceRules.every(rule => rule.projectId === 'authorized' || (rule.scope === 'global' && retained.some(s => s.patternFingerprint === rule.patternFingerprint))));
    assert.equal((await handler('listPending') as unknown[]).length, 1);
    assert.equal((await handler('listPending', ' authorized ') as unknown[]).length, 1);
    assert.deepEqual(await handler('listPending', 'other'), []);
    assert.deepEqual(await handler('listPending', 'unknown'), []);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('decide y unsilence respetan el alcance y filtran cada respuesta', async () => {
  const f = await fixture();
  try {
    let known = ['authorized', 'other'];
    const handler = createForgeSuggestionsHandler(f.service, () => known, f.collect);
    const all = await handler('evaluateAuthorized', { authorizedProjectIds: known }) as ForgeSuggestionsSnapshot;
    const own = all.suggestions.filter(s => s.projectId === 'authorized');
    const other = all.suggestions.filter(s => s.projectId === 'other');
    const otherGlobal = await handler('decide', { suggestionId: other[0]!.suggestionId, action: 'dismiss-here', silenceScope: 'global' }) as ForgeSuggestionDecisionResult;
    const otherProject = await handler('decide', { suggestionId: other[1]!.suggestionId, action: 'dismiss-here', silenceScope: 'project' }) as ForgeSuggestionDecisionResult;
    const ownGlobal = await handler('decide', { suggestionId: own[0]!.suggestionId, action: 'dismiss-here', silenceScope: 'global' }) as ForgeSuggestionDecisionResult;
    known = ['authorized'];
    const before = f.service.getSnapshot();
    await assert.rejects(handler('decide', { suggestionId: other[2]!.suggestionId, action: 'create-in-forge' }));
    await assert.rejects(handler('decide', { suggestionId: 'missing', action: 'create-in-forge' }));
    for (const id of [otherProject.silenceRule!.ruleId, 'missing']) await assert.rejects(handler('unsilence', id));
    const isolatedService = new Proxy(f.service, { get(target, key, receiver) {
      if (key === 'getSnapshot') return () => {
        const snapshot = target.getSnapshot();
        return { ...snapshot,
          suggestions: snapshot.suggestions.map(s => s.suggestionId === other[0]!.suggestionId ? { ...s, patternFingerprint: 'f'.repeat(64) } : s),
          silenceRules: snapshot.silenceRules.map(r => r.ruleId === otherGlobal.silenceRule!.ruleId ? { ...r, patternFingerprint: 'f'.repeat(64) } : r) };
      };
      return Reflect.get(target, key, receiver);
    } });
    const isolatedHandler = createForgeSuggestionsHandler(isolatedService, () => known, f.collect);
    await assert.rejects(isolatedHandler('unsilence', otherGlobal.silenceRule!.ruleId));
    known = [];
    await assert.rejects(handler('unsilence', otherGlobal.silenceRule!.ruleId));
    known = ['authorized'];
    assert.deepEqual(f.service.getSnapshot(), before);
    const decided = await handler('decide', { suggestionId: own[1]!.suggestionId, action: 'postpone' }) as ForgeSuggestionDecisionResult;
    assert.equal(decided.snapshot.statePath, 'forge-suggestions-v1.json');
    assert.equal(decided.snapshot.totalCount, 3);
    assert.ok(decided.snapshot.suggestions.every(s => s.projectId === 'authorized'));
    assert.ok(decided.snapshot.silenceRules.every(r => r.projectId === 'authorized' || (r.scope === 'global' && own.some(s => s.patternFingerprint === r.patternFingerprint))));
    const restored = await handler('unsilence', ownGlobal.silenceRule!.ruleId) as ForgeSuggestionsSnapshot;
    assert.equal(restored.totalCount, 3);
    assert.equal(restored.pendingCount, restored.suggestions.filter(s => s.status === 'pending').length);
    assert.equal(restored.statePath, 'forge-suggestions-v1.json');
    assert.ok(restored.suggestions.every(s => s.projectId === 'authorized'));
    assert.ok(restored.silenceRules.every(r => r.projectId === 'authorized' || (r.scope === 'global' && own.some(s => s.patternFingerprint === r.patternFingerprint))));
    const ownProject = await handler('decide', { suggestionId: own[2]!.suggestionId, action: 'dismiss-here', silenceScope: 'project' }) as ForgeSuggestionDecisionResult;
    const restoredProject = await handler('unsilence', ownProject.silenceRule!.ruleId) as ForgeSuggestionsSnapshot;
    assert.ok(restoredProject.suggestions.every(s => s.projectId === 'authorized'));
    assert.ok(!restoredProject.silenceRules.some(r => r.ruleId === ownProject.silenceRule!.ruleId));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('rechaza contaminación de prototipos, incluso claves ocultas y ciclos', async () => {
  const f = await fixture();
  try {
    const handler = createForgeSuggestionsHandler(f.service, () => ['authorized'], f.collect);
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      // Payloads válidos ante fields() y validateScope, bloqueables solo inspeccionando Object.getOwnPropertyNames.
      const onRoot = Object.defineProperty({ authorizedProjectIds: ['authorized'] }, key, { value: 'bad', enumerable: false });
      await assert.rejects(handler('evaluateAuthorized', onRoot));
      const inArray = Object.defineProperty(['authorized'], key, { value: 'bad', enumerable: false });
      await assert.rejects(handler('evaluateAuthorized', { authorizedProjectIds: inArray }));
    }
    await assert.rejects(handler('evaluateAuthorized', Object.assign(Object.create({ inherited: true }), { authorizedProjectIds: ['authorized'] })));
    await assert.rejects(handler('evaluateAuthorized', Object.assign(new Date(), { authorizedProjectIds: ['authorized'] })));

    // Ciclo válido ante fields() con propiedad no enumerable: WeakSet evita RangeError y la evaluación concluye.
    const cyclicValid: Record<string, unknown> = { authorizedProjectIds: ['authorized'] };
    Object.defineProperty(cyclicValid, 'self', { value: cyclicValid, enumerable: false });
    const snap = await handler('evaluateAuthorized', cyclicValid) as ForgeSuggestionsSnapshot;
    assert.equal(snap.pendingCount, 3);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('rechaza entradas inválidas y campos prohibidos anidados en todos los métodos IPC', async () => {
  const f = await fixture();
  try {
    const handler = createForgeSuggestionsHandler(f.service, () => ['authorized'], f.collect);
    for (const method of ['getSnapshot', 'listPending', 'unsilence', 'decide']) {
      for (const value of [null, [], 1, true, { unexpected: true }]) await assert.rejects(handler(method, value));
      for (const field of ['projectRoot', 'rootDir', 'filePath', 'statePath', 'baseDir', 'inputs']) {
        await assert.rejects(handler(method, { [field]: 'x' }));
        await assert.rejects(handler(method, { nested: { [field]: 'x' } }));
      }
    }
    for (const value of ['', '  ', undefined]) await assert.rejects(handler('unsilence', value));
    for (const value of ['', '  ']) await assert.rejects(handler('listPending', value));
    for (const value of [{ suggestionId: 'id', action: 'invalid' }, { suggestionId: 'id', action: 'postpone', postponeHours: '2' }, { suggestionId: 'id', action: 'dismiss-here', note: { inputs: 'x' } }]) await assert.rejects(handler('decide', value));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('la cola continúa después de una operación encolada fallida', async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const handler = createForgeSuggestionsHandler(f.service, () => ['authorized'], async ids => {
      if (++calls === 1) throw new Error('fallo deliberado');
      return f.collect(ids);
    });
    const first = handler('evaluateAuthorized', { authorizedProjectIds: ['authorized'] });
    const second = handler('evaluateAuthorized', { authorizedProjectIds: ['authorized'] });
    const [failed, recovered] = await Promise.allSettled([first, second]);
    assert.equal(failed.status, 'rejected');
    assert.equal(recovered.status, 'fulfilled');
    if (recovered.status === 'fulfilled') assert.equal((recovered.value as ForgeSuggestionsSnapshot).pendingCount, 3);
    assert.equal(calls, 2);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});


test('evidencia QA legada sin hashes conserva la observación', async () => {
  const f = await fixture();
  try {
    const collect = createGovernanceForgeSuggestionsCollector({
      profilesSecurity: f.profilesSecurity,
      artifactRegistry: f.artifactRegistry,
      qaFactory: { getSnapshot: async () => {
        const snapshot = await f.qaFactory.getSnapshot();
        return { ...snapshot, evidence: snapshot.evidence.map(record => ({ ...record, artifactSha256s: undefined! })) };
      } },
    });
    const inputs = await collect(['authorized']);
    assert.equal(inputs.qaFailureObservations?.length, 3);
    assert.ok(inputs.qaFailureObservations?.every(item => item.artifactSha256s?.length === 0));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
