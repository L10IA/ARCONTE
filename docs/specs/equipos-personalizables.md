# Equipos personalizables y obreros por API

**Estado.** Diseño aprobado el 28 de noviembre de 2026. Alcance de roles actualizado el 16 de diciembre para ARCONTE 1.0.
**Decisión de arquitectura asociada:** [ADR 0008 · Obreros por API con llaves del usuario](../adr/0008-obreros-por-api-del-usuario.md).

## 1. Objetivo

La persona elige los agentes y modelos del proyecto según la tarea. Puede trabajar con un agente o repartir lecturas en paralelo. En Equipos decide quién coordina, quién investiga cada parte y quién revisa los informes. Otro cliente verifica los resultados y la persona decide si los acepta. Las plantillas sirven de ejemplo y se pueden personalizar en una copia.

### Alcance vigente de 1.0

| Función | Condiciones para usarla |
| --- | --- |
| Coordinar | Cliente compatible con revisión de texto o modelo habilitado por API. El reparto inicial lo prepara ARCONTE. La propuesta adicional del modelo requiere un coordinador por API y autorización propia. |
| Investigar | Entre 2 y 8 frentes en una plantilla de Equipos. Se puede repetir cliente o combinar clientes compatibles y modelos por API. Cada frente recibe solo el contexto autorizado. |
| Supervisar o dar una segunda opinión | Puestos opcionales para clientes con capacidad de revisión o modelos habilitados por API. La segunda opinión es orientativa. |
| Verificar | Cliente con capacidad de verificación de solo lectura, independiente de los autores de todos los frentes efectivos. Cambiar de modelo en el mismo cliente no crea independencia. |

En esta versión las sesiones de Codex, Claude Code y Antigravity, incluidos sus modelos Gemini, admiten los roles de texto de Equipos. En ellos Antigravity recibe solo el texto aprobado, en un perfil temporal aislado, sin la carpeta del proyecto ni herramientas. En Chat directo y en Proyectos trabaja en una conversación supervisada, con la carpeta del proyecto y tus permisos. Otros modelos compatibles pueden coordinar. Los puestos de una plantilla no fijan el número de proveedores para usar ARCONTE.

El [catálogo de capacidades](../../packages/contracts/src/agent-capabilities.ts) y la disponibilidad efectiva de cada conexión determinan los roles admitidos. El [resolutor de plantillas](../../packages/contracts/src/api-workers.ts) aplica los respaldos configurados. El [planificador](../../packages/core/src/team-execution-planner.ts) exige un reparto válido antes de solicitar permisos. El formato de una plantilla guardada y la presencia de una sesión son insuficientes para autorizar una consulta.

ARCONTE habilita el canal y no aporta credenciales. **El producto no incluye llaves, conexiones activas ni modelos de API preconfigurados.** Tampoco incluye la configuración personal de quien desarrolla ARCONTE.

## 2. Antecedentes del diseño al 28 de noviembre de 2026

Esta sección describe la implementación anterior a las plantillas. Para decidir qué puede ejecutarse en 1.0 se aplica la sección 1.

- `packages/contracts/src/team-execution.ts` ya modela un equipo, pero con reparto fijo. El coordinador solo puede ser `'antigravity' | 'claude-code'` (`TeamExecutionRun.coordinator`) y siempre hay dos frentes (`workstreams: [TeamWorkstream, TeamWorkstream]`, `slot: 1 | 2`).
- El verificador es **obligatorio para lanzar**. `team-execution-service.ts:1073-1076` rechaza un verificador ausente, no disponible o que sea autor de un frente. Ese rechazo compara solo el agente, no el modelo. El verificador debe ser `antigravity`, `claude-code` o `codex` (`READONLY_VERIFIED_AGENTS`, línea 47) y usar un modelo del catálogo del proveedor (línea 1078).
- El reparto está escrito en el código (`team-execution-service.ts:784-886`). Con Antigravity disponible: Antigravity coordina, Claude Code (`claude-opus-5-5`) y Codex (`gpt-6.2-astra`) llevan los frentes, y verifica Antigravity con `gemini-4-neon-high`. Sin Antigravity cambian tres puestos a la vez: coordina Claude Code, Codex lleva los dos frentes («Codex A/B») y Claude Code verifica.
- **Topes actuales:**
  - Hasta 2 frentes y 3 permisos aprobados (`parseTeamInput`).
  - 8 archivos fuente (`MAX_SOURCE_FILES`).
  - Solo `antigravity`, `claude-code` y `codex` trabajan en solo lectura. `opencode`, `kimi` y `deepseek` quedan como `readonly-unsupported`.
- El estado persistido exige `version: 1` (`team-execution-service.ts:447`). El respaldo de continuidad copia `team-execution/team-runs-v1.json` (`continuity-backup-service.ts:41`).
- Todos los miembros posibles son agentes CLI con herramientas y cuenta de suscripción (`DELEGATION_AGENT_IDS`: `antigravity`, `codex`, `claude-code`, `opencode`, `kimi`, `deepseek`).
- **El broker de permisos todavía no admite un miembro por API.** Ya tiene la capacidad `network` con `delegation.destination` (`packages/contracts/src/policy-broker.ts`), pero:
  - `PolicyGrant.agentId` debe ser un `PolicyAgentId`.
  - `allow-session` y `allow-always` exigen un `accountKey` de cuenta verificada (`policy-broker-service.ts:261-263`).
  - `ProjectDispatchBroker` rechaza agentes sin operación registrada (`project-dispatch-broker.ts:30-34`).
