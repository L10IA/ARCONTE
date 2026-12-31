# 2. Crear y organizar un proyecto

Para empezar a trabajar con una carpeta basta con abrir el **chat**, pulsar **Añadir un proyecto** en el selector de proyecto y confirmar la carpeta y el nombre. En **Ordenar proyectos** puedes ocultar varios a la vez, recuperarlos, renombrarlos y fijar los que más usas. Ocultar no borra nada. Puedes dejar la organización para más adelante.

## Encontrar tu proyecto

En **Proyectos**, pulsa **Buscar proyectos**. Busca por nombre o carpeta. Si aparecen dos proyectos llamados Tienda, comprueba la ruta antes de elegir. Marca **Favorito** para tenerlo a mano. También puedes filtrar por **Recientes**, **Favoritos** o **Por organización**.

Abre **Actividad de los agentes** para revisar los trabajos y las acciones que necesitan tu decisión. Si un encargo está pendiente, **Revisar encargo en el chat** te lleva a sus propuestas.

## Agrupar proyectos

Pulsa **Organizar proyectos** o entra en **Organización** desde el menú. Abre la ficha de Tienda, elige **Crear organización**, escribe «Estudio Ámbar» y pulsa **Guardar elemento**. Comprueba que la vista previa indique que Estudio Ámbar incluirá Tienda y confirma con **Relacionar elemento**. Podrás ir de una ficha a la otra. Los archivos seguirán en su carpeta.

## Qué puedes organizar hoy

En **Organización**, pulsa **Ver un ejemplo con los cinco tipos** para conocer las opciones sin crear registros.

- Una **organización** agrupa proyectos. Un proyecto puede pertenecer a varias organizaciones.
- **Producto:** agrupa uno o varios proyectos relacionados.
- **Proyecto:** representa una iniciativa o entrega y puede contener repositorios y espacios de trabajo.
- **Repositorio:** apunta a una carpeta local con ruta absoluta o a una dirección HTTPS sin credenciales incrustadas.
- **Espacio de trabajo:** registra una copia o carpeta de trabajo concreta vinculada a un proyecto o repositorio.

## Crear, buscar y relacionar elementos

1. Pulsa **Nuevo elemento**, elige el tipo y escribe el nombre. Si es un repositorio o espacio de trabajo, puedes indicar su ubicación. Pulsa **Guardar elemento**.
2. **Filtrar y buscar:** usa los filtros por tipo o el cuadro de búsqueda para localizar rápidamente cualquier elemento. Activa la casilla para mostrar elementos archivados cuando necesites recuperar alguno.
3. Para añadir un proyecto a una organización o a un producto, selecciona el grupo. Elige el proyecto en **Añadir elemento relacionado** y pulsa **Relacionar elemento**. En el detalle de un proyecto puedes vincular sus repositorios y espacios de trabajo.
4. **Control de conflictos al editar:** si un registro cambió desde que lo abriste, ARCONTE protege tu borrador y te avisa para actualizar la lista antes de sobrescribir.
5. **Tareas vinculadas y salto directo:** en el detalle puedes consultar las tareas asociadas al contexto y sus descendientes, registrar referencias rápidas o abrir directamente el proyecto en **Proyectos con agente**.
6. **Archivar y restaurar:** puedes archivar elementos que ya no estén activos sin perder su historial ni sus relaciones, y restaurarlos antes de volver a editarlos.

## Quitar un proyecto

1. En **Proyectos con agente**, elige el proyecto, pulsa **Quitar proyecto** y confirma.
2. ARCONTE deja de mostrarlo y lo archiva en **Organización**. Su carpeta y sus archivos se quedan en tu equipo. Si tiene trabajo en curso o en cola, espera a que termine o cancélalo antes.
3. La migración automática no vuelve a añadirlo, ni tampoco las carpetas que contiene. Para recuperarlo con sus conversaciones, pulsa **Nuevo proyecto** y elige la misma carpeta.

## Alcance actual y funciones parciales o pendientes

De acuerdo con la [Trazabilidad de requisitos](../plans/requirements-traceability.md):

- **Catálogo organizacional:** las altas, relaciones compartidas, archivo, restauración y reapertura funcionan hoy sobre almacenamiento SQLite local.
- **Planificación ampliada de tareas (`E3-2`, parcial):** aunque SQLite recupera ejecuciones y evita eventos duplicados, las tareas aún no integran de forma completa campos de criterios de aceptación, prioridad, responsable y dependencias entre sí.
- **Piloto con tres proyectos reales autorizados (`MVP C1` / `E2-8`, parcial):** la validación automatizada actual utiliza carpetas e historiales sintéticos; resta documentar la corrida de calificación sobre tres proyectos reales autorizados.

---

Volver al [Índice del manual](README.md) · Consultar [Trazabilidad de requisitos](../plans/requirements-traceability.md)
