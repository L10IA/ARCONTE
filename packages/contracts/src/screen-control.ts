export type ScreenReviewPhase = 'idle' | 'ready' | 'acting' | 'pausing' | 'paused' | 'human' | 'completed' | 'cancelled' | 'failed';
export interface ScreenReviewState {
  phase: ScreenReviewPhase;
  owner: 'none' | 'local' | 'human';
  steps: number;
  error?: string;
}
export interface ScreenReviewSource {
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  relativePath: string;
}
export interface ScreenControlSnapshot {
  state: ScreenReviewState;
  source: ScreenReviewSource | null;
  actor: 'ARCONTE · revisión local';
  providerControl: { available: false; reason: string };
}
export type ScreenControlAction = 'start' | 'pause' | 'takeControl' | 'resume' | 'cancel' | 'close';
export interface ScreenControlApi {
  sources(): Promise<ScreenReviewSource[]>;
  snapshot(): Promise<ScreenControlSnapshot>;
  open(taskId: string, relativePath: string, theme?: 'light' | 'dark'): Promise<void>;
  act(action: ScreenControlAction): Promise<void>;
  moveBar(dx: number, dy: number): Promise<void>;
}
