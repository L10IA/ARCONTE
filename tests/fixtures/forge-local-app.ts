import { build } from 'esbuild';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { signedForgeFixture } from './forge-signature.ts';

// An independent test bundle. Never patch out/, trust in Desktop, or a packaged executable.
// Only the throwaway public key is part of this temporary bundle.
export async function forgeTestApp(root: string) {
  const material = join(root, 'test-signer');
  const app = join(root, 'test-desktop');
  await mkdir(material);
  const fixture = signedForgeFixture(material);
  await cp('out', join(app, 'out'), { recursive: true });
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'arconte-test', version: '1.0.0', main: 'out/main.cjs' }));
  let used = false;
  await build({
    entryPoints: ['apps/desktop/src/main/index.ts'], outfile: join(app, 'out', 'main.cjs'),
    bundle: true, platform: 'node', target: 'node24', format: 'cjs', external: ['electron'], loader: { '.webp': 'dataurl' },
    plugins: [{
      name: 'test-only-ephemeral-signer',
      setup(bundle) {
        bundle.onLoad({filter: /[\\/]main[\\/]forge-trust\.ts$/}, () => {
          used = true;
          return {contents: 'export const getForgeVerifierTrustedKeys=()=>Object.freeze(' + JSON.stringify(fixture.keys) + ');'};
        });
      },
    }],
  });
  if (!used) throw new Error('Falta la identidad temporal de la prueba.');
  return {app, fixture};
}
