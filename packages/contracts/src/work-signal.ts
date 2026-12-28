import type { QuotaProvider } from './quota-checkpoint.ts';

/**
 * Lo que dice el cuadro ámbar de ARCONTE: late mientras alguien trabaja y se detiene, con contorno,
 * cuando hace falta la persona. Nunca informa de un error ni de que algo saliera bien.
 */
export type WorkSignalState = 'idle' | 'working' | 'needs';
export interface WorkSignal { state: WorkSignalState; agents: QuotaProvider[] }

export interface WorkSignalApi {
  get(): Promise<WorkSignal>;
  onChange(callback: (signal: WorkSignal) => void): () => void;
}
