import { createHash } from 'node:crypto';
import { resolveActiveExtensionSet } from './local-extension-runtime.ts';

export type ProjectExtensionReader = (dataRoot: string, context: { projectId: string; projectRoot: string }) => string;

/** Keep a provider session bound to the same effective instructions. Only the digest enters local history. */
export function captureProjectExtensions(dataRoot: string, projectId: string, projectRoot: string,
  read?: ProjectExtensionReader) {
  const context = { projectId, projectRoot };
  const load = () => {
    if (!read) return resolveActiveExtensionSet(dataRoot, context);
    const instructions = read(dataRoot, context);
    return { sha256: instructions ? createHash('sha256').update(instructions).digest('hex') : undefined,
      instructionsFor: (_prompt: string) => instructions };
  };
  const active = load();
  return {
    sha256: active.sha256,
    withPrompt(prompt: string) {
      const instructions = active.instructionsFor(prompt);
      return instructions ? `${prompt}\n\n${instructions}` : prompt;
    },
    assertCurrent() {
      if (load().sha256 !== active.sha256) {
        throw new Error('Cambiaron las skills o los plugins disponibles en este proyecto. Vuelve a enviar la instrucción.');
      }
    },
  };
}
