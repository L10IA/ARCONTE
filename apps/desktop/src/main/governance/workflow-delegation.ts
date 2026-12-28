import { createHash } from 'node:crypto';
import { canDelegate } from '../../../../../packages/contracts/src/agent-capabilities.ts';
import { relative } from 'node:path';
import type { AuthorizeProviderDispatch } from '../../../../../packages/agents/src/provider-account.ts';
import type { PolicyAgentId } from '../../../../../packages/contracts/src/policy-broker.ts';
import type { AuthorizeProjectDispatch } from '../../../../../packages/core/src/project-dispatch-broker.ts';
import { assertLocalProjectPath } from '../../../../../packages/storage/src/acp-workspace-store.ts';

export function bindWorkflowProjects(authorize: AuthorizeProjectDispatch,
  getProjects: () => readonly { id: string; root: string | null }[]): AuthorizeProjectDispatch {
  return async request => {
    const verify = () => {
      const root = getProjects().find(project => project.id === request.projectId)?.root;
      if (!root) throw new Error('El proyecto de la delegación ya no está registrado.');
      assertLocalProjectPath(root);
      if (relative(request.projectRoot, root) !== '') throw new Error('El proyecto cambió de carpeta antes del envío.');
    };
    verify();
    const permit = await authorize(request);
    return permit && (() => { verify(); permit(); });
  };
}

interface WorkflowContent {
  projectId: string;
  projectRoot: string;
  model: string;
  agentId: PolicyAgentId;
  prompt: string;
  contextMarkdown: string;
  readOnly: boolean;
  verifySource?: () => void;
  sessionId?: string | null;
}

/** Build the exact UTF-8 user text the selected native client receives. A generated bundle is never a disk path. */
export function workflowDelegation(input: WorkflowContent, operation: 'egm-stage' | 'team-step', label: string,
  authorize: AuthorizeProjectDispatch, expectedAccount?: string, atSend?: (key: string | null) => void) {
  const { projectId, projectRoot, model, agentId, prompt, contextMarkdown } = input;
  if (input.readOnly !== true || agentId === 'forja' || !canDelegate(agentId, operation)) {
    throw new Error('El cliente no admite esta delegación de solo lectura.');
  }
  const contextName = !contextMarkdown ? '' : operation === 'egm-stage' ? 'egm-context.md' : 'team-context.md';
  const cliPrompt = !contextName ? prompt : agentId === 'claude-code' || agentId === 'antigravity'
    ? `Archivo adjunto del proyecto (${contextName}):\n\n${contextMarkdown}\n\nInstrucción:\n${prompt}`
    : `${prompt}\n\n${contextMarkdown}`;
  const text = agentId === 'codex' ? JSON.stringify({ request: prompt,
    ...(contextName && {document: { name: contextName, text: contextMarkdown }}) }) : cliPrompt;
  const bundle = { sha256: createHash('sha256').update(text, 'utf8').digest('hex'), bytes: Buffer.byteLength(text, 'utf8'), label };
  let accountKey: string | null = null;
  const authorizeDispatch: AuthorizeProviderDispatch = async (account, signal, destination, resolvedModel) => {
    input.verifySource?.();
    if (expectedAccount && account?.key !== expectedAccount) throw new Error('La cuenta de Claude Code cambió. La sesión previa no se puede reanudar.');
    const permit = await authorize({ agentId, operation, model: resolvedModel ?? model, bundle, projectId, projectRoot,
      file: '', account, signal, destination, sessionId: input.sessionId ?? undefined });
    if (!permit) return null;
    return () => {
      input.verifySource?.();
      permit();
      accountKey = account?.key ?? null;
      atSend?.(accountKey);
    };
  };
  return { contextName, cliPrompt, text, authorizeDispatch, accountKey: () => accountKey };
}
