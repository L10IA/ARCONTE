import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron';
import { isAbsolute, join } from 'node:path';
import { bindForgeProject, ForgePackageReview } from '../../../../packages/core/src/forge-package-review.ts';
import { ForgeIsolatedExecutor } from '../../../../packages/core/src/forge-isolated-executor.ts';
import type { TrustedPublicKeyMap } from '../../../../packages/contracts/src/forge-verifier.ts';
import { ForgeActivationGateService } from '../../../../packages/core/src/forge-independent-verifier.ts';
import { ForgeLocalBackend, ForgeLocalCleanupError } from '../../../../packages/core/src/forge-local-backend.ts';
import { localPackageEvidence } from '../../../../packages/core/src/forge-local-evidence.ts';
import { PolicyBrokerService } from '../../../../packages/core/src/policy-broker-service.ts';
import { assertPlainDirectory, readAcpWorkspaceSources } from '../../../../packages/storage/src/acp-workspace-store.ts';

function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export function createForgeIsolation(dataRoot: string, getTrustedKeys: () => TrustedPublicKeyMap = () => ({})) {
  const policy = new PolicyBrokerService(dataRoot);
  const sessions = new WeakMap<Electron.WebContents, ForgePackageReview>();
  function session(event: IpcMainInvokeEvent) {
    let current = sessions.get(event.sender);
    if (!current) {
      current = new ForgePackageReview(policy, new ForgeActivationGateService(dataRoot), getTrustedKeys);
      sessions.set(event.sender, current);
    }
    return current;
  }

  async function prepare(event: IpcMainInvokeEvent, payload: Record<string, unknown>, assertSender: () => void) {
    const project = readAcpWorkspaceSources(dataRoot).projects.find(item => item.id === payload.projectId);
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!project || !owner) throw new Error('Selecciona un proyecto registrado para preparar la revisión.');
    const assertActive = bindForgeProject(project, () => readAcpWorkspaceSources(dataRoot).projects.find(item => item.id === payload.projectId), () => {
      if (owner.isDestroyed() || event.sender.isDestroyed()) throw new Error('Ventana cerrada.');
      assertSender();
    });
    try {
      return await session(event).prepare(project, payload, {
        assertActive,
        async open(extension) {
          assertActive();
          const script = extension === '.ps1';
          const selected = await dialog.showOpenDialog(owner, {
            title: script ? 'Elegir adaptador PowerShell para empaquetar sin ejecutar' : 'Revisar paquete FORJA sin ejecutar',
            defaultPath: project.root, properties: ['openFile'],
            filters: [{ name: script ? 'Adaptador de PowerShell' : 'Paquete FORJA', extensions: [extension.slice(1)] }],
          });
          return selected.canceled ? null : selected.filePaths[0] ?? null;
        },
        async save(name, purpose) {
          assertActive();
          const result = await dialog.showSaveDialog(owner, {
            title: purpose === 'request' ? 'Guardar solicitud de revisión en el proyecto' : 'Guardar paquete sin ejecutar en el proyecto',
            defaultPath: join(project.root, name), filters: [{ name: 'JSON', extensions: ['json'] }],
          });
          return result.canceled ? null : result.filePath ?? null;
        },
      });
    } catch (error) {
      if (error instanceof Error && /^\[forge:(review|package|file-size|network-url|source-sha256)\]/.test(error.message)) throw error;
      if (error instanceof SyntaxError) throw new Error('El archivo no contiene un paquete FORJA v1 en JSON válido.');
      throw new Error('No se pudo revisar el archivo. Elige un archivo local permitido dentro del proyecto y comprueba los permisos.');
    }
  }
  let active: { senderId: number; controller: AbortController; completion: Promise<unknown> } | undefined;

  async function run(event: IpcMainInvokeEvent, payload: Record<string, unknown>, assertSender: () => void) {
    if (active) throw new Error('[forge:busy] Ya hay una prueba aislada en curso. Espera a que termine o cancélala antes de iniciar otra.');
    if (typeof payload.projectId !== 'string' || typeof payload.includeInput !== 'boolean') {
      throw new Error('[forge:project] Elige un proyecto antes de iniciar una prueba aislada.');
    }
    const { projects } = readAcpWorkspaceSources(dataRoot);
    const project = projects.find(item => item.id === payload.projectId);
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!project || !owner) throw new Error('[forge:project] No encontramos el proyecto o la ventana activa. Vuelve a intentarlo desde FORJA.');
    if (!isAbsolute(project.root) || /^[/\\]{2}/.test(project.root) || /[\u0000-\u001F]/.test(project.root)) {
      throw new Error('[forge:project] La carpeta del proyecto debe estar en este equipo (no se permiten rutas de red).');
    }
    assertPlainDirectory(project.root);
    const { receiptId, projectId } = payload;
    const sender = event.sender;
    const checkProject = bindForgeProject(project, () => readAcpWorkspaceSources(dataRoot).projects.find(item => item.id === projectId), () => {
      assertSender();
      if (event.sender !== sender || BrowserWindow.fromWebContents(sender) !== owner) throw new Error('[forge:cancelled] Cambió la ventana de ejecución.');
    });
    checkProject();
    const reviewed = session(event).forLocalExecution(project, receiptId);
    if (!payload.includeInput) throw new Error('[forge:local-input] Para la prueba local elige un archivo CSV.');
    if (!policy.inspectAccess({ projectId, agentId: 'forja', capability: 'child-process' }).allowed) {
      throw new Error('[forge:permission] Falta el permiso de ejecución de FORJA para este proyecto.');
    }
    const assertContext = () => {
      checkProject();
      const current = session(event).forExecution(project, receiptId);
      if (current.packagePath !== reviewed.packagePath || current.expectedPackageSha256 !== reviewed.expectedPackageSha256) {
        throw new Error('[forge:review] Cambió el paquete revisado.');
      }
    };

    const controller = new AbortController();
    const onClosed = () => controller.abort(new Error('[forge:cancelled] Se cerró la ventana de ejecución.'));
    owner.once('closed', onClosed);
    const completion = (async () => {
      const backend = new ForgeLocalBackend('isolated-json');
      const gate = new ForgeActivationGateService(dataRoot);
      const executor = new ForgeIsolatedExecutor(policy, backend, undefined, summary => {
        assertContext();
        return gate.requireIsolatedAttestation(localPackageEvidence('isolated-json', summary), getTrustedKeys());
      });
      // Al cerrar ARCONTE el aborto cierra el cuadro de aprobación; los de elegir archivo no admiten
      // señal, así que se resuelven en cuanto llega el aborto y su respuesta se descarta.
      const file = await untilAborted(dialog.showOpenDialog(owner, {
        title: 'Elige la única entrada del paquete', defaultPath: project.root, properties: ['openFile'],
        filters: [{ name: 'Tabla CSV', extensions: ['csv'] }],
      }), controller.signal);
      controller.signal.throwIfAborted();
      assertContext();
      if (file.canceled || !file.filePaths[0]) return null;
      const result = await executor.run({ projectId: project.id, projectRoot: project.root,
        ...reviewed, inputPath: file.filePaths[0] }, async approval => {
        const decision = await dialog.showMessageBox(owner, {
          signal: controller.signal,
          type: 'warning', title: 'Aprobar una prueba aislada', buttons: ['Cancelar', 'Aprobar ejecución'], defaultId: 0, cancelId: 0,
          message: `¿Aprobar la prueba aislada de «${approval.packageId}» (${approval.version})?`,
          detail: [
            `Proyecto: ${project.name}`,
            'El adaptador local de CSV a JSON recibe solo los datos seleccionados. Sin red, comandos ni acceso a carpetas.',
            '',
            'Sellos de verificación (SHA-256):',
            `• Paquete: ${approval.packageSha256}`,
            `• Adaptador WebAssembly: ${localPackageEvidence('isolated-json', approval).fileSha256s['adapter.wasm']}`,
            ...(approval.inputSha256 ? [`• Archivo de entrada: ${approval.inputSha256}`] : []),
          ].join('\n'),
        });
        assertContext();
        return decision.response === 1;
      }, controller.signal, assertContext);
      assertContext();
      return result;
    })();
    active = { senderId: event.sender.id, controller, completion };
    try {
      return await completion;
    } finally {
      owner.removeListener('closed', onClosed);
      active = undefined;
    }
  }

  return {
    get hasActiveWork() { return !!active; },
    prepare,
    run,
    cancel(senderId: number): boolean {
      if (!active || active.senderId !== senderId) return false;
      active.controller.abort(new Error('[forge:cancelled] El usuario canceló la ejecución.'));
      return true;
    },
    async close(): Promise<void> {
      if (!active) return;
      active.controller.abort(new Error('[forge:cancelled] ARCONTE se está cerrando.'));
      await active.completion.catch(error => {
        if (error instanceof ForgeLocalCleanupError) throw error;
      });
    },
  };
}
