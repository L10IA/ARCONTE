import { app, BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { resolveCodexExecutable } from '../../../../packages/agents/src/codex-app-server.ts';
import { runForgeAgentTurn } from '../../../../packages/agents/src/forge-agent-turn.ts';
import { DEFAULT_CLAUDE_MODEL } from '../../../../packages/contracts/src/preferences.ts';
import { forgeAgentInvocationEnabled, type ForgeExternalReview } from '../../../../packages/contracts/src/forge.ts';
import { ForgeExternalService } from '../../../../packages/core/src/forge-external-service.ts';
import { localImages } from '../../../../packages/core/src/forge-local-images.ts';
import type { PairedCodex } from '../../../../packages/core/src/codex-pairing.ts';
import type { TrustedPublicKeyMap } from '../../../../packages/contracts/src/forge-verifier.ts';
import { ForgeLocalCleanupError } from '../../../../packages/core/src/forge-local-backend.ts';
import { PreferencesService } from '../../../../packages/core/src/preferences-service.ts';
import { readAcpWorkspaceSources } from '../../../../packages/storage/src/acp-workspace-store.ts';
import { resolveCliExecutable } from './cli-agent-project.ts';
import { resolveMcpRelay } from './mcp-relay.ts';

const actors = { desktop: 'ARCONTE Desktop', codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity' };

function metadata(review: ForgeExternalReview): string {
  return [
    `Acción ${review.action} · versión ${review.version}`, `Origen ${review.origin}`, `Revisión ${review.revision}`,
    `Licencia ${review.license} · SHA-256 del aviso ${review.licenseSha256}`, `SHA-256 del código externo ${review.sourceSha256}`,
    `SHA-256 del paquete ${review.packageSha256}`,
  ].join('\n');
}

function confirm(owner: BrowserWindow, signal: AbortSignal, title: string, message: string, detail: string, action: string) {
  signal.throwIfAborted();
  return dialog.showMessageBox(owner, {
    type: 'warning', title, message, detail, buttons: ['Cancelar', action], defaultId: 0, cancelId: 0, signal,
  }).then(result => {
    signal.throwIfAborted();
    return result.response === 1;
  });
}

export const externalMethods = new Set([
  'reviewExternal', 'qualifyExternal', 'activateExternal', 'rollbackExternal', 'invokeExternal', 'cancelExternal',
]);

export function createForgeExternal(dataRoot: string, getTrustedKeys: () => TrustedPublicKeyMap = () => ({}), pairing?: PairedCodex) {
  const service = new ForgeExternalService(dataRoot, undefined, getTrustedKeys);
  const pending = new Set<{ projectId: string; ownerId: number; method: string; controller: AbortController; completion: Promise<unknown> }>();
  let closing = false;
  const agentInvocation = forgeAgentInvocationEnabled(app.isPackaged, process.env.ARCONTE_FORGE_AGENT_LAB);

  async function handle(event: IpcMainInvokeEvent, method: string, payload: Record<string, unknown>) {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (closing || !owner) throw new Error('La ventana de FORJA se está cerrando.');
    const project = readAcpWorkspaceSources(dataRoot).projects.find(item => item.id === payload.projectId);
    if (!project) throw new Error('Selecciona un proyecto registrado para usar la capacidad externa.');
    const { id: projectId } = project;
    const active = [...pending].find(job => job.method !== 'rollbackExternal');
    if (method === 'cancelExternal') {
      if (!active || active.projectId !== projectId || active.ownerId !== owner.id) return false;
      active.controller.abort(new Error('El usuario canceló la operación de FORJA.'));
      return true;
    }
    const review = service.review(projectId);
    if (method === 'reviewExternal') return { ...review, agentInvocation };
    if ((active && method !== 'rollbackExternal') || [...pending].some(job => job.method === 'rollbackExternal')) {
      throw new Error('Hay una operación de FORJA en curso. Puedes cancelarla desde su proyecto.');
    }
    const controller = new AbortController();
    const { signal } = controller;
    const onClosed = () => controller.abort(new Error('Se cerró la ventana de FORJA.'));
    owner.once('closed', onClosed);
    const projectLine = `Proyecto ${project.name}\nCarpeta ${project.root}`;
    const requireSameActivation = () => {
      signal.throwIfAborted();
      const current = service.review(projectId);
      if (!current.active || !current.activationId || current.activationId !== payload.activationId) {
        throw new Error('La activación cambió. Revisa el estado de FORJA en este proyecto.');
      }
      return current.activationId;
    };
    const completion = (async () => {
      switch (method) {
        case 'qualifyExternal':
          return service.qualify(projectId, approval => confirm(owner, signal, 'Probar capacidad externa',
            `Probar el adaptador local de ${approval.packageId} ${approval.version}`,
            [projectLine, metadata(review), `SHA-256 del adaptador WebAssembly ${localImages.crc.sha256}`,
              `Entrada de prueba ${JSON.stringify(review.qaInput)} · resultado esperado ${review.qaOutput}`,
              `SHA-256 de la entrada de prueba ${approval.inputSha256}`,
              'FORJA calculará el CRC-32 sin ejecutar el script externo, abrir archivos ni conectarse a la red.'].join('\n'),
            'Ejecutar prueba'), signal);
        case 'activateExternal': {
          if (typeof payload.expectedHash !== 'string') throw new Error('Falta la huella de la versión revisada.');
          return service.activate(projectId, payload.expectedHash, approved => confirm(owner, signal, 'Aprobar capacidad externa',
            `Activar ${approved.name} para ${project.name}`,
            [projectLine, metadata(approved), `Prueba aislada superada · ${JSON.stringify(approved.qaInput)} → ${approved.qaOutput}`,
              `Adaptador local WebAssembly · SHA-256 ${localImages.crc.sha256}`,
              'Permite calcular el CRC-32 de un texto de hasta 8192 bytes. El adaptador no tiene acceso a la red ni a archivos.',
              agentInvocation
                ? 'Disponible desde Desktop, Codex, Claude Code y Antigravity. Cada envío al proveedor requiere tu confirmación.'
                : 'Disponible desde Desktop. La invocación desde agentes todavía no está habilitada.',
              'Puedes revertir la activación desde FORJA.'].join('\n'), 'Aprobar esta versión'));
        }
        case 'rollbackExternal': {
          if (!review.rollbackId || payload.rollbackId !== review.rollbackId) throw new Error('Cambió la revisión que intentas revertir.');
          if (await confirm(owner, signal, 'Revertir activación', `Revertir ${review.name} para ${project.name}`,
            [projectLine, metadata(review), 'Volver al estado anterior a esta incorporación retira el acceso de Desktop y de sus agentes.'].join('\n'),
            'Revertir activación')) {
            service.rollback(projectId, review.rollbackId);
            if (active?.projectId === projectId) active.controller.abort(new Error('La activación de FORJA se revirtió.'));
          }
          return;
        }
        case 'invokeExternal': {
          const { provider, text } = payload;
          if (typeof text !== 'string' || !text.isWellFormed() || Buffer.byteLength(text, 'utf8') > 8192) {
            throw new Error('La entrada admite hasta 8192 bytes de texto UTF-8 válido.');
          }
          const activationId = requireSameActivation();
          if (provider === 'desktop') {
            return service.invoke(projectId, { provider, sessionId: randomUUID(), activationId }, text, signal);
          }
          if (provider !== 'codex' && provider !== 'claude-code' && provider !== 'antigravity') throw new Error('Proveedor desconocido.');
          if (!agentInvocation) throw new Error('La invocación desde agentes todavía no está habilitada. Ejecuta la capacidad desde ARCONTE Desktop.');
          const executable = provider === 'codex' ? resolveCodexExecutable()
            : resolveCliExecutable(provider === 'antigravity' ? 'gemini' : 'claude');
          if (!executable) throw new Error(`No se encontró el ejecutable de ${actors[provider]}.`);
          const relayExecutable = resolveMcpRelay();
          if (!relayExecutable) throw new Error('No se encontró el relevo MCP de ARCONTE. Reinstala la aplicación.');
          const claudeModel = (() => {
            try {
              return new PreferencesService(dataRoot).get().defaultCliModels.claude || DEFAULT_CLAUDE_MODEL;
            } catch {
              return DEFAULT_CLAUDE_MODEL;
            }
          })();
          const result = await runForgeAgentTurn({
            provider, projectId, text, executable, relayExecutable, signal,
            pairing: provider === 'codex' ? pairing?.bindOutsideChat() : undefined,
            model: provider === 'claude-code' ? claudeModel : undefined,
            approveDispatch: async (recipient, verified, approvedText) => {
              if (recipient !== provider || approvedText !== text) throw new Error('Cambió el destino o la entrada de la solicitud.');
              requireSameActivation();
              const permitted = await confirm(owner, signal, 'Autorizar envío al agente', `Enviar texto a ${actors[provider]} y ejecutar ${review.action}`,
                [projectLine, `SHA-256 del paquete ${review.packageSha256}`, `Cliente ${executable}`,
                  verified ? 'Cuenta verificada por el cliente nativo.' : 'Este cliente no acredita la cuenta.',
                  ...(provider === 'claude-code' ? [`Modelo solicitado: ${claudeModel}.`] : []),
                  ...(provider === 'antigravity' ? ['Antigravity puede cargar su perfil local y leer archivos por su cuenta.'] : []),
                  'El proveedor recibirá esta entrada y el resultado de la herramienta.', 'Entrada exacta',
                  JSON.stringify(text).replace(/[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
                    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))].join('\n'),
                'Enviar una vez');
              requireSameActivation();
              return permitted;
            },
            list: async session => session.projectId === projectId && session.provider === provider ? requireSameActivation() : null,
            invoke: async (session, input, callSignal) => {
              if (session.projectId !== projectId || session.provider !== provider || session.activationId !== requireSameActivation() || input !== text) {
                throw new Error('La solicitud del agente difiere de la operación aprobada.');
              }
              return service.invoke(projectId, session, input, AbortSignal.any([signal, callSignal]));
            },
          });
          requireSameActivation();
          return result.output;
        }
        default: throw new Error('Operación desconocida de FORJA.');
      }
    })();
    const job = { projectId, ownerId: owner.id, method, controller, completion };
    pending.add(job);
    try {
      return await completion;
    } finally {
      owner.removeListener('closed', onClosed);
      pending.delete(job);
    }
  }

  async function stopActive(reason: string) {
    const jobs = [...pending];
    for (const job of jobs) job.controller.abort(new Error(reason));
    const results = await Promise.allSettled(jobs.map(job => job.completion));
    for (const result of results) if (result.status === 'rejected' && result.reason instanceof ForgeLocalCleanupError) throw result.reason;
  }

  return {
    handle, stopActive,
    async close() {
      closing = true;
      try { await stopActive('ARCONTE se está cerrando.'); } finally { service.close(); }
    },
  };
}
