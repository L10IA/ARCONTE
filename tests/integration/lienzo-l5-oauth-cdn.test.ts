import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  downloadLienzoCdnAsset,
  isNonPublicIpAddress,
  LienzoCdnError,
  LIENZO_CDN_HARD_MAX_BYTES,
  sanitizeImportedSvg,
} from '../../packages/core/src/lienzo-cdn-network.ts';
import {
  buildLienzoOAuthAuthorizationUrl,
  exchangeLienzoOAuthCode,
  generatePkcePair,
  startOneShotOAuthLoopback,
  verifyPkceChallenge,
} from '../../packages/core/src/lienzo-oauth-pkce.ts';
import {
  importCanvaDesign,
  importFigmaFrame,
} from '../../packages/core/src/lienzo-import-connectors.ts';
import { LienzoService } from '../../packages/core/src/lienzo-service.ts';

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

test('LIENZO L5 anti-SSRF CDN: bloquea IPs privadas/IPv6, HTTP, redirecciones, hosts no autorizados y sanea SVG', async () => {
  // Non-public IP checks (IPv4 + IPv6)
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.5.4', '192.168.1.10', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1']) {
    assert.equal(isNonPublicIpAddress(ip), true, `Esperaba bloqueo para ${ip}`);
  }
  assert.equal(isNonPublicIpAddress('52.218.204.10'), false);

  // Rejects HTTP and non-allowlisted hosts before DNS lookup
  let dnsCalls = 0;
  const countingLookup = async () => {
    dnsCalls += 1;
    return [{ address: '52.218.204.10', family: 4 as const }];
  };
  await assert.rejects(
    downloadLienzoCdnAsset({
      connector: 'figma',
      url: 'http://s3-alpha.figma.com/export.png',
      lookupImpl: countingLookup,
    }),
    (err: unknown) => err instanceof LienzoCdnError && err.code === 'invalid-url',
  );
  await assert.rejects(
    downloadLienzoCdnAsset({
      connector: 'figma',
      url: 'https://evil.example.com/export.png',
      lookupImpl: countingLookup,
    }),
    (err: unknown) => err instanceof LienzoCdnError && err.code === 'host-denied',
  );
  assert.equal(dnsCalls, 0);

  // Rejects DNS rebinding / private IP resolution
  await assert.rejects(
    downloadLienzoCdnAsset({
      connector: 'figma',
      url: 'https://s3-alpha.figma.com/export.png',
      lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
    }),
    (err: unknown) => err instanceof LienzoCdnError && err.code === 'non-public-ip',
  );

  // Rejects 3xx redirects
  await assert.rejects(
    downloadLienzoCdnAsset({
      connector: 'canva',
      url: 'https://export-download.canva.com/export.png',
      lookupImpl: async () => [{ address: '52.218.204.10', family: 4 }],
      transferImpl: async () => ({ statusCode: 302, contentType: 'text/plain', bytes: Buffer.alloc(0) }),
    }),
    (err: unknown) => err instanceof LienzoCdnError && err.code === 'redirect-denied',
  );

  // Sanitizes dangerous SVG (script, foreignObject, inline event, remote href)
  const dangerousSvg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>fetch("https://evil.test")</script><foreignObject><div>x</div></foreignObject><image href="https://evil.test/x.png" /><rect width="10" height="10" onclick="hack()"/></svg>';
  const cleaned = sanitizeImportedSvg(dangerousSvg);
  assert.equal(cleaned.includes('<script'), false);
  assert.equal(cleaned.includes('foreignObject'), false);
  assert.equal(cleaned.includes('onload='), false);
  assert.equal(cleaned.includes('onclick='), false);
  assert.equal(cleaned.includes('https://evil.test'), false);
  assert.equal(cleaned.includes('<rect'), true);
  const staticDrawing = sanitizeImportedSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs><path id="p" d="M0 0"/></defs>' +
    '<use href="#p"/><rect fill="red" width="10"/><text>Hola &amp; adiós</text></svg>');
  assert.match(staticDrawing, /href="#p"/);
  assert.match(staticDrawing, /fill="red"/);
  assert.match(staticDrawing, /Hola &amp; adiós/);
  assert.throws(() => sanitizeImportedSvg('<!DOCTYPE svg><svg/>'), { code: 'invalid-media' });

  // Downloads valid PNG with pinned IP and SHA-256
  const ok = await downloadLienzoCdnAsset({
    connector: 'figma',
    url: 'https://s3-alpha.figma.com/render-1.png',
    lookupImpl: async () => [{ address: '52.218.204.10', family: 4 }],
    transferImpl: async input => {
      assert.equal(input.address, '52.218.204.10');
      return { statusCode: 200, contentType: 'image/png', bytes: VALID_PNG_BYTES };
    },
  });
  assert.equal(ok.mimeType, 'image/png');
  assert.equal(ok.pinnedAddress, '52.218.204.10');
  assert.equal(ok.sha256.length, 64);
});

