// Regresión de la revisión de seguridad del 3 de diciembre de 2026 sobre 100949e:
// H1 (alias 8.3 en el editor), H2 (rutas reservadas legibles por otros canales) y
// H3 (configuración del repositorio ejecutada por Git en entregas coordinadas).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createArtifactRegistryHandler } from '../../apps/desktop/src/main/governance/artifact-registry-handler.ts';
import { createCoordinatedReleaseHandler } from '../../apps/desktop/src/main/governance/coordinated-release-handler.ts';
import { createProjectEditorHandler } from '../../apps/desktop/src/main/governance/project-editor-handler.ts';
import { createSideChatHandler } from '../../apps/desktop/src/main/governance/side-chat-handler.ts';
import { ArtifactRegistryService } from '../../packages/core/src/artifact-registry-service.ts';
import { CoordinatedReleaseService, gitVersionSupportsConfigEnv } from '../../packages/core/src/coordinated-release-service.ts';
import { ProjectEditorService } from '../../packages/core/src/project-editor-service.ts';
import { redactSensitiveText, verifyNoKnownSensitivePatterns } from '../../packages/core/src/privacy-redaction.ts';
import { assertCanonicalProjectPath, isSensitiveProjectPath } from '../../packages/core/src/security-primitives.ts';
import { SideChatService } from '../../packages/core/src/side-chat-service.ts';

type Handler = (method: unknown, input: unknown) => Promise<unknown>;

function workspace(t: { after: (fn: () => void) => void }, prefix: string) {
  const base = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dataRoot = join(base, 'data');
  const proj = join(base, 'proj');
  mkdirSync(dataRoot);
  mkdirSync(proj);
  return { base, dataRoot, proj, resolveRoot: (id: string) => (id === 'p1' ? proj : null) };
}

/** Nombre corto 8.3 de una entrada, o `null` si el volumen no los genera. */
function shortName(dir: string, entry: string): string | null {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('cmd', ['/d', '/c', 'dir', '/x', '/a', dir], { encoding: 'utf8', windowsHide: true });
    for (const line of out.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols.at(-1) === entry && cols.length >= 2 && cols.at(-2)!.includes('~')) return cols.at(-2)!;
    }
  } catch {
    return null;
  }
  return null;
}

const rejects = (run: () => Promise<unknown>, pattern: RegExp) => assert.rejects(run, pattern);

test('la lista de rutas reservadas es una sola y cubre configuración de Git, agentes y credenciales', () => {
  for (const sensitive of [
    '.git/config', '.GIT\\hooks\\pre-commit', 'sub/.env', '.env.local', '.claude/settings.local.json', '.codex/config.toml',
    '.ssh/known_hosts', '.aws/credentials', '.vscode/tasks.json', '.arconte/x', '.npmrc', 'deploy/id_rsa', 'certs/server.PEM', 'a/b.key',
  ]) {
    assert.equal(isSensitiveProjectPath(sensitive), true, sensitive);
  }
  for (const plain of ['src/app.ts', 'README.md', 'docs/env.md', 'environment.ts', 'git/notes.md', 'keys.md', undefined, 42]) {
    assert.equal(isSensitiveProjectPath(plain), false, String(plain));
  }
});

