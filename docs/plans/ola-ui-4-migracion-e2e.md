# Ola UI-4 · lo que las pruebas E2E deben migrar en la Ola 5

**28 de noviembre de 2026, Claude Code.** Retomé la Ola UI-4 que dejó Antigravity sin confirmar y la terminé en `zona/ui-studios-forja`.

La Ola UI-4 cambia de lugar varias vistas:
- Cinco estudios salen de FORJA y pasan a **Proyectos → «Producción y calidad»**.
- Los paneles de gobierno pasan a **Configuración**.
- Algunos textos cambian por la limpieza editorial.

El plan maestro deja la migración de las E2E a la **Ola 5**, con una pasada visual previamente autorizada. Esta lista fue su punto de partida.

## Estado · Ola 5 ejecutada el 28 de noviembre de 2026 (Claude Code)

La pasada con Electron y Playwright se ejecutó tras obtener autorización explícita del propietario del proyecto.

- **Pasada base sobre `005978e`:** 14 aprobadas, 8 fallidas y 2 omitidas. Las 8 fallas eran rutas o textos de esta lista.
- **Migración:** las 6 suites de abajo usan `tests/e2e/helpers/routes.ts`, con `openSettings`, `openProjectProduction` y `openForgeTab`.
- **Suites nuevas:**
  - `settings-and-accessibility`: las 7 categorías, Conexiones por API sin llaves, «Equipo», salto al contenido y la vista a 640 px.
  - `screen-control-encuadre`.
  - `project-records-search`: Ctrl+K, filtros y menú con teclado.
  - `forge-responsive-and-denial`.

  Las de Encuadre y búsqueda usan `helpers/seed.ts`.
- **Regresión de la UI-4 corregida:** «Demostraciones observadas» y «Eficiencia» del panel de perfiles solo se mostraban en la antigua pestaña completa de FORJA. Ahora aparecen en Configuración → Modelos y suscripciones (`profiles-security-panel.tsx`).
- **Diferencias con la lista:**
  - El contenido inicial de un entregable nuevo es `# Entregable\n- Línea inicial\n`. La prueba de Ola 2 cambia una sola línea para conservar `+1 / -1`.
  - La comparación en paralelo se queda en FORJA. Instanciar, ejecutar e impactar se hacen en producción.

## Rutas nuevas

| Antes | Ahora |
| --- | --- |
| FORJA → `tab-deliverables` | Proyectos → proyecto → `project-nav-production` → `project-prod-tab-deliverables` |
| FORJA → `tab-workflows` (revisión de diseño, instanciar flujos, ejecuciones, impacto) | Proyectos → `project-nav-production` → `project-prod-tab-workflows` |
| FORJA → `tab-workflows` (plantillas y comparación en paralelo) | Sigue en FORJA → `tab-workflows`, con `wfstudio-project-select` |
| FORJA → `tab-qa-queue` | FORJA → `tab-visual-studio` (cola global). Por proyecto: `project-prod-tab-qa` |
| FORJA → `tab-collaboration` | Proyectos → `project-nav-production` → `project-prod-tab-collaboration` |
| FORJA → `forge-tab-policy`, `forge-tab-continuity`, `tab-arcontehub`, `tab-power`, `tab-profiles-security`, `tab-diagnostics-portable` | Configuración (`nav-settings`) en su categoría |
| FORJA → «Capacidad externa» y «Prueba de paquete en VirtualBox» visibles al entrar | FORJA → `tab-forge-external` |

En «Producción y calidad» el proyecto llega fijado. El selector se sustituye por texto con el sufijo `-fixed`: `deliverables-project-select-fixed`, `egm-project-select-fixed`, `wfstudio-project-select-fixed`, `qa-project-select-fixed`, `handoff-project-select-fixed` y `team-project-select-fixed`. Ahí ya no se puede hacer `selectOption`.

## Cambios por archivo

### `tests/e2e/forge-and-memory.spec.ts`
- **M3 permisos (≈200):**
  - `forge-tab-policy` y `forge-tab-continuity` (≈240, 248, 274, 281 y 295) pasan a Configuración, en Privacidad y seguridad y en Datos y respaldos.
- **E8 (≈307):**
  - `tab-arcontehub` y `tab-power` (≈334 y 373) pasan a Configuración. Energía solo aparece con `labSimulatorsEnabled`.
- **Ola 2 (≈406):**
  - **Entregables:** `tab-deliverables` (≈487) se abre por la ruta nueva. «Proyecto-Ola2» (≈489) se busca en `deliverables-project-select-fixed`.
  - **Ruta por defecto (≈492):** ahora es `docs/entregable-local.md`.
  - **Restaurar:** `deliverables-restore-1` (≈503-505) pide confirmación; hay que pulsar después `deliverables-restore-confirm-1`.
  - **Perfiles:** `tab-profiles-security` (≈508) pasa a Configuración.
- **Flujos (≈460-463):**
  - Instanciar y la lista de ejecuciones pasan a producción.
  - El título por defecto cambia de «Flujo multi-agente E7» a «Flujo multiagente de proyecto».
- **Ola 3 (≈542):**
  - **Cola:** `tab-qa-queue` (≈630) pasa a `tab-visual-studio`. `qa-project-select` (≈632) sigue en la cola global.
  - **Restaurar:** `rp-restore-*` (≈697-698) abre un diálogo; hay que pulsar después `rp-confirm-restore`.
  - **Diagnóstico:** `tab-diagnostics-portable` (≈702) pasa a Configuración.
  - **Coherencia:** el campo de texto `#qa-coh-spec` se sustituye por filas. Los valores por defecto son los mismos dos archivos, así que «Inconsistente» y `broken-markdown-link` (≈658-660) no cambian.

