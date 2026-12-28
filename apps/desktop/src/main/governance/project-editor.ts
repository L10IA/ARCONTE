import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import electron from 'electron';
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectEditorApi } from '../../../../../packages/contracts/src/project-editor.ts';
import { desktopChannels } from '../../desktop-api.ts';
import type { AssertSender } from './ipc-input.ts';
import { createProjectEditorHandler } from './project-editor-handler.ts';
const { ipcMain } = electron;
export { createProjectEditorHandler };
export function createHarnessLeaseChecker(dataRoot: string): (projectRoot: string) => boolean {
  return projectRoot => {
    const path = join(dataRoot, 'harness-v1.sqlite');
    let st;
    try { st = lstatSync(path); } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ENOENT';
    }
    if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1) return true;
    try {
      const real = realpathSync.native(projectRoot);
      const root = process.platform === 'win32' ? real.toLowerCase() : real;
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        db.exec('PRAGMA trusted_schema = OFF;');
        return Boolean(db.prepare('SELECT 1 FROM workspace_leases WHERE released=0 AND expiresAt>? AND projectRoot=?').get(Date.now(), root));
      }
      finally { db.close(); }
    } catch { return true; }
  };
}
export function registerProjectEditor(assertSender: AssertSender, service: ProjectEditorApi, resolveProjectRoot: (projectId: string) => string | null, hasActiveWorkspaceLease?: (root: string) => boolean | Promise<boolean>, ipc: Pick<typeof ipcMain, 'handle'> = ipcMain): void {
  const handle = createProjectEditorHandler(service, resolveProjectRoot, hasActiveWorkspaceLease);
  handleDesktopIpc(ipc, desktopChannels.projectEditor, assertSender, async (event, method: unknown, input: unknown) => { return handle(method, input); });
}