- **Filtros de contenido:** el filtro completo (secretos, cabeceras de autorización, correos y rutas personales) solo existe en los puentes (`containsPrivateData`, `mcp-stdio.mjs:386-404`). En el núcleo, `SECRET_RULES` (`security-primitives.ts:316-323`) cubre AWS, GitHub, `sk-`, `AIza`, PEM, Bearer y Slack, pero no correos, `Basic` ni `nvapi-`. Los diagnósticos portables sustituyen rutas en vez de bloquear.
- **Tokens:** el consumo se registra en `cli-agent-service.ts:312` y `codex-project-service.ts:366`. `agent-token-usage.ts` solo valida y resume. Los intentos de equipo (`TeamWorkstreamAttempt`) no guardan tokens.
- ARCONTE no guarda hoy ningún secreto propio. No usa `safeStorage`, y el token de FORJA es efímero.
- La matriz de capacidades (`docs/specs/capability-matrix.md`) parte de cuentas de suscripción sin API keys facturadas. La decisión D4 de la Ola UI-1 retiró de la Barra `api.openai.com` y `openai_key`.
- El servidor `nvidia-nim-local` v1.1.0 existe como prototipo fuera del repositorio y no cumple el estándar de `packages/mcp-bridges` (sección 9).

## 3. Principios que ninguna configuración puede romper

1. **Las llaves son del usuario.** ARCONTE nunca distribuye, sugiere ni reutiliza una llave. Una conexión sin llave del usuario no hace llamadas.
2. **La suscripción va primero.** Las API son opcionales y el usuario las activa. ARCONTE avisa que la llamada puede facturarse en la cuenta del usuario y nunca activa una conexión por su cuenta.
3. **El obrero no tiene herramientas.** Recibe texto y archivos que elige su superior, y devuelve texto. No ejecuta comandos, no usa Git, no escribe en el proyecto ni aprueba nada.
4. **La salida del obrero es una propuesta.** Llega como entregable. Solo entra al proyecto si un miembro con permiso de escritura o el usuario la aplica, a través del broker de permisos.
5. **El autor y el revisor son distintos.** Un agente CLI es el mismo miembro con cualquier modelo, como hoy. Un miembro por API es el mismo si coinciden la conexión y el modelo.
6. **Un solo escritor por proyecto o worktree a la vez.** Se aplica el cerrojo existente.
7. **La decisión final es del usuario.** Ningún nivel acepta un resultado en nombre del usuario.
8. **Sin promesas de ahorro.** ARCONTE mide y muestra los tokens. No afirma ahorros que no midió.

## 4. Conceptos

### 4.1 Miembro

Un miembro es lo que ocupa un puesto en la jerarquía. Hay dos tipos:

| Tipo | Qué es | Herramientas | Quién paga |
| --- | --- | --- | --- |
| `cli-agent` | Un cliente de sesión con el modelo elegido y un adaptador compatible con el puesto | En Equipos trabaja sobre texto aprobado, sin acceso libre a la carpeta | La cuenta del usuario |
| `api-worker` | Un modelo servido por un endpoint compatible con la API de chat de OpenAI, a través de una conexión del usuario | Ninguna | La cuenta de API del usuario, o nadie si es local |

Una misma persona o modelo puede aparecer en varios puestos, pero el principio 5 se sigue aplicando.

### 4.2 Conexión por API

Una conexión es un endpoint que el usuario registra una vez y reutiliza en sus equipos.

- **Plantillas de alta:** NVIDIA NIM, OpenRouter, «Compatible con OpenAI (otro)» y «Local» (Ollama, LM Studio, vLLM). Cada plantilla trae solo la URL base sugerida y un enlace a la documentación del proveedor. **No trae llave ni modelos.**
- **Modelos:** se descubren con `GET <base>/models` usando la llave del usuario, y el usuario elige cuáles habilitar. Si el proveedor no lista modelos, el usuario escribe el identificador a mano.
- **Destino de los datos:** la conexión fija un solo host, el de su URL base. Se exige HTTPS, salvo en `127.0.0.1`, `::1` y `localhost`. Una conexión local se marca «Los datos no salen del equipo».
- **Prueba de conexión:** hace una llamada mínima y muestra el resultado y la latencia. No muestra la llave.

### 4.3 Plantilla de equipo

Una plantilla describe la jerarquía y se reutiliza entre proyectos.

- **Nivel 1 · Orquestación.** Un puesto obligatorio. El usuario elige el miembro, el modelo y los respaldos. Antes de autorizar se muestra el reparto efectivo.
- **Niveles intermedios · Supervisión.** De 0 a 2 niveles, con hasta 4 puestos por nivel. Los nombra el usuario (por ejemplo «Segundo al mando» o «Gerencia»).
- **Nivel de obreros (frentes).** De 2 a 8 puestos. Admite `api-worker` y clientes con capacidad de investigación de solo lectura.
- **Verificación.** Un puesto propio y obligatorio, como hoy. Lo ocupa un `cli-agent` con solo lectura verificada y un modelo de su catálogo. No puede ocuparlo el autor de ningún frente. Un `api-worker` puede añadirse como **segunda opinión**, sin dictamen vinculante.

