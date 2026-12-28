import { handleDesktopIpc } from '../quota-checkpoint-admission.ts';
import { app, ipcMain } from 'electron';
import { existsSync } from 'node:fs';
import { resolveCodexExecutable } from '../../../../../packages/agents/src/codex-app-server.ts';
import { decideReviewedTeamReport } from '../../../../../packages/core/src/collaboration-service.ts';
import type { PairedCodex } from '../../../../../packages/core/src/codex-pairing.ts';
import type { PolicyBrokerService } from '../../../../../packages/core/src/policy-broker-service.ts';
import type { AuthorizeProjectDispatch } from '../../../../../packages/core/src/project-dispatch-broker.ts';
import { parseTeamInput, type TeamExecutionApi } from '../../../../../packages/contracts/src/team-execution.ts';
import type { WorkflowProjectInfo } from '../../../../../packages/core/src/workflow-studio-service.ts';
import { TeamExecutionService, type TeamApiWorkers, type TeamTemplateSource } from '../../../../../packages/core/src/team-execution-service.ts';
import { readAcpWorkspaceSources } from '../../../../../packages/storage/src/acp-workspace-store.ts';
import { desktopChannels } from '../../desktop-api.ts';
import { resolveCliExecutable } from '../cli-agent-project.ts';
import {
  type AssertSender,
  asRecord,
  maskSnapshotStatePath,
  optionalProjectId,
  rejectIpcProjectRoot,
  rejectUnsafeIpcInput,
  sanitizeIpcError,
} from './ipc-input.ts';
import { assertLabSimulatorEnabled, PACKAGED_COORDINATOR_SIMULATION_ERROR } from './lab-mode.ts';
import { createDesktopTeamExecutor } from './team-executor.ts';
import { canTakeTeamRole, teamRoles } from '../../../../../packages/contracts/src/agent-capabilities.ts';
import type { PolicyAgentId } from '../../../../../packages/contracts/src/policy-broker.ts';

const TEAM_EXECUTION_METHODS = new Set([
  'getSnapshot',
  'proposeTeamRun',
  'confirmAndLaunchTeamRun',
  'planWithOrchestrator',
  'cancelTeamRun',
  'reconcileAndRetryWorkstream',
  'setCoordinatorAvailability',
  'runTeamVerification',
  'acceptTeamReport',
]);

export function createTeamExecutionService(
  dataRoot: string,
  appVersion: string,
  policy: PolicyBrokerService,
  getProjects: () => WorkflowProjectInfo[],
  authorize: AuthorizeProjectDispatch,
  pairing: PairedCodex,
  teams: { apiWorkers?: TeamApiWorkers; templates?: TeamTemplateSource } = {},
): TeamExecutionService {
  return new TeamExecutionService(dataRoot, {
    apiWorkers: teams.apiWorkers,
    templates: teams.templates,
    getTasks: () => readAcpWorkspaceSources(dataRoot).tasks,
    policyBroker: policy,
    getProjects,
    inspectAvailability: async () => {
      const testMode = !app.isPackaged && process.env.ARCONTE_TEAM_TEST_EXECUTOR === '1';
      const functionsFor = (id: PolicyAgentId) => {
        const roles = teamRoles.filter(role => canTakeTeamRole(id, role));
        return { roles, supportsReadOnly: roles.length > 0 };
      };
      const agyExe = testMode ? 'agy.exe' : resolveCliExecutable('gemini');
      const claudeExe = testMode ? 'claude.exe' : resolveCliExecutable('claude');
      const codexExe = testMode
        ? 'codex.exe'
        : resolveCodexExecutable({ appDataFallback: app.getPath('appData') });
      const agyInstalled = Boolean(agyExe && (testMode || existsSync(agyExe)));
      return [
        {
          agentId: 'antigravity',
          installed: agyInstalled,
          // Proyectos usa ACP con permisos supervisados. Equipos ejecuta turnos aislados en perfil temporal sin herramientas.
          ...functionsFor('antigravity'),
          defaultModel: 'gemini-4-neon-high',
          quotaState: 'unknown',
          detail: testMode
            ? 'Ejecutor simulado de Antigravity.'
            : agyInstalled
              ? 'Antigravity CLI detectada para turnos aislados de solo texto con tu suscripción.'
              : 'Antigravity CLI no localizada.',
        },
        {
          agentId: 'claude-code',
          installed: Boolean(claudeExe && (testMode || existsSync(claudeExe))),
          ...functionsFor('claude-code'),
          defaultModel: 'claude-opus-5-5',
          quotaState: 'unknown',
          detail: claudeExe
            ? 'Claude Code CLI detectada para consultas de texto del equipo.'
            : 'Claude Code CLI no localizada.',
        },
        {
          agentId: 'codex',
          installed: Boolean(codexExe && (testMode || existsSync(codexExe))),
          ...functionsFor('codex'),
          defaultModel: 'gpt-6.2-astra',
          quotaState: 'unknown',
          detail: codexExe ? 'Codex CLI detectada (sandbox read-only).' : 'Codex CLI no localizada.',
        },
        {
          agentId: 'opencode',
          installed: false,
          ...functionsFor('opencode'),
          defaultModel: 'kimi-k2',
          quotaState: 'unknown',
          detail: 'Sin modo de solo lectura verificable para equipos.',
        },
      ];
    },
    teamExecutor: createDesktopTeamExecutor(dataRoot, appVersion, authorize, undefined, pairing),
  });
}

