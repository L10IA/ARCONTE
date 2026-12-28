# ADR 0014 · Relevo MCP nativo y `runAsNode` apagado

**Estado** — Aceptada tras revisión independiente de Antigravity (9 de diciembre de 2026, `CONFORME 0/0/0`, integrada en `app-v8`) para el prerrequisito `M15` del [ADR 0013](0013-recta-final-fase8-firma-signpath-y-github.md).

## Contexto

Los clientes MCP (Claude Code, Codex y Antigravity) exigen lanzar un programa con el que hablan por su entrada y salida estándar. Hasta ahora ese programa era `ARCONTE.exe` con `ELECTRON_RUN_AS_NODE=1` y la ruta de un script.

Eso obligaba a mantener el fuse `runAsNode: true`. Con el ejecutable firmado, cualquiera podría usarlo para ejecutar su propio JavaScript bajo la firma de ARCONTE.

## Decisión

1. **`runAsNode: false`** en `build/electron-builder.yml`. `build/verify-electron.cjs` lo exige por separado y `tests/installer/packaged-runtime.test.mjs` lo demuestra: con `ELECTRON_RUN_AS_NODE=1`, el ejecutable arranca la aplicación y no el script ajeno.
2. **`ArconteMcp.exe`** (`packages/arconte-mcp`, C, 144 KB) es el programa que lanzan los clientes. Copia bytes entre su entrada y salida y una sesión abierta por ARCONTE en `127.0.0.1`. No interpreta el protocolo, no ejecuta programas, no abre archivos y no admite argumentos. Solo importa `KERNEL32` y `WS2_32`; la compilación falla si aparece otra biblioteca.
3. **La lógica MCP se ejecuta dentro de ARCONTE** (`packages/agents/src/mcp-relay-host.ts`), en el mismo servidor local que ya abría cada broker. Las herramientas siguen llamando a los puntos HTTP del broker, así que conservan sus comprobaciones y límites.
4. **Conexión:** `GET /mcp` con `Upgrade: arconte-mcp` y la llave efímera del turno. El anfitrión valida método, ruta, `Host`, ausencia de `Origin` y llave, y admite cuatro sesiones por broker. El puerto y la llave viajan en `ARCONTE_MCP_PORT` y `ARCONTE_MCP_TOKEN`, nunca en argumentos. Al cancelar el turno o cerrar ARCONTE se cortan las sesiones.
5. **El inspector de puentes** usa el Node.js del usuario, el mismo con el que sus clientes arrancan `codex-local`, `claude-code-local` y `antigravity-local`. Si no está instalado, lo dice. Lo mismo hacen las demás funciones que ejecutan JavaScript en otro proceso (código de proyectos, autocomprobación de módulos de FORJA y sonda de contención): lo localizan con `packages/core/src/user-node.ts` y nunca lanzan `process.execPath`, que dentro de Electron es `ARCONTE.exe`.
6. **El empaquetado** rechaza un relevo ausente, alterado, de otra versión o compilado desde otro código (`build/after-pack.cjs`).

## Alternativas descartadas

- **Node como ejecutable único (SEA):** añade decenas de MB y un segundo intérprete que firmar, con el mismo problema de fondo.
- **MCP por HTTP directo:** cada cliente lo admite de forma distinta y puede pasar por el proxy del equipo.
- **`utilityProcess` para el inspector:** ejecutaría scripts sin firmar de `resources/` dentro del ejecutable firmado.

## Consecuencias

- El paquete gana un ejecutable que debe firmarse ([CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md)) y deja de llevar los tres puentes internos como archivos sueltos: van dentro de `app.asar`.
- `npm run package:win` y la CI compilan el relevo con `npm run build:mcp:win`, que requiere Visual C++. En desarrollo, si falta, los turnos continúan sin el puente de imágenes.
- Con `runAsNode` apagado, `child_process.fork` no funciona desde el proceso principal. ARCONTE no lo usa.