En total hay hasta 4 niveles. Ese tope limita el costo y la latencia. Cada puesto guarda el miembro, el modelo, el esfuerzo cuando el proveedor lo admite, el acceso máximo (`read-only` o propuesta de escritura) y un presupuesto (sección 7).

Reglas de delegación:
- Un puesto solo delega en niveles inferiores.
- Un obrero no delega.
- Los problemas escalan al nivel inmediato superior y, si llegan arriba, al usuario.

### 4.4 Elección del coordinador y propuesta de reparto

Con un `cli-agent` se mantiene el reparto que genera ARCONTE. El puesto no concede acceso a la carpeta ni habilita una llamada adicional de planificación.

Con un `api-worker`, el usuario puede autorizar otra propuesta. El modelo recibe el objetivo, los criterios y el contenido de las fuentes seleccionadas. ARCONTE valida el plan, limita las correcciones y muestra el reparto resultante. El usuario revisa los destinatarios y autoriza por separado el lanzamiento. ARCONTE ejecuta el plan, aplica los permisos y registra la evidencia.

### 4.5 Equipo base

«Equipo base» conserva estos puestos de fábrica para poder abrir las plantillas existentes. La tabla describe lo guardado. El plan muestra quién puede trabajar en la ejecución concreta.

| Puesto | Titular | Respaldo |
| --- | --- | --- |
| Orquestación | Antigravity | Claude Code |
| Frente 1 | Claude Code · `claude-opus-5-5` | Codex · `gpt-6.2-astra` |
| Frente 2 | Codex · `gpt-6.2-astra` | — |
| Verificación | Antigravity · `gemini-4-neon-high` | Claude Code · `claude-opus-5-5` |

**Ejemplo de relevo.** Al quedar fuera Antigravity, si están disponibles los respaldos de la tabla, Claude Code ocupa la coordinación, Codex cubre ambos frentes y Claude Code verifica sus informes. El reparto se comprueba de nuevo tras las sustituciones. Si no hay una combinación compatible con el principio 5, se bloquea el lanzamiento.

«Equipo base» no tiene obreros por API. El usuario puede duplicarla y editar la copia. La plantilla de fábrica se conserva en modo de solo lectura.

## 5. Ciclo de una ejecución en 1.0

1. **Propuesta.** El usuario elige la plantilla o deja la predeterminada del proyecto. ARCONTE comprueba la disponibilidad de cada puesto y muestra el reparto con su relevo.
2. **Ajuste.** La persona revisa los participantes y sus modelos. Puede solicitar la propuesta opcional de la sección 4.4 o cancelar el plan y preparar otro.
3. **Permisos.** Se revisan el destino y las fuentes de cada envío. La autorización del reparto y los permisos de cada operación se comprueban por separado. La posibilidad de reutilizar una decisión depende del [alcance de la delegación](../../packages/contracts/src/delegation-view.ts).
4. **Confirmación.** Se conserva la asignación efectiva. Editar la plantilla después no altera las ejecuciones en curso.
5. **Trabajo.** Los frentes analizan en paralelo las fuentes autorizadas según las instrucciones y los límites de cada puesto.
6. **Revisión.** Si se configuraron supervisores, revisan los informes. La segunda opinión opcional queda separada del dictamen.
7. **Verificación y decisión.** Verifica el puesto de verificación y decide el usuario.

Un respaldo sirve para resolver un puesto al preparar el plan. Si cambia la disponibilidad durante el trabajo se vuelven a comprobar las capacidades y los permisos. El plan anterior no autoriza entregar las fuentes a un destinatario nuevo.

## 6. Seguridad y privacidad

### 6.1 Llaves

- Se guardan cifradas con `safeStorage` de Electron (DPAPI en Windows), en el directorio de datos de ARCONTE y fuera de cualquier proyecto.
- Si `safeStorage` no está disponible, ARCONTE no guarda la llave. Ofrece usarla solo durante la sesión, en memoria.
- La llave nunca llega al renderer. La interfaz solo recibe `hasKey` y la fecha de alta.
- Nunca aparece en prompts, registros, diagnósticos portables, respaldos de continuidad, exportaciones, eventos, `desktop-sync.json` de la Barra ni mensajes de error.
- Un respaldo restaurado en otro equipo trae las conexiones sin llave, y el usuario la vuelve a introducir.
- «Olvidar llave» la borra de inmediato. «Eliminar conexión» borra también sus modelos habilitados y deja inválidos los puestos que la usaban, con aviso en la plantilla.

### 6.2 Salida de red

- Solo el proceso principal hace las llamadas. El renderer no tiene acceso a la red del obrero.
- Las llamadas van únicamente al host de la conexión. Las redirecciones a otro origen se rechazan. Hay tope de tamaño de respuesta (2 MiB), tiempo límite por llamada y cancelación al detener la ejecución.
- Hay reintentos con espera exponencial y `Retry-After` ante 429, 500, 502, 503, 504 y tiempos agotados, con un máximo de 3. Después entra la cadena de respaldo del puesto, que define el usuario y no viene preconfigurada.

