import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transformSync } from 'esbuild';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CapabilityManifestError } from '../../packages/contracts/src/capability.ts';
import type { StartForgeAcquisitionInput } from '../../packages/contracts/src/forge-acquisition.ts';
import { ForgeAcquisitionService } from '../../packages/core/src/forge-acquisition-service.ts';
import { computePackageFilesDigest, ForgeManifestRegistry } from '../../packages/core/src/forge-manifest-registry.ts';
import { createForgeAcquisitionHandler } from '../../apps/desktop/src/main/governance/forge-acquisition-handler.ts';
import { registerForgeAcquisition } from '../../apps/desktop/src/main/governance/forge-acquisition.ts';
import { desktopChannels } from '../../apps/desktop/src/desktop-api.ts';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeStartInput(overrides: Partial<StartForgeAcquisitionInput> = {}): StartForgeAcquisitionInput {
  return {
    capabilityId: 'csv-helper',
    version: '1.0.0',
    name: 'CSV Helper',
    goal: 'Validar CSV locales',
    examples: ['ventas.csv'],
    acceptanceCriteria: [
      { id: 'crit-smoke', title: 'Ejecuta resumen', mandatory: true, verificationMethod: 'smoke-test' },
    ],
    source: {
      sourceKind: 'built-in-forge',
      location: 'forja://internal/csv-helper',
      commitOrHash: 'abcdef0123456789abcdef0123456789abcdef01',
      authors: ['Equipo FORJA'],
      licensing: {
        spdxExpression: 'MIT',
        notices: ['MIT License'],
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
          description: 'Resume CSV',
          inputSchema: { type: 'object' },
          outputSchema: { type: 'object' },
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
        associatedDocuments: [],
        injectsIntoPrivilegedRenderer: false,
      },
      lifecycle: {
        migrations: [],
        disableStrategy: 'Deshabilitar capacidad',
        rollbackStrategy: 'Revertir versión',
        previousSafeVersion: null,
      },
    },
    ...overrides,
  };
}

function withEnv(fn: (ctx: { dataRoot: string; registry: ForgeManifestRegistry }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'forge-acq-ipc-'));
  const dataRoot = join(root, 'data');
  mkdirSync(dataRoot, { recursive: true });
  const registry = new ForgeManifestRegistry(dataRoot);
  return fn({ dataRoot, registry }).finally(() => rmSync(root, { recursive: true, force: true }));
}

test('assertSender bloquea el canal antes de tocar ForgeAcquisitionService', async () => withEnv(async ({ dataRoot }) => {
  const real = new ForgeAcquisitionService(dataRoot);
  let touched = false;
  const guarded = new Proxy(real, {
    get(target, prop, receiver) {
      touched = true;
      return Reflect.get(target, prop, receiver);
    },
  });
  let channel = '';
  let listener: (...args: any[]) => Promise<unknown> = async () => {};
  registerForgeAcquisition(
    () => { throw new Error('sender rechazado'); },
    guarded,
    { handle: ((name: string, fn: typeof listener) => { channel = name; listener = fn; }) as any },
  );
  assert.equal(channel, desktopChannels.forgeAcquisition);
  await assert.rejects(() => listener({}, 'getSnapshot'), /sender rechazado/);
  assert.equal(touched, false);
}));

