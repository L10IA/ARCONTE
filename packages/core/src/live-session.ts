import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { LiveAgentError, oneLine, type LiveAgent, type LiveAgentEvent } from '../../agents/src/live-agent.ts';
import {
  maxAgents, type LiveAction, type LiveAnswer, type LiveAgentSpec, type LiveAgentStatus, type LiveAgentView, type LiveCheckState, type LiveClashSides, type LiveFileChange, type LiveItem, type LiveJoin,
  type LiveKept, type LiveLeftOut, type LivePause, type LiveProvider, type LiveSessionChange, type LiveSessionView, type LiveUsage,
} from '../../contracts/src/live-chat.ts';
import type { ModelEffort } from '../../contracts/src/model-effort.ts';
import { faultMessage } from '../../contracts/src/fault.ts';
import { invert11, tally11, type Change11 } from './lienzo-11-live.ts';
import { LiveCopiesError, type LiveCopies, type LiveReady, type LiveTouch, type LiveUndo } from './live-copies.ts';
import { projectText } from './live-paths.ts';
import { permissionKeys } from './live-permissions.ts';
import {
  broadcastMessage, checkRequest, clashRequest, parseSplit, partMessage, pendingRequest, projectOutline, recap, resumeRequest, splitRequest, takeComplete, takeoverMessage, takePending,
  teamInstructions, wholeMessage, withTeamNote, type TeamNote,
} from './live-prompts.ts';
import { askedSkills, skillList, type ActiveSkill } from './live-skills.ts';

/**
 * Una conversación con varios agentes a la vez.
 *
 * Cada agente tiene su propio bucle: lee lo que tiene pendiente, trabaja en su copia y une. Lo único que comparten es
 * la puerta de la unión, por la que pasan de uno en uno. Escribir a un agente nunca espera a otro.
 */

export type LiveCheckResult = { state: 'passed' } | { state: 'slow' } | { state: 'failed'; output: string };

export interface LiveCheck {
  /** Como la aprobó la persona. */
  command: string;
  run(folder: string, signal: AbortSignal): Promise<LiveCheckResult>;
}

export interface LiveConnection {
  folder: string;
  instructions: string;
  resume?: string;
  onEvent(event: LiveAgentEvent): void;
}

/** Un cambio que un agente ya hizo en LIENZO y las pantallas donde trabajó: identificador y nombre. */
export interface LiveDesignEdit { changes: Change11[]; pages: Record<string, string> }

export interface LiveSessionOptions {
  id: string;
  projectId: string;
  project: string;
  copies: LiveCopies;
  open(agent: LiveAgentSpec, connection: LiveConnection): Promise<LiveAgent>;
  /** Da a una copia las dependencias que le falten. El agente no lo espera. */
  prepare?(agent: string, folder: string, signal: AbortSignal): Promise<unknown>;
  check?: LiveCheck | null;
  /** Lleva unos cambios al diseño del proyecto. Lo que otros cambiaron después se conserva y se cuenta en `skipped`. */
  design?(changes: Change11[]): Promise<{ applied: Change11[]; skipped: number }>;
  /** Las skills activas de la persona. `null` si ese agente no las puede leer o ahora no se sabe cuáles son. */
  skills?(agent: string): readonly ActiveSkill[] | null;
  /** Lo permitido siempre en el proyecto, y cómo se añade. */
  remembered?(key: string): boolean;
  /** `false` si no se pudo guardar. */
  remember?(keys: readonly string[]): boolean;
  saved?: LiveSessionState;
  changed(change: LiveSessionChange): void;
  save(state: LiveSessionState): void;
  now?: () => Date;
  /** Cuánto conserva abierto el cliente de un agente libre. Al escribirle se vuelve a abrir. */
  restAfter?: number;
  /** Espera entre reintentos cuando un archivo está ocupado. */
  retryDelay?: number;
}

export interface LiveSessionState {
  version: 1;
  title: string;
  count: number;
  /** Número de la última unión contada. */
  lastJoin: number;
  /** `busy`: cerrar ARCONTE cortó lo que hacía. `finished`: le faltaba unir un turno terminado. */
  agents: (LiveAgentSpec & {
    conversation: string | null; removed?: boolean; busy?: boolean; finished?: boolean; halted?: Halted; owed?: Owed[]; incomplete?: true; halfway?: Halfway; part?: number;
    skills?: string; usage?: LiveUsage;
  })[];
  items: LiveItem[];
  allowed: string[];
  /** Cambios de las tarjetas de diseño más recientes, para poder deshacerlos. */
  designs?: [item: number, changes: Change11[]][];
}

interface Message {
  /** `split`: repartir. `fix`: arreglar un choque o una comprobación, o completar lo que esperaba a otros. */
  kind: 'person' | 'split' | 'fix';
  text: string;
  /** Resumen para el resto del equipo. */
  task: string;
  /** Mensaje de la persona del que viene. */
  item?: number;
  /** Mensaje original de un reparto. */
  request?: string;
  /** Ronda a la que pertenece. Un arreglo sigue en la del agente. */
  round?: number;
  /** Se escribió con el diseño de LIENZO delante. */
  design?: boolean;
  /** Una parte de un reparto: se empieza sola y con lo anterior ya unido. */
  apart?: true;
  /** Ya lo empezó, o va junto con otros mensajes: solo puede seguirlo él. */
  own?: true;
}

/** Una pausa que puede durar días, con lo que ese agente tenía entre manos y lo que le llegó después. */
interface Halted { pause: LivePause; cut: Message[]; inbox: Message[] }

/** `cut`: su turno se cortó solo y su parte sigue faltando. `left`: lo detuvo la persona, o ARCONTE no sabe si lo de su copia se terminó. */
type Halfway = 'cut' | 'left';

/** Lo que un agente dejó a la espera de otros en una ronda. */
interface Owed {
  round: number;
  /** Lo que falta. Vacío si ya se le devolvió. */
  text?: string;
  task: string;
  design?: boolean;
  /** Se le devolvió con otros en pausa (`some`) o con todos parados (`all`). Con `all` ya no se le devuelve nada más. */
  returned?: 'some' | 'all';
  /** Lo demás que hizo ya está en la carpeta: si después algo falla, no es por lo que falta. */
  joined?: true;
}

type TurnEnd = Extract<LiveAgentEvent, { type: 'turn' }>;
/** La unión no pasa la comprobación, y antes sí pasaba. Con `unsure` no se pudo ver. */
interface Broken { output: string; unsure?: true }

interface Turn {
  /** Un mensaje a mitad de turno puede abrir otro si llega justo al acabar: para la sesión son el mismo. */
  started: number;
  ends: TurnEnd[];
  steering: Promise<void>[];
  ring?: () => void;
  /** Su programa se cerró: no llegará ningún final más. */
  last?: boolean;
  over: boolean;
  /** La persona pidió detenerlo. */
  stopped: boolean;
  open?: number;
  /** Lo último que dijo. */
  said?: number;
  /** Tarjeta que cuenta lo que lleva hecho en LIENZO. */
  design?: number;
  /** La lista de skills que se le mandó con este turno. */
  skills?: string;
  activities: Map<string, number>;
  /** Respuesta a un reparto: se lee entera antes de mostrar nada. */
  held?: { parts: string[]; draft: string };
}

interface Member extends LiveAgentSpec {
  status: LiveAgentStatus;
  pause?: LivePause;
  conversation: string | null;
  client?: LiveAgent;
  /** Distingue los avisos del cliente actual de los de uno ya cerrado. */
  link?: object;
  inbox: Message[];
  /** Lo que hacía cuando su cliente falló. */
  cut: Message[];
  task: string;
  /** Mensaje de la persona al que responde ahora. */
  round: number;
  /** Ronda del reparto del que su copia lleva una parte sin unir. Lo que la persona le diga entretanto no cambia a quién espera. */
  part?: number;
  /** Una entrada por ronda. */
  owed: Owed[];
  /** Lo suyo no pasa la comprobación sin una parte que falta. */
  incomplete: boolean;
  /** Su copia puede guardar algo sin terminar. Solo se une si alguien lo continúa o la persona lo pide. */
  halfway?: Halfway;
  /** Se está vaciando su copia: no empieza nada hasta que termine. */
  clearing?: boolean;
  doing?: LiveAgentView['doing'];
  pending: LiveFileChange[];
  news: LiveTouch[];
  busy: boolean;
  /** Tiene un turno terminado que falta unir. */
  finished: boolean;
  /** Se cancela en cuanto la persona lo quita. */
  leaving: AbortController;
  tries: { clash: number; check: number };
  skipCheck: boolean;
  recap: boolean;
  /** Huella de la lista de skills que su conversación ya tiene. */
  skills?: string;
  usage?: LiveUsage;
  connect: boolean;
  /** Mayor que cero mientras se copian las dependencias a su carpeta. */
  preparing: number;
  loop?: Promise<void>;
  turn?: Turn;
  attention?: AbortController;
  /** Permisos en espera: elemento de la conversación → identificador del cliente. */
  asks: Map<number, string>;
  rest?: NodeJS.Timeout;
  measuring?: NodeJS.Timeout;
}

type Omitted<T> = T extends unknown ? Omit<T, 'id' | 'at' | 'round'> : never;
type ItemOf<K extends LiveItem['kind']> = Extract<LiveItem, { kind: K }>;

