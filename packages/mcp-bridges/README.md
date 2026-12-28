# ARCONTE MCP Bridges

Tres servidores MCP locales conectan Antigravity Desktop con Codex y Claude Code mediante sus CLI oficiales. Un cuarto servidor, `workers-local`, conecta a los agentes con obreros por API que configura el usuario. Usan entrada y salida estándar y los módulos nativos de Node.js. Instala Node.js 24.14 o posterior y clona el repositorio o extrae el ZIP completo de la distribución. La delegación también requiere la CLI de destino instalada y autenticada. Si el comando habitual es un enlace o un archivo por lotes, puedes señalar el ejecutable real de confianza mediante `CODEX_BIN`, `CLAUDE_BIN` o `AGY_BIN`.

| Servidor | Cliente habitual | Destino |
| --- | --- | --- |
| `codex-local` | Antigravity | Codex CLI |
| `claude-code-local` | Antigravity | Claude Code CLI |
| `antigravity-local` | Claude Code o Codex | Antigravity CLI y buzón opcional |
| `workers-local` | Antigravity, Claude Code o Codex | API compatible con OpenAI que configura el usuario |

Sustituye `<PUENTES>` por la carpeta que contiene los módulos `.mjs` del puente (en ARCONTE Desktop instalado es `<CARPETA_ARCONTE>\resources\mcp-bridges\src`; en el repositorio fuente es `app-v8\packages\mcp-bridges\src`) y `<PROYECTO>` por una carpeta absoluta, existente y local que quieras compartir. Los ejemplos JSON sirven para clientes con configuración `mcpServers`, como Antigravity. Cada ejemplo es una configuración completa independiente. Si el cliente ya tiene servidores, añade solo las entradas que necesites.

## 1. Comprobar la conexión

**Permite comprobar la conexión local.** Esta configuración solo ofrece `bridge_ping`. Llama a esa herramienta con `{}`. Devuelve `ARCONTE_OK` sin abrir una CLI, leer el proyecto ni consultar una cuenta.

```json
{
  "mcpServers": {
    "claude-code-local": { "command": "node", "args": ["<PUENTES>/claude-code-mcp-server.mjs"] }
  }
}
```

Para registrar el servidor de Antigravity en los otros dos clientes, ejecuta los siguientes comandos.

```powershell
codex mcp add antigravity-local -- node "<PUENTES>/antigravity-mcp-server.mjs"
claude mcp add -s user antigravity-local -- node "<PUENTES>/antigravity-mcp-server.mjs"
```

## 2. Delegar en un proyecto en solo lectura

**Permite consultar y revisar un proyecto.** Es la configuración recomendada para empezar a delegar. La raíz se fija en el arranque y `read-only` es el máximo predeterminado. Una llamada puede omitir `cwd` o seleccionar un subdirectorio real de esa raíz. El puente rechaza carpetas ajenas y solicitudes de escritura antes de iniciar una CLI.

```json
{
  "mcpServers": {
    "codex-local": { "command": "node", "args": ["<PUENTES>/codex-mcp-server.mjs", "--allow-project-data", "--project-root", "<PROYECTO>", "--access", "read-only"] },
    "claude-code-local": { "command": "node", "args": ["<PUENTES>/claude-code-mcp-server.mjs", "--allow-project-data", "--project-root", "<PROYECTO>", "--access", "read-only"] }
  }
}
```

Por ejemplo, llama a `codex_ask` con `{"prompt":"Resume los archivos de este proyecto de ejemplo."}`. Codex y Claude admiten revisión. Antigravity usa `antigravity_ask` en modo `plan`. Cada proveedor conserva sus mecanismos de autenticación y sus propios límites de acceso a archivos.

## 3. Habilitar escritura y coordinación

**Permite solicitar ediciones, enviar mensajes y archivar entregas con la identidad elegida.** La instancia sigue usando el modo de consulta predeterminado hasta que una llamada solicite expresamente una edición. El valor de `--mailbox-as` identifica al cliente remitente. En este ejemplo el cliente es Codex.

```json
{
  "mcpServers": {
    "antigravity-local": { "command": "node", "args": ["<PUENTES>/antigravity-mcp-server.mjs", "--allow-project-data", "--project-root", "<PROYECTO>", "--access", "read-write", "--mailbox-as", "codex"] }
  }
}
```

