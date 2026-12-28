import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ForgeBuiltinModuleError } from '../../packages/contracts/src/forge-builtin-modules.ts';
import type { QaEvidenceRecord } from '../../packages/contracts/src/qa.ts';
import { ArtifactRegistryService } from '../../packages/core/src/artifact-registry-service.ts';
import { ForgeAcquisitionService } from '../../packages/core/src/forge-acquisition-service.ts';
import {
  buildBuiltinAcquisitionInput,
  invokeAndRegisterArtifacts,
  runBuiltinModulePipeline,
} from '../../packages/core/src/forge-builtin-packages.ts';
import { ForgeManifestRegistry } from '../../packages/core/src/forge-manifest-registry.ts';
import { ForgeModuleHost } from '../../packages/core/src/forge-module-host.ts';
import { createSolidPngBuffer, encodePngFromRgba, inspectImageBuffer } from '../../packages/core/src/image-capability.ts';
import { createSimplePdfBuffer, inspectPdfFile } from '../../packages/core/src/pdf-capability.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';

// Un Node sin control de red rechaza --no-allow-net y el módulo no se ejecuta (forge-module-process.ts).
const noNetControl = process.allowedNodeEnvironmentFlags.has('--allow-net') ? false : 'requiere un Node que pueda negar la red';

