import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { externalRelease as release } from '../../packages/core/src/forge-external-catalog.ts';
import { isolatedPackageEvidence } from '../../packages/core/src/forge-independent-verifier.ts';

const providers = ['codex', 'claude-code', 'antigravity'];
export function parseAcceptanceArgs([lab, attestation, ...options]) {
  if (!lab || lab.startsWith('--') || !attestation || attestation.startsWith('--') || !/\.json$/i.test(attestation)) {
    throw new Error('Indica la carpeta del laboratorio y el archivo público de atestación .json de SheetJS CRC-32.');
  }
  const agents = new Map();
  for (let i = 0; i < options.length; i += 2) {
    const provider = options[i].slice(2);
    const path = options[i + 1];
    if (!options[i].startsWith('--') || !providers.includes(provider) || agents.has(provider) ||
        !path || !isAbsolute(path) || !/\.exe$/i.test(path)) {
      throw new Error('Usa una vez por cliente --codex, --claude-code o --antigravity y la ruta absoluta a su .exe.');
    }
    agents.set(provider, path);
  }
  return { lab, attestation, agents };
}

export function catalogEvidence() {
  return isolatedPackageEvidence('catalog', {
    packageId: release.id, version: release.version, packageSha256: release.packageSha256, sources: [],
  });
}

export async function invokeDesktop(service, projectId, activationId, signal) {
  const actor = { provider: 'desktop', sessionId: randomUUID(), activationId };
  assert.ok(activationId && service.review(projectId).activationId === activationId);
  const output = await service.invoke(projectId, actor, release.qaInput, signal);
  assert.equal(output, release.qaOutput);
  return { actor, output };
}

// Always clean up a pending QA. Only an active, successfully invoked release proves rollback.
export async function revertActivation(service, projectId, desktop) {
  const before = service.review(projectId);
  if (desktop) assert.equal(before.rollbackId, desktop.actor.activationId);
  if (before.rollbackId) service.rollback(projectId, before.rollbackId);
  const after = service.review(projectId);
  assert.equal(after.active, false);
  assert.equal(after.rollbackId, null);
  if (!desktop) return { operation: 'revertir', status: 'skipped', passed: null, reason: 'no-desktop-success' };
  assert.ok(before.active && before.activationId === desktop.actor.activationId && before.rollbackId === before.activationId);
  await assert.rejects(service.invoke(projectId, { ...desktop.actor, sessionId: randomUUID() }, release.qaInput,
    new AbortController().signal), /forge:revoked/);
  return { operation: 'revertir', status: 'passed', passed: true };
}

export async function checkAgent({ runTurn, service, activationId, answer, ...request }) {
  const { projectId, provider } = request;
  let authorized = false;
  let unavailable = false;
  let attempted = false;
  let invocation;
  let result;
  try {
    result = await runTurn({
      ...request, text: release.qaInput,
      list: async session => session.projectId === projectId && session.provider === provider &&
        service.review(projectId).activationId === activationId ? activationId : null,
      invoke: async (session, text, signal) => {
        assert.ok(authorized && !attempted);
        attempted = true;
        assert.equal(session.projectId, projectId);
        assert.equal(session.provider, provider);
        assert.equal(session.activationId, activationId);
        assert.equal(text, release.qaInput);
        const output = await service.invoke(projectId, session, text, signal);
        assert.equal(output, release.qaOutput);
        invocation = session.sessionId;
        return output;
      },
      approveDispatch: async (recipient, verified, text) => {
        assert.equal(recipient, provider);
        assert.equal(text, release.qaInput);
        assert.ok(!authorized && !unavailable);
        if (verified !== true) { unavailable = true; return false; }
        authorized = await answer('Enviar una vez a ' + recipient + ' el texto ' + JSON.stringify(text) +
          ' y su resultado. Confirma escribiendo ' + recipient, recipient);
        return authorized;
      },
    });
  } catch (error) {
    if (!request.signal.aborted && !authorized &&
        (unavailable || error?.message === 'El cliente no acreditó una cuenta de suscripción.')) {
      return { operation: provider, passed: null, status: 'pending', reason: 'account-unverified' };
    }
    throw error;
  }
  assert.ok(authorized && invocation && result.nativeSessionId);
  assert.equal(result.sessionId, invocation);
  assert.equal(result.provider, provider);
  assert.equal(result.output, release.qaOutput);
  return { operation: provider, passed: true, status: 'passed', output: result.output,
    nativeSessionSha256: createHash('sha256').update(result.nativeSessionId).digest('hex') };
}
