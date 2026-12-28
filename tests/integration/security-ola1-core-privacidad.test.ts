import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import {
  ApiWorkerError,
  assertResponseDoesNotReflectKey,
  workerChatCompletion,
} from '../../packages/core/src/api-worker-client.ts';
import { findOutboundPrivateData } from '../../packages/core/src/outbound-privacy.ts';
import {
  redactSensitiveValue,
  verifyNoKnownSensitivePatterns,
} from '../../packages/core/src/privacy-redaction.ts';
// @ts-expect-error -- módulo ESM sin declaración .d.ts
import { containsPrivateData } from '../../packages/mcp-bridges/src/mcp-stdio.mjs';
// @ts-expect-error -- módulo ESM sin declaración .d.ts
import { createWorkersMcpServer, isSensitiveProjectPath } from '../../packages/mcp-bridges/src/workers-mcp-server.mjs';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';
// @ts-expect-error -- helper de pruebas ESM sin declaración .d.ts
import { testPolicy } from './mcp-test-policy.mjs';

const dyn = (...parts: string[]) => parts.join('');
const repeatSeed = (n: number, seed = 'AbCdEf0123456789') =>
  seed.repeat(Math.ceil(n / seed.length)).slice(0, n);

test('S-2 privacy-redaction: redacta valores no-string sensibles en objeto, Map y Error; conserva vacíos y detecta PEM residual junto a marcado', () => {
  const errWithProps = new Error('fallo controlado');
  (errWithProps as unknown as Record<string, unknown>).token = { raw: 'secreto-en-error' };
  (errWithProps as unknown as Record<string, unknown>).password = 987654;

  const entriesMap = new Map<string, unknown>([
    ['apiKey', Buffer.from('secreto-buffer', 'utf8')],
    ['secret', new Set(['valor-en-set'])],
    ['token', ''],
    ['passphrase', '[REDACTED:EXISTING]'],
  ]);

  const input = {
    password: 123456,
    pin_secret: 0,
    secret_bigint: 987654321012345n,
    token: false,
    apiKey: new Date('2026-12-04T00:00:00.000Z'),
    privateKey: Buffer.from('bytes-privados', 'utf8'),
    access_token: new Uint8Array([10, 20, 30]),
    auth_token: ['uno', 'dos'],
    client_secret: new Map([['k', 'v']]),
    refresh_token: new Set(['r1']),
    credential: { nested: 'valor-oculto' },
    session_id: new Error('sesion-oculta'),
    emptyString: { password: '' },
    blankString: { password: '   ' },
    alreadyRedacted: { password: '[REDACTED:MANUAL]' },
    nullValue: { password: null },
    undefinedValue: { password: undefined },
    errWithProps,
    entriesMap,
  };

  const result = redactSensitiveValue(input);
  assert.equal(result.value.password, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.pin_secret, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.secret_bigint, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.token, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.apiKey, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.privateKey, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.access_token, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.auth_token, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.client_secret, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.refresh_token, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.credential, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(result.value.session_id, '[REDACTED:SENSITIVE_FIELD]');

  assert.equal(result.value.emptyString.password, '');
  assert.equal(result.value.blankString.password, '   ');
  assert.equal(result.value.alreadyRedacted.password, '[REDACTED:MANUAL]');
  assert.equal(result.value.nullValue.password, null);
  assert.equal(result.value.undefinedValue.password, undefined);

  const redactedErr = result.value.errWithProps as unknown as Record<string, unknown>;
  assert.equal(redactedErr.token, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(redactedErr.password, '[REDACTED:SENSITIVE_FIELD]');

  const redactedMap = result.value.entriesMap as unknown as Record<string, unknown>;
  assert.equal(redactedMap.apiKey, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(redactedMap.secret, '[REDACTED:SENSITIVE_FIELD]');
  assert.equal(redactedMap.token, '');
  assert.equal(redactedMap.passphrase, '[REDACTED:EXISTING]');
  assert.equal(result.summary.sensitiveFields, 16);

  // Colecciones vacías bajo nombres sensibles se conservan sin contar hit.
  const emptyCollections = {
    password: [],
    token: {},
    secret: new Map(),
    apiKey: new Set(),
    privateKey: Buffer.alloc(0),
    access_token: new Uint8Array(0),
  };
  const emptyRes = redactSensitiveValue(emptyCollections);
  assert.equal(emptyRes.redactionCount, 0);
  assert.equal(emptyRes.summary.sensitiveFields, undefined);
  assert.deepEqual(emptyRes.value.password, []);
  assert.deepEqual(emptyRes.value.token, {});
  assert.ok(emptyRes.value.secret instanceof Map && emptyRes.value.secret.size === 0);
  assert.ok(emptyRes.value.apiKey instanceof Set && emptyRes.value.apiKey.size === 0);
  assert.ok(Buffer.isBuffer(emptyRes.value.privateKey) && emptyRes.value.privateKey.byteLength === 0);
  assert.ok(emptyRes.value.access_token instanceof Uint8Array && emptyRes.value.access_token.byteLength === 0);

  // PEM residual: si hay un marcador redactado Y una segunda llave PEM sin redactar, debe detectarse.
  const pemBegin = dyn('-----BEGIN ', 'RSA PRIVATE KEY-----');
  const pemEnd = dyn('-----END ', 'RSA PRIVATE KEY-----');
  const mixedPem = `[REDACTED:PRIVATE_KEY]\n${pemBegin}\nMIIsintetica0123456789\n${pemEnd}`;
  const residual = verifyNoKnownSensitivePatterns(mixedPem);
  assert.equal(residual.clean, false);
  assert.ok(residual.hits.some(h => h.kind === 'pem-private-key'));

  const onlyRedactedPem = verifyNoKnownSensitivePatterns('[REDACTED:PRIVATE_KEY]');
  assert.equal(onlyRedactedPem.clean, true);
});

test('S-3 outbound-privacy y mcp-stdio: unifican prefijos de proveedor, UNC y file:// locales', () => {
  const tokens = [
    dyn('nv', 'api-', repeatSeed(24)),
    dyn('sk', '-', repeatSeed(20)),
    dyn('sk', '-ant-', repeatSeed(20)),
    dyn('sk', '-proj-', repeatSeed(20)),
    dyn('sk', '-live-', repeatSeed(20)),
    dyn('sk', '-test-', repeatSeed(20)),
    dyn('sk', '-or-v1-', repeatSeed(20)),
    dyn('sk', '_live_', repeatSeed(20)),
    dyn('sk', '_test_', repeatSeed(20)),
    dyn('hf', '_', repeatSeed(20)),
    dyn('gsk', '_', repeatSeed(20)),
    dyn('xai', '-', repeatSeed(20)),
    dyn('pplx', '-', repeatSeed(20)),
    dyn('r8', '_', repeatSeed(20)),
    dyn('npm', '_', repeatSeed(20)),
    dyn('glpat', '-', repeatSeed(20)),
    dyn('ya29', '.', repeatSeed(20)),
    dyn('ghp', '_', repeatSeed(20)),
    dyn('github_pat', '_', repeatSeed(22)),
    dyn('AIza', repeatSeed(20)),
    dyn('AKIA', '1234567890ABCDEF'),
    dyn('ASIA', '1234567890ABCDEF'),
    dyn('xoxb', '-', repeatSeed(16)),
  ];

  for (const token of tokens) {
    const hits = findOutboundPrivateData([{ source: 'ctx.ts', text: `valor ${token}` }]);
    assert.ok(hits.length > 0, `findOutboundPrivateData no detectó prefijo: ${token.slice(0, 8)}`);
    assert.equal(containsPrivateData(`valor ${token}`), true, `containsPrivateData no detectó prefijo: ${token.slice(0, 8)}`);
  }

  // Rutas UNC en outbound-privacy
  const uncHits = findOutboundPrivateData([{ source: 'unc.txt', text: '\\\\servidor-interno\\compartido\\datos.txt' }]);
  assert.ok(uncHits.some(h => h.rule === 'unc-path'));

  // URLs file:// locales en ambos módulos
  const localFileUrls = [
    'file:///C:/Users/persona_sint/proyecto/archivo.ts',
    'FILE://C:\\Users\\persona_sint\\proyecto\\archivo.ts',
    'file:///Users/persona_sint/proyecto/archivo.ts',
    'file:///home/persona_sint/proyecto/archivo.ts',
    'file://Users/persona_sint/archivo.ts',
    'file://home/persona_sint/archivo.ts',
  ];
  for (const url of localFileUrls) {
    const outHits = findOutboundPrivateData([{ source: 'uri.md', text: `ver ${url}` }]);
    assert.ok(outHits.some(h => h.rule === 'file-url'), `outbound-privacy no detectó file://: ${url}`);
    assert.equal(containsPrivateData(`ver ${url}`), true, `mcp-stdio no detectó file://: ${url}`);
  }

  assert.deepEqual(findOutboundPrivateData([{ source: 'limpio.ts', text: 'export const suma = (a: number, b: number) => a + b;' }]), []);
  assert.equal(containsPrivateData('export const suma = (a: number, b: number) => a + b;'), false);
});

test('S-3 workers-mcp-server: bloquea segmentos, archivos y extensiones sensibles, cwd protegido, symlinks y alias 8.3', async t => {
  const base = mkdtempSync(join(tmpdir(), 'arconte-workers-s3-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'proyecto');
  mkdirSync(join(root, 'sub'), { recursive: true });
  writeFileSync(join(root, 'sub', 'limpio.txt'), 'export const x = 1;\n');

  const sensitiveRelativePaths = [
    '.git/config',
    '.claude/settings.json',
    '.codex/config.toml',
    '.gemini/settings.json',
    '.ssh/id_ed25519_pub',
    '.aws/config',
    '.gnupg/pubring.kbx',
    '.vscode/settings.json',
    '.arconte/estado.json',
    '.env',
    '.env.local',
    '.env.production',
    '.npmrc',
    '.netrc',
    '.pypirc',
    'id_rsa',
    'id_ed25519',
    'credentials.json',
    'sub/secrets.json',
    'cert.pem',
    'sub/priv.key',
    'bundle.p12',
    'cert.pfx',
    'keystore.jks',
  ];

  for (const rel of sensitiveRelativePaths) {
    assert.equal(isSensitiveProjectPath(rel), true, `debió marcar como sensible: ${rel}`);
    const full = join(root, ...rel.split('/'));
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, 'contenido seguro de prueba\n');
  }

  let networkCalls = 0;
  const server = createWorkersMcpServer({
    policy: testPolicy(root, { access: 'read-write' }),
    env: {
      ARCONTE_WORKER_BASE_URL: 'https://proveedor.invalid/v1',
      ARCONTE_WORKER_API_KEY: dyn('nv', 'api-', 'centinela', '0123456789abcdef'),
    },
    fetch: async () => {
      networkCalls++;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
    },
  });

  const rpcCall = async (args: Record<string, unknown>) =>
    (await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'worker_ask', arguments: args } })).result;

  for (const rel of sensitiveRelativePaths) {
    const inRes = await rpcCall({ prompt: 'Lee', model: 'modelo-a', inputFiles: [rel] });
    assert.equal(inRes.isError, true, `inputFiles debió bloquear: ${rel}`);
    assert.ok(!inRes.content[0].text.includes(basename(base)));

    const outRes = await rpcCall({ prompt: 'Escribe', model: 'modelo-a', outputFile: rel });
    assert.equal(outRes.isError, true, `outputFile debió bloquear: ${rel}`);
    assert.ok(!outRes.content[0].text.includes(basename(base)));
  }

  // cwd apuntando dentro de un directorio sensible aunque el nombre relativo parezca inocuo
  writeFileSync(join(root, '.git', 'inocuo.txt'), 'texto normal\n');
  const viaSensitiveCwdIn = await rpcCall({ prompt: 'Lee', model: 'modelo-a', cwd: join(root, '.git'), inputFiles: ['inocuo.txt'] });
  assert.equal(viaSensitiveCwdIn.isError, true);
  const viaSensitiveCwdOut = await rpcCall({ prompt: 'Escribe', model: 'modelo-a', cwd: join(root, '.git'), outputFile: 'nuevo.txt' });
  assert.equal(viaSensitiveCwdOut.isError, true);

  // Junction/enlace de carpeta dentro del proyecto apuntando fuera o hacia .git
  const outsideDir = join(base, 'externa');
  mkdirSync(outsideDir);
  writeFileSync(join(outsideDir, 'externo.txt'), 'externo\n');
  await t.test('rechaza junction o enlace de directorio hacia fuera y hacia .git', async tLink => {
    const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
    if (createTestSymlink(tLink, outsideDir, join(root, 'sub', 'dir-fuera'), linkKind)) {
      const escaped = await rpcCall({ prompt: 'Lee', model: 'modelo-a', inputFiles: ['sub/dir-fuera/externo.txt'] });
      assert.equal(escaped.isError, true);
    }
    if (createTestSymlink(tLink, join(root, '.git'), join(root, 'sub', 'dir-git'), linkKind)) {
      const gitAlias = await rpcCall({ prompt: 'Lee', model: 'modelo-a', inputFiles: ['sub/dir-git/config'] });
      assert.equal(gitAlias.isError, true);
    }
  });

  // En Windows, si el volumen genera alias corto 8.3 para `.env.local` o `secrets.json`, también debe bloquearse.
  if (process.platform === 'win32') {
    const probe83 = (target: string) => {
      const out = execFileSync('cmd', ['/c', 'for', '%I', 'in', `(${target})`, 'do', '@echo', '%~snxI'], {
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
      const longName = basename(target);
      return out && out.toLowerCase() !== longName.toLowerCase() ? out : null;
    };
    const shortEnv = probe83(join(root, '.env.local'));
    if (shortEnv) {
      assert.equal((await rpcCall({ prompt: 'Lee', model: 'modelo-a', inputFiles: [shortEnv] })).isError, true);
      assert.equal((await rpcCall({ prompt: 'Escribe', model: 'modelo-a', outputFile: shortEnv })).isError, true);
    }
    const shortSecrets = probe83(join(root, 'sub', 'secrets.json'));
    if (shortSecrets) {
      assert.equal((await rpcCall({ prompt: 'Lee', model: 'modelo-a', inputFiles: [`sub/${shortSecrets}`] })).isError, true);
      assert.equal((await rpcCall({ prompt: 'Escribe', model: 'modelo-a', outputFile: `sub/${shortSecrets}` })).isError, true);
    }
  }

  assert.equal(networkCalls, 0);
  assert.equal(readFileSync(join(root, '.env'), 'utf8'), 'contenido seguro de prueba\n');
});

test('S-10 api-worker-client: rechaza response.url malformada sin filtrarla y bloquea reflexión de llave en crudo, URL-encoded, base64 y base64url', async () => {
  const apiKey = dyn('nv', 'api-', 'Test+Key/Con=Simbolos?1234');
  const encodedUrl = encodeURIComponent(apiKey);
  const b64 = Buffer.from(apiKey, 'utf8').toString('base64');
  const b64url = Buffer.from(apiKey, 'utf8').toString('base64url');

  // Helper directo
  for (const variant of [apiKey, encodedUrl, b64, b64url]) {
    assert.throws(
      () => assertResponseDoesNotReflectKey(`payload: ${variant}`, apiKey),
      err => err instanceof ApiWorkerError && err.retryable === false && /reflejó la credencial/.test(err.message),
    );
  }
  assert.doesNotThrow(() => assertResponseDoesNotReflectKey('payload: abc1234', 'abc1234'));
  assert.doesNotThrow(() => assertResponseDoesNotReflectKey('respuesta normal', apiKey));

  // Malformed response.url -> fail-closed sin filtrar la URL
  const badUrl = 'ht tp://malformada-centinela/ruta?token=privado';
  await assert.rejects(
    workerChatCompletion(
      { model: 'm', messages: [{ role: 'user', content: 'hola' }] },
      {
        baseUrl: 'https://proveedor.example.com/v1',
        apiKey,
        maxRetries: 0,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          type: 'basic',
          url: badUrl,
          headers: new Headers(),
          body: null,
        } as unknown as Response),
      },
    ),
    err =>
      err instanceof ApiWorkerError &&
      err.message === 'La respuesta llegó con una URL inválida; se rechazó.' &&
      !err.message.includes('malformada-centinela'),
  );

  // Reflexión end-to-end en workerChatCompletion en las 4 variantes sin reintentos
  for (const variant of [apiKey, encodedUrl, b64, b64url]) {
    let attempts = 0;
    await assert.rejects(
      workerChatCompletion(
        { model: 'm', messages: [{ role: 'user', content: 'hola' }] },
        {
          baseUrl: 'https://proveedor.example.com/v1',
          apiKey,
          maxRetries: 2,
          retryBaseMs: 1,
          fetchImpl: async () => {
            attempts++;
            return new Response(
              JSON.stringify({ choices: [{ message: { role: 'assistant', content: `eco ${variant}` } }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          },
        },
      ),
      err =>
        err instanceof ApiWorkerError &&
        err.retryable === false &&
        err.message === 'La respuesta del proveedor reflejó la credencial configurada; se rechazó por seguridad.' &&
        !err.message.includes(apiKey),
    );
    assert.equal(attempts, 1);
  }
});
