import type { FreeDoc } from '../../core/src/lienzo-11-free.ts';
import type { Change11 } from '../../core/src/lienzo-11-live.ts';
import type { StudioSource } from '../../core/src/lienzo-11-document.ts';
import type { LiveProvider } from './live-chat.ts';

/** Operaciones del estudio 1.1 que admite el proceso principal. Es una lista cerrada. */
export const lienzo11Methods = [
  'networks', 'shareQR', 'qrStatus', 'revokeQR', 'recover', 'backup', 'clearBackup',
  'clients', 'models', 'choose', 'disconnect', 'send', 'projects', 'versions', 'save', 'open', 'preview', 'previewMarkup',
  'teamLedger', 'teamBegin', 'teamTurn', 'teamStop',
  'taste', 'saveTaste', 'clearTaste',
  'code', 'codeStamp', 'codePiece', 'codeShot', 'codePropose', 'codeApply', 'codeDiscard', 'codeUndo', 'codeLocks',
  'liveReady', 'liveReply',
] as const;
export type Lienzo11Method = typeof lienzo11Methods[number];

export interface Lienzo11Session {
  /** Identifica la apertura vigente. Cambia al abrir otro proyecto o recargar la ventana. */
  session: string;
  source: StudioSource;
}

/** Un agente del chat en vivo que trabaja en el diseño. */
export interface Lienzo11Agent { id: string; name: string; provider: LiveProvider }
/** Imagen de la copia de un agente, tal como está en el archivo, o por qué no se puede usar. */
export type Lienzo11Photo = { data: Uint8Array; type: string } | { problem: string };

/** Lo que el proceso principal pide a la ventana. El estudio abierto es el único que cambia el diseño. */
export type Lienzo11Ask =
  /** Abre LIENZO 1.1 en ese proyecto, aunque la persona esté en otra sección. */
  | { kind: 'open'; projectId: string }
  | { kind: 'tool'; session: string; id: string; agent: Lienzo11Agent; tool: string; input: unknown; photos: [file: string, photo: Lienzo11Photo][] }
  /** La persona quita o repone lo que hizo un agente. */
  | { kind: 'apply'; session: string; id: string; changes: Change11[] };

/** Por qué la ventana no abre el estudio: la persona mira otro proyecto, eligió LIENZO 1.0 en ese o algo quedó sin guardar. */
export type Lienzo11Refusal = 'other' | 'classic' | 'unsaved';

export interface Lienzo11Reply {
  /** Respuesta para el agente. */
  text: string;
  isError?: boolean;
  /** Pantalla de la que quiere la imagen. */
  look?: FreeDoc;
  /** Lo que cambió, para contarlo y poder quitarlo después. */
  changes?: Change11[];
  /** Pantallas donde ocurrió: identificador y nombre. */
  pages?: Record<string, string>;
  /** Cambios que ya no procedían porque alguien trabajó después en lo mismo. */
  skipped?: number;
}

export interface Lienzo11Api {
  onBeforeClose(flush: () => Promise<boolean>): () => void;
  start(projectId: string): Promise<Lienzo11Session>;
  stop(session: string): Promise<void>;
  call(session: string, method: Lienzo11Method, args: unknown[]): Promise<unknown>;
  /** Peticiones de los agentes del chat en vivo. */
  onAsk(listener: (ask: Lienzo11Ask) => void): () => void;
  refuse(projectId: string, reason: Lienzo11Refusal): Promise<void>;
}
