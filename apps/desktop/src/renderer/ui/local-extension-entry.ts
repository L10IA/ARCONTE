import type { LocalExtensionKind } from '../../../../../packages/contracts/src/local-extensions.ts';

export function openLocalExtensionImporter(kind: LocalExtensionKind, itemId?: string): void {
  window.dispatchEvent(new CustomEvent('arconte:import-local-extension', { detail: itemId ? { kind, id: itemId } : kind }));
}
