import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { IpcMain } from 'electron';
import { AcpWorkspaceStore } from '../../packages/storage/src/acp-workspace-store.ts';
import { AcpWorkspaceService, type WorkspaceAgent, type WorkspaceAgentOptions } from '../../packages/core/src/acp-workspace-service.ts';

const config = () => [{ id: 'model', name: 'Modelo', category: 'model', currentValue: 'fixture', options: [{ value: 'fixture', name: 'Agente de prueba local' }] }, { id: 'mode', name: 'Modo', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Revisión' }] }];
export const exampleForm = { version: 1, id: 'entrega', title: 'Unos datos para empezar', description: 'Define el alcance de la siguiente entrega.', fields: [
  { id: 'nombre', type: 'text', label: 'Nombre del proyecto', required: true },
  { id: 'tipo', type: 'select', label: 'Tipo de trabajo', required: true, options: [{ id: 'app', label: 'Aplicación' }, { id: 'documento', label: 'Documento' }] },
  { id: 'objetivo', type: 'textarea', label: 'Qué quieres conseguir', required: true },
  { id: 'fecha', type: 'date', label: 'Fecha deseada' },
  { id: 'resumen', type: 'checkbox', label: 'Incluir un resumen al terminar' },
] };
const options = [{ id: 'codigo', label: 'Código legible', description: 'Resaltado por lenguaje y copia fiel.' }, { id: 'markdown', label: 'Markdown completo', description: 'Tablas, listas y bloques de código.' }, { id: 'formularios', label: 'Preguntas claras', description: 'Respuestas con opciones y campos.' }];
export function sampleMessage(kind: string): string {
  const schema = kind === 'form' ? exampleForm : { version: 1, id: kind, title: kind === 'single' ? 'Por dónde empezamos' : 'Qué quieres revisar', allowFreeText: true, fields: [{ id: 'prioridades', type: kind === 'single' ? 'single' : 'multiple', label: 'Prioridades de esta entrega', required: true, options }] };
  return '## Una conversación con todo a la vista\n\nEl código, las decisiones y tus respuestas conservan su lugar en el hilo.\n\n| Contenido | Presentación |\n| --- | --- |\n| Código | Resaltado por lenguaje |\n| Preguntas | Controles con validación |\n\n- **Markdown** con estructura y texto legible.\n- El historial conserva tu respuesta.\n\n> Esta conversación usa datos de prueba identificados.\n\n```typescript\ninterface Proyecto { nombre: string; listo: boolean }\n\nexport function preparar(nombre: string): Proyecto {\n  // Conserva el contexto de la conversación.\n  return { nombre, listo: true };\n}\n```\n\n```arconte-form\n' + JSON.stringify(schema) + '\n```';
}
export function installFixture(ipcMain: IpcMain, root: string) {
  const store = new AcpWorkspaceStore(root);
  const calls: string[] = [];
  const agents: DemoAgent[] = [];
  class DemoAgent implements WorkspaceAgent {
    sessions = new Map<string, { sessionId: string; configOptions: ReturnType<typeof config> }>();
    constructor(readonly options: WorkspaceAgentOptions) {}
    async start() { return { agentInfo: { version: 'fixture-conversation-1' } }; }
    async newSession() { const s = { sessionId: `fixture-${this.sessions.size}`, configOptions: config() }; this.sessions.set(s.sessionId, s); return s; }
    async resumeSession(id: string) { const s = { sessionId: id, configOptions: config() }; this.sessions.set(id, s); return s; }
    getSession(id: string) { return this.sessions.get(id)!; }
    async setConfigOption(id: string, key: string, value: string) { this.getSession(id).configOptions.find(c => c.id === key)!.currentValue = value; return this.getSession(id); }
    selectModel(id: string, value: string) { return this.setConfigOption(id, 'model', value); }
    async prompt(sessionId: string, text: string, presentation?: string) {
      calls.push(text);
      if (presentation) calls.push('presentation:' + presentation);
      const output = text.startsWith('Respuesta a') ? '## Respuesta recibida\n\nLas elecciones y el comentario llegaron a esta sesión de prueba.' : sampleMessage(text.includes('única') ? 'single' : text.includes('formulario') ? 'form' : 'multiple');
      for (const part of [output.slice(0, 90), output.slice(90)]) {
        this.options.onUpdate({ sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } } });
        await new Promise(r => setTimeout(r, 120));
      }
      return { stopReason: 'end_turn' };
    }
    cancel() {}
    async dispose() {}
  }
  const service = new AcpWorkspaceService(store, () => 'test-only', options => { const agent = new DemoAgent(options); agents.push(agent); return agent; }, async () => () => {});
  ipcMain.removeHandler('arconte:acp');
  ipcMain.handle('arconte:acp', async (_event, method, ...args) => {
    if (method === 'listOutputs') return [];
    const methods: Record<string, (...args: any[]) => any> = {
      snapshot: () => service.snapshot(), createProject: (name, path) => service.createProject(name, path), removeProject: id => service.removeProject(id),
      connect: id => service.connect(id), configure: (id, key, value) => service.configure(id, key, value),
      createTask: (id, title) => service.createTask(id, title), send: (id, text, dispatchId) => service.send(id, text, dispatchId),
      respondToForm: (taskId, entryId, formId, answers, dispatchId) => service.respondToForm(taskId, entryId, formId, answers, dispatchId),
      recover: id => service.recover(id), cancel: id => service.cancel(id),
    };
    if (!methods[method]) throw new Error('Unexpected test method: ' + method);
    return methods[method](...args);
  });
  const projectRoot = join(root, 'Proyecto de revisión'); mkdirSync(projectRoot, { recursive: true });
  return { service, calls, projectRoot, close: () => service.dispose() };
}
