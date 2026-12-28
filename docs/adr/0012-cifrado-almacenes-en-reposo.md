# ADR 0012 · Cifrado en reposo, respaldo rotado y cuarentena de almacenes JSON

**Estado** — Aceptado (Ola 2 · Q-1, Q-2, Q-3, Q-4).

## Contexto

Varios almacenes persistentes JSON de ARCONTE (`acp/workspace-v1.json`, `governance/side-chat-v1.json`, `context-memory/context-memory-v1.json`) guardan historial de conversaciones, selecciones de proyecto, rutas locales y metadatos sensibles del usuario. Al mismo tiempo:

- Deben seguir siendo legibles desde perfiles legados escritos en JSON plano.
- Las escrituras concurrentes o fallos transitorios de bloqueo en Windows no deben bloquear el hilo principal con `Atomics.wait` ni corromper archivos en disco.
- Un archivo cifrado cuyo cifrador (`safeStorage`/DPAPI) no esté disponible o falle al descifrar nunca debe sobrescribirse ni destruirse.
- Un archivo JSON realmente corrupto debe aislarse de acuerdo con su criticidad (`Q-4`).

## Decisión

1. **Contrato desacoplado de cifrado (`StoreSecretCipher`)**:
   - `packages/storage/src/store-security.ts` define `StoreSecretCipher` (`isAvailable()`, `encrypt(plain)`, `decrypt(blob)`), compatible con `SecretCipher` (DPAPI / `safeStorage` de Electron en el proceso principal) sin acoplar `@arconte/storage` ni `@arconte/core` a Electron.
2. **Sobre cifrado `enc:v1` y migración dual**:
   - Al escribir con un `StoreSecretCipher` disponible, los almacenes se serializan en el sobre JSON:
     `{ "format": "arconte-encrypted-store", "version": 1, "encoding": "enc:v1", "ciphertext": "<base64>" }`.
   - `readPossiblyEncryptedJsonFile` abre por descriptor (`openSync` + `fstatSync`, exigiendo no symlink, archivo regular, `nlink === 1`, coincidencia `dev`/`ino` y tamaño acotado):
     - Si detecta cabecera `enc:v1`, **exige** `cipher?.isAvailable() === true` y descifra. Si falta el cifrador o falla el descifrado, lanza `StoreDecryptionError` en **fallo cerrado sin sobrescribir, mover ni borrar** el archivo.
     - Si el archivo es JSON plano legado, devuelve `{ raw, wasEncrypted: false }` permitiendo la migración transparente a `enc:v1` en la siguiente escritura.
3. **Escritura atómica, rotación `.bak-<timestamp>` y eliminación de `Atomics.wait`**:
   - Antes de reemplazar un archivo válido existente, `writePossiblyEncryptedJsonFile` y `writePossiblyEncryptedJsonFileAsync` rotan una copia segura por descriptor `.bak-<timestamp>` (conservando máximo `5` copias recientes) sin seguir symlinks.
   - La escritura usa temporal exclusivo `*.tmp` (`openSync(..., 'wx', 0o600)` + `fsyncSync`), revalida `dev`/`ino` del directorio padre y `sameFile` sobre el temporal antes del reemplazo atómico.
   - `writePossiblyEncryptedJsonFileAsync` y `writeProjectStateAsync` (así como `moveFile` en `ContinuityBackupService`) usan `setTimeout` en reintentos `EPERM`/`EACCES`/`EBUSY`, eliminando `Atomics.wait` por completo.
4. **Respaldos de continuidad con almacenes cifrados (`Q-1`)**:
   - `ContinuityBackupService` acepta `cipher?: StoreSecretCipher` para leer y reconciliar `acp/workspace-v1.json` si está cifrado en `enc:v1`, preservando el cifrado al reescribir durante la restauración.
   - Se incorporan `PRAGMA trusted_schema = OFF;` antes de `VACUUM INTO` y en `requireClosedDatabases`, además de completar `BACKUP_CANDIDATES`, `TREES` y `EXCLUDED_BACKUP_PATHS`.
5. **Política de cuarentena `Q-4` (`STORE_CRITICALITY_POLICY` y `quarantineCorruptJsonStore`)**:
   - Un archivo con JSON corrupto (no parseable, distinto de un `enc:v1` no descifrable o un esquema incompatible validado) se mueve a `${filePath}.corrupt-${timestamp}-${seq}` conservando máximo `5` copias recientes.
   - Los almacenes `critical` (p. ej. `acp/workspace-v1.json`, `governance/side-chat-v1.json`, `context-memory/context-memory-v1.json`) fallan cerrado con `StoreCorruptQuarantinedError` (o error de dominio `incompatible-store` en servicios que lo requieran).
   - Los almacenes `cache` (p. ej. `forge/forge-state-v1.json`) se recuperan con estado limpio tras poner en cuarentena el archivo dañado.

## Consecuencias

- Se protegen los almacenes sensibles en reposo cuando DPAPI está disponible, manteniendo compatibilidad hacia atrás con perfiles existentes.
- No se pierde información silenciosamente ante fallos de DPAPI (`StoreDecryptionError`) ni ante corrupción sintáctica (`.bak-*` y `.corrupt-*`).
- Se eliminan los bloqueos síncronos con `Atomics.wait` en las rutas críticas de almacenamiento y respaldo.