const dependencyFiles = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|requirements[\w.-]*\.txt|poetry\.lock|uv\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|composer\.lock|Gemfile\.lock)$/;
const maxTries = 2, maxItems = 2000, savedItems = 600, joinFiles = 200;
/** Cuánto de los diseños se conserva para deshacer, en caracteres: abierto y entre reinicios. */
const maxDesigns = 48 * 1024 * 1024, savedDesigns = 4 * 1024 * 1024;
const providers: Record<LiveProvider, { id: string; name: string }> = {
  'claude-code': { id: 'claude', name: 'Claude' }, codex: { id: 'codex', name: 'Codex' },
  antigravity: { id: 'antigravity', name: 'Antigravity' }, opencode: { id: 'opencode', name: 'OpenCode' },
};

export class LiveSessionError extends Error {}

/** Una unión a la vez. Quien espera se va si la persona le escribe. */
class Door {
  private taken = false;
  private readonly line: (() => void)[] = [];

  async enter(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    if (!this.taken) { this.taken = true; return true; }
    return new Promise(resolve => {
      const go = () => { signal?.removeEventListener('abort', leave); resolve(true); };
      const leave = () => { this.line.splice(this.line.indexOf(go), 1); resolve(false); };
      this.line.push(go);
      signal?.addEventListener('abort', leave, { once: true });
    });
  }

  leave() {
    const next = this.line.shift();
    if (next) next();
    else this.taken = false;
  }
}

const later = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

export class LiveSession {
  readonly id: string;
  private readonly options: LiveSessionOptions;
  private readonly copies: LiveCopies;
  private readonly members: Member[] = [];
  private items: LiveItem[] = [];
  private title = '';
  private count = 0;
  /** Número de la última unión que cuenta la conversación. */
  private lastJoin = 0;
  private round = 0;
  private seq = 0;
  private readonly allowed = new Set<string>();
  private readonly door = new Door();
  /** Estados de la carpeta de los que ya se sabe si pasaban la comprobación. */
  private readonly known = new Map<string, boolean>();
  private readonly ending = new AbortController();
  /** Ya se guardó por última vez: quien la vuelva a abrir parte de ahí. */
  private closed = false;
  /** Recién abierta: nadie gasta cuota hasta que la persona pide algo. */
  private asleep = false;
  private readonly dirty = new Set<number>();
  /** Lo que hay que invertir para deshacer cada tarjeta de diseño. */
  private readonly designs = new Map<number, { changes: Change11[]; size: number }>();
  private pushing?: NodeJS.Timeout;
  private saving?: NodeJS.Timeout;
  private leftOut?: LiveLeftOut[];
  private check: LiveCheck | null = null;
  private checkMoved = false;

  constructor(options: LiveSessionOptions) {
    this.id = options.id;
    this.options = options;
    this.copies = options.copies;
    this.setCheck(options.check ?? null);
    if (options.saved) this.restore(options.saved);
  }

  /* ---------- Lo que ve la pantalla ---------- */

  view(): LiveSessionView {
    return structuredClone({
      id: this.id, projectId: this.options.projectId, title: this.title, agents: this.agents(), items: this.items, leftOut: this.copies.leftOut,
      check: this.check?.command ?? null, seq: this.seq,
    });
  }

  private agents(): LiveAgentView[] {
    return this.members.map(member => {
      const { id, provider, name, model, effort, status, pause, doing, turn, pending, inbox, round, usage } = member;
      const waits = member.loop || pause ? [] : this.awaited(member).filter(other => other.loop && !other.pause).map(other => other.name);
      return {
        id, provider, name, model, ...(effort && { effort }), status, ...(pause && { pause }), ...(doing && { doing }), ...(turn?.held && { splitting: true as const }), pending,
        ...(waits.length && { waits }), queued: inbox.length, round, ...(usage && { usage }),
      };
    });
  }

  get working(): boolean { return this.members.some(member => member.loop); }
  /** Alguien avanza sin necesitar a la persona. Quien espera un permiso no cuenta. */
  get advancing(): boolean { return this.members.some(member => member.loop && !member.asks.size); }
  /** Alguien espera un permiso o que la persona resuelva un choque. */
  get asking(): boolean { return this.members.some(member => member.asks.size > 0 || member.pause?.reason === 'clash'); }
  /** Agentes que gastan cuota ahora mismo. */
  get active(): LiveProvider[] { return this.members.filter(member => member.turn).map(member => member.provider); }

  private touch(item?: number) {
    if (this.closed) return;
    if (item !== undefined) this.dirty.add(item);
    this.pushing ??= setTimeout(() => this.push(), 60).unref();
    this.saving ??= setTimeout(() => this.store(), 2000).unref();
  }

  private push() {
    clearTimeout(this.pushing);
    this.pushing = undefined;
    const items = this.items.filter(item => this.dirty.has(item.id));
    this.dirty.clear();
    const { leftOut } = this.copies, moved = leftOut !== this.leftOut;
    this.leftOut = leftOut;
    this.options.changed(structuredClone({
      id: this.id, seq: ++this.seq, title: this.title, agents: this.agents(), items, ...(moved && { leftOut }), ...(this.checkMoved && { check: this.check?.command ?? null }),
    }));
    this.checkMoved = false;
  }

  /** Guarda ya lo pendiente. */
  flush() { if (this.saving) this.store(); }
  /** Lo que estaba terminado deja de estarlo. Si el equipo se apagara antes de guardarlo, al volver se uniría. */
  private keep() { this.touch(); this.flush(); }

  private store() {
    clearTimeout(this.saving);
    this.saving = undefined;
    const items = this.items.slice(-savedItems), designs: [number, Change11[]][] = [];
    let room = savedDesigns;
    for (const [item, { changes, size }] of [...this.designs].reverse()) {
      if (size > room || item < (items[0]?.id ?? 0)) continue;
      room -= size;
      designs.unshift([item, changes]);
    }
    this.options.save({
      version: 1, title: this.title, count: this.count, lastJoin: this.lastJoin, items, allowed: [...this.allowed], ...(designs.length && { designs }),
      agents: this.members.map(({ id, provider, name, model, effort, conversation, status, busy, finished, pause, cut, inbox, owed, incomplete, halfway, part, skills, usage }) => ({
        id, provider, name, model, ...(effort && { effort }), conversation, ...(status === 'removed' && { removed: true }),
        // Un choque o una comprobación se vuelven a ver al unir. Lo demás seguiría igual después de reiniciar.
        ...(pause && !aboutJoining(pause) ? { halted: { pause, cut, inbox } }
          // También se corta quien iba a seguir con algo ya leído. Lo que no llegó a leer se dice en cada mensaje.
          : (busy || inbox.some(({ item }) => !this.find(item, 'person')?.waiting.includes(id))) && { busy: true }),
        ...((finished || aboutJoining(pause) && !halfway) && { finished: true }), ...(owed.some(({ text }) => text) && { owed }), ...(incomplete && { incomplete }), ...(halfway && { halfway }), ...(part && { part }),
        ...(skills && { skills }), ...(usage && { usage }),
      })),
    });
  }

  private add<T extends Omitted<LiveItem>>(item: T, round = this.round): Extract<LiveItem, { kind: T['kind'] }> {
    const author = 'agent' in item ? this.members.find(member => member.id === item.agent) : undefined;
    const added = { id: ++this.count, at: (this.options.now?.() ?? new Date()).toISOString(), round: author?.round || round, ...item } as unknown as Extract<LiveItem, { kind: T['kind'] }>;
    this.items.push(added);
    if (this.items.length > maxItems) this.items.splice(0, this.items.length - maxItems);
    this.touch(added.id);
    return added;
  }

  private find<K extends LiveItem['kind']>(id: number | undefined, kind: K): ItemOf<K> | undefined {
    const item = id === undefined ? undefined : this.items.findLast(entry => entry.id === id);
    return item?.kind === kind ? item as ItemOf<K> : undefined;
  }

  private member(id: string): Member {
    const member = this.members.find(entry => entry.id === id && entry.status !== 'removed');
    if (!member) throw new LiveSessionError('Ese agente ya no participa en la conversación.');
    return member;
  }

  /** Quienes siguen en la conversación. A quien la persona está quitando ya no se le da nada. */
  private get present(): Member[] { return this.members.filter(member => member.status !== 'removed' && !member.leaving.signal.aborted); }

  private nameOf(id: string): string | null { return this.members.find(entry => entry.id === id)?.name ?? null; }

  private set(member: Member, status: LiveAgentStatus, doing?: LiveAgentView['doing']) {
    member.status = status;
    member.doing = doing;
    this.touch();
  }

  /** Un aviso de ARCONTE que no pertenece a ningún agente. */
  warn(text: string) { this.add({ kind: 'notice', tone: 'warning', text }); }

  /* ---------- Lo que pide la persona ---------- */

  setCheck(check: LiveCheck | null) {
    this.check = check;
    this.known.clear();
    this.checkMoved = true;
    this.touch();
  }

  addAgent(provider: LiveProvider, model: string, effort?: ModelEffort): LiveAgentView {
    if (this.members.filter(member => member.status !== 'removed').length >= maxAgents) throw new LiveSessionError(`Una conversación admite hasta ${maxAgents} agentes.`);
    const { id, name } = providers[provider];
    // Los nombres de quienes se fueron no se reutilizan: la conversación los sigue nombrando.
    const number = this.members.filter(member => member.provider === provider).length + 1;
    const member = this.newMember({ id: number > 1 ? `${id}-${number}` : id, name: number > 1 ? `${name} ${number}` : name, provider, model, ...(effort && { effort }) });
    member.connect = true;
    this.members.push(member);
    this.wake(member);
    return this.agents().find(agent => agent.id === member.id)!;
  }

  private newMember(spec: LiveAgentSpec): Member {
    return {
      ...spec, status: 'idle', conversation: null, inbox: [], cut: [], task: '', round: 0, pending: [], news: [], busy: false, finished: false,
      tries: { clash: 0, check: 0 }, skipCheck: false, recap: false, connect: false, preparing: 0, owed: [], incomplete: false, leaving: new AbortController(), asks: new Map(),
    };
  }

