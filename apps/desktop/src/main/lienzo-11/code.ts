import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Code11, contentKey11, type Change11, type Intent11, type Plan11 } from '../../../../../packages/core/src/lienzo-11-code.ts';
import { lockFor11, parseLocks11, type Applied11, type Author11, type CodeBook11, type CodeState11, type Draft11, type Shot11 }
  from '../../../../../packages/core/src/lienzo-11-code-book.ts';
import type { Choice11, Problem11 } from '../../../../../packages/core/src/lienzo-11-app.ts';
import type { Sealed11 } from '../../../../../packages/core/src/lienzo-11-sealed.ts';
import type { ProjectEditorService } from '../../../../../packages/core/src/project-editor-service.ts';
import { hashAndReadBoundedFileByFd, isSensitiveProjectPath } from '../../../../../packages/core/src/security-primitives.ts';
import { assertPlainDirectory } from '../../../../../packages/storage/src/acp-workspace-store.ts';

export type Lienzo11Editor = Pick<ProjectEditorService, 'saveDocument' | 'restoreVersion' | 'listHistory' | 'diffContent'>;
export type Capture11 = (html: string, width: number, alive: () => boolean) => Promise<Shot11>;

const MAX_FILES = 1500;
const MAX_BYTES = 512 * 1024;
const MAX_TOTAL = 24 * 1024 * 1024;
const skipped = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'target', 'tmp', 'temp']);
const wanted = /\.(?:[jt]sx?|css|html?)$/i;
const unwanted = /\.(?:test|spec|stories|min)\.|\.d\.ts$|\.config\.[jt]s$/i;
const fresh = 'El proyecto cambió mientras lo revisabas. Vuelve a elegir la pieza.';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

type Found = { file: string; path: string; size: number; mark: string };
/** Archivos de interfaz del proyecto. Omite enlaces, dependencias, resultados de compilación y rutas sensibles. */
function scan(root: string): { found: Found[]; omitted: number } {
  assertPlainDirectory(root);
  const found: Found[] = [];
  let omitted = 0, visited = 0;
  const walk = (folder: string, relative: string, depth: number) => {
    const entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1);
    for (const entry of entries) {
      if (++visited > 20_000) { omitted++; return; }
      const file = relative + entry.name, path = join(folder, entry.name);
      if (entry.name[0] === '.' || entry.isSymbolicLink() || isSensitiveProjectPath(file)) continue;
      if (entry.isDirectory()) {
        if (depth < 14 && !skipped.has(entry.name.toLowerCase())) walk(path, file + '/', depth + 1);
      } else if (entry.isFile() && wanted.test(entry.name) && !unwanted.test(entry.name)) {
        const { size, mtimeNs } = lstatSync(path, { bigint: true });
        if (size > BigInt(MAX_BYTES) || found.length >= MAX_FILES) omitted++;
        else found.push({ file, path, size: Number(size), mark: file + ':' + size + ':' + mtimeNs });
      }
    }
  };
  walk(root, '', 0);
  return { found, omitted };
}
type Snapshot = { files: Map<string, string>; shas: Map<string, string>; stamp: string; omitted: number };
const stampOf = (found: Found[]) => digest(found.map(f => f.mark).join('\n'));
function read(root: string): Snapshot {
  const { found, omitted } = scan(root);
  const files = new Map<string, string>(), shas = new Map<string, string>();
  let remaining = MAX_TOTAL, left = omitted;
  for (const { file, path, size } of found) {
    // El presupuesto incluye también bytes binarios y UTF-8 inválido. El límite se vuelve a exigir al abrir.
    if (!remaining || size > remaining) { left++; continue; }
    const { content, sha256 } = hashAndReadBoundedFileByFd(path, Math.min(MAX_BYTES, remaining), { projectRoot: root });
    remaining -= content.byteLength;
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(content); } catch { left++; continue; }
    if (text.includes('\0')) { left++; continue; }
    files.set(file, text);
    shas.set(file, sha256);
  }
  return { files, shas, stamp: stampOf(found), omitted: left };
}

type Open = { code: Code11; snapshot: Snapshot; revision: string };
type Ticket = { id: string; intents: Intent11[]; open: Open; plan: Plan11; author: Author11; title: string };

