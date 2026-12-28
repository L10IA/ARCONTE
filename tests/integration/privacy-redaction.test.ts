import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  assertOutputPathOutsideDataRoot,
  PRIVACY_PATTERNS_DISCLAIMER,
  redactSensitiveText,
  redactSensitiveValue,
  verifyNoKnownSensitivePatterns,
} from '../../packages/core/src/privacy-redaction.ts';
import { createTestSymlink } from '../fixtures/symlink-helpers.ts';

const fill = (n: number, seed = 'A1b2C3d4E5f6G7h8I9j0') => seed.repeat(Math.ceil(n / seed.length)).slice(0, n);

test('privacy-redaction: redacta todos los formatos sintéticos de credenciales y rutas privadas de las auditorías E8 y X-13', () => {
  const credentials = [
    'sk-' + 'proj-' + fill(24),
    'nvapi-' + 'sintetica0123456789abcdefXYZ',
    'ghp_' + fill(30),
    'gsk_' + fill(48),
    'hf_' + fill(34),
    'xai-' + fill(40),
    'pplx-' + fill(40),
    'r8_' + fill(36),
    'sk_' + 'live_' + fill(24),
    'npm_' + fill(36),
    'glpat-' + fill(20),
    'ya29.' + fill(60),
    ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJzb25kYSJ9', fill(32)].join('.'),
    'Authorization: Basic ' + Buffer.from('sonda:ClaveSintetica99').toString('base64'),
    'Bearer abc1234',
    'Cookie: session=SINTETICA_abcdef0123456789; Path=/',
    'Set-Cookie: __Secure-sid=SINTETICA_zyxw9876543210; HttpOnly',
    'DB_PASSWORD="ClaveSintetica99"',
    "OPENAI_API_KEY='clave-sint-comillas'",
    'password=null',
    '{"password":"ClaveSintetica99","token":"TokenJsonSecreto99","user":"x"}',
    'x-api-key: ' + 'SINTETICA' + '0123456789abcdef0123',
    'postgres://sonda:ClaveSintetica99@db.ejemplo.test:5432/app',
    'aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    'api-key: ' + fill(32, '0123456789abcdef'),
    'nvapi-' + 'sintetica0123\n456789abcdefXYZ',
    ['-----BEGIN ', 'PRIVATE KEY-----\nMIIsinteticaAAAA\n-----END ', 'PRIVATE KEY-----'].join(''),
    ['-----BEGIN ', 'PRIVATE KEY-----\\nMIIsinteticaAAAA\\n-----END ', 'PRIVATE KEY-----'].join(''),
    'persona.sintetica@example.test',
  ];

  const payload = {
    credentials,
    paths: [
      'C:\\Users\\sonda_control\\repo\\a.ts',
      'C:/Users/sonda_slash/repo/a.ts',
      'file:///C:/Users/nombre_sint/proy/a.txt',
      'file://servidor-interno/compartido/sonda_unc_uri.txt',
      'C:\\Users/nombre_sint/proy',
      'C:/Users\\nombre_sint\\proy',
      'cwd: C:\\\\Users\\\\sonda_doble\\\\repo',
      '{"e":"{\\"cwd\\":\\"C:\\\\\\\\Users\\\\\\\\nombre_sint\\\\\\\\proy\\"}"}',
      'PS C:\\Users\\sonda_prompt> npm test',
      'D:\\Clientes\\AcmeConfidencial\\repo',
      '/mnt/c/Users/sonda_wsl/proyecto',
      '/home/sonda_posix/.ssh/config',
      '/Users/sonda_mac/Documents/x',
      '\\\\servidor-interno\\compartido\\sonda_unc',
      '\\\\EQUIPO-SINT\\c$\\Users\\nombre_sint\\proy',
      '\\\\EQUIPO-SINT\\compartido\\sonda_unc_mayus',
      '\\\\?\\C:\\Users\\nombre_sint\\proy',
      'C:\\Documents and Settings\\nombre_sint\\x',
      'C:\\Users\\NOMBRE~1\\AppData',
      'D:\\OneDrive - nombre_sint\\Documentos',
      'C%3A%5CUsers%5Cnombre_sint%5Cproy',
      'USERNAME=nombre_sint USERDOMAIN=EQUIPO-SINT',
      'sesion de EQUIPO-SINT\\nombre_sint',
      'COMPUTERNAME=EQUIPO-SINT',
      'no se pudo abrir C:\\Users\\nombre_sint porque EPERM en el proceso 4242',
    ],
    'C:\\Users\\sonda_clave\\repo': 'ruta usada como clave',
    nested: {
      password: 'ValorSecretoSinPrefijo',
      dbPassword: 'SecretoCamelCasePassword',
      secretToken: 'otra-clave-larga-123',
      accessToken: 'secreto-access-token',
      refreshToken: 'secreto-refresh-token',
      token: 'secreto-token-directo',
      sessionId: 'secreto-session-id',
      userToken: 'secreto-user-token',
      maxTokens: 8192,
      agentTokens: 120,
      projectId: 'proj-estable-1',
    },
    tsSignature: 'export interface ApiWorker { apiKey: string; token: string | null; }',
    redactedHeader: 'api_key: Bearer [REDACTED:TOKEN]',
  };

  const redacted = redactSensitiveValue(payload, { username: 'nombre_custom', hostname: 'HOST-CUSTOM' });
  assert.ok(redacted.redactionCount >= 45);
  const serialized = JSON.stringify(redacted.value);

  for (const secretMarker of [
    'ClaveSintetica99',
    'TokenJsonSecreto99',
    'SINTETICA_abcdef0123456789',
    'SINTETICA_zyxw9876543210',
    'clave-sint-comillas',
    'SINTETICA0123456789abcdef0123',
    'MIIsinteticaAAAA',
    'bPxRfiCYEXAMPLEKEY',
    'sonda_control',
    'sonda_slash',
    'sonda_doble',
    'sonda_prompt',
    'AcmeConfidencial',
    'sonda_wsl',
    'sonda_posix',
    'sonda_mac',
    'sonda_unc',
    'sonda_unc_mayus',
    'sonda_unc_uri',
    'sonda_clave',
    'nombre_sint',
    'NOMBRE~1',
    'EQUIPO-SINT',
    'ValorSecretoSinPrefijo',
    'SecretoCamelCasePassword',
    'otra-clave-larga-123',
    'secreto-access-token',
    'secreto-refresh-token',
    'secreto-token-directo',
    'secreto-session-id',
    'secreto-user-token',
    'persona.sintetica@example.test',
  ]) {
    assert.equal(serialized.includes(secretMarker), false, `sobrevivió marcador sensible: ${secretMarker}`);
  }
  assert.equal((redacted.value.nested as { maxTokens: number }).maxTokens, 8192);
  assert.equal((redacted.value.nested as { agentTokens: number }).agentTokens, 120);
  assert.equal((redacted.value.nested as { projectId: string }).projectId, 'proj-estable-1');
  assert.equal(redacted.value.tsSignature, 'export interface ApiWorker { apiKey: string; token: string | null; }');

  const check = verifyNoKnownSensitivePatterns(redacted.value, { username: 'nombre_custom', hostname: 'HOST-CUSTOM' });
  assert.equal(check.clean, true, `hits residuales inesperados: ${JSON.stringify(check.hits)}`);
  assert.equal(check.disclaimer, PRIVACY_PATTERNS_DISCLAIMER);
});

