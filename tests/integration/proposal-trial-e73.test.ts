import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ProposalTrialError } from '../../packages/contracts/src/proposal-trial.ts';
import { ProposalTrialService } from '../../packages/core/src/proposal-trial-service.ts';

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function createWorkspace(t: TestContext) {
  const sysTmp = realpathSync.native(resolve(tmpdir()));
  const base = mkdtempSync(join(sysTmp, 'arconte-e73-trial-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), sysTmp);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const dataRoot = join(base, 'data');
  const projectRoot = join(base, 'project');
  const outsideRoot = join(base, 'outside');
  const trialTempRoot = join(base, 'trial-tmp');

  mkdirSync(dataRoot, { recursive: true });
  mkdirSync(join(projectRoot, 'src'), { recursive: true });
  mkdirSync(join(projectRoot, 'scripts'), { recursive: true });
  mkdirSync(outsideRoot, { recursive: true });
  mkdirSync(trialTempRoot, { recursive: true });

  return {
    base,
    dataRoot,
    projectRoot,
    outsideRoot,
    trialTempRoot,
    projectId: 'proj-e73-trial',
  };
}

test('E7-3: trial runs real QA on isolated copy, excludes sensitive files, leaves projectRoot untouched, and cleans up temp dir', async t => {
  const w = createWorkspace(t);
  const originalCalc = 'export function add(a, b) { return a + b; }\n';
  const legacyText = 'legacy content\n';

  writeFileSync(join(w.projectRoot, 'src', 'calc.mjs'), originalCalc);
  writeFileSync(join(w.projectRoot, 'legacy.txt'), legacyText);
  // Sensitive project files must never be copied into the trial copy.
  mkdirSync(join(w.projectRoot, '.git'), { recursive: true });
  writeFileSync(join(w.projectRoot, '.git', 'config'), '[core]\n\tbare = false\n');
  writeFileSync(join(w.projectRoot, '.env'), 'SYNTHETIC_SECRET=test-only\n');
  writeFileSync(
    join(w.projectRoot, 'scripts', 'verify-proposal.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import { existsSync, readFileSync } from 'node:fs';",
      "import { multiply } from '../src/calc.mjs';",
      "import { label } from '../src/meta.mjs';",
      'assert.equal(multiply(3, 4), 12);',
      "assert.equal(label, 'e73-ready');",
      "assert.equal(existsSync('legacy.txt'), false);",
      "assert.equal(existsSync('.env'), false);",
      "assert.equal(existsSync('.git'), false);",
      "assert.match(readFileSync('src/calc.mjs', 'utf8'), /multiply/);",
    ].join('\n'),
  );

  const service = new ProposalTrialService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'E7-3 Trial', root: w.projectRoot }],
    trialTempRoot: w.trialTempRoot,
  });

  const proposedCalc = 'export function multiply(a, b) { return a * b; }\n';
  const proposedMeta = "export const label = 'e73-ready';\n";

  const result = await service.runProposalTrial({
    projectId: w.projectId,
    objective: 'Verify isolated copy trial with create, modify, and delete',
    edits: [
      { action: 'modify', relativePath: 'src/calc.mjs', content: proposedCalc },
      { action: 'create', relativePath: 'src/meta.mjs', content: proposedMeta },
      { action: 'delete', relativePath: 'legacy.txt' },
    ],
    qaCriteria: [
      {
        id: 'crit-node-verify',
        title: 'Run proposal verification script in isolated copy',
        verificationMethod: 'node script',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/verify-proposal.mjs'],
        watchedFiles: ['src/calc.mjs', 'src/meta.mjs'],
      },
    ],
  });

  assert.equal(result.record.qaAccepted, true);
  assert.equal(result.record.status, 'trial-passed');
  assert.equal(result.record.trialCleanedUp, true);
  assert.ok(result.record.qaRunId);
  assert.match(result.record.proposalSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.record.baseFileHashes['src/calc.mjs'], sha256(originalCalc));
  assert.equal(result.record.baseFileHashes['src/meta.mjs'], null);
  assert.equal(result.record.baseFileHashes['legacy.txt'], sha256(legacyText));

  // Disposable trial directory must be completely removed.
  assert.deepEqual(readdirSync(w.trialTempRoot), []);

  // Real projectRoot must remain 100% untouched during and after the trial.
  assert.equal(readFileSync(join(w.projectRoot, 'src', 'calc.mjs'), 'utf8'), originalCalc);
  assert.equal(existsSync(join(w.projectRoot, 'src', 'meta.mjs')), false);
  assert.equal(readFileSync(join(w.projectRoot, 'legacy.txt'), 'utf8'), legacyText);
});

