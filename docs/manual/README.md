# Manual de ARCONTE Desktop · 9 recorridos de uso

Este manual reúne los nueve recorridos de uso cotidiano en **ARCONTE Desktop** (§1.2 y §11) sin requerir el uso de terminal. Cada guía distingue con transparencia qué puede ejecutarse hoy desde la interfaz gráfica y qué funciones permanecen parciales o pendientes según la [trazabilidad de requisitos](../plans/requirements-traceability.md).

## Índice de recorridos

| # | Recorrido | Estado práctico en la interfaz | Referencia técnica |
| --- | --- | --- | --- |
| 1 | [Instalar y abrir ARCONTE por primera vez](01-instalar-y-primer-arranque.md) | **Parcial.** Instalador por usuario, conservación de datos, guía de 6 pasos, sesiones, Aspecto, Barra ARCONTE y tareas locales. | [onboarding.spec.ts](../../tests/e2e/onboarding.spec.ts) |
| 2 | [Crear y organizar un proyecto](02-organizar-proyectos.md) | **Operativo en catálogo.** Organizaciones, productos, proyectos, repositorios, espacios, relaciones compatibles, archivo y restauración en SQLite. | [organization.spec.ts](../../tests/e2e/organization.spec.ts) |
| 3 | [Importar historiales y retomar una conversación](03-memoria-e-historiales.md) | **Parcial.** Selección de fuentes, importación incremental de solo lectura, búsqueda con citas, decisiones y reasignación manual. | [context-memory.test.ts](../../tests/integration/context-memory.test.ts) |
| 4 | [Encargar trabajo, revisar permisos y retomar una tarea](04-encargos-permisos-y-tareas.md) | **Parcial.** Chat directo con selección de cliente y modelo, permisos, recuperación de hilos y Chat lateral con SHA-256. | [acp-ux.spec.ts](../../tests/e2e/acp-ux.spec.ts) |
| 5 | [Abrir un resultado, editarlo y volver a una versión anterior](05-editar-y-versionar-entregables.md) | **Operativo para texto, Markdown, JSON y YAML.** Editor de proyecto, instantáneas, deriva, restauración, Encuadre y registro de artefactos. | [workflow-studio-and-deliverables.test.ts](../../tests/integration/workflow-studio-and-deliverables.test.ts) |
| 6 | [Revisar una entrega y resolver un fallo de QA](06-revisar-y-resolver-qa.md) | **Parcial.** Plan de QA, bloqueo por criterio obligatorio omitido, evidencia, desacuerdos, bandeja de colaboración y puntos por tarea. | [qa-factory-and-queue.test.ts](../../tests/integration/qa-factory-and-queue.test.ts) |
| 7 | [Adaptar una herramienta externa con FORJA](07-capacidades-en-forja.md) | **Parcial.** Ficha de adaptación, revisión con un agente, pruebas en aislamiento y activación de capacidades compatibles. Incluye PDF e imágenes. | [forge-and-memory.spec.ts](../../tests/e2e/forge-and-memory.spec.ts) |
| 8 | [Crear un prototipo en LIENZO y revisar entregas coordinadas](08-flujos-y-entregas-coordinadas.md) | **Parcial.** Plantillas DAG y EGM con avance manual, mapa de impacto, LIENZO/Estudio visual y coherencia SHA-256 entre repositorios. | [egm-workflow.spec.ts](../../tests/e2e/egm-workflow.spec.ts) |
| 9 | [Vigilar el trabajo, recibir un aviso y armar o cancelar el apagado](09-vigilar-avisos-y-apagado.md) | **Parcial.** Configuración, respaldos cifrados, paquete de soporte, vigilancia bajo demanda, bandeja y apagado con drenaje en ventana/bandeja. | [arconte-hub-and-power.test.ts](../../tests/integration/arconte-hub-and-power.test.ts) |

Guía complementaria · [Crear y probar un plugin de texto](10-plugins-de-texto.md).

## Ayuda contextual dentro de la aplicación

Abre **Ayuda** en la barra superior para consultar los pasos y atajos de la vista activa. Usa **Consultar otra sección** para cambiar de tema o despliega **Consultar las 9 guías rápidas** para leer sus resúmenes. Pulsa **Cerrar** o la tecla **Escape** para volver al trabajo.