test('privacy-redaction: maneja ciclos en objetos/Map/Set, Error con cause/props, Date válido/inválido y BigInt; verifier detecta fugas en ellos', () => {
  const circularObj: Record<string, unknown> = { ok: 'valor', token: 'secreto-ciclo-obj' };
  circularObj.self = circularObj;

  const circularMap = new Map<string, unknown>([
    ['password', 'ClaveEnMap'],
    ['ruta', 'C:/Users/leaked_map/archivo.txt'],
  ]);
  circularMap.set('self', circularMap);

  const circularSet = new Set<unknown>(['token gsk_' + fill(30)]);
  circularSet.add(circularSet);

  const err = new Error('fallo en C:\\Users\\leaked_err\\index.ts');
  (err as { stderr?: string }).stderr = 'Bearer ' + 'secreto-stderr-999';
  (err as { cause?: unknown }).cause = { accessToken: 'secreto-cause-123' };

  // Sin redactar: el verificador debe detectar fugas en Error, Map y Set + rutas con '/' y file://
  const dirtyErrCheck = verifyNoKnownSensitivePatterns({ err, circularMap, circularSet, uri: 'file:///C:/Users/leaked_uri/x.txt' });
  assert.equal(dirtyErrCheck.clean, false);
  assert.ok(dirtyErrCheck.hits.some(h => h.kind === 'sensitive-field-unredacted'));
  assert.ok(dirtyErrCheck.hits.some(h => h.kind === 'unredacted-local-path'));
  assert.ok(dirtyErrCheck.hits.some(h => h.kind === 'auth-header-token'));
  assert.ok(dirtyErrCheck.hits.some(h => h.kind === 'provider-prefix'));

  // Redactado sin StackOverflow ni crash por Invalid Date o BigInt
  const mixed = {
    circularObj,
    circularMap,
    circularSet,
    err,
    validDate: new Date('2026-12-02T12:00:00.000Z'),
    invalidDate: new Date('invalid-date'),
    bigIntValue: 12345678901234567890n,
  };
  const redacted = redactSensitiveValue(mixed);
  const json = JSON.stringify(redacted.value);
  for (const leaked of ['secreto-ciclo-obj', 'ClaveEnMap', 'leaked_map', 'leaked_err', 'secreto-stderr-999', 'secreto-cause-123']) {
    assert.equal(json.includes(leaked), false, `sobrevivió en objeto especial: ${leaked}`);
  }
  assert.equal((redacted.value as { validDate: unknown }).validDate, '2026-12-02T12:00:00.000Z');
  assert.equal((redacted.value as { invalidDate: unknown }).invalidDate, '[INVALID_DATE]');
  assert.equal((redacted.value as { bigIntValue: unknown }).bigIntValue, '12345678901234567890');
  assert.equal(verifyNoKnownSensitivePatterns(redacted.value).clean, true);

  const idRedacted = redactSensitiveText('usuario host_custom_user en HOST_CUSTOM_PC', undefined, {
    username: 'host_custom_user',
    hostname: 'HOST_CUSTOM_PC',
  });
  assert.equal(idRedacted.includes('host_custom_user'), false);
  assert.equal(idRedacted.includes('HOST_CUSTOM_PC'), false);
});