test('E7-3: failed QA or mandatory-skipped QA blocks applyApprovedTrial and leaves projectRoot untouched', async t => {
  const w = createWorkspace(t);
  const originalSource = 'export const value = 42;\n';
  writeFileSync(join(w.projectRoot, 'src', 'app.mjs'), originalSource);
  writeFileSync(
    join(w.projectRoot, 'scripts', 'check-app.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import { value } from '../src/app.mjs';",
      'assert.equal(value, 42);',
    ].join('\n'),
  );

  const service = new ProposalTrialService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'E7-3 Blocked', root: w.projectRoot }],
    trialTempRoot: w.trialTempRoot,
  });

  // 1. Failing QA check in isolated trial copy.
  const failedTrial = await service.runProposalTrial({
    projectId: w.projectId,
    edits: [{ action: 'modify', relativePath: 'src/app.mjs', content: 'export const value = 0;\n' }],
    qaCriteria: [
      {
        id: 'crit-app',
        title: 'Verify app value',
        verificationMethod: 'node script',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/check-app.mjs'],
      },
    ],
  });

  assert.equal(failedTrial.record.qaAccepted, false);
  assert.equal(failedTrial.record.status, 'trial-failed');
  assert.equal(failedTrial.record.trialCleanedUp, true);
  assert.deepEqual(readdirSync(w.trialTempRoot), []);

  await assert.rejects(
    () =>
      service.applyApprovedTrial({
        trialId: failedTrial.record.trialId,
        approvedProposalSha256: failedTrial.record.proposalSha256,
        approvedByUser: true,
      }),
    err => err instanceof ProposalTrialError && err.code === 'qa-gate-blocked',
  );
  assert.equal(readFileSync(join(w.projectRoot, 'src', 'app.mjs'), 'utf8'), originalSource);

  // 2. Mandatory check forced to skipped also blocks applyApprovedTrial.
  const skippedTrial = await service.runProposalTrial({
    projectId: w.projectId,
    edits: [{ action: 'modify', relativePath: 'src/app.mjs', content: 'export const value = 99;\n' }],
    qaCriteria: [
      {
        id: 'crit-mandatory-skip',
        title: 'Mandatory check',
        verificationMethod: 'injected',
        mandatory: true,
      },
    ],
    qaCases: [
      {
        criterionId: 'crit-mandatory-skip',
        forceOutcome: 'skipped',
        skipReason: 'Simulated skipped mandatory check',
      },
    ],
    checkExecutor: ctx => {
      assert.notEqual(relative(w.projectRoot, ctx.projectRoot ?? ''), '');
      return { outcome: 'passed', exitCode: 0 };
    },
  });

  assert.equal(skippedTrial.record.qaAccepted, false);
  assert.equal(skippedTrial.record.status, 'trial-failed');
  assert.equal(skippedTrial.record.trialCleanedUp, true);

  await assert.rejects(
    () =>
      service.applyApprovedTrial({
        trialId: skippedTrial.record.trialId,
        approvedProposalSha256: skippedTrial.record.proposalSha256,
        approvedByUser: true,
      }),
    err => err instanceof ProposalTrialError && err.code === 'qa-gate-blocked',
  );
  assert.equal(readFileSync(join(w.projectRoot, 'src', 'app.mjs'), 'utf8'), originalSource);
});

