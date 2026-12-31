import { app } from 'electron';
import type { AgentTokenUsage } from '../../../../../packages/contracts/src/codex-project.ts';
import { canTakeTeamRole } from '../../../../../packages/contracts/src/agent-capabilities.ts';
import { existsSync } from 'node:fs';
import { quotaCheckpointPause, safeQuotaEvidence } from '../../../../../packages/core/src/quota-work.ts';
import {
  hashAntigravityExecutable,
  prepareAntigravityText,
  type AntigravityTextTurn,
} from '../../../../../packages/agents/src/antigravity-text-turn.ts';
import { runCliAgent } from '../../../../../packages/agents/src/cli-agent-runner.ts';
import { resolveCodexExecutable, runCodexAppServer } from '../../../../../packages/agents/src/codex-app-server.ts';
import { parseTeamVerdicts, type TeamExecutor } from '../../../../../packages/core/src/team-execution-service.ts';
import type { AuthorizeProjectDispatch } from '../../../../../packages/core/src/project-dispatch-broker.ts';
import { resolveCliExecutable } from '../cli-agent-project.ts';
import { ensurePlainSubdir, mapAgentIdToCliProvider } from './executor-support.ts';
import { workflowDelegation } from './workflow-delegation.ts';
import { captureProjectExtensions } from '../../../../../packages/core/src/project-extension-context.ts';
import { recheckOutsideChat, type PairedCodex } from '../../../../../packages/core/src/codex-pairing.ts';