test('rechaza métodos, claves prohibidas, prototipos, formatos inválidos, campos extra y elevación', async () => withEnv(async ({ dataRoot }) => {
  const service = new ForgeAcquisitionService(dataRoot);
  const handle = createForgeAcquisitionHandler(service);

  await assert.rejects(() => handle('unknownMethod'), /Operación desconocida/);
  await assert.rejects(() => handle('getSnapshot', { extra: 1 }), /Parámetros inválidos/);

  for (const key of ['projectRoot', 'rootDir', 'filePath', 'statePath', 'baseDir', 'workspaceDir', 'sourceDir', 'sourceFiles', '__proto__', 'constructor', 'prototype']) {
    const rootPayload = key === '__proto__' ? JSON.parse('{"__proto__":{"polluted":true}}') : { [key]: 'x' };
    const nestedArray = key === '__proto__' ? JSON.parse('{"nested":[{"__proto__":{"polluted":true}}]}') : { nested: [{ [key]: 'x' }] };
    for (const payload of [rootPayload, nestedArray]) {
      await assert.rejects(() => handle('startAcquisition', payload), /Campo IPC prohibido/);
    }
  }

  class NonPlain { capabilityId = 'x'; }
  for (const payload of [new NonPlain(), { source: { licensing: new Map() } }]) {
    await assert.rejects(() => handle('startAcquisition', payload), /Campo IPC prohibido/);
  }

  await assert.rejects(() => handle('startAcquisition', makeStartInput({ capabilityId: 'Bad ID!' })), /identificador debe iniciar con letra minúscula/i);
  await assert.rejects(() => handle('startAcquisition', makeStartInput({ version: 'not-semver' })), /semver válido/i);

  const subobjectMutations: Array<() => unknown> = [
    () => ({ ...makeStartInput(), extraField: true }),
    () => { const x = makeStartInput(); (x.acceptanceCriteria[0] as unknown as Record<string, unknown>).extra = 1; return x; },
    () => { const x = makeStartInput(); (x.source as unknown as Record<string, unknown>).extra = 1; return x; },
    () => { const x = makeStartInput(); (x.source.licensing as unknown as Record<string, unknown>).extra = 1; return x; },
    () => { const x = makeStartInput(); x.source.licensing.dependencies = [{ name: 'd', version: '1.0.0', license: 'MIT', extra: 1 } as any]; return x; },
    () => { const x = makeStartInput(); (x.source.runtime as unknown as Record<string, unknown>).extra = 1; return x; },
    () => { const x = makeStartInput(); (x.source.actions[0] as unknown as Record<string, unknown>).extra = 1; return x; },
    () => { const x = makeStartInput(); (x.source.permissions as unknown as Record<string, unknown>).extra = 1; return x; },
    () => { const x = makeStartInput(); (x.source.uiExtensions as unknown as Record<string, unknown>).extra = 1; return x; },
    () => { const x = makeStartInput(); (x.source.lifecycle as unknown as Record<string, unknown>).extra = 1; return x; },
  ];
  for (const build of subobjectMutations) {
    await assert.rejects(() => handle('startAcquisition', build()), /Parámetros inválidos/);
  }

  const privEsc = makeStartInput();
  (privEsc.source.permissions as unknown as Record<string, unknown>).allowPrivilegeEscalation = true;
  await assert.rejects(() => handle('startAcquisition', privEsc), /no pueden elevar privilegios/);

  const powerCtrl = makeStartInput();
  (powerCtrl.source.permissions as unknown as Record<string, unknown>).allowPowerControl = true;
  await assert.rejects(() => handle('startAcquisition', powerCtrl), /no pueden elevar privilegios/);

  const privUi = makeStartInput();
  (privUi.source.uiExtensions as unknown as Record<string, unknown>).injectsIntoPrivilegedRenderer = true;
  await assert.rejects(() => handle('startAcquisition', privUi), /renderer privilegiado/);
}));

