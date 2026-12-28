import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type LienzoOAuthProvider = 'figma' | 'canva';

export interface LienzoOAuthProviderConfig {
  provider: LienzoOAuthProvider;
  authorizeEndpoint: string;
  tokenEndpoint: string;
  defaultScopes: readonly string[];
  allowedHosts: readonly string[];
}

export const LIENZO_OAUTH_PROVIDERS: Readonly<Record<LienzoOAuthProvider, LienzoOAuthProviderConfig>> = {
  figma: {
    provider: 'figma',
    authorizeEndpoint: 'https://www.figma.com/oauth',
    tokenEndpoint: 'https://api.figma.com/v1/oauth/token',
    defaultScopes: ['file_content:read'],
    allowedHosts: ['www.figma.com', 'api.figma.com'],
  },
  canva: {
    provider: 'canva',
    authorizeEndpoint: 'https://www.canva.com/api/oauth/authorize',
    tokenEndpoint: 'https://api.canva.com/rest/v1/oauth/token',
    defaultScopes: ['design:meta:read', 'asset:read'],
    allowedHosts: ['www.canva.com', 'api.canva.com'],
  },
};

export interface LienzoPkcePair {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  state: string;
}

export interface LienzoOAuthStartInput {
  provider: LienzoOAuthProvider;
  clientId: string;
  redirectUri: string;
  scopes?: readonly string[];
  pkce?: LienzoPkcePair;
}

export interface LienzoOAuthStartResult {
  provider: LienzoOAuthProvider;
  authorizationUrl: string;
  pkce: LienzoPkcePair;
  redirectUri: string;
  scopes: string[];
}

export interface LienzoOAuthTokenResult {
  provider: LienzoOAuthProvider;
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  expiresInSec?: number;
  scope?: string;
}

export class LienzoOAuthError extends Error {
  readonly code:
    | 'invalid-client'
    | 'invalid-redirect'
    | 'state-mismatch'
    | 'callback-error'
    | 'callback-timeout'
    | 'callback-cancelled'
    | 'token-exchange-failed';

  constructor(code: LienzoOAuthError['code'], message: string) {
    super(`[lienzo:oauth:${code}] ${message}`);
    this.name = 'LienzoOAuthError';
    this.code = code;
  }
}

function toBase64Url(bytes: Buffer): string {
  return bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function generatePkcePair(): LienzoPkcePair {
  const codeVerifier = toBase64Url(randomBytes(48)); // 64 chars (RFC 7636: 43..128)
  const codeChallenge = toBase64Url(createHash('sha256').update(codeVerifier, 'ascii').digest());
  const state = toBase64Url(randomBytes(24));
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: 'S256',
    state,
  };
}

export function verifyPkceChallenge(codeVerifier: string, codeChallenge: string): boolean {
  if (codeVerifier.length < 43 || codeVerifier.length > 128) return false;
  const computed = toBase64Url(createHash('sha256').update(codeVerifier, 'ascii').digest());
  return computed === codeChallenge;
}

function assertLoopbackRedirectUri(rawUri: string): URL {
  let url: URL;
  try {
    url = new URL(rawUri);
  } catch {
    throw new LienzoOAuthError('invalid-redirect', 'La redirect_uri de OAuth no es una URL válida.');
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) {
    throw new LienzoOAuthError(
      'invalid-redirect',
      'Por seguridad (RFC 8252), OAuth PKCE en escritorio solo acepta redirect_uri loopback http://127.0.0.1:<puerto>/callback.',
    );
  }
  return url;
}

export function buildLienzoOAuthAuthorizationUrl(input: LienzoOAuthStartInput): LienzoOAuthStartResult {
  const clientId = input.clientId.trim();
  if (!clientId || clientId.length > 256) {
    throw new LienzoOAuthError(
      'invalid-client',
      'Se requiere un client_id de aplicación OAuth registrado por el usuario (ARCONTE no incluye secretos de app).',
    );
  }
  const redirect = assertLoopbackRedirectUri(input.redirectUri);
  const config = LIENZO_OAUTH_PROVIDERS[input.provider];
  const pkce = input.pkce ?? generatePkcePair();
  const scopes = (input.scopes && input.scopes.length > 0 ? [...input.scopes] : [...config.defaultScopes])
    .map(s => s.trim())
    .filter(Boolean);

  const authUrl = new URL(config.authorizeEndpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirect.toString());
  authUrl.searchParams.set('scope', scopes.join(' '));
  authUrl.searchParams.set('state', pkce.state);
  authUrl.searchParams.set('code_challenge', pkce.codeChallenge);
  authUrl.searchParams.set('code_challenge_method', pkce.codeChallengeMethod);

  return {
    provider: input.provider,
    authorizationUrl: authUrl.toString(),
    pkce,
    redirectUri: redirect.toString(),
    scopes,
  };
}

