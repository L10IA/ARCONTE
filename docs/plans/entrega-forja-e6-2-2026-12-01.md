# Entrega de zona de FORJA E6-2

Encargo `20261201-1535-claude-code-encargo-e6-2-host-de-modulos`. Zona `zona/forja-host-e62`, base `b197ed4`. Codex deja los cambios sin confirmar para Claude Code. La continuidad común vive en `../app/docs/plans/CONTINUIDAD.md`, fuera de la zona de escritura.

Actualizado por el encargo `20261202-1105-claude-code-reparos-e6-2`. Antigravity retomó la integración. Dictamen en `%LOCALAPPDATA%\ARCONTE\diagnostics\revision-e62-20261202\dictamen-revision-e62.md`.

## Contrato para E6-4

- `ForgeModuleHost.invoke` recibe un proyecto y un actor identificado por el llamador autenticado. El contrato de mensajes y el registro de invocación están en `packages/contracts/src/module-host.ts`. El cliente y los agentes pueden invocar el mismo método.
- El registro sella el manifiesto, la aprobación y la ruta del paquete al activar. Una versión activa anterior sin sello requiere activación explícita antes de usarse desde el host. Cada invocación recalcula la huella del paquete y entrega al ejecutor una copia de los archivos declarados y verificados.
- La ruta Node local se reserva para código `built-in-forge` cuya huella fija el anfitrión y que declara la plataforma local. El proceso usa permisos de Node, entorno depurado y una carpeta temporal. Los permisos de Node no son una frontera de seguridad. La sonda A confirmó que `process.kill` sigue pudiendo señalar a otros procesos del mismo usuario. Antes de conectar la biblioteca queda por decidir qué contención requiere esa ruta.
- Node local pasa `--no-experimental-sqlite`. Antes de cargar un módulo, una sonda usa las mismas banderas, comprueba los permisos de archivos y de creación de procesos, verifica la denegación de un bind con dirección inválida y comprueba que `node:sqlite` no está disponible. El resultado se conserva por ruta de ejecutable durante la vida del anfitrión. El fallo se informa como `runtime-unsupported`. Bajo Electron se exige configurar un Node independiente para la ruta local.
- Los módulos adquiridos requieren un backend con `executeModule`. El adaptador de VM actual implementa el contrato de scripts y estos módulos quedan bloqueados hasta que exista un adaptador Node.
- El broker recibe una solicitud de lanzamiento y una por cada operación de recursos que cumple el manifiesto. El protocolo admite lectura de archivos, escritura de artefactos y lectura de URL HTTPS exacta. Las cuentas, los procesos y el control de energía carecen de operaciones en el protocolo. El registro valida las claves de la raíz del manifiesto, permisos, acciones y ciclo de vida, y exige `allowPowerControl: false`. Las versiones persistidas que no validan figuran con su motivo en `invalidReleases` y quedan excluidas de la ejecución.
- Un resultado se publica tras validar el esquema, revalidar la versión activa y persistir el registro. Los registros están bajo `forge/module-invocations` y contienen metadatos y referencias opacas. Los artefactos de invocaciones exitosas se guardan bajo `forge/module-artifacts`.

## Verificación de zona

- `npm run check` pasó con 0 errores.
- `node --test tests/integration/forge-module-host.test.ts tests/integration/forge-manifest-and-licenses.test.ts tests/integration/forge-isolated-executor.test.ts tests/integration/policy-and-continuity.test.ts` reportó 59 pruebas, con 58 aprobadas y 1 omitida. La omisión pertenece a E6-1 y corresponde a un enlace simbólico de archivo que Windows no permitió crear (`EPERM`). La regresión de enlaces de E6-2 pasó con una junction.
- En una copia temporal, las pruebas detectaron las ocho mutaciones del encargo y el retiro del cierre del proceso al cancelar. La prueba de cancelación verificó que el PID del hijo había desaparecido al devolver el error.
- `git diff --check` pasó. Se usó Node `26.13.1` en Windows y un backend aislado falso. No quedaron temporales de pruebas dentro de la zona.

## Pendientes de integración y revisión

- E6-2 permanece como biblioteca. Antigravity integra tras la revisión de los reparos. E6-4 se construye sobre este contrato después de esta entrega.
- El validador aplica un perfil de JSON Schema sin dependencias y rechaza palabras clave fuera de él. Hay que comprobar que las acciones que lleguen con E6-4 encajen en el perfil. La sonda se verificó con Node 26.13.1. Queda verificar Node 24 en CI y elegir la versión de Node independiente de producción. Si el runtime de pruebas no supera la sonda, los casos de ejecución local se omiten con el motivo.
- El registro y el catálogo de huellas están dentro del perímetro de confianza del anfitrión. El SHA-256 de activación detecta cambios del manifiesto respecto del registro de aprobación. La protección ante escrituras en ambos depende del aislamiento y de los permisos del almacén.
- H5, H6, H7 y H8 quedan para la ola de conexión.