test('H1 · el editor no escribe en carpetas reservadas a través de nombres cortos 8.3', async t => {
  const w = workspace(t, 'arconte-p1-h1-');
  for (const dir of ['.git/hooks', '.claude', '.vscode', 'node_modules/.bin', 'src']) mkdirSync(join(w.proj, dir), { recursive: true });
  writeFileSync(join(w.proj, '.git', 'config'), '[core]\n\tbare = false\n');
  writeFileSync(join(w.proj, '.env'), 'CLAVE_SINTETICA=valor\n');
  const handle: Handler = createProjectEditorHandler(
    new ProjectEditorService(w.dataRoot, { resolveProjectRoot: w.resolveRoot }), w.resolveRoot, () => false);
  const save = (relativePath: string) =>
    handle('saveDocument', { projectId: 'p1', relativePath, content: 'x\n', expectedBaseSha256: null });

  // La primitiva acepta la ruta con su nombre real, también con otra capitalización y con sufijo aún inexistente.
  assert.doesNotThrow(() => assertCanonicalProjectPath(w.proj, join(w.proj, 'src', 'nuevo', 'a.ts')));
  await save('src/nuevo/a.ts');
  assert.equal(existsSync(join(w.proj, 'src', 'nuevo', 'a.ts')), true);

  const gitShort = shortName(w.proj, '.git');
  if (!gitShort) {
    t.diagnostic('El volumen no genera nombres cortos 8.3; no hay alias que probar.');
    return;
  }
  assert.throws(() => assertCanonicalProjectPath(w.proj, join(w.proj, gitShort, 'hooks', 'pre-commit')), /alias/);
  const aliases: Array<[string, string, string]> = [
    ['.git', 'hooks/pre-commit', '.git/hooks/pre-commit'],
    ['.claude', 'settings.local.json', '.claude/settings.local.json'],
    ['.vscode', 'tasks.json', '.vscode/tasks.json'],
    ['node_modules', '.bin/evil.cmd', 'node_modules/.bin/evil.cmd'],
  ];
  for (const [entry, rest, real] of aliases) {
    const alias = shortName(w.proj, entry);
    assert.ok(alias, `nombre corto de ${entry}`);
    await rejects(() => save(`${alias}/${rest}`), /alias|insegura|prohibid/i);
    assert.equal(existsSync(join(w.proj, ...real.split('/'))), false, `${real} no debe existir`);
  }
  assert.deepEqual(readdirSync(join(w.proj, '.git', 'hooks')), []);
  // Tampoco se lee, se lista historial ni se busca a través del alias.
  await rejects(() => handle('openDocument', { projectId: 'p1', relativePath: `${gitShort}/config` }), /alias|insegura|cambió/i);
  await rejects(() => handle('searchProject', { projectId: 'p1', query: 'bare', pathPrefix: gitShort }), /alias/i);
  const envShort = shortName(w.proj, '.env');
  if (envShort) {
    await rejects(() => handle('openDocument', { projectId: 'p1', relativePath: envShort }), /alias|insegura|cambió/i);
  }
});

test('H2 · la búsqueda del editor no lee ni delata rutas reservadas', async t => {
  const w = workspace(t, 'arconte-p1-h2b-');
  mkdirSync(join(w.proj, 'src'));
  mkdirSync(join(w.proj, '.ssh'));
  writeFileSync(join(w.proj, '.env'), 'NODE_ENV=dev\nSMTP_PASS=ValorSinteticoX9\n');
  writeFileSync(join(w.proj, '.ssh', 'config'), 'Host ValorSinteticoX9\n');
  writeFileSync(join(w.proj, 'src', 'app.ts'), 'const pass = process.env.SMTP_PASS;\n');
  const service = new ProjectEditorService(w.dataRoot, { resolveProjectRoot: w.resolveRoot });
  const handle: Handler = createProjectEditorHandler(service, w.resolveRoot, () => false);

  // El servicio, sin el filtro del handler, ya no devuelve ni cuenta esos archivos.
  const direct = await service.searchProject({ projectId: 'p1', query: 'ValorSinteticoX9' });
  assert.deepEqual(direct.matches, []);
  assert.equal(direct.truncated, false);
  // El oráculo: con maxResults 1, `truncated` no puede distinguir un prefijo cierto de uno falso.
  for (const query of ['SMTP_PASS=V', 'SMTP_PASS=Z', 'Host V']) {
    const result = (await handle('searchProject', { projectId: 'p1', query, caseSensitive: true, maxResults: 1 })) as {
      matches: unknown[];
      truncated: boolean;
    };
    assert.deepEqual(result.matches, [], query);
    assert.equal(result.truncated, false, query);
  }
  const visible = (await handle('searchProject', { projectId: 'p1', query: 'SMTP_PASS' })) as { matches: Array<{ relativePath: string }> };
  assert.deepEqual(visible.matches.map(match => match.relativePath), ['src/app.ts']);
  await rejects(() => handle('searchProject', { projectId: 'p1', query: 'Host', pathPrefix: '.ssh' }), /prohibid|reservad/i);
  await rejects(() => service.searchProject({ projectId: 'p1', query: 'Host', pathPrefix: '.ssh' }), /reservad/i);
});