### 6.3 Contenido que sale

- Antes del primer envío a cada destino, la autorización lista los archivos y el host.
- Los archivos pasan por un filtro de contenido antes de salir. Un archivo con hallazgos se bloquea y se le muestra al usuario. El núcleo todavía no tiene ese filtro completo (sección 2), así que F2 unifica `SECRET_RULES` con las reglas de `containsPrivateData` de los puentes: correos, cabeceras `Basic` y `Bearer`, rutas personales y llaves de proveedores de API, empezando por `nvapi-`. El filtro bloquea, no sustituye. La misma tabla de reglas sirve a la puerta de distribución.
- Los `inputFiles` se validan con la misma política de rutas que los puentes: dentro de la raíz autorizada, sin enlaces simbólicos ni junctions, sin UNC y con un tamaño máximo por archivo y por encargo.

### 6.4 Salida no confiable

- La respuesta del obrero es dato, no instrucción. ARCONTE no ejecuta nada de lo que contenga.
- Cuando se muestra a un superior, va marcada como salida de obrero.
- Al aplicarla como archivo se quita la valla de código exterior si la hay, se escribe en una ruta validada y con el cerrojo de escritura del proyecto, y solo tras la autorización `file-write`.

### 6.5 Distribución

- La puerta `build/verify-dist-privacy.cjs` añade reglas para llaves de proveedores de API, empezando por `nvapi-`.
- Las pruebas construyen las llaves ficticias por concatenación, como ya hacen las reglas actuales, para que los escáneres no las confundan con secretos reales.
- Una prueba de distribución comprueba que el paquete no contiene archivos de llaves ni conexiones preconfiguradas.

## 7. Presupuesto y medición

- **Por puesto:** máximo de tokens de salida por llamada, máximo de llamadas por ejecución y máximo de llamadas simultáneas (4 por conexión de forma predeterminada).
- **Por ejecución:** un tope opcional de tokens de obreros. Al alcanzarlo, la ejecución se detiene a la espera del usuario.
- **Medición:** cada intento de equipo guarda su consumo. `TeamWorkstreamAttempt` gana `tokenUsage`, que se valida con `sanitizeTokenUsage` desde el campo `usage` de la respuesta del obrero o desde el registro del agente CLI. Los resúmenes de `agent-token-usage` separan los tokens de obreros de los de agentes. En el uso del proyecto se muestran «Tokens de obreros», «Tokens de agentes» y «Tokens de revisión de obreros», es decir, lo que gastó el superior al revisar. Si revisar cuesta más que redactar, la interfaz lo deja ver. No hay contador de «ahorro estimado».
- **Ajuste por modelo:** temperatura y límite de salida predeterminados para los modelos conocidos, que el usuario puede cambiar. Un modelo desconocido usa valores prudentes.

## 8. Contratos

Esbozo orientativo. Los nombres definitivos se fijan en F2.

```ts
// packages/contracts/src/api-workers.ts
export type ApiConnectionPreset = 'nvidia-nim' | 'openrouter' | 'openai-compatible' | 'local';

export interface ApiConnection {
  id: string;
  label: string;
  preset: ApiConnectionPreset;
  baseUrl: string;            // https://… o loopback
  host: string;               // único destino permitido
  dataLeavesDevice: boolean;  // false si es loopback
  hasKey: boolean;            // el renderer nunca ve la llave
  enabledModels: string[];
  createdAt: string;
  updatedAt: string;
}

export type MemberRef =
  | { kind: 'cli-agent'; agentId: Exclude<PolicyAgentId, 'forja'>; model: string; effort?: string }
  | { kind: 'api-worker'; connectionId: string; model: string };

export interface SeatBudget { maxOutputTokens: number; maxCalls: number; maxConcurrent: number }

export interface TeamSeat {
  id: string;
  member: MemberRef;
  fallback: MemberRef[];              // definido por el usuario; vacío por defecto
  access: 'read-only' | 'propose-write';
  budget: SeatBudget;
}

export interface TeamLevel { id: string; name: string; role: 'orchestration' | 'supervision' | 'workers'; seats: TeamSeat[] }

export interface TeamTemplate {
  schemaVersion: 1;
  id: string;
  name: string;
  builtin: boolean;                   // true solo para «Equipo base»
  levels: TeamLevel[];                // 1 orquestación, 0–2 supervisión, 1 de obreros (frentes)
  verifier: TeamSeat;                 // obligatorio; cli-agent con solo lectura verificada
  secondOpinion: TeamSeat | null;     // opcional; puede ser api-worker, no vinculante
  runTokenCap: number | null;
  revision: number;
}
```