export function createDesktopTeamExecutor(dataRoot: string, appVersion: string, authorize: AuthorizeProjectDispatch,
  chat?: { standalone?: boolean; usage?: (usage?: AgentTokenUsage | null) => void;
    pairing?: ReturnType<import('../../../../../packages/core/src/codex-pairing.ts').CodexPairing['bind']>;
    effort?: import('../../../../../packages/contracts/src/model-effort.ts').ModelEffort;
    inspect: (text: string, prompt: string, own: string) => void; ready: (signal: AbortSignal) => Promise<void>; sending: () => void }, pairing?: PairedCodex): TeamExecutor {
  let teamSeq = 0;
  return async input => {
    if (!chat && !app.isPackaged && process.env.ARCONTE_TEAM_TEST_EXECUTOR === '1') {
      if (input.signal.aborted) {
        return {
          status: 'cancelled',
          output: '',
          effectiveModel: null,
          sessionId: null,
          error: 'Cancelado antes de ejecutar.',
        };
      }
      if (input.workstreamId === 'ws-1' && input.prompt.includes('[SIMULATE_TEAM_WAIT_FOR_CANCEL]')) {
        await new Promise<void>(done => input.signal.addEventListener('abort', () => done(), { once: true }));
        return { status: 'cancelled', output: '', effectiveModel: null, sessionId: null, error: 'Cancelación observada.' };
      }
      if (input.prompt.includes('[SIMULATE_TEAM_DELAY_ABORT]')) {
        await new Promise(resolveWait => setTimeout(resolveWait, 40));
        if (input.signal.aborted) {
          return {
            status: 'cancelled',
            output: '',
            effectiveModel: null,
            sessionId: null,
            error: 'Cancelado tras abortSignal.',
          };
        }
      }
      teamSeq += 1;
      const criterion = 'README.md contiene «Base estable inicial.»';
      const evidence = 'Base estable inicial.';
      const source = input.contextMarkdown.match(/(?:^|\n)## Fuente (README\.md@[0-9a-f]{64})\n([\s\S]*?)(?=\n\n## Fuente |$)/);
      const output = input.role === 'verifier' ? JSON.stringify({ criteriaVerdicts:
        source && input.contextMarkdown.includes(criterion) && source[2]?.includes(evidence)
          ? [{ criterion, evidence, status: 'verified', versionRef: source[1], note: 'Cita del proyecto sintético.' }] : [] })
        : `Hallazgos en solo lectura (${input.workstreamId}) por ${input.agentId}/${input.model}.`;
      return {
        status: 'completed',
        output,
        criteriaVerdicts: input.role === 'verifier' ? parseTeamVerdicts(output) : undefined,
        effectiveModel: input.model,
        sessionId: `ses-team-e2e-${input.role}-${input.agentId}-${teamSeq}`,
        error: null,
      };
    }

    const { agentId, role } = input;
    if (input.readOnly !== true || !canTakeTeamRole(agentId, role)) {
      return { status: 'failed', output: '', effectiveModel: null, sessionId: null,
        error: '[team:readonly-unsupported] El agente no puede trabajar solo con el texto aprobado para esta función. Revisa el reparto.' };
    }
    const label = input.role === 'verifier' ? 'Equipo · verificación'
      : input.role === 'reviewer' ? `Equipo · revisión · ${input.workstreamId}` : `Equipo · investigación · ${input.workstreamId}`;
    // Only an unregistered, empty turn directory created by Main can supply this cwd.
    const standalone = chat?.standalone === true;
    const extensions = standalone ? null : captureProjectExtensions(dataRoot, input.projectId, input.projectRoot);
    const prompt = extensions ? extensions.withPrompt(input.prompt) : input.prompt;
    const verifySource = () => {
      if (input.agentId !== agentId || input.role !== role || input.readOnly !== true || !canTakeTeamRole(agentId, role)) {
        throw new Error('Cambió la función autorizada para el agente.');
      }
      input.verifySource?.();
      extensions?.assertCurrent();
    };
    const delegation = workflowDelegation({ ...input, prompt, verifySource }, 'team-step', label, authorize);
    chat?.inspect(delegation.text, prompt, input.prompt);
    if (input.agentId === 'antigravity') {
      const executable = resolveCliExecutable('gemini');
      if (!executable || !existsSync(executable)) {
        return {
          status: 'failed',
          output: '',
          effectiveModel: null,
          sessionId: null,
          error: 'No se encontró Antigravity CLI local para el equipo.',
        };
      }
      let turn: AntigravityTextTurn | null = null;
      let denied = false;
      try {
        const { sha256 } = await hashAntigravityExecutable(executable, input.signal);
        turn = await prepareAntigravityText({
          executablePath: executable,
          executableSha256: sha256,
          model: input.model,
          ...(chat?.effort && { effort: chat.effort }),
          label,
          operation: 'team-step',
          text: delegation.cliPrompt,
          projectId: input.projectId,
          projectRoot: input.projectRoot,
          verifySource,
          authorize: async req => {
            const permit = await authorize(req);
            if (!permit) denied = true;
            return permit;
          },
          signal: input.signal,
        });
        await chat?.ready(input.signal);
        chat?.sending();
        const output = await turn.run();
        const usage = turn.tokenUsage;
        chat?.usage?.(usage);
        if (!output.trim()) {
          return {
            status: 'failed',
            output: '',
            effectiveModel: turn.model,
            sessionId: turn.conversationId || null,
            ...(usage && { tokenUsage: usage }),
            error: 'Antigravity no devolvió resultado válido.',
          };
        }
        return {
          status: 'completed',
          output,
          criteriaVerdicts: input.role === 'verifier' ? parseTeamVerdicts(output) : undefined,
          effectiveModel: turn.model,
          sessionId: turn.conversationId || null,
          ...(usage && { tokenUsage: usage }),
          error: null,
        };
      } catch (error) {
        const usage = turn?.tokenUsage ?? null;
        if (usage) chat?.usage?.(usage);
        const cancelled = denied || input.signal.aborted || (error as { code?: string } | null)?.code === 'AGY_CANCELLED';
        return {
          status: cancelled ? 'cancelled' : 'failed',
          output: input.signal.reason === quotaCheckpointPause ? safeQuotaEvidence(turn?.partialOutput ?? '') : '',
          effectiveModel: turn?.model ?? null,
          sessionId: turn?.conversationId || null,
          ...(usage && { tokenUsage: usage }),
          error: denied
            ? 'No se autorizó el envío a Antigravity.'
            : error instanceof Error ? error.message : 'Antigravity no completó su parte del equipo.',
        };
      } finally {
        await turn?.dispose().catch(() => undefined);
      }
    }
    if (input.agentId === 'codex') {
      const executable = resolveCodexExecutable({ appDataFallback: app.getPath('appData') });
      if (!executable || !existsSync(executable)) {
        return {
          status: 'failed',
          output: '',
          effectiveModel: null,
          sessionId: null,
          error: 'No se encontró Codex CLI local para el equipo.',
        };
      }
      const codexDir = standalone ? input.projectRoot : ensurePlainSubdir(dataRoot, 'codex', 'session');
      let observedModel: string | null = null;
      let paired = chat?.pairing;
      try { if (!chat) paired = pairing?.bindOutsideChat(); }
      catch { return { status: 'failed', output: '', effectiveModel: null, sessionId: null, error: recheckOutsideChat }; }
      const res = await runCodexAppServer({
        pairing: paired,
        executable,
        cwd: codexDir,
        clientVersion: appVersion,
        file: delegation.contextName,
        content: input.contextMarkdown,
        prompt,
        requestedModel: input.model,
        ...(chat?.effort && { effort: chat.effort }),
        waitForDispatch: chat?.ready,
        beforeSend: chat?.sending,
        rejectModelReroute: true,
        captureQuotaOutput: true,
        authorizeDispatch: delegation.authorizeDispatch,
        signal: input.signal,
        onModel: model => {
          if (model.trim()) observedModel = model.trim();
        },
      });
      const sessionId = res.threadId;
      chat?.usage?.(res.tokenUsage);
      if (res.status !== 'completed' || !res.output.trim() || (chat && res.message)) {
        return {
          status: res.status === 'cancelled' ? 'cancelled' : 'failed',
          output: input.signal.reason === quotaCheckpointPause ? safeQuotaEvidence(res.output) : '',
          effectiveModel: observedModel,
          sessionId,
          ...(res.tokenUsage && { tokenUsage: res.tokenUsage }),
          error: res.message || 'Codex no completó su parte del equipo.',
        };
      }
      return {
        status: 'completed',
        output: res.output,
        criteriaVerdicts: input.role === 'verifier' ? parseTeamVerdicts(res.output) : undefined,
        effectiveModel: observedModel,
        sessionId,
        ...(res.tokenUsage && { tokenUsage: res.tokenUsage }),
        error: null,
      };
    }

    const provider = mapAgentIdToCliProvider(input.agentId);
    if (provider !== 'claude') {
      return {
        status: 'failed',
        output: '',
        effectiveModel: null,
        sessionId: null,
        error: `Proveedor no garantizado en solo lectura para equipo: ${input.agentId}.`,
      };
    }
    const executable = resolveCliExecutable(provider);
    if (!executable || !existsSync(executable)) {
      return {
        status: 'failed',
        output: '',
        effectiveModel: null,
        sessionId: null,
        error: `No se encontró ejecutable local para ${input.agentId}.`,
      };
    }
    const workdir = standalone ? input.projectRoot : ensurePlainSubdir(dataRoot, 'workflows', 'team-workdir');
    const cliResult = await runCliAgent({
      provider,
      executable,
      cwd: workdir,
      model: input.model,
      ...(chat?.effort && { effort: chat.effort }),
      prompt: delegation.cliPrompt,
      waitForDispatch: chat?.ready,
      beforeSend: chat?.sending,
      authorizeDispatch: delegation.authorizeDispatch,
      ...(provider === 'claude' && { allowedTools: [] }),
      sessionId: null,
      readOnly: true,
      captureQuotaOutput: true,
      signal: input.signal,
    });
    chat?.usage?.(cliResult.tokenUsage);
    if (cliResult.status !== 'completed' || !cliResult.output.trim() || (chat && cliResult.message)) {
      return {
        status: cliResult.status === 'cancelled' ? 'cancelled' : 'failed',
        output: input.signal.reason === quotaCheckpointPause ? safeQuotaEvidence(cliResult.output) : '',
        effectiveModel: cliResult.effectiveModel ?? null,
        sessionId: cliResult.sessionId,
        ...(cliResult.tokenUsage && { tokenUsage: cliResult.tokenUsage }),
        error: cliResult.message || `${input.agentId} no devolvió resultado válido.`,
      };
    }
    return {
      status: 'completed',
      output: cliResult.output,
      criteriaVerdicts: input.role === 'verifier' ? parseTeamVerdicts(cliResult.output) : undefined,
      effectiveModel: cliResult.effectiveModel ?? null,
      sessionId: cliResult.sessionId,
      ...(cliResult.tokenUsage && { tokenUsage: cliResult.tokenUsage }),
      error: null,
    };
  };
}
