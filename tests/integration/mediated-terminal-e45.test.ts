import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { MediatedTerminalError } from '../../packages/contracts/src/mediated-terminal.ts';
import { MediatedTerminalService } from '../../packages/core/src/mediated-terminal-service.ts';

const SYNTH_SECRET = ['Term', 'Med', 'Secret', '7741'].join('_');

test('E4-5: ejecuta terminal mediada observable, redacta salida, interrumpe proceso vivo y persiste actividad', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-term-e45-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'data');
  const projectRoot = join(root, 'project');
  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });

  writeFileSync(
    join(projectRoot, 'emit.mjs'),
    `console.log("LINEA_OK api_key=${SYNTH_SECRET}"); process.exit(0);\n`,
    'utf8',
  );
  writeFileSync(
    join(projectRoot, 'wait.mjs'),
    'console.log("READY"); setTimeout(() => { console.log("DONE"); }, 30000);\n',
    'utf8',
  );

  const service = new MediatedTerminalService(dataRoot, { now: () => new Date('2026-12-09T12:40:00.000Z') });

  assert.throws(
    () =>
      service.startRun({
        projectId: 'proj-term',
        projectRoot,
        command: process.execPath,
        args: ['emit.mjs && calc'],
      }),
    (err: unknown) => err instanceof MediatedTerminalError && err.code === 'unsafe-command',
  );

  assert.throws(
    () =>
      service.startRun({
        projectId: 'proj-term',
        projectRoot,
        cwd: '..',
        command: process.execPath,
        args: ['emit.mjs'],
      }),
    (err: unknown) => err instanceof MediatedTerminalError && err.code === 'unsafe-command',
  );

  const liveChunks: string[] = [];
  const runOk = service.startRun({
    projectId: 'proj-term',
    projectRoot,
    command: process.execPath,
    args: ['emit.mjs'],
    onOutput: chunk => liveChunks.push(chunk.text),
  });
  const finishedOk = await runOk.completion;
  assert.equal(finishedOk.status, 'completed');
  assert.equal(finishedOk.exitCode, 0);
  assert.match(finishedOk.outputExcerpt, /LINEA_OK/);
  assert.equal(finishedOk.outputExcerpt.includes(SYNTH_SECRET), false);
  assert.equal(liveChunks.join('').includes(SYNTH_SECRET), false);
  assert.match(finishedOk.outputSha256, /^[a-f0-9]{64}$/);

  // Interrupción en vivo tras observar READY.
  let seenReady!: () => void;
  const readyPromise = new Promise<void>(resolveReady => {
    seenReady = resolveReady;
  });
  const runWait = service.startRun({
    projectId: 'proj-term',
    projectRoot,
    command: process.execPath,
    args: ['wait.mjs'],
    timeoutMs: 25_000,
    onOutput: chunk => {
      if (chunk.text.includes('READY')) seenReady();
    },
  });

  await Promise.race([
    readyPromise,
    new Promise<void>((_res, rej) => setTimeout(() => rej(new Error('No llegó READY a tiempo')), 5000)),
  ]);
  const signalSent = service.interruptRun(runWait.runId);
  assert.equal(signalSent, true);

  const interrupted = await runWait.completion;
  assert.equal(interrupted.status, 'interrupted');

  const reopened = new MediatedTerminalService(dataRoot);
  const runs = reopened.listActivity({ projectId: 'proj-term' });
  assert.equal(runs.length, 2);
  assert.equal(reopened.listActivity({ status: 'interrupted' }).length, 1);
  assert.equal(readFileSync(service.statePath, 'utf8').includes(SYNTH_SECRET), false);
});