Cambios en los contratos existentes:
- **`TeamExecutionRun`:** se añade `orchestrator: MemberRef`. `coordinator` se conserva como etiqueta compatible: el `agentId` de un `cli-agent` o `api:<connectionId>` para un obrero. Así las pruebas actuales y el renderer (`collaboration-panel.tsx:643`, que la Ola UI-4 está tocando) no cambian. `coordinatorHistory` se conserva, y cada entrada añade un `member` opcional. Se añaden `templateId` y `hierarchySnapshot`. `workstreams` pasa a ser una lista de 2 a 8 elementos (`[TeamWorkstream, TeamWorkstream, ...TeamWorkstream[]]`), porque el equipo compara al menos dos líneas independientes. Los topes de `parseTeamInput` (2 frentes, 3 permisos) suben a los de la plantilla. `MAX_SOURCE_FILES` sigue en 8 por encargo.
- **Estado persistido (decisión de implementación):** se conserva `version: 1` y la migración es aditiva, igual que las migraciones que `loadState` ya aplica en su lugar. Los campos nuevos (`orchestrator`, `templateId`, `hierarchySnapshot`, `worker`, `tokenUsage`) son opcionales. Una ejecución guardada sin ellos se abre como «Equipo base». El respaldo de continuidad sigue copiando `team-runs-v1.json` y añade `api-workers/connections-v1.json` (sin llaves) y `team-templates/templates-v1.json`. Se descartó el formato v2 del borrador: obligaba a cambiar la ruta del respaldo y a rechazar respaldos entre versiones, sin aportar seguridad.
- **Identidad del obrero en una ejecución (decisión de implementación):** la autorización del reparto sella cada frente por API en `TeamPermissionScope` con `destination` (host) y `accountKey`. Ese `accountKey` es un HMAC local de la conexión, el host y la huella de la llave, con un secreto cifrado propio.
  - Al lanzar y al reintentar, ARCONTE compara el sello con la conexión vigente. Si cambió la llave o el host, la autorización deja de valer y hay que autorizar de nuevo.
  - El obrero no recibe permisos `child-process` ni `file-read` del broker general: no abre procesos y solo ve las fuentes que ARCONTE le envía.
  - Los permisos reutilizables (`allow-session`, `allow-always`) para obreros fuera de una ejecución en equipo quedan para cuando exista ese uso.
- **`UserPreferencesV1`:** se añade `defaultTeamTemplateId`. La plantilla predeterminada por proyecto vive en el proyecto.

## 9. Puente MCP para los agentes (`workers-local`)

Los agentes que desarrollan ARCONTE ya usan obreros mediante `nvidia-nim-local`. La versión nativa reemplaza al prototipo, generalizada a cualquier conexión compatible con OpenAI:

- **Archivo:** `packages/mcp-bridges/src/workers-mcp-server.mjs`. Servidor `workers-local` con las herramientas `worker_status`, `worker_models`, `worker_ask` y `worker_batch`.
- **Estándar:** usa `createMcpStdioServer` y `startBridge` (ping sin flags, `--allow-project-data --project-root`, `read-only` por defecto) y `withCwdWriteLock` para `outputFile`. Los mensajes no incluyen rutas.
- **Rutas de archivo:** `policy.authorize` solo valida directorios. Para `inputFiles` y `outputFile`, el puente autoriza la carpeta contenedora con `policy.authorize` y después valida el nombre final:
  - Componente simple, sin `..` ni separadores.
  - Para leer: archivo regular, no enlace simbólico, `nlink` 1 y con tope de tamaño.
  - Para escribir: temporal exclusivo en la misma carpeta y renombrado dentro del cerrojo.
  
  `policy.outputFile()` no sirve aquí, porque crea temporales en el estado privado y no en el proyecto.
- **Filtro de privacidad:** `createMcpStdioServer` solo filtra argumentos y resultados, así que no ve el contenido de `inputFiles` que el handler lee. El puente lo filtra de forma explícita antes de enviarlo, para lo cual `containsPrivateData` se exporta desde `mcp-stdio.mjs`. Cuando no hay `outputFile`, el borrador vuelve como resultado y el filtro puede bloquear borradores legítimos que contengan un correo o una ruta. Ese bloqueo es deliberado (falla cerrado) y se documenta: para borradores se recomienda `outputFile`, que devuelve solo un recibo.
- **Tamaños:** la respuesta del proveedor tiene un tope de 2 MiB y el resultado MCP de 256 KiB. Un borrador mayor exige `outputFile`.
- **Configuración:** solo por variables de entorno, para no modificar `bridge-policy.mjs`: `ARCONTE_WORKER_BASE_URL`, `ARCONTE_WORKER_API_KEY_FILE` o `ARCONTE_WORKER_API_KEY`, y `ARCONTE_WORKER_PROFILES` para las cadenas de respaldo en JSON. **No hay ruta de llave ni modelos predeterminados.** Si falta la URL o la llave, el puente responde que no está configurado.
- **Escritura:** `outputFile` exige `--access read-write`. El bloqueo se comprueba dentro del handler, porque `projectServer` reconoce la escritura por `sandbox` o `mode`.
- **Distribución:** el puente vive en el repositorio y **no se incluye en el instalador** hasta que F3 esté integrada (ADR 0008).
- **Migración:** el registro actual de `nvidia-nim-local` en Antigravity, Claude Code y Codex se cambia por `workers-local`. Cada agente apunta a su propia llave mediante variables de entorno de su cliente MCP. Se avisa en el buzón.
- **Núcleo compartido:** la app implementa el mismo cliente en TypeScript en `packages/agents/src/api-worker/`. Ambas implementaciones pasan una batería común de casos contra un servidor HTTP falso.

