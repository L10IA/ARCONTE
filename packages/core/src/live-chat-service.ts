import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { freemem, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { LiveAgentError, oneLine, type LiveAgent, type LiveAgentOptions, type LiveClientInfo } from '../../agents/src/live-agent.ts';
import type { McpRelayLaunch } from '../../agents/src/forge-agent-launch.ts';
import type { LiveServedTool } from '../../agents/src/live-tools.ts';
import {
  maxAgents, type LiveAgentSpec, type LiveRemembered, type LiveClientView, type LiveNewAgent, type LiveProvider, type LiveSessionChange, type LiveSessionView, type LiveSetup, type LiveSkill, type LiveSummary,
} from '../../contracts/src/live-chat.ts';
import { isModelEffort } from '../../contracts/src/model-effort.ts';
import { readPossiblyEncryptedJsonFile, writePossiblyEncryptedJsonFile, type StoreSecretCipher } from '../../storage/src/store-security.ts';
import { signInMessage } from '../../contracts/src/client-problem.ts';
import { projectCheck, proposeCheck } from './live-check.ts';
import { LiveCopies, removeTree } from './live-copies.ts';
import { provideDependencies, releaseDependencies } from './live-dependencies.ts';
import type { Change11 } from './lienzo-11-live.ts';
import { coverName } from './live-permissions.ts';
import { designInstructions } from './live-prompts.ts';
import { LiveRememberedStore } from './live-remembered.ts';
import { LiveSession, LiveSessionError, type LiveCheck, type LiveDesignEdit, type LiveSessionState } from './live-session.ts';
import { activeSkills, readSkill, skillTool, type ActiveSkill, type SkillEdition } from './live-skills.ts';
import { quotaProvider, stopWorkItem, workItem, type QuotaProvider, type QuotaWorkItem, type QuotaWorkParticipant } from './quota-work.ts';

/**
 * Las conversaciones en vivo de todos los proyectos.
 *
 * Cada una ocupa su propia carpeta: el Git privado, las copias de sus agentes, sus temporales y la conversación, cifrada.
 * Se abren al consultarlas y siguen trabajando aunque la persona mire otra cosa.
 */

export interface LiveClientSource {
  name: string;
  /** Programa instalado en este equipo. */
  executable(): string | null;
  inspect(executable: string): Promise<LiveClientInfo>;
  open(options: Omit<LiveAgentOptions, 'clientVersion'>): Promise<LiveAgent>;
  /** Inicio de sesión oficial. Termina cuando la persona acaba, con o sin cuenta. */
  signIn?(executable: string, cwd: string, signal: AbortSignal): Promise<void>;
}

export interface LiveProject { id: string; name: string; root: string }

/** Lo que la persona aprueba de una vez para toda la conversación. */
export interface LiveConsent {
  kind: 'start' | 'agent' | 'check';
  project: LiveProject;
  /** `route`: el proveedor del modelo elegido, si su identificador lo dice. */
  agents: { provider: LiveProvider; client: string; model: string; account: string | null; route?: string }[];
  check: string | null;
}

/** El diseño de LIENZO del proyecto, abierto a los agentes de la conversación. */
export interface LiveDesignAccess {
  /** Herramientas para un agente. Vacío si no se le pueden dar. */
  tools(use: {
    projectId: string;
    conversation: string;
    agent: LiveAgentSpec;
    /** Copia del agente. */
    folder: string;
    /** Se cancela al cerrar su cliente. */
    signal: AbortSignal;
    note(edit: LiveDesignEdit): void;
    /** Las que van en el mismo servidor sin ser del diseño. */
    more: readonly LiveServedTool[];
  }): Promise<McpRelayLaunch[]>;
  apply(projectId: string, changes: Change11[]): Promise<{ applied: Change11[]; skipped: number }>;
}

export interface LiveChatServiceOptions {
  /** Carpeta de datos, fuera de cualquier proyecto. */
  root: string;
  cipher: StoreSecretCipher;
  /** Falla si el proyecto ya no existe. */
  project(id: string): LiveProject;
  clients: Record<LiveProvider, LiveClientSource>;
  /** `always`: vale también para las próximas conversaciones de ese proyecto. */
  consent(request: LiveConsent): Promise<boolean | 'always'>;
  /** Se empieza sin preguntar porque la persona ya lo permitió siempre: queda en el registro. Falla si ahora no se admite. */
  repeated?(request: LiveConsent): void;
  changed(change: LiveSessionChange): void;
  design?: LiveDesignAccess;
  /** Las skills y los plugins de instrucciones que la persona tiene activos para un proyecto. */
  skills?(project: LiveProject): readonly SkillEdition[];
  /** Cuánto espera, desde que se abre ARCONTE, para retirar las dependencias de las conversaciones sin usar. */
  trimAfter?: number;
}

interface Meta {
  id: string;
  projectId: string;
  check: string | null;
  updatedAt: string;
  title: string;
  agents: string[];
  damaged?: true;
}
type Saved = Pick<Meta, 'id' | 'projectId' | 'check' | 'updatedAt'> & { version: 1; state: LiveSessionState };

const fileName = 'conversacion.json', maxSaved = 8 * 1024 * 1024, freshFor = 10 * 60_000;
const isId = (value: string) => /^[a-f0-9]{10}$/.test(value);
const providers = Object.keys({ 'claude-code': 1, codex: 1, antigravity: 1, opencode: 1 } satisfies Record<LiveProvider, 1>) as LiveProvider[];

function command(value: string | null): string | null {
  const line = (value ?? '').trim();
  if (!line) return null;
  if (line.length > 400 || /[\p{Cc}\p{Cf}]/u.test(line)) throw new LiveSessionError('Escribe la comprobación en una sola línea.');
  return line;
}

function newAgent({ provider, model, effort }: LiveNewAgent): LiveNewAgent {
  if (!providers.includes(provider)) throw new LiveSessionError('Ese cliente no puede participar en el chat en vivo.');
  if (!/^[\w./:@+-]{0,160}$/.test(model) || model.startsWith('-') || effort !== undefined && !isModelEffort(effort)) throw new LiveSessionError('Elige un modelo de la lista.');
  return { provider, model, ...(effort && { effort }) };
}

/** Da a cada copia de una conversación las dependencias que le falten. Con `again` las vuelve a mirar: la copia puede ser otra. */
function preparations(projectRoot: string, folder: string, warn: (text: string) => void) {
  const ready = new Map<string, Promise<void>>();
  /** De una en una: a la vez, todas las copias las tendrían cuando la última. */
  let line = Promise.resolve();
  return (copy: string, signal: AbortSignal, again = false): Promise<void> => {
    const known = ready.get(copy);
    if (known && !again) return known;
    const work: Promise<void> = line = line
      .then(() => provideDependencies({ projectRoot, copyRoot: copy, scratch: join(folder, 'paso', basename(dirname(copy))), signal }))
      .then(({ missing }) => {
        if (missing.length) warn(`No se pudieron preparar las dependencias del proyecto (${oneLine(missing.join(', '), 120)}) para un agente. Puede tener que instalarlas en su copia.`);
      })
      .catch(() => {})
      // Si se canceló, la próxima vez se empieza de nuevo.
      .then(() => { if (signal.aborted && ready.get(copy) === work) ready.delete(copy); });
    ready.set(copy, work);
    return work;
  };
}

export class LiveChatService implements QuotaWorkParticipant {
  private readonly options: LiveChatServiceOptions;
  private readonly metas = new Map<string, Meta>();
  private readonly opening = new Map<string, Promise<LiveSession>>();
  private readonly sessions = new Map<string, LiveSession>();
  /** Conversaciones que aún se están cerrando o soltando sus dependencias: no se vuelven a abrir hasta que terminen. */
  private readonly ending = new Map<string, Promise<void>>();
  /** Dependencias de las copias de cada conversación abierta. */
  private readonly preparations = new Map<string, ReturnType<typeof preparations>>();
  private readonly known = new Map<LiveProvider, { at: number; view: Promise<LiveClientView> }>();
  private scanning?: Promise<void>;
  private readonly trimming: NodeJS.Timeout;
  /** Lo que se está soltando ahora. */
  private lightening?: Promise<void>;
  private closed = false;
  private readonly permits: LiveRememberedStore;
  private signing?: AbortController;

  constructor(options: LiveChatServiceOptions) {
    this.options = options;
    this.permits = new LiveRememberedStore(options.root, options.cipher);
    // Más tarde, para no competir con el arranque ni con la conversación que la persona vaya a abrir.
    this.trimming = setTimeout(() => void this.trim(), options.trimAfter ?? 60_000).unref();
  }

  /* ---------- Antes de empezar ---------- */

  async setup(projectId: string): Promise<LiveSetup> {
    const { root } = this.options.project(projectId);
    return { installed: providers.filter(provider => this.options.clients[provider].executable()), check: await proposeCheck(root), freeMemory: freemem() };
  }

  /** `fresh` vuelve a preguntar aunque se acabe de saber: la persona pulsó «Comprobar». */
  client(provider: LiveProvider, fresh = false): Promise<LiveClientView> {
    const known = this.known.get(provider);
    if (!fresh && known && Date.now() - known.at < freshFor) return known.view;
    const view = this.inspect(provider);
    this.known.set(provider, { at: Date.now(), view });
    // Un problema puede arreglarse en cualquier momento: se vuelve a preguntar.
    void view.then(({ problem }) => { if (problem && this.known.get(provider)?.view === view) this.known.delete(provider); });
    return view;
  }

  private async inspect(provider: LiveProvider): Promise<LiveClientView> {
    const source = this.options.clients[provider], executable = source.executable();
    if (!executable) return { problem: `${source.name} no está instalado en este equipo.`, needs: 'install', models: [] };
    const ask = () => source.inspect(executable);
    try {
      // Los clientes tardan un segundo en contestar, pero alguna vez no llegan a arrancar bien.
      const { account, models } = await ask().catch(error => { if (error instanceof LiveAgentError) throw error; return ask(); });
      // Los dos clientes que dicen su cuenta callan cuando no hay ninguna.
      if (!account && (provider === 'claude-code' || provider === 'codex')) return { problem: signInMessage(provider), needs: 'sign-in', models: [] };
      return { ...(account && { account }), models: [...models] };
    } catch (error) {
      const known = error instanceof LiveAgentError;
      return { problem: known ? error.message : `${source.name} no respondió. Ábrelo una vez y vuelve a intentarlo.`, ...(known && error.reason === 'account' && { needs: 'sign-in' as const }), models: [] };
    }
  }

  /** Un solo inicio de sesión a la vez: pedir otro cancela el anterior. */
  async signIn(provider: LiveProvider): Promise<LiveClientView> {
    if (!providers.includes(provider)) throw new LiveSessionError('Ese cliente no puede participar en el chat en vivo.');
    const source = this.options.clients[provider], executable = source.executable();
    if (!executable || !source.signIn) return this.client(provider);
    this.signing?.abort();
    const mine = this.signing = new AbortController(), cwd = await mkdtemp(join(tmpdir(), 'arconte-acceso-'));
    try { await source.signIn(executable, cwd, mine.signal); }
    catch (error) {
      if (mine.signal.aborted) throw new LiveSessionError('Se canceló el inicio de sesión.');
      if (!(error instanceof LiveAgentError)) throw new LiveSessionError(`No se pudo abrir el inicio de sesión de ${source.name}. Ábrelo desde su programa y vuelve a comprobarlo.`);
      throw error;
    } finally {
      if (this.signing === mine) this.signing = undefined;
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
    this.known.delete(provider);
    return this.client(provider);
  }
  cancelSignIn(): void { this.signing?.abort(); }

  remembered(projectId: string): LiveRemembered[] { return this.permits.list(projectId); }
  forget(id: string): void { this.permits.forget(id); }

  async skills(projectId: string): Promise<LiveSkill[]> {
    return this.activeSkills(this.options.project(projectId)).map(({ command, name, about }) => ({ command, name, about }));
  }

  /** Se miran cada vez: la persona puede activar o quitar una en cualquier momento. */
  private activeSkills(project: LiveProject): ActiveSkill[] { return activeSkills(this.options.skills?.(project) ?? []); }

  private async describe(agents: readonly LiveNewAgent[]): Promise<LiveConsent['agents']> {
    const views = new Map(await Promise.all([...new Set(agents.map(agent => agent.provider))].map(async provider => [provider, await this.client(provider)] as const)));
    return agents.map(({ provider, model }) => {
      const { problem, account, models } = views.get(provider)!;
      if (problem) throw new LiveSessionError(problem);
      const chosen = models.find(item => model ? item.id === model : item.isDefault);
      const route = /^([^/]+)\//.exec(chosen?.id ?? model)?.[1];
      return { provider, client: this.options.clients[provider].name, model: chosen?.name || model || 'Modelo predeterminado', account: account ?? null, ...(route && { route }) };
    });
  }

  /* ---------- Conversaciones ---------- */

  async list(projectId: string): Promise<LiveSummary[]> {
    await this.scan();
    // De una conversación dañada no se sabe el proyecto: se muestra en todos para poder borrarla.
    return [...this.metas.values()].filter(meta => meta.damaged || meta.projectId === projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ check: _, ...meta }) => ({ ...meta, working: this.sessions.get(meta.id)?.working ?? false }));
  }

  /** Las últimas de todos los proyectos, para volver a ellas desde cualquier pantalla. */
  async recent(limit = 40): Promise<LiveSummary[]> {
    await this.scan();
    return [...this.metas.values()].filter(meta => !meta.damaged && meta.title).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit)
      .map(({ check: _, ...meta }) => ({ ...meta, working: this.sessions.get(meta.id)?.working ?? false }));
  }

  /** Pregunta a la persona, salvo que ya lo permitiera siempre en este proyecto y con estas cuentas. */
  private async approved(request: LiveConsent): Promise<boolean> {
    const { project, agents, check } = request;
    if (agents.every(agent => this.permits.allowsAgent(project, agent)) && (!check || this.permits.allowsCheck(project, check))) {
      this.options.repeated?.(request);
      return true;
    }
    const answer = await this.options.consent(request);
    if (answer === 'always') this.permits.allow(project, agents, check);
    return !!answer;
  }

  /** `null` si la persona no lo aprobó. */
  async start(input: { projectId: string; agents: readonly LiveNewAgent[]; check: string | null }): Promise<LiveSessionView | null> {
    const project = this.options.project(input.projectId), check = command(input.check), agents = input.agents.map(newAgent);
    if (!agents.length || agents.length > maxAgents) throw new LiveSessionError(`Elige entre uno y ${maxAgents} agentes.`);
    if (!await this.approved({ kind: 'start', project, agents: await this.describe(agents), check })) return null;
    await this.scan();
    const id = randomBytes(5).toString('hex');
    this.metas.set(id, { id, projectId: project.id, check, updatedAt: new Date().toISOString(), title: '', agents: [] });
    try {
      const session = await this.hold(id, () => this.build(id));
      for (const { provider, model, effort } of agents) session.addAgent(provider, model, effort);
      session.flush();
      return session.view();
    } catch (error) {
      await this.remove(id);
      throw error;
    }
  }

  async open(id: string): Promise<LiveSessionView> { return (await this.session(id)).view(); }

  /** La conversación abierta. Si estaba cerrada, sigue donde quedó. */
  async session(id: string): Promise<LiveSession> {
    await this.scan();
    const meta = this.metas.get(id);
    if (!meta) throw new LiveSessionError('Esa conversación ya no existe.');
    if (meta.damaged) throw new LiveSessionError('No se pudo leer esta conversación. Tu carpeta sigue intacta.');
    return this.hold(id, () => this.build(id, this.read(id).state));
  }

  /** La persona aprueba al agente nuevo antes de que vea el proyecto. */
  async addAgent(id: string, input: LiveNewAgent): Promise<boolean> {
    const session = await this.session(id), agent = newAgent(input), project = this.options.project(this.metas.get(id)!.projectId);
    if (!await this.approved({ kind: 'agent', project, agents: await this.describe([agent]), check: null })) return false;
    session.addAgent(agent.provider, agent.model, agent.effort);
    return true;
  }

  async configure(id: string, agent: string, input: Pick<LiveNewAgent, 'model' | 'effort'>): Promise<void> {
    const { model, effort } = newAgent({ provider: 'codex', ...input });
    (await this.session(id)).configure(agent, model, effort);
  }

  async setCheck(id: string, value: string | null): Promise<boolean> {
    const session = await this.session(id), meta = this.metas.get(id)!, check = command(value);
    if (check === meta.check) return true;
    if (check && !await this.approved({ kind: 'check', project: this.options.project(meta.projectId), agents: [], check })) return false;
    meta.check = check;
    session.setCheck(this.checkFor(id, check));
    return true;
  }

  /** Borra la conversación y las copias. Lo que ya se unió sigue en la carpeta de la persona. */
  async remove(id: string): Promise<void> {
    await this.scan();
    if (!this.metas.delete(id)) return;
    const folder = join(this.options.root, id);
    // Para la persona ya no existe. Un agente que se estaba abriendo puede tardar en soltar su copia: no la hace esperar.
    const erased: Promise<void> = this.end(id).then(async () => {
      this.preparations.delete(id);
      // Sin su archivo, lo que otro programa no deje borrar ahora, o no dé tiempo antes de cerrar, se borra la próxima vez.
      await rm(join(folder, fileName), { force: true }).catch(() => {});
      void LiveCopies.discard(folder).catch(() => {});
      if (this.ending.get(id) === erased) this.ending.delete(id);
    });
    this.ending.set(id, erased);
  }

  /* ---------- Cierre y cuota ---------- */

  get working(): boolean { return [...this.sessions.values()].some(session => session.working); }
  get asking(): boolean { return [...this.sessions.values()].some(session => session.asking); }
  get advancing(): boolean { return [...this.sessions.values()].some(session => session.advancing); }

  /** Guarda ya lo pendiente, sin detener a nadie. */
  flush(): void { for (const session of this.sessions.values()) session.flush(); }

  /** Detiene a todos y cierra sus clientes. Al volver a abrir cada conversación, sigue donde quedó. */
  async suspend(): Promise<void> { await Promise.all([...this.opening.keys()].map(id => this.end(id))); }

  private end(id: string): Promise<void> {
    const opening = this.opening.get(id);
    if (!opening) return this.ending.get(id) ?? Promise.resolve();
    this.opening.delete(id);
    this.sessions.delete(id);
    const end = opening.then(session => session.close()).catch(() => {}).then(() => { if (this.ending.get(id) === end) this.ending.delete(id); });
    this.ending.set(id, end);
    return end;
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.trimming);
    this.signing?.abort();
    const suspended = this.suspend();
    // Soltar dependencias son cientos de megas y puede quedar a medias: se termina la próxima vez.
    await Promise.all([suspended, ...[...this.ending.values()].filter(end => end !== this.lightening)]);
  }

  activeQuotaProviders(): QuotaProvider[] {
    return [...new Set([...this.sessions.values()].flatMap(session => session.active).map(quotaProvider))];
  }

  collectQuotaWork(): QuotaWorkItem[] {
    return [...this.sessions.values()].filter(session => session.working).map(session => workItem('live-chat', session.id, 'running', { projectId: this.metas.get(session.id)!.projectId }));
  }

  async stopQuotaWork(): Promise<QuotaWorkItem[]> {
    const work = this.collectQuotaWork(), stopping = this.suspend();
    return Promise.all(work.map(item => stopWorkItem(item, async () => {
      await stopping;
      return { ...item, state: 'interrupted', outcome: 'saved', detail: 'Lo hecho sigue en la copia de cada agente. Escríbeles para continuar.' };
    })));
  }

  /* ---------- Una conversación ---------- */

  private hold(id: string, build: () => Promise<LiveSession>): Promise<LiveSession> {
    if (this.closed) return Promise.reject(new LiveSessionError('ARCONTE se está cerrando.'));
    const known = this.opening.get(id);
    if (known) return known;
    const opening = Promise.resolve(this.ending.get(id)).then(build).then(session => {
      // Pudo cerrarse todo mientras se abría.
      if (this.opening.get(id) === opening) this.sessions.set(id, session);
      return session;
    });
    this.opening.set(id, opening);
    opening.catch(() => { if (this.opening.get(id) === opening) this.opening.delete(id); });
    return opening;
  }

  private async build(id: string, saved?: LiveSessionState): Promise<LiveSession> {
    const meta = this.metas.get(id)!, folder = join(this.options.root, id);
    const project = this.options.project(meta.projectId);
    await mkdir(folder, { recursive: true });
    const copies = await LiveCopies.open({ projectRoot: project.root, storeRoot: folder });
    const provide = preparations(project.root, folder, text => session.warn(text));
    this.preparations.set(id, provide);
    /** Los agentes que recibieron las herramientas de ARCONTE. A los demás no se les habla de lo que no pueden leer. */
    const equipped = new Set<string>();
    let warned = false;
    const session: LiveSession = new LiveSession({
      id, projectId: project.id, project: project.name, copies, check: this.checkFor(id, meta.check), ...(saved && { saved }),
      design: changes => {
        if (!this.options.design) throw new LiveSessionError('LIENZO no está disponible ahora.');
        return this.options.design.apply(project.id, changes);
      },
      skills: agent => {
        if (!equipped.has(agent)) return null;
        try { return this.activeSkills(project); } catch { return null; }
      },
      remembered: key => this.permits.allowsAction(project, key),
      remember: keys => {
        try { this.permits.allowActions(project, keys, key => coverName(key.replace(/^tool /, ''))); return true; }
        catch { session.warn('No se pudo guardar ese permiso. Vale solo para esta conversación.'); return false; }
      },
      open: async (spec, { folder: cwd, ...connection }) => {
        const source = this.options.clients[spec.provider], executable = source.executable();
        if (!executable) throw new LiveAgentError('client', `No se encontró ${source.name} en este equipo.`);
        const temp = join(folder, 'temporal', spec.id);
        await mkdir(temp, { recursive: true });
        const closed = new AbortController();
        let agent: LiveAgent;
        try {
          const skill: LiveServedTool = {
            ...skillTool,
            run: input => {
              const { read, ...reply } = readSkill(this.activeSkills(project), input);
              if (read) session.noteSkill(spec.id, read);
              return reply;
            },
          };
          const mcp = await this.options.design?.tools({
            projectId: project.id, conversation: id, agent: spec, folder: cwd, signal: closed.signal, note: edit => session.noteDesign(spec.id, edit), more: [skill],
          }) ?? [];
          if (mcp.length) equipped.add(spec.id);
          else equipped.delete(spec.id);
          agent = await source.open({
            executable, cwd, temp, model: spec.model, ...(spec.effort && { effort: spec.effort }), ...connection,
            ...(mcp.length && { mcp, instructions: connection.instructions + designInstructions }),
          });
        } catch (error) { closed.abort(); throw error; }
        const close = agent.close.bind(agent);
        agent.close = () => { closed.abort(); return close(); };
        // Lo que dice el cliente ya abierto es lo más reciente.
        if (agent.models.length) this.known.set(spec.provider, { at: Date.now(), view: Promise.resolve({ ...(agent.account && { account: agent.account }), models: [...agent.models] }) });
        return agent;
      },
      prepare: (_agent, copy, signal) => provide(copy, signal, true),
      changed: change => {
        if (this.metas.get(id) !== meta) return;
        meta.title = change.title;
        meta.agents = change.agents.filter(agent => agent.status !== 'removed').map(agent => agent.name);
        this.options.changed(change);
      },
      save: state => {
        if (this.metas.get(id) !== meta) return;
        meta.updatedAt = state.items.at(-1)?.at ?? meta.updatedAt;
        meta.title = state.title;
        meta.agents = state.agents.filter(agent => !agent.removed).map(agent => agent.name);
        try { this.write(meta, state); warned = false; }
        catch {
          // Avisar también guarda: una vez basta.
          if (!warned) { warned = true; session.warn('No se pudo guardar esta conversación en el equipo. Si cierras ARCONTE ahora, se perderá lo último.'); }
        }
      },
    });
    return session;
  }

  /**
   * Las dependencias de una conversación que no se usa solo ocupan disco. Se retiran empezando por la más antigua, y
   * cada copia las recibe otra vez cuando su agente vuelve a trabajar.
   */
  private async trim(): Promise<void> {
    await this.scan();
    for (const { id, damaged } of [...this.metas.values()].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))) {
      if (this.closed) return;
      if (damaged || !this.metas.has(id) || this.opening.has(id) || this.ending.has(id)) continue;
      const work: Promise<void> = this.lighten(join(this.options.root, id)).catch(() => {}).then(() => { if (this.ending.get(id) === work) this.ending.delete(id); });
      this.ending.set(id, work);
      this.lightening = work;
      await work;
    }
  }

  private async lighten(folder: string): Promise<void> {
    // Lo que quedó a medias al cerrar.
    await removeTree(join(folder, 'paso'));
    for (const agent of await readdir(join(folder, 'copias'))) {
      for (const name of await readdir(join(folder, 'copias', agent))) {
        if (this.closed) return;
        // Un archivo que otro programa tenga abierto no impide soltar las demás.
        await releaseDependencies({ copyRoot: join(folder, 'copias', agent, name), scratch: join(folder, 'paso', agent) }).catch(() => {});
      }
    }
  }

  private checkFor(id: string, line: string | null): LiveCheck | null {
    if (!line) return null;
    const check = projectCheck(line, { temp: join(this.options.root, id, 'temporal', 'comprobacion') });
    return {
      command: line,
      run: async (copy, signal) => {
        // Sin sus dependencias, una comprobación fallaría sin motivo.
        await this.preparations.get(id)?.(copy, signal);
        return check.run(copy, signal);
      },
    };
  }

  /* ---------- En disco ---------- */

  private scan(): Promise<void> {
    return this.scanning ??= (async () => {
      const entries = await readdir(this.options.root, { withFileTypes: true }).catch(() => []);
      for (const { name } of entries.filter(entry => entry.isDirectory() && isId(entry.name))) {
        // Leerlas todas de un tirón dejaría la ventana sin responder.
        await new Promise(setImmediate);
        try {
          const { id, projectId, check, updatedAt, state } = this.read(name);
          this.metas.set(id, { id, projectId, check, updatedAt, title: state.title, agents: state.agents.filter(agent => !agent.removed).map(agent => agent.name) });
        } catch (error) {
          // Quedó a medio crear o a medio borrar: no hay conversación que conservar.
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') void LiveCopies.discard(join(this.options.root, name)).catch(() => {});
          else this.metas.set(name, { id: name, projectId: '', check: null, updatedAt: '', title: '', agents: [], damaged: true });
        }
      }
    })();
  }

  private read(id: string): Saved {
    const { raw } = readPossiblyEncryptedJsonFile(join(this.options.root, id, fileName), { cipher: this.options.cipher });
    const saved = JSON.parse(raw) as Saved;
    if (saved.version !== 1 || saved.id !== id || typeof saved.projectId !== 'string' || saved.state?.version !== 1 ||
        !Array.isArray(saved.state.agents) || !Array.isArray(saved.state.items)) throw new Error('Conversación no válida.');
    return saved;
  }

  private write({ id, projectId, check, updatedAt }: Meta, state: LiveSessionState): void {
    const { cipher, root } = this.options;
    if (!cipher.isAvailable()) throw new Error('Windows no ofrece ahora el cifrado de la cuenta.');
    let { items } = state;
    while (items.length > 1 && JSON.stringify(items).length > maxSaved) items = items.slice(Math.ceil(items.length / 2));
    writePossiblyEncryptedJsonFile(join(root, id, fileName), { version: 1, id, projectId, check, updatedAt, state: { ...state, items } } satisfies Saved, { cipher, keepBackups: 0 });
  }
}