test('privacy-redaction: assertOutputPathOutsideDataRoot rechaza destinos dentro de dataRoot y junctions', t => {
  const root = mkdtempSync(join(tmpdir(), 'arconte-privacy-dest-'));
  const junctions: string[] = [];
  try {
    const dataRoot = join(root, 'data');
    const exportsDir = join(root, 'exports');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(exportsDir, { recursive: true });

    assert.throws(
      () => assertOutputPathOutsideDataRoot(join(dataRoot, 'arconte.sqlite'), dataRoot),
      err => (err as { code?: string }).code === 'ERR_UNSAFE_DESTINATION',
    );
    assert.throws(
      () => assertOutputPathOutsideDataRoot(dataRoot, dataRoot),
      err => (err as { code?: string }).code === 'ERR_UNSAFE_DESTINATION',
    );
    assert.doesNotThrow(() => assertOutputPathOutsideDataRoot(join(exportsDir, 'bundle.json'), dataRoot));

    const linkedExports = join(root, 'exports-link');
    if (createTestSymlink(t, exportsDir, linkedExports, process.platform === 'win32' ? 'junction' : 'dir')) {
      junctions.push(linkedExports);
      assert.throws(
        () => assertOutputPathOutsideDataRoot(join(linkedExports, 'bundle.json'), dataRoot),
        err => (err as { code?: string }).code === 'ERR_UNSAFE_FILE',
      );
    }
  } finally {
    for (const j of junctions) {
      try {
        rmdirSync(j);
      } catch {
        // ignore cleanup
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
