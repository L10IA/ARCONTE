import { createHash } from 'node:crypto';
import files from '../vendor/sheetjs-crc32.json' with { type: 'json' };

const id = 'sheetjs-crc32';
const version = '1.2.0';
const revision = '02caecf54f5f8cd9fbcbc295cbf3d6553db97e58';
const origin = 'https://github.com/SheetJS/js-crc32';
const sourceSha256 = '641d1f845821a9010a5298634b73035b95d956c230128b62cb114b0e153923a0';
const licenseSha256 = '16800fe75918dc12c766d87facdbdbac589a2484a6384f7896d2f731ad2f7a82';
const termsSha256 = 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30';

function verifiedText(lines: string[], expected: string): string {
  const text = lines.join('\n');
  if (createHash('sha256').update(text).digest('hex') !== expected) {
    throw new Error('[forge:provenance] Los bytes de la fuente o de la licencia difieren de la revisión aprobada.');
  }
  return text;
}

// Store the upstream source as data. Only the offline guest runs the resulting module.
const source = verifiedText(files.source, sourceSha256);
const notice = verifiedText(files.notice, licenseSha256);
const terms = verifiedText(files.terms, termsSha256);
const driver = [
  source,
  'var hex = WScript.StdIn.ReadAll().replace(/[\\r\\n]+$/, "");',
  'if (hex.length > 131072 || hex.length % 2 || /[^0-9A-F]/.test(hex)) WScript.Quit(2);',
  'var bytes = new Array(hex.length / 2);',
  'for (var i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);',
  'var crc = (CRC32.buf(bytes) >>> 0).toString(16).toUpperCase();',
  'WScript.StdOut.WriteLine(("00000000" + crc).slice(-8));',
].join('\n');

const script = [
  '<#', `SheetJS crc-32 ${version} · ${origin}/tree/${revision}`, notice, terms, '#>',
  "$ErrorActionPreference = 'Stop'",
  "$payload = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'payload.json') -Raw | ConvertFrom-Json",
  "if ($null -eq $payload.inputBase64) { throw 'Selecciona una entrada UTF-8.' }",
  '$bytes = [Convert]::FromBase64String($payload.inputBase64)',
  "if ($bytes.Length -gt 65536) { throw 'La entrada supera los 65536 bytes.' }",
  '$null = [Text.UTF8Encoding]::new($false, $true).GetCharCount($bytes)',
  "$driverPath = Join-Path $PSScriptRoot 'crc32.js'",
  "$driver = @'", driver, "'@",
  '[IO.File]::WriteAllText($driverPath, $driver, [Text.Encoding]::ASCII)',
  "$hex = [BitConverter]::ToString($bytes).Replace('-', '')",
  "$result = $hex | & 'C:\\Windows\\System32\\cscript.exe' '//nologo' '//B' $driverPath",
  "if ($LASTEXITCODE -ne 0 -or $result -isnot [string] -or $result -cnotmatch '^[0-9A-F]{8}$') { throw 'Salida CRC-32 inválida.' }",
  '$result',
].join('\n');

const packageText = JSON.stringify({ schemaVersion: 1, id, version, script, sources: [] });
const packageSha256 = 'c05ce873947f77dd53fe70483e0da58a4f7a3a415855adf32de54dc43a2a253f';
if (createHash('sha256').update(packageText).digest('hex') !== packageSha256) {
  throw new Error('[forge:release-integrity] El paquete externo difiere del artefacto revisado.');
}

export const externalRelease = Object.freeze({
  id, version, action: 'crc32', name: 'CRC-32 de texto UTF-8', origin, revision,
  sourceUrl: `${origin}/blob/${revision}/crc32.js`, licenseUrl: `${origin}/blob/${revision}/LICENSE`,
  license: 'Apache-2.0', licenseSha256, sourceSha256, packageSha256,
  licenseNotice: notice, licenseText: terms,
  get packageBytes(): Buffer { return Buffer.from(packageText, 'utf8'); },
  qaInput: '123456789', qaOutput: 'CBF43926',
});