test('bloquea licencias, propone versión verificada, reutiliza duplicados y oculta sourceDir/sourceFiles', async () => withEnv(async ({ dataRoot, registry }) => {
  const secretSourceDir = join(dataRoot, 'local-seed');
  mkdirSync(secretSourceDir, { recursive: true });
  writeFileSync(join(secretSourceDir, 'index.mjs'), 'export function run() { return 1; }\n', 'utf8');

  const service = new ForgeAcquisitionService(dataRoot, {
    registry,
    prototypeRunner: ({ workspaceDir }) => {
      writeFileSync(join(workspaceDir, 'index.mjs'), 'export function run() { return 1; }\n', 'utf8');
      return { packageFiles: ['index.mjs'] };
    },
    qaRunner: ({ workspaceDir }) => {
      const reportPath = join(workspaceDir, 'qa-ok.txt');
      return {
        runId: 'qa-run-e64-1',
        evidence: [
          {
            schemaVersion: 1,
            id: 'ev-1',
            planId: 'plan-1',
            caseId: 'case-1',
            snapshot: '1.0.0',
            criterionId: 'crit-smoke',
            runId: 'qa-run-e64-1',
            outcome: 'passed',
            command: 'node --test smoke.test.mjs',
            outputExcerpt: 'ok',
            artifactIds: ['art-1'],
            artifactSha256s: { 'art-1': sha256(reportPath) },
            recordedAt: '2026-12-03T12:00:00.000Z',
            satisfiesCriterion: true,
          },
        ],
      };
    },
  });

  // Registro previo creado desde core con sourceDir/sourceFiles en disco no debe filtrarse por getSnapshot().
  const seeded = makeStartInput({ capabilityId: 'core-seeded' });
  seeded.source.sourceDir = secretSourceDir;
  seeded.source.sourceFiles = ['index.mjs'];
  await service.startAcquisition(seeded);

  const handle = createForgeAcquisitionHandler(service);

  const agplInput = makeStartInput({
    capabilityId: 'blocked-agpl',
    source: {
      ...makeStartInput().source,
      licensing: {
        spdxExpression: 'AGPL-3.0-only',
        notices: [],
        attributionPreserved: false,
        dependencies: [],
        compatibilityResolved: false,
      },
    },
  });
  const blocked = await handle('startAcquisition', agplInput) as any;
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.workspaceDir, null);

  const proposed = await handle('startAcquisition', makeStartInput()) as any;
  assert.equal(proposed.status, 'proposed');
  assert.equal(proposed.workspaceDir, `acquisitions/${proposed.id}/workspace`);
  assert.equal(proposed.proposal.releaseStatus, 'verified');
  assert.equal(
    proposed.proposal.digests.packageSha256,
    computePackageFilesDigest(join(dataRoot, 'forge', 'acquisitions', proposed.id, 'workspace'), ['index.mjs']).packageSha256,
  );

  const reused = await handle('startAcquisition', makeStartInput()) as any;
  assert.equal(reused.status, 'reused');
  assert.equal(reused.duplicateCheck.found, true);

  const snap = await handle('getSnapshot') as any;
  assert.equal(snap.statePath, 'acquisitions-v1.json');
  assert.equal(snap.acquisitions.length, 4);
  for (const item of snap.acquisitions) {
    assert.equal('sourceDir' in item.request.source, false);
    assert.equal('sourceFiles' in item.request.source, false);
    if (item.workspaceDir !== null) {
      assert.equal(item.workspaceDir, `acquisitions/${item.id}/workspace`);
    }
  }
}));

test('serializa operaciones, redacta rutas Windows/POSIX en record.error y CapabilityManifestError y recupera la cola', async () => withEnv(async ({ dataRoot }) => {
  const service = new ForgeAcquisitionService(dataRoot);
  const order: string[] = [];
  const origGet = service.getSnapshot.bind(service);
  let step = 0;
  let releaseFirst!: () => void;
  const gate = new Promise<void>(resolve => { releaseFirst = resolve; });

  service.getSnapshot = async () => {
    order.push(`start:${step}`);
    if (step === 0) {
      step = 1;
      await gate;
      throw new CapabilityManifestError(
        'unsafe-path',
        'forja://internal/csv-helper; error en "C:\\Program Files\\ARCONTE\\state.json", C:/Users/Secreto/a.json, \\\\srv\\share\\b.json, /Volumes/Disk/c.json, /root/d.json',
      );
    }
    if (step === 1) {
      step = 2;
      throw new TypeError('Fallo interno en /var/log/arconte.log');
    }
    const snap = await origGet();
    order.push('end:ok');
    return snap;
  };
  service.startAcquisition = async req => ({
    id: '00000000-0000-4000-8000-000000000001',
    status: 'blocked',
    request: req,
    duplicateCheck: { found: false, version: null, status: null },
    strategy: null,
    strategyJustification: null,
    licenseEvaluation: null,
    workspaceDir: null,
    qaEvidence: [],
    proposal: null,
    error: 'forja://internal/csv-helper; fallo en C:/Program Files/ARCONTE/work.mjs, /Volumes/Ext/bin.mjs',
    createdAt: '2026-12-03T12:00:00.000Z',
    updatedAt: '2026-12-03T12:00:00.000Z',
  });

  const handle = createForgeAcquisitionHandler(service);
  const p1 = handle('getSnapshot');
  const p2 = handle('getSnapshot');
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(order, ['start:0']);
  releaseFirst();
  const p3 = handle('getSnapshot');
  const [r1, r2, r3] = await Promise.allSettled([p1, p2, p3]);
  assert.equal(r1.status, 'rejected');
  assert.ok(r1.reason instanceof CapabilityManifestError);
  assert.doesNotMatch(r1.reason.message, /Program Files|Users|Secreto|Volumes|root|srv/);
  assert.match(r1.reason.message, /forja:\/\/internal\/csv-helper/);
  assert.equal(r2.status, 'rejected');
  assert.equal(r2.reason.message, 'No se pudo completar la operación de adquisición.');
  assert.equal(r3.status, 'fulfilled');
  assert.equal((r3.value as any).statePath, 'acquisitions-v1.json');
  assert.deepEqual(order, ['start:0', 'start:1', 'start:2', 'end:ok']);

  const blockedRec = await handle('startAcquisition', makeStartInput()) as any;
  assert.doesNotMatch(blockedRec.error, /Program Files|Volumes/);
  assert.match(blockedRec.error, /forja:\/\/internal\/csv-helper/);
}));

