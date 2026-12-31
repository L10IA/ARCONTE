export interface AgentChoice { value: string; name: string; description?: string }
export interface AgentConfig {
  id: string; name: string; category?: string; currentValue: string;
  options: (AgentChoice | { group: string; name?: string; options: AgentChoice[] })[];
}
export interface AcpProject {
  id: string; name: string; root: string; createdAt: string;
  requestedModel: string | null; confirmedModel: string | null; confirmedModelName?: string;
  preferences: Record<string, string>;
  agentVersion: string | null; executablePath: string | null;
}
export type AcpRunState = 'ready' | 'running' | 'waiting-permission' | 'cancelling' | 'completed' | 'cancelled' | 'interrupted' | 'failed';
export interface AcpHistoryEntry {
  id: string; at: string; kind: 'user' | 'assistant' | 'tool' | 'permission' | 'status';
  text: string; turnId: string; data?: Record<string, unknown>;
}
export interface AcpTask {
  id: string; projectId: string; title: string; createdAt: string;
  sessionId: string | null; state: AcpRunState; stopReason: string | null;
  requestedModel: string | null; confirmedModel: string | null; confirmedModelName?: string;
  history: AcpHistoryEntry[];
}
export interface AcpApproval {
  id: string; taskId: string; sessionId: string; title: string;
  toolCall: Record<string, unknown>;
  options: { optionId: string; name: string; kind: string }[];
}
export interface AcpWorkspaceSnapshot {
  projects: AcpProject[]; tasks: AcpTask[];
  connections: { projectId: string; state: 'connecting' | 'connected' | 'error'; error?: string; configOptions: AgentConfig[]; sessionId: string | null; activeTaskIds: string[] }[];
  approvals: AcpApproval[];
}
export interface AcpOutput { relativePath: string; fileUrl: string }
export function isAcpDispatchId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
}
export type AcpProjectEntry = Pick<AcpProject, 'id' | 'name' | 'root'>;
/** Un proyecto en la lista para ordenarlos, también los que se ocultaron. */
export interface AcpProjectRecord extends AcpProjectEntry {
  createdAt: string; conversations: number;
  /** La carpeta ya no está donde estaba. */
  missing: boolean;
  hidden: boolean;
}
export type AcpTaskEntry = Pick<AcpTask, 'id' | 'projectId' | 'title' | 'createdAt'>;
export interface AcpWorkspaceApi {
  /** List projects and conversation titles without initializing or recovering agent sessions. */
  directory(): Promise<{ projects: AcpProjectEntry[]; tasks: AcpTaskEntry[] }>;
  snapshot(): Promise<AcpWorkspaceSnapshot>;
  chooseFolder(): Promise<string | null>;
  createProject(name: string, root: string): Promise<AcpProject>;
  /** Quita el proyecto de ARCONTE sin tocar su carpeta. Volver a añadirla recupera sus conversaciones. */
  removeProject(projectId: string): Promise<void>;
  /** Todos los proyectos, con los ocultos, para ordenarlos. */
  records(): Promise<AcpProjectRecord[]>;
  restoreProject(projectId: string): Promise<void>;
  renameProject(projectId: string, name: string): Promise<void>;
  connect(projectId: string): Promise<void>;
  configure(projectId: string, configId: string, value: string): Promise<void>;
  createTask(projectId: string, title: string): Promise<AcpTask>;
  send(taskId: string, prompt: string, dispatchId?: string): Promise<void>;
  respondToForm(taskId: string, entryId: string, formId: string, answers: import('./conversation-form.ts').FormAnswers, dispatchId?: string): Promise<void>;
  cancel(taskId: string): Promise<void>;
  respondPermission(id: string, optionId: string | null): Promise<void>;
  recover(taskId: string): Promise<void>;
  listOutputs(taskId: string): Promise<AcpOutput[]>;
  openOutput(projectId: string, relativePath: string): Promise<void>;
}
