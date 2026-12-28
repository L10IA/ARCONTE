import { app } from 'electron';
import { canDelegate } from '../../../../../packages/contracts/src/agent-capabilities.ts';
import { existsSync } from 'node:fs';
import {
  hashAntigravityExecutable,
  prepareAntigravityText,
  type AntigravityTextTurn,
} from '../../../../../packages/agents/src/antigravity-text-turn.ts';
import { runCliAgent } from '../../../../../packages/agents/src/cli-agent-runner.ts';
import { resolveCodexExecutable, runCodexAppServer } from '../../../../../packages/agents/src/codex-app-server.ts';
import type { EgmStageExecutor } from '../../../../../packages/core/src/workflow-studio-service.ts';
import { quotaCheckpointPause, safeQuotaEvidence } from '../../../../../packages/core/src/quota-work.ts';
import type { AuthorizeProjectDispatch } from '../../../../../packages/core/src/project-dispatch-broker.ts';
import { resolveCliExecutable } from '../cli-agent-project.ts';
import { ensurePlainSubdir, mapAgentIdToCliProvider } from './executor-support.ts';
import { workflowDelegation } from './workflow-delegation.ts';
import { matchesEgmAuthor, prepareEgmAuthorBinding } from '../../../../../packages/core/src/egm-session-binding.ts';
import type { PairedCodex } from '../../../../../packages/core/src/codex-pairing.ts';

