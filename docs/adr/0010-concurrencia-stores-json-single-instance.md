# ADR 0010 · Concurrencia de almacenes JSON, instancia única y frontera entre procesos

**Estado** — Aceptado (Ola 3 · Q-2, 7 de diciembre de 2026).  
**Nota de numeración** — En `docs/adr/` ya existe [ADR 0010 de LIENZO](0010-lienzo-estudio-creativo-independiente.md) y [ADR 0012](0012-cifrado-almacenes-en-reposo.md); este documento conserva el nombre acordado para el encargo Q-2 sin alterar otros ADR.  
**Relacionado:** [ADR 0002](0002-persistencia-local.md), [ADR 0012](0012-cifrado-almacenes-en-reposo.md).

## Contexto

Además de las bases SQLite (`arconte.sqlite`, `harness-v1.sqlite`, `organization.sqlite`), ARCONTE mantiene almacenes secundarios en JSON bajo `packages/core/src/`, `packages/storage/src/`, `packages/arconte-bar/` y `packages/mcp-bridges/`. Para cerrar la Ola 3 (`Q-2`) era necesario auditar todos esos almacenes frente a:

1. La garantía de instancia única de Electron Desktop (`app.requestSingleInstanceLock()` en `apps/desktop/src/main/index.ts:56`).
2. Los accesores reales entre procesos (`packages/arconte-bar/`, `packages/mcp-bridges/`, eventual uso de `utilityProcess.fork()` y ejecutores CLI).
3. Las garantías de atomicidad en disco (temporal exclusivo `wx`, `fsync`, validación `dev`/`ino`, rotación `.bak-*` y `rename` atómico con reintentos ante bloqueos transitorios en Windows) y la estrategia de cerrojos.

## Hallazgos de topología entre procesos

1. **Instancia única de Desktop por directorio de datos (`apps/desktop/src/main/index.ts:48-56`):**
   - El proceso principal resuelve `dataRoot` (`ARCONTE_DATA_DIR` o `%LOCALAPPDATA%\ARCONTE\state`), fija `app.setPath('userData', dataRoot)` y exige `app.requestSingleInstanceLock()` antes de ejecutar `ContinuityBackupService.resumeDesktopRestore()`, abrir SQLite o instanciar cualquier servicio JSON.
   - Todas las instancias de prueba usan `ARCONTE_DATA_DIR` aislados, cada uno con su propio cerrojo de instancia única.
2. **Instancia única de Barra ARCONTE (`packages/arconte-bar/src/main.cpp:1196-1204`):**
   - `ArconteBar.exe` adquiere el mutex `Local\ArconteBar.Singleton` antes de `App::init()`, aislando un único proceso nativo por sesión de usuario sobre `%LOCALAPPDATA%\ARCONTE\bar` (o `ARCONTE_BAR_DATA_DIR` cuando Desktop recibe `ARCONTE_DATA_DIR`).
3. **Ausencia de `utilityProcess.fork()`:**
   - No existen llamadas a `utilityProcess` en `apps/` ni en `packages/`.