### `tests/e2e/v1-features.spec.ts`
- **Configuración:** `tab-profiles-security` (≈55) y `forge-tab-policy` (≈64) pasan ahí.
- **Entregables:**
  - **Ruta:** `tab-deliverables` (≈84 y 249) se abre por la ruta nueva. `selectOption(project.id)` (≈85) se quita, porque el proyecto ya viene fijado.
  - **Ruta por defecto (≈87 y 119):** ahora es `docs/entregable-local.md`.
  - **Estado de las fuentes:** «estado in-sync» pasa a «estado: sin cambios» y «estado changed» a «estado: cambió» (≈91, 95 y 251). El resumen «cambios: N · tareas creadas: N» no cambia.
  - **Resultado de la métrica:** «Tiempo de respuesta p95 (met)» pasa a «Tiempo de respuesta p95 · Cumplido» (≈105 y 252).
- **Colaboración:**
  - **Ruta:** `tab-collaboration` (≈136 y 255) pasa a `project-prod-tab-collaboration`.
  - **Git (≈153):** «Git sin cambios: desconocido» pasa a «sin verificar».
  - **Cancelar (≈265-266):** `team-cancel-*` abre un diálogo; hay que pulsar después `team-cancel-confirm-submit`. El texto «cancelación=confirmed» pasa a «cancelación confirmed».
  - **Bandeja entre proyectos:** ya no existe. Decisiones y relevos se ven por proyecto, y la prueba debe abrir el proyecto que corresponda.

### `tests/e2e/egm-workflow.spec.ts`
- **Ruta:** la tarjeta de revisión de diseño está en `project-prod-tab-workflows`. `egm-project-select` pasa a `egm-project-select-fixed`.
- **Textos:**
  - «Permisos EGM» pasa a «Permisos de ejecución» (≈94 y 165).
  - «Configuración EGM del proyecto guardada.» pasa a «Configuración de revisión del proyecto guardada.» (≈143 y 183).
  - «Reintento EGM…» pasa a «Reintento completado…» (≈168).
  - «Gestionado desde tarjeta EGM» pasa a «Gestionado desde tarjeta de revisión» (≈111).
- **Entregables:** `tab-deliverables` (≈128, 134 y 199) se abre por la ruta nueva. Hay que abrir el proyecto correcto, porque la prueba espera 3 archivos de revisión.
- **Permisos:** autorizar la revisión exige que el proyecto tenga carpeta registrada. Antes se concedía sin `pathScope`.

### `tests/e2e/visual-studio-and-codex-model.spec.ts`
- **Anotación desactualizada (≈173):** «Desactualizada (stale)» pasa a «Desactualizada».
- **Cambio de pestaña (≈196):** `tab-power` no existe en FORJA; se usa otra pestaña, por ejemplo `tab-workflows`, y se vuelve.
- **Sin cambios:** la auditoría (`vs-audit-*`, `vs-wcag-preview`, `vs-audit-results`, `needs-fixes`, «Aprobada (pass)») y `vs-reopen-*` siguen como estaban.
- **Opciones de proyecto:** ya no muestran el identificador (`{nombre}` en vez de `{nombre} ({id})`). La prueba busca el nombre, así que no cambia.

### `tests/e2e/forge-external.spec.ts` y `tests/e2e/forja-e34-integrado.spec.ts`
- Después de `nav-forge`, pulsar `tab-forge-external`. Afecta a forge-external hacia la línea 25 y a forja-e34-integrado entre 107 y 153.
- El botón dice ahora «Autorizar en Configuración».
- El permiso de procesos se muestra con su estado: `forge-req-permission` dice «concedido», «falta autorizarlo» o «sin consultar».

### Suites nuevas de la Ola 5 (plan maestro)
`settings-and-accessibility`, `screen-control-encuadre`, `project-records-search` y `forge-responsive-and-denial` (FORJA a 640 px y denegación de permisos).

## Lo que la Ola UI-4 deja pendiente a propósito
- **Estados internos sin traducir.** Las E2E comprueban literalmente estos códigos: `pending`, `incomplete`, `satisfied`, `open`, `resolved`, `awaiting-*`, `[team-report]`, `draft` o `dispatched`. Traducirlos va junto con la migración de esas pruebas.
- **Encabezados.** Embebidos en «Producción y calidad», los paneles bajan a `h3`, pero sus secciones siguen en `h3` y no en `h4`.
- **Plantillas en FORJA.** El modo FORJA crea plantillas, pero no las lista: se eligen al instanciar, en producción.
- **Foco al entrar en FORJA.** Sigue yendo al título en cada activación.
- **Código muerto.** `GovernancePanel` (`governance-panel.tsx`) ya no lo usa ninguna vista.
- **Montaje solo con la vista visible.**
  - Ocurre con los flujos y la cola de FORJA y con los cuatro paneles de «Producción y calidad». Así nunca coinciden en el DOM dos paneles con los mismos identificadores.
  - El costo: lo escrito y no guardado en esos paneles se pierde al cambiar de vista principal. Al cambiar de pestaña dentro de FORJA ya ocurría antes.
  - «Capacidades externas» sigue montada para no perder una prueba o activación en curso.