export function createDesktopEgmStageExecutor(dataRoot: string, appVersion: string, authorize: AuthorizeProjectDispatch,
  pairing?: PairedCodex): EgmStageExecutor {
  let e2eSeq = 0;
  return async input => {
    if (!app.isPackaged && process.env.ARCONTE_EGM_TEST_EXECUTOR === '1') {
      const simulateFail =
        input.model === 'simulate-quota-error' ||
        (input.stageId === 'review' &&
          (input.prompt.includes('[SIMULATE_REVIEW_FAIL]') ||
            input.contextMarkdown.includes('[SIMULATE_REVIEW_FAIL]')));
      if (simulateFail) {
        return {
          status: 'failed',
          output: '',
          effectiveModel: null,
          sessionId: null,
          error: `Límite de cuota simulado para ${input.agentId} (${input.model}) en etapa ${input.stageId}.`,
        };
      }
      e2eSeq += 1;
      const supportsSessionReuse = input.agentId !== 'codex';
      const sessionId =
        input.stageId === 'review' || !supportsSessionReuse
          ? null
          : input.sessionId ?? `ses-e2e-${input.agentId}-${e2eSeq}`;
      const instrLine =
        input.prompt
          .split(/\r?\n/)
          .find(
            line =>
              line.trim() &&
              !line.startsWith('[EGM') &&
              !line.startsWith('Modo ') &&
              !line.startsWith('Instrucciones') &&
              !line.startsWith('Trabaja '),
          )
          ?.trim() ?? '';
      const hasDraftInCtx = input.contextMarkdown.includes('## Borrador a auditar') || input.contextMarkdown.includes('## Borrador original');
      const hasReviewInCtx = input.contextMarkdown.includes('## Informe de revisión independiente');
      const hasSourceInCtx = input.contextMarkdown.includes('## Archivos de referencia del proyecto');
      const contextSummary = [
        hasSourceInCtx ? 'fuentes' : '',
        hasDraftInCtx ? 'borrador' : '',
        hasReviewInCtx ? 'informe' : '',
      ]
        .filter(Boolean)
        .join('+') || 'objetivo';
      return {
        status: 'completed',
        output: [
          `## Resultado ${input.stageId} (${input.action})`,
          '',
          `- Agente: \`${input.agentId}\` · Modelo: \`${input.model}\``,
          `- Sesión recibida: ${input.sessionId ?? 'ninguna (nueva)'} · Sesión emitida: ${sessionId ?? 'aislada (ninguna)'}`,
          `- Contexto recibido: ${contextSummary}`,
          `- Directriz aplicada: ${instrLine}`,
          '',
          input.stageId === 'review'
            ? '### Hallazgos EGM\n- **[P1]** Validar límites explícitos de ruta y manejo de cuota sin cambio silencioso de modelo.'
            : input.stageId === 'propose-adjustments'
              ? '### Propuesta de ajustes\n- Se acepta **[P1]** y se propone validación estricta pendiente de aprobación humana.'
              : '### Borrador inicial\n- Propuesta estructurada con invariantes de seguridad y criterios verificables.',
        ].join('\n'),
        effectiveModel: input.model,
        sessionId,
        ...(input.agentId === 'claude-code' && sessionId && input.stageId === 'draft' &&
          { authorSession: prepareEgmAuthorBinding(input, '0'.repeat(64))(sessionId) }),
        error: null,
      };
    }

    if (!canDelegate(input.agentId, 'egm-stage') || input.readOnly !== true) {
      return { status: 'failed', output: '', effectiveModel: null, sessionId: null,
        error: '[egm:readonly-unsupported] Este cliente no puede limitar la etapa al contexto aprobado. Elige otro agente.' };
    }
    const abort = new AbortController();
    const signal = input.signal ? AbortSignal.any([input.signal, abort.signal]) : abort.signal;
    let timer: NodeJS.Timeout | undefined;
    try {
      if (input.sessionId && (input.agentId !== 'claude-code' || input.stageId !== 'propose-adjustments')) {
        throw new Error('Esta etapa requiere una sesión nueva. No se envió la instrucción.');
      }
      if (input.sessionId && !matchesEgmAuthor(input, input.sessionId, input.authorSession)) {
        throw new Error('No se conserva una cuenta verificada para la sesión del autor. Inicia la etapa con una sesión nueva.');
      }
      const expectedAccount = input.sessionId ? input.authorSession!.accountKey : undefined;
      let bindAuthor: ReturnType<typeof prepareEgmAuthorBinding> | undefined;
      const authorizeStage: AuthorizeProjectDispatch = async request => {
        const permit = await authorize(request);
        if (permit) timer ??= setTimeout(() => abort.abort(), 240_000);
        return permit;
      };
      const delegation = workflowDelegation(input, 'egm-stage', `EGM · ${input.stageId} · ${input.action}`, authorizeStage, expectedAccount, account => {
        if (input.sessionId && !matchesEgmAuthor(input, input.sessionId, input.authorSession)) throw new Error('El proyecto de la sesión del autor cambió.');
        if (account && input.agentId === 'claude-code' && input.stageId === 'draft') bindAuthor = prepareEgmAuthorBinding(input, account);
      });
      if (input.agentId === 'antigravity') {
        const executable = resolveCliExecutable('gemini');
        if (!executable || !existsSync(executable)) {
          return {
            status: 'failed',
            output: '',
            effectiveModel: null,
            sessionId: null,
            error: 'No se encontró el ejecutable local de Antigravity para esta etapa.',
          };
        }
        let turn: AntigravityTextTurn | null = null;
        try {
          const { sha256 } = await hashAntigravityExecutable(executable, signal);
          turn = await prepareAntigravityText({
            executablePath: executable,
            executableSha256: sha256,
            model: input.model,
            label: `EGM · ${input.stageId} · ${input.action}`,
            operation: 'egm-stage',
            text: delegation.cliPrompt,
            projectId: input.projectId,
            projectRoot: input.projectRoot,
            verifySource: () => {
              if (input.agentId !== 'antigravity' || input.readOnly !== true || !canDelegate('antigravity', 'egm-stage')) {
                throw new Error('Cambió la etapa autorizada para Antigravity.');
              }
            },
            authorize: authorizeStage,
            signal,
          });
          const output = await turn.run();
          if (!output.trim()) {
            return {
              status: 'failed',
              output: '',
              effectiveModel: turn.model,
              sessionId: null,
              error: 'Antigravity no pudo completar la etapa EGM.',
            };
          }
          return {
            status: 'completed',
            output,
            effectiveModel: turn.model,
            sessionId: null,
            error: null,
          };
        } catch (error) {
          const checkpoint = signal.reason === quotaCheckpointPause;
          return {
            status: 'failed',
            output: checkpoint ? safeQuotaEvidence(turn?.partialOutput ?? '') : '',
            effectiveModel: turn?.model ?? null,
            sessionId: checkpoint ? (turn?.conversationId || null) : null,
            error: error instanceof Error ? error.message : 'Antigravity no pudo completar la etapa EGM.',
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
            error: 'No se encontró el ejecutable local de Codex para esta etapa.',
          };
        }
        const codexSessionDir = ensurePlainSubdir(dataRoot, 'codex', 'session');

        let observedModel: string | null = null;
        const result = await runCodexAppServer({
          pairing: pairing?.bindOutsideChat(),
          executable,
          cwd: codexSessionDir,
          clientVersion: appVersion,
          file: delegation.contextName,
          content: input.contextMarkdown,
          prompt: input.prompt,
          requestedModel: input.model,
          rejectModelReroute: true,
          captureQuotaOutput: true,
          authorizeDispatch: delegation.authorizeDispatch,
          signal,
          onModel: model => {
            if (model.trim()) observedModel = model.trim();
          },
        });
        if (result.status !== 'completed' || !result.output.trim()) {
          const checkpoint = signal.reason === quotaCheckpointPause;
          return {
            status: 'failed',
            output: checkpoint ? result.output : '',
            effectiveModel: observedModel,
            sessionId: checkpoint ? result.threadId : null,
            error: result.message || 'Codex no pudo completar la etapa EGM.',
          };
        }
        return {
          status: 'completed',
          output: result.output,
          effectiveModel: observedModel,
          sessionId: null,
          error: null,
        };
      }

      const provider = mapAgentIdToCliProvider(input.agentId);
      if (!provider) {
        return {
          status: 'failed',
          output: '',
          effectiveModel: null,
          sessionId: null,
          error: `Proveedor no compatible con ejecución EGM directa: ${input.agentId}.`,
        };
      }
      const executable = resolveCliExecutable(provider);
      if (!executable || !existsSync(executable)) {
        return {
          status: 'failed',
          output: '',
          effectiveModel: null,
          sessionId: null,
          error: `No se encontró el ejecutable local para ${input.agentId}. Verifica instalación y cuenta.`,
        };
      }
      const isolatedWorkdir = ensurePlainSubdir(dataRoot, 'workflows', 'egm-workdir');
      const cliResult = await runCliAgent({
        provider,
        executable,
        cwd: isolatedWorkdir,
        model: input.model,
        prompt: delegation.cliPrompt,
        authorizeDispatch: delegation.authorizeDispatch,
        ...(provider === 'claude' && { allowedTools: [] }),
        sessionId: input.sessionId,
        readOnly: true,
        captureQuotaOutput: true,
        signal,
      });
      if (cliResult.status !== 'completed' || !cliResult.output.trim()) {
        const checkpoint = signal.reason === quotaCheckpointPause;
        return {
          status: 'failed',
          output: checkpoint ? cliResult.output : '',
          effectiveModel: cliResult.effectiveModel ?? null,
          sessionId: checkpoint ? cliResult.sessionId : null,
          error: cliResult.message || `El proveedor ${input.agentId} (${input.model}) no devolvió una respuesta válida.`,
        };
      }
      const accountKey = delegation.accountKey();
      const sessionId = provider === 'claude' && input.stageId !== 'review' && accountKey ? cliResult.sessionId : null;
      return {
        status: 'completed',
        output: cliResult.output,
        effectiveModel: cliResult.effectiveModel ?? null,
        sessionId,
        ...(bindAuthor && sessionId && { authorSession: bindAuthor(sessionId) }),
        error: null,
      };
    } finally {
      clearTimeout(timer);
    }
  };
}
