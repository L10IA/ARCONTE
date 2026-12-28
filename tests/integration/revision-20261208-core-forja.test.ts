import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { StartForgeAcquisitionInput } from '../../packages/contracts/src/forge-acquisition.ts';
import { ForgeAcquisitionService } from '../../packages/core/src/forge-acquisition-service.ts';
import {
  ForgeFfmpegError,
  verifyFfmpegLgplBinary,
  verifyFfmpegLgplVersionOutput,
  type ForgeFfmpegExec,
} from '../../packages/core/src/forge-ffmpeg-service.ts';

function makeDataRoot(t: TestContext): string {
  const sysTmp = resolve(tmpdir());
  const base = mkdtempSync(join(sysTmp, 'arconte-rev1208-forja-'));
  t.after(() => {
    assert.equal(dirname(resolve(base)), sysTmp);
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dataRoot = join(base, 'data');
  mkdirSync(dataRoot, { recursive: true });
  return dataRoot;
}

function makeRequest(): StartForgeAcquisitionInput {
  return {
    capabilityId: 'csv-helper',
    version: '1.0.0',
    name: 'CSV Helper',
    goal: 'Validar y resumir archivos CSV locales.',
    examples: ['Resumir columnas de ventas.csv'],
    acceptanceCriteria: [
      { id: 'crit-smoke', title: 'Ejecuta resumen sin errores', mandatory: true, verificationMethod: 'node-integration-check' },
    ],
    source: {
      sourceKind: 'built-in-forge',
      location: 'forja://internal/csv-helper',
      commitOrHash: 'abcdef0123456789abcdef0123456789abcdef01',
      authors: ['Equipo FORJA'],
      licensing: {
        spdxExpression: 'MIT',
        notices: ['Copyright (c) 2026 ARCONTE'],
        attributionPreserved: true,
        dependencies: [],
        compatibilityResolved: true,
      },
      runtime: {
        entrypoint: 'index.mjs',
        engine: 'node',
        platforms: ['win32-x64'],
        runtimeVersionRange: '>=24.0.0',
        compatibleDependencies: { node: '24' },
      },
      actions: [
        {
          id: 'inspect',
          description: 'Procesa tabla local de entrada.',
          inputSchema: { type: 'object', required: ['rows'] },
          outputSchema: { type: 'object', required: ['summary'] },
          effects: ['read-project-files'],
        },
      ],
      permissions: {
        files: ['data/*.csv'],
        processes: [],
        network: [],
        accounts: [],
        allowPrivilegeEscalation: false,
        allowPowerControl: false,
      },
      uiExtensions: {
        extensionPoints: ['document-action'],
        associatedDocuments: ['README.md'],
        injectsIntoPrivilegedRenderer: false,
      },
      lifecycle: {
        migrations: [],
        disableStrategy: 'Deshabilitar acción y limpiar permisos.',
        rollbackStrategy: 'Revertir a versión anterior validada.',
        previousSafeVersion: null,
      },
    },
  };
}

test('revisión 20261208 · sin ejecutores, startAcquisition falla antes de guardar el registro o crear el workspace', async t => {
  const dataRoot = makeDataRoot(t);
  const service = new ForgeAcquisitionService(dataRoot);

  await assert.rejects(() => service.startAcquisition(makeRequest()), /Falta prototypeRunner\./);
  await assert.rejects(() => service.startAcquisition(makeRequest()), /Falta prototypeRunner\./);

  assert.equal(existsSync(service.statePath), false, 'no debe persistir el estado de adquisiciones');
  assert.equal(existsSync(service.acquisitionsDir), false, 'no debe crear la carpeta de adquisiciones ni workspaces');
  assert.deepEqual((await service.getSnapshot()).acquisitions, []);
});

test('revisión 20261208 · sin qaRunner, startAcquisition falla sin ejecutar el prototipo ni dejar rastro', async t => {
  const dataRoot = makeDataRoot(t);
  let prototypeCalls = 0;
  const service = new ForgeAcquisitionService(dataRoot, {
    prototypeRunner: () => {
      prototypeCalls += 1;
      return { packageFiles: ['index.mjs'] };
    },
  });

  await assert.rejects(() => service.startAcquisition(makeRequest()), /Falta qaRunner\./);
  assert.equal(prototypeCalls, 0);
  assert.equal(existsSync(service.statePath), false);
  assert.equal(existsSync(service.acquisitionsDir), false);
});

test('revisión 20261208 · la validación de la solicitud sigue yendo antes que la comprobación de ejecutores', async t => {
  const dataRoot = makeDataRoot(t);
  const service = new ForgeAcquisitionService(dataRoot);
  const invalid = makeRequest();
  invalid.acceptanceCriteria = [];
  await assert.rejects(
    () => service.startAcquisition(invalid),
    (error: unknown) => error instanceof Error && !/Falta prototypeRunner/.test(error.message),
  );
});

function hasCode(code: string) {
  return (error: unknown) => error instanceof ForgeFfmpegError && error.code === code;
}

test('revisión 20261208 · el veredicto LGPL exige una línea «configuration:» en la salida de versión', () => {
  const denied: readonly string[] = [
    'ffmpeg version 7.1',
    'ffmpeg version 7.1 Copyright (c) 2000-2024 the FFmpeg developers\nbuilt with gcc 14\nlibavutil 59. 39.100',
    'ffmpeg version 7.1\nnota: sin configuration: en su propia línea',
    'ffmpeg version 7.1\nconfiguration: --enable-gpl --enable-libx264',
    'ffmpeg version 7.1\nconfiguration: --enable-nonfree',
    'configuration: --disable-gpl',
  ];
  for (const output of denied) {
    assert.throws(() => verifyFfmpegLgplVersionOutput(output), hasCode('license-denied'), output);
  }
  const accepted: readonly string[] = [
    'ffmpeg version 7.1\nconfiguration: --enable-libvpx --disable-gpl\n',
    'ffmpeg version n7.1-lgpl Copyright (c) 2000-2024 the FFmpeg developers\r\nbuilt with gcc 14\r\nconfiguration: --enable-version3 --enable-libvpx\r\nlibavutil 59. 39.100\r\n',
    'ffmpeg version 7.1\n  configuration:\n',
  ];
  for (const output of accepted) {
    assert.equal(verifyFfmpegLgplVersionOutput(output).license, 'LGPL', output);
  }
});

test('revisión 20261208 · FFmpeg se ejecuta con un entorno mínimo y no hereda el del proceso principal', async t => {
  const marker = 'ARCONTE_REV1208_SECRETO_SINTETICO';
  process.env[marker] = 'valor-que-no-debe-heredarse';
  t.after(() => {
    delete process.env[marker];
  });

  let seenEnv: NodeJS.ProcessEnv | undefined;
  const exec: ForgeFfmpegExec = (_file, _args, options, callback) => {
    seenEnv = options.env;
    callback(null, 'ffmpeg version 7.1\nconfiguration: --enable-libvpx\n', '');
  };
  await verifyFfmpegLgplBinary('ffmpeg', exec);

  assert.ok(seenEnv, 'el ejecutor debe recibir un entorno explícito');
  const allowed = new Set(['SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']);
  for (const key of Object.keys(seenEnv)) {
    assert.ok(allowed.has(key.toUpperCase()), `variable no permitida en el entorno de FFmpeg: ${key}`);
  }
  assert.equal(Object.keys(seenEnv).some(key => key.toUpperCase() === marker), false);
  assert.equal(Object.keys(seenEnv).some(key => key.toUpperCase() === 'PATH'), false);
  if (process.platform === 'win32' && process.env.SystemRoot) {
    assert.ok(
      Object.entries(seenEnv).some(([key, value]) => key.toUpperCase() === 'SYSTEMROOT' && value === process.env.SystemRoot),
      'Windows necesita SystemRoot para arrancar el proceso',
    );
  }
});
