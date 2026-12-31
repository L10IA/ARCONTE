import type { ExtensionReviewApi } from '../../../../../../packages/contracts/src/extension-review.ts';
import type { ForgeCapabilityRecord } from '../../../../../../packages/contracts/src/forge.ts';
import type { LocalExtensionsApi } from '../../../../../../packages/contracts/src/local-extensions.ts';
import type { OrganizationSnapshot } from '../../../../../../packages/contracts/src/organization.ts';

export interface SkillDraft { name: string; description: string; instructions: string }
export interface SkillApi {
  organization: { snapshot(): Promise<OrganizationSnapshot> };
  localExtensions: Pick<LocalExtensionsApi, 'create' | 'manage' | 'list'>;
  extensions: Pick<ExtensionReviewApi, 'commands'>;
}

/**
 * Guarda la herramienta y la activa solo en este proyecto. Devuelve su comando en el chat.
 * `saved` es la que ya se guardó en un intento anterior: repetir solo la activa.
 */
export async function installSkill(api: SkillApi, projectId: string, draft: SkillDraft, saved: string,
  onSaved: (id: string) => void): Promise<string> {
  let row = saved ? (await api.localExtensions.list()).find(item => item.id === saved) : undefined;
  if (!row) {
    // El alcance usa el identificador de Organización, no el del chat.
    const target = (await api.organization.snapshot()).entities.find(entity => entity.kind === 'project' && !entity.archivedAt &&
      entity.source?.provider === 'acp-v1' && entity.source.nativeId === projectId);
    if (!target) throw new Error('No se encontró este proyecto en Organización. Elige otro proyecto.');
    const { id, items } = await api.localExtensions.create({ kind: 'skill', ...draft,
      scope: { mode: 'selected', organizationIds: [], projectIds: [target.id] } });
    onSaved(id);
    row = items.find(item => item.id === id)!;
  }
  // Se activa con el mismo alcance que ya se revisó. Cambiarlo aquí pediría otra revisión.
  if (!row.enabled) await api.localExtensions.manage({ action: 'enable', items: [{ id: row.id, revision: row.revision }] });
  const entry = (await api.extensions.commands(projectId)).find(item => item.id === 'skill:' + row.id);
  if (!entry) throw new Error('Se instaló, pero no aparece en el chat de este proyecto. Revisa su alcance en la biblioteca.');
  return entry.command;
}

/** Lo que falta para usar PDF o imágenes. Son las condiciones que FORJA vuelve a comprobar al ejecutar. */
export function missingStep(cap: ForgeCapabilityRecord): 'test' | 'approve' | 'blocked' | null {
  if (cap.sourceKind === 'imported-untrusted') return 'blocked';
  const current = (receipt?: { version: string; packageSha256: string }) =>
    receipt?.version === cap.activeVersion && receipt.packageSha256 === cap.packageSha256;
  if (!cap.lastSandbox?.passed || !current(cap.lastSandbox)) return 'test';
  if (cap.status === 'active' && current(cap.approval)) return null;
  return cap.status === 'sandbox-passed' ? 'approve' : 'test';
}