test('E7-3: passing QA + matching user approval applies create/modify/delete atomically to projectRoot', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'src', 'index.mjs'), 'export const version = 1;\n');
  writeFileSync(join(w.projectRoot, 'obsolete.txt'), 'remove me\n');
  writeFileSync(
    join(w.projectRoot, 'scripts', 'verify.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import { existsSync } from 'node:fs';",
      "import { version } from '../src/index.mjs';",
      "import { feature } from '../src/added/feature.mjs';",
      'assert.equal(version, 2);',
      "assert.equal(feature, 'enabled');",
      "assert.equal(existsSync('obsolete.txt'), false);",
    ].join('\n'),
  );

  const service = new ProposalTrialService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'E7-3 Apply', root: w.projectRoot }],
    trialTempRoot: w.trialTempRoot,
  });

  const nextIndex = 'export const version = 2;\n';
  const newFeature = "export const feature = 'enabled';\n";

  const trial = await service.runProposalTrial({
    projectId: w.projectId,
    edits: [
      { action: 'modify', relativePath: 'src/index.mjs', content: nextIndex },
      { action: 'create', relativePath: 'src/added/feature.mjs', content: newFeature },
      { action: 'delete', relativePath: 'obsolete.txt' },
    ],
    qaCriteria: [
      {
        id: 'crit-verify',
        title: 'Verify new version and feature',
        verificationMethod: 'node script',
        mandatory: true,
        requiredCommand: 'node',
        commandArgs: ['scripts/verify.mjs'],
      },
    ],
  });

  assert.equal(trial.record.qaAccepted, true);

  const applied = await service.applyApprovedTrial({
    trialId: trial.record.trialId,
    approvedProposalSha256: trial.record.proposalSha256,
    approvedByUser: true,
  });

  assert.equal(applied.record.status, 'applied');
  assert.ok(applied.record.appliedAt);
  assert.deepEqual(applied.appliedPaths, ['src/index.mjs', 'src/added/feature.mjs', 'obsolete.txt']);
  assert.equal(readFileSync(join(w.projectRoot, 'src', 'index.mjs'), 'utf8'), nextIndex);
  assert.equal(readFileSync(join(w.projectRoot, 'src', 'added', 'feature.mjs'), 'utf8'), newFeature);
  assert.equal(existsSync(join(w.projectRoot, 'obsolete.txt')), false);

  // Re-applying an already applied trial fails closed.
  await assert.rejects(
    () =>
      service.applyApprovedTrial({
        trialId: trial.record.trialId,
        approvedProposalSha256: trial.record.proposalSha256,
        approvedByUser: true,
      }),
    err => err instanceof ProposalTrialError && err.code === 'already-applied',
  );
});

test('E7-3: mismatched approval hash, unapproved user, or post-trial drift on projectRoot fails closed without overwriting', async t => {
  const w = createWorkspace(t);
  const baseA = 'export const a = 1;\n';
  const baseB = 'export const b = 1;\n';
  writeFileSync(join(w.projectRoot, 'src', 'a.mjs'), baseA);
  writeFileSync(join(w.projectRoot, 'src', 'b.mjs'), baseB);

  const service = new ProposalTrialService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'E7-3 Drift', root: w.projectRoot }],
    trialTempRoot: w.trialTempRoot,
    checkExecutor: () => ({ outcome: 'passed', exitCode: 0 }),
  });

  const trial1 = await service.runProposalTrial({
    projectId: w.projectId,
    edits: [
      { action: 'modify', relativePath: 'src/a.mjs', content: 'export const a = 2;\n' },
      { action: 'create', relativePath: 'src/c.mjs', content: 'export const c = 2;\n' },
    ],
    qaCriteria: [{ id: 'crit-ok', title: 'QA ok', verificationMethod: 'injected', mandatory: true }],
  });

  // 1. approvedByUser: false rejects.
  await assert.rejects(
    () =>
      service.applyApprovedTrial({
        trialId: trial1.record.trialId,
        approvedProposalSha256: trial1.record.proposalSha256,
        approvedByUser: false,
      }),
    err => err instanceof ProposalTrialError && err.code === 'approval-rejected',
  );

  // 2. Mismatched approval hash rejects.
  await assert.rejects(
    () =>
      service.applyApprovedTrial({
        trialId: trial1.record.trialId,
        approvedProposalSha256: '0'.repeat(64),
        approvedByUser: true,
      }),
    err => err instanceof ProposalTrialError && err.code === 'approval-rejected',
  );
  assert.equal(readFileSync(join(w.projectRoot, 'src', 'a.mjs'), 'utf8'), baseA);
  assert.equal(existsSync(join(w.projectRoot, 'src', 'c.mjs')), false);

  // 3. External modification drift after trial blocks apply without overwriting.
  const externalA = 'export const a = 999;\n';
  writeFileSync(join(w.projectRoot, 'src', 'a.mjs'), externalA);

  await assert.rejects(
    () =>
      service.applyApprovedTrial({
        trialId: trial1.record.trialId,
        approvedProposalSha256: trial1.record.proposalSha256,
        approvedByUser: true,
      }),
    err => err instanceof ProposalTrialError && err.code === 'base-drift',
  );
  assert.equal(readFileSync(join(w.projectRoot, 'src', 'a.mjs'), 'utf8'), externalA);
  assert.equal(existsSync(join(w.projectRoot, 'src', 'c.mjs')), false);

  // 4. External file creation drift for a 'create' target also fails closed without touching earlier edits.
  const trial2 = await service.runProposalTrial({
    projectId: w.projectId,
    edits: [
      { action: 'modify', relativePath: 'src/b.mjs', content: 'export const b = 2;\n' },
      { action: 'create', relativePath: 'src/d.mjs', content: 'export const d = 2;\n' },
    ],
    qaCriteria: [{ id: 'crit-ok-2', title: 'QA ok', verificationMethod: 'injected', mandatory: true }],
  });

  const externalD = 'export const d = "external";\n';
  writeFileSync(join(w.projectRoot, 'src', 'd.mjs'), externalD);

  await assert.rejects(
    () =>
      service.applyApprovedTrial({
        trialId: trial2.record.trialId,
        approvedProposalSha256: trial2.record.proposalSha256,
        approvedByUser: true,
      }),
    err => err instanceof ProposalTrialError && err.code === 'base-drift',
  );
  assert.equal(readFileSync(join(w.projectRoot, 'src', 'b.mjs'), 'utf8'), baseB);
  assert.equal(readFileSync(join(w.projectRoot, 'src', 'd.mjs'), 'utf8'), externalD);
});

