import { lstatSync, realpathSync } from 'node:fs';
import { assertLocalProjectPath, assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';

/** Seal the directory that supplies workflow context, including across a reopened run. */
export function sealWorkflowRoot(path: string, priorIdentity?: string) {
  function current(): string {
    assertLocalProjectPath(path);
    assertPlainDirectory(path);
    const canonical = realpathSync.native(path);
    const stat = lstatSync(canonical, { bigint: true });
    return JSON.stringify([canonical, String(stat.dev), String(stat.ino)]);
  }
  const identity = current();
  const changed = () => new Error('Cambió la carpeta física del proyecto que proporcionó el contexto.');
  if (priorIdentity !== undefined && priorIdentity !== identity) throw changed();
  return { identity, verify() { if (current() !== identity) throw changed(); } };
}
