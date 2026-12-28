import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AcpWorkspaceStore } from '../../../packages/storage/src/acp-workspace-store.ts';

/**
 * Siembra en `dataRoot` un proyecto con una conversación terminada: dos archivos de resultado,
 * un permiso decidido y un mensaje del agente. Sin agente real ni red.
 */
export async function seedProjectWithResults(dataRoot: string, projectRoot: string) {
  await mkdir(projectRoot, { recursive: true });
  const now = new Date().toISOString();
  const store = new AcpWorkspaceStore(dataRoot);
  store.state.projects.push({
    id: 'p-ola5', name: 'Proyecto Ola 5', root: projectRoot, createdAt: now, requestedModel: 'orchestrator',
    confirmedModel: 'orchestrator', preferences: {}, agentVersion: 'fixture', executablePath: null,
  });
  store.state.tasks.push({
    id: 't-ola5', projectId: 'p-ola5', title: 'Informe trimestral', createdAt: now, sessionId: 'saved', state: 'completed',
    stopReason: 'end_turn', requestedModel: 'orchestrator', confirmedModel: 'orchestrator', history: [
      ...['informe.md', 'cifras.csv'].map((file, index) => ({
        id: `tool-${index}`, at: now, kind: 'tool' as const, turnId: 'turn', text: `File ${file}`,
        data: { kind: 'edit', status: 'completed', rawInput: { Path: join(projectRoot, file) } },
      })),
      { id: 'perm', at: now, kind: 'permission' as const, turnId: 'turn', text: 'Permiso concedido para escribir informe.md' },
      { id: 'answer', at: now, kind: 'assistant' as const, turnId: 'turn', text: 'El margen operativo subió a 18 por ciento.' },
    ],
  });
  await writeFile(join(projectRoot, 'informe.md'), '# Informe\n\n' + Array.from({ length: 80 }, (_, i) => `Párrafo ${i + 1}.`).join('\n\n'));
  await writeFile(join(projectRoot, 'cifras.csv'), 'trimestre,margen\nQ3,18\n');
  store.save();
  return { projectId: 'p-ola5', taskId: 't-ola5', projectName: 'Proyecto Ola 5', taskTitle: 'Informe trimestral' };
}
