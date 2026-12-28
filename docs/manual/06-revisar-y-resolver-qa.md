# 6. Revisar una entrega y resolver un fallo de QA

Este recorrido describe cómo gestionar planes de calidad, registrar evidencia verificable, resolver desacuerdos entre posturas y aprobar versiones exactas desde la interfaz gráfica de ARCONTE Desktop.

## Localizar entregables y comprobar archivos

1. En **Proyectos → Producción y calidad**, despliega **Activos del proyecto**. Busca entregables o maquetas por nombre o estado. Usa **Actualizar resumen** si cambiaste un documento.
2. En **Calidad y restauración → Archivos registrados** puedes buscar las copias por nombre, tipo o huella SHA-256. El inventario se limita a lo registrado. Para añadir una copia, escribe la ruta relativa al proyecto, elige el tipo y pulsa **Registrar archivo**.
3. **Verificar integridad** compara la copia con su huella. Antes de eliminar un registro, comprueba el proyecto y el nombre. Se conserva el archivo original. Si ningún otro registro usa la copia, se elimina.
4. Para revisar archivos de varios proyectos ve a **FORJA → Estudio visual y cola global → Archivos registrados**. La limpieza de copias sin registro aparece solo al seleccionar **Todos los proyectos y sin proyecto**. Afecta a todos los proyectos y es irreversible. Puedes cancelar en el cuadro de confirmación.

## Plan de QA y criterios obligatorios

Dentro de **Proyectos**, abre **Producción y calidad** y selecciona la pestaña **Calidad y restauración**:

1. **Crear o revisar el plan de QA:** define el objetivo de verificación y añade los criterios de aceptación con su método de comprobación.
2. **Registrar evidencia por criterio:** selecciona el plan y el criterio, indica el identificador de ejecución, la instantánea, el resultado (`aprobada`, `fallida`, `bloqueada`, `omitida`, `inestable` o `no concluyente`), la comprobación realizada y un extracto verificable del resultado.
3. **Bloqueo automático por omisión (`MVP C10`):** si una prueba o criterio obligatorio queda marcado como omitido, ARCONTE bloquea la aceptación del plan hasta que exista una ejecución aprobada.

## Desacuerdos, bandeja de colaboración y puntos de restauración

- **Registrar y resolver desacuerdos:** cuando dos agentes o revisores sostienen afirmaciones opuestas sobre un entregable, registra ambas posturas y resuelve el desacuerdo indicando la corrida verificada y la evidencia que lo respalda.
- **Bandeja de colaboración (`Colaboración y decisiones`):** abre la evidencia archivada, verifica que no exista deriva ni pérdida de bytes respecto a la versión esperada (`F2`) y sella únicamente la versión exacta revisada.
- **Puntos de restauración por tarea:** crea puntos locales de respaldo antes de aplicar cambios importantes y restaura archivos locales comparando sus huellas cuando necesites volver atrás.
- **Evaluación y cola de trabajo:** en la misma vista puedes consultar conjuntos de evaluación separados del desarrollo, rúbricas versionadas (`E5-5`) y la cola de trabajo priorizada.

## Alcance actual y funciones parciales o pendientes

De acuerdo con la [Trazabilidad de requisitos](../plans/requirements-traceability.md):

- **Runner automático de planes QA (`E5-1`, parcial):** actualmente los resultados y extractos de evidencia se registran desde la ejecución o el flujo de revisión; falta un corredor automático integrado que produzca las corridas directamente desde el plan y valide su vigencia.
- **Sesión QA con especialistas y reproducción automática (`E5-2`, sin implementar):** no existe todavía una sesión QA automatizada que reproduzca un fallo con revisores especialistas.
- **Reparación y reejecución automática con límite de ciclos (`E5-3`, sin implementar):** falta enlazar automáticamente un fallo con una tarea de reparación, reejecución de afectados y límite de dos ciclos.
- **Perfiles de laboratorio (`E5-4`, parcial) y evaluaciones con modelos reales (`E5-5` / `E5-6`, probadas con dobles):** las comprobaciones estáticas de contraste y accesibilidad existen en Diseño, pero resta acreditar los ocho perfiles completos y ejecutar comparativas en vivo con cuentas activas.

---

Volver al [Índice del manual](README.md) · Consultar [Trazabilidad de requisitos](../plans/requirements-traceability.md)
