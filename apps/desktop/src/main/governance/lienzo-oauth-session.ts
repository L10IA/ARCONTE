import type { LienzoConnectorPublicMeta } from '../../../../../packages/contracts/src/lienzo.ts';
import type { LienzoConnectorVault } from '../../../../../packages/core/src/lienzo-connectors-vault.ts';
import {
  buildLienzoOAuthAuthorizationUrl,
  exchangeLienzoOAuthCode,
  generatePkcePair,
  LIENZO_OAUTH_PROVIDERS,
  startOneShotOAuthLoopback,
  type LienzoOAuthProvider,
  type OneShotLoopbackHandle,
} from '../../../../../packages/core/src/lienzo-oauth-pkce.ts';

export interface StartLienzoOAuthFlowInput {
  provider: LienzoOAuthProvider;
  clientId: string;
  scopes?: string[];
  timeoutMs?: number;
}

/**
 * Coordina el flujo OAuth 2.0 PKCE en escritorio para Figma y Canva:
 * - Abre un listener loopback `127.0.0.1` de un solo uso.
 * - Valida que la URL de autorización pertenece al host oficial del proveedor.
 * - Abre el navegador del sistema (`openExternalUrl`).
 * - Intercambia el código con `code_verifier` y guarda el `access_token`
 *   directamente en la bóveda cifrada DPAPI (`LienzoConnectorVault`).
 * - Devuelve al renderer únicamente metadatos públicos (jamás el token).
 */
export function createLienzoOAuthManager(
  vault: Pick<LienzoConnectorVault, 'setSecret'>,
  openExternalUrl: (url: string) => Promise<void>,
  fetchImpl?: typeof fetch,
) {
  let activeLoopback: OneShotLoopbackHandle | null = null;

  async function cancelActive(): Promise<void> {
    if (!activeLoopback) return;
    const handle = activeLoopback;
    activeLoopback = null;
    await handle.close();
  }

  return {
    async startOAuthPkceFlow(input: StartLienzoOAuthFlowInput): Promise<LienzoConnectorPublicMeta> {
      if (input.provider !== 'figma' && input.provider !== 'canva') {
        throw new Error('OAuth PKCE solo está disponible para Figma y Canva.');
      }
      await cancelActive();

      const pkce = generatePkcePair();
      const loopback = await startOneShotOAuthLoopback({
        expectedState: pkce.state,
        timeoutMs: input.timeoutMs ?? 120_000,
      });
      activeLoopback = loopback;

      try {
        const start = buildLienzoOAuthAuthorizationUrl({
          provider: input.provider,
          clientId: input.clientId,
          redirectUri: loopback.redirectUri,
          scopes: input.scopes,
          pkce,
        });

        const parsed = new URL(start.authorizationUrl);
        const allowedHosts = LIENZO_OAUTH_PROVIDERS[input.provider].allowedHosts;
        if (parsed.protocol !== 'https:' || !allowedHosts.includes(parsed.hostname)) {
          throw new Error('URL de autorización OAuth fuera del dominio oficial del proveedor.');
        }

        await openExternalUrl(start.authorizationUrl);
        const callback = await loopback.waitForCode();

        const token = await exchangeLienzoOAuthCode({
          provider: input.provider,
          clientId: input.clientId,
          code: callback.code,
          redirectUri: loopback.redirectUri,
          codeVerifier: pkce.codeVerifier,
          fetchImpl,
        });

        const expiresAt = token.expiresInSec
          ? new Date(Date.now() + token.expiresInSec * 1000).toISOString()
          : null;

        return vault.setSecret({
          provider: input.provider,
          label: input.provider === 'figma' ? 'Figma' : 'Canva',
          authMode: 'oauth-pkce',
          secret: token.accessToken,
          scopes: token.scope ? token.scope.split(/\s+/).filter(Boolean) : start.scopes,
          expiresAt,
        });
      } finally {
        if (activeLoopback === loopback) activeLoopback = null;
        await loopback.close();
      }
    },

    cancelActive,
  };
}
