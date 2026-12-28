import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ArtifactError } from '../../packages/contracts/src/artifact.ts';
import { createArtifactRegistryHandler } from '../../apps/desktop/src/main/governance/artifact-registry-handler.ts';
import { ArtifactRegistryService } from '../../packages/core/src/artifact-registry-service.ts';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

test('E4-9: almacenamiento direccionado por SHA-256, deduplicación, borrado por conteo de referencias y detección de alteración', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e49-artifacts-'));
  try {
    const dataRoot = join(root, 'data');
    const workDir = join(root, 'work');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(workDir, { recursive: true });

    const service = new ArtifactRegistryService(dataRoot);
    const payloadA = Buffer.from('contenido-binario-de-artefacto-uno-2026', 'utf8');
    const hashA = sha256Hex(payloadA);
    const srcFile = join(workDir, 'reporte.txt');
    writeFileSync(srcFile, payloadA);

    const stored1 = await service.storeFromFile({
      filePath: srcFile,
      kind: 'report',
      mimeType: 'text/plain',
      projectId: 'proj-1',
      taskId: 'task-1',
      runId: 'run-1',
      sourceTag: 'qa-runner',
    });
    assert.equal(stored1.deduplicatedBlob, false);
    assert.equal(stored1.artifact.sha256, hashA);
    assert.equal(stored1.artifact.byteSize, payloadA.length);
    assert.equal(stored1.artifact.originalName, 'reporte.txt');
    assert.equal(stored1.artifact.blobRelativePath, `${hashA.slice(0, 2)}/${hashA}.blob`);
    assert.equal(existsSync(join(dataRoot, 'artifacts', 'blobs', hashA.slice(0, 2), `${hashA}.blob`)), true);

    // Segundo artefacto idéntico por bytes: deduplica blob manteniendo conteo de referencias = 2
    const stored2 = await service.storeFromBytes({
      bytes: payloadA,
      originalName: 'copia-reporte.txt',
      kind: 'document',
      projectId: 'proj-2',
      taskId: 'task-2',
    });
    assert.equal(stored2.deduplicatedBlob, true);
    assert.equal(stored2.artifact.sha256, hashA);
    assert.equal(stored2.artifact.blobRelativePath, stored1.artifact.blobRelativePath);

    // Re-almacenar mismo contenido cuando el blob en disco fue corrompido repara el blob (deduplicatedBlob = false)
    const blobAbsForHeal = join(service.blobsDir, stored1.artifact.blobRelativePath);
    writeFileSync(blobAbsForHeal, Buffer.from('corrupto-antes-de-dedup', 'utf8'));
    const stored3 = await service.storeFromBytes({
      bytes: payloadA,
      originalName: 'tercero.txt',
      kind: 'document',
      projectId: 'proj-3',
    });
    assert.equal(stored3.deduplicatedBlob, false);
    assert.deepEqual(await service.readArtifactBytes(stored3.artifact.id), payloadA);
    const del3 = await service.deleteArtifact(stored3.artifact.id);
    assert.equal(del3.removedBlob, false);
    assert.equal(del3.remainingBlobRefs, 2);

    const snap = await service.getSnapshot();
    assert.equal(snap.totalRecords, 2);
    assert.equal(snap.uniqueBlobs, 1);

    const filtered = await service.listArtifacts({ projectId: 'proj-2', kind: 'document' });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]!.id, stored2.artifact.id);

    const handle = createArtifactRegistryHandler(service, () => null);
    const extra = await service.storeFromBytes({
      bytes: Buffer.from('Sin asignar'), originalName: 'libre.txt', kind: 'document', metadata: { note: 'privado' },
    });
    assert.deepEqual(await handle('countByProject', { projectId: 'proj-2' }), { projectId: 'proj-2', count: 1 });
    assert.deepEqual(await handle('countByProject', { projectId: 'otro' }), { projectId: 'otro', count: 0 });
    const unassigned = await handle('listArtifacts', { projectId: null }) as { id: string }[];
    assert.deepEqual(unassigned.map(row => row.id), [extra.artifact.id]);
    await assert.rejects(handle('countByProject', { projectId: '' }));
    await assert.rejects(handle('listArtifacts', { projectId: ' ' }));
    await service.deleteArtifact(extra.artifact.id);

    // Lectura y verificación íntegra
    const verified1 = await service.verifyArtifact(stored1.artifact.id);
    assert.equal(verified1.valid, true);
    assert.equal(verified1.exists, true);
    assert.equal(verified1.actualSha256, hashA);
    assert.deepEqual(await service.readArtifactBytes(stored1.artifact.id), payloadA);

    // Eliminar primer registro NO borra el blob porque stored2 sigue apuntando al mismo hash
    const del1 = await service.deleteArtifact(stored1.artifact.id);
    assert.equal(del1.removedBlob, false);
    assert.equal(del1.remainingBlobRefs, 1);
    assert.deepEqual(await service.readArtifactBytes(stored2.artifact.id), payloadA);

    // Adulterar blob físico falla fail-closed en verifyArtifact y readArtifactBytes
    const blobAbs = join(service.blobsDir, stored2.artifact.blobRelativePath);
    writeFileSync(blobAbs, Buffer.from('contenido-corrupto', 'utf8'));
    const badVerify = await service.verifyArtifact(stored2.artifact.id);
    assert.equal(badVerify.valid, false);
    assert.equal(badVerify.exists, true);
    await assert.rejects(
      () => service.readArtifactBytes(stored2.artifact.id),
      err => err instanceof ArtifactError && err.code === 'integrity-mismatch',
    );

    // Eliminar último registro borra también el blob huérfano
    const del2 = await service.deleteArtifact(stored2.artifact.id);
    assert.equal(del2.removedBlob, true);
    assert.equal(del2.remainingBlobRefs, 0);
    assert.equal(existsSync(blobAbs), false);

    // Poda de blobs huérfanos conservando blobs referenciados y midiendo bytes recuperados
    const payloadAlive = Buffer.from('artefacto-activo-conservado', 'utf8');
    const kept = await service.storeFromBytes({
      bytes: payloadAlive,
      originalName: 'vivo.txt',
      kind: 'report',
    });
    const orphanContent = Buffer.from('huerfano-de-prueba', 'utf8');
    const orphanPath = join(service.blobsDir, 'ff', `${'f'.repeat(64)}.blob`);
    mkdirSync(join(service.blobsDir, 'ff'), { recursive: true });
    writeFileSync(orphanPath, orphanContent);
    const pruned = await service.pruneOrphanBlobs();
    assert.equal(pruned.scannedBlobs, 2);
    assert.equal(pruned.reclaimedBytes, orphanContent.length);
    assert.deepEqual(pruned.removedOrphanBlobs, [`ff/${'f'.repeat(64)}.blob`]);
    assert.equal(existsSync(orphanPath), false);
    assert.deepEqual(await service.readArtifactBytes(kept.artifact.id), payloadAlive);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E4-9 seguridad: rechaza rutas relativas/UNC/traversal, exceso de tamaño, symlinks/junctions y estado adulterado', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-e49-sec-'));
  const junctions: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    const outsideDir = join(root, 'outside');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    const outsideFile = join(outsideDir, 'secreto.bin');
    writeFileSync(outsideFile, 'dato', 'utf8');

    const boundedService = new ArtifactRegistryService(dataRoot, { maxArtifactBytes: 64 });

    await assert.rejects(
      () => boundedService.storeFromFile({ filePath: 'relativo/archivo.txt', kind: 'other' }),
      err => err instanceof ArtifactError && err.code === 'unsafe-path',
    );
    await assert.rejects(
      () => boundedService.storeFromFile({ filePath: '\\\\servidor\\compartido\\a.bin', kind: 'other' }),
      err => err instanceof ArtifactError && err.code === 'unsafe-path',
    );
    await assert.rejects(
      () => boundedService.storeFromFile({ filePath: `${outsideDir}\\..\\a.bin`, kind: 'other' }),
      err => err instanceof ArtifactError && err.code === 'unsafe-path',
    );
    await assert.rejects(
      () => boundedService.storeFromBytes({ bytes: Buffer.alloc(65, 1), originalName: 'big.bin', kind: 'binary' }),
      err => err instanceof ArtifactError && err.code === 'too-large',
    );
    const bigSrcFile = join(outsideDir, 'too-big.bin');
    writeFileSync(bigSrcFile, Buffer.alloc(65, 2));
    await assert.rejects(
      () => boundedService.storeFromFile({ filePath: bigSrcFile, kind: 'binary' }),
      err => err instanceof ArtifactError && err.code === 'too-large',
    );

    // Validación de metadatos opcionales en escritura antes de persistir
    await assert.rejects(
      () =>
        boundedService.storeFromBytes({
          bytes: Buffer.from('ok', 'utf8'),
          originalName: 'bad-meta.txt',
          kind: 'other',
          metadata: [] as unknown as Record<string, unknown>,
        }),
      err => err instanceof ArtifactError && err.code === 'invalid-input',
    );
    await assert.rejects(
      () =>
        boundedService.storeFromBytes({
          bytes: Buffer.from('ok', 'utf8'),
          originalName: 'bad-proj.txt',
          kind: 'other',
          projectId: 123 as unknown as string,
        }),
      err => err instanceof ArtifactError && err.code === 'invalid-input',
    );

    // readArtifactBytes aplica maxArtifactBytes aunque el blob haya crecido en disco
    const smallStored = await boundedService.storeFromBytes({
      bytes: Buffer.from('pequeno', 'utf8'),
      originalName: 'small.txt',
      kind: 'other',
    });
    const smallBlobAbs = join(boundedService.blobsDir, smallStored.artifact.blobRelativePath);
    writeFileSync(smallBlobAbs, Buffer.alloc(70, 9));
    await assert.rejects(
      () => boundedService.readArtifactBytes(smallStored.artifact.id),
      err => err instanceof ArtifactError && err.code === 'too-large',
    );
    await boundedService.deleteArtifact(smallStored.artifact.id);

    // Rechazo de hardlinks (nlink > 1) en origen, blob en lectura/verificación/borrado/poda y registry-v1.json
    const hardlinkSrc = join(outsideDir, 'hl-src.bin');
    const hardlinkAlias = join(outsideDir, 'hl-alias.bin');
    writeFileSync(hardlinkSrc, Buffer.from('hl-data', 'utf8'));
    linkSync(hardlinkSrc, hardlinkAlias);
    await assert.rejects(
      () => boundedService.storeFromFile({ filePath: hardlinkSrc, kind: 'binary' }),
      err => err instanceof ArtifactError && err.code === 'unsafe-path',
    );
    unlinkSync(hardlinkAlias);

    const hlRecord = await boundedService.storeFromBytes({
      bytes: Buffer.from('blob-unico', 'utf8'),
      originalName: 'unico.txt',
      kind: 'log',
    });
    const hlBlobAbs = join(boundedService.blobsDir, hlRecord.artifact.blobRelativePath);
    const hlExternal = join(outsideDir, 'blob-hardlink.bin');
    linkSync(hlBlobAbs, hlExternal);
    const hlVerify = await boundedService.verifyArtifact(hlRecord.artifact.id);
    assert.equal(hlVerify.valid, false);
    await assert.rejects(
      () => boundedService.readArtifactBytes(hlRecord.artifact.id),
      err => err instanceof ArtifactError && err.code === 'unsafe-path',
    );
    await assert.rejects(
      () => boundedService.deleteArtifact(hlRecord.artifact.id),
      err => err instanceof ArtifactError && err.code === 'unsafe-path',
    );
    unlinkSync(hlExternal);
    // Restaurar servicio limpio tras deleteArtifact que ya quitó el índice y dejó el blob huérfano
    const orphanHl = join(boundedService.blobsDir, 'ee', `${'e'.repeat(64)}.blob`);
    mkdirSync(join(boundedService.blobsDir, 'ee'), { recursive: true });
    writeFileSync(orphanHl, 'x', 'utf8');
    const orphanHlAlias = join(outsideDir, 'orphan-hl.bin');
    linkSync(orphanHl, orphanHlAlias);
    await assert.rejects(
      () => boundedService.pruneOrphanBlobs(),
      err => err instanceof ArtifactError && err.code === 'unsafe-path',
    );
    unlinkSync(orphanHlAlias);
    await boundedService.pruneOrphanBlobs();

    const linkedDir = join(root, 'linked-outside');
    if (createTestSymlink(t, outsideDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir')) {
      junctions.push(linkedDir);
      await assert.rejects(
        () => boundedService.storeFromFile({ filePath: join(linkedDir, 'secreto.bin'), kind: 'binary' }),
        err => err instanceof ArtifactError && err.code === 'unsafe-path',
      );
      const symlinkInsideBlobs = join(boundedService.blobsDir, 'symlink-shard');
      if (createTestSymlink(t, outsideDir, symlinkInsideBlobs, process.platform === 'win32' ? 'junction' : 'dir')) {
        junctions.push(symlinkInsideBlobs);
        await assert.rejects(
          () => boundedService.pruneOrphanBlobs(),
          err => err instanceof ArtifactError && err.code === 'unsafe-path',
        );
        rmdirSync(symlinkInsideBlobs);
      }
    }

    // Hardlink en registry-v1.json rechazado por loadState()
    const registryAlias = join(outsideDir, 'registry-alias.json');
    linkSync(boundedService.registryPath, registryAlias);
    await assert.rejects(
      () => boundedService.getSnapshot(),
      err => err instanceof ArtifactError && err.code === 'unsafe-path',
    );
    unlinkSync(registryAlias);

    // Casos fail-closed de registry-v1.json
    const badStates: unknown[] = [
      'no-es-json',
      { format: 'otro', version: 1, updatedAt: null, artifacts: [] },
      { format: 'arconte-artifact-registry', version: 2, updatedAt: null, artifacts: [] },
      {
        format: 'arconte-artifact-registry',
        version: 1,
        updatedAt: '2026-12-02T13:00:00.000Z',
        artifacts: [
          {
            id: 'art-bad',
            sha256: 'a'.repeat(64),
            byteSize: 10,
            mimeType: 'text/plain',
            kind: 'log',
            originalName: 'escape.txt',
            blobRelativePath: '../../escape.blob',
            projectId: null,
            taskId: null,
            runId: null,
            sourceTag: null,
            createdAt: '2026-12-02T13:00:00.000Z',
          },
        ],
      },
      {
        format: 'arconte-artifact-registry',
        version: 1,
        updatedAt: '2026-12-02T13:00:00.000Z',
        artifacts: [
          {
            id: 'art-misaligned',
            sha256: 'a'.repeat(64),
            byteSize: 10,
            mimeType: 'text/plain',
            kind: 'log',
            originalName: 'm.txt',
            blobRelativePath: `bb/${'b'.repeat(64)}.blob`,
            projectId: null,
            taskId: null,
            runId: null,
            sourceTag: null,
            createdAt: '2026-12-02T13:00:00.000Z',
          },
        ],
      },
      {
        format: 'arconte-artifact-registry',
        version: 1,
        updatedAt: '2026-12-02T13:00:00.000Z',
        artifacts: [
          {
            id: 'art-bad-hash',
            sha256: 'zzzz',
            byteSize: 10,
            mimeType: 'text/plain',
            kind: 'log',
            originalName: 'm.txt',
            blobRelativePath: `aa/${'a'.repeat(64)}.blob`,
            projectId: null,
            taskId: null,
            runId: null,
            sourceTag: null,
            createdAt: '2026-12-02T13:00:00.000Z',
          },
        ],
      },
      {
        format: 'arconte-artifact-registry',
        version: 1,
        updatedAt: '2026-12-02T13:00:00.000Z',
        artifacts: [
          {
            id: 'art-neg-size',
            sha256: 'a'.repeat(64),
            byteSize: -1,
            mimeType: 'text/plain',
            kind: 'log',
            originalName: 'm.txt',
            blobRelativePath: `aa/${'a'.repeat(64)}.blob`,
            projectId: null,
            taskId: null,
            runId: null,
            sourceTag: null,
            createdAt: '2026-12-02T13:00:00.000Z',
          },
        ],
      },
      {
        format: 'arconte-artifact-registry',
        version: 1,
        updatedAt: '2026-12-02T13:00:00.000Z',
        artifacts: [
          {
            id: 'art-bad-date',
            sha256: 'a'.repeat(64),
            byteSize: 1,
            mimeType: 'text/plain',
            kind: 'log',
            originalName: 'm.txt',
            blobRelativePath: `aa/${'a'.repeat(64)}.blob`,
            projectId: null,
            taskId: null,
            runId: null,
            sourceTag: null,
            createdAt: 'fecha-invalida',
          },
        ],
      },
      {
        format: 'arconte-artifact-registry',
        version: 1,
        updatedAt: '2026-12-02T13:00:00.000Z',
        artifacts: [
          {
            id: 'art-dup',
            sha256: 'a'.repeat(64),
            byteSize: 1,
            mimeType: 'text/plain',
            kind: 'log',
            originalName: 'a.txt',
            blobRelativePath: `aa/${'a'.repeat(64)}.blob`,
            projectId: null,
            taskId: null,
            runId: null,
            sourceTag: null,
            createdAt: '2026-12-02T13:00:00.000Z',
          },
          {
            id: 'art-dup',
            sha256: 'b'.repeat(64),
            byteSize: 1,
            mimeType: 'text/plain',
            kind: 'log',
            originalName: 'b.txt',
            blobRelativePath: `bb/${'b'.repeat(64)}.blob`,
            projectId: null,
            taskId: null,
            runId: null,
            sourceTag: null,
            createdAt: '2026-12-02T13:00:00.000Z',
          },
        ],
      },
    ];
    for (const bad of badStates) {
      writeFileSync(boundedService.registryPath, typeof bad === 'string' ? bad : JSON.stringify(bad), 'utf8');
      await assert.rejects(
        () => boundedService.getSnapshot(),
        err => err instanceof ArtifactError && err.code === 'incompatible-store',
      );
    }

    // Symlink/junction en ruta de registry-v1.json (reemplazando artifactsRoot) rechazado fail-closed
    const fakeArtifactsDir = join(outsideDir, 'fake-artifacts');
    mkdirSync(join(fakeArtifactsDir, 'blobs'), { recursive: true });
    writeFileSync(
      join(fakeArtifactsDir, 'registry-v1.json'),
      JSON.stringify({ format: 'arconte-artifact-registry', version: 1, updatedAt: null, artifacts: [] }),
      'utf8',
    );
    rmSync(boundedService.artifactsRoot, { recursive: true, force: true });
    if (createTestSymlink(t, fakeArtifactsDir, boundedService.artifactsRoot, process.platform === 'win32' ? 'junction' : 'dir')) {
      junctions.push(boundedService.artifactsRoot);
      await assert.rejects(
        () => boundedService.getSnapshot(),
        err => err instanceof ArtifactError && err.code === 'unsafe-path',
      );
    }
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        // ignore cleanup
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
