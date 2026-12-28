import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

// Solo para artefactos sintéticos. No configurar en el caso que audita dist real.
export function usePrivacyFixture(t: TestContext) {
  const previous = process.env.ARCONTE_PRIVACY_IDENTIFIERS;
  const directory = mkdtempSync(join(tmpdir(), 'arconte-privacy-'));
  const file = join(directory, 'identifiers.json');
  t.after(() => {
    if (previous === undefined) delete process.env.ARCONTE_PRIVACY_IDENTIFIERS;
    else process.env.ARCONTE_PRIVACY_IDENTIFIERS = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  writeFileSync(file, JSON.stringify({ version: 1, terms: ['Nébula Hub', 'muestra.7+demo', 'perfil_sintetico'] }));
  process.env.ARCONTE_PRIVACY_IDENTIFIERS = file;
  return file;
}
