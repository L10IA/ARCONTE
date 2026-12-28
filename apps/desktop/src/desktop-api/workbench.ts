import type { ForgeApi, ForgeExternalApi, ForgeIsolationApi } from '../../../../packages/contracts/src/forge.ts';
import type { ArconteHubApi } from '../../../../packages/contracts/src/arconte-hub.ts';
import type { OrganizationApi } from '../../../../packages/contracts/src/organization.ts';

export interface WorkbenchApi {
  forge: ForgeApi & ForgeIsolationApi & ForgeExternalApi;
  arconteHub: ArconteHubApi;
  organization: OrganizationApi;
}

export const workbenchChannels = {
  forge: 'arconte:forge',
  arconteHub: 'arconte:arconte-hub',
  organization: 'arconte:organization',
} as const;