  /** `to` vacío es todo el equipo. */
  send(text: string, to: readonly string[] = [], design = false): void {
    const request = text.trim();
    if (!request) return;
    const team = this.present;
    const chosen = to.length ? [...new Set(to)].map(id => this.member(id)) : team;
    if (!chosen.length) throw new LiveSessionError('Añade un agente para empezar.');
    this.title ||= oneLine(request, 60);
    // Lo que se dice a unos pocos mientras el equipo trabaja es parte de lo mismo. Lo demás empieza otra ronda.
    if (!to.length || !this.working || !this.round) this.round = this.count + 1;
    const item = this.add({ kind: 'person', text: request, to: to.length ? chosen.map(member => member.id) : [], waiting: chosen.map(member => member.id) }).id;
    const { round } = this;
    const message: Message = { kind: 'person', text: request, task: oneLine(request, 160), item, round, design };
    if (to.length || team.length === 1) for (const member of chosen) this.deliver(member, message);
    else this.toTeam({ ...message, kind: 'split', request, task: 'reparte el trabajo' });
    this.awaken();
  }

  /** La persona retoma la conversación: sigue también lo que la esperaba desde que se abrió. */
  private awaken() {
    if (!this.asleep) return;
    this.asleep = false;
    this.remind();
  }

  /** Lo reparte alguien libre. Si todos trabajan, lo reciben todos y lo nuevo lo hace uno. */
  private toTeam(message: Message): void {
    if (this.divide(message)) return;
    const team = this.present, ready = team.filter(member => !member.pause), taker = ready[0], request = message.request!;
    if (!taker) {
      // Con todos en pausa, lo reparte el primero que vuelva.
      const lead = team.find(member => aboutJoining(member.pause)) ?? team[0]!;
      this.deliver(lead, { ...message, text: splitRequest(request, lead.id, [lead], []) });
      return;
    }
    this.settleWaiting(message.item, ready);
    for (const member of ready) this.deliver(member, { ...asWritten(message), text: broadcastMessage(request, member === taker ? null : taker.name) });
  }

  /** Encarga a un agente libre que reparta un mensaje. `false` si todos trabajan o están en pausa. */
  private divide(message: Message): boolean {
    const ready = this.present.filter(member => !member.pause);
    // Quien todavía se está abriendo y no tiene nada pendiente también está libre.
    const free = ready.filter(member => !member.loop || member.status === 'starting' && !member.inbox.length);
    const lead = free[0];
    if (!lead) return false;
    const busy = ready.filter(member => !free.includes(member)).map(({ name, task }) => ({ name, task }));
    this.deliver(lead, { ...message, text: splitRequest(message.request!, lead.id, free, busy) });
    return true;
  }

  /** Detiene a un agente. Lo que lleve hecho queda en su copia, sin unir. */
  async stop(id: string): Promise<void> {
    const member = this.member(id);
    for (const message of member.inbox.splice(0)) this.missed(member, message);
    member.owed = [];
    member.finished = member.incomplete = false;
    member.halfway = 'left';
    member.attention?.abort();
    this.keep();
    const { turn, client } = member;
    if (turn) turn.stopped = true;
    if (!turn || turn.over) return;
    // Un cliente que no responde no puede impedir que la persona lo detenga.
    const forced = setTimeout(() => {
      if (turn.over) return;
      this.release(member);
      this.end(turn, { type: 'turn', status: 'interrupted' }, true);
    }, 8000).unref();
    await client?.interrupt().catch(() => {});
    void member.loop?.finally(() => clearTimeout(forced));
  }

  answer(item: number, answer: LiveAnswer): void {
    const member = this.members.find(entry => entry.asks.has(item));
    const asked = this.find(item, 'permission');
    if (!member || !asked) return;
    const permission = member.asks.get(item)!;
    member.asks.delete(item);
    asked.state = answer === 'deny' ? 'denied' : answer;
    this.touch(item);
    member.client?.answer(permission, answer !== 'deny');
    if (answer !== 'session' && answer !== 'always') return;
    const keys = this.keysOf(member, asked);
    // Una petición suelta, sin herramienta conocida, o la red de una orden nunca se guarda para otras conversaciones.
    // Lo guardado no se apunta también aquí: al retirarlo, esta conversación vuelve a preguntar.
    const kept = answer === 'always' && !!asked.covers?.length && !asked.network && !!this.options.remember?.(keys);
    if (!kept) for (const key of keys) this.allowed.add(key);
    // Las mismas preguntas de otros agentes ya tienen respuesta.
    for (const other of this.members) {
      for (const [waiting] of other.asks) {
        const same = this.find(waiting, 'permission');
        if (same && this.permits(this.keysOf(other, same), same.network)) this.answer(waiting, 'once');
      }
    }
  }

  /** Quien aprueba la comprobación permite ejecutarla sobre lo que escriban los agentes, mientras siga puesta. */
  private permits(keys: readonly string[], network = false) {
    const check = this.check ? permissionKeys('command', this.check.command) : [];
    return keys.every(key => this.allowed.has(key) || check.includes(key) || !network && !!this.options.remembered?.(key));
  }
  private keysOf(member: Member, { action, title }: { action: LiveAction; title: string }) { return permissionKeys(action, title, this.copies.folderOf(member.id)); }

  /** Une ahora lo que un agente detenido o en pausa dejó en su copia. */
  joinNow(id: string, skipCheck = false): void {
    const member = this.member(id);
    if (member.turn) throw new LiveSessionError(`${member.name} está trabajando. Su trabajo se une al terminar.`);
    this.resumeMember(member);
    member.skipCheck = skipCheck;
    member.finished = true;
    member.halfway = undefined;
    this.wake(member);
    this.awaken();
  }

  /** Vuelve a intentarlo tras una pausa. */
  retry(id: string): void {
    const member = this.member(id), { pause } = member;
    if (!pause) return;
    this.resumeMember(member);
    // La carpeta también puede fallar al empezar un turno, con algo a medias en su copia.
    if (aboutJoining(pause)) member.finished ||= !member.halfway;
    else {
      this.release(member);
      member.connect = true;
      member.inbox.unshift(...member.cut.splice(0));
    }
    this.wake(member);
    this.awaken();
  }

  /** Borra lo que un agente no ha unido y le da la carpeta como está. */
  async discard(id: string): Promise<void> {
    const member = this.member(id);
    if (member.turn) throw new LiveSessionError(`${member.name} está trabajando. Detenlo antes de descartar su trabajo.`);
    if (member.clearing) return;
    member.finished = false;
    member.halfway = 'left';
    member.clearing = true;
    member.attention?.abort();
    this.keep();
    try {
      // Una comprobación a medias devuelve a la copia lo que tenía: se vacía cuando acabe. Lo que tenga por leer lo hará con la copia limpia.
      await member.loop;
      await this.copies.reset(id);
    } catch (error) {
      member.clearing = false;
      this.wake(member);
      throw error;
    }
    member.clearing = false;
    // Lo que le faltaba era para completar lo que se descarta.
    member.owed = member.owed.filter(({ joined }) => joined);
    member.incomplete = false;
    member.halfway = member.part = undefined;
    member.pending = [];
    member.tries = { clash: 0, check: 0 };
    const { files } = this.copies.retained(id);
    if (files.length) this.add({ kind: 'notice', agent: id, tone: 'warning', text: `No se pudo descartar todo: un programa tiene abierto ${oneLine(files.join(', '), 160)} en la copia de ${member.name}. Pídele que lo cierre y lo deje como estaba. Si ese programa vuelve a escribir ahí, lo descartado puede volver con su próxima unión.` });
    if (aboutJoining(member.pause)) this.resumeMember(member);
    // Quien esperaba esto ya no tiene nada que esperar.
    this.asleep = false;
    this.remind();
    this.touch();
    this.wake(member);
  }

  clashSides(id: string): Promise<LiveClashSides[]> { return this.copies.clashSides(this.member(id).id); }

  /** La persona elige una versión. Al decidir la última, se une. */
  async settle(id: string, path: string, side: 'folder' | 'agent'): Promise<void> {
    const member = this.member(id), pause = member.pause;
    if (pause?.reason !== 'clash' || !pause.files?.includes(path)) throw new LiveSessionError('Ese choque ya está resuelto.');
    await this.copies.settle(id, path, side);
    pause.files = pause.files.filter(file => file !== path);
    this.touch();
    if (!pause.files.length) this.joinNow(id);
  }

  /** Quita uniones conservando lo demás. */
  async undo(joinIds: readonly string[]): Promise<LiveUndo> {
    const result = await this.copies.undo(joinIds);
    if (result.kind === 'undone') this.tellJoin(result.join);
    return result;
  }

  /** Cuenta una unión o una retirada, y en qué deja a las anteriores. */
  private tellJoin(join: LiveJoin, check?: LiveCheckState) {
    this.lastJoin = joinNumber(join);
    this.add({ kind: 'join', agent: join.kind === 'join' ? join.author : 'arconte', ...shownJoin(join), ...(check && { check }) });
    for (const item of this.items) {
      if (item.kind !== 'join') continue;
      const undoneBy = this.copies.joins.find(entry => entry.id === item.join.id)?.undoneBy;
      if (undoneBy === item.join.undoneBy) continue;
      item.join = { ...item.join, undoneBy };
      this.touch(item.id);
    }
  }

  /* ---------- Lo que los agentes hacen en LIENZO ---------- */