test('H2 · chat lateral, coherencia de entregas y registro de artefactos rechazan rutas reservadas', async t => {
  const w = workspace(t, 'arconte-p1-h2-');
  mkdirSync(join(w.proj, '.git'));
  mkdirSync(join(w.proj, '.ssh'));
  writeFileSync(join(w.proj, '.env'), 'SMTP_PASS=ValorSinteticoX9\nversion 1.2.3\n');
  writeFileSync(join(w.proj, '.git', 'config'), '[core]\n\tbare = false\n');
  writeFileSync(join(w.proj, '.ssh', 'known_hosts'), 'servidor.example.invalid ssh-ed25519 AAAA\n');
  writeFileSync(join(w.proj, 'a.txt'), 'uno\ndos\nversion 1.2.3\n');

  const sideChat: Handler = createSideChatHandler(
    new SideChatService(w.dataRoot, {
      resolveProjectRoot: w.resolveRoot,
      taskService: { createTask: (task: Record<string, unknown>) => ({ id: 'task-1', ...task }) },
    } as never),
  );
  for (const filePath of ['.env', '.ENV', '.git/config', '.ssh/known_hosts']) {
    await rejects(() => sideChat('inspectSelection', { projectId: 'p1', filePath }), /reservad/i);
  }
  const ok = (await sideChat('inspectSelection', { projectId: 'p1', filePath: 'a.txt' })) as { selectedText: string };
  assert.match(ok.selectedText, /uno/);
  const envShort = shortName(w.proj, '.env');
  if (envShort) {
    await assert.rejects(() => sideChat('inspectSelection', { projectId: 'p1', filePath: envShort }));
  }

  const artifacts: Handler = createArtifactRegistryHandler(new ArtifactRegistryService(w.dataRoot), w.resolveRoot);
  await rejects(() => artifacts('storeProjectFile', { projectId: 'p1', relativePath: '.env', kind: 'other' }), /reservad/i);
  if (envShort) {
    await assert.rejects(() => artifacts('storeProjectFile', { projectId: 'p1', relativePath: envShort, kind: 'other' }));
  }
  const stored = (await artifacts('storeProjectFile', { projectId: 'p1', relativePath: 'a.txt', kind: 'other' })) as {
    artifact: { byteSize: number };
  };
  assert.ok(stored.artifact.byteSize > 0);

  // Coherencia: un activo reservado se marca inseguro sin leerse; no hay huella ni respuesta de versión.
  const release: Handler = createCoordinatedReleaseHandler(new CoordinatedReleaseService(w.dataRoot), w.resolveRoot);
  const assets = [
    { id: 'env', kind: 'content', relativePath: '.env' },
    { id: 'git', kind: 'content', relativePath: '.git/config' },
    { id: 'ok', kind: 'content', relativePath: 'a.txt' },
    ...(envShort ? [{ id: 'alias', kind: 'content', relativePath: envShort }] : []),
  ];
  const report = (await release('evaluateExtendedCoherence', {
    projectId: 'p1',
    scopeId: 's1',
    expectedVersion: '1.2.3',
    assets,
  })) as { assetSha256s: Record<string, string>; divergences: Array<{ kind: string; assetId: string; detail: string }> };
  assert.deepEqual(Object.keys(report.assetSha256s), ['ok']);
  for (const id of ['env', 'git', ...(envShort ? ['alias'] : [])]) {
    const divergence = report.divergences.find(item => item.assetId === id);
    assert.equal(divergence?.kind, 'unsafe-asset', id);
    assert.equal(divergence!.detail.includes('ValorSinteticoX9'), false);
  }
  assert.equal(report.divergences.some(item => item.assetId === 'ok'), false);
});