export interface OneShotLoopbackHandle {
  redirectUri: string;
  waitForCode(): Promise<{ code: string; state: string }>;
  close(): Promise<void>;
}

/**
 * Ephemeral 127.0.0.1 one-shot OAuth callback listener.
 * Accepts exactly one valid state-matching callback and shuts down immediately.
 */
export async function startOneShotOAuthLoopback(options: {
  expectedState: string;
  timeoutMs?: number;
  callbackPath?: string;
}): Promise<OneShotLoopbackHandle> {
  const callbackPath = options.callbackPath ?? '/callback';
  const timeoutMs = Math.min(Math.max(1000, options.timeoutMs ?? 120_000), 300_000);

  let settled = false;
  let resolveCode!: (value: { code: string; state: string }) => void;
  let rejectCode!: (err: Error) => void;
  const codePromise = new Promise<{ code: string; state: string }>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  // Cancelar o expirar sin que nadie esté esperando no debe aparecer como error sin atender.
  codePromise.catch(() => undefined);

  let server!: Server;
  const closeServer = () =>
    new Promise<void>(resolve => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });

  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      void closeServer();
      rejectCode(new LienzoOAuthError('callback-timeout', 'El flujo OAuth PKCE expiró sin recibir callback.'));
    }
  }, timeoutMs);
  timer.unref?.();

  server = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || reqUrl.pathname !== callbackPath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const returnedState = reqUrl.searchParams.get('state') ?? '';
    const returnedError = reqUrl.searchParams.get('error');
    const returnedCode = reqUrl.searchParams.get('code') ?? '';

    if (returnedState !== options.expectedState) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Invalid OAuth state');
      return;
    }

    if (settled) {
      res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('OAuth callback already consumed');
      return;
    }

    settled = true;
    clearTimeout(timer);

    if (returnedError || !returnedCode) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><p>Autorización cancelada o incompleta. Puedes cerrar esta pestaña.</p></body></html>');
      void closeServer();
      rejectCode(
        new LienzoOAuthError(
          'callback-error',
          `El proveedor OAuth rechazó la autorización (${returnedError ?? 'missing_code'}).`,
        ),
      );
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><p>Autorización recibida por ARCONTE LIENZO. Puedes cerrar esta pestaña.</p></body></html>');
    void closeServer();
    resolveCode({ code: returnedCode, state: returnedState });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const redirectUri = `http://127.0.0.1:${addr.port}${callbackPath}`;

  return {
    redirectUri,
    waitForCode: () => codePromise,
    close: async () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        // Sin este rechazo, quien esperaba el código se quedaba esperando para siempre
        // al cancelar: la interfaz mostraba «conectando» sin fin.
        rejectCode(new LienzoOAuthError('callback-cancelled', 'Se canceló la autorización antes de recibir respuesta.'));
      }
      await closeServer();
    },
  };
}

export async function exchangeLienzoOAuthCode(options: {
  provider: LienzoOAuthProvider;
  clientId: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
}): Promise<LienzoOAuthTokenResult> {
  assertLoopbackRedirectUri(options.redirectUri);
  const config = LIENZO_OAUTH_PROVIDERS[options.provider];
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: options.clientId.trim(),
    code: options.code,
    redirect_uri: options.redirectUri,
    code_verifier: options.codeVerifier,
  });

  const response = await fetchImpl(config.tokenEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
    redirect: 'error',
  });

  if (!response.ok) {
    throw new LienzoOAuthError(
      'token-exchange-failed',
      `El intercambio de token OAuth con ${options.provider} falló con HTTP ${response.status}.`,
    );
  }

  const payload = (await response.json()) as Record<string, unknown>;
  const accessToken = typeof payload.access_token === 'string' ? payload.access_token : '';
  if (!accessToken) {
    throw new LienzoOAuthError(
      'token-exchange-failed',
      `La respuesta OAuth de ${options.provider} no incluyó access_token.`,
    );
  }

  return {
    provider: options.provider,
    accessToken,
    refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : undefined,
    tokenType: typeof payload.token_type === 'string' ? payload.token_type : 'Bearer',
    expiresInSec: typeof payload.expires_in === 'number' ? payload.expires_in : undefined,
    scope: typeof payload.scope === 'string' ? payload.scope : undefined,
  };
}
