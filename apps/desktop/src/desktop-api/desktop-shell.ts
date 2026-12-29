import type { CapabilityInspection } from '../../../../packages/contracts/src/capability.ts';
import type { Task, UpdateTaskInput } from '../../../../packages/contracts/src/task.ts';
import type { GlobalShortcutStatus } from '../../../../packages/contracts/src/diagnostics-portable.ts';
import type { DesktopUpdateApi } from '../../../../packages/contracts/src/desktop-update.ts';
import type { SystemBarApi } from '../../../../packages/contracts/src/system-bar.ts';
import type { WorkSignalApi } from '../../../../packages/contracts/src/work-signal.ts';

export interface DesktopSnapshot {
  schemaVersion: 1;
  platform: string;
  dataRoot: string;
  labSimulatorsEnabled: boolean;
  tools: CapabilityInspection[];
  tasks: Task[];
}

export interface InspectDesktopOptions {
  probeAuth?: boolean;
}

export interface DesktopShellApi {
  systemBar: SystemBarApi;
  workSignal: WorkSignalApi;
  desktopUpdate: DesktopUpdateApi;
  globalShortcutStatus(): Promise<GlobalShortcutStatus>;
  inspect(options?: InspectDesktopOptions): Promise<DesktopSnapshot>;
  createTask(title: string): Promise<Task>;
  updateTask(taskId: string, patch: UpdateTaskInput): Promise<Task>;
  deleteTask(taskId: string): Promise<{ deleted: boolean }>;
}

export const systemBarChannels = {
  systemBar: 'arconte:system-bar',
  workSignal: 'arconte:work-signal',
  workSignalChanged: 'arconte:work-signal-changed',
} as const;

export const desktopShellChannels = {
  desktopUpdate: 'arconte:desktop-update',
  desktopUpdateChanged: 'arconte:desktop-update-changed',
  globalShortcutStatus: 'arconte:global-shortcut-status',
  inspect: 'arconte:inspect',
  createTask: 'arconte:task:create',
  updateTask: 'arconte:task:update',
  deleteTask: 'arconte:task:delete',
} as const;
