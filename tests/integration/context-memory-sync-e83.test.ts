import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test, type TestContext } from 'node:test';
import {
  ContextMemorySyncScheduler,
  type ContextMemorySyncCycleResult,
  type ContextMemorySyncStatus,
  type ContextMemorySyncTarget,
} from '../../packages/core/src/context-memory-scheduler.ts';
import { ContextMemoryService, claudeProjectSlug } from '../../packages/core/src/context-memory-service.ts';
import { PeriodicMemory } from '../../packages/core/src/context-memory-periodic.ts';
import { DesktopCheckpointAdmission } from '../../apps/desktop/src/main/quota-checkpoint-admission.ts';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';

const jsonLine = (value: unknown): string => JSON.stringify(value) + '\n';
const timestampAt = (minute: number): string => new Date(Date.UTC(2026, 11, 1, 10, minute, 0)).toISOString();
const delay = (ms: number): Promise<void> => new Promise(resolveDelay => setTimeout(resolveDelay, ms));

interface SyntheticHistoryFixture {
  base: string;
  dataRoot: string;
  claudeRoot: string;
  codexRoot: string;
  alphaRoot: string;
  betaRoot: string;
  claudeFiles: string[];
  codexFiles: string[];
  totalMessages: number;
  openService(): ContextMemoryService;
}

function createSyntheticHistoryFixture(
  t: TestContext,
  options: { claudeFileCount?: number; codexFileCount?: number; messagesPerFile?: number } = {},
): SyntheticHistoryFixture {
  const root = resolve(tmpdir());
  const base = mkdtempSync(join(root, 'arconte-e83-sync-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), root);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const claudeFileCount = options.claudeFileCount ?? 10;
  const codexFileCount = options.codexFileCount ?? 10;
  const messagesPerFile = options.messagesPerFile ?? 30;

  const dataRoot = join(base, 'data');
  const home = join(base, 'home');
  const claudeRoot = join(home, '.claude');
  const codexRoot = join(home, '.codex');
  const alphaRoot = join(base, 'work', 'Alpha');
  const betaRoot = join(base, 'work', 'Beta');

  mkdirSync(join(dataRoot, 'acp'), { recursive: true });
  writeFileSync(
    join(dataRoot, 'acp', 'workspace-v1.json'),
    JSON.stringify({
      format: 'arconte-acp-workspace',
      version: 1,
      tasks: [],
      projects: [
        {
          id: 'alpha',
          name: 'Alpha',
          root: alphaRoot,
          createdAt: timestampAt(0),
          requestedModel: null,
          confirmedModel: null,
          agentVersion: null,
          executablePath: null,
          preferences: {},
        },
        {
          id: 'beta',
          name: 'Beta',
          root: betaRoot,
          createdAt: timestampAt(0),
          requestedModel: null,
          confirmedModel: null,
          agentVersion: null,
          executablePath: null,
          preferences: {},
        },
      ],
    }),
  );

  const claudeFiles: string[] = [];
  for (let fileIndex = 0; fileIndex < claudeFileCount; fileIndex++) {
    const sessionId = `aaaa0000-0000-4000-8000-${String(fileIndex).padStart(12, '0')}`;
    const filePath = join(claudeRoot, 'projects', claudeProjectSlug(alphaRoot), `${sessionId}.jsonl`);
    mkdirSync(dirname(filePath), { recursive: true });
    const lines: string[] = [];
    for (let msgIndex = 0; msgIndex < messagesPerFile; msgIndex++) {
      const role = msgIndex % 2 === 0 ? 'user' : 'assistant';
      const content = role === 'user'
        ? `Synthetic prompt ${fileIndex}-${msgIndex} for scheduler sync verification.`
        : `Implemented batch step ${fileIndex}-${msgIndex} and tests are passing.`;
      lines.push(
        jsonLine({
          type: role,
          uuid: `c-${fileIndex}-${msgIndex}`,
          sessionId,
          cwd: alphaRoot,
          timestamp: timestampAt(fileIndex * 5 + msgIndex),
          message: { role, content },
        }),
      );
    }
    writeFileSync(filePath, lines.join(''));
    claudeFiles.push(filePath);
  }

  const codexFiles: string[] = [];
  for (let fileIndex = 0; fileIndex < codexFileCount; fileIndex++) {
    const sessionId = `bbbb0000-0000-4000-8000-${String(fileIndex).padStart(12, '0')}`;
    const filePath = join(codexRoot, 'sessions', '2026', '12', '01', `rollout-${sessionId}.jsonl`);
    mkdirSync(dirname(filePath), { recursive: true });
    const lines: string[] = [
      jsonLine({
        timestamp: timestampAt(fileIndex),
        type: 'session_meta',
        payload: { id: sessionId, timestamp: timestampAt(fileIndex), cwd: join(betaRoot, 'packages', 'core') },
      }),
    ];
    for (let msgIndex = 0; msgIndex < messagesPerFile; msgIndex++) {
      const isUser = msgIndex % 2 === 0;
      const role = isUser ? 'user' : 'assistant';
      const blockType = isUser ? 'input_text' : 'output_text';
      lines.push(
        jsonLine({
          timestamp: timestampAt(fileIndex * 5 + msgIndex),
          type: 'response_item',
          payload: {
            type: 'message',
            role,
            content: [{ type: blockType, text: `Codex synthetic message ${fileIndex}-${msgIndex} on ${role} turn.` }],
          },
        }),
      );
    }
    writeFileSync(filePath, lines.join(''));
    codexFiles.push(filePath);
  }

  return {
    base,
    dataRoot,
    claudeRoot,
    codexRoot,
    alphaRoot,
    betaRoot,
    claudeFiles,
    codexFiles,
    totalMessages: (claudeFileCount + codexFileCount) * messagesPerFile,
    openService: () => new ContextMemoryService(dataRoot, { claudeRoot, codexRoot }),
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 5_000, label = 'condition'): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() > deadline) {
      throw new Error(`Timed out waiting for ${label} within ${timeoutMs} ms`);
    }
    await delay(10);
  }
}