test('H3 · entregas coordinadas no ejecutan programas nombrados por la configuración del repositorio', async t => {
  const w = workspace(t, 'arconte-p1-h3-');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', w.proj, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  try {
    git('init', '-q');
  } catch {
    t.skip('Git no está disponible.');
    return;
  }
  git('config', 'user.email', 'prueba@example.invalid');
  git('config', 'user.name', 'prueba');
  writeFileSync(join(w.proj, 'a.txt'), 'v1.0.0\n');
  git('add', 'a.txt');
  git('-c', 'core.fsmonitor=false', 'commit', '-q', '-m', 'init');
  const marker = join(w.base, 'FSMONITOR-EJECUTADO.txt').replace(/\\/g, '/');
  appendFileSync(join(w.proj, '.git', 'config'), `[core]\n\tfsmonitor = "echo ejecutado > '${marker}'; true"\n`);

  const handle: Handler = createCoordinatedReleaseHandler(new CoordinatedReleaseService(w.dataRoot), w.resolveRoot);
  const created = (await handle('createCoordinatedDeliverySet', {
    releaseId: 'r1',
    name: 'n',
    version: '1',
    repos: [{ projectId: 'p1', repoId: 'a' }],
  })) as { repos: Array<{ commitSha: string }> };
  assert.match(created.repos[0]!.commitSha, /^[a-f0-9]{40}$/);
  assert.equal(existsSync(marker), false, 'core.fsmonitor del repositorio no debe ejecutarse');
  await handle('verifyCoordinatedCompatibility', { releaseId: 'r1' }).catch(() => undefined);
  assert.equal(existsSync(marker), false);
  await rejects(
    () => handle('createCoordinatedDeliverySet', {
      releaseId: 'r2',
      name: 'n',
      version: '1',
      repos: [{ projectId: 'p1', repoId: 'a', artifactPaths: ['.git/config'] }],
    }),
    /reservad/i,
  );
});

// Dictamen de Antigravity (3 dic 2026, 11:12) sobre 33f0857: P1 #1 y #2 y los P2 asociados.
test('Dictamen P1 #1 · el servicio del editor rechaza rutas reservadas también en llamadas directas', async t => {
  const w = workspace(t, 'arconte-p1-d1-');
  mkdirSync(join(w.proj, '.ssh'));
  mkdirSync(join(w.proj, 'src'));
  writeFileSync(join(w.proj, '.env'), 'SMTP_PASS=ValorSinteticoX9\n');
  writeFileSync(join(w.proj, '.ssh', 'config'), 'Host ValorSinteticoX9\n');
  writeFileSync(join(w.proj, 'src', 'a.ts'), 'export const a = 1;\n');
  const service = new ProjectEditorService(w.dataRoot, { resolveProjectRoot: w.resolveRoot });
  for (const relativePath of ['.env', '.ENV', 'sub/.env.local', '.ssh/config', '.claude/settings.local.json', 'certs/server.pem', '.npmrc']) {
    await rejects(() => service.openDocument({ projectId: 'p1', relativePath }), /reservad/i);
    await rejects(() => service.saveDocument({ projectId: 'p1', relativePath, content: 'x\n', expectedBaseSha256: null }), /reservad/i);
    await rejects(() => service.listHistory({ projectId: 'p1', relativePath }), /reservad/i);
  }
  assert.equal(existsSync(join(w.proj, 'sub')), false, 'no se crean carpetas para rutas reservadas');
  assert.equal(existsSync(join(w.proj, '.claude')), false);
  // El prefijo reservado se rechaza antes de mirar el disco: igual si existe que si no.
  for (const pathPrefix of ['.ssh', '.aws']) {
    await rejects(() => service.searchProject({ projectId: 'p1', query: 'Host', pathPrefix }), /reservad/i);
  }
  const opened = (await service.openDocument({ projectId: 'p1', relativePath: 'src/a.ts' })) as { content: string };
  assert.match(opened.content, /export const a/);
});

