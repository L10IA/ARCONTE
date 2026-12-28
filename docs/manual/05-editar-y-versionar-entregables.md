# 5. Abrir un resultado, editarlo y volver a una versión anterior

Este recorrido muestra cómo editar entregables de texto, inspeccionar diferencias, restaurar versiones previas y revisar archivos de forma protegida en **Encuadre**.

## Editor de proyecto y gestión de entregables

Dentro de **Proyectos**, abre la sección **Producción y calidad** del proyecto activo:

1. **Editor de proyecto:**
   - Abre archivos de texto plano, Markdown, JSON o YAML dentro de la carpeta del proyecto.
   - Busca texto, valida la sintaxis de JSON y YAML antes de guardar y revisa el diff frente a la versión en disco.
   - Cada guardado conserva historial y detecta si el archivo cambió externamente antes de sobrescribir.
2. **Entregables:**
   - Crea instantáneas versionadas de tus entregables de texto y consulta su procedencia.
   - Si el archivo sufrió cambios externos (deriva), ARCONTE te alerta antes de sellar o aceptar la entrega.
   - Puedes restaurar una versión anterior en cualquier momento sin perder el rastro de versiones previas.
   - Cuando corresponda, registra el identificador y resultado en la métrica asociada (`F4`), el cual se conserva al reabrir.
3. **Registro común de artefactos (`E4-9`):** desde **Calidad y restauración** puedes consultar e indexar artefactos grandes por su huella **SHA-256** para referenciarlos sin duplicarlos.

## Revisar un documento en Encuadre

Desde los resultados de una tarea en **Proyectos**, puedes abrir un archivo de texto en **Encuadre**:

- La superficie protegida se muestra con un **marco naranja** en modo solo lectura para evitar ediciones accidentales mientras revisas.
- Si una lectura o control guiado está activo, pulsa la tecla `Escape`, usa el botón **Tomar control** o haz clic fuera de la superficie guiada para pausarlo y retomar el control inmediato.

## Alcance actual y funciones parciales o pendientes

De acuerdo con la [Trazabilidad de requisitos](../plans/requirements-traceability.md):

- **Visor nativo de PDF (`E4-3`, sin implementar):** actualmente FORJA opera sobre páginas PDF (componer, extraer y reordenar), pero falta un visor dedicado con búsqueda y anotaciones.
- **Terminal mediada (`E4-5`, sin implementar) y ejecución de código por runtime (`E4-7`, sin implementar):** todavía no hay terminal integrada con supervisión de procesos ni ejecución mediada desde el editor.
- **Documentos de Office (`E4-8`, sin implementar):** faltan adaptadores para abrir, modificar y guardar documentos Office con fidelidad declarada.
- **Previsualización HTML aislada completa (`E4-4`, parcial) y control de otras aplicaciones de escritorio en Encuadre (`E4-6`, parcial):** las anotaciones visuales por hash existen en Estudio Visual y Encuadre controla su propia superficie protegida, pero faltan el navegador aislado completo con prueba de denegación y adaptadores para aplicaciones externas.

---

Volver al [Índice del manual](README.md) · Consultar [Trazabilidad de requisitos](../plans/requirements-traceability.md)
