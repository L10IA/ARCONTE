import assert from 'node:assert/strict';
import test from 'node:test';
import {
  redactSensitiveText,
  redactSensitiveValue,
  verifyNoKnownSensitivePatterns,
} from '../../packages/core/src/privacy-redaction.ts';

// Valores sintéticos armados por partes para que ningún escáner los confunda con secretos reales.
const SECRET = ['Qp4', 'Lz8', 'Wm2', 'Rv6', 'Tn1'].join('');

function redact(text: string): string {
  return redactSensitiveText(text, { redactionCount: 0, summary: {} }, {});
}

function elapsed(fn: () => void): number {
  const started = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - started) / 1e6;
}

test('G3: tokens partidos, JWT y verificador residual cuestan tiempo lineal con prefijos repetidos', () => {
  for (const unit of ['hf_-', 'sk-a', 'eyJ-', 'ghp_', 'nvapi-x']) {
    const text = unit.repeat(Math.ceil(160_000 / unit.length));
    const ms = elapsed(() => {
      redact(text);
      verifyNoKnownSensitivePatterns(text);
    });
    // Antes de corregir: 27 s (redactor) y 75 s (verificador) con 160 k caracteres.
    assert.ok(ms < 3_000, `${unit}: ${ms.toFixed(0)} ms`);
  }
});

test('G3: siguen redactándose un token partido por saltos de línea y un JWT', () => {
  const split = `clave hf_${SECRET}abcd\n${SECRET}\n${SECRET} fin`;
  const out = redact(split);
  assert.ok(!out.includes(SECRET), out);
  const jwt = ['eyJ' + SECRET, SECRET + 'x', SECRET + 'y'].join('.');
  assert.equal(redact(`tok ${jwt} fin`), 'tok [REDACTED:JWT] fin');
  assert.equal(verifyNoKnownSensitivePatterns(jwt).clean, false);
});

test('M1: comillas escapadas no dejan la cola del secreto ni engañan al verificador', () => {
  for (const sample of [
    `{"password":"a\\"${SECRET}"}`,
    `{"api_key": "x\\\\\\"${SECRET}\\"y"}`,
    `'token': 'a\\'${SECRET}'`,
  ]) {
    const out = redact(sample);
    assert.ok(!out.includes(SECRET), `${sample} -> ${out}`);
    assert.ok(verifyNoKnownSensitivePatterns(sample).clean === false, `verificador debe marcar: ${sample}`);
  }
});

test('M1: esquemas y nombres cortos de credencial se redactan', () => {
  const samples = [
    `Authorization: Token ${SECRET}`,
    `"Authorization": "Token ${SECRET}"`,
    `Proxy-Authorization: Digest username="svc", response="${SECRET}"`,
    `pwd=${SECRET}`,
    `pass=${SECRET}`,
    `auth: "${SECRET}"`,
    `rk_live_${SECRET}${SECRET}`,
    `https://cuenta.blob.core.windows.net/c/x?sv=2024&sig=${SECRET}${SECRET}&se=2030`,
  ];
  for (const sample of samples) {
    const out = redact(sample);
    assert.ok(!out.includes(SECRET), `${sample} -> ${out}`);
    assert.equal(verifyNoKnownSensitivePatterns(sample).clean, false, `verificador debe marcar: ${sample}`);
  }
});

test('M1: un guion Unicode no evade el prefijo de proveedor', () => {
  for (const dash of ['\u2010', '\u2011', '\u2012', '\u2013', '\u2212']) {
    const sample = `clave sk${dash}${SECRET}${SECRET}`;
    assert.ok(!redact(sample).includes(SECRET), JSON.stringify(sample));
    assert.equal(verifyNoKnownSensitivePatterns(sample).clean, false, JSON.stringify(sample));
  }
});

test('M1: rutas UNC con barras normales se redactan y el verificador las detecta', () => {
  const sample = 'copia en //servidor-interno/compartido/informe.txt hoy';
  assert.equal(redact(sample), 'copia en <PRIVATE_PATH> hoy');
  assert.equal(verifyNoKnownSensitivePatterns(sample).clean, false);
  // Las URL con esquema no son rutas UNC.
  assert.equal(redact('ver https://ejemplo.test/a/b'), 'ver https://ejemplo.test/a/b');
  assert.equal(redact('comentario // nota/breve'), 'comentario // nota/breve');
});

test('M1: los campos estructurados pass, pwd, bearer, auth y *_key se consideran sensibles', () => {
  const { value } = redactSensitiveValue({ pass: SECRET, pwd: SECRET, bearer: SECRET, auth: SECRET, userPwd: SECRET, signing_key: SECRET });
  assert.ok(!JSON.stringify(value).includes(SECRET), JSON.stringify(value));
  const check = verifyNoKnownSensitivePatterns({ pass: SECRET });
  assert.equal(check.clean, false);
});

test('M1: no se redactan nombres inocuos parecidos', () => {
  for (const sample of ['passed=12', 'passes: 3', 'author: Ana', 'authority=local', 'bypass=false', 'compass: norte', 'pwd=.', 'PWD=workdir']) {
    assert.equal(redact(sample), sample, sample);
  }
  const { value } = redactSensitiveValue({ passed: 3, author: 'Ana', authority: 'local', keyboard: 'es', primary_key: 'id' });
  assert.deepEqual(value, { passed: 3, author: 'Ana', authority: 'local', keyboard: 'es', primary_key: 'id' });
});