## 10. Interfaz

Sigue los criterios de la Ola UI-2: controles nativos, `type` en todos los botones, regiones vivas y nada que dependa solo de arrastrar.

- **Configuración → Integraciones → Conexiones por API.** Alta desde plantilla, llave (campo de contraseña, nunca se vuelve a mostrar), prueba, descubrimiento y habilitación de modelos, destino de los datos («sale a `integrate.api.nvidia.com`» o «no sale del equipo»), olvidar llave y eliminar conexión.
- **Configuración → Equipo (nueva categoría).** Editor de plantillas como lista de niveles con sus puestos. Cada puesto se configura con selectores de miembro, modelo, respaldo, acceso y presupuesto. Una vista previa en texto describe el organigrama («Orquesta: … · Supervisa: … · Obreros: … · Verifica: …»). Las validaciones de la sección 3 se muestran junto al campo afectado.
- **Proyectos → ejecución en equipo.** Selector de plantilla, reparto propuesto con disponibilidad por puesto, ajustes de una sola ejecución y la autorización de destinos.
- **Uso del proyecto.** Los contadores de la sección 7.

## 11. Fases y zonas

| Fase | Zona | Contenido | Puede ir en paralelo con |
| --- | --- | --- | --- |
| F0 | `zona/equipos-obreros` | Esta especificación y el ADR 0008 | — |
| F1 | `zona/workers-mcp` | Puente `workers-local`, pruebas y documentación del paquete; migración de los registros | F2 |
| F2 | `zona/equipos-core` | Contratos, migración de ejecuciones, `api-workers` (llaves con `safeStorage`, salida de red, filtros), plantillas, servicio de ejecución con jerarquía variable, broker, medición | F1 |
| F3 | `zona/equipos-ui` | Conexiones por API, editor de Equipo, ejecución en proyecto, uso; especificaciones E2E | — (depende de F2) |
| F4 | integración | Inclusión en el instalador, reglas de la puerta de privacidad, `security:check`, E2E con interfaz, revisión independiente | — |

F1 y F2 no comparten archivos. Integra quien tenga el mando.

**Convivencia con la Ola UI-4.** Esa entrega modifica `SettingsWorkspace.tsx`, `collaboration-panel.tsx`, `renderer/main.tsx` y `deliverables-service.ts`, y las zonas de equipos no los tocan. F3 entrega sus vistas en archivos nuevos. Su conexión a Configuración y a Proyectos (unas pocas líneas en esos archivos) queda como último paso, **después de integrar la Ola UI-4** y sobre su resultado.

## 12. Criterios de aceptación

1. Una instalación limpia no incluye conexiones por API ni llaves. La [prueba de compatibilidad](../../tests/integration/api-workers.test.ts) reproduce el reparto de `d848182` con disponibilidad simulada, sin alterar la plantilla. Al preparar una ejecución real se exigen las capacidades y el aislamiento vigentes, incluso al recuperar un plan anterior. Si falta un verificador independiente o un puesto compatible se bloquea el lanzamiento. Una ejecución guardada sin los campos nuevos se reabre sin pérdida.
2. El usuario crea una plantilla con un `api-worker` como orquestador, un `cli-agent` como supervisor y dos obreros de conexiones distintas. La ejecución sella esa jerarquía y la respeta.
3. Si un obrero deja de responder tras errores 429 repetidos, la propuesta de relevo debe identificar al respaldo y registrar el cambio en `memberHistory`. Sin respaldo, se eleva el problema al superior. Antes de entregar datos a un destinatario nuevo se vuelven a comprobar el reparto, los permisos y la independencia del verificador.
4. Ningún obrero escribe en el proyecto sin una autorización `file-write` posterior. En `read-only`, `outputFile` se rechaza antes de llamar al proveedor.
5. La llave no aparece en el renderer, registros, diagnósticos, respaldos, `desktop-sync.json` ni en el paquete. Lo comprueban pruebas que buscan una llave centinela en todos esos destinos.
6. Una ruta que intenta salir de la raíz, un enlace simbólico, una junction o una ruta UNC en `inputFiles` se rechazan antes de cualquier llamada de red.
7. Una redirección a otro host y una URL `http://` que no sea loopback se rechazan.
8. Un archivo con un secreto detectado no sale del equipo.
9. La plantilla no admite como verificador al titular de un frente según el principio 5, ni más de 4 niveles, 4 puestos por nivel de supervisión u 8 frentes. Al resolver el plan se comprueban también los autores efectivos tras los relevos. Solo se admite un cliente de sesión en un frente o en la verificación si tiene la capacidad correspondiente de solo lectura.
10. La autorización sellada de un `api-worker` deja de valer al cambiar su llave o su host.
11. El uso del proyecto distingue tokens de obreros, de agentes y de revisión.
12. Compuertas: `npm run check`, `npm run test:integration`, `npm run build`. En F4 también `npm run security:check` sobre un paquete regenerado y E2E con interfaz autorizadas.

## 13. Decisiones

