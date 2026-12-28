import assert from 'node:assert/strict';
import test from 'node:test';
import { redactSensitiveText, verifyNoKnownSensitivePatterns } from '../../packages/core/src/privacy-redaction.ts';

// Valor sintético armado por partes.
const S = ['Qp4', 'Lz8', 'Wm2', 'Rv6', 'Tn1'].join('');
const redact = (text: string) => redactSensitiveText(text, { redactionCount: 0, summary: {} }, {});
const clean = (text: string) => verifyNoKnownSensitivePatterns(text).clean;

test('P1-1: Authorization con Bearer o Basic ya redactado no se vuelve a tocar y no se come el resto de la línea', () => {
  for (const sample of ['Authorization: Bearer [REDACTED:TOKEN]', 'Authorization:Basic [REDACTED:TOKEN]']) {
    assert.equal(redact(sample), sample);
  }
  const curl = `curl -H "Authorization: Bearer ${S}" https://x.test/a`;
  assert.equal(redact(curl), 'curl -H "Authorization: Bearer [REDACTED:TOKEN]" https://x.test/a');
  const json = `{"msg":"x Authorization: Token ${S}","level":"warn","ts":1}`;
  assert.equal(redact(json), '{"msg":"x Authorization: [REDACTED:CREDENTIAL]","level":"warn","ts":1}');
  assert.equal(redact(`Authorization: Digest username="svc", response="${S}" fin`).includes(S), false);
});

test('P1-2: el código habitual no se toma por credencial', () => {
  for (const sample of [
    'const auth = useAuth();',
    'let pass = true;',
    'pass: results.filter(r => r.ok).length,',
    'auth = HTTPBasicAuth(user, key)',
    'auth: enabled',
    'auth: none',
    'pass: 3 tests',
    'auth: ok',
    'headers: { Authorization: `Bearer ${token}` },',
    'headers.Authorization = `Bearer ${token}`;',
    'const pass = await prompt.password();',
  ]) {
    assert.equal(redact(sample), sample, sample);
  }
  // Los valores con forma de secreto se siguen redactando.
  for (const sample of [`pwd=${S}`, `pass=${S}`, `auth: "${S}"`, `PASS=${S}`]) {
    assert.ok(!redact(sample).includes(S), sample);
  }
});

test('P1-3: comillas escapadas o comillas del otro tipo no dejan ver el secreto en llaves sin comillas', () => {
  for (const sample of [
    `password="ab\\"${S}TAIL"`,
    `API_KEY: "ab\\"${S}TAIL"`,
    `password="it's-${S}TAIL"`,
    `token='a\\'${S}TAIL'`,
  ]) {
    const out = redact(sample);
    assert.ok(!out.includes(S), `${sample} -> ${out}`);
    assert.equal(clean(sample), false, `verificador debe marcar: ${sample}`);
  }
});

test('P1-4: redactor y verificador reconocen las mismas formas de Authorization', () => {
  for (const sample of [`Authorization=Token ${S}`, `req.headers.authorization = "Token ${S}"`, `Authorization: Token ${S}`]) {
    const out = redact(sample);
    assert.ok(!out.includes(S), `${sample} -> ${out}`);
    assert.equal(clean(out), true, `lo redactado queda limpio: ${out}`);
  }
  for (const sample of ['authorization = missing header', 'Authorization: required', 'el header Authorization: no se envió']) {
    assert.equal(clean(sample), true, `texto inocuo no bloquea la exportación: ${sample}`);
  }
});

test('P1: ida y vuelta — todo lo que el redactor procesa queda limpio para el verificador', () => {
  const samples = [
    `Authorization: Token ${S}`, `Authorization=ApiKey ${S}`, `"Authorization": "Token ${S}"`,
    `password="ab\\"${S}"`, `pwd=${S}`, `auth: "${S}"`, `rk_live_${S}${S}`,
    `https://x.blob.core.windows.net/c?sig=${S}${S}&se=1`, `clave sk\u2011${S}${S}`,
  ];
  for (const sample of samples) {
    const out = redact(sample);
    assert.equal(clean(out), true, `${sample} -> ${out}`);
  }
});