test('E7-3: traversal, 8.3 aliases, device/NT prefixes, symlinks/junctions, and sensitive paths fail closed BEFORE copying', async t => {
  const w = createWorkspace(t);
  writeFileSync(join(w.projectRoot, 'src', 'safe.mjs'), 'export const safe = true;\n');
  writeFileSync(join(w.outsideRoot, 'target.txt'), 'outside\n');
  symlinkSync(w.outsideRoot, join(w.projectRoot, 'linked-out'), 'junction');

  // Non-existent trialTempRoot proves validation fails BEFORE resolveTrialTempParent() or any copy.
  const unreachedTempRoot = join(w.base, 'must-not-be-reached');
  const service = new ProposalTrialService(w.dataRoot, {
    getProjects: () => [{ id: w.projectId, name: 'E7-3 Security', root: w.projectRoot }],
    trialTempRoot: unreachedTempRoot,
    checkExecutor: () => ({ outcome: 'passed', exitCode: 0 }),
  });

  const unsafePaths = [
    '../outside/target.txt',
    'src/../../outside/target.txt',
    'PROPOS~1/file.mjs',
    'src/SAFE~1.mjs',
    '\\\\?\\C:\\temp\\evil.mjs',
    '\\\\.\\pipe\\evil',
    '\\??\\C:\\evil.mjs',
    '\\\\server\\share\\evil.mjs',
    '.git/config',
    '.env',
    '.env.production',
    'certs/private.key',
    'certs/cert.pem',
    'certs/id_rsa',
    'linked-out/pwn.txt',
  ];

  for (const unsafePath of unsafePaths) {
    await assert.rejects(
      () =>
        service.runProposalTrial({
          projectId: w.projectId,
          edits: [{ action: 'create', relativePath: unsafePath, content: 'blocked' }],
          qaCriteria: [{ id: 'crit-sec', title: 'Sec', verificationMethod: 'injected', mandatory: true }],
        }),
      err => err instanceof ProposalTrialError && err.code === 'unsafe-path',
      `Expected unsafe-path rejection for: ${unsafePath}`,
    );
  }

  assert.equal(existsSync(unreachedTempRoot), false);
  assert.equal(readFileSync(join(w.outsideRoot, 'target.txt'), 'utf8'), 'outside\n');
});