Codex y Claude Code aceptan los mismos argumentos de arranque tras el archivo del servidor. Para dar a Claude Code su propia bandeja, usa `--mailbox-as claude-code` en su registro. OpenCode usa `--mailbox-as opencode` y su bandeja es `para-opencode`. En `codex-local` y `claude-code-local`, la opción de escritura es `--access read-write`; la identidad de buzón solo está disponible en `antigravity-local`.

| Operación | Requisito |
| --- | --- |
| Consultar, revisar, listar o reanudar sesiones del proyecto | Delegación y raíz autorizada. Las sesiones deben haber sido registradas por este puente y proveedor para esa raíz. |
| Solicitar escritura de proyecto | `--access read-write` y la opción de la llamada: `workspace-write` en Codex, `edit` en Claude o `accept-edits` en Antigravity. |
| Consultar bandeja y archivo propios | Una identidad local entre `antigravity`, `claude-code`, `codex` y `opencode`. |
| Enviar a otro agente o archivar una entrega propia | Identidad local y `--access read-write`. El argumento opcional `de` debe coincidir con la identidad configurada. |

### Llamar a Codex o Claude desde la línea de órdenes (`mcp-call-cli`)

`mcp-call-cli.mjs` lanza uno de los dos puentes para una sola llamada y aplica las mismas reglas:

```
node "<PUENTES>/mcp-call-cli.mjs" <codex|claude> <herramienta> [argumentos JSON, archivo o -] --project-root "<WORKTREE>" [--access read-write] [--auto-reset|--no-auto-reset] [--auto-reset-used-percent <1..99>]
```

- `--project-root` es obligatorio y debe ser la raíz de un worktree, es decir, la carpeta que contiene `.git`. La carpeta que agrupa varios worktrees se rechaza. También se puede fijar con la variable `ARCONTE_MCP_PROJECT_ROOT`.
- El acceso es de solo lectura. La escritura se pide con `--access read-write` en cada llamada; ninguna variable de entorno la concede.
- El reinicio automático de cuota de Codex está **desactivado por defecto** (`enabled: false`, umbral `99` % usado = `1` % restante). El usuario puede activarlo y ajustar el porcentaje de uso desde Configuración en ARCONTE Desktop (`preferences/user-preferences-v1.json`), o sobrescribirlo puntualmente con `--auto-reset` / `--no-auto-reset` y `--auto-reset-used-percent <1..99>` (o `ARCONTE_AUTO_QUOTA_RESET` / `ARCONTE_AUTO_QUOTA_RESET_USED_PERCENT`).
- `serviceTier` y `multiAgent` solo se envían a Codex si los argumentos de la llamada los incluyen.
- El ejecutable de Codex se toma de `CODEX_BIN` o de la instalación que declare la configuración del usuario. La carpeta de bitácoras se puede cambiar con `ARCONTE_DIAGNOSTICS_DIR`.

## 4. Obreros por API (`workers-local`)

**Permite delegar tareas acotadas en un modelo por API con la llave del usuario.** El servidor habla con cualquier API compatible con OpenAI: `POST <base>/chat/completions` y `GET <base>/models`. Ofrece `worker_status`, `worker_models`, `worker_ask` y `worker_batch`. Sin opciones de arranque solo ofrece `bridge_ping`, como los demás. Todavía no se incluye en el instalador. Para usarlo, apunta `<PUENTES>` a `app-v8\packages\mcp-bridges\src` del repositorio.

**ARCONTE no trae llaves, URL ni modelos.** Todo se configura con variables de entorno del cliente MCP:

| Variable | Uso |
| --- | --- |
| `ARCONTE_WORKER_BASE_URL` | Obligatoria. URL base de la API, por ejemplo `https://<HOST>/v1`. Solo `https`, salvo `127.0.0.1`, `::1` y `localhost`, que admiten `http`. No admite usuario, contraseña, consulta ni fragmento. |
| `ARCONTE_WORKER_API_KEY_FILE` | Ruta absoluta a un archivo con la llave, fuera del proyecto. Se usa la primera línea no vacía que no empiece con `#`. |
| `ARCONTE_WORKER_API_KEY` | Alternativa: la llave en la propia variable. Define solo una de las dos. |
| `ARCONTE_WORKER_PROFILES` | Opcional. Cadenas de respaldo en JSON, por ejemplo `{"coder":["<MODELO_A>","<MODELO_B>"]}`. |
| `ARCONTE_WORKER_TIMEOUT_SEC` | Opcional. Tiempo límite por petición, entre 5 y 600. Predeterminado: 300. |
| `ARCONTE_WORKER_MAX_RETRIES` | Opcional. Reintentos por modelo, entre 0 y 5. Predeterminado: 3. |