**Resueltas el 28 de noviembre de 2026.** Se aprobó la especificación aplicando las tres propuestas: puente `workers-local` con herramientas `worker_*`; verificación siempre por un `cli-agent` con solo lectura verificada, con el obrero solo como segunda opinión; y topes de 4 niveles, 4 puestos por nivel de supervisión y 8 frentes. Abajo queda el razonamiento original.

1. **Nombre del puente.** La propuesta es `workers-local` con herramientas `worker_*`. La alternativa es conservar `nvidia-nim-local` y `nvidia_*` solo para NVIDIA.
2. **Verificación por un obrero.** La propuesta es mantener la regla actual: verifica un `cli-agent` con solo lectura verificada, y un obrero solo puede dar una segunda opinión no vinculante. En la Ola UI-1, todos los P0 y P1 de los obreros resultaron falsos al contrastarlos con el código. En la UI-3 aportaron hallazgos reales, pero junto a un verificador con herramientas. La alternativa es permitir un obrero como verificador, con su dictamen marcado «revisión sin herramientas».
3. **Topes.** Se proponen 4 niveles, 4 puestos por nivel de supervisión y 8 obreros. Subirlos multiplica el costo y la latencia.

## 14. Estado de implementación · 28 de noviembre de 2026

| Pieza | Zona | Estado |
| --- | --- | --- |
| Puente `workers-local` (sección 9) | `zona/workers-mcp` | Implementado y probado. No se distribuye en el instalador. |
| Contratos, cliente HTTP, conexiones con `safeStorage`, filtro de salida, plantillas, regla de desplazamiento | `zona/equipos-core` | Implementado y probado. |
| Frentes por API en la ejecución en equipo: sello de destino y llave, filtro, tokens, verificador CLI | `zona/equipos-core` | Implementado y probado. |
| IPC `arconte:api-connections` y `arconte:team-templates` y preload | `zona/equipos-core` | Implementado. Falta la prueba E2E con interfaz. |
| Reglas `nvapi-` y `sk-or-v1-` en la puerta de distribución y en `SECRET_RULES` | `zona/equipos-core` | Implementado. |
| Vistas de Conexiones por API y Equipo | `zona/equipos-ui` | Conectadas: Configuración → Integraciones → Conexiones por API, y Configuración → Equipo. |

| F4 · Presupuestos por puesto y tope por ejecución (sección 7) | `zona/equipos-core` | Implementado y probado. |
| F4 · Revisión de supervisores (5.6), segunda opinión y orquestador por API que planifica (4.4) | `zona/equipos-core` | Implementado y probado. |
| Interfaz de F4 y contadores de uso en Proyectos → «Producción y calidad» → Colaboración | `zona/equipos-ui` | Implementado y probado sin Electron. Falta la prueba E2E. |

### 14.1 Decisiones de implementación de F4 · 28 de noviembre de 2026

- **Alcance.** Todo lo de F4 aplica solo a plantillas personalizadas. «Equipo base» y las ejecuciones guardadas sin los campos nuevos se comportan como antes.
- **Presupuestos.** Se aplican a los obreros por API. Los agentes CLI consumen la suscripción del usuario y no tienen tope de llamadas.
  - `maxOutputTokens` se envía en cada llamada. Sin presupuesto sellado se conservan los 8192 de F2.
  - `maxCalls` cuenta las llamadas que llegaron a salir del puesto en toda la ejecución, devoluciones incluidas. No cuenta la que impiden el filtro, el tope, el permiso o un sello cambiado. Una que salió y falló sí cuenta, con su consumo estimado.
  - `maxConcurrent` limita las llamadas simultáneas por conexión, con un máximo de 4.
  - Las llamadas de un supervisor se reservan en memoria antes de enviarse, así su presupuesto vale entre frentes revisados en paralelo.
- **Tope por ejecución.** Suma los tokens informados por el proveedor. Si el proveedor no los informa, ARCONTE los estima a 4 caracteres por token y lo marca como `estimated`.
  - Antes de enviar, cada llamada reserva su entrada estimada más su salida máxima. Así, las llamadas en paralelo no pueden pasar el tope entre todas. Al volver, la reserva se cambia por el consumo real.
  - Cada llamada pide como salida máxima lo que queda del tope, descontada su entrada.
  - Con menos de 256 tokens de margen no sale ninguna llamada. El intento queda fallido o bloqueado con `[team:token-cap-reached]`, y el usuario decide si reintenta con un agente CLI o cancela.
  - La segunda opinión acumula sus tokens entre verificaciones.
- **Revisión de supervisores.**
  - **Quién revisa.** Revisa el nivel inmediato superior a los frentes. El puesto se asigna por número de frente y se salta al autor (principio 5).
  - **Qué puede decidir.** El supervisor acepta, corrige o devuelve. Una devolución hace que el frente rehaga su informe, hasta 2 veces.
  - **Escalada.** Los niveles superiores solo entran cuando el nivel inmediato escala, es decir, cuando devuelve sin que queden devoluciones o llamadas del frente. En ese caso revisa un puesto por cada nivel superior. Si nadie lo resuelve, la decisión pasa al usuario: el intento queda fallido con `[team:review-escalated]`.
  - **Si la revisión falla.** Un dictamen inválido, un supervisor caído o sin llamadas no bloquean ni escalan. El informe pasa sin cambios al verificador, que sigue siendo vinculante.
  - **Correcciones.** Un supervisor que también es el verificador no puede corregir, porque luego verificaría su propio texto. El informe corregido conserva el original en `workerOutput`.
