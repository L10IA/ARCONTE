import type { ModelEffort } from './model-effort.ts';

/** Chat en vivo con varios agentes: lo que comparten el proceso principal y la pantalla. */

export type LiveProvider = 'claude-code' | 'codex' | 'antigravity' | 'opencode';
/** Agentes que caben en una conversación. */
export const maxAgents = 8;
/** Leen un mensaje a mitad de turno. Los demás lo leen al terminar. */
export const steeringProviders: readonly LiveProvider[] = ['claude-code', 'codex'];
/** En `design`, el título dice qué hizo en LIENZO: `read`, `look`, `new` o `edit`. En `skill`, el nombre de la que leyó. */
export type LiveAction = 'read' | 'edit' | 'command' | 'search' | 'web' | 'design' | 'skill' | 'tool';

export interface LiveModel {
  id: string;
  name: string;
  /** Niveles de esfuerzo que admite, si el cliente lo dice. */
  efforts?: ModelEffort[];
  isDefault?: boolean;
}

/** Una skill que la persona tiene activa para un proyecto. Se pide en un mensaje con `/` y su `command`. */
export interface LiveSkill { command: string; name: string; about: string }

/** Tokens que un cliente dice haber gastado. `input` ya incluye `cached`, lo que su proveedor tenía leído de antes. */
export interface LiveUsage { input: number; cached: number; output: number }

export interface LiveFileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  binary?: boolean;
}

export interface LiveLeftOut {
  path: string;
  reason: 'sensitive' | 'large' | 'link' | 'repository' | 'unreadable';
}

/** Dos trabajos incompatibles que ARCONTE resolvió conservando ambos. */
export interface LiveKept {
  path: string;
  /** `edited`: uno lo borró y otro lo cambió; se conserva. `binary`: dos versiones que no se pueden mezclar. */
  reason: 'edited' | 'binary';
  /** Dónde quedó lo que no cabe en su sitio: la versión del agente o, con `edited`, lo que cambió uno en un archivo que otro movió. */
  beside?: string;
}

/** Un cambio escrito por ARCONTE en la carpeta de la persona. Cada uno se puede quitar. */
export interface LiveJoin {
  id: string;
  at: string;
  kind: 'join' | 'undo';
  /** Agente que hizo el trabajo, o `arconte` si es una retirada. */
  author: string;
  commit: string;
  parent: string;
  files: LiveFileChange[];
  kept?: LiveKept[];
  /** Uniones que esta retirada quitó. */
  covers?: string[];
  undoneBy?: string;
}

/** Por qué un agente deja de trabajar hasta que la persona decida. */
export type LivePauseReason = 'quota' | 'account' | 'model' | 'client' | 'clash' | 'check' | 'folder';

export interface LivePause {
  reason: LivePauseReason;
  message: string;
  /** Cuándo vuelve la cuota, si el cliente lo dice. */
  resetsAt?: string;
  /** Archivos en choque que esperan una decisión. */
  files?: string[];
}

export interface LiveAgentSpec {
  id: string;
  provider: LiveProvider;
  name: string;
  model: string;
  effort?: ModelEffort;
}

/** `removed`: ya no participa, pero la conversación todavía lo nombra. */
export type LiveAgentStatus = 'starting' | 'idle' | 'working' | 'joining' | 'checking' | 'paused' | 'removed';

export interface LiveAgentView extends LiveAgentSpec {
  status: LiveAgentStatus;
  pause?: LivePause;
  doing?: { action: LiveAction; title: string };
  /** Decide cómo repartir un mensaje entre el equipo. */
  splitting?: true;
  /** Trabajo de su copia que todavía no está en la carpeta. */
  pending: LiveFileChange[];
  /** Compañeros que aún trabajan en lo que a este le falta. Cuando acaben, sigue solo. */
  waits?: string[];
  /** Mensajes que leerá al terminar lo que hace. */
  queued: number;
  /** Ronda en la que trabaja o trabajó por última vez. */
  round: number;
  /** Lo gastado en toda la conversación, si su cliente lo dice. */
  usage?: LiveUsage;
}

export interface LivePart { agent: string; task: string }
/** `always`: también en las próximas conversaciones de este proyecto. */
export type LiveAnswer = 'once' | 'session' | 'always' | 'deny';
export type LivePermissionState = 'waiting' | 'once' | 'session' | 'always' | 'denied' | 'withdrawn';
/** `failing`: ya fallaba antes de unir. `slow`: no terminó a tiempo. `skipped`: la persona decidió unir sin ella. */
export type LiveCheckState = 'passed' | 'failing' | 'slow' | 'skipped';

/** `round`: el mensaje de la persona al que responde. El que abre una ronda se apunta a sí mismo. */
export type LiveItem = { id: number; at: string; round: number } & (
  /**
   * `to` vacío es todo el equipo. `waiting` son los que aún no lo han leído y `missed` los que no lo leerán.
   * En el mensaje que abre una ronda, `spent` es lo que cada agente gastó en ella y `models`, el último modelo con que respondió.
   */
  | { kind: 'person'; text: string; to: string[]; waiting: string[]; missed?: string[]; spent?: Record<string, LiveUsage>; models?: Record<string, string> }
  | { kind: 'text'; agent: string; text: string; open?: boolean }
  | { kind: 'activity'; agent: string; action: LiveAction; title: string; state: 'running' | 'done' | 'failed' }
  /** `network`: la red que pide una orden; permitirla vale para cualquier orden que use ese sitio, y por eso no se guarda. */
  /** `covers`: las herramientas que quedarían permitidas en toda la conversación, con cualquier opción. Sin ellas, solo esta petición exacta. */
  | { kind: 'permission'; agent: string; action: LiveAction; title: string; detail: string; state: LivePermissionState; covers?: string[]; network?: true }
  | { kind: 'split'; agent: string; parts: LivePart[] }
  | { kind: 'join'; agent: string; join: LiveJoin; /** Archivos en total; `join.files` lleva los primeros. */ files: number; check?: LiveCheckState }
  /**
   * Lo que un agente cambió en LIENZO durante un turno: piezas y pantallas, por identificador y nombre.
   * `kept`: piezas y pantallas que alguien cambió o usó después y se conservaron al deshacer. `settled`: ya no se puede deshacer desde aquí.
   */
  | { kind: 'design'; agent: string; added: number; changed: number; removed: number; pages: Record<string, string>; undone?: boolean; kept?: number; settled?: boolean }
  | { kind: 'notice'; agent?: string; text: string; tone: 'info' | 'warning' }
);

