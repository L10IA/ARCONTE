import type { LanguageCode } from './language.ts';

export type SystemBarTheme = 'system' | 'light' | 'dark';

export interface SystemBarThemeSyncPayload {
  schemaVersion: 1;
  theme?: SystemBarTheme;
  /** Idioma con el que se abrió ARCONTE. La Barra lo usa para sus propios textos. */
  language?: LanguageCode;
  updatedAt: string;
}

export interface SystemBarThemeSyncResult {
  synced: boolean;
  path: string | null;
  status: SystemBarStatus;
}

export interface SystemBarStatus {
  available: boolean;
  running: boolean;
  executablePath: string | null;
  detail: string;
}

export type SystemBarDestination = 'home' | 'chat' | 'projects' | 'lienzo' | 'forge' | 'tasks' | 'notification-settings';

/** Main resolves this target locally. Never accepted from the native pipe. */
export interface BarChatTarget {
  projectId:string;
  client:'codex'|'claude'|'antigravity';
  threadId?:string;
  workId?:string;
  mode?:'individual'|'mentions'|'auto';
}

export interface SystemBarApi {
  testNotification?():Promise<boolean>;
  updateNotice?():Promise<{configured:boolean;version?:string}>;
  onNavigate(callback: (destination: SystemBarDestination, target?:BarChatTarget) => void): () => void;
  onActivity?(callback:()=>void):()=>void;
  getStatus(): Promise<SystemBarStatus>;
  launch(): Promise<SystemBarStatus>;
  stop(): Promise<SystemBarStatus>;
  syncTheme(theme: SystemBarTheme): Promise<SystemBarThemeSyncResult>;
}
