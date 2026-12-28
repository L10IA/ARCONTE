import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';

type FailureStage = 'write' | 'fsync';

function exerciseFailure(stage: FailureStage): void {
  const parent = resolve(tmpdir());
  const root = fs.mkdtempSync(join(parent, 'arconte-store-failure-'));
  const originalWrite = fs.writeFileSync;
  const originalFsync = fs.fsyncSync;
  const originalClose = fs.closeSync;
  try {
    const store = new AcpWorkspaceStore(root);
    store.save();
    const original = fs.readFileSync(store.path);
    const names = fs.readdirSync(dirname(store.path)).sort();
    store.state.projects.push({
      id: 'project', name: 'Unsaved project', root, createdAt: '2026-11-17T00:00:00.000Z',
      requestedModel: null, confirmedModel: null, preferences: {}, agentVersion: null, executablePath: null,
    });
    const failure = Object.assign(new Error(`Synthetic ${stage} failure`), { code: stage === 'write' ? 'ENOSPC' : 'EIO' });
    let descriptor: number | undefined;
    let faultCalls = 0;
    let temporaryCloseCalls = 0;
    let caught: unknown;
    try {
      if (stage === 'write') {
        fs.writeFileSync = (file, data, options) => {
          if (typeof file !== 'number') return originalWrite(file, data, options);
          descriptor = file; faultCalls++;
          originalWrite(file, '{"partial":');
          throw failure;
        };
      } else {
        fs.fsyncSync = file => { descriptor = file; faultCalls++; throw failure; };
      }
      fs.closeSync = file => {
        if (file === descriptor) temporaryCloseCalls++;
        originalClose(file);
      };
      syncBuiltinESMExports();
      try { store.save(); } catch (error) { caught = error; }
    } finally {
      fs.writeFileSync = originalWrite;
      fs.fsyncSync = originalFsync;
      fs.closeSync = originalClose;
      syncBuiltinESMExports();
    }
    assert.equal(caught, failure, 'preserve the original write/fsync error');
    assert.equal(faultCalls, 1, 'exercise the intended failure exactly once');
    assert.equal(temporaryCloseCalls, 1, 'close the temporary descriptor even after failure');
    assert.notEqual(descriptor, undefined);
    assert.throws(() => fs.fstatSync(descriptor!), { code: 'EBADF' });
    assert.deepEqual(fs.readFileSync(store.path), original, 'preserve the original workspace bytes');
    assert.equal(new AcpWorkspaceStore(root).state.projects.length, 0, 'do not persist the failed mutation');
    assert.deepEqual(fs.readdirSync(dirname(store.path)).sort(), names, 'leave no new temporary files');
    store.save();
    assert.equal(new AcpWorkspaceStore(root).state.projects.length, 1, 'a later save still succeeds');
    const afterSuccess = fs.readdirSync(dirname(store.path)).sort();
    assert.equal(afterSuccess.some(name => name.endsWith('.tmp')), false, 'leave no temporary files');
    assert.equal(afterSuccess.some(name => name.startsWith('workspace-v1.json.bak-')), true, 'rotate backup on successful overwrite');
    assert.deepEqual(afterSuccess.filter(name => !name.includes('.bak-')), names);
    process.stdout.write(JSON.stringify({ stage, errorPreserved: true, originalPreserved: true, descriptorClosed: true, noNewTemporaries: true, retrySaved: true }));
  } finally {
    fs.writeFileSync = originalWrite;
    fs.fsyncSync = originalFsync;
    fs.closeSync = originalClose;
    syncBuiltinESMExports();
    // Only remove the verified direct child created by this isolated process.
    const target = resolve(root);
    assert.equal(dirname(target), parent);
    assert.ok(target.startsWith(join(parent, 'arconte-store-failure-')));
    assert.equal(fs.lstatSync(target).isSymbolicLink(), false);
    fs.rmSync(target, { recursive: true, force: true });
  }
}

const childStage = process.env.ARCONTE_STORE_FAILURE_CHILD;
if (childStage !== undefined) {
  assert.ok(childStage === 'write' || childStage === 'fsync');
  exerciseFailure(childStage);
} else {
  for (const stage of ['write', 'fsync'] as const) {
    test(`workspace ${stage} failure preserves the original and removes its temporary`, () => {
      // Builtin export mocks never affect the test runner or another test file.
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
        env: { ...process.env, ARCONTE_STORE_FAILURE_CHILD: stage }, encoding: 'utf8', timeout: 15_000, windowsHide: true,
      });
      assert.equal(child.status, 0, `${child.error?.message ?? ''}\n${child.stdout}\n${child.stderr}`);
      assert.deepEqual(JSON.parse(child.stdout), { stage, errorPreserved: true, originalPreserved: true, descriptorClosed: true, noNewTemporaries: true, retrySaved: true });
    });
  }
}