/** Lee y escribe el código de un proyecto. El renderer solo entrega intenciones sobre piezas que ya vio. */
export function codeBridge11(deps: { projectId: string; root(): string; editor: Lienzo11Editor; book: Sealed11<CodeBook11>; capture: Capture11; alive(): boolean }) {
  const { projectId, editor, book } = deps;
  let good: Open | undefined;
  let stale: Problem11[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const tickets = new Map<string, Ticket>();

  /** Las escrituras van de una en una, aunque las pidan la persona y varios agentes a la vez. */
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  }
  function open(screen: unknown, states: unknown): CodeState11 {
    if (typeof screen !== 'string' || screen.length > 500 || !states || typeof states !== 'object' || Object.keys(states).length > 200 ||
      Object.values(states).some(v => v !== null && typeof v !== 'boolean' && (typeof v !== 'string' || v.length > 2000))) throw new Error('Parámetros inválidos.');
    const chosen = states as Record<string, Choice11>;
    const snapshot = read(deps.root());
    const build = (from: Snapshot) => {
      try { return new Code11(from.files, screen, chosen, good?.code); }
      catch (error) { if (!screen) throw error; return new Code11(from.files, '', chosen, good?.code); }
    };
    let code: Code11 | undefined, failure: unknown;
    try { code = build(snapshot); } catch (error) { failure = error; }
    const problems = code?.view().problems ?? [];
    const before = new Set(good?.code.view().problems.map(p => p.file));
    const broken = problems.filter(p => !before.has(p.file));
    if (good && (!code || broken.length)) {
      // Se conserva la última vista válida. El original con el error no se toca.
      stale = broken.length ? broken : [{ file: '', line: 0, message: failure instanceof Error ? failure.message : 'No se pudo leer el proyecto.' }];
      good = { ...good, code: build(good.snapshot), revision: '' };
    } else if (code) {
      stale = [];
      good = { code, snapshot, revision: digest(snapshot.stamp + '\n' + code.screen + '\n' + JSON.stringify(chosen)) };
    } else throw failure;
    const { value } = book.read();
    return { view: good.code.view(), revision: good.revision, stale, omitted: snapshot.omitted, locks: value.locks, history: value.history };
  }
  function current(revision: unknown): Open {
    if (!good) throw new Error('Abre primero el proyecto.');
    if (stale.length) throw new Error('El código tiene un error de sintaxis. Corrígelo para seguir editando desde aquí.');
    if (revision !== good.revision || stampOf(scan(deps.root()).found) !== good.snapshot.stamp) throw new Error(fresh);
    return good;
  }
  function checkLocks(code: Code11, intents: Intent11[], changes: Change11[]) {
    const { locks } = book.read().value;
    if (!locks.length) return;
    const components = new Map(code.view().pieces.map(p => [p.key, p.component]));
    for (const [i, intent] of intents.entries()) {
      const kind = contentKey11(intent.key) ? 'content' : 'style';
      const { pieces, impact } = changes[i]!;
      const affected = [intent.piece, ...pieces].map(k => components.get(k) ?? '');
      if (impact) affected.push(...impact.components);
      // Una referencia externa sin componente identificable no puede pasar por encima de un bloqueo.
      const found = impact?.unknownOwner ? locks.find(lock => lock.kind === kind) : lockFor11(locks, kind, affected);
      if (found) throw new Error((kind === 'content' ? 'El contenido' : 'El estilo') + ' de ' + (found.component || 'todo el proyecto') + ' está bloqueado. No se escribió nada.');
    }
  }
  function intentsOf(raw: unknown): Intent11[] {
    if (!Array.isArray(raw) || !raw.length || raw.length > 40) throw new Error('Prepara entre 1 y 40 cambios.');
    return raw.map(v => {
      if (!v || typeof v !== 'object' || Object.keys(v).sort().join() !== 'all,key,piece,target,value' || typeof v.piece !== 'string' || typeof v.key !== 'string' ||
        typeof v.value !== 'string' || typeof v.target !== 'string' || typeof v.all !== 'boolean') throw new Error('La propuesta contiene datos incompatibles.');
      return { ...v } as Intent11;
    });
  }
  async function prepare(raw: unknown, from: Open, author: Author11, title: string): Promise<Draft11> {
    const intents = intentsOf(raw), plan = from.code.plan(intents);
    checkLocks(from.code, intents, plan.changes);
    const id = randomUUID();
    const files: Draft11['files'] = [];
    for (const [file, next] of plan.files) {
      const { hunks } = await editor.diffContent({ before: from.snapshot.files.get(file)!, after: next, relativePath: file });
      files.push({ file, lines: hunks.flatMap(h => h.lines.map(l => ({ kind: l.type === 'context' ? 'same' : l.type, text: l.content, line: l.lineNumberAfter ?? l.lineNumberBefore }))) });
    }
    tickets.set(id, { id, intents, open: from, plan, author, title });
    if (tickets.size > 30) tickets.delete(tickets.keys().next().value!);
    return { id, author, intents, changes: plan.changes, files };
  }
  const versionOf = async (file: string, sha: string) => (await editor.listHistory({ projectId, relativePath: file })).find(v => v.nextSha256 === sha)?.versionId;

  function assertActive() {
    if (!deps.alive()) throw new Error('El estudio se cerró antes de terminar.');
  }

  async function write(ticket: Ticket, plan: Plan11, title: string): Promise<Applied11> {
    const done: Applied11['files'] = [];
    const author = ticket.author.kind === 'agent' ? ticket.author.name : 'user';
    try {
      for (const [file, content] of plan.files) {
        assertActive();
        const before = ticket.open.snapshot.shas.get(file)!;
        const { document } = await editor.saveDocument({ projectId, relativePath: file, content, expectedBaseSha256: before, format: 'text', author, summary: title });
        done.push({ file, version: '', before, after: document.sha256 });
        const version = await versionOf(file, before);
        if (!version) throw new Error('No se pudo registrar la versión anterior.');
        done.at(-1)!.version = version;
      }
      assertActive();
      const record: Applied11 = { id: randomUUID(), time: Date.now(), title, author: ticket.author, undone: false, files: done };
      book.update(value => ({ ...value, history: [...value.history, record].slice(-50) }));
      return record;
    } catch {
      // Un fallo intermedio devuelve los archivos ya escritos a su versión anterior.
      const left: string[] = [];
      for (const f of done.reverse()) {
        try {
          const version = f.version || await versionOf(f.file, f.before);
          await editor.restoreVersion({ projectId, relativePath: f.file, versionId: version!, expectedCurrentSha256: f.after, author, summary: 'Reversión de un cambio incompleto' });
        } catch { left.push(f.file); }
      }
      throw new Error(left.length ? 'El cambio quedó incompleto en ' + left.length + ' archivo. Recupéralo desde el historial del proyecto.'
        : 'No se pudo escribir el cambio. Todos los archivos conservan su versión anterior.');
    }
  }
  async function apply(id: unknown, accepted: unknown): Promise<Applied11> {
    const ticket = typeof id === 'string' ? tickets.get(id) : undefined;
    if (!ticket) throw new Error('Esa propuesta ya no está disponible. Prepárala de nuevo.');
    if (!Array.isArray(accepted) || !accepted.length || new Set(accepted).size !== accepted.length ||
      accepted.some(n => !Number.isInteger(n) || n < 0 || n >= ticket.intents.length)) throw new Error('Elige al menos un cambio de la propuesta.');
    return inOrder(async () => {
      const now = read(deps.root()), seen = ticket.open.snapshot;
      if (now.shas.size !== seen.shas.size || [...now.shas].some(([file, sha]) => seen.shas.get(file) !== sha)) {
        tickets.delete(ticket.id);
        throw new Error('El proyecto cambió después de preparar la propuesta. No se escribió nada. Prepárala de nuevo.');
      }
      const intents = ticket.intents.filter((_, i) => accepted.includes(i));
      const plan = intents.length === ticket.intents.length ? ticket.plan : ticket.open.code.plan(intents);
      checkLocks(ticket.open.code, intents, plan.changes);
      const record = await write(ticket, plan, ticket.title || plan.changes.map(c => c.detail).join(' · ').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200).toWellFormed());
      tickets.delete(ticket.id);
      return record;
    });
  }
  function undo(id: unknown): Promise<Applied11> {
    return inOrder(async () => {
      assertActive();
      const record = book.read().value.history.find(h => h.id === id);
      if (!record || record.undone) throw new Error('Ese cambio ya no se puede restaurar desde aquí.');
      const now = read(deps.root());
      if (record.files.some(f => now.shas.get(f.file) !== f.after)) throw new Error('El archivo cambió después. Para no perder ese trabajo, restaura la versión desde el historial del proyecto.');
      const done: Applied11['files'] = [];
      const restore = (f: Applied11['files'][number], versionId: string, from: string) =>
        editor.restoreVersion({ projectId, relativePath: f.file, versionId, expectedCurrentSha256: from, author: 'user', summary: 'Restaurado desde LIENZO' });
      try {
        for (const f of record.files) {
          assertActive();
          await restore(f, f.version, f.after);
          done.push(f);
        }
        assertActive();
        book.update(value => ({ ...value, history: value.history.map(h => h.id === id ? { ...h, undone: true } : h) }));
      } catch {
        let left = 0;
        for (const f of done.reverse()) try { await restore(f, (await versionOf(f.file, f.after))!, f.before); } catch { left++; }
        throw new Error(left ? 'La restauración quedó incompleta. Revisa el historial del proyecto.' : 'No se pudo restaurar. Los archivos quedan como estaban.');
      }
      return { ...record, undone: true };
    });
  }

  const person: Author11 = { kind: 'person', name: 'Tú' };
  /** Al filtrar cambios se conserva la autoría del ticket. El cliente no puede asignarla ni editar la propuesta de otro. */
  function propose(raw: unknown, revision: string, original?: string) {
    const from = current(revision);
    if (original === undefined) return prepare(raw, from, person, '');
    const parent = tickets.get(original);
    if (!parent || parent.open.revision !== revision) throw new Error(fresh);
    const intents = intentsOf(raw);
    let position = 0;
    for (const row of parent.intents) {
      const want = intents[position];
      if (want && row.piece === want.piece && row.key === want.key && row.value === want.value &&
          row.target === want.target && row.all === want.all) position++;
    }
    if (position !== intents.length) throw new Error(fresh);
    return prepare(intents, parent.open, parent.author, '');
  }
  return {
    operations: {
      code: open,
      codeStamp: () => stampOf(scan(deps.root()).found),
      codePiece: (key: string, revision: string) => {
        // Con un error de sintaxis la última vista sigue disponible para consultar.
        if (good && stale.length && revision === good.revision) return good.code.inspect(String(key));
        return current(revision).code.inspect(String(key));
      },
      async codeShot(width: number, revision: string, draft?: string) {
        if (![390, 768, 1120].includes(width)) throw new Error('Elige un tamaño de vista válido.');
        if (!good || revision !== good.revision) throw new Error(fresh);
        const ticket = draft === undefined ? undefined : tickets.get(draft);
        if (draft !== undefined && !ticket) throw new Error('Esa propuesta ya no está disponible. Prepárala de nuevo.');
        return deps.capture((ticket?.plan.result ?? good.code).html(), width, deps.alive);
      },
      codePropose: propose,
      codeApply: apply,
      codeDiscard: (id: string) => { tickets.delete(id); },
      codeUndo: undo,
      codeLocks(raw: unknown) {
        const locks = parseLocks11(raw);
        return book.update(value => ({ ...value, locks })).value.locks;
      },
    },
    /** Lectura y escritura para el equipo, con las mismas comprobaciones que la persona. */
    snapshot() {
      const root = deps.root(), snapshot = read(root);
      const code = new Code11(snapshot.files, good?.code.screen ?? '', {}, good?.code);
      const view = code.view();
      if (view.problems.length) throw new Error('El código tiene un error de sintaxis. Corrígelo antes de encargar cambios.');
      return { code, snapshot, revision: snapshot.stamp } satisfies Open;
    },
    prepare, apply,
    prepareTeam: (intents: Intent11[], revision: string, name: string) =>
      prepare(intents, current(revision), { kind: 'agent', name }, ''),
    discard: (id: string) => { tickets.delete(id); },
    clear: () => tickets.clear(),
  };
}
export type CodeBridge11 = ReturnType<typeof codeBridge11>;