  /** Un agente cambió el diseño. Lo de un mismo turno se cuenta en una sola tarjeta. */
  noteDesign(agent: string, { changes, pages }: LiveDesignEdit): void {
    const member = this.members.find(entry => entry.id === agent);
    if (!member || !changes.length) return;
    let item = this.find(member.turn?.design, 'design');
    if (!item) {
      item = this.add({ kind: 'design', agent, added: 0, changed: 0, removed: 0, pages: {} });
      if (member.turn) member.turn.design = item.id;
    }
    const all = [...this.designs.get(item.id)?.changes ?? [], ...changes];
    this.keepDesign(item.id, all);
    Object.assign(item, tally11(all), { pages: { ...item.pages, ...pages } });
    this.touch(item.id);
  }

  /** Un agente leyó una skill. Sus demás documentos y partes no se cuentan aparte. */
  noteSkill(agent: string, title: string): void {
    const member = this.members.find(entry => entry.id === agent), turn = member?.turn, key = 'skill ' + title;
    if (!member || !turn || turn.activities.has(key)) return;
    turn.activities.set(key, this.add({ kind: 'activity', agent, action: 'skill', title, state: 'done' }).id);
    member.doing = { action: 'skill', title };
  }

  /** Quita del diseño lo que cuenta una tarjeta, o lo vuelve a poner. */
  async undoDesign(id: number): Promise<void> {
    const item = this.find(id, 'design'), known = this.designs.get(id);
    if (!item || !known || !this.options.design) throw new LiveSessionError('Ese cambio del diseño ya no se puede deshacer desde aquí.');
    // Lo que el agente haga desde ahora va en otra tarjeta, y esta no se puede tocar dos veces a la vez.
    for (const { turn } of this.members) if (turn?.design === id) turn.design = undefined;
    this.designs.delete(id);
    let left = known.changes;
    try {
      const { applied, skipped } = await this.options.design(invert11(known.changes));
      if (!applied.length) {
        throw new LiveSessionError(item.undone ? 'El diseño ha cambiado y ya no se puede volver a poner.'
          : skipped ? 'Todo lo que hizo ha cambiado después: no queda nada que deshacer.' : 'Eso ya no está en el diseño: no hay nada que deshacer.');
      }
      left = applied;
      if (item.undone) delete item.undone; else item.undone = true;
      if (skipped) item.kept = skipped; else delete item.kept;
    } finally {
      this.keepDesign(id, left);
      this.touch(id);
    }
  }

  private keepDesign(item: number, changes: Change11[]) {
    this.designs.delete(item);
    this.designs.set(item, { changes, size: JSON.stringify(changes).length });
    let total = [...this.designs.values()].reduce((sum, { size }) => sum + size, 0);
    for (const [old, { size }] of this.designs) {
      if (total <= maxDesigns) break;
      total -= size;
      this.settleDesign(old);
    }
  }

  private settleDesign(id: number) {
    this.designs.delete(id);
    const item = this.find(id, 'design');
    if (item) { item.settled = true; this.touch(id); }
  }

  joinPatch(joinId: string, path: string): Promise<string> {
    const join = this.copies.joins.find(entry => entry.id === joinId);
    if (!join) throw new LiveSessionError('Ese cambio ya no se puede consultar.');
    return this.copies.patch(path, join.parent, join.commit);
  }

  pendingPatch(id: string, path: string): Promise<string> { return this.copies.pendingPatch(this.member(id).id, path); }

  /** Cambia el modelo. La conversación sigue; se aplica en su siguiente turno. */
  configure(id: string, model: string, effort?: ModelEffort): void {
    const member = this.member(id);
    if (member.loop) throw new LiveSessionError(`${member.name} está trabajando. Cambia su modelo cuando termine.`);
    member.model = model;
    member.effort = effort;
    this.release(member);
    if (member.pause?.reason === 'model') this.retry(id);
    this.touch();
  }

  async removeAgent(id: string): Promise<void> {
    const member = this.member(id);
    member.leaving.abort();
    member.inbox.unshift(...member.cut.splice(0));
    await this.stop(id);
    const closed = this.release(member);
    if (member.turn) this.end(member.turn, { type: 'turn', status: 'interrupted' }, true);
    member.status = 'removed';
    member.pause = undefined;
    await member.loop;
    // Su programa pudo cerrarse mientras recibía algo.
    for (const message of member.cut.splice(0)) this.missed(member, message);
    this.set(member, 'removed');
    member.pending = [];
    for (const item of this.items) if (item.kind === 'person' && item.waiting.includes(id)) this.settleWaiting(item.id, this.present.filter(other => item.waiting.includes(other.id)));
    this.asleep = false;
    this.remind();
    // Mientras el cliente siga abierto, Windows no deja borrar su carpeta.
    await closed;
    await this.copies.remove(id);
  }

  async close(): Promise<void> {
    if (this.ending.signal.aborted) return;
    this.ending.abort();
    const ending: unknown[] = this.members.map(member => member.loop);
    for (const member of this.members) {
      member.attention?.abort();
      clearTimeout(member.measuring);
      ending.push(this.release(member));
      if (member.turn) this.end(member.turn, { type: 'turn', status: 'interrupted' }, true);
    }
    this.store();
    await Promise.race([Promise.allSettled(ending), later(10_000)]);
    this.push();
    this.store();
    this.closed = true;
  }

  /* ---------- Entrega de mensajes ---------- */

  private deliver(member: Member, message: Message, steer = true) {
    // Escribir a quien espera por un choque o una comprobación es decirle cómo seguir.
    if (aboutJoining(member.pause)) this.resumeMember(member);
    if (message.kind === 'person') member.tries = { clash: 0, check: 0 };
    if (!this.find(message.round, 'person')?.models?.[member.id]) this.noteModel(member, message.round);
    const { turn, client } = member;
    if (steer && turn && !turn.over && !turn.stopped && !turn.held && client?.steers && message.kind === 'person') {
      turn.steering.push(client.send(withTeamNote(message.text, { team: [], touched: [], design: message.design, ...this.skillNote(member, [message]) })).then(result => {
        if (result === 'started') turn.started++;
        member.round = message.round ?? member.round;
        this.read(member, message.item);
      }, () => { member.inbox.push(message); this.touch(); }));
      return;
    }
    member.inbox.push(message);
    if (!message.apart) member.attention?.abort();
    this.touch();
    this.wake(member);
  }

  /** Cada ronda recuerda con qué modelo respondió el agente. Si la continúa con otro, vale el último que trabajó en ella. */
  private noteModel(member: Member, round: number | undefined) {
    const asked = this.find(round, 'person');
    if (!asked || !member.model || asked.models?.[member.id] === member.model) return;
    asked.models = { ...asked.models, [member.id]: member.model };
    this.touch(asked.id);
  }

  private read(member: Member, item: number | undefined) {
    const message = this.find(item, 'person');
    // Puede quedarle otra parte del mismo mensaje.
    if (!message?.waiting.includes(member.id) || member.inbox.some(next => next.item === item)) return;
    message.waiting = message.waiting.filter(id => id !== member.id);
    this.touch(message.id);
  }

  /** Esto ya no lo leerá quien se detiene o se va. */
  private missed(member: Member, unread: Message) {
    const { kind, item } = unread, message = this.find(item, 'person');
    if (!message) return;
    // La persona quita a quien iba a repartirlo, no lo que pidió al equipo.
    if (kind === 'split' && member.leaving.signal.aborted && this.present.length) { this.toTeam(unread); return; }
    // Si quien se detiene iba a repartirlo, no lo leerá nadie.
    const lost = message.waiting.filter(id => id === member.id || kind === 'split');
    if (!lost.length) return;
    message.waiting = message.waiting.filter(id => !lost.includes(id));
    message.missed = [...message.missed ?? [], ...lost];
    this.touch(message.id);
  }

  /** Quiénes tienen todavía que leer un mensaje. Puede tocarle a alguien que llegó después. */
  private settleWaiting(item: number | undefined, readers: readonly Member[]) {
    const message = this.find(item, 'person');
    if (!message) return;
    message.waiting = readers.map(({ id }) => id);
    this.touch(message.id);
  }

  /** Dice si lo repartió. Si no, contestó o hizo el encargo directamente. */
  private distribute(lead: Member, message: Message, answer: string): boolean {
    const team = this.present.filter(member => !member.pause);
    const request = message.request!;
    const split = parseSplit(answer, lead.id, team.map(member => member.id));
    if (!split) {
      if (answer.trim()) this.add({ kind: 'text', agent: lead.id, text: answer.trim() });
      this.settleWaiting(message.item, []);
      return false;
    }
    const plain = asWritten(message);
    if (split.mode === 'each') {
      this.settleWaiting(message.item, team);
      for (const member of team) this.deliver(member, plain);
      return true;
    }
    const parts = split.mode === 'one' ? [{ agent: split.agent, task: request }] : split.parts;
    this.settleWaiting(message.item, team.filter(member => parts.some(part => part.agent === member.id)));
    this.add({ kind: 'split', agent: lead.id, parts });
    for (const { agent, task } of parts) {
      const others = parts.filter(part => part.agent !== agent).map(part => ({ name: this.nameOf(part.agent)!, task: part.task }));
      this.deliver(this.member(agent), { ...plain, text: split.mode === 'one' ? wholeMessage(request) : partMessage(request, task, others), task: oneLine(task, 160), apart: true }, false);
    }
    return true;
  }

  private splitOf(round: number | undefined) { return this.items.findLast((item): item is ItemOf<'split'> => item.kind === 'split' && item.round === round); }

  /** Los demás que llevan una parte del mismo reparto. */
  private partners(member: Member, round: number): Member[] {
    const parts = this.splitOf(round)?.parts;
    return this.present.filter(other => other !== member && parts?.some(part => part.agent === other.id));
  }

