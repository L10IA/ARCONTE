import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { lienzo11Methods, type Lienzo11Method, type Lienzo11Session } from '../../../../../packages/contracts/src/lienzo-11.ts';
import { DirectSession11, type Client11, type Model11, type Provider11, type Runner11, type Send11 } from '../../../../../packages/core/src/lienzo-11-direct.ts';
import { parseUnited, type StudioSource } from '../../../../../packages/core/src/lienzo-11-document.ts';
import type { FreeDoc } from '../../../../../packages/core/src/lienzo-11-free.ts';
import { readMarkup11, type Markup11 } from '../../../../../packages/core/src/lienzo-11-markup.ts';
import { ProjectStore11, type Base11 } from '../../../../../packages/core/src/lienzo-11-project.ts';
import { Recovery11 } from '../../../../../packages/core/src/lienzo-11-recovery.ts';
import { Sealed11 } from '../../../../../packages/core/src/lienzo-11-sealed.ts';
import { blankTaste11, parseTaste11, type Taste11 } from '../../../../../packages/core/src/lienzo-11-taste.ts';
import type { AuthorizeProjectDispatch } from '../../../../../packages/core/src/project-dispatch-broker.ts';
import { QuotaOperationTracker, quotaProvider, workItem } from '../../../../../packages/core/src/quota-work.ts';
import { assertPlainDirectory } from '../../../../../packages/storage/src/acp-workspace-store.ts';
import type { StoreSecretCipher } from '../../../../../packages/storage/src/store-security.ts';
import { workflowDelegation } from '../governance/workflow-delegation.ts';
import { blankBook11, parseBook11 } from '../../../../../packages/core/src/lienzo-11-code-book.ts';
import { codeBridge11, type Capture11, type CodeBridge11, type Lienzo11Editor } from './code.ts';
import { team11, blankLedger11, parseLedger11, type Focus11 } from '../../../../../packages/core/src/lienzo-11-team.ts';
import { deviceBridge11 } from './devices.ts';
import type { LiveDesign } from './live.ts';

const MAX_EDITABLE = 16 * 1024 * 1024;
const PREVIEW_WIDTHS = [390, 768, 1120];
const stale = 'Este estudio ya no está activo. Vuelve a abrir LIENZO 1.1 en el proyecto.';
const methods: ReadonlySet<string> = new Set(lienzo11Methods);

export interface Lienzo11Clients {
  clients(): Client11[];
  catalog(): Promise<Model11[]>;
  run: Runner11;
}
export interface Lienzo11Deps {
  dataRoot: string;
  source: StudioSource;
  cipher: StoreSecretCipher;
  getProjects(): readonly { id: string; name: string; root: string | null }[];
  authorize: AuthorizeProjectDispatch;
  /** Abre los clientes instalados en una carpeta vacía. Solo se llama cuando el estudio los pide. */
  openClients(): Lienzo11Clients;
  devices?: ReturnType<typeof deviceBridge11>;
  /** Historial y escritura segura de archivos de proyecto, compartidos con el editor de ARCONTE. */
  editor: Lienzo11Editor;
  /** Imagen de una pantalla calculada, tomada en una ventana aislada sin programas. */
  capture: Capture11;
  /** Resuelve cuando el perfil de cifrado ya está guardado en disco. Rechaza si `alive` deja de cumplirse. */
  protectedProfile(alive: () => boolean): Promise<void>;
  preview(doc: FreeDoc, width: number, alive: () => boolean): Promise<void>;
  /** Vista del HTML que la persona abrió en copia, sin programas ni red. */
  previewMarkup(page: Markup11, picked: number | undefined, width: number, alive: () => boolean): Promise<void>;
  /** Peticiones de los agentes del chat en vivo sobre el estudio abierto. */
  live?: LiveDesign;
}

interface Studio {
  owner: number;
  session: string;
  projectId: string;
  drafts: Recovery11;
  taste: Sealed11<Taste11>;
  direct: DirectSession11;
  code: CodeBridge11;
  team: ReturnType<typeof team11>;
  /** La copia local solo se sustituye después de haberla leído en esta apertura. */
  canUpdate: boolean;
  generation: number;
}

/**
 * Autoridad de LIENZO 1.1 en el proceso principal. El renderer entrega documentos e intenciones;
 * el proyecto, las rutas, los permisos y las escrituras se resuelven aquí. Hay un estudio activo.
 */
