import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { IpcMain } from 'electron';
import { AuthorizedSavingsError } from '../../packages/contracts/src/authorized-savings.ts';
import { DiagnosticsPortableError } from '../../packages/contracts/src/diagnostics-portable.ts';
import { ForgeVerifierError } from '../../packages/contracts/src/forge-verifier.ts';
import { PowerE9Error } from '../../packages/contracts/src/power-e9.ts';
import { ProjectEditorError } from '../../packages/contracts/src/project-editor.ts';
import { ResearchExperimentError } from '../../packages/contracts/src/research-experiment.ts';
import { SupportBundleError } from '../../packages/contracts/src/support-bundle.ts';
import { ArtifactRegistryService } from '../../packages/core/src/artifact-registry-service.ts';
import { AuthorizedSavingsService } from '../../packages/core/src/authorized-savings-service.ts';
import { CoordinatedReleaseService } from '../../packages/core/src/coordinated-release-service.ts';
import { DiagnosticsPortableService } from '../../packages/core/src/diagnostics-portable-service.ts';
import { ForgeAcquisitionService } from '../../packages/core/src/forge-acquisition-service.ts';
import { ForgeActivationGateService } from '../../packages/core/src/forge-independent-verifier.ts';
import { ForgeManifestRegistry } from '../../packages/core/src/forge-manifest-registry.ts';
import { ForgeSuggestionsService } from '../../packages/core/src/forge-suggestions-service.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';
import { PolicyBrokerService } from '../../packages/core/src/policy-broker-service.ts';
import { PowerAndAlertsService } from '../../packages/core/src/power-service.ts';
import { ProjectEditorService } from '../../packages/core/src/project-editor-service.ts';
import { QaEvaluationService } from '../../packages/core/src/qa-evaluation-service.ts';
import { ResearchExperimentService } from '../../packages/core/src/research-experiment-service.ts';
import { SideChatService } from '../../packages/core/src/side-chat-service.ts';
import { SupportBundleService } from '../../packages/core/src/support-bundle-service.ts';
import { createArtifactRegistryHandler } from '../../apps/desktop/src/main/governance/artifact-registry-handler.ts';
import { createAuthorizedSavingsHandler } from '../../apps/desktop/src/main/governance/authorized-savings-handler.ts';
import { createCoordinatedReleaseHandler } from '../../apps/desktop/src/main/governance/coordinated-release-handler.ts';
import { createDiagnosticsPortableHandler } from '../../apps/desktop/src/main/governance/diagnostics-portable-handler.ts';
import { createForgeAcquisitionHandler } from '../../apps/desktop/src/main/governance/forge-acquisition-handler.ts';
import { createForgeSuggestionsHandler } from '../../apps/desktop/src/main/governance/forge-suggestions-handler.ts';
import { createForgeVerifierHandler } from '../../apps/desktop/src/main/governance/forge-verifier-handler.ts';
import { createLienzoHandler } from '../../apps/desktop/src/main/governance/lienzo-handler.ts';
import { registerPolicy } from '../../apps/desktop/src/main/governance/policy.ts';
import { createPowerIpcHandler } from '../../apps/desktop/src/main/governance/power-handler.ts';
import { createProjectEditorHandler } from '../../apps/desktop/src/main/governance/project-editor-handler.ts';
import { createQaEvaluationHandler } from '../../apps/desktop/src/main/governance/qa-evaluation-handler.ts';
import { createResearchExperimentHandler } from '../../apps/desktop/src/main/governance/research-experiment-handler.ts';
import { createSideChatHandler } from '../../apps/desktop/src/main/governance/side-chat-handler.ts';
import { createSupportBundleHandler } from '../../apps/desktop/src/main/governance/support-bundle-handler.ts';
import { validateGenerateApiImageIpcInput } from '../../apps/desktop/src/main/governance/visual-studio-validation.ts';

