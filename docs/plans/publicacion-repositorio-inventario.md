# Inventario para decidir la publicación del repositorio

**X-11 · Inventario base del 24 de noviembre de 2026 (actualizado al 15 de diciembre de 2026).** Ámbito revisado: los 37 Markdown históricos de planes, revisiones y checkpoints visuales, más los expedientes incorporados rumbo a la versión 1.0. Los documentos históricos con identificadores internos de sesión, máquina o laboratorio se retienen fuera de la copia pública mediante `build/public-release-manifest.json`.

## Retener antes de publicar

Cada archivo retenido contiene al menos un identificador interno de cuenta, sesión de agente, máquina virtual, instantánea de laboratorio o remoto privado. Sus rutas se listan en texto plano sin copiar esos valores ni generar enlaces rotos hacia la copia retenida:

| Archivo retenido | Motivo de retención |
| --- | --- |
| `CHECKPOINT-VISUAL-2026-11-12.md` | Identifica metadatos del repositorio privado previo. |
| `docs/plans/auditoria-seguridad-distribucion-2026-11-24.md` | UUID de sesiones y variantes usadas durante el endurecimiento de privacidad. |
| `docs/plans/auditoria-tripartita-2026-11-23.md` | Datos locales de suscripción y diagnósticos previos. |
| `docs/plans/auditoria-tripartita-ola4-2026-11-23.md` | Identificadores de sesión de revisión técnica. |
| `docs/plans/checkpoint-2026-11-12.md`, `checkpoint-cierre-2026-11-12.md`, `checkpoint-cuota-30-2026-11-12.md`, `checkpoint-r5-2026-11-12.md` | Cronología de equipo local y metadatos de trabajo previo. |
| `docs/plans/checkpoint-e1-final-2026-11-13.md`, `checkpoint-e1-y-hoja-de-ruta-2026-11-12.md`, `checkpoint-global-pausa-2026-11-13.md`, `checkpoint-pausa-2026-11-17.md` | Identificadores de máquina virtual, instantáneas y coordinaciones internas. |
| `docs/plans/checkpoint-r10-2026-11-13.md`, `checkpoint-r11-2026-11-13.md`, `checkpoint-r12-0.1.10-2026-11-17.md`, `checkpoint-r12-2026-11-17.md` | Instantáneas e identificadores de clones de prueba previos. |
| `docs/plans/comprobacion-proyecto-2026-11-17.md`, `diagnostico-proyecto-arconte-2026-11-24.md`, `auditoria-cobertura-requisitos-2026-11-24.md`, `diagnostico-auditoria-ruta-1.0-2026-11-24.md`, `plan-de-trabajo-1.0-completa-2026-11-24.md` | Expedientes y planes maestros con detalle operativo interno. |
| `docs/plans/e1-*.md` (`e1-data-removal.md`, `e1-installation-checklist.md`, `e1-r9-validation.md`, `e1-r10-validation.md`, `e1-r11-*.md`, `e1-resume.md`, `e1-update-rollback.md`, `e1-visual-*.md`, `e1-windows-validation.md`) | Bitácoras históricas de laboratorio VM y validación previa. |
| `docs/plans/entrega-ux-0.1.11-2026-11-17.md`, `integracion-identidad-2026-11-12.md`, `m1-actualizacion-0.1.12-vm-2026-11-17.md`, `m1-organizacion-2026-11-17.md`, `post-e1-argon-y-pulido-2026-11-13.md` | Registros internos de entrega, rutas locales y capturas de desarrollo. |
| `docs/reviews/2026-11-17-ux-orchestrator.md`, `docs/reviews/2026-11-17-ux-release-review.md` | Identificadores de sesión y localizadores locales de revisión. |

## Estado de los documentos públicos y saneados (`X-11`)

| Archivo o grupo | Estado para publicación | Nota técnica |
| --- | --- | --- |
| `LICENSE`, `README.md`, `SECURITY.md`, `THIRD-PARTY-NOTICES.md`, [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md) | **Públicos obligatorios** | Base legal MIT + MPL-2.0 ([ADR 0007](../adr/0007-licencia-publica.md)), divulgación de seguridad y estrategia propuesta para solicitar firma con SignPath Foundation ([ADR 0013](../adr/0013-recta-final-fase8-firma-signpath-y-github.md)). |
| [DISENO.md](../../DISENO.md), [ola-ui-4-migracion-e2e.md](ola-ui-4-migracion-e2e.md), [ISOLATION.md](../../tests/forge/ISOLATION.md), [ADR 0003](../adr/0003-worktrees-por-zona.md), [ADR 0008](../adr/0008-obreros-por-api-del-usuario.md), [ADR 0009](../adr/0009-forja-al-rojo-vivo-y-compuerta-seguridad.md), [ADR 0010](../adr/0010-lienzo-estudio-creativo-independiente.md), [ADR 0013](../adr/0013-recta-final-fase8-firma-signpath-y-github.md), [equipos-personalizables.md](../specs/equipos-personalizables.md), [forja-sugerencias-y-alerta-roja.md](../specs/forja-sugerencias-y-alerta-roja.md), [lienzo-estudio-creativo.md](../specs/lienzo-estudio-creativo.md) y este inventario | **Saneados para la revisión previa** | Retirados enlaces a expedientes retenidos, UUID de coordinación y referencias personales/de laboratorio conservando íntegro el contenido técnico. |
| [docs/adr/0010-concurrencia-stores-json-single-instance.md](../adr/0010-concurrencia-stores-json-single-instance.md), [docs/plans/entrega-forja-e6-2-2026-12-01.md](entrega-forja-e6-2-2026-12-01.md), [docs/specs/capability-matrix.md](../specs/capability-matrix.md) | **Públicos** | Solo citan rutas genéricas `%LOCALAPPDATA%\ARCONTE\...` como referencia técnica. |
| `build/public-release-manifest.json`, `build/public-release-check.mjs`, `tests/integration/public-release-check.test.mjs` | Retener antes de publicar | Manifiesto, validador y prueba de clasificación de publicación. |
| `docs/plans/requirements-traceability.md` y 21 archivos de `tests/installer/` | Pendientes de redacción final (`X-11`) | Preparar copias saneadas fuera del árbol privado, conservando los controles de laboratorio. La calificación vigente de 1.0.0 se realiza en el PC. |

Los documentos recientes ([perf-baseline-x8.md](perf-baseline-x8.md), [ola-ui-4-migracion-e2e.md](ola-ui-4-migracion-e2e.md), [entrega-forja-e6-2-2026-12-01.md](entrega-forja-e6-2-2026-12-01.md), [prueba-en-vivo-puentes-aislados-2026-12-04.md](../reviews/prueba-en-vivo-puentes-aislados-2026-12-04.md), ADR 0007–0014 y el manual completo en `docs/manual/`) quedan validados sin fugas personales ni enlaces rotos mediante `build/public-release-check.mjs`.

## Estado de publicación

El repositorio permanece privado. El [ADR 0013](../adr/0013-recta-final-fase8-firma-signpath-y-github.md) describe la estrategia propuesta. El 15 de diciembre se eligió preparar la solicitud a SignPath Foundation. La firma de Windows depende de la elegibilidad y admisión del proyecto. Las atestaciones de módulos FORJA no firman el instalador.

Antes de presentar una copia para aprobación, verificar los archivos y enlaces con la lista externa de identificadores, revisar secretos y metadatos del historial que se vaya a compartir y contrastar el inventario con el manifiesto. La publicación requiere una decisión expresa de la persona responsable del proyecto.
