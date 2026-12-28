// Interactive acceptance on an authorized clone. Providers are opt-in. This is deliberately outside the default test glob.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { freemem } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { externalRelease as release } from '../../packages/core/src/forge-external-catalog.ts';
import { ForgeExternalService } from '../../packages/core/src/forge-external-service.ts';
import { ForgeVirtualBoxBackend, ForgeVirtualBoxCleanupError, readForgeVirtualBoxConfig } from '../../packages/core/src/forge-virtualbox.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { getForgeVerifierTrustedKeys } from '../../apps/desktop/src/main/forge-trust.ts';
import { ForgeActivationGateService } from '../../packages/core/src/forge-independent-verifier.ts';
import { readLiveAttestation } from './live-attestation.ts';
import { parseAcceptanceArgs, catalogEvidence, checkAgent, invokeDesktop, revertActivation } from './external-acceptance.mjs';

const { lab, attestation, agents } = parseAcceptanceArgs(process.argv.slice(2));
const expected = catalogEvidence();
const signed = await readLiveAttestation(attestation, expected);
const labRoot = resolve(lab);
const config = readForgeVirtualBoxConfig(labRoot);
const profile = mkdtempSync(join(labRoot, 'crc32-'));
const projectRoot = join(profile, 'project');
for (const name of ['acp', 'forge', 'project']) mkdirSync(join(profile, name));
const gate = new ForgeActivationGateService(profile);
await gate.recordAttestation(signed, getForgeVerifierTrustedKeys());
const verifyRelease = () => assert.equal(gate.requireIsolatedAttestation(expected, getForgeVerifierTrustedKeys()), signed.payloadSha256);
verifyRelease();
const projectId = 'forja-crc32-qa';
writeFileSync(join(profile, 'acp', 'workspace-v1.json'), JSON.stringify({
  format: 'arconte-acp-workspace', version: 1, tasks: [], projects: [{ id: projectId, root: projectRoot,
    name: 'QA CRC-32', createdAt: new Date().toISOString(), requestedModel: null, confirmedModel: null,
    preferences: {}, agentVersion: null, executablePath: null }],
}));
const events = [];
const results = [];
const report = () => writeFileSync(join(profile, 'evidence.json'), JSON.stringify({
  scope: 'forge-service-live', projectId, providersRequested: [...agents.keys()],
  packageSha256: release.packageSha256, revision: release.revision, license: release.license,
  attestationPayloadSha256: signed.payloadSha256, keyId: signed.payload.keyId, expiresAt: signed.payload.expiresAt,
  events, results,
}, null, 2));
const service = new ForgeExternalService(profile, root => ({
  identity: JSON.stringify([config.vmId, config.snapshotId, config.username]),
  backend: () => new ForgeVirtualBoxBackend(root, config, event => {
    if (event.stage === 'boot') {
      assert.ok(event.ram.length >= 5 && event.ram.every(sample => sample.freeBytes >= 6 * 1024 ** 3) && event.ram.at(-1).elapsedMs >= 45_000);
    }
    events.push(event.stage === 'module' ? { stage: 'module' } : event); report();
  }),
}), getForgeVerifierTrustedKeys);
const rl = createInterface({ input: process.stdin, output: process.stdout });
const stop = new AbortController();
async function waitForHost() {
  // Leave the authoritative 45-second guard inside the executor, immediately before startvm.
  if (freemem() < 6 * 1024 ** 3) console.log('Esperando 6 GiB libres en el anfitrión. El clon sigue apagado.');
  while (freemem() < 6 * 1024 ** 3) {
    verifyRelease();
    await delay(3000, undefined, { signal: stop.signal });
  }
  verifyRelease();
}
const interrupt = () => stop.abort(new Error('Prueba interrumpida por el operador.'));
process.once('SIGINT', interrupt);
rl.on('SIGINT', interrupt);
const answer = async (message, expected) => (await rl.question(message + '\n> ', { signal: stop.signal })).trim() === expected;
const broker = new PolicyBrokerService(profile);
let permitId;
let desktop;
let operation = 'qa';
try {
  console.log('Directorio de evidencia', profile);
  console.log('Origen', release.origin, release.revision, 'Licencia', release.license, release.licenseSha256, 'Fuente', release.sourceSha256);
  console.log('Proyecto temporal', projectId, 'Texto de prueba', JSON.stringify(release.qaInput), 'Resultado esperado', release.qaOutput);
  if (!await answer('Para autorizar el QA local sin red y su permiso temporal de proceso, introduce el SHA-256 ' + release.packageSha256, release.packageSha256)) {
    throw new Error('QA denegado por el operador.');
  }
  verifyRelease();
  const permissions = await broker.grantPermission({ projectId, agentId: 'forja', capability: 'child-process' });
  permitId = permissions.grants.find(item => item.projectId === projectId && item.agentId === 'forja' &&
    item.capability === 'child-process' && item.status === 'active')?.id;
  assert.ok(permitId);
  for (;;) {
    await waitForHost();
    try {
      await service.qualify(projectId, async summary => summary.packageSha256 === release.packageSha256 &&
        summary.projectId === projectId && summary.inputSha256 === createHash('sha256').update(release.qaInput).digest('hex') &&
        summary.sources.length === 0, stop.signal);
      break;
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('[forge:ram]')) throw error;
      console.log('La ventana de memoria se interrumpió. Se reiniciará la medición.');
    }
  }
  results.push({ operation, output: release.qaOutput, passed: true, status: 'passed' }); report();
  operation = 'activar';
  await service.activate(projectId, release.packageSha256, reviewed => answer(
    'QA superado. Para activar en ' + projectId + ' y ejecutar el mismo vector una vez desde Desktop en el clon, escribe ACTIVAR ' + reviewed.packageSha256,
    'ACTIVAR ' + reviewed.packageSha256));
  const activationId = service.review(projectId).activationId;
  assert.ok(activationId);
  results.push({ operation, passed: true, status: 'passed' }); report();

  operation = 'desktop';
  await waitForHost();
  desktop = await invokeDesktop(service, projectId, activationId, stop.signal);
  results.push({ operation, output: desktop.output, passed: true, status: 'passed' }); report();

  for (const [provider, executable] of agents) {
    operation = provider;
    try {
      await waitForHost();
      const { runForgeAgentTurn } = await import('../../packages/agents/src/forge-agent-turn.ts');
      const result = await checkAgent({
        runTurn: runForgeAgentTurn, service, answer, activationId, projectId, provider, executable, signal: stop.signal,
        relayExecutable: fileURLToPath(new URL('../../packages/arconte-mcp/bin/ArconteMcp.exe', import.meta.url)),
      });
      results.push(result);
      if (!result.passed) {
        console.error(provider, 'Cuenta sin acreditar. Envío bloqueado y comprobación pendiente.');
        process.exitCode = 1;
      }
    } catch (error) {
      if (stop.signal.aborted || error instanceof ForgeVirtualBoxCleanupError) throw error;
      results.push({ operation, passed: false, status: 'failed' });
      console.error(provider, 'No se pudo confirmar el turno y su ejecución en el clon.');
      process.exitCode = 1;
    }
    report();
  }
} catch (error) {
  results.push({ operation, passed: false, status: 'failed' });
  process.exitCode = 1;
  console.error(error instanceof Error ? error.message : 'Falló la prueba.');
} finally {
  try {
    results.push(await revertActivation(service, projectId, desktop));
  } catch (error) {
    results.push({ operation: 'revertir', passed: false, status: 'failed' });
    throw error;
  } finally {
    try {
      if (permitId) {
        await broker.revokePermission({ grantId: permitId });
        assert.equal(broker.inspectAccess({ projectId, agentId: 'forja', capability: 'child-process' }).allowed, false);
        results.push({ operation: 'revocar-permiso', passed: true, status: 'passed' });
      }
    } catch (error) {
      results.push({ operation: 'revocar-permiso', passed: false, status: 'failed' });
      throw error;
    } finally {
      rl.close(); process.removeListener('SIGINT', interrupt); service.close(); report();
    }
  }
}
