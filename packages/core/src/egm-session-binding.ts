import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isProviderAccountKey } from '../../agents/src/provider-account.ts';
import type { EgmAuthorSession } from '../../contracts/src/workflow-studio.ts';
import { assertLocalProjectPath, assertPlainDirectory } from '../../storage/src/acp-workspace-store.ts';

interface EgmSessionScope { egmRunId: string; projectId: string; projectRoot: string; agentId: string; model: string; extensionSha256?: string }

/** Capture the physical project identity at the final send permit, before the provider returns a session ID. */
export function prepareEgmAuthorBinding(scope: EgmSessionScope, accountKey: string): (id: string) => EgmAuthorSession {
  if (scope.agentId !== 'claude-code' || !isProviderAccountKey(accountKey)) throw new Error('Vínculo de sesión EGM inválido.');
  assertLocalProjectPath(scope.projectRoot);
  assertPlainDirectory(scope.projectRoot);
  const root = realpathSync.native(scope.projectRoot);
  const stat = lstatSync(root, { bigint: true });
  const identity = [scope.egmRunId, 'draft', scope.projectId, root, String(stat.dev), String(stat.ino), scope.agentId, scope.model, accountKey];
  if (scope.extensionSha256) identity.push(scope.extensionSha256);
  return id => ({ accountKey, scopeSha256: createHash('sha256').update(JSON.stringify([...identity, id])).digest('hex') });
}

export function matchesEgmAuthor(scope: EgmSessionScope, id: string, binding: EgmAuthorSession | undefined): boolean {
  if (!binding || !isProviderAccountKey(binding.accountKey) || !isProviderAccountKey(binding.scopeSha256)) return false;
  try { return prepareEgmAuthorBinding(scope, binding.accountKey)(id).scopeSha256 === binding.scopeSha256; }
  catch { return false; }
}