4. **Puentes MCP y ejecutores CLI (`packages/mcp-bridges/src/`):**
   - Los puentes HTTP (`lienzo-mcp-server.mjs`, `forge-mcp-server.mjs`, `forge-capabilities-mcp-server.mjs`, `visual-image-mcp-server.mjs`) se comunican exclusivamente por `127.0.0.1` con token Bearer hacia el proceso principal único de Desktop; no acceden directamente a archivos JSON de estado.
   - Los puentes de trabajo (`antigravity-mcp-server.mjs`, `claude-code-mcp-server.mjs`, `codex-mcp-server.mjs`, `workers-mcp-server.mjs`) operan sobre carpetas de proyecto mediante `withCwdWriteLock` (`packages/mcp-bridges/src/mcp-stdio.mjs:97-223`, cerrojos `<mcp-state>/locks/<sha256>.lock` con `openSync(..., 'wx', 0o600)` y recuperación `.recovery`), sin leer ni escribir los almacenes JSON de `dataRoot`.
   - El ejecutor CLI `mcp-call-cli.mjs` solo escribe bitácoras/recibos de diagnóstico propios en `%LOCALAPPDATA%\ARCONTE\diagnostics\` (`codex-quota-20261126.jsonl` y `usage-reset-20261126.json`, reservado con `flag: 'wx'`).
5. **Únicos almacenes JSON compartidos entre procesos:**
   - `<barDataDir>/desktop-sync.json`: escritor único Desktop (`writeSystemBarThemeSync` → `writeBytesAtomic` con `wx` `0o600` + `fsyncSync` + `renameSync` con reintento 51×20 ms); lector `ArconteBar.exe` (`App::syncThemeFromDesktop`).
   - `<barDataDir>/global-quota-pools-v1.json`: escritor único `ArconteBar.exe` (`App::publishQuotaPools` bajo `Local\ArconteBar.Singleton` + `metricsMutex` → `atomicWrite` en `core.cpp:163-178` con `.tmp` + `flush()` + `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)`); lector Desktop (`readBarPools` en `global-quota-source.ts:80-88` mediante `readBoundedFileByFd`, fallo cerrado devolviendo `null`).

## Decisión

1. **Mantener la arquitectura de propietario único para todos los almacenes de `dataRoot`:**
   - Todo almacén JSON bajo `packages/core/src/` y `packages/storage/src/` (salvo el intercambio explícito con `ArconteBar.exe` en `<barDataDir>`) es propiedad exclusiva del proceso principal único de Electron Desktop protegido por `app.requestSingleInstanceLock()`. No se introducen cerrojos de archivo innecesarios en almacenes mono-proceso.
2. **Estrategia de frontera entre procesos (escritor único + reemplazo atómico):**
   - `desktop-sync.json` y `global-quota-pools-v1.json` mantienen el modelo **un escritor único + lector tolerante a reemplazo**:
     - Ningún proceso lector escribe el archivo que consume.
     - El escritor publica mediante archivo temporal + reemplazo atómico (`writeBytesAtomic` en Node; `MoveFileExW` con `MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH` en `ArconteBar.exe`).
     - Desktop tolera bloqueos transitorios de lectura en Windows mediante reintentos en `renameSync` (`EPERM`/`EACCES`/`EBUSY`), y tanto `ArconteBar.exe` como `readBarPools` fallan seguro ante una lectura transitoria vacía o incompleta.
3. **Niveles de garantía de escritura admitidos:**
   - **Nivel A (`store-security.ts`):** `writePossiblyEncryptedJsonFile` / `writePossiblyEncryptedJsonFileAsync` (`openSync(..., 'wx', 0o600)` + `fsyncSync` + validación `dev`/`ino`/`mtimeNs` + rotación `.bak-*` máx. 5 + `renameSync` con hasta 50 intentos; cifrado `enc:v1` opcional).
   - **Nivel B (`acp-workspace-store.ts`):** `writeProjectState` / `writeProjectStateAsync` (igual que Nivel A sin cifrado `enc:v1` ni rotación `.bak-*`).
   - **Nivel C (`security-primitives.ts`):** `writeBytesAtomic` (`openSync(..., 'wx', 0o600)` + `fsyncSync` + `sameFile` + `renameSync` con 51 intentos y espera de 20 ms vía `Atomics.wait`).
   - **Nivel D (`lienzo-service.ts`):** `writeJsonAtomic` (temporal + `renameSync`, serializado en memoria por `lockChain`; sin `fsyncSync`, `0o600` ni reintentos Windows). Se documenta como mejora pendiente de endurecimiento para mono-instancia; no es multi-proceso.
   - **Nivel E (`arconte-bar/src/core.cpp`):** `atomicWrite` (`.tmp` + `flush()` + `MoveFileExW` `MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH`, serializado por `Local\ArconteBar.Singleton` y `metricsMutex`).

## Matriz completa de almacenes JSON

### 1. Almacenes propiedad de instancia única (`app.requestSingleInstanceLock()`)

| Almacén (relativo a `dataRoot`) | Módulo propietario | Criticidad | Primitiva de escritura | Garantía de atomicidad | Estrategia de bloqueo |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `acp/workspace-v1.json` | `packages/storage/src/acp-workspace-store.ts` | `critical` | `writePossiblyEncryptedJsonFile` / `Async` | Temp `wx` `0o600` + `fsyncSync` + `.bak-*` + `dev`/`ino` + `renameSync` (50 intentos) | Instancia única Desktop (`requestSingleInstanceLock`) |
| `governance/side-chat-v1.json` | `packages/core/src/side-chat-service.ts` | `critical` | `writePossiblyEncryptedJsonFile` | Nivel A (`wx` `0o600` + `fsyncSync` + `.bak-*` + `renameSync` + `enc:v1`) | Instancia única Desktop |
| `context-memory/context-memory-v1.json` | `packages/core/src/context-memory-service.ts` | `critical` | `writePossiblyEncryptedJsonFile` | Nivel A (`wx` `0o600` + `fsyncSync` + `.bak-*` + `renameSync` + `enc:v1`) | Instancia única Desktop |
| `policy/policy-broker-v1.json` | `packages/core/src/policy-broker-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync` 50 intentos) | Instancia única Desktop |
| `deliverables/deliverables-v1.json` | `packages/core/src/deliverables-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `work-queue/work-queue-v1.json` y `work-queue/restore-points/*/manifest.json` | `packages/core/src/work-queue-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `workflows/workflow-studio-v1.json` y `workflows/evidence/<sha256>.json` | `packages/core/src/workflow-studio-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `governance/profiles-security-v1.json` | `packages/core/src/profiles-and-security-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `governance/coordinated-release-v1.json` | `packages/core/src/coordinated-release-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `governance/diagnostics-portable-v1.json`, `governance/repair-receipts/*.json`, `imported/*/portable-continuity-v1.json` | `packages/core/src/diagnostics-portable-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`); exportación externa usa `flag: 'wx'` | Instancia única Desktop |
| `governance/power-and-alerts-v1.json` | `packages/core/src/power-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `governance/shutdown-drain-v1.json` | `packages/core/src/shutdown-coordinator.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `governance/event-queue-v1.json` | `packages/core/src/authenticated-event-queue.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `api-workers/connections-v1.json` | `packages/core/src/api-connection-service.ts` (lectura adicional en `apps/desktop/src/main/global-quota-source.ts`) | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop (mismo proceso principal) |
| `authorized-savings-v1.json` | `packages/core/src/authorized-savings-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `artifacts/registry-v1.json` | `packages/core/src/artifact-registry-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `lienzo/state-v1.json` | `packages/core/src/lienzo-service.ts` | `critical` | `writeJsonAtomic` (Nivel D) | Temp + `renameSync` (sin `fsyncSync`, `0o600` ni reintento Windows) | Instancia única Desktop + `LienzoService.lockChain` en memoria (puente MCP va por HTTP) |
| `project-editor/history-v1.json` | `packages/core/src/project-editor-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop + cerrojo defensa en profundidad `.editor.lock` (`wx` + `.recovery`) |
| `cli-agents/project-runs-v1.json` | `packages/core/src/cli-agent-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `codex/project-runs-v1.json` | `packages/core/src/codex-project-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `team-execution/team-runs-v1.json` | `packages/core/src/team-execution-state.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `collaboration/collaboration-v1.json` | `packages/core/src/collaboration-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `preferences/user-preferences-v1.json` | `packages/core/src/preferences-service.ts` | `critical` | `writeBytesAtomic` | Nivel C (`wx` `0o600` + `fsyncSync` + `sameFile` + `renameSync` 51 intentos) | Instancia única Desktop |
| `local-bridge/local-bridge-v1.json` | `packages/core/src/arconte-hub-service.ts` | `critical` | `writeBytesAtomic` | Nivel C (`wx` `0o600` + `fsyncSync` + `sameFile` + `renameSync`) | Instancia única Desktop |
| `visual-studio/visual-studio-v1.json` | `packages/core/src/visual-studio-state.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `team-templates/templates-v1.json` | `packages/core/src/team-template-service.ts` | `critical` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `forge/forge-state-v1.json` | `packages/core/src/forge-service.ts` | `cache` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `forge-suggestions-v1.json` | `packages/core/src/forge-suggestions-service.ts` | `cache` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `forge/activation-gate-v1.json` | `packages/core/src/forge-independent-verifier.ts` | `cache` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `forge/capability-registry-v1.json` | `packages/core/src/forge-manifest-registry.ts` | `cache` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `forge/acquisitions/acquisitions-v1.json` | `packages/core/src/forge-acquisition-service.ts` | `cache` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `qa/qa-factory-v1.json` | `packages/core/src/qa-factory-service.ts` | `cache` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `qa/evaluation-v1.json` | `packages/core/src/qa-evaluation-service.ts` | `cache` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `research-experiments-v1.json` | `packages/core/src/research-experiment-service.ts` | `cache` | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `global-quota-coverage-v1.json` | `apps/desktop/src/main/global-quota-source.ts` | `cache` | `writeBytesAtomic` | Nivel C (`wx` `0o600` + `fsyncSync` + `sameFile` + `renameSync`) | Instancia única Desktop |
| `lienzo-connectors/metadata.json` | `packages/core/src/lienzo-connectors-vault.ts` | — | `writeBytesAtomic` | Nivel C (`wx` `0o600` + `fsyncSync` + `sameFile` + `renameSync`) | Instancia única Desktop |
| `quota-checkpoints/current-v1.json` y `<cutId>.json` | `packages/core/src/quota-checkpoint.ts` | — | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `backups/*/manifest.json`, `.desktop-restore-intent-v1.json`, `.restore-publication-v1.json`, `.restore-receipt-v1.json`, `reserve.json` | `packages/core/src/continuity-backup-service.ts` | — | `writeProjectState` (`sealedWrite` con SHA-256) | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop (`resumeDesktopRestore` corre al inicio bajo `requestSingleInstanceLock`) |
| `support/previews/<id>.json` | `packages/core/src/support-bundle-service.ts` | — | `writeProjectState` | Nivel B (`wx` `0o600` + `fsyncSync` + `dev`/`ino` + `renameSync`) | Instancia única Desktop |
| `forge/module-runs/<id>.json` | `packages/core/src/forge-module-host.ts` | — | `writeBytesAtomic` | Nivel C (`wx` `0o600` + `fsyncSync` + `sameFile` + `renameSync`) | Instancia única Desktop |
| `organization.sqlite.initialization.json` | `packages/storage/src/organization-store.ts` | — | `openSync('wx', 0o600)` + `writeFileSync` + `fsyncSync` + `unlinkSync` | Recibo exclusivo de inicialización atómica (`linkSync` de `organization.sqlite`) | Instancia única Desktop |

### 2. Almacenes y artefactos entre procesos o nativos

| Almacén / Artefacto | Escritor(es) | Lector(es) | Primitiva de escritura | Garantía de atomicidad | Estrategia de bloqueo |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `<barDataDir>/desktop-sync.json` | Desktop (`packages/core/src/system-bar-paths.ts` → `writeSystemBarThemeSync`) | `ArconteBar.exe` (`packages/arconte-bar/src/main.cpp:113-143`) | `writeBytesAtomic` (Nivel C) | Temp `wx` `0o600` + `fsyncSync` + `sameFile` + `renameSync` (51 intentos, espera 20 ms) | Escritor único (`requestSingleInstanceLock`) + lector nativo tolerante a lectura vacía/transitoria |
| `<barDataDir>/global-quota-pools-v1.json` | `ArconteBar.exe` (`packages/arconte-bar/src/usage.cpp:490-499`) | Desktop (`apps/desktop/src/main/global-quota-source.ts:80-88`) | `atomicWrite` (`packages/arconte-bar/src/core.cpp:163-178`) | `.tmp` + `flush()` + `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING \| MOVEFILE_WRITE_THROUGH)` | Escritor único (`Local\ArconteBar.Singleton` + `metricsMutex`) + lector `readBoundedFileByFd` *fail-closed* (`null`) |
| `<barDataDir>/diagnostics.json` y `<exeDir>/self-test.json` | `ArconteBar.exe` (`core.cpp:691-730,1051`) | Diagnóstico / pruebas locales | `atomicWrite` (`core.cpp:163-178`) | `.tmp` + `flush()` + `MoveFileExW` `MOVEFILE_REPLACE_EXISTING \| MOVEFILE_WRITE_THROUGH` | Escritor único (`Local\ArconteBar.Singleton`) |
| `<mcp-state>/locks/<sha256>.lock` | Puentes MCP (`antigravity`, `claude-code`, `codex`, `workers`) | Los mismos puentes MCP (`packages/mcp-bridges/src/mcp-stdio.mjs:97-223`) | `openSync(..., 'wx', 0o600)` + `.recovery` | Creación atómica exclusiva `wx`; actualización por descriptor del dueño | Mutex cooperativo por `cwd` con verificación de PID vivo y marca `unterminatedTree` |
| `%LOCALAPPDATA%\ARCONTE\diagnostics\usage-reset-20261126.json` | CLI (`packages/mcp-bridges/src/mcp-call-cli.mjs:283,300-420`) | El mismo CLI (solo existencia `EEXIST`) | `writeFileSync(..., { flag: 'wx' })` inicial; `writeFileSync` tras ganar | Reserva atómica exclusiva `wx` antes de canjear cuota | Exclusión mutua por creación `wx`; solo el proceso ganador actualiza o elimina |

## Consecuencias

- **Positivas:** Se confirma que ningún almacén JSON genuinamente entre procesos bajo `packages/core/src/` o `packages/storage/src/` carece de reemplazo atómico o protección contra doble escritor; `app.requestSingleInstanceLock()` protege de forma efectiva los 41 almacenes mono-instancia de `dataRoot`, y los dos archivos de frontera con `ArconteBar.exe` (`desktop-sync.json` y `global-quota-pools-v1.json`) operan bajo esquema escritor único + reemplazo atómico. No se requieren parches invasivos ni cerrojos en almacenes mono-proceso.
- **Compromisos y mejoras futuras (fuera de alcance Q-2):**
  1. `LienzoService` (`lienzo/state-v1.json`) utiliza `writeJsonAtomic` propio sin `fsyncSync`, `0o600` ni reintentos Windows; aunque es mono-instancia, conviene migrarlo a `writeProjectState` o `writePossiblyEncryptedJsonFileAsync`.
  2. `security-primitives.ts` (`publishAtomic`) y `project-editor-service.ts` (`withEditorLock`) aún conservan `Atomics.wait` en sus bucles de reintento; en futuras entregas conviene alinearlos con rutas no bloqueantes si pasan a usarse de forma asíncrona.
  3. En `ArconteBar.exe` (`core.cpp::atomicWrite`), añadir reintentos acotados ante `ERROR_SHARING_VIOLATION` y `FlushFileBuffers` explícito reforzaría aún más la publicación de `global-quota-pools-v1.json` bajo lecturas simultáneas de Desktop.
