const maxPackageBytes = 256 * 1024;

// ForgeVirtualBoxBackend puts the selected input next to module.ps1, encoded in payload.json.
const csvExample = [
  "$ErrorActionPreference = 'Stop'",
  "$payload = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'payload.json') -Encoding UTF8 -Raw | ConvertFrom-Json",
  "if ([string]::IsNullOrEmpty($payload.inputBase64)) { throw 'Selecciona un archivo CSV con datos.' }",
  '$bytes = [Convert]::FromBase64String($payload.inputBase64)',
  '$csv = [Text.UTF8Encoding]::new($false, $true).GetString($bytes)',
  'if ($csv.StartsWith([string][char]0xFEFF, [StringComparison]::Ordinal)) { $csv = $csv.Substring(1) }',
  "$rows = @(ConvertFrom-Csv -InputObject $csv -Delimiter ',' -WarningAction Stop)",
  "if ($rows.Count -eq 0) { throw 'El CSV necesita una cabecera y al menos una fila.' }",
  'ConvertTo-Json -InputObject $rows -Compress',
].join('\n');

/** Build only the contents of a FORJA v1 package. No signing, approval or execution. */
export function buildForgePackage(id: string, version: string, scriptBytes: Buffer | null): Buffer {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(id)) {
    throw new Error('[forge:package] Usa entre 1 y 64 letras minúsculas, números, puntos o guiones. Empieza con letra o número.');
  }
  if (typeof version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) {
    throw new Error('[forge:package] La versión requiere tres números de hasta seis dígitos separados por puntos.');
  }
  let script = csvExample;
  if (scriptBytes !== null) {
    if (!Buffer.isBuffer(scriptBytes) || scriptBytes.length > maxPackageBytes) {
      throw new Error('[forge:package] Selecciona un archivo .ps1 de hasta 256 KiB.');
    }
    try {
      // TextDecoder removes a leading UTF-8 BOM. The guest adds its own when writing module.ps1.
      script = new TextDecoder('utf-8', { fatal: true }).decode(scriptBytes);
    } catch {
      throw new Error('[forge:package] Guarda el archivo .ps1 en UTF-8.');
    }
    if (!script.trim() || script.includes('\0') || script.startsWith('\uFEFF')) {
      throw new Error('[forge:package] El script no puede estar vacío ni contener caracteres nulos o una marca de codificación duplicada.');
    }
  }
  const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, id, version, script, sources: [] }));
  if (bytes.length > maxPackageBytes) {
    throw new Error('[forge:package] El paquete JSON generado supera los 256 KiB. Reduce el tamaño del script.');
  }
  return bytes;
}