test('LIENZO L5 OAuth PKCE: S256 verificable, loopback 127.0.0.1 de un solo uso rechaza state invalido e intercambia token', async () => {
  const pkce = generatePkcePair();
  assert.equal(verifyPkceChallenge(pkce.codeVerifier, pkce.codeChallenge), true);
  assert.equal(verifyPkceChallenge(pkce.codeVerifier + 'x', pkce.codeChallenge), false);

  const loopback = await startOneShotOAuthLoopback({ expectedState: pkce.state, timeoutMs: 10_000 });
  try {
    const start = buildLienzoOAuthAuthorizationUrl({
      provider: 'canva',
      clientId: 'user-registered-canva-client',
      redirectUri: loopback.redirectUri,
      pkce,
    });
    const authUrl = new URL(start.authorizationUrl);
    assert.equal(authUrl.origin, 'https://www.canva.com');
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authUrl.searchParams.get('state'), pkce.state);

    // Wrong state is rejected with 400 and listener stays alive for the real callback
    const badRes = await fetch(`${loopback.redirectUri}?state=wrong-state&code=bad`);
    assert.equal(badRes.status, 400);

    // Valid state delivers the authorization code and closes the one-shot server
    const goodRes = await fetch(`${loopback.redirectUri}?state=${encodeURIComponent(pkce.state)}&code=auth-code-123`);
    assert.equal(goodRes.status, 200);

    const callback = await loopback.waitForCode();
    assert.equal(callback.code, 'auth-code-123');
    assert.equal(callback.state, pkce.state);

    // Token exchange with injected fetchImpl
    const syntheticToken = ['canva', 'tok', 'demo', '999'].join('_');
    const token = await exchangeLienzoOAuthCode({
      provider: 'canva',
      clientId: 'user-registered-canva-client',
      code: callback.code,
      redirectUri: loopback.redirectUri,
      codeVerifier: pkce.codeVerifier,
      fetchImpl: async (url, init) => {
        assert.equal(String(url), 'https://api.canva.com/rest/v1/oauth/token');
        assert.equal(init?.method, 'POST');
        assert.equal(String(init?.body ?? '').includes(`code_verifier=${pkce.codeVerifier}`), true);
        return new Response(
          JSON.stringify({ access_token: syntheticToken, token_type: 'Bearer', expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    assert.equal(token.accessToken, syntheticToken);
    assert.equal(token.provider, 'canva');
  } finally {
    await loopback.close();
  }
});

test('LIENZO L5 importadores Figma (PAT) y Canva (OAuth) aplican LienzoOperation[] validas sobre LienzoService', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arconte-lienzo-l5-'));
  try {
    const service = new LienzoService(dir);
    const created = await service.createDocument({ projectId: 'proj-l5', name: 'Importaciones L5' });

    const figmaPat = ['figd', 'synthetic', 'pat', '001'].join('_');
    const figmaResult = await importFigmaFrame({
      fileKey: 'AbCdEf12345',
      nodeId: '12:34',
      format: 'png',
      auth: { mode: 'pat', token: figmaPat },
      fetchImpl: async (url, init) => {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('X-Figma-Token'), figmaPat);
        const href = String(url);
        if (href.includes('/nodes?')) {
          return new Response(
            JSON.stringify({
              nodes: {
                '12:34': {
                  document: { name: 'Hero Figma', absoluteBoundingBox: { width: 1440, height: 900 } },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ images: { '12:34': 'https://s3-alpha.figma.com/img/hero.png' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
      lookupImpl: async () => [{ address: '52.218.204.10', family: 4 }],
      transferImpl: async () => ({ statusCode: 200, contentType: 'image/png', bytes: VALID_PNG_BYTES }),
    });

    const afterFigma = await service.applyOperations({
      projectId: 'proj-l5',
      documentId: created.id,
      actor: 'user',
      operations: figmaResult.operations,
    });
    assert.equal(afterFigma.frames.some(f => f.name === 'Hero Figma'), true);
    assert.equal(afterFigma.nodes.some(n => n.imageSha256 === figmaResult.asset.sha256), true);

    const canvaToken = ['cnv', 'oauth', 'synthetic', '002'].join('_');
    const canvaResult = await importCanvaDesign({
      designId: 'DAG12345678',
      oauthAccessToken: canvaToken,
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('Authorization'), `Bearer ${canvaToken}`);
        return new Response(
          JSON.stringify({
            design: {
              title: 'Banner Canva',
              width: 1080,
              height: 1080,
              export_url: 'https://export-download.canva.com/banner.png',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
      lookupImpl: async () => [{ address: '104.18.20.30', family: 4 }],
      transferImpl: async () => ({ statusCode: 200, contentType: 'image/png', bytes: VALID_PNG_BYTES }),
    });

    const afterCanva = await service.applyOperations({
      projectId: 'proj-l5',
      documentId: created.id,
      actor: 'user',
      operations: canvaResult.operations,
    });
    assert.equal(afterCanva.frames.some(f => f.name === 'Banner Canva'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P3-3: sanitizeImportedSvg rechaza sin parsear un SVG válido mayor que el tope duro', () => {
  // SVG bien formado con texto enorme en <desc>: sin el guard, el parser lo aceptaría.
  const oversized = `<svg xmlns="http://www.w3.org/2000/svg"><desc>${'x'.repeat(LIENZO_CDN_HARD_MAX_BYTES + 1)}</desc></svg>`;
  assert.throws(
    () => sanitizeImportedSvg(oversized),
    (error: unknown) => error instanceof LienzoCdnError && error.code === 'invalid-media',
  );
});