Si falta la URL o la llave, las herramientas responden que el puente no está configurado. `worker_status` indica `configured: false` sin llamar al proveedor. Cuando hay configuración, informa el host, si la llave viene de `env` o de `file`, los perfiles y los límites. Nunca muestra la llave ni la ruta del archivo.

Registra el servidor en cada cliente con su propia llave. Los perfiles se añaden igual que las demás variables; el ejemplo JSON muestra uno. Sustituye `<ARCHIVO_DE_LLAVE>` por una ruta absoluta fuera del proyecto, como `<CARPETA_PRIVADA>\llave-obreros.txt`.

```powershell
claude mcp add -s user workers-local -e ARCONTE_WORKER_BASE_URL=https://<HOST>/v1 -e ARCONTE_WORKER_API_KEY_FILE=<ARCHIVO_DE_LLAVE> -- node "<PUENTES>/workers-mcp-server.mjs" --allow-project-data --project-root "<PROYECTO>" --access read-only
codex mcp add workers-local --env ARCONTE_WORKER_BASE_URL=https://<HOST>/v1 --env ARCONTE_WORKER_API_KEY_FILE=<ARCHIVO_DE_LLAVE> -- node "<PUENTES>/workers-mcp-server.mjs" --allow-project-data --project-root "<PROYECTO>" --access read-only
```

```json
{
  "mcpServers": {
    "workers-local": {
      "command": "node",
      "args": ["<PUENTES>/workers-mcp-server.mjs", "--allow-project-data", "--project-root", "<PROYECTO>", "--access", "read-only"],
      "env": { "ARCONTE_WORKER_BASE_URL": "https://<HOST>/v1", "ARCONTE_WORKER_API_KEY_FILE": "<ARCHIVO_DE_LLAVE>",
        "ARCONTE_WORKER_PROFILES": "{\"coder\":[\"<MODELO_A>\",\"<MODELO_B>\"]}" }
    }
  }
}
```

`worker_ask` recibe `prompt` y, de forma opcional, `instructions`, `mode` (`code`, `test`, `refactor`, `second-opinion` o `docs`), `model` o `profile` (uno de los dos es obligatorio), `inputFiles`, `outputFile`, `cwd`, `maxTokens` y `temperature`. `mode` aplica instrucciones acotadas al alcance recibido y temperatura conservadora (`0.1` o `0.2`, sobrescribible con `temperature`). Las rutas de `inputFiles` y `outputFile` son relativas al `cwd` autorizado. `inputFiles` admite hasta 8 archivos de texto UTF-8, 256 KiB cada uno y 1 MiB en total. `worker_batch` ejecuta hasta 8 tareas con una concurrencia de 1 a 4 y valida todas antes de la primera llamada.

**Para borradores usa `outputFile`.** Exige `--access read-write`. El puente limpia bloques `<think>...</think>` de modelos de razonamiento, extrae una valla de código única exterior si existe, **bloquea la escritura si la respuesta llegó truncada (`finish_reason=length`) o si un `.json` no es JSON válido**, escribe el archivo con el cerrojo de escritura del proyecto y devuelve solo un recibo con bytes, líneas, modelo y estado de truncamiento. Sin `outputFile`, el borrador vuelve como resultado MCP, con un tope de 256 KiB. Ese resultado pasa por el filtro de privacidad, que bloquea el borrador completo si contiene un correo, una ruta personal o algo parecido a un secreto. El bloqueo es deliberado. La salida del obrero es una propuesta: revísala antes de integrarla.

## Migrar desde la configuración anterior