  /** Los compañeros con los que completará lo que dejó pendiente. */
  private awaited(member: Member, owed = member.owed): Member[] {
    return [...new Set(owed.flatMap(({ round, text }) => text ? this.partners(member, round) : []))];
  }

  /** Alguien acaba de quedar libre: se le da lo que no puede hacer quien está en pausa y, a cada uno, lo que dejó a la espera de los demás. */
  private remind() {
    // Al cerrarse, los que trabajan paran sin haber terminado.
    if (this.ending.signal.aborted) return;
    if (!this.asleep) for (const member of this.members) if (member.pause) this.relieve(member);
    for (const member of this.members) for (const owed of member.owed) {
      // A quien tiene algo a medias le dice la persona cómo seguir. Hasta entonces su copia no recibe lo de los demás.
      if (!owed.text || member.loop || member.clearing || undecided(member) || member.pause && !(member.incomplete && aboutJoining(member.pause)) || member.status === 'removed') continue;
      const others = this.partners(member, owed.round), stopped = others.filter(stuck);
      if (others.some(other => other.loop)) continue;
      // Con lo que ha llegado quizá ya pase. Se une antes de encargarle nada: no gasta cuota, y deja en su copia lo que le faltaba.
      if (member.incomplete && this.copies.behind(member.id)) {
        this.resumeMember(member);
        this.wake(member);
        continue;
      }
      // Una cuota puede tardar días en volver: no se la espera para lo que ya se puede hacer, ni se gasta un turno si no hay nada nuevo.
      if (this.asleep || stopped.length && (owed.returned || stopped.length === others.length)) {
        if (member.incomplete && !member.pause) this.leaveToPerson(member, stopped);
        continue;
      }
      const text = pendingRequest(owed.text, stopped.map(other => other.name));
      delete owed.text;
      owed.returned = stopped.length ? 'some' : 'all';
      // Si acabó haciendo él lo que faltaba, no hay nada que devolverle.
      if (!this.splitOf(owed.round)?.parts.some(part => part.agent !== member.id)) continue;
      this.deliver(member, { kind: 'fix', text, task: owed.task, round: owed.round, design: owed.design });
    }
  }

  /** A lo suyo le falta algo que ahora nadie está haciendo. */
  private leaveToPerson(member: Member, missing: readonly Member[]) {
    const ring = new Set([member, ...missing]);
    for (const each of ring) for (const other of this.awaited(each, unjoined(each))) if (stuck(other)) ring.add(other);
    const names = missing.map(({ name }) => name).join(' y ');
    this.pause(member, { reason: 'check', message: !missing.length ? `El trabajo de ${member.name} no pasa la comprobación al unirlo con el de los demás. Tu carpeta no cambió.`
      // Si ninguno se paró por otra causa, no hay de dónde venga lo que falta.
      : [...ring].every(each => each.incomplete) ? `${[...ring].map(({ name }) => name).join(' y ')} se necesitan entre sí para pasar la comprobación. Une de todos modos el trabajo de uno y el resto seguirá solo.`
      : `El trabajo de ${member.name} no pasa la comprobación sin la parte de ${names}, que aún no está unida. Se unirá solo cuando esté. Si no quieres esperar, pide a ${member.name} que haga también esa parte.` });
  }

  /** El equipo no espera a quien no puede seguir: si iba a repartir un mensaje, lo reparte otro. */
  private relieve(member: Member) {
    const handed = (message: Message) => message.kind === 'split' ? this.divide(message) : !aboutJoining(member.pause) && this.handOver(member, message);
    const held = member.inbox.length + member.cut.length;
    member.inbox = member.inbox.filter(message => !handed(message));
    member.cut = member.cut.filter(message => !handed(message));
    if (!held || member.inbox.length || member.cut.length) return;
    // Lo que tuviera terminado, quizá a la espera de la persona, se mirará al volver: ya no le queda nada por hacer que lo recuerde.
    if (!aboutJoining(member.pause) && !member.halfway && !member.incomplete && this.copies.copyIds.includes(member.id)) member.finished = true;
  }

  /** Si quien no puede seguir no había empezado su parte de un reparto, la hace otro. */
  private handOver(member: Member, message: Message): boolean {
    const split = this.splitOf(message.round), asked = this.find(message.item, 'person');
    const part = split?.parts.find(({ agent, task }) => agent === member.id && oneLine(task, 160) === message.task);
    if (message.kind !== 'person' || message.own || !split || !part || !asked) return false;
    // Lo que la persona le dijo solo a él no lo sabe nadie más.
    if (this.items.some(item => item.kind === 'person' && item.round === split.round && item.to.includes(member.id))) return false;
    const shared = (other: Member) => Number(other.provider === member.provider);
    // Quien la persona detuvo no vuelve a empezar por su cuenta: uniría también lo que dejó. Dos agentes del mismo cliente comparten cuenta y cuota.
    const [taker] = this.present.filter(other => other !== member && !other.pause && !(other.halfway === 'left' && undecided(other)))
      .sort((a, b) => shared(a) - shared(b) || Number(!!a.loop) - Number(!!b.loop) || a.inbox.length - b.inbox.length);
    if (!taker) return false;
    part.agent = taker.id;
    this.touch(split.id);
    asked.waiting = [...new Set([...asked.waiting.filter(id => id !== member.id), taker.id])];
    this.touch(asked.id);
    this.add({ kind: 'notice', agent: member.id, tone: 'info', text: `${taker.name} hace lo que ${member.name} no había empezado: «${oneLine(part.task, 90)}».` });
    this.deliver(taker, { ...message, text: part.task === asked.text ? wholeMessage(part.task) : takeoverMessage(asked.text, part.task, member.name), task: oneLine(part.task, 160) }, false);
    return true;
  }

  /* ---------- El bucle de cada agente ---------- */

  private wake(member: Member) {
    if (member.loop || member.pause || member.clearing || member.status === 'removed' || this.ending.signal.aborted) return;
    if (!member.connect && !member.inbox.length && !joinable(member)) return;
    clearTimeout(member.rest);
    member.loop = this.run(member).finally(() => {
      member.loop = undefined;
      member.task = '';
      if (member.status !== 'removed' && !member.pause) this.set(member, 'idle');
      this.rest(member);
      this.wake(member);
      this.remind();
    });
  }

  private async run(member: Member) {
    try {
      while (!this.ending.signal.aborted && !member.pause && !member.clearing && member.status !== 'removed') {
        const [next] = member.inbox;
        if (joinable(member) && (!next || next.apart)) await this.join(member);
        else if (next) await this.work(member);
        else if (member.connect) await this.connect(member);
        else return;
      }
    } catch (error) {
      if (this.ending.signal.aborted || member.status === 'removed') return;
      if (error instanceof LiveAgentError) this.pause(member, { reason: error.reason, message: error.message });
      else if (error instanceof LiveCopiesError) this.pause(member, { reason: 'folder', message: error.message });
      else this.pause(member, { reason: 'client', message: faultMessage(error, 'Ocurrió un error al trabajar con este agente. Vuelve a intentarlo.') });
    }
  }

  private pause(member: Member, pause: LivePause) {
    // Lo que terminó antes de quedarse sin cuota está completo: se une en cuanto vuelva.
    if (aboutJoining(pause)) member.finished = false;
    member.pause = pause;
    this.set(member, 'paused');
    this.measure(member, 0);
    // Antigravity cuenta la cuota agotada como si fuera su respuesta, y al reintentar puede pasar lo mismo: ya está dicho.
    const said = this.find(member.turn?.said, 'text'), last = this.items.findLast(item => 'agent' in item && item.agent === member.id);
    if (![said && oneLine(said.text, 400), last?.kind === 'notice' && last.text].includes(pause.message)) this.add({ kind: 'notice', agent: member.id, tone: 'warning', text: pause.message });
    this.relieve(member);
  }

  private resumeMember(member: Member) {
    // Lo que esperaba la parte de otro estaba terminado.
    if (member.incomplete) member.finished = true;
    member.pause = undefined;
    member.incomplete = false;
    member.tries = { clash: 0, check: 0 };
    if (member.status === 'paused') this.set(member, 'idle');
  }

  private async release(member: Member): Promise<void> {
    clearTimeout(member.rest);
    const { client } = member;
    member.client = undefined;
    member.link = undefined;
    this.withdraw(member);
    await client?.close().catch(() => {});
  }

  private rest(member: Member) {
    if (!member.client?.conversation || this.ending.signal.aborted) return;
    member.rest = setTimeout(() => { if (!member.loop) this.release(member); }, this.options.restAfter ?? 15 * 60_000).unref();
  }

  private async connect(member: Member): Promise<LiveAgent> {
    member.connect = false;
    if (member.client) return member.client;
    this.set(member, 'starting');
    const folder = await this.copies.create(member.id);
    member.preparing++;
    void Promise.resolve(this.options.prepare?.(member.id, folder, AbortSignal.any([this.ending.signal, member.leaving.signal]))).catch(() => {}).then(() => { member.preparing--; });
    const rules = ['AGENTS.md', 'CLAUDE.md'].filter(file => statSync(join(folder, file), { throwIfNoEntry: false })?.isFile());
    const start = async (resume: string | null) => {
      const link = member.link = {};
      const { id, provider, name, model, effort } = member;
      const client = await this.options.open({ id, provider, name, model, ...(effort && { effort }) }, {
        folder, instructions: teamInstructions(name, this.options.project, rules), ...(resume && { resume }),
        onEvent: event => { if (member.link === link) this.onEvent(member, event); },
      });
      if (member.link !== link || this.ending.signal.aborted) {
        await client.close().catch(() => {});
        throw new LiveAgentError('client', 'Se canceló la conexión.');
      }
      return client;
    };
    try { member.client = await start(member.conversation); }
    catch (error) {
      if (!member.link || !(error instanceof LiveAgentError) || error.reason !== 'client') throw error;
      // El programa puede fallar una vez al abrirse, o no conservar ya esa conversación: se abre otra y se le cuenta lo último.
      member.client = await start(null);
      member.recap = !!member.conversation;
      member.conversation = null;
      member.skills = undefined;
    }
    member.conversation = member.client.conversation ?? member.conversation;
    if (member.client.model !== member.model) member.model = member.client.model;
    this.touch();
    return member.client;
  }