test('E8-3 solo concede los archivos elegidos, sin explorar el resto ni borrar sus pistas', async t => {
  const f = createSyntheticHistoryFixture(t, { claudeFileCount:2, codexFileCount:1, messagesPerFile:3 });
  const service = f.openService();
  const periodic = new PeriodicMemory(service, async operation => operation());
  t.after(() => periodic.stop());
  const source = {provider:'claude-code' as const, filePath:f.claudeFiles[0]!};
  assert.equal(periodic.add([]).files.length, 0);
  assert.equal(service.getSnapshot().totals.files, 0);
  periodic.add([source, source]);
  await waitUntil(() => !!periodic.status().lastChecked);
  assert.equal(periodic.status().files.length, 1);
  assert.equal(periodic.status().lastImported, 3);
  assert.equal(periodic.status().incomplete, false);
  assert.ok(!JSON.stringify(periodic.status()).includes(f.base));
  assert.deepEqual(service.getSnapshot().files.map(file => file.filePath), [source.filePath]);
  assert.deepEqual(service.getSnapshot().hints, []);
  assert.throws(() => periodic.add([{...source,provider:'codex'}]), /otro cliente/);
  periodic.stop();
  const saved = service.importIncremental().snapshot;
  assert.ok(saved.hints.length > 0);
  periodic.add([source]);
  await waitUntil(() => !!periodic.status().lastChecked);
  assert.equal(periodic.status().lastImported, 0);
  assert.deepEqual(service.getSnapshot(), saved);
  periodic.stop();
  periodic.add([{...source,provider:'codex'}]);
  await waitUntil(() => !!periodic.status().lastChecked);
  assert.ok(periodic.status().incomplete);
  assert.deepEqual(service.getSnapshot(), saved);
});

test('E8-3 una revocación entre lotes impide leer el siguiente archivo', async t => {
  const f = createSyntheticHistoryFixture(t, { claudeFileCount:2, codexFileCount:0, messagesPerFile:1 });
  const service = f.openService();
  const waiting = Promise.withResolvers<void>();
  let calls = 0;
  const periodic = new PeriodicMemory(service, async operation => {
    if (++calls === 2) await waiting.promise;
    return operation();
  });
  t.after(() => periodic.stop());
  periodic.add(f.claudeFiles.map(filePath => ({filePath,provider:'claude-code'})));
  await waitUntil(() => calls === 2);
  periodic.stop();
  waiting.resolve();
  await delay(25);
  assert.equal(service.getSnapshot().totals.files, 1);
  assert.equal(periodic.status().lastChecked, null);
  assert.deepEqual(periodic.status().files, []);
});