const repoRoot = resolve(import.meta.dirname, '../..');

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function sliceHandlerBodyStart(src: string, handleIndex: number): string {
  const slice = src.slice(handleIndex, Math.min(src.length, handleIndex + 400));
  const arrowBrace = /=>\s*\{/.exec(slice);
  assert.ok(arrowBrace, `handler IPC sin bloque '{' verificable cerca de índice ${handleIndex}`);
  const afterBrace = slice.slice(arrowBrace.index + arrowBrace[0].length);
  return afterBrace.replace(/^(?:\s|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)+/, '');
}

test('X-12 estático: todos los módulos IPC de governance y main validan remitente y no existe shell genérico ni ventanas inseguras', () => {
  const mainDir = join(repoRoot, 'apps/desktop/src/main');
  const mainFiles = walkTsFiles(mainDir);
  let govHandles = 0, nonGovHandles = 0;
  for (const fullPath of mainFiles) {
    const src = readFileSync(fullPath, 'utf8');
    const governance = fullPath.includes(join('main', 'governance'));
    // Both forms register a callable IPC. Every guarded registration must pass its sender validator.
    for (const match of src.matchAll(/\bhandleDesktopIpc\(\s*(?:ipcMain|ipc)\s*,/g)) {
      const registration = src.slice(match.index + match[0].length);
      const screen = fullPath.endsWith('screen-control.ts');
      const expected = screen ? /^\s*desktopChannels\.screenControl,\s*assertScreenSender\s*,/ :
        governance ? /^\s*\w+(?:\.\w+)*,\s*assertSender\s*,/ :
        /^\s*\w+(?:\.\w+)*,\s*(?:assertSender|assertLocalSender|options\.assertSender)\s*,/;
      assert.match(registration, expected, fullPath + ' debe registrar una guarda del remitente');
      if (screen) {
        assert.match(src, /if\s*\(!isBarSender\(event\)\)\s*assertMainSender\(event\)/);
        assert.match(src, /event\.sender === bar\.webContents &&\s*event\.senderFrame === bar\.webContents\.mainFrame && event\.senderFrame\?\.url === barUrl/);
      }
      if (governance) govHandles++; else nonGovHandles++;
    }
    for (const match of src.matchAll(/\b(?:ipcMain|ipc)\.handle\s*\(/g)) {
      const body = sliceHandlerBodyStart(src, match.index);
      assert.match(body, /^(?:assertSender|assertLocalSender|options\.assertSender)\s*\(\s*event\s*\)\s*;/,
        fullPath + ' debe validar el remitente antes de operar en IPC');
      if (governance) govHandles++; else nonGovHandles++;
    }
  }
  assert.ok(govHandles >= 26, 'se esperaban al menos 26 registros IPC protegidos en governance');
  assert.ok(nonGovHandles >= 11, 'se esperaban al menos 11 registros IPC protegidos en main');

  // Cero canales de shell/exec genérico en desktop-api (.ts y carpeta) y preload (.ts y carpeta)
  const boundaryFiles = [
    join(repoRoot, 'apps/desktop/src/desktop-api.ts'),
    ...walkTsFiles(join(repoRoot, 'apps/desktop/src/desktop-api')),
    join(repoRoot, 'apps/desktop/src/main/preload.ts'),
    ...walkTsFiles(join(repoRoot, 'apps/desktop/src/main/preload')),
  ];
  for (const filePath of boundaryFiles) {
    assert.equal(existsSync(filePath), true, `archivo de frontera esperado inexistente: ${filePath}`);
    const src = readFileSync(filePath, 'utf8');
    assert.doesNotMatch(src, /runShell|execCommand|spawnArbitrary|arconte:shell/i, `${filePath} no debe exponer shell genérico`);
  }

  // Toda BrowserWindow en apps/desktop/src/main/** (recursivo) exige contextIsolation: true, nodeIntegration: false y sandbox: true
  let windowCount = 0;
  for (const fullPath of mainFiles) {
    const src = readFileSync(fullPath, 'utf8');
    let idx = src.indexOf('new BrowserWindow(');
    while (idx >= 0) {
      windowCount++;
      const snippet = src.slice(idx, Math.min(src.length, idx + 1200));
      assert.match(snippet, /contextIsolation:\s*true/, `${fullPath} BrowserWindow sin contextIsolation: true`);
      assert.match(snippet, /nodeIntegration:\s*false/, `${fullPath} BrowserWindow sin nodeIntegration: false`);
      assert.match(snippet, /sandbox:\s*true/, `${fullPath} BrowserWindow sin sandbox: true`);
      idx = src.indexOf('new BrowserWindow(', idx + 18);
    }
  }
  assert.ok(windowCount >= 6, `se esperaban >= 6 BrowserWindow revisadas, encontradas ${windowCount}`);
});

test('X-12 runtime: batería de handlers endurecidos rechaza métodos desconocidos, __proto__, prototipos no planos, getters sin invocarlos, enmascara statePath y redacta rutas', async () => {
  const root = mkdtempSync(join(tmpdir(), 'x12-boundary-'));
  try {
    const dataRoot = join(root, 'data');
    const projectRoot = join(root, 'project');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });

    const resolveProject = (id: string) => (id === 'p1' ? projectRoot : null);

    let policyListener: Parameters<IpcMain['handle']>[1] | undefined;
    const policyService = new PolicyBrokerService(dataRoot);
    registerPolicy(
      () => {},
      policyService,
      { handle: (_ch, cb) => { policyListener = cb; } },
    );
    assert.ok(policyListener);

    const handlers: Array<{
      name: string;
      probeMethod: string;
      call: (method: unknown, input?: unknown) => Promise<unknown>;
      expectedStatePath?: string;
      expectedRegistryPath?: string;
      snapshotMethod?: string;
      makeRedactionProbe?: () => Promise<void>;
    }> = [
      {
        name: 'authorizedSavings',
        probeMethod: 'getSnapshot',
        call: createAuthorizedSavingsHandler(new AuthorizedSavingsService(dataRoot), () => ['p1']),
        expectedStatePath: 'authorized-savings-v1.json',
        makeRedactionProbe: async () => {
          const svc = new AuthorizedSavingsService(dataRoot);
          svc.getSnapshot = async () => {
            throw new AuthorizedSavingsError('unsafe-state', 'Fallo C:\\Users\\secreto-x12\\a.json y /home/secreto-x12/b.json');
          };
          const h = createAuthorizedSavingsHandler(svc, () => ['p1']);
          await assert.rejects(
            () => h('getSnapshot'),
            (err: unknown) => err instanceof AuthorizedSavingsError && err.code === 'unsafe-state' && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'forgeAcquisition',
        probeMethod: 'getSnapshot',
        call: createForgeAcquisitionHandler(new ForgeAcquisitionService(dataRoot)),
        expectedStatePath: 'acquisitions-v1.json',
      },
      {
        name: 'forgeVerifier',
        probeMethod: 'recordAttestation',
        call: createForgeVerifierHandler(new ForgeActivationGateService(dataRoot), {
          acquisition: new ForgeAcquisitionService(dataRoot),
          registry: new ForgeManifestRegistry(dataRoot),
        }),
        expectedStatePath: 'activation-gate-v1.json',
        makeRedactionProbe: async () => {
          const gate = new ForgeActivationGateService(dataRoot);
          gate.getSnapshot = async () => {
            throw new ForgeVerifierError('unsafe-path', 'Fallo C:\\Users\\secreto-x12\\gate.json y /tmp/secreto-x12/x');
          };
          const h = createForgeVerifierHandler(gate, {
            acquisition: new ForgeAcquisitionService(dataRoot),
            registry: new ForgeManifestRegistry(dataRoot),
          });
          await assert.rejects(
            () => h('getSnapshot'),
            (err: unknown) => err instanceof ForgeVerifierError && err.code === 'unsafe-path' && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'researchExperiment',
        probeMethod: 'getSnapshot',
        call: createResearchExperimentHandler(new ResearchExperimentService(dataRoot), () => ['p1']),
        expectedStatePath: 'research-experiments-v1.json',
        makeRedactionProbe: async () => {
          const svc = new ResearchExperimentService(dataRoot);
          svc.getSnapshot = async () => {
            throw new ResearchExperimentError('invalid-input', 'Error en C:\\Users\\secreto-x12\\exp.json');
          };
          const h = createResearchExperimentHandler(svc, () => ['p1']);
          await assert.rejects(
            () => h('getSnapshot'),
            (err: unknown) => err instanceof ResearchExperimentError && err.code === 'invalid-input' && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'diagnosticsPortable',
        probeMethod: 'runIntegrationDiagnostics',
        call: createDiagnosticsPortableHandler(new DiagnosticsPortableService(dataRoot)),
        expectedStatePath: 'diagnostics-portable-v1.json',
        makeRedactionProbe: async () => {
          const svc = new DiagnosticsPortableService(dataRoot);
          svc.getSnapshot = async () => {
            throw new DiagnosticsPortableError('incompatible-store', 'Error en C:\\Users\\secreto-x12\\diag.json y /var/secreto-x12/d.json');
          };
          const h = createDiagnosticsPortableHandler(svc);
          await assert.rejects(
            () => h('getSnapshot', undefined),
            (err: unknown) => err instanceof DiagnosticsPortableError && err.code === 'incompatible-store' && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'supportBundle',
        probeMethod: 'previewSupportBundle',
        call: createSupportBundleHandler(new SupportBundleService(dataRoot)),
        makeRedactionProbe: async () => {
          const svc = new SupportBundleService(dataRoot);
          svc.applyRetention = async () => {
            throw new SupportBundleError('unsafe-path', 'Fallo en C:\\Users\\secreto-x12\\sup.log y /tmp/secreto-x12/s.log');
          };
          const h = createSupportBundleHandler(svc);
          await assert.rejects(
            () => h('applyRetention', undefined),
            (err: unknown) => err instanceof SupportBundleError && err.code === 'unsafe-path' && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'forgeSuggestions',
        probeMethod: 'evaluateAuthorized',
        call: createForgeSuggestionsHandler(new ForgeSuggestionsService(dataRoot), () => ['p1'], async () => ({
          glueCodeObservations: [],
          frictionSequences: [],
          qaFailureObservations: [],
          artifactLineageObservations: [],
        })),
        expectedStatePath: 'forge-suggestions-v1.json',
        makeRedactionProbe: async () => {
          const svc = new ForgeSuggestionsService(dataRoot);
          const h = createForgeSuggestionsHandler(svc, () => ['p1'], async () => {
            throw new Error('Error en C:\\Users\\secreto-x12\\sug.json y /home/secreto-x12/sug.json');
          });
          await assert.rejects(
            () => h('evaluateAuthorized', { authorizedProjectIds: ['p1'] }),
            (err: unknown) => err instanceof Error && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'power',
        probeMethod: 'armDrainShutdown',
        call: createPowerIpcHandler(new PowerAndAlertsService(dataRoot), { assertLegacyAllowed: () => {}, confirmArm: async () => false }),
        expectedStatePath: 'power-and-alerts-v1.json',
        makeRedactionProbe: async () => {
          const svc = new PowerAndAlertsService(dataRoot);
          svc.getDrainSnapshot = () => {
            throw new PowerE9Error('invalid-input', 'Fallo en C:\\Users\\secreto-x12\\power.json');
          };
          const h = createPowerIpcHandler(svc, { assertLegacyAllowed: () => {}, confirmArm: async () => false });
          await assert.rejects(
            () => h('getDrainSnapshot', undefined),
            (err: unknown) => err instanceof PowerE9Error && err.code === 'invalid-input' && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'policy',
        probeMethod: 'grantPermission',
        call: (method, input) => policyListener!({} as never, method, input),
        expectedStatePath: 'policy-broker-v1.json',
        makeRedactionProbe: async () => {
          let listener: Parameters<IpcMain['handle']>[1] | undefined;
          const throwingPolicy = {
            getSnapshot: async () => {
              throw new Error('Error en C:\\Users\\secreto-x12\\policy.json y /home/secreto-x12/p.json');
            },
          } as unknown as PolicyBrokerService;
          registerPolicy(() => {}, throwingPolicy, { handle: (_c, cb) => { listener = cb; } });
          await assert.rejects(
            () => listener!({} as never, 'getSnapshot', undefined),
            (err: unknown) => err instanceof Error && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'sideChat',
        probeMethod: 'inspectSelection',
        call: createSideChatHandler(new SideChatService(dataRoot, {
          resolveProjectRoot: resolveProject,
          taskService: { createTask: (t: Record<string, unknown>) => ({ id: 't1', ...t }) },
        } as never)),
        expectedStatePath: 'side-chat-v1.json',
        makeRedactionProbe: async () => {
          const svc = {
            getSnapshot: async () => {
              throw new Error('Error en C:\\Users\\secreto-x12\\side.json y /home/secreto-x12/s.json');
            },
          } as unknown as SideChatService;
          const h = createSideChatHandler(svc);
          await assert.rejects(
            () => h('getSnapshot', undefined),
            (err: unknown) => err instanceof Error && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'qaEvaluation',
        probeMethod: 'registerRubric',
        call: createQaEvaluationHandler(new QaEvaluationService(dataRoot)),
        expectedStatePath: 'evaluation-v1.json',
        makeRedactionProbe: async () => {
          const svc = new QaEvaluationService(dataRoot);
          svc.getSnapshot = async () => {
            throw new Error('Error en C:\\Users\\secreto-x12\\qa.json y /tmp/secreto-x12/q.json');
          };
          const h = createQaEvaluationHandler(svc);
          await assert.rejects(
            () => h('getSnapshot', undefined),
            (err: unknown) => err instanceof Error && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'coordinatedRelease',
        probeMethod: 'verifyCoordinatedCompatibility',
        call: createCoordinatedReleaseHandler(new CoordinatedReleaseService(dataRoot), resolveProject),
        expectedStatePath: 'coordinated-release-v1.json',
        makeRedactionProbe: async () => {
          const svc = new CoordinatedReleaseService(dataRoot);
          svc.getSnapshot = async () => {
            throw new Error('Error en C:\\Users\\secreto-x12\\coord.json y /var/secreto-x12/c.json');
          };
          const h = createCoordinatedReleaseHandler(svc, resolveProject);
          await assert.rejects(
            () => h('getSnapshot', undefined),
            (err: unknown) => err instanceof Error && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'projectEditor',
        probeMethod: 'validateContent',
        call: createProjectEditorHandler(
          new ProjectEditorService(dataRoot, { resolveProjectRoot: resolveProject }),
          resolveProject,
        ),
        makeRedactionProbe: async () => {
          const throwingEditor = {
            validateContent: async () => {
              throw new ProjectEditorError('invalid-input', 'Error en C:\\Users\\secreto-x12\\ed.ts y /tmp/secreto-x12/ed.ts');
            },
          } as unknown as ProjectEditorService;
          const h = createProjectEditorHandler(throwingEditor, resolveProject);
          await assert.rejects(
            () => h('validateContent', { format: 'text', content: 'ok' }),
            (err: unknown) => err instanceof ProjectEditorError && err.code === 'invalid-input' && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'artifactRegistry',
        probeMethod: 'listArtifacts',
        call: createArtifactRegistryHandler(new ArtifactRegistryService(dataRoot), resolveProject),
        expectedRegistryPath: 'registry-v1.json',
        makeRedactionProbe: async () => {
          const svc = new ArtifactRegistryService(dataRoot);
          svc.getSnapshot = async () => {
            throw new Error('Error en C:\\Users\\secreto-x12\\art.json y /home/secreto-x12/art.json');
          };
          const h = createArtifactRegistryHandler(svc, resolveProject);
          await assert.rejects(
            () => h('getSnapshot', undefined),
            (err: unknown) => err instanceof Error && !/secreto-x12/.test(err.message),
          );
        },
      },
      {
        name: 'lienzo',
        probeMethod: 'listDocuments',
        call: createLienzoHandler(new LienzoService(dataRoot), () => ['p1']),
        makeRedactionProbe: async () => {
          const svc = new LienzoService(dataRoot);
          svc.listDocuments = async () => {
            throw new Error('Error en C:\\Users\\secreto-x12\\lienzo.json y /tmp/secreto-x12/lienzo.json');
          };
          const h = createLienzoHandler(svc, () => ['p1']);
          await assert.rejects(
            () => h('listDocuments', 'p1'),
            (err: unknown) => err instanceof Error && !/secreto-x12/.test(err.message),
          );
        },
      },
    ];

    class NonPlain {}
    for (const h of handlers) {
      await assert.rejects(() => h.call('metodoInexistente'), Error, `${h.name} debe rechazar método desconocido`);
      const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
      await assert.rejects(() => h.call(h.probeMethod, polluted), Error, `${h.name} debe rechazar __proto__`);
      assert.equal(({} as { polluted?: unknown }).polluted, undefined);
      await assert.rejects(() => h.call(h.probeMethod, new NonPlain()), Error, `${h.name} debe rechazar prototipo no plano`);

      let getterInvoked = false;
      const withGetter = Object.defineProperty({}, 'safeKey', {
        enumerable: true,
        get() {
          getterInvoked = true;
          return 'x';
        },
      });
      await assert.rejects(() => h.call(h.probeMethod, withGetter), Error, `${h.name} debe rechazar getters`);
      assert.equal(getterInvoked, false, `${h.name} no debe invocar el getter rechazado`);

      if (h.expectedStatePath) {
        const snap = await h.call(h.snapshotMethod ?? 'getSnapshot') as { statePath: string };
        assert.equal(snap.statePath, h.expectedStatePath, `${h.name} debe enmascarar statePath`);
      }
      if (h.expectedRegistryPath) {
        const snap = await h.call(h.snapshotMethod ?? 'getSnapshot') as { registryPath: string };
        assert.equal(snap.registryPath, h.expectedRegistryPath, `${h.name} debe enmascarar registryPath`);
      }
      if (h.makeRedactionProbe) {
        await h.makeRedactionProbe();
      }
    }

    assert.throws(() => validateGenerateApiImageIpcInput(new NonPlain()), /Campo IPC prohibido/);
    assert.throws(() => validateGenerateApiImageIpcInput(JSON.parse('{"__proto__":{"x":1}}')), /Campo IPC prohibido/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('X-4 y X-7: excepciones de seguridad vigentes sin expirar y enlaces válidos en requirements-traceability.md', () => {
  const excPath = join(repoRoot, 'build/security-exceptions.json');
  const parsed = JSON.parse(readFileSync(excPath, 'utf8')) as {
    exceptions: Array<{ scanner: string; finding: string; owner: string; reason: string; expires: string }>;
  };
  assert.ok(Array.isArray(parsed.exceptions) && parsed.exceptions.length >= 13);
  const todayUtc = new Date().toISOString().slice(0, 10);
  for (const item of parsed.exceptions) {
    assert.ok(item.scanner.trim().length > 0);
    assert.ok(item.finding.trim().length > 0);
    assert.ok(item.owner.trim().length > 0);
    assert.ok(item.reason.trim().length > 0);
    assert.ok(
      /^\d{4}-\d{2}-\d{2}$/.test(item.expires) && item.expires > todayUtc,
      `excepción expirada o inválida: ${item.finding} (${item.expires} <= ${todayUtc})`,
    );
  }

  const adrPath = join(repoRoot, 'docs/adr/0009-forja-al-rojo-vivo-y-compuerta-seguridad.md');
  assert.equal(existsSync(adrPath), true);

  const tracePath = join(repoRoot, 'docs/plans/requirements-traceability.md');
  const trace = readFileSync(tracePath, 'utf8');
  assert.match(trace, /^# Trazabilidad de requisitos de ARCONTE 1\.0/m);
  assert.match(trace, /\*\*Corte funcional:\s*`[0-9a-f]{7,40}`/i);
  assert.match(trace, /\*\*\d+\*\*\s+de\s+\*\*\d+\*\*\s+pruebas de integración/);
  for (const section of ['## E0', '## E1', '## E2', '## E3', '## E4']) {
    assert.ok(trace.includes(section), `falta sección ${section} en requirements-traceability.md`);
  }
  assert.match(trace, /^\| E\d+ \|/m);
  const traceDir = dirname(tracePath);
  const linkRe = /\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/g;
  let match: RegExpExecArray | null;
  let linkCount = 0;
  while ((match = linkRe.exec(trace)) !== null) {
    const target = match[1]!.trim();
    if (!target || target.startsWith('http://') || target.startsWith('https://')) continue;
    linkCount++;
    const resolved = resolve(traceDir, target);
    assert.equal(existsSync(resolved), true, `enlace roto en requirements-traceability.md: ${target} -> ${resolved}`);
  }
  assert.ok(linkCount >= 80, `se esperaban >= 80 enlaces locales válidos, verificados ${linkCount}`);
});