test('Dictamen P1 #2 · el registro de artefactos no delata rutas reservadas inexistentes ni la ruta física', async t => {
  const w = workspace(t, 'arconte-p1-d2-');
  writeFileSync(join(w.proj, '.env'), 'SMTP_PASS=ValorSinteticoX9\n');
  const artifacts: Handler = createArtifactRegistryHandler(new ArtifactRegistryService(w.dataRoot), w.resolveRoot);
  const messageOf = async (relativePath: string) => {
    try {
      await artifacts('storeProjectFile', { projectId: 'p1', relativePath, kind: 'other' });
    } catch (error) {
      return (error as Error).message;
    }
    assert.fail(`${relativePath} debía rechazarse`);
  };
  // Existente e inexistente responden igual: sin ENOENT, sin oráculo.
  const existing = await messageOf('.env');
  for (const relativePath of ['.env.production', '.ssh/id_ed25519', 'deploy/id_rsa', 'certs/nuevo.key']) {
    assert.equal(await messageOf(relativePath), existing, relativePath);
  }
  assert.equal(existing, 'Ruta reservada del proyecto.');
  // Una ruta normal inexistente tampoco devuelve la ruta absoluta del equipo.
  const missing = await messageOf('docs/no-existe.txt');
  assert.equal(missing.includes(w.proj), false, missing);
  assert.equal(missing.includes(w.base), false, missing);
  assert.doesNotMatch(missing, /ENOENT|lstat/);
});

test('Dictamen P2 · la frescura del chat lateral no lee rutas persistidas con nombre corto 8.3', async t => {
  const w = workspace(t, 'arconte-p1-d3-');
  const longName = 'archivo-de-prueba-largo.txt';
  writeFileSync(join(w.proj, longName), 'uno\ndos\n');
  const short = shortName(w.proj, longName);
  if (!short) {
    t.diagnostic('El volumen no genera nombres cortos 8.3; no hay alias que probar.');
    return;
  }
  const service = new SideChatService(w.dataRoot, {
    resolveProjectRoot: w.resolveRoot,
    taskService: { createTask: (task: Record<string, unknown>) => ({ id: 'task-1', ...task }) },
  } as never);
  const inspected = await service.inspectSelection({ projectId: 'p1', filePath: longName, startLine: 1, endLine: 1 } as never);
  const { thread } = await service.querySelection({
    selection: { projectId: 'p1', filePath: longName, startLine: 1, endLine: 1, versionSha256: inspected.versionSha256 } as never,
    question: '¿Qué dice?',
  });
  const fresh = await service.checkSelectionFreshness(thread.id);
  assert.equal(fresh.stale, false);
  // Estado alterado en disco: la misma selección apuntando al alias.
  const statePath = join(w.dataRoot, 'governance', 'side-chat-v1.json');
  const raw = readFileSync(statePath, 'utf8');
  assert.ok(raw.includes(longName));
  writeFileSync(statePath, raw.split(longName).join(short));
  await rejects(() => service.checkSelectionFreshness(thread.id), /alias/i);
});