function localTeamInput<M extends Exclude<keyof TeamExecutionApi, 'getSnapshot'>>(method: M, payload: unknown) {
  return { ...parseTeamInput(method, payload), authority: 'local-authored' };
}

export function registerTeamExecution(
  assertSender: AssertSender,
  teamExecution: TeamExecutionService,
  getProjects: () => WorkflowProjectInfo[],
): void {
  handleDesktopIpc(ipcMain, desktopChannels.teamExecution, assertSender, async (event, method: unknown, input: unknown) => {
    try {
      if (typeof method !== 'string' || !TEAM_EXECUTION_METHODS.has(method)) {
        throw new Error(`Operación de ejecución en equipo desconocida: ${String(method)}`);
      }
      rejectUnsafeIpcInput(input);
      if (method === 'getSnapshot') {
        const id = input && typeof input === 'object' ? asRecord(input).projectId : input;
        if (id !== undefined && (typeof id !== 'string' || id.length > 256)) {
          throw new Error('[team:invalid-input] projectId debe ser texto de hasta 256 caracteres.');
        }
        return maskSnapshotStatePath(await teamExecution.getSnapshot(optionalProjectId(input)));
      }
      const payload = rejectIpcProjectRoot(asRecord(input), 'team:unsafe-project-root');
      switch (method) {
        case 'proposeTeamRun':
          return maskSnapshotStatePath(await teamExecution.proposeTeamRun(localTeamInput(method, payload)));
        case 'confirmAndLaunchTeamRun':
          return maskSnapshotStatePath(await teamExecution.confirmAndLaunchTeamRun(localTeamInput(method, payload)));
        case 'planWithOrchestrator':
          return maskSnapshotStatePath(await teamExecution.planWithOrchestrator(localTeamInput(method, payload)));
        case 'cancelTeamRun':
          return maskSnapshotStatePath(await teamExecution.cancelTeamRun(localTeamInput(method, payload)));
        case 'reconcileAndRetryWorkstream':
          return maskSnapshotStatePath(
            await teamExecution.reconcileAndRetryWorkstream(localTeamInput(method, payload)),
          );
        case 'setCoordinatorAvailability':
          assertLabSimulatorEnabled(app.isPackaged, PACKAGED_COORDINATOR_SIMULATION_ERROR);
          return maskSnapshotStatePath(
            await teamExecution.setCoordinatorAvailability(localTeamInput(method, payload)),
          );
        case 'runTeamVerification':
          return maskSnapshotStatePath(await teamExecution.runTeamVerification(localTeamInput(method, payload)));
        case 'acceptTeamReport':
          return maskSnapshotStatePath(
            await decideReviewedTeamReport(teamExecution, getProjects(), localTeamInput(method, payload)),
          );
      }
    } catch (error) {
      throw sanitizeIpcError(error, 'No se pudo completar la operación de ejecución en equipo.');
    }
  });
}