test('E8-3 el checkpoint bloquea la lectura y permite revocar sin reactivar permisos', async t => {
  const f = createSyntheticHistoryFixture(t, { claudeFileCount:1, codexFileCount:0, messagesPerFile:1 });
  const gate = new DesktopCheckpointAdmission();
  const service = f.openService();
  const channel = desktopChannels.contextMemory;
  const periodic = new PeriodicMemory(service, operation => gate.run(channel,'importIncremental',operation));
  t.after(() => periodic.stop());
  periodic.add([{provider:'claude-code',filePath:f.claudeFiles[0]!}]);
  gate.bind(() => true);
  await waitUntil(() => periodic.status().incomplete);
  assert.equal((await gate.run(channel,'periodicStatus',() => periodic.status())).files.length, 1);
  await assert.rejects(gate.run(channel,'addPeriodicFiles',() => {}), /pausa/);
  await gate.run(channel,'stopPeriodic',() => periodic.stop());
  gate.bind(() => false);
  assert.equal(periodic.status().files.length, 0);
  assert.equal(service.getSnapshot().totals.files, 0);
});

test('periodic ticks incrementally import 600+ messages and preserve cursors with zero duplicates', async t => {
  const f = createSyntheticHistoryFixture(t, { claudeFileCount: 10, codexFileCount: 10, messagesPerFile: 30 });
  assert.equal(f.totalMessages, 600);

  const service = f.openService();
  const cycles: ContextMemorySyncCycleResult[] = [];
  const scheduler = new ContextMemorySyncScheduler(service, {
    intervalMs: 30,
    initialDelayMs: 10,
    batchSize: 4,
    importInput: { claudeRoot: f.claudeRoot, codexRoot: f.codexRoot },
    onCycleComplete: cycle => cycles.push(cycle),
  });
  t.after(() => scheduler.dispose());

  scheduler.start();
  await waitUntil(() => scheduler.getStatus().completedCycles >= 2, 5_000, 'two periodic cycles');
  scheduler.stop();
  await scheduler.waitForIdle();

  const snapshot1 = service.getSnapshot();
  assert.equal(snapshot1.totals.files, 20);
  assert.equal(snapshot1.totals.conversations, 20);
  assert.equal(snapshot1.totals.messages, 600);
  assert.equal(cycles[0]?.result?.messagesImported, 600);
  assert.equal(cycles[0]?.yields, 5, '5 batches of 4 files + hints pass yields 5 times');
  assert.equal(cycles[1]?.result?.messagesImported, 0, 'second idle tick imports 0 duplicates');
  assert.equal(cycles[1]?.result?.stateWritten, false);

  const allMessageKeys1 = snapshot1.conversations.flatMap(conv =>
    service.getConversation(conv.key).messages.map(msg => msg.key),
  );
  assert.equal(new Set(allMessageKeys1).size, 600);

  // Append incremental lines to an existing Claude file and a Codex file, then resume scheduler.
  const targetClaude = f.claudeFiles[0]!;
  const targetCodex = f.codexFiles[0]!;
  const claudeCursorBefore = snapshot1.files.find(file => file.filePath === targetClaude);
  assert.ok(claudeCursorBefore);

  appendFileSync(
    targetClaude,
    jsonLine({
      type: 'user',
      uuid: 'c-inc-1',
      sessionId: 'aaaa0000-0000-4000-8000-000000000000',
      cwd: f.alphaRoot,
      timestamp: timestampAt(55),
      message: { role: 'user', content: 'Incremental follow-up question after periodic tick.' },
    }),
  );
  appendFileSync(
    targetCodex,
    jsonLine({
      timestamp: timestampAt(56),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Incremental Codex reply preserved by cursor.' }],
      },
    }),
  );

  const cyclesBeforeResume = scheduler.getStatus().completedCycles;
  scheduler.start();
  await waitUntil(() => scheduler.getStatus().completedCycles >= cyclesBeforeResume + 1, 5_000, 'incremental tick');
  scheduler.dispose();
  await scheduler.waitForIdle();

  const snapshot2 = service.getSnapshot();
  assert.equal(snapshot2.totals.messages, 602);
  const claudeCursorAfter = snapshot2.files.find(file => file.filePath === targetClaude);
  assert.ok(claudeCursorAfter);
  assert.ok(claudeCursorAfter.byteOffset > claudeCursorBefore.byteOffset);
  assert.equal(claudeCursorAfter.resets, 0, 'cursor advanced incrementally without resetting');

  const allMessageKeys2 = snapshot2.conversations.flatMap(conv =>
    service.getConversation(conv.key).messages.map(msg => msg.key),
  );
  assert.equal(new Set(allMessageKeys2).size, 602);
});