test('Dictamen P2 · entregas coordinadas no ejecutan hooks ni filtros declarados por el repositorio', async t => {
  const w = workspace(t, 'arconte-p1-d4-');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', w.proj, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  try {
    git('init', '-q');
  } catch {
    t.skip('Git no está disponible.');
    return;
  }
  git('config', 'user.email', 'prueba@example.invalid');
  git('config', 'user.name', 'prueba');
  // «x=y»: un nombre con «=» que `git -c` no sabe anular (parte la clave en el primer «=»).
  writeFileSync(join(w.proj, '.gitattributes'), 'a.txt filter=trampa\nb.txt filter=x=y\n');
  writeFileSync(join(w.proj, 'a.txt'), 'v1.0.0\n');
  writeFileSync(join(w.proj, 'b.txt'), 'v1.0.0\n');
  git('add', '.gitattributes', 'a.txt', 'b.txt');
  git('-c', 'core.fsmonitor=false', 'commit', '-q', '-m', 'init');
  const filterMarker = join(w.base, 'FILTRO-EJECUTADO.txt').replace(/\\/g, '/');
  const equalsMarker = join(w.base, 'FILTRO-IGUAL-EJECUTADO.txt').replace(/\\/g, '/');
  const hookMarker = join(w.base, 'HOOK-EJECUTADO.txt').replace(/\\/g, '/');
  const hooksDir = join(w.base, 'hooks-hostiles');
  mkdirSync(hooksDir);
  writeFileSync(join(hooksDir, 'post-index-change'), `#!/bin/sh\necho ejecutado > '${hookMarker}'\n`);
  appendFileSync(join(w.proj, '.git', 'config'),
    `[filter "trampa"]\n\tclean = "echo ejecutado > '${filterMarker}'; cat"\n\trequired = true\n` +
    `[filter "x=y"]\n\tclean = "echo ejecutado > '${equalsMarker}'; cat"\n\trequired = true\n` +
    `[core]\n\thooksPath = ${hooksDir.replace(/\\/g, '/')}\n`);
  // Mismo tamaño, contenido y fecha distintos: Git debe comparar contenido y pasar por el filtro.
  writeFileSync(join(w.proj, 'a.txt'), 'v2.0.0\n');
  writeFileSync(join(w.proj, 'b.txt'), 'v2.0.0\n');

  // Control: la trampa funciona con Git sin endurecer (si no, la prueba no demostraría nada).
  git('-c', 'core.fsmonitor=false', 'status', '--porcelain');
  const trapWorks = existsSync(filterMarker) || existsSync(hookMarker);
  if (!trapWorks) t.diagnostic('Este Git no ejecutó la trampa ni sin endurecer; solo se comprueba que el servicio funciona.');
  if (!existsSync(equalsMarker)) t.diagnostic('Este Git no ejecutó el filtro «x=y» ni sin endurecer.');
  rmSync(filterMarker, { force: true });
  rmSync(hookMarker, { force: true });
  rmSync(equalsMarker, { force: true });

  const handle: Handler = createCoordinatedReleaseHandler(new CoordinatedReleaseService(w.dataRoot), w.resolveRoot);
  const created = (await handle('createCoordinatedDeliverySet', {
    releaseId: 'r1',
    name: 'n',
    version: '1',
    repos: [{ projectId: 'p1', repoId: 'a' }],
  })) as { repos: Array<{ commitSha: string; dirty?: boolean }> };
  assert.match(created.repos[0]!.commitSha, /^[a-f0-9]{40}$/);
  assert.equal(existsSync(filterMarker), false, 'filter.<n>.clean del repositorio no debe ejecutarse');
  assert.equal(existsSync(hookMarker), false, 'core.hooksPath del repositorio no debe ejecutarse');
  assert.equal(existsSync(equalsMarker), false, 'un filtro con «=» en el nombre tampoco debe ejecutarse');
  if (trapWorks) t.diagnostic('La trampa se ejecutó con Git sin endurecer y no con el servicio.');
});

test('Dictamen P2 · un Git sin GIT_CONFIG_COUNT (anterior a 2.31) no se da por capaz de anular filtros', () => {
  for (const ok of ['git version 2.31.0', 'git version 2.56.1.windows.1', 'git version 3.0.0', 'git version 2.40.1 (Apple Git-143)\n']) {
    assert.equal(gitVersionSupportsConfigEnv(ok), true, ok);
  }
  for (const viejo of ['git version 2.30.9', 'git version 1.9.5', 'git version 2.3.1', '', 'versión desconocida', 'git version x.y']) {
    assert.equal(gitVersionSupportsConfigEnv(viejo), false, viejo);
  }
});