Un registro con solo `--allow-project-data` ahora **falla en el arranque**. En los argumentos de arranque, sustituye la antigua opción aislada por `--allow-project-data --project-root "<PROYECTO>" --access read-only` como argumentos separados. Para volver a la comprobación básica, deja únicamente el archivo. Las opciones desconocidas, repetidas, incompletas o incompatibles detienen el servidor. Recarga la conexión MCP en el cliente. Las sesiones anteriores sin procedencia verificable y los mensajes del antiguo buzón global quedan fuera del nuevo ámbito. Inicia una sesión nueva en la raíz elegida. Para migrar una instancia con escritura, termina todos los escritores de la versión anterior y revisa sus cerrojos pendientes antes de activar la versión 1.0. Los escritores de un mismo proyecto deben usar la misma raíz y el mismo perfil local del sistema. La versión 1.0 separa las sesiones, el buzón y las respuestas temporales por carpeta de instalación. Una actualización en la misma ubicación conserva el nuevo estado. Al mover una copia o migrar desde el formato anterior, inicia sesiones nuevas y conserva el buzón anterior para consulta local.

## Qué llega al proveedor

Un encargo delegado puede enviar el prompt, instrucciones del proyecto y contenido que lea la CLI al proveedor autenticado. El puente valida la carpeta inicial, los modos y la procedencia local de las sesiones. **El acceso a archivos depende de la CLI y de los permisos del sistema operativo.** Codex solicita su sandbox, Claude limita las herramientas de lectura a `Read, Grep, Glob` y Antigravity solicita planificación. La raíz admitida por el puente solo fija el directorio de trabajo. Con `workers-local`, el prompt, las instrucciones y el contenido de `inputFiles` llegan al host de `ARCONTE_WORKER_BASE_URL`, que puede facturar la llamada en la cuenta del usuario. Consulta los detalles en [Seguridad y privacidad](SECURITY.md).

La aplicación de escritorio de Antigravity y su CLI tienen historiales distintos. El buzón coordina agentes del mismo proyecto que usan la misma instalación. Dos copias en carpetas distintas mantienen separados sus mensajes y sesiones, incluso bajo el mismo usuario y proyecto. El servidor MCP descarta mensajes mayores de 256 KiB y admite hasta cuatro herramientas simultáneas por proceso. Cuando una petición se rechaza por saturación, el cliente puede reintentar más tarde.

## Copia local para los clientes de escritorio

**Las correcciones de los puentes no llegan solas al equipo.** Cuando un registro MCP apunta a una copia de los puentes fuera del repositorio (por ejemplo `%LOCALAPPDATA%ARCONTEmcp-bridgessrc`), el cliente ejecuta esa copia y no el código de `app-v8`. La copia no se actualiza al integrar un cambio.

Comprueba si está al día:

```powershell
node packages/mcp-bridges/tools/install-local-copy.mjs --check
```

Sale con `0` si coincide con el repositorio y con `1` si no, e indica qué archivos faltan o son distintos. No escribe nada. El fin de línea no cuenta como diferencia.

Actualízala:

```powershell
node packages/mcp-bridges/tools/install-local-copy.mjs --apply
```

- Respalda la copia anterior en `mcp-bridges-respaldos<fecha>-<hora>`, junto a la carpeta instalada, y verifica el respaldo byte a byte antes de sustituir. Si el respaldo falla, no se sustituye nada.
- Copia `README.md`, `SECURITY.md`, `LICENSE` y los `.mjs` de `src`, y anota en `instalacion.json` el commit de origen y la fecha.
- Deja intactos los archivos de la carpeta que no administra y los enumera.
- Se niega a instalar si los puentes tienen cambios sin confirmar. `--allow-dirty` lo permite de forma expresa y lo anota en `instalacion.json`.
- No cambia ningún registro MCP.

**Después de actualizar, reinicia los puentes en cada cliente** (o el cliente). Los puentes que ya estaban abiertos siguen con el código anterior hasta reiniciarse.

`--target <carpeta>` elige otra copia y `--backup-root <carpeta>` otra carpeta de respaldos. La herramienta rechaza un destino dentro del repositorio o que sea un enlace.

## Probar

Ejecuta `npm test`. La suite usa carpetas temporales, procesos Node para el transporte, dobles de las CLI y un proveedor HTTP falso en `127.0.0.1` para `workers-local`. No necesita cuentas. [Licencia MIT](../../LICENSE).
