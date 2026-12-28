import { randomUUID } from 'node:crypto';
import type { CodexProjectRun } from '../../contracts/src/codex-project.ts';
import type { CliAgentRun } from '../../contracts/src/cli-agent-project.ts';
import { sealWorkflowRoot } from './workflow-project-root.ts';
import { findOutboundPrivateData } from './outbound-privacy.ts';

type Row = CodexProjectRun | CliAgentRun;
export type ProjectTextReply = (text: string) => Promise<'completed' | 'refused' | 'uncertain'>;
export interface ReplyHost {
  bindWindow(): () => boolean;
  submit(request: unknown): Promise<void>;
}

// Internal marker carried by the project's normal durable dispatch, including the
// CLI adapter's object spread. It cannot be supplied via structured clone or JSON.
const marker = Symbol('project-reply');
interface Ticket {
  done?: Promise<void>;
  permit(account: string | null | undefined, session: string | null, model: string | undefined): void;
  confirmed?: boolean;
}
export function projectReplyTicket(request: object) {
  return (request as { [marker]?: Ticket })[marker];
}

const session = (row: Row) => 'provider' in row ? row.sessionId : row.threadId;

/** Grant nothing. A reply re-enters the existing queue, model preflight, broker,
 * account checks and provider transport. Only original, verified persistent
 * sessions qualify. In particular every independent studio request is excluded. */
export function captureProjectReply(
  host: ReplyHost | undefined, root: string, currentRoot: () => string,
  history: () => readonly Row[],
): ((row: Row) => ProjectTextReply | undefined) | undefined {
  if (!host) return;
  try {
    const bound = sealWorkflowRoot(root);
    const alive = host.bindWindow();
    const verify = () => {
      if (!alive() || currentRoot() !== root) throw new Error();
      bound.verify();
    };
    return row => {
      const { model, projectId, effort, dispatchAccountKey: account } = row;
      const sid = session(row);
      const cli = 'provider' in row;
      if (!model || !sid || !account || !row.harnessRunId || row.harnessCheckpointPending ||
          row.profileId !== (cli ? 'desktop:claude' : 'desktop:codex') || row.status !== 'completed') return;
      const compatible = (other: Row) => other.profileId === row.profileId && other.projectId === projectId &&
        other.status === 'completed' && !other.harnessCheckpointPending && !!other.harnessRunId &&
        other.dispatchAccountKey === account && other.model === model && !other.file &&
        !other.generatedImages?.length && !other.extensionSha256 &&
        ('provider' in other ? cli && other.provider === 'claude' && other.continueSession === true && other.readOnly === true
          : !cli && other.ephemeral === false && other.sandboxMode !== 'workspace-write');
      const current = () => {
        const rows = history();
        return rows.find(r => r.projectId === projectId && r.profileId === row.profileId) === row &&
          rows.every(r => session(r) !== sid || compatible(r));
      };
      if (!current()) return;
      return async (text: string): ReturnType<ProjectTextReply> => {
        let crossed = false;
        try {
          if (!current() || !text.trim() || text.length > 4000 || !text.isWellFormed() || /^\s*[@/]/.test(text) ||
              /[\p{Cf}\p{Zl}\p{Zp}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(text) ||
              findOutboundPrivateData([{source:'chat',text}]).length) return 'refused';
          verify();
          const dispatchId = randomUUID();
          const runId = 'desktop:' + dispatchId;
          const ticket: Ticket = {
            permit(actual, resumed, selected) {
              verify();
              if (actual !== account || resumed !== sid || selected !== model) throw new Error();
              crossed = true;
            },
          };
          await host.submit({
            [marker]: ticket, dispatchId, projectId, prompt: text, file: '', model, ...(effort && { effort }),
            ...(cli ? { provider:'claude', sessionId:sid, continueSession:true, readOnly:true, textOnly:true }
              : { resumeThreadId:sid, ephemeral:false, sandboxMode:'read-only' }),
          });
          // A launch acknowledgement does not confirm receipt or a completed reply.
          await ticket.done;
          const result = history().find(r => r.harnessRunId === runId);
          if (crossed && ticket.confirmed && result && compatible(result) && session(result) === sid) return 'completed';
        } catch { /* Return only a safe classification, never raw errors. */ }
        return crossed ? 'uncertain' : 'refused';
      };
    };
  } catch { return; }
}
