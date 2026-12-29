/** Lo decide la persona. Mientras no responda, ARCONTE no busca versiones. */
export type UpdateChoice = 'ask' | 'on' | 'off';

export type UpdatePhase = 'idle' | 'checking' | 'downloading' | 'preparing' | 'ready' | 'closing';

/** Códigos: el texto lo pone la interfaz en el idioma de la persona. */
export type UpdateProblem = 'network' | 'verification' | 'space' | 'files' | 'backup';

export interface UpdateState {
  configured: boolean;
  choice: UpdateChoice;
  currentVersion: string;
  phase: UpdatePhase;
  lastCheck?: { at: string; result: 'current' | 'available' | 'failed' };
  available?: { version: string; sizeBytes: number };
  postponed: boolean;
  progress?: { received: number; total: number };
  /** Trabajo en curso que impide cerrar ARCONTE ahora. */
  busyWith: string[];
  problem?: UpdateProblem;
  outcome?: { result: 'updated' | 'incomplete'; version: string };
}

export interface DesktopUpdateApi {
  get(): Promise<UpdateState>;
  choose(choice: 'on' | 'off'): Promise<UpdateState>;
  check(): Promise<UpdateState>;
  update(): Promise<UpdateState>;
  cancel(): Promise<UpdateState>;
  later(): Promise<UpdateState>;
  dismiss(): Promise<UpdateState>;
  /** Abre en el navegador las notas de la versión anunciada o la página de descarga. */
  openNotes(): Promise<UpdateState>;
  openDownloads(): Promise<UpdateState>;
  onChange(callback: (state: UpdateState) => void): () => void;
}