test('single-flight guard coalesces concurrent triggerNow() and tick overlaps without duplicating imports', async t => {
  const f = createSyntheticHistoryFixture(t, { claudeFileCount: 6, codexFileCount: 6, messagesPerFile: 45 });
  assert.equal(f.totalMessages, 540);

  const service = f.openService();
  const scheduler = new ContextMemorySyncScheduler(service, {
    intervalMs: 60_000,
    batchSize: 1,
    importInput: { claudeRoot: f.claudeRoot, codexRoot: f.codexRoot },
  });
  t.after(() => scheduler.dispose());

  // Burst 5 concurrent triggerNow() calls while batching yields on every file.
  const results = await Promise.all([
    scheduler.triggerNow(),
    scheduler.triggerNow(),
    scheduler.triggerNow(),
    scheduler.triggerNow(),
    scheduler.triggerNow(),
  ]);

  const executedCount = results.filter(r => r.executed && !r.coalesced).length;
  const coalescedCount = results.filter(r => !r.executed && r.coalesced).length;
  assert.equal(executedCount, 1);
  assert.equal(coalescedCount, 4);

  const status1 = scheduler.getStatus();
  assert.equal(status1.completedCycles, 1);
  assert.equal(status1.skippedOverlaps, 4);
  assert.equal(status1.inFlight, false);
  assert.equal(service.getSnapshot().totals.messages, 540);

  // Now verify tick-vs-triggerNow() overlap: pause briefly in a wrapper target so tick is guaranteed inFlight.
  appendFileSync(
    f.claudeFiles[0]!,
    jsonLine({
      type: 'assistant',
      uuid: 'c-overlap-new-1',
      sessionId: 'aaaa0000-0000-4000-8000-000000000000',
      cwd: f.alphaRoot,
      timestamp: timestampAt(58),
      message: { role: 'assistant', content: 'Message imported during tick/trigger overlap.' },
    }),
  );

  let signalFirstBatchEntered!: () => void;
  const firstBatchEntered = new Promise<void>(resolveSignal => {
    signalFirstBatchEntered = resolveSignal;
  });
  let releaseBatch!: () => void;
  const gate = new Promise<void>(resolveGate => {
    releaseBatch = resolveGate;
  });
  let firstCall = true;
  let targetCalls = 0;

  const gatedTarget: ContextMemorySyncTarget = {
    async importIncremental(input) {
      targetCalls += 1;
      if (firstCall) {
        firstCall = false;
        signalFirstBatchEntered();
        await gate;
      }
      return service.importIncremental(input);
    },
  };

  const tickScheduler = new ContextMemorySyncScheduler(gatedTarget, {
    intervalMs: 500,
    initialDelayMs: 5,
    batchSize: 6,
    importInput: { claudeRoot: f.claudeRoot, codexRoot: f.codexRoot },
  });
  t.after(() => tickScheduler.dispose());

  tickScheduler.start();
  await firstBatchEntered;
  assert.equal(tickScheduler.getStatus().inFlight, true);

  const overlappingTrigger = tickScheduler.triggerNow();
  assert.equal(tickScheduler.getStatus().skippedOverlaps, 1);

  releaseBatch();
  const overlapOutcome = await overlappingTrigger;
  tickScheduler.stop();
  await tickScheduler.waitForIdle();

  assert.equal(overlapOutcome.executed, false);
  assert.equal(overlapOutcome.coalesced, true);
  assert.equal(tickScheduler.getStatus().completedCycles, 1);
  assert.equal(tickScheduler.getStatus().skippedOverlaps, 1);
  assert.equal(service.getSnapshot().totals.messages, 541);
  assert.ok(targetCalls >= 2, 'only the single cycle ran its batches');
});