test('E6-8 (§13.6 MVP): forge-pdf y forge-image pasan adquisición+QA+E6-6, ejecutan acciones reales y conservan rollback y revocación', { skip: noNetControl }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e68-builtin-'));
  try {
    const dataRoot = join(root, 'data');
    const projectRoot = join(root, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(join(projectRoot, 'input'), { recursive: true });
    mkdirSync(join(projectRoot, 'private'), { recursive: true });

    const nowTime = new Date('2026-12-02T15:50:00.000Z');
    const registry = new ForgeManifestRegistry(dataRoot, { now: () => nowTime });
    const artifactRegistry = new ArtifactRegistryService(dataRoot, { now: () => nowTime });
    const broker = new PolicyBrokerService(dataRoot);
    const projectId = 'proj-e68';

    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const trustedKeys = { 'verifier-e68': publicKey };

    // 1. Adquisición + E6-5 + QA real + E6-6 Ed25519 + activación de forge-pdf@1.0.0 y forge-image@1.0.0
    const pdfV1 = await runBuiltinModulePipeline({
      dataRoot,
      registry,
      moduleId: 'forge-pdf',
      version: '1.0.0',
      verifierId: 'verifier-e68-agent',
      authorAgentId: 'forja-builder',
      keyId: 'verifier-e68',
      privateKeyPem: privateKey,
      trustedKeys,
      approvedBy: 'usuario-local',
      now: () => nowTime,
    });
    assert.equal(pdfV1.release.status, 'active');

    const imgV1 = await runBuiltinModulePipeline({
      dataRoot,
      registry,
      moduleId: 'forge-image',
      version: '1.0.0',
      verifierId: 'verifier-e68-agent',
      authorAgentId: 'forja-builder',
      keyId: 'verifier-e68',
      privateKeyPem: privateKey,
      trustedKeys,
      approvedBy: 'usuario-local',
      now: () => nowTime,
    });
    assert.equal(imgV1.release.status, 'active');

    // Archivos de prueba reales del proyecto
    const docA = join(projectRoot, 'input', 'a.pdf');
    const docB = join(projectRoot, 'input', 'b.pdf');
    const privatePdf = join(projectRoot, 'private', 'secret.pdf');
    const imgIn = join(projectRoot, 'input', 'banner.png');
    writeFileSync(docA, createSimplePdfBuffer([{ text: 'A-1' }, { text: 'A-2' }]));
    writeFileSync(docB, createSimplePdfBuffer([{ text: 'B-1' }]));
    writeFileSync(privatePdf, createSimplePdfBuffer([{ text: 'NO-ACCESS' }]));
    writeFileSync(imgIn, createSolidPngBuffer(16, 16, [20, 80, 160, 255]));

    await broker.grantPermission({
      projectId,
      agentId: 'codex',
      capability: 'child-process',
    });
    for (const allowedFile of [docA, docB, imgIn]) {
      await broker.grantPermission({
        projectId,
        agentId: 'codex',
        capability: 'file-read',
        pathScope: allowedFile,
      });
    }
    await broker.grantPermission({
      projectId,
      agentId: 'codex',
      capability: 'file-write',
      pathScope: join(projectRoot, 'output', 'composed.pdf'),
    });
    await broker.grantPermission({
      projectId,
      agentId: 'codex',
      capability: 'file-write',
      pathScope: join(projectRoot, 'output', 'thumb.png'),
    });

    const host = new ForgeModuleHost(registry, broker, {
      builtInPackageSha256s: [
        pdfV1.release.manifest.distribution.packageSha256,
        imgV1.release.manifest.distribution.packageSha256,
      ],
      resolveProjectRoot: id => (id === projectId ? projectRoot : undefined),
    });

    // 2. Invocar forge-pdf inspect + compose con persistencia de artefacto en ArtifactRegistryService
    const pdfInspect = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-pdf',
      actionId: 'inspect',
      actor: { id: 'sess-e68', agentId: 'codex' },
      input: { target: 'input/a.pdf' },
    });
    assert.equal(pdfInspect.ok, true);
    assert.equal((pdfInspect.output as { pageCount: number }).pageCount, 2);

    const pdfCompose = await invokeAndRegisterArtifacts({
      registry,
      host,
      artifactRegistry,
      moduleId: 'forge-pdf',
      actionId: 'compose',
      projectId,
      actorId: 'sess-e68',
      agentId: 'codex',
      input: {
        outputTarget: 'output/composed.pdf',
        selections: [
          { target: 'input/b.pdf', pages: [1] },
          { target: 'input/a.pdf', pages: [2] },
        ],
      },
      outputFileName: 'composed.pdf',
    });
    assert.equal(pdfCompose.hostResponse.ok, true);
    assert.equal((pdfCompose.hostResponse.output as { pageCount: number }).pageCount, 2);
    assert.equal(pdfCompose.storedArtifacts.length, 1);

    const composedArtifactBytes = await artifactRegistry.readArtifactBytes(pdfCompose.storedArtifacts[0]!.id);
    const verifyTmpPdf = join(projectRoot, 'output', 'verified-composed.pdf');
    mkdirSync(join(projectRoot, 'output'), { recursive: true });
    writeFileSync(verifyTmpPdf, composedArtifactBytes);
    const inspectedOutPdf = inspectPdfFile({ path: verifyTmpPdf, projectRoot });
    assert.equal(inspectedOutPdf.pageCount, 2);

    // 3. Invocar forge-image inspect directo y optimize con persistencia en ArtifactRegistryService
    const imgInspect = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-image',
      actionId: 'inspect',
      actor: { id: 'sess-e68', agentId: 'codex' },
      input: { target: 'input/banner.png' },
    });
    assert.equal(imgInspect.ok, true);
    assert.equal((imgInspect.output as { format: string; width: number; height: number }).format, 'png');
    assert.equal((imgInspect.output as { width: number }).width, 16);
    assert.equal((imgInspect.output as { height: number }).height, 16);

    const imgOptimize = await invokeAndRegisterArtifacts({
      registry,
      host,
      artifactRegistry,
      moduleId: 'forge-image',
      actionId: 'optimize',
      projectId,
      actorId: 'sess-e68',
      agentId: 'codex',
      input: {
        target: 'input/banner.png',
        outputTarget: 'output/thumb.png',
        maxWidth: 8,
        maxHeight: 8,
      },
      outputFileName: 'thumb.png',
    });
    assert.equal(imgOptimize.hostResponse.ok, true);
    assert.equal((imgOptimize.hostResponse.output as { targetWidth: number }).targetWidth, 8);
    assert.equal((imgOptimize.hostResponse.output as { targetHeight: number }).targetHeight, 8);
    assert.equal(imgOptimize.storedArtifacts.length, 1);
    const pngBytes = await artifactRegistry.readArtifactBytes(imgOptimize.storedArtifacts[0]!.id);
    const inspectedOutPng = inspectImageBuffer(pngBytes, 'thumb.png');
    assert.equal(inspectedOutPng.format, 'png');
    assert.equal(inspectedOutPng.width, 8);
    assert.equal(inspectedOutPng.height, 8);

    // 4. Denegación fuera de permisos declarados
    const deniedPdf = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-pdf',
      actionId: 'inspect',
      actor: { id: 'sess-e68', agentId: 'codex' },
      input: { target: 'private/secret.pdf' },
    });
    assert.equal(deniedPdf.ok, false);
    if (!deniedPdf.ok) {
      assert.equal(deniedPdf.error.code, 'operation-denied');
    }

    // 5. v2.0.0 con QA fallido queda bloqueada y v1.0.0 sigue activa
    await assert.rejects(
      () =>
        runBuiltinModulePipeline({
          dataRoot,
          registry,
          moduleId: 'forge-pdf',
          version: '2.0.0',
          verifierId: 'verifier-e68-agent',
          authorAgentId: 'forja-builder',
          keyId: 'verifier-e68',
          privateKeyPem: privateKey,
          trustedKeys,
          approvedBy: 'usuario-local',
          previousRelease: pdfV1.release,
          previousSafeVersion: '1.0.0',
          qaRunnerOverride: async () => {
            const evidence: QaEvidenceRecord[] = [
              {
                schemaVersion: 1,
                id: 'ev-forge-pdf-broken-2.0.0',
                planId: 'plan-forge-pdf',
                caseId: 'case-forge-pdf-functional',
                runId: 'qa-broken-2.0.0',
                snapshot: '2.0.0',
                criterionId: 'forge-pdf-functional',
                outcome: 'failed',
                command: `${process.execPath} main.mjs`,
                outputExcerpt: 'QA funcional falló',
                artifactIds: ['qa-broken-2.0.0.log'],
                artifactSha256s: {},
                recordedAt: nowTime.toISOString(),
                satisfiesCriterion: false,
              },
            ];
            return { runId: 'qa-broken-2.0.0', evidence };
          },
          now: () => nowTime,
        }),
      err => err instanceof ForgeBuiltinModuleError && err.code === 'pipeline-failed',
    );
    assert.equal(registry.getActiveReleaseForInvocation('forge-pdf').manifest.identity.version, '1.0.0');

    // 6. Activar v2.1.0 con compose defectuoso, comprobar fallo en ejecución y recuperar v1.0.0 por rollback
    const faultyV21Source = `import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const lines = rl[Symbol.asyncIterator]();
try {
  const startMsg = JSON.parse((await lines.next()).value);
  const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
  if (startMsg.actionId === 'inspect') {
    send({
      type: 'result',
      output: {
        pageCount: 1,
        pdfVersion: '1.4',
        byteSize: 100,
        sha256: '0'.repeat(64),
        hasEncryption: false,
        hasSignatures: false,
      },
    });
  } else {
    throw new Error('Regresión simulada en compose v2.1.0');
  }
} finally {
  rl.close();
}
`;
    const pdfV2Broken = await runBuiltinModulePipeline({
      dataRoot,
      registry,
      moduleId: 'forge-pdf',
      version: '2.1.0',
      verifierId: 'verifier-e68-agent',
      authorAgentId: 'forja-builder',
      keyId: 'verifier-e68',
      privateKeyPem: privateKey,
      trustedKeys,
      approvedBy: 'usuario-local',
      previousRelease: pdfV1.release,
      previousSafeVersion: '1.0.0',
      moduleSourceOverride: faultyV21Source,
      qaRunnerOverride: async () => {
        const evidence: QaEvidenceRecord[] = [
          {
            schemaVersion: 1,
            id: 'ev-forge-pdf-2.1.0',
            planId: 'plan-forge-pdf',
            caseId: 'case-forge-pdf-inspect-only',
            runId: 'qa-partial-2.1.0',
            snapshot: '2.1.0',
            criterionId: 'forge-pdf-functional',
            outcome: 'passed',
            command: `${process.execPath} main.mjs inspect`,
            outputExcerpt: 'ok',
            artifactIds: ['qa-2.1.0.log'],
            artifactSha256s: { 'forge-pdf.qa.sha256': 'a'.repeat(64) },
            recordedAt: nowTime.toISOString(),
            satisfiesCriterion: true,
          },
        ];
        return { runId: 'qa-partial-2.1.0', evidence };
      },
      now: () => nowTime,
    });
    assert.equal(pdfV2Broken.release.manifest.identity.version, '2.1.0');

    const hostWithV21 = new ForgeModuleHost(registry, broker, {
      builtInPackageSha256s: [
        pdfV1.release.manifest.distribution.packageSha256,
        pdfV2Broken.release.manifest.distribution.packageSha256,
        imgV1.release.manifest.distribution.packageSha256,
      ],
      resolveProjectRoot: id => (id === projectId ? projectRoot : undefined),
    });

    const brokenComposeInvoke = await hostWithV21.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-pdf',
      actionId: 'compose',
      actor: { id: 'sess-e68', agentId: 'codex' },
      input: {
        outputTarget: 'output/composed.pdf',
        selections: [{ target: 'input/a.pdf', pages: [1] }],
      },
    });
    assert.equal(brokenComposeInvoke.ok, false);

    await registry.rollbackCapability('forge-pdf', '1.0.0', pdfV1.packageDir, {
      reason: 'Regresión detectada en compose v2.1.0',
      expectedPackageSha256: pdfV1.release.manifest.distribution.packageSha256,
    });
    assert.equal(registry.getActiveReleaseForInvocation('forge-pdf').manifest.identity.version, '1.0.0');

    const postRollbackCompose = await hostWithV21.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-pdf',
      actionId: 'compose',
      actor: { id: 'sess-e68', agentId: 'codex' },
      input: {
        outputTarget: 'output/composed.pdf',
        selections: [{ target: 'input/a.pdf', pages: [1] }],
      },
    });
    assert.equal(postRollbackCompose.ok, true);

    // 7. Revocar v1.0.0 corta invocaciones futuras
    await registry.revokeOrDisable('forge-pdf', 'revoked', 'Fin de prueba', '1.0.0');
    const afterRevoke = await hostWithV21.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-pdf',
      actionId: 'inspect',
      actor: { id: 'sess-e68', agentId: 'codex' },
      input: { target: 'input/a.pdf' },
    });
    assert.equal(afterRevoke.ok, false);
    if (!afterRevoke.ok) {
      assert.equal(afterRevoke.error.code, 'inactive-release');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E6-8 casos negativos y ciclo previo a activación: no auto-activación, PDF cifrado, PNG corrupto y límites', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e68-neg-'));
  try {
    const dataRoot = join(root, 'data');
    const projectRoot = join(root, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(join(projectRoot, 'input'), { recursive: true });
    mkdirSync(join(projectRoot, 'output'), { recursive: true });

    const nowTime = new Date('2026-12-02T16:15:00.000Z');
    const registry = new ForgeManifestRegistry(dataRoot, { now: () => nowTime });
    const broker = new PolicyBrokerService(dataRoot);
    const projectId = 'proj-e68-neg';

    // 1. Verificar que ForgeAcquisitionService (E6-4) no auto-activa sin E6-6 + aprobación humana
    const preGateAcqService = new ForgeAcquisitionService(dataRoot, {
      registry,
      now: () => nowTime,
      prototypeRunner: ({ workspaceDir }) => {
        writeFileSync(join(workspaceDir, 'main.mjs'), "console.log('ok');\n", 'utf8');
        writeFileSync(join(workspaceDir, 'LICENSE'), 'MIT\n', 'utf8');
        writeFileSync(join(workspaceDir, 'README.md'), '# Doc\n', 'utf8');
        return { packageFiles: ['LICENSE', 'README.md', 'main.mjs'] };
      },
      qaRunner: async ({ acquisitionId }) => ({
        runId: `qa-pre-${acquisitionId}`,
        evidence: [
          {
            schemaVersion: 1,
            id: `ev-pre-${acquisitionId}`,
            planId: 'plan-forge-pdf',
            caseId: 'case-pre',
            runId: `qa-pre-${acquisitionId}`,
            snapshot: '1.0.0',
            criterionId: 'forge-pdf-functional',
            outcome: 'passed',
            command: 'smoke',
            outputExcerpt: 'ok',
            artifactIds: ['qa-pre.log'],
            artifactSha256s: { 'sha.txt': 'b'.repeat(64) },
            recordedAt: nowTime.toISOString(),
            satisfiesCriterion: true,
          },
        ],
      }),
    });
    const proposedAcq = await preGateAcqService.startAcquisition(buildBuiltinAcquisitionInput('forge-pdf', '0.9.0'));
    assert.equal(proposedAcq.status, 'proposed');
    const snapBeforeGate = await registry.getSnapshot();
    assert.equal(snapBeforeGate.capabilities.find(c => c.id === 'forge-pdf')?.activeVersion ?? null, null);

    // 2. Activar ambos módulos reales y validar rechazos de entrada corrupta/cifrada/sobrada
    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const trustedKeys = { 'verifier-e68-neg': publicKey };
    const pdfV1 = await runBuiltinModulePipeline({
      dataRoot,
      registry,
      moduleId: 'forge-pdf',
      version: '1.0.0',
      overwriteDraft: true,
      verifierId: 'verifier-e68-agent',
      authorAgentId: 'forja-builder',
      keyId: 'verifier-e68-neg',
      privateKeyPem: privateKey,
      trustedKeys,
      approvedBy: 'usuario-local',
      now: () => nowTime,
    });
    const imgV1 = await runBuiltinModulePipeline({
      dataRoot,
      registry,
      moduleId: 'forge-image',
      version: '1.0.0',
      verifierId: 'verifier-e68-agent',
      authorAgentId: 'forja-builder',
      keyId: 'verifier-e68-neg',
      privateKeyPem: privateKey,
      trustedKeys,
      approvedBy: 'usuario-local',
      now: () => nowTime,
    });

    const encPdf = join(projectRoot, 'input', 'encrypted.pdf');
    const bigPdf = join(projectRoot, 'input', 'big.pdf');
    const zeroPng = join(projectRoot, 'input', 'zero.png');
    const badFilterPng = join(projectRoot, 'input', 'bad-filter.png');
    const noIendPng = join(projectRoot, 'input', 'no-iend.png');
    const adam7Png = join(projectRoot, 'input', 'adam7.png');
    const badMediaBoxPdf = join(projectRoot, 'input', 'bad-mediabox.pdf');

    const basePdfStr = createSimplePdfBuffer([{ text: 'Secreto' }]).toString('latin1');
    writeFileSync(encPdf, Buffer.from(basePdfStr.replace('/Pages 2 0 R', '/Pages 2 0 R /Encrypt 99 0 R'), 'latin1'));
    writeFileSync(bigPdf, createSimplePdfBuffer([{ text: 'X'.repeat(40_000) }]));
    writeFileSync(badMediaBoxPdf, Buffer.from(basePdfStr.replace('/MediaBox [0 0 612 792]', '/MediaBox [0 0 --10 100]'), 'latin1'));

    // PNG válido mutado a dimensiones 0x0 en IHDR (manteniendo CRC válido o fallando antes por IHDR)
    const zeroIhdr = createSolidPngBuffer(4, 4, [1, 2, 3, 255]);
    zeroIhdr.writeUInt32BE(0, 16);
    zeroIhdr.writeUInt32BE(0, 20);
    writeFileSync(zeroPng, zeroIhdr);

    // PNG con filtro de scanline inválido (0x09 en byte 0 del scanline antes de comprimir IDAT)
    const { deflateSync } = await import('node:zlib');
    const badScanline = Buffer.from([9, 10, 20, 30, 255]);
    const compressedBad = deflateSync(badScanline);
    const validOneByOne = encodePngFromRgba(Buffer.from([10, 20, 30, 255]), 1, 1, 85);
    const idatIdx = validOneByOne.indexOf('IDAT');
    assert.ok(idatIdx > 8);
    // Reemplazar bloque IDAT recalculando CRC para alcanzar decodePng(inflateSync -> filtro 9)
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
    const crc32 = (b: Buffer) => {
      let c = 0xffffffff;
      for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const ihdrEnd = validOneByOne.subarray(0, idatIdx - 4);
    const idatTypeAndData = Buffer.concat([Buffer.from('IDAT', 'ascii'), compressedBad]);
    const idatLen = Buffer.alloc(4);
    idatLen.writeUInt32BE(compressedBad.length, 0);
    const idatCrc = Buffer.alloc(4);
    idatCrc.writeUInt32BE(crc32(idatTypeAndData), 0);
    const iend = validOneByOne.subarray(validOneByOne.length - 12);
    writeFileSync(badFilterPng, Buffer.concat([ihdrEnd, idatLen, idatTypeAndData, idatCrc, iend]));

    // PNG truncado sin chunk IEND
    writeFileSync(noIendPng, validOneByOne.subarray(0, validOneByOne.length - 12));

    // PNG entrelazado Adam7 (byte 12 de IHDR = byte 28 del archivo = 1)
    const adam7Buf = Buffer.from(validOneByOne);
    adam7Buf[28] = 1;
    writeFileSync(adam7Png, adam7Buf);

    await broker.grantPermission({ projectId, agentId: 'codex', capability: 'child-process' });
    for (const scope of [encPdf, bigPdf, zeroPng, badFilterPng, noIendPng, adam7Png, badMediaBoxPdf]) {
      await broker.grantPermission({ projectId, agentId: 'codex', capability: 'file-read', pathScope: scope });
    }
    await broker.grantPermission({
      projectId,
      agentId: 'codex',
      capability: 'file-write',
      pathScope: join(projectRoot, 'output', 'out.pdf'),
    });

    const host = new ForgeModuleHost(registry, broker, {
      builtInPackageSha256s: [
        pdfV1.release.manifest.distribution.packageSha256,
        imgV1.release.manifest.distribution.packageSha256,
      ],
      resolveProjectRoot: id => (id === projectId ? projectRoot : undefined),
    });

    const encRejected = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-pdf',
      actionId: 'compose',
      actor: { id: 'sess-neg', agentId: 'codex' },
      input: { outputTarget: 'output/out.pdf', selections: [{ target: 'input/encrypted.pdf', pages: [1] }] },
    });
    assert.equal(encRejected.ok, false);

    const oversizeRejected = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-pdf',
      actionId: 'compose',
      actor: { id: 'sess-neg', agentId: 'codex' },
      input: {
        outputTarget: 'output/out.pdf',
        selections: [{ target: 'input/big.pdf', pages: [1, 1, 1, 1, 1, 1, 1, 1] }],
      },
    });
    assert.equal(oversizeRejected.ok, false);

    const zeroRejected = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-image',
      actionId: 'inspect',
      actor: { id: 'sess-neg', agentId: 'codex' },
      input: { target: 'input/zero.png' },
    });
    assert.equal(zeroRejected.ok, false);

    const badFilterRejected = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-image',
      actionId: 'inspect',
      actor: { id: 'sess-neg', agentId: 'codex' },
      input: { target: 'input/bad-filter.png' },
    });
    assert.equal(badFilterRejected.ok, false);

    const noIendRejected = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-image',
      actionId: 'inspect',
      actor: { id: 'sess-neg', agentId: 'codex' },
      input: { target: 'input/no-iend.png' },
    });
    assert.equal(noIendRejected.ok, false);

    const adam7Rejected = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-image',
      actionId: 'inspect',
      actor: { id: 'sess-neg', agentId: 'codex' },
      input: { target: 'input/adam7.png' },
    });
    assert.equal(adam7Rejected.ok, false);

    const badMediaBoxRejected = await host.invoke({
      schemaVersion: 1,
      projectId,
      capabilityId: 'forge-pdf',
      actionId: 'inspect',
      actor: { id: 'sess-neg', agentId: 'codex' },
      input: { target: 'input/bad-mediabox.pdf' },
    });
    assert.equal(badMediaBoxRejected.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
