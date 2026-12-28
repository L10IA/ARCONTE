import type { CollaborationApi } from '../../../../packages/contracts/src/collaboration.ts';
import type { DesktopContinuityApi } from '../../../../packages/contracts/src/continuity-backup.ts';
import type { QuotaCheckpointApi } from '../../../../packages/contracts/src/quota-checkpoint.ts';
import type { ContextMemoryApi } from '../../../../packages/contracts/src/context-memory.ts';
import type { LocalExtensionsApi } from '../../../../packages/contracts/src/local-extensions.ts';
import type { DeliverablesApi } from '../../../../packages/contracts/src/deliverables.ts';
import type { DiagnosticsPortableApi } from '../../../../packages/contracts/src/diagnostics-portable.ts';
import type { SideChatApi } from '../../../../packages/contracts/src/side-chat.ts';
import type { SupportBundleApi } from '../../../../packages/contracts/src/support-bundle.ts';

export interface ProjectRecordsApi {
  collaboration: CollaborationApi;
  continuity: DesktopContinuityApi;
  quotaCheckpoint: QuotaCheckpointApi;
  contextMemory: ContextMemoryApi;
  localExtensions: LocalExtensionsApi;
  deliverables: DeliverablesApi;
  diagnosticsPortable: DiagnosticsPortableApi;
  sideChat: SideChatApi;
  supportBundle: SupportBundleApi;
}

export const projectRecordsChannels = {
  collaboration: 'arconte:collaboration',
  continuity: 'arconte:continuity',
  quotaCheckpoint: 'arconte:quota-checkpoint',
  contextMemory: 'arconte:context-memory',
  localExtensions: 'arconte:local-extensions',
  deliverables: 'arconte:deliverables',
  diagnosticsPortable: 'arconte:diagnostics-portable',
  sideChat: 'arconte:side-chat',
  supportBundle: 'arconte:support-bundle',
} as const;
