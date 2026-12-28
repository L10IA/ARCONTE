import type { ForgeRunApproval } from './forge-isolated-executor.ts';
import { computePackageDiff } from './forge-independent-verifier.ts';
import { localImages } from './forge-local-images.ts';

export type LocalTarget = 'catalog' | 'isolated-json';
type Identity = Pick<ForgeRunApproval, 'packageId' | 'version' | 'packageSha256' | 'sources'>;

// These are package identities, never executable payloads. The matching engine is compiled into Desktop.
const catalog = 'c05ce873947f77dd53fe70483e0da58a4f7a3a415855adf32de54dc43a2a253f';
const example = '88bda6d5eddc6160a67d4406077881e7ebcd7aa2534d6ee3222672b7ebf8a518';

export function localAdapter(kind: LocalTarget, run: Identity) {
  if (run.sources.length) return null;
  if (kind === 'catalog' && run.packageId === 'sheetjs-crc32' && run.version === '1.2.0' &&
      run.packageSha256 === catalog) return 'crc' as const;
  if (kind === 'isolated-json' && run.packageId === 'csv-json' && run.version === '1.0.0' &&
      run.packageSha256 === example) return 'csv' as const;
  return null;
}

export function localPackageEvidence(kind: LocalTarget, run: Identity) {
  const adapter = localAdapter(kind, run);
  if (!adapter) throw new Error('[forge:local-unsupported] Esta versión no tiene un adaptador local. Puedes revisarla sin ejecutarla.');
  const fileSha256s = { 'package.json': run.packageSha256, 'adapter.wasm': localImages[adapter].sha256 };
  return {
    acquisitionId: 'local-wasm-v1:' + kind + ':' + run.packageId, capabilityId: run.packageId,
    version: run.version, packageSha256: run.packageSha256, fileSha256s,
    effectivePermissions: {
      files: [], processes: [], network: [], accounts: [], allowPrivilegeEscalation: false as const, allowPowerControl: false as const,
    },
    diffEntries: computePackageDiff(null, fileSha256s),
  };
}

export const localCatalogIdentity = 'local-wasm-v1:catalog:' + localImages.crc.sha256;