test('cooperative setImmediate yielding keeps real event-loop probe lag responsive while indexing 600 messages', async t => {
  const f = createSyntheticHistoryFixture(t, { claudeFileCount: 15, codexFileCount: 15, messagesPerFile: 20 });
  assert.equal(f.totalMessages, 600);

  const service = f.openService();
  const scheduler = new ContextMemorySyncScheduler(service, {
    intervalMs: 60_000,
    batchSize: 5,
    importInput: { claudeRoot: f.claudeRoot, codexRoot: f.codexRoot },
  });
  t.after(() => scheduler.dispose());

  const probeIntervalMs = 2;
  const probeLagsMs: number[] = [];
  let inFlightProbes = 0;
  let probing = true;

  const probeLoop = async (): Promise<void> => {
    while (probing) {
      const scheduledAt = performance.now();
      await delay(probeIntervalMs);
      if (!probing) break;
      const lagMs = Math.max(0, performance.now() - scheduledAt - probeIntervalMs);
      probeLagsMs.push(lagMs);
      if (scheduler.getStatus().inFlight) {
        inFlightProbes += 1;
      }
    }
  };

  const probePromise = probeLoop();
  const cycle = await scheduler.triggerNow();
  probing = false;
  await probePromise;

  const maxProbeLagMs = probeLagsMs.length > 0 ? Math.max(...probeLagsMs) : 0;
  const status = scheduler.getStatus();

  assert.equal(cycle.ok, true);
  assert.equal(cycle.batches, 6);
  assert.equal(cycle.yields, 6);
  assert.ok(inFlightProbes >= 2, `expected timer probes to run during indexing, observed ${inFlightProbes}`);
  assert.ok(
    maxProbeLagMs < cycle.durationMs,
    `expected max probe lag (${maxProbeLagMs.toFixed(2)} ms) to be strictly less than total cycle duration (${cycle.durationMs} ms)`,
  );
  assert.ok(status.maxYieldLagMs >= 0 && status.maxYieldLagMs < 150, `expected maxYieldLagMs < 150 ms, got ${status.maxYieldLagMs} ms`);
  assert.equal(service.getSnapshot().totals.messages, 600);
});

test('transient source failures trigger bounded exponential backoff without crashing and dispose() cancels pending timers', async t => {
  const f = createSyntheticHistoryFixture(t, { claudeFileCount: 2, codexFileCount: 2, messagesPerFile: 10 });
  const service = f.openService();

  let remainingFailures = 4;
  const flakyTarget: ContextMemorySyncTarget = {
    importIncremental(input) {
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new Error(`EBUSY: transient failure (${remainingFailures} left)`);
      }
      return service.importIncremental(input);
    },
  };

  const observedStatuses: ContextMemorySyncStatus[] = [];
  const scheduler = new ContextMemorySyncScheduler(flakyTarget, {
    intervalMs: 25,
    initialDelayMs: 5,
    batchSize: 2,
    baseBackoffMs: 15,
    backoffFactor: 2,
    maxBackoffMs: 45,
    jitterRatio: 0,
    importInput: { claudeRoot: f.claudeRoot, codexRoot: f.codexRoot },
    onCycleError: (_err, status) => {
      observedStatuses.push(status);
    },
  });
  t.after(() => scheduler.dispose());

  scheduler.start();
  await waitUntil(() => scheduler.getStatus().completedCycles >= 1, 5_000, 'recovery after transient failures');
  scheduler.stop();
  await scheduler.waitForIdle();

  assert.equal(observedStatuses.length, 4);
  assert.deepEqual(
    observedStatuses.map(s => s.currentBackoffMs),
    [15, 30, 45, 45],
    'backoff grows exponentially and stays bounded at maxBackoffMs',
  );
  assert.deepEqual(
    observedStatuses.map(s => s.failedCycles),
    [1, 2, 3, 4],
  );

  const recovered = scheduler.getStatus();
  assert.equal(recovered.completedCycles, 1);
  assert.equal(recovered.failedCycles, 4);
  assert.equal(recovered.consecutiveFailures, 0);
  assert.equal(recovered.currentBackoffMs, null);
  assert.equal(recovered.lastError, null);
  assert.equal(service.getSnapshot().totals.messages, 40);

  // Verify dispose() cancels pending timers cleanly and fails closed on subsequent start/triggerNow.
  let callsAfterDisposeTest = 0;
  const countingTarget: ContextMemorySyncTarget = {
    importIncremental(input) {
      callsAfterDisposeTest += 1;
      return service.importIncremental(input);
    },
  };
  const disposable = new ContextMemorySyncScheduler(countingTarget, {
    intervalMs: 25,
    initialDelayMs: 25,
    importInput: { claudeRoot: f.claudeRoot, codexRoot: f.codexRoot },
  });
  disposable.start();
  assert.equal(disposable.getStatus().running, true);
  assert.equal(disposable.getStatus().nextScheduledDelayMs, 25);

  disposable.dispose();
  disposable.dispose(); // idempotent
  const disposedStatus = disposable.getStatus();
  assert.equal(disposedStatus.disposed, true);
  assert.equal(disposedStatus.running, false);
  assert.equal(disposedStatus.nextScheduledDelayMs, null);

  await delay(85);
  assert.equal(callsAfterDisposeTest, 0, 'cancelled timer must never fire after dispose()');
  assert.throws(() => disposable.start(), /disposed/i);
  await assert.rejects(() => disposable.triggerNow(), /disposed/i);
});