  /** Un turno completo, desde lo que tiene pendiente de leer hasta que el cliente dice que acabó. */
  private async work(member: Member) {
    const client = await this.connect(member);
    member.news.push(...await this.copies.refresh(member.id));
    const { incomplete, halfway } = member;
    const left = (incomplete || halfway) && member.inbox[0]?.kind !== 'fix' ? await this.copies.leftover(member.id) : undefined;
    if (member.clearing) return;
    const messages = this.take(member);
    const first = messages[0];
    if (!first) return;
    const turn: Turn = { started: 1, ends: [], steering: [], over: false, stopped: false, activities: new Map(), ...(first.kind === 'split' && { held: { parts: [], draft: '' } }) };
    member.turn = turn;
    // Repartir no continúa lo que tenía en su copia.
    if (first.kind !== 'split') { member.incomplete = false; member.halfway = undefined; }
    /** Si falla sin haber cambiado nada, lo de su copia queda como estaba. */
    const failed = () => {
      const begun = [...turn.activities.values()].some(id => leavesTrace(this.find(id, 'activity')));
      if (begun) {
        member.finished = false;
        // Se puso a trabajar en vez de repartir. Lo repartirá otro, y nadie continuará esto.
        if (first.kind === 'split') Object.assign(member, { incomplete: false, halfway: halfway ?? (member.part ? 'cut' : 'left') });
      } else if (!turn.stopped) Object.assign(member, { incomplete, halfway });
      return begun;
    };
    member.busy = true;
    member.task = messages.at(-1)!.task;
    member.round = messages.at(-1)!.round ?? member.round;
    this.noteModel(member, member.round);
    if (first.apart || first.kind === 'fix') member.part = first.round ?? member.part;
    this.set(member, 'working');
    if (member.finished || incomplete) this.keep();
    try {
      const outline = first.kind === 'split' ? projectOutline(await this.copies.files()) : '';
      if (turn.stopped) this.end(turn, { type: 'turn', status: 'interrupted' });
      else await client.send(this.compose(member, messages.map(message => message.text).join('\n\n') + outline, {
        design: messages.some(message => message.design), unfinished: !!halfway && !!left, ...this.skillNote(member, messages, turn),
      }));
      if (first.kind !== 'split') for (const { item } of messages) this.read(member, item);
      const end = await this.turnEnd(turn);
      this.closeTurn(member, turn, end.status === 'completed');
      member.conversation = client.conversation ?? member.conversation;
      // Un turno cortado quizá no llegó a su conversación: se le vuelve a decir.
      if (end.status === 'completed') member.skills = turn.skills ?? member.skills;
      if (!turn.held && end.status !== 'failed') this.copies.told(member.id);
      // Una parte que no cambia nada también se terminó: lo que esperaba por ella se mira otra vez.
      const same = end.status === 'completed' && !!left && !(incomplete && first.apart) && left === await this.copies.leftover(member.id).catch(() => left);
      const complete = !!left && this.complete(turn);
      if (end.status === 'completed' && !turn.stopped) {
        const awaits = !turn.held && this.owe(member, turn, messages.at(-1)!);
        if (!turn.held || !this.distribute(member, first, this.told(member, [...turn.held.parts, turn.held.draft].join('\n\n')))) {
          // Contestar no termina lo que su copia tuviera a medias o esperando a otro, salvo que diga que no le falta nada suyo.
          if (same && !complete && !awaits) Object.assign(member, { incomplete, halfway });
          else { member.finished = true; member.incomplete = false; member.halfway = undefined; }
        }
      } else if (end.status === 'failed') {
        const own = failed() || messages.length > 1;
        member.cut = first.kind === 'split' ? messages : [{ ...first, text: resumeRequest(messages.map(message => message.text).join('\n\n')), ...(own && { own }) }];
        this.pause(member, { reason: end.reason, message: end.message, ...(end.resetsAt && { resetsAt: end.resetsAt }) });
      } else {
        // Un trabajo a medias no se une solo.
        if (failed() || first.kind !== 'split') { member.finished = false; member.halfway = turn.stopped ? 'left' : 'cut'; }
        if (first.kind === 'split') this.missed(member, first);
        if (!this.ending.signal.aborted && this.members.includes(member) && !member.leaving.signal.aborted) {
          this.add({ kind: 'notice', agent: member.id, ...(turn.stopped ? { tone: 'info', text: 'Lo detuviste. Lo que haya cambiado sigue en su copia, sin unir.' }
            : { tone: 'warning', text: `${member.name} detuvo su turno sin terminar. Lo que hizo sigue en su copia: escríbele cómo seguir.` }) });
        }
      }
    } catch (error) {
      this.closeTurn(member, turn, false);
      const own = failed();
      member.cut = own ? messages.map(message => ({ ...message, own })) : messages;
      throw error;
    } finally {
      member.turn = undefined;
      // Si es ARCONTE quien se cierra, al volver hay que decir que el turno se cortó.
      member.busy = this.ending.signal.aborted;
      this.measure(member, 0);
    }
  }

  private take(member: Member): Message[] {
    const { inbox } = member;
    if (inbox[0]?.kind !== 'person') return inbox.splice(0, 1);
    const end = inbox.findIndex(({ kind, apart }, i) => i > 0 && (kind !== 'person' || apart));
    return inbox.splice(0, end < 0 ? inbox.length : end);
  }

  /** Las skills que la persona pide en estos mensajes y, si el agente no la tiene ya, la lista de todas. */
  private skillNote(member: Member, messages: readonly Message[], turn?: Turn): Pick<TeamNote, 'skills' | 'asked' | 'splitting'> {
    const active = this.options.skills?.(member.id);
    if (!active) return {};
    // Quien reparte las conoce, pero las lee quien hace cada parte.
    const note = { asked: askedSkills(messages.map(({ item }) => this.find(item, 'person')?.text ?? '').join('\n'), active), ...(turn?.held && { splitting: active.length > 0 }) };
    const skills = skillList(active), print = skills && createHash('sha256').update(skills).digest('hex').slice(0, 16);
    if (!turn || print === (member.skills ?? '')) return note;
    turn.skills = print;
    return { ...note, skills };
  }

  private compose(member: Member, text: string, { unfinished, ...given }: Partial<TeamNote>): string {
    const team = this.members.filter(other => other !== member && other.status !== 'removed').map(other => ({ name: other.name, ...(other.turn && { task: other.task }), ...(other.pause && { paused: true }) }));
    const touched = member.news.splice(0).map(({ path, by }) => ({ path, by: by === member.id ? member.name : this.nameOf(by) }));
    const before = member.recap ? recap(this.items, member.id) : '';
    member.recap = false;
    // Quien reparte el trabajo todavía no ejecuta nada.
    const working = !member.turn?.held, { files, late } = this.copies.retained(member.id);
    return withTeamNote(before + text, { team, touched, ...(working && { held: files, late }), ...given, preparing: working && member.preparing > 0, unfinished: working && unfinished });
  }

  private async turnEnd(turn: Turn): Promise<TurnEnd> {
    for (;;) {
      if (turn.steering.length) await Promise.all(turn.steering.splice(0));
      else if (turn.last || turn.ends.length >= turn.started) { turn.over = true; return turn.ends.at(-1)!; }
      else await new Promise<void>(resolve => { turn.ring = resolve; });
    }
  }

  private end(turn: Turn, end: TurnEnd, last = false) {
    turn.ends.push(end);
    turn.last ||= last;
    if (end.status === 'interrupted') turn.started = turn.ends.length;
    turn.ring?.();
  }

  private closeTurn(member: Member, turn: Turn, completed: boolean) {
    turn.over = true;
    const open = this.find(turn.open, 'text');
    if (open?.open) { delete open.open; this.touch(open.id); }
    for (const id of turn.activities.values()) {
      const activity = this.find(id, 'activity');
      if (activity?.state !== 'running') continue;
      activity.state = completed ? 'done' : 'failed';
      this.touch(id);
    }
    this.withdraw(member);
  }

  /** Anota lo que dice que le falta de otro. Lo demás de su encargo está hecho. */
  private owe(member: Member, turn: Turn, { task, design }: Message): boolean {
    const said = this.find(turn.said, 'text'), { text, pending } = takePending(said?.text ?? '');
    if (!said || said.text === text) return false;
    said.text = text;
    this.touch(said.id);
    const round = member.part ?? member.round, known = member.owed.find(entry => entry.round === round);
    if (!pending || known?.returned === 'all') return !!pending;
    if (known) { known.text = pending; delete known.joined; }
    else member.owed = [...member.owed.filter(({ text }) => text), { round, text: pending, task, design }];
    return true;
  }

  /** Dice que lo que su copia guardaba no necesitaba nada más. */
  private complete({ said }: Turn): boolean {
    const item = this.find(said, 'text'), text = item && takeComplete(item.text);
    if (!item || text === undefined) return false;
    item.text = text;
    this.touch(item.id);
    return true;
  }

  private withdraw(member: Member) {
    for (const item of member.asks.keys()) {
      const asked = this.find(item, 'permission');
      if (asked) { asked.state = 'withdrawn'; this.touch(item); }
    }
    member.asks.clear();
  }

