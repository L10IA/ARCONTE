import assert from 'node:assert/strict';
import test from 'node:test';
import {
  redactSensitiveText,
  verifyNoKnownSensitivePatterns,
} from '../../packages/core/src/privacy-redaction.ts';

// Valores sintéticos sin prefijo de proveedor conocido: solo el nombre de la variable los delata.
const VALUE = 'Zx9Qw7Lm' + 'Rt5Vb3Nk';

function redact(text: string): string {
  const stats = { redactionCount: 0, summary: {} as Record<string, number> };
  return redactSensitiveText(text, stats, {});
}

test('revisión 20261208 · el redactor de texto libre cubre nombres de credencial con prefijo o sufijo', () => {
  const positives: readonly string[] = [
    `GITHUB_TOKEN=${VALUE}`,
    `"NPM_TOKEN": "${VALUE}"`,
    `'NPM_TOKEN': '${VALUE}'`,
    `SECRET_KEY=${VALUE}`,
    `MY_API_TOKEN=${VALUE}`,
    `AZURE_OPENAI_KEY=${VALUE}`,
    `DB_PWD=${VALUE}`,
    `export GITHUB_TOKEN="${VALUE}"`,
    `githubToken: ${VALUE}`,
    `bot-token=${VALUE}`,
    `"azure-openai-key": "${VALUE}"`,
    `django secret-key = ${VALUE}`,
    `LICENSE_KEY: ${VALUE}`,
    `smtp_pwd: ${VALUE}`,
    // Formas que ya se redactaban y deben seguir así.
    `token=${VALUE}`,
    `api_key=${VALUE}`,
    `aws_secret_access_key=${VALUE}`,
    `MY_CLIENT_SECRET=${VALUE}`,
    `refresh_token: ${VALUE}`,
  ];
  for (const sample of positives) {
    const out = redact(sample);
    assert.ok(!out.includes(VALUE), `debe redactar: ${sample} -> ${out}`);
    assert.match(out, /\[REDACTED:CREDENTIAL\]/, `marca de redacción: ${sample} -> ${out}`);
    const check = verifyNoKnownSensitivePatterns(out);
    assert.ok(
      !check.hits.some(hit => hit.kind === 'unredacted-credential-kv'),
      `el verificador residual no debe marcar lo ya redactado: ${out}`,
    );
  }
});

test('revisión 20261208 · contadores, ajustes y llaves no secretas no se redactan', () => {
  const negatives: readonly string[] = [
    'max_tokens=4096',
    'token_count: 12',
    'tokens_used=20480',
    'tokenizer=cl100k_base',
    '"prompt_tokens": 1234, "completion_tokens": 5678',
    'total_tokens: 99999',
    'tokenLimit=128000',
    'primary_key=user_id',
    'sort_key: createdAt',
    'cache_key=render-abcdef',
    '"partition-key": "tenant"',
    'PUBLIC_KEY=ssh-ed25519-AAAAC3Nz',
    'event.key = "Enter"',
    'key=valor-cualquiera',
    'hotkey: Ctrl+Shift+K',
    'monkey=banana',
    'PWD=workdir',
    'OLDPWD=workdir',
    'export interface Worker { openai_key: string; github_token: string | null; }',
  ];
  for (const sample of negatives) {
    assert.equal(redact(sample), sample, `no debe cambiar: ${sample}`);
  }
});

test('revisión 20261208 · el verificador residual marca las mismas formas cuando llegan sin redactar', () => {
  for (const sample of [`GITHUB_TOKEN=${VALUE}`, `AZURE_OPENAI_KEY=${VALUE}`, `DB_PWD=${VALUE}`, `SECRET_KEY=${VALUE}`]) {
    const check = verifyNoKnownSensitivePatterns(sample);
    assert.ok(
      check.hits.some(hit => hit.kind === 'unredacted-credential-kv'),
      `el verificador debe marcar: ${sample}`,
    );
  }
  for (const sample of ['max_tokens=4096', 'token_count: 12', 'tokens_used=20480', 'tokenizer=cl100k_base', 'cache_key=render-abcdef']) {
    const check = verifyNoKnownSensitivePatterns(sample);
    assert.ok(
      !check.hits.some(hit => hit.kind === 'unredacted-credential-kv'),
      `el verificador no debe marcar: ${sample}`,
    );
  }
});

test('revisión 20261208 · un identificador largo sin separadores sigue costando tiempo lineal', () => {
  const long = 'a'.repeat(200_000) + ' ' + 'k_'.repeat(50_000) + ' ' + 'x-'.repeat(50_000);
  const started = process.hrtime.bigint();
  const out = redact(long);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(out, long);
  assert.ok(elapsedMs < 5000, `el redactor tardó ${elapsedMs.toFixed(0)} ms`);
});