export interface LiveSessionView {
  id: string;
  title: string;
  agents: LiveAgentView[];
  items: LiveItem[];
  leftOut: LiveLeftOut[];
  projectId: string;
  /** Orden que comprueba cada unión. */
  check: string | null;
  /** Sube con cada cambio. Si la pantalla se salta uno, pide la conversación entera. */
  seq: number;
}

/** Lo que cambió desde `seq - 1`. */
export interface LiveSessionChange {
  id: string;
  seq: number;
  title: string;
  agents: LiveAgentView[];
  items: LiveItem[];
  leftOut?: LiveLeftOut[];
  check?: string | null;
}

/** Lo que dice de sí mismo un cliente instalado. */
export interface LiveClientView {
  /** Con qué cuenta respondería, si el cliente lo dice. */
  account?: string;
  /** Por qué no puede empezar ahora. */
  problem?: string;
  /** Lo que la persona puede hacer para arreglarlo. */
  needs?: 'install' | 'sign-in';
  models: LiveModel[];
}

export interface LiveSetup {
  installed: LiveProvider[];
  /** Orden que ya usa el proyecto para comprobarse. */
  check: string | null;
  /** Memoria libre del equipo, en bytes. */
  freeMemory: number;
}

export interface LiveNewAgent { provider: LiveProvider; model: string; effort?: ModelEffort }

/** Un permiso guardado con «siempre en este proyecto». */
export interface LiveRemembered { id: string; projectId: string; kind: 'agent' | 'check' | 'action'; label: string; at: string }

export interface LiveSummary {
  id: string;
  projectId: string;
  title: string;
  updatedAt: string;
  agents: string[];
  working: boolean;
  /** No se pudo leer: solo se puede borrar. */
  damaged?: boolean;
}

/** Las dos versiones de un choque. `null` si esa parte lo borró o no es texto. */
export interface LiveClashSides { path: string; folder: string | null; agent: string | null }
export type LiveUndoResult = { kind: 'undone' } | { kind: 'nothing' } | { kind: 'clash'; files: string[]; joinId: string };

export interface LiveChatApi {
  setup(projectId: string): Promise<LiveSetup>;
  /** Pregunta al cliente su cuenta y sus modelos. No gasta cuota. */
  client(provider: LiveProvider): Promise<LiveClientView>;
  /** Abre el inicio de sesión oficial del cliente y, al terminar, dice cómo quedó. */
  signIn(provider: LiveProvider): Promise<LiveClientView>;
  cancelSignIn(): Promise<void>;
  /** Las conversaciones más recientes de todos los proyectos. */
  recent(): Promise<LiveSummary[]>;
  /** Lo permitido siempre en un proyecto. */
  remembered(projectId: string): Promise<LiveRemembered[]>;
  forget(id: string): Promise<void>;
  /** Las skills activas de un proyecto, para elegir una al escribir. */
  skills(projectId: string): Promise<LiveSkill[]>;
  list(projectId: string): Promise<LiveSummary[]>;
  /** `null` si la persona no lo aprobó. */
  start(input: { projectId: string; agents: LiveNewAgent[]; check: string | null }): Promise<LiveSessionView | null>;
  open(id: string): Promise<LiveSessionView>;
  remove(id: string): Promise<void>;
  /** `design`: se escribe con el diseño de LIENZO delante. */
  send(id: string, text: string, to: string[], design?: boolean): Promise<void>;
  stop(id: string, agent: string): Promise<void>;
  answer(id: string, item: number, answer: LiveAnswer): Promise<void>;
  /** `false` si la persona no lo aprobó. */
  addAgent(id: string, agent: LiveNewAgent): Promise<boolean>;
  configure(id: string, agent: string, model: string, effort?: ModelEffort): Promise<void>;
  removeAgent(id: string, agent: string): Promise<void>;
  setCheck(id: string, command: string | null): Promise<boolean>;
  join(id: string, agent: string, skipCheck: boolean): Promise<void>;
  retry(id: string, agent: string): Promise<void>;
  discard(id: string, agent: string): Promise<void>;
  clash(id: string, agent: string): Promise<LiveClashSides[]>;
  settle(id: string, agent: string, path: string, side: 'folder' | 'agent'): Promise<void>;
  undo(id: string, joinIds: string[]): Promise<LiveUndoResult>;
  /** Quita de LIENZO lo que cuenta esa tarjeta, o lo vuelve a poner. */
  undoDesign(id: string, item: number): Promise<void>;
  joinPatch(id: string, joinId: string, path: string): Promise<string>;
  pendingPatch(id: string, agent: string, path: string): Promise<string>;
  onChange(listener: (change: LiveSessionChange) => void): () => void;
}
