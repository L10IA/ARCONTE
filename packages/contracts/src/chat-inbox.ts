export type InboxClient = 'codex' | 'claude';
export type InboxParticipant = { client: InboxClient; model: string };
export interface InboxMessage {
  model?: string;
  client: InboxClient;
  text: string;
  output: string;
}
export interface InboxTurn extends InboxMessage {
  groupId?: string;
  /** A failed group participant that never crossed the send boundary. */
  notSent?: true;
  /** Written by ARCONTE on this device. Never included in a provider turn. */
  localHelp?: true;
  effort?: import('./model-effort.ts').ModelEffort;
  efficiency?: import('./chat-work.ts').ChatEfficiency;
  dispatchId: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  createdAt: string;
  file?: string;
  error?: string;
  /** A copy for local reading, never evidence of a provider call or a source for a later turn. */
  imported?: true;
}
export interface InboxThread {
  members?: InboxParticipant[];
  favorite?: boolean;
  id: string;
  projectId: string | null;
  title: string;
  updatedAt: string;
  turns: InboxTurn[];
}
export interface InboxRequest {
  members?: InboxParticipant[];
  effort?: import('./model-effort.ts').ModelEffort;
  id: string;
  dispatchId: string;
  projectId: string | null;
  client: InboxClient;
  text: string;
  model?: string;
  file?: string;
}
export interface ChatInboxApi {
  favorite(id: string, enabled: boolean): Promise<InboxThread>;
  list(): Promise<InboxThread[]>;
  send(input: InboxRequest): Promise<InboxThread>;
  move(id: string, projectId: string | null): Promise<InboxThread>;
  importThread(id: string, projectId: string | null, turns: InboxMessage[]): Promise<InboxThread>;
  cancel(id: string): Promise<void>;
}
