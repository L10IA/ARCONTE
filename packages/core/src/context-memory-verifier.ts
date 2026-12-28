import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ContextMemoryProject, ContextMemoryVerification, ContextMemoryFileEvidence } from '../../contracts/src/context-memory.ts';
import { assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';
import { assertCanonicalProjectPath, assertLocalPath, buildCleanGitEnv, isLocalAbsolutePath, isSensitiveProjectPath } from './security-primitives.ts';
import { execFileGit, resolveGitExecutable } from './project-git.ts';
import { readBoundedProjectFile } from './workflow-studio-service.ts';

const maxEvidencePaths = 16;
type ReferenceParser = (value: string) => { paths: Map<string, Set<string>>; artifacts: string[]; literals: string[] };
type GitSlot = (work: () => Promise<string>) => Promise<string>;
async function projectGit(root: string, withSlot: GitSlot) {
  if (!isLocalAbsolutePath(root)) throw new Error();
  assertPlainDirectory(root);
  const canonical = realpathSync.native(root);
  const binary = resolveGitExecutable(canonical);
  if (!binary) throw new Error();
  const env = buildCleanGitEnv();
  const run = (args: string[]) => withSlot(async () => (await execFileGit(binary, ['--no-pager', '--no-optional-locks',
    '--no-replace-objects', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false',
    '-C', canonical, ...args], { cwd: dirname(binary), env, shell: false, timeout: 5000, maxBuffer: 8192 })).toString('utf8').trim());
  const top = await run(['rev-parse', '--show-toplevel']);
  if (relative(canonical, realpathSync.native(top)) !== '') throw new Error();
  return run;
}

function evidencePath(root: string, path: string): string | null {
  const portable = path.replaceAll('\\', '/');
  if (/^(?:\/\/|~)|[\x00-\x1f]/.test(portable) || (process.platform !== 'win32' && /^[a-z]:/i.test(portable))) return null;
  const segments = portable.replace(/^[a-z]:\//i, '').split('/');
  const invalidSegment = (part: string) => part === '..' || /^\.git$/i.test(part) || part.includes(':') ||
    (process.platform === 'win32' && part !== '.' && (/[ .]$/.test(part) || /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM\d|LPT\d)(?:\.|$)/i.test(part)));
  if (segments.some(invalidSegment)) return null;
  const target = resolve(root, portable);
  const rel = relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || isSensitiveProjectPath(rel) || /(?:^|[\\/])[^\\/]*~[0-9]+(?:[.\\/]|$)/i.test(rel)) return null;
  try { assertLocalPath(path); assertCanonicalProjectPath(root, target); } catch { return null; }
  return rel;
}

export function containsLiteral(body: string, literal: string): boolean {
  if (!/^[\p{L}\p{N}_$]+(?:\.[\p{L}\p{N}_$]+)*$/u.test(literal)) return body.includes(literal);
  for (let at = body.indexOf(literal); at !== -1; at = body.indexOf(literal, at + 1)) {
    if (!/[\p{L}\p{N}_$]/u.test(body[at - 1] ?? '') && !/[\p{L}\p{N}_$]/u.test(body[at + literal.length] ?? '')) return true;
  }
  return false;
}

/** Re-read on the next request so edited or removed evidence cannot keep an old verdict. */
export function evidenceVerifier(projects: ContextMemoryProject[], withSlot: GitSlot, referencesIn: ReferenceParser) {
  const repositories = new Map<string, Awaited<ReturnType<typeof projectGit>> | null>();
  const observations = new Map<string, { exists: boolean | null; body: string | null; commit: string | null; checked: boolean }>();
  let inspectedClaims = 0;
  return async (projectId: string | null, claim: string, truncated = false): Promise<ContextMemoryVerification> => {
    const files: ContextMemoryFileEvidence[] = [];
    const unavailable = (reason: string): ContextMemoryVerification => ({ status: 'unverifiable', reason, files });
    if (truncated) return unavailable('El extracto está truncado y no permite comprobar la afirmación completa.');
    if (++inspectedClaims > 64) return unavailable('Se alcanzó el límite de comprobaciones. Busca la afirmación para verificarla.');
    const project = projects.find(entry => entry.id === projectId);
    if (!project) return unavailable('El proyecto carece de una carpeta local registrada.');
    let root: string;
    try { root = realpathSync.native(project.root); } catch { return unavailable('No se pudo resolver la carpeta del proyecto.'); }
    if (!repositories.has(root)) repositories.set(root, await projectGit(root, withSlot).catch(() => null));
    const git = repositories.get(root);
    if (!git) return unavailable('No se pudo consultar un repositorio Git en la carpeta del proyecto.');
    const refs = referencesIn(claim);
    if (!refs.paths.size) return { status: 'unsupported', reason: 'La afirmación no cita un archivo.', files };
    // In "A en x.ts y B en y.ts", bind each literal to its own file. An unqualified
    // literal with ambiguous scope must match every candidate to support the claim.
    const shared = new Set(refs.literals);
    if (refs.paths.size > 1 && shared.size) {
      for (const clause of claim.split(/\s+(?:y|and)\s+|[;,]\s*/i)) {
        const part = referencesIn(clause);
        if (part.artifacts.length !== 1) continue;
        const symbols = refs.paths.get(part.artifacts[0]!);
        if (!symbols) continue;
        for (const literal of part.literals) {
          if (refs.literals.includes(literal)) { symbols.add(literal); shared.delete(literal); }
        }
      }
    }
    let outOfScope = false;
    for (const [path, symbols] of refs.paths) {
      const literals = [...new Set([...symbols, ...shared])];
      const evidence: ContextMemoryFileEvidence = { path, literals, exists: null, matched: [], commit: null };
      files.push(evidence);
      const local = evidencePath(root, path);
      if (!local) { outOfScope = true; continue; }
      const key = root + '\0' + local;
      let observation = observations.get(key);
      if (!observation) {
        if (observations.size >= maxEvidencePaths) return unavailable('Se alcanzó el límite de archivos de esta consulta.');
        observation = { exists: null, body: null, commit: null, checked: false };
        observations.set(key, observation);
        try {
          const bytes = readBoundedProjectFile(root, local, 2 * 1024 * 1024);
          observation.exists = true;
          const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          if (!body.includes('\0')) observation.body = body;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') observation.exists = false;
        }
        if (observation.body !== null || observation.exists === false) {
          try {
            const hash = await git(['log', '--all', '-1', '--format=%H', '--no-patch', '--no-notes', '--no-show-signature',
              '--no-ext-diff', '--no-textconv', '--', local]);
            if (hash && !/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(hash)) throw new Error();
            observation.commit = hash || null;
            observation.checked = true;
          } catch { /* A failed or budget-limited Git lookup cannot support this claim. */ }
        }
      }
      evidence.exists = observation.exists;
      evidence.commit = observation.commit;
      const body = observation.body;
      if (body !== null) evidence.matched = literals.filter(literal => containsLiteral(body, literal));
      if (!observation.checked) outOfScope = true;
    }
    if (outOfScope) return unavailable('Alguna referencia está fuera de alcance o no pudo comprobarse de forma segura.');
    const supported = files.every(file => file.exists && file.commit && file.literals.length && file.matched.length === file.literals.length);
    return { status: supported ? 'supported' : 'unsupported', files, reason: supported
      ? 'El texto citado aparece en el archivo actual y un commit toca esa ruta.'
      : 'Falta el archivo, el texto citado o un commit que toque su ruta.' };
  };
}