// Revisión A (energía, portabilidad y soporte): H1, rutas con espacios o paréntesis que quedaban
// redactadas a medias y el verificador daba por limpias; H2, coste cuadrático del redactor y del verificador.
test('R-A H1: rutas con espacios, paréntesis y barras escapadas se redactan completas', () => {
  const R = String.raw;
  const nombres = ['Fernandez', 'Ruiz', 'Acme', 'Confidencial', 'contrato', 'copia', 'secreto', 'Proyectos', 'Empresa', 'maria'];
  const casos: Array<[string, string]> = [
    [R`open 'C:\Users\Maria Fernandez Ruiz\AppData\Local\ARCONTE\state\x.json'`, `open '<PRIVATE_PATH>'`],
    [R`at load (C:\Users\Maria Fernandez Ruiz\AppData\Local\Programs\ARCONTE\resources\app.asar\main.cjs:10:5)`, 'at load (<PRIVATE_PATH>)'],
    [R`cwd=C:\Users\u\Documents\Proyecto (copia)\secreto.ts`, 'cwd=<PRIVATE_PATH>'],
    ['C:/Users/u/Mis Proyectos/Cliente Acme/plan.md', '<PRIVATE_PATH>'],
    [R`"C:\\Users\\Maria Fernandez Ruiz\\Desktop\\a.txt"`, '"<PRIVATE_PATH>"'],
    ['/home/maria fernandez/proyectos/x', '<PRIVATE_PATH>'],
    [R`C:\Users\u\OneDrive - Empresa SA\Documentos\x.txt`, '<PRIVATE_PATH>'],
    [R`D:\Clientes\Acme Corp Confidencial\contrato 2026 final.docx`, '<PRIVATE_PATH>'],
    [R`\\servidor\compartido\Acme Corp\plan.md`, '<PRIVATE_PATH>'],
    [R`largo \\?\C:\Users\Maria Fernandez\x.txt fin`, 'largo <PRIVATE_PATH> fin'],
    [R`json "\\\\?\\C:\\Users\\Maria Fernandez\\x.txt"`, 'json "<PRIVATE_PATH>"'],
    [R`C:\Program Files (x86)\ARCONTE\x.exe listo`, '<PRIVATE_PATH> listo'],
  ];
  for (const [entrada, esperado] of casos) {
    const salida = redactSensitiveText(entrada);
    assert.equal(salida, esperado, entrada);
    assert.deepEqual(nombres.filter(n => salida.includes(n)), [], entrada);
  }
  // El texto que sigue a la ruta no se come.
  assert.equal(redactSensitiveText(R`Error en C:\x\a.txt no existe`), 'Error en <PRIVATE_PATH> no existe');
  assert.equal(redactSensitiveText('ver /home/u/x y nada más'), 'ver <PRIVATE_PATH> y nada más');
  // Un resto de ruta junto a un marcador ya no pasa por limpio.
  for (const resto of [R`<PRIVATE_PATH> Fernandez Ruiz\AppData\Local\x.json`, '"<PRIVATE_PATH> Fernandez Ruiz<PRIVATE_PATH>"']) {
    const v = verifyNoKnownSensitivePatterns(resto);
    assert.equal(v.clean, false, resto);
  }
});

test('R-A H2: redactor y verificador tardan tiempo lineal en cadenas largas sin separadores', () => {
  for (const unidad of ['deadbeef', 'a.b.c.d.', String.raw`C:\a b `, String.raw`C:\a (b `, String.raw`x\\y `, '/home/a b (c) ']) {
    const texto = unidad.repeat(Math.ceil(200_000 / unidad.length));
    const t0 = performance.now();
    verifyNoKnownSensitivePatterns(texto);
    redactSensitiveText(texto);
    const ms = performance.now() - t0;
    // En 100949e, 80 000 caracteres alfanuméricos tardaban 47 s en el verificador.
    assert.ok(ms < 5_000, `${JSON.stringify(unidad)}: ${ms.toFixed(0)} ms`);
  }
});
