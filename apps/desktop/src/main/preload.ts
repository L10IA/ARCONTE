import { language } from '../i18n/runtime-preload.ts';
import { contextBridge } from 'electron';
import type { DesktopApi } from '../desktop-api.ts';
import { agentWorkspaceApi, acpApi } from './preload/agent-workspace.ts';
import { projectRecordsApi, diagnosticsApi } from './preload/project-records.ts';
import { workbenchApi } from './preload/workbench.ts';
import { governanceApi } from './preload/governance.ts';
import { executionApi, workflowApi } from './preload/execution.ts';
import { systemBarApi, workSignalApi, desktopUpdateApi, shortcutApi, desktopActionsApi } from './preload/desktop-shell.ts';

const api: DesktopApi = {
  ...agentWorkspaceApi,
  ...projectRecordsApi,
  ...workbenchApi,
  ...governanceApi,
  ...systemBarApi,
  ...workSignalApi,
  ...desktopUpdateApi,
  ...executionApi,
  ...diagnosticsApi,
  ...workflowApi,
  ...shortcutApi,
  ...acpApi,
  ...desktopActionsApi,
};

contextBridge.exposeInMainWorld('arconteLanguage', language);
contextBridge.exposeInMainWorld('arconte', api);