  private onEvent(member: Member, event: LiveAgentEvent) {
    const { turn } = member;
    if (event.type === 'closed') {
      this.release(member);
      // Sin turno en curso no hay nada que decir: se vuelve a abrir cuando haga falta.
      if (turn) this.end(turn, { type: 'turn', status: 'failed', reason: 'client', message: event.message }, true);
      return;
    }
    if (event.type === 'usage') { this.spend(member, event.usage); return; }
    if (!turn) return;
    if (event.type === 'turn') this.end(turn, event);
    else if (event.type === 'text') this.write(member, turn, event.text, false);
    else if (event.type === 'message') this.write(member, turn, event.text, true);
    else if (event.type === 'activity') this.act(member, turn, event);
    else if (event.type === 'permission-closed') {
      for (const [item, permission] of member.asks) {
        if (permission !== event.id) continue;
        member.asks.delete(item);
        const asked = this.find(item, 'permission');
        if (asked) asked.state = 'withdrawn';
        this.touch(item);
      }
    } else {
      const { action, title, detail } = event, keys = this.keysOf(member, event);
      if (this.permits(keys, event.network)) { member.client?.answer(event.id, true); return; }
      const covers = keys.filter(key => key.startsWith('tool ')).map(key => key.slice(5));
      member.asks.set(this.add({ kind: 'permission', agent: member.id, action, title, detail, state: 'waiting', ...(covers.length && { covers }), ...(event.network && { network: true as const }) }).id, event.id);
    }
  }

  /** Lo gastado se suma al agente y al mensaje de la persona al que responde. */
  private spend(member: Member, usage: LiveUsage) {
    member.usage = plus(member.usage, usage);
    const asked = this.find(member.round, 'person');
    if (asked) asked.spent = { ...asked.spent, [member.id]: plus(asked.spent?.[member.id], usage) };
    this.touch(asked?.id);
  }

  private write(member: Member, turn: Turn, text: string, whole: boolean) {
    if (turn.held) {
      if (whole) { turn.held.parts.push(text); turn.held.draft = ''; }
      else turn.held.draft += text;
      return;
    }
    const open = this.find(turn.open, 'text');
    if (open) {
      open.text = this.told(member, whole ? text || open.text : open.text + text, !whole);
      if (whole) { delete open.open; turn.open = undefined; }
      this.touch(open.id);
    } else if (text.trim()) {
      const added = this.add({ kind: 'text', agent: member.id, text: this.told(member, text, !whole), ...(!whole && { open: true }) });
      turn.said = added.id;
      if (!whole) turn.open = added.id;
    }
  }

  private told(member: Member, text: string, writing = false) { return projectText(text, this.copies.folderOf(member.id), writing); }

  private act(member: Member, turn: Turn, given: Extract<LiveAgentEvent, { type: 'activity' }>) {
    // Su cliente no dice qué skill leyó. Quien se la da, sí: lo cuenta `noteSkill`.
    const skill = given.action === 'tool' && /(?:^|_)skill_read$/.test(given.title);
    const event = { ...given, ...(skill ? { action: 'skill' as const, title: '' } : designAction(given)) };
    const known = this.find(turn.activities.get(event.id), 'activity');
    if (known) {
      if (event.title) { known.title = event.title; known.action = event.action; }
      known.state = event.state;
      this.touch(known.id);
    } else if (event.title) {
      turn.activities.set(event.id, this.add({ kind: 'activity', agent: member.id, action: event.action, title: event.title, state: event.state }).id);
    }
    if (event.state === 'running' && event.title) member.doing = { action: event.action, title: event.title };
    if (event.state !== 'running' && !['read', 'search', 'web', 'design', 'skill'].includes(known?.action ?? event.action)) this.measure(member);
  }

  /** Cuenta de vez en cuando lo que un agente lleva hecho, para que se vea mientras trabaja. */
  private measure(member: Member, delay = 1500) {
    if (member.measuring || this.ending.signal.aborted) return;
    member.measuring = setTimeout(async () => {
      try {
        // Mientras une, la copia pasa por estados que no son trabajo suyo.
        const pending = member.attention ? undefined : await this.copies.pending(member.id);
        if (pending && !member.attention && member.status !== 'removed') member.pending = pending;
      } catch { /* Se vuelve a contar en el siguiente cambio. */ }
      member.measuring = undefined;
      this.touch();
      // Ya se sabe si su copia guarda algo a medias: quien esperaba para saberlo sigue.
      if (member.halfway) this.remind();
    }, delay).unref();
  }

  /* ---------- Unión ---------- */

  private async join(member: Member) {
    const { signal } = member.attention = new AbortController();
    this.set(member, 'joining');
    if (!await this.door.enter(signal)) { member.attention = undefined; return; }
    try {
      let checked: { commit: string; state: LiveCheckState } | undefined;
      for (let tries = 0; !signal.aborted; tries++) {
        if (tries > 8) throw new LiveCopiesError('file-busy', 'Un programa cambia sin parar los mismos archivos de tu carpeta y no se pudo unir. Vuelve a intentarlo cuando termine.');
        const plan = await this.patiently(signal, () => this.copies.plan(member.id, member.name, folder => !!this.check && !member.skipCheck && this.known.get(folder) === true));
        // La persona escribió o detuvo al agente: su trabajo sigue en la copia y se unirá después.
        if (signal.aborted) return;
        if (plan.kind === 'nothing') { this.joined(member); return; }
        if (plan.kind === 'clash' || plan.kind === 'unresolved') {
          this.clash(member, plan.files, plan.kind === 'clash' ? plan : null);
          return;
        }
        member.news.push(...plan.touched);
        // Quien guarda sin parar no deja la unión esperando para siempre: a la tercera entra, y no se dice que se comprobó.
        if (this.check && !member.skipCheck && tries < 3) {
          const current = this.check;
          this.set(member, 'checking', { action: 'command', title: current.command });
          const result = await this.verify(member, plan, current, signal);
          if (!result) return;
          if (typeof result !== 'string') { this.broken(member, current.command, result); return; }
          checked = { commit: plan.commit, state: result };
          this.set(member, 'joining');
        }
        const joined = await this.patiently(signal, () => this.copies.apply(member.id, plan));
        // La persona guardó entretanto algo que esta unión también cambia: se vuelve a preparar con lo suyo.
        if (!joined) continue;
        const check = member.skipCheck && this.check ? 'skipped' : checked?.commit === joined.commit ? checked.state : undefined;
        if (check === 'passed') this.known.set(joined.commit, true);
        this.tellJoin(joined, check);
        this.joined(member);
        if (await this.needsInstall(joined)) {
          this.add({ kind: 'notice', agent: member.id, tone: 'info', text: `${member.name} cambió las dependencias del proyecto. Instálalas en tu carpeta para usar lo que unió.` });
        }
        return;
      }
    } catch (error) {
      // La persona escribió o lo detuvo: su trabajo sigue en la copia y se intentará unir después.
      if (!signal.aborted) throw error;
    } finally {
      member.attention = undefined;
      this.door.leave();
      this.touch();
    }
  }