test('ForgeAcquisitionSection renderiza estado E6-4 sin forms anidados ni sourceDir y maneja bloqueos', () => {
  const rendererDir = new URL('../../apps/desktop/src/renderer/', import.meta.url);
  const sectionPath = new URL('studios/forge/ForgeAcquisitionSection.tsx', rendererDir);
  const sectionSrc = readFileSync(sectionPath, 'utf8');
  assert.doesNotMatch(sectionSrc, /<form\b|sourceDir|sourceFiles/);
  assert.match(sectionSrc, /useLiveAnnounce/);
  assert.match(sectionSrc, /status-banner is-notice/);
  assert.match(sectionSrc, /record\.status === 'blocked' \|\| record\.status === 'qa-blocked'/);
  assert.match(sectionSrc, /setError\(/);

  const extSrc = readFileSync(new URL('forge-external-panel.tsx', rendererDir), 'utf8');
  assert.match(extSrc, /<ForgeAcquisitionSection active=\{active\} projectId=\{projectId\} renderChat=\{renderChat\} prepareAdapter=\{prepareAdapter\} preparing=\{preparing\} \/>/);
  assert.match(sectionSrc, /!snapshot\?\.runnersAvailable/);

  const { code } = transformSync(sectionSrc, { loader: 'tsx', format: 'cjs', jsx: 'automatic' });
  type ChatProps = { fields: Record<string, string>; apply: (changes: Record<string, string>) => void };
  const mod = { exports: {} as Record<string, ComponentType<{ active: boolean; renderChat?: (props: ChatProps) => string }>> };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, createRequire(sectionPath));
  const html = renderToStaticMarkup(createElement(mod.exports.ForgeAcquisitionSection!, {
    active: true,
    renderChat: ({ fields, apply }: ChatProps) => {
      assert.deepEqual(Object.keys(fields), ['Nombre de la herramienta', 'Objetivo', 'Ejemplo de uso', 'Resultado esperado', 'Método de verificación']);
      assert.throws(() => apply({ 'Licencia de origen': 'MIT' }), /solo descripciones/);
      assert.throws(() => apply({ Objetivo: 'C:\\privado\\datos' }), /sin rutas/);
      assert.throws(() => apply({ Objetivo: 'a'.repeat(601) }), /600 caracteres/);
      return 'Chat de FORJA';
    },
  }));
  assert.match(html, /Chat de FORJA/);
  assert.match(html, /data-testid="forge-acquisition-section"/);
  assert.match(html, /Adquisición de capacidades<\/summary>/);
  assert.match(html, /Compatibilidad de licencia verificada/);
  assert.doesNotMatch(html, /<form\b/);
});