- **Segunda opinión.** Corre en paralelo con la verificación y ve el mismo contexto. Nunca cambia veredictos ni estado. Se omite si coincide con el autor de un frente o con el verificador.
  - El dictamen del verificador se guarda sin esperarla, y ella se adjunta después a esa misma revisión.
  - Si cambió su llave o su host, al verificar se renueva su sello. `needsTeamReviewApproval` pide entonces autorizar de nuevo.
- **Orquestador por API.**
  - **Método.** `planWithOrchestrator` es un método nuevo del equipo. Se llama después de proponer y antes de confirmar. Corre como trabajo activo: cancelar la ejecución lo aborta, y el cierre de la aplicación lo espera.
  - **Autorización.** Antes de enviar nada, pide su propia autorización: `orchestratorPlanScope`, con el host, la huella de la llave y las fuentes seleccionadas.
  - **Qué recibe.** El orquestador recibe el objetivo, los criterios y el contenido de las fuentes seleccionadas. No recibe el índice completo del proyecto, porque el plan solo puede asignar esas fuentes.
  - **Validación.** Un plan inválido se corrige hasta 2 veces. Uno válido cambia solo títulos, encargos, resultado esperado y fuentes de cada frente. El usuario lo revisa y autoriza al confirmar, como cualquier reparto.
- **Permisos.** `teamPermissionScopes` añade a los supervisores (`review:<puesto>`) y a la segunda opinión (`second-opinion`) entre los frentes y el verificador, con todas las fuentes del reparto. `parseTeamInput` admite hasta 18 alcances.
- **Plantillas.** La lista histórica de identificadores se conserva para leer los documentos anteriores. La capacidad de cada puesto se determina según la sección 1.

**Interfaz conectada (28 de noviembre de 2026):**
- **Selector de plantilla** al proponer. Sin elección se usa la predeterminada.
- **Orquestador por API:** su autorización, con destino y fuentes, y el botón que le pide el reparto. Mientras planifica, «Cancelar equipo» sigue disponible y no se puede lanzar. Muestra su resultado y sus llamadas frente al presupuesto.
- **Frentes:** revisiones numeradas en orden, informe original cuando el supervisor corrigió, llamadas y tokens. El destino dice «no salen del equipo» en conexiones locales.
- **Segunda opinión** en el informe, marcada como no vinculante.
- **Contadores del proyecto y de cada ejecución:**
  - «Tokens de obreros», «Tokens de agentes» y «Tokens de revisión de obreros». Un contador sin registros dice «sin registrar». Los agentes CLI hoy no informan tokens.
  - La revisión de obreros solo cuenta lo que se revisó a obreros por API. La interfaz avisa si revisar costó más que redactar.
  - El tope de la ejecución se muestra con el mismo cómputo del servicio (`workerTokensUsed`).

- **Endurecimiento de obreros (1 de diciembre de 2026):**
  - Limpieza automática de bloques `<think>...</think>` (y bloques abiertos por truncamiento) en `api-worker-client.ts`, `team-hierarchy.ts` y `workers-local`, más detección explícita cuando un modelo agota tokens en `reasoning_content` sin emitir respuesta final.
  - **Ajuste por modelo de temperatura y salida predeterminadas (sección 7):** `resolveWorkerModelDefaults(model, taskKind)` aplica temperaturas conservadoras según familia y rol (`0.1` en revisión/orquestación, `0.15`–`0.2` en frentes/segunda opinión) y reporta truncamiento (`finish_reason=length`).
  - **Reglas anti-alucinación en prompts:** `WORKER_SYSTEM`, `reviewPrompt`, `SECOND_OPINION_PROMPT` y los modos de `workers-local` (`code`, `test`, `refactor`, `second-opinion`, `docs`) prohíben afirmar o reportar P0/P1 sobre símbolos ausentes en las fuentes entregadas y separan lo verificable de lo no verificable sin contexto externo.

**Pendiente, fuera de esta entrega:**
- **Orquestador CLI que planifica.** El reparto de un orquestador CLI sigue siendo el determinista de ARCONTE.

## 15. Pendientes de producto al 16 de diciembre de 2026

- Ampliar los roles disponibles según las capacidades comprobadas de cada adaptador. Antigravity con Gemini sigue siendo prioritario. Antes de permitir un turno autónomo de texto, demostrar que el cliente limita el acceso al contenido autorizado y comprobar cancelación, revocación y auditoría. Hasta entonces se conserva el uso supervisado.
- Conservar la elección de puestos y modelos al reabrir plantillas. Probar distintas combinaciones, incluido el uso de un cliente en varios frentes con un verificador independiente y el rechazo de un plan sin verificador compatible.
- Mantener el ensayo de tres sesiones en paralelo como caso específico de interoperabilidad. Documentar por separado resultados simulados y reales. Una plantilla con tres marcas no es una condición de uso de ARCONTE.