export function createLienzo11(deps: Lienzo11Deps) {
  const { source } = deps;
  const store = new ProjectStore11(deps.dataRoot, source, true);
  const devices = deps.devices ?? deviceBridge11(source, false);
  const quotaWork = new QuotaOperationTracker();
  let native: Lienzo11Clients | undefined;
  let active: Studio | undefined;
  let closing = false;
  let writing = 0;

  function project(id: unknown) {
    const found = typeof id === 'string' ? deps.getProjects().find(item => item.id === id) : undefined;
    if (!found) throw new Error('El proyecto ya no está registrado. Elige otro en LIENZO.');
    return found;
  }

  function draftRoot(projectId: string) {
    let path = deps.dataRoot;
    assertPlainDirectory(path);
    for (const name of ['lienzo-11', 'borradores', createHash('sha256').update(projectId).digest('hex')]) {
      path = join(path, name);
      mkdirSync(path, { recursive: true, mode: 0o700 });
      assertPlainDirectory(path);
    }
    return path;
  }

  const clients = () => native ??= deps.openClients();

  /** Suma al permiso de la conversación el del producto: huella exacta, proyecto, cuenta y auditoría. */
  function runner(projectId: string): Runner11 {
    return async options => {
      const { provider, model, prompt, resume } = options;
      const { root } = project(projectId);
      if (!root) throw new Error('El proyecto necesita una carpeta para enviar encargos.');
      const delegation = workflowDelegation({ projectId, projectRoot: root, model, prompt, contextMarkdown: '', readOnly: true,
        agentId: provider === 'claude' ? 'claude-code' : 'codex', sessionId: resume },
      'team-step', 'Encargo de LIENZO 1.1', deps.authorize);
      const item = workItem('lienzo-11', randomUUID(), 'running', { provider: quotaProvider(provider), projectId, model });
      return quotaWork.run(item, signal => clients().run({ ...options, signal,
        authorizeDispatch: async (account, abort, destination, effective) => {
          const own = await options.authorizeDispatch(account, abort, destination, effective);
          const product = own && await delegation.authorizeDispatch(account, abort, destination, effective);
          return own && product ? () => { own(); product(); } : null;
        },
      }), options.signal);
    };
  }

  function retire() {
    const previous = active;
    active = undefined;
    devices.revokeQR();
    if (!previous) return;
    previous.generation++;
    deps.live?.detach(previous.session);
    previous.team.retire();
    previous.code.clear();
    previous.direct.disconnect();
  }

  function operations(studio: Studio): Record<Lienzo11Method, (...args: never[]) => unknown> {
    const own = (id: unknown) => {
      if (id !== studio.projectId) throw new Error('El proyecto cambió. Vuelve a abrir el estudio.');
      return studio.projectId;
    };
    const protect = () => {
      if (!studio.canUpdate) throw new Error('No se pudo comprobar la copia local. Se conserva sin cambios.');
    };
    const { drafts, direct } = studio;
    return {
      ...devices,
      ...studio.code.operations,
      teamLedger: studio.team.ledger, teamBegin: studio.team.begin, teamTurn: studio.team.turn,
      teamStop: (id: string) => studio.team.stop(id),
      recover() {
        studio.canUpdate = false;
        const draft = drafts.read();
        studio.canUpdate = true;
        return draft;
      },
      async backup(raw: string, page: string) {
        protect();
        const ticket = ++studio.generation;
        await deps.protectedProfile(() => active === studio && studio.generation === ticket);
        if (active !== studio || studio.generation !== ticket) throw new Error('El documento cambió antes de completar la copia.');
        return drafts.write(raw, page);
      },
      clearBackup() {
        protect();
        studio.generation++;
        drafts.clear();
      },
      taste: () => studio.taste.read(),
      saveTaste: (value: unknown, revision: number) => studio.taste.write(value, revision),
      clearTaste: () => studio.taste.erase(),
      clients: () => clients().clients(),
      models: () => clients().catalog(),
      choose: (provider: Provider11, model: string, scope: string) => direct.choose(provider, model, scope, clients().clients()),
      disconnect: () => direct.disconnect(),
      send: (input: Send11) => direct.send(input),
      projects: () => [{ id: studio.projectId, name: project(studio.projectId).name, kind: 'arconte' }],
      versions: (id: unknown) => store.list(own(id)),
      async save(id: unknown, raw: string, base?: Base11) {
        const version = await store.save(own(id), raw, base);
        if (!base || base.copy) direct.disconnect();
        return version;
      },
      async open(id: unknown, documentId: string, revision: number) {
        const entry = await store.open(own(id), documentId, revision);
        direct.disconnect();
        return entry;
      },
      async preview(raw: string, width: number) {
        if (!PREVIEW_WIDTHS.includes(width) || typeof raw !== 'string') throw new Error('Elige un tamaño de vista válido.');
        await deps.preview(parseUnited(raw, source).doc, width, () => active === studio);
      },
      async previewMarkup(raw: string, picked: number | null, width: number) {
        if (!PREVIEW_WIDTHS.includes(width)) throw new Error('Elige un tamaño de vista válido.');
        const page = readMarkup11(raw);
        if (picked !== null && !page.nodes[picked]) throw new Error('Vuelve a elegir la pieza.');
        await deps.previewMarkup(page, picked ?? undefined, width, () => active === studio);
      },
      liveReady: () => deps.live?.attach(studio.session, studio.projectId),
      liveReply: (id: string, reply: string) => deps.live?.reply(studio.session, id, reply),
    };
  }

  return {
    quotaWork,
    get isOpen() { return active !== undefined || writing > 0; },
    prepareExit() {
      if (writing > 0) return false;
      closing = true;
      return true;
    },
    cancelExit() { closing = false; },
    get hasActiveWork() { return quotaWork.collectQuotaWork().length > 0; },
    start(owner: number, projectId: unknown): Lienzo11Session {
      if (closing) throw new Error(stale);
      const { id } = project(projectId);
      const folder = draftRoot(id);
      const drafts = new Recovery11(folder, source, deps.cipher);
      const taste = new Sealed11(folder, 'taste', deps.cipher, parseTaste11, blankTaste11);
      const session = randomUUID();
      const code = codeBridge11({ projectId: id, editor: deps.editor, capture: deps.capture, alive: () => active?.session === session,
        book: new Sealed11(folder, 'code', deps.cipher, parseBook11, blankBook11),
        root() {
          const { root } = project(id);
          if (!root) throw new Error('Este proyecto no tiene una carpeta de código.');
          return root;
        } });
      retire();
      // El modelo solo elige valores. El destino se resuelve de nuevo con la revisión y los bloqueos de Main.
      function editable(f: Focus11) {
        if (f.surface !== 'code') return [];
        const fields = code.operations.codePiece(f.piece, f.revision).fields.filter(field => {
          const target = field.targets[0];
          return target && target.pieces.length <= 1 && !target.elsewhere.length;
        });
        if (Object.entries(f.fields).some(([key, value]) => !fields.some(field => field.key === key && field.value === value)))
          throw Error('La pieza cambió o afecta a otras pantallas. Revisa los campos del proyecto.');
        return fields;
      }
      const team = team11({
        book: new Sealed11(folder, 'team', deps.cipher, parseLedger11, blankLedger11),
        clients: () => clients().clients(), run: runner(id), inspect: editable, discard: code.discard,
        prepare: async (f, changes, member) => {
          if (f.surface !== 'code') throw Error('Abre el código del proyecto.');
          const fields = editable(f);
          const intents = Object.entries(changes).map(([key, value]) => {
            const field = fields.find(item => item.key === key)!;
            return { piece: f.piece, key: field.key, value: String(value), target: field.targets[0]!.id, all: false };
          });
          return code.prepareTeam(intents, f.revision, member.provider + ' · ' + member.model);
        },
      });
      active = { owner, session, projectId: id, drafts, taste, code, team, direct: new DirectSession11(runner(id)), canUpdate: false, generation: 0 };
      return { session, source };
    },
    /** Una limpieza tardía de la apertura anterior no afecta a la vigente. */
    stop(owner: number, session: unknown) {
      if (active?.owner === owner && active.session === session) retire();
    },
    async call(owner: number, session: unknown, method: unknown, args: unknown): Promise<unknown> {
      if (!active || active.owner !== owner || active.session !== session) throw new Error(stale);
      if (typeof method !== 'string' || !methods.has(method) || !Array.isArray(args) || args.length > 3 ||
        args.some(value => typeof value === 'string' && value.length > MAX_EDITABLE)) throw new Error('Parámetros inválidos.');
      const studio = active;
      project(studio.projectId);
      const run = operations(studio)[method as Lienzo11Method] as (...values: unknown[]) => unknown;
      if (method !== 'codeApply' && method !== 'codeUndo') return await run(...args);
      if (closing) throw new Error(stale);
      writing++;
      try { return await run(...args); } finally { writing--; }
    },
    /** La página se recargó, navegó o falló: nada de lo concedido sigue vigente. */
    release(owner: number) { if (active?.owner === owner) retire(); },
    revokeQR: () => devices.revokeQR(),
    close: retire,
  };
}