  /** Un antivirus o un programa que se está cerrando retienen un archivo solo un momento. */
  private async patiently<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    for (let busy = 1; ; busy++) {
      try { return await run(); }
      catch (error) {
        if (!(error instanceof LiveCopiesError) || error.code !== 'file-busy' || busy > 3) throw error;
        await later((this.options.retryDelay ?? 2000) * busy);
        if (signal.aborted) throw error;
      }
    }
  }

  /** ARCONTE une archivos, no instala paquetes: eso ejecuta programas de terceros en la carpeta de la persona. */
  private async needsInstall({ files, parent, commit }: LiveJoin): Promise<boolean> {
    for (const { path } of files) {
      if (dependencyFiles.test(path)) return true;
      // Los guiones también viven en `package.json`: solo cuenta un paquete con su versión.
      if (/(?:^|\/)package\.json$/.test(path) && /^\+\s*"[^"]+":\s*"(?:[\^~<>=*]|\d|latest|npm:|file:|git|https?:)/m.test(await this.copies.patch(path, parent, commit).catch(() => ''))) return true;
    }
    return false;
  }

  private joined(member: Member) {
    member.finished = member.incomplete = false;
    // Lo que había terminado comparte copia con el turno que se le cortó: esa parte sigue faltando.
    if (member.halfway !== 'cut') member.halfway = member.part = undefined;
    member.skipCheck = false;
    member.tries = { clash: 0, check: 0 };
    member.pending = [];
    for (const owed of member.owed) owed.joined = true;
  }

  private clash(member: Member, files: string[], found: { touched: LiveTouch[]; kept?: LiveKept[] } | null) {
    const touched = found?.touched;
    member.finished = false;
    if (this.asleep || member.tries.clash >= maxTries) {
      this.pause(member, { reason: 'clash', files, message: `${member.name} no pudo integrar su trabajo con el de los demás. Elige qué versión conservar o escríbele cómo resolverlo.` });
      return;
    }
    member.tries.clash++;
    // Sin nombre, quien cambió esas líneas fue la persona.
    const others = new Set(touched?.filter(item => files.includes(item.path)).map(item => this.nameOf(item.by)));
    const agents = [...others].filter(name => name !== null), mine = others.has(null);
    if (touched) {
      member.news.push(...touched);
      const theirs = [agents.length && `el de ${agents.join(' y ')}`, mine && 'el tuyo'].filter(Boolean).join(' y ') || 'el de los demás';
      this.add({ kind: 'notice', agent: member.id, tone: 'info', text: `${member.name} integra su trabajo con ${theirs}: cambiaron las mismas líneas en ${oneLine(files.join(', '), 160)}.` });
    }
    const kept = found?.kept?.filter(item => item.reason === 'edited').map(item => item.beside ?? item.path);
    member.inbox.unshift({ kind: 'fix', text: clashRequest(files, [...agents, ...(mine ? ['la persona'] : [])], !touched, kept), task: member.task });
  }

  private broken(member: Member, command: string, { output, unsure }: Broken) {
    member.finished = false;
    const owing = unjoined(member), awaited = this.awaited(member, owing), part = member.part ?? member.round;
    // Le queda otra parte del mismo reparto, que puede ser justo lo que falta: la hace y se une todo junto.
    if (member.inbox.some(({ apart, round }) => apart && (round === part || owing.some(owed => owed.round === round)))) {
      member.finished = member.incomplete = true;
      return;
    }
    // Ya dijo que le falta la parte de otro: no es suyo corregirlo. Lo que siga lo decide `remind`.
    if (awaited.some(other => other.loop || stuck(other))) {
      const late = awaited.filter(other => other.loop).map(other => other.name);
      member.incomplete = true;
      if (late.length) this.add({ kind: 'notice', agent: member.id, tone: 'info', text: `La comprobación falla sin la parte de ${late.join(' y ')}. El trabajo de ${member.name} se unirá cuando esté.` });
      this.measure(member, 0);
      return;
    }
    if (this.asleep || member.tries.check >= maxTries) {
      if (unsure) this.pause(member, { reason: 'check', message: `El trabajo de ${member.name} no pasa la comprobación. Quizá ya fallaba antes: no se pudo mirar, porque un programa tiene abierto un archivo de su copia. Tu carpeta no cambió.` });
      else this.leaveToPerson(member, []);
      return;
    }
    member.tries.check++;
    this.add({ kind: 'notice', agent: member.id, tone: 'info', text: `La comprobación falla al unir el trabajo de ${member.name}. Lo corrige antes de que llegue a tu carpeta.` });
    const check = checkRequest(command, output, this.partners(member, part).some(other => other.loop || stuck(other)), unsure);
    // Lo que esperaba ya está: lo completa en el mismo turno.
    const pending = owing.map(owed => pendingRequest(owed.text!, []));
    for (const owed of owing) { delete owed.text; owed.returned = 'all'; }
    member.inbox.unshift({ kind: 'fix', text: [...pending, check].join('\n\n'), task: member.task });
  }

  /** `undefined` si se cortó. */
  private async verify(member: Member, plan: LiveReady, check: LiveCheck, signal: AbortSignal): Promise<LiveCheckState | Broken | undefined> {
    const stop = AbortSignal.any([signal, this.ending.signal]);
    const folder = this.copies.folderOf(member.id);
    const result = await check.run(folder, stop);
    if (result.state !== 'failed' && !stop.aborted) return result.state;
    // Lo que dejó la comprobación no es trabajo del agente.
    await this.patiently(stop, () => this.copies.tidy(member.id, plan));
    if (stop.aborted || result.state !== 'failed') return undefined;
    const passed = this.known.get(plan.from);
    if (passed !== undefined) return passed ? { output: result.output } : 'failing';
    let before: LiveCheckResult;
    try { before = await this.patiently(stop, () => this.copies.before(member.id, plan, () => check.run(folder, stop))); }
    catch (error) {
      // Un programa suyo retiene algo que cambió, y no se puede ver si ya fallaba sin ello. El agente tiene que saberlo igual.
      if (stop.aborted || !(error instanceof LiveCopiesError) || error.code !== 'file-busy') throw error;
      return { output: result.output, unsure: true };
    }
    if (stop.aborted) return undefined;
    this.known.set(plan.from, before.state === 'passed');
    return before.state === 'passed' ? { output: result.output } : 'failing';
  }

  /* ---------- Entre reinicios ---------- */

  private restore(saved: LiveSessionState) {
    this.asleep = true;
    this.title = saved.title;
    this.count = saved.count;
    for (const key of saved.allowed) this.allowed.add(key);
    for (const [item, changes] of saved.designs ?? []) this.designs.set(item, { changes, size: JSON.stringify(changes).length });
    /** Lo que cada agente en pausa todavía tiene por leer. */
    const kept = saved.agents.flatMap(({ id, halted }) => [...halted?.cut ?? [], ...halted?.inbox ?? []].map(({ kind, item }) => ({ id, kind, item })));
    this.items = saved.items.map(item => {
      if (item.kind === 'design' && !this.designs.has(item.id)) return { ...item, settled: true };
      if (item.kind === 'text') return { ...item, open: undefined };
      if (item.kind === 'activity' && item.state === 'running') return { ...item, state: 'failed' };
      if (item.kind === 'permission' && item.state === 'waiting') return { ...item, state: 'withdrawn' };
      if (item.kind === 'person' && item.waiting.length) {
        // Lo que está por repartir puede tocarle a cualquiera.
        const waiting = item.waiting.filter(id => kept.some(message => message.item === item.id && (message.id === id || message.kind === 'split'))), lost = item.waiting.filter(id => !waiting.includes(id));
        return { ...item, waiting, ...(lost.length && { missed: [...item.missed ?? [], ...lost] }) };
      }
      return item;
    });
    this.round = Math.max(0, ...this.items.map(item => item.round));
    this.lastJoin = saved.lastJoin;
    // Lo que se unió justo antes de cerrarse ARCONTE, o al terminar una unión a medias.
    const late = this.copies.joins.filter(join => joinNumber(join) > saved.lastJoin);
    for (const { conversation, removed, busy, finished, halted, owed, incomplete, halfway, part, skills, usage, ...spec } of saved.agents) {
      const member = Object.assign(this.newMember(spec), { conversation, skills, usage });
      this.members.push(member);
      member.round = this.items.findLast(item => 'agent' in item && item.agent === member.id)?.round ?? 0;
      if (removed) {
        member.status = 'removed';
        // Se cerró antes de que terminara su programa, y Windows no dejaba borrar su carpeta.
        if (this.copies.copyIds.includes(member.id)) void this.copies.remove(member.id).catch(() => {});
        continue;
      }
      member.owed = owed ?? [];
      member.part = part;
      const copied = this.copies.copyIds.includes(member.id);
      member.incomplete = copied && !!incomplete;
      member.halfway = !copied ? undefined : busy ? 'cut' : halfway ?? (halted || finished || incomplete ? undefined : 'left');
      if (late.some(join => join.author === member.id)) { member.halfway = undefined; this.joined(member); }
      else if (busy) this.add({ kind: 'notice', agent: member.id, tone: 'info', text: `ARCONTE se cerró mientras ${member.name} trabajaba. Lo que hizo sigue en su copia: escríbele para que continúe.` });
      if (halted) Object.assign(member, halted, { status: 'paused' });
      if (!copied) continue;
      this.measure(member, 0);
      // Lo que terminó antes comparte copia con lo que se cortó.
      member.finished = !!finished && !busy;
      this.wake(member);
    }
    for (const join of late) this.tellJoin(join);
    for (const member of this.members) {
      if (!member.incomplete || member.pause) continue;
      // Quien esperaba a otro no sigue solo al volver: gastaría cuota sin que nadie lo pida. Si ya llegó, solo falta unirlo.
      if (!this.copies.behind(member.id)) { this.leaveToPerson(member, this.awaited(member, unjoined(member)).filter(stuck)); continue; }
      this.resumeMember(member);
      this.wake(member);
    }
  }
}

/** Se paró al unir lo que hizo, no por su cliente: sigue en cuanto la persona decide. */
function aboutJoining(pause: LivePause | undefined): boolean { return !!pause && ['clash', 'check', 'folder'].includes(pause.reason); }

/** Lo que la persona escribió a todo el equipo, sin el encargo de repartirlo. */
const asWritten = ({ request, item, round, design }: Message): Message => ({ kind: 'person', text: request!, task: oneLine(request!, 160), item, round, design });

/** Terminó y no le falta nada que se sepa. */
const joinable = ({ finished, incomplete }: Member) => finished && !incomplete;

/** Su copia guarda algo a medias, o aún no se sabe: ni se une ni recibe lo de los demás hasta que la persona decida. */
const undecided = ({ halfway, pending, measuring }: Member) => halfway === 'cut' || !!halfway && (!!measuring || pending.length > 0);

/** No va a terminar su parte por sí solo. */
const stuck = ({ pause, incomplete, halfway }: Member) => !!pause || incomplete || halfway === 'cut';

/** Lo que explica que lo suyo falle: ni se le ha devuelto ni está unido lo demás. */
const unjoined = ({ owed }: Member) => owed.filter(({ text, joined }) => text && !joined);

/** Mirar no deja nada a medias. */
function leavesTrace(activity: ItemOf<'activity'> | undefined): boolean {
  return !!activity && !(['read', 'search', 'web', 'skill'].includes(activity.action) || activity.action === 'design' && ['read', 'look'].includes(activity.title));
}

/** Las herramientas de LIENZO se muestran como trabajo en el diseño. */
function designAction({ action, title }: { action: LiveAction; title: string }): { action: LiveAction; title: string } | undefined {
  const tool = action === 'tool' ? /(?:^|_)lienzo_(read|look|new|edit)$/.exec(title)?.[1] : undefined;
  return tool ? { action: 'design', title: tool } : undefined;
}

const joinNumber = ({ id }: LiveJoin) => Number(id.slice(1));

const plus = (one: LiveUsage | undefined, two: LiveUsage): LiveUsage =>
  one ? { input: one.input + two.input, cached: one.cached + two.cached, output: one.output + two.output } : two;

function shownJoin(join: LiveJoin): { join: LiveJoin; files: number } {
  return { join: { ...join, files: join.files.slice(0, joinFiles) }, files: join.files.length };
}
