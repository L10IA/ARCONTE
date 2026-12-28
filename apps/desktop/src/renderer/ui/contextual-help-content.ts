export type ContextualHelpViewKind =
  | 'home'
  | 'chat'
  | 'tasks'
  | 'task'
  | 'projects'
  | 'organization'
  | 'lienzo'
  | 'forge'
  | 'preferences';

export interface ManualGuideRef {
  readonly id: string;
  readonly filename: string;
  readonly relativePath: string;
  readonly title: string;
  readonly summary: string;
}

export interface ContextualHelpSection {
  readonly view: ContextualHelpViewKind;
  readonly title: string;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly shortcuts: readonly { readonly keys: string; readonly action: string }[];
  readonly limitations: string;
  readonly guideIds: readonly string[];
}

export const MANUAL_GUIDES: readonly ManualGuideRef[] = [
  {
    id: '01',
    filename: '01-instalar-y-primer-arranque.md',
    relativePath: 'docs/manual/01-instalar-y-primer-arranque.md',
    title: '1. Instalar y abrir ARCONTE por primera vez',
    summary: 'En Inicio, recorre los 6 pasos o elige uno. Si cierras la guía, puedes volver desde Primeros pasos.',
  },
  {
    id: '02',
    filename: '02-organizar-proyectos.md',
    relativePath: 'docs/manual/02-organizar-proyectos.md',
    title: '2. Crear y organizar un proyecto',
    summary: 'Registra la carpeta en Proyectos. En Organización, vincúlala con el producto y los repositorios que le corresponden.',
  },
  {
    id: '03',
    filename: '03-memoria-e-historiales.md',
    relativePath: 'docs/manual/03-memoria-e-historiales.md',
    title: '3. Importar historiales y retomar una conversación',
    summary: 'Importa el historial, busca una frase conocida y revisa la cita. Si está en otro proyecto, corrige la asociación en Organización.',
  },
  {
    id: '04',
    filename: '04-encargos-permisos-y-tareas.md',
    relativePath: 'docs/manual/04-encargos-permisos-y-tareas.md',
    title: '4. Encargar trabajo, revisar permisos y retomar una tarea',
    summary: 'Antes de enviar, confirma la carpeta, el agente y el modelo. Revisa cada solicitud de permiso y rechaza las acciones que no reconozcas.',
  },
  {
    id: '05',
    filename: '05-editar-y-versionar-entregables.md',
    relativePath: 'docs/manual/05-editar-y-versionar-entregables.md',
    title: '5. Abrir un resultado, editarlo y volver a una versión anterior',
    summary: 'En Producción y calidad, abre Entregables. Compara la versión actual con la anterior antes de restaurar un archivo.',
  },
  {
    id: '06',
    filename: '06-revisar-y-resolver-qa.md',
    relativePath: 'docs/manual/06-revisar-y-resolver-qa.md',
    title: '6. Revisar una entrega y resolver un fallo de QA',
    summary: 'Abre la revisión de calidad, consulta la evidencia del fallo y vuelve a ejecutar las comprobaciones pendientes antes de aprobar.',
  },
  {
    id: '07',
    filename: '07-capacidades-en-forja.md',
    relativePath: 'docs/manual/07-capacidades-en-forja.md',
    title: '7. Adaptar una herramienta externa con FORJA',
    summary: 'Documenta el origen, la licencia y el resultado esperado. Revisa tu paquete, prueba CSV a JSON en este equipo o activa CRC-32 desde el catálogo tras comprobarlo.',
  },
  {
    id: '08',
    filename: '08-flujos-y-entregas-coordinadas.md',
    relativePath: 'docs/manual/08-flujos-y-entregas-coordinadas.md',
    title: '8. Ejecutar un flujo y revisar la entrega coordinada',
    summary: 'En Producción y calidad, elige una plantilla de flujo. Revisa sus etapas y quién recibe los archivos antes de iniciarla.',
  },
  {
    id: '09',
    filename: '09-vigilar-avisos-y-apagado.md',
    relativePath: 'docs/manual/09-vigilar-avisos-y-apagado.md',
    title: '9. Vigilar el trabajo, recibir un aviso y armar o cancelar el apagado',
    summary: 'Guarda el trabajo de todas las aplicaciones antes de programar el apagado. Para cancelarlo, vuelve a Integraciones.',
  },
] as const;

export const CONTEXTUAL_HELP_SECTIONS: Record<ContextualHelpViewKind, ContextualHelpSection> = {
  home: {
    view: 'home',
    title: 'Inicio · Tu espacio de trabajo',
    summary: 'Elige un agente para tu proyecto o configura un equipo según la tarea. También puedes anotar pendientes privados.',
    steps: [
      'Explora los 6 pasos de «Cómo funciona ARCONTE». Si ya cerraste la guía, vuelve a abrirla en «Primeros pasos».',
      'En el primer paso, elige «Practicar una delegación» para ensayar una lectura y reconocer un cambio fuera del encargo. La práctica es local.',
      'Usa «Mapa de funciones» para encontrar una acción y abrir su sección desde Inicio.',
      'En «Entorno», pulsa «Comprobar sesión» para buscar perfiles locales.',
      'En «Proyectos», elige una carpeta y un agente. Puedes volver a Inicio sin perder el paso de la guía.',
    ],
    shortcuts: [
      { keys: 'Ctrl + K', action: 'Buscar en el proyecto activo' },
      { keys: 'Ctrl + Shift + A', action: 'Traer ARCONTE al frente (Windows)' },
    ],
    limitations:
      'Encontrar un perfil no garantiza acceso. Si el agente pide iniciar sesión, hazlo en su cliente antes de volver a conectar.',
    guideIds: ['01', '04', '09'],
  },
  chat: {
    view: 'chat',
    title: 'Chat directo · Conversar con un modelo',
    summary: 'En Directo conversas con un modelo. En equipo, varios agentes trabajan a la vez en tu proyecto y su trabajo se une solo. También puedes delegar con Tarea individual, @Menciones o Automático.',
    steps: [
      'Empieza sin proyecto con Codex o Claude Code. Revisa el texto y el contexto reciente antes de autorizar cada envío.',
      'Elige un proyecto o escribe «Crea un proyecto llamado Atlas». Para adjuntar un texto, pulsa el signo más. Pregunta «¿De qué trata el proyecto?» para elegir una fuente.',
      'Para usar Gemini, selecciona «Gemini · Antigravity» y revisa el permiso de conexión al proyecto. Elige un modelo del catálogo de tu sesión y comprueba que coincida con el confirmado.',
      'Escribe el mensaje y pulsa «Enviar». Revisa la solicitud de permiso si aparece.',
      'Para continuar en Codex, marca «Guardar hilo en Codex» antes del primer mensaje. Claude Code conserva los hilos compatibles.',
      'En Historial, busca por texto o agrupa tus chats por proyecto. Marca tus favoritos. Usa «Mover chat» para cambiar de proyecto sin trasladar archivos ni permisos. El próximo envío empieza con contexto nuevo.',
      'En equipo reúne hasta ocho agentes en una conversación. Cada uno trabaja en su propia copia y lo que termina se une a tu carpeta. Escribe a todos o usa @ para dirigirte a uno. Puedes detener, deshacer o quitar el trabajo de cada uno por separado.',
      'En Tarea individual eliges un agente. En @Menciones escribe primero el contexto común y luego cada tarea. Por ejemplo, «Revisa el formulario. @Codex corrige el título. @Claude prepara una prueba».',
      'En Automático el coordinador propone un reparto. Revisa y edita los encargos antes de iniciarlos. Se procesan de dos en dos y puedes seguirlos en Actividad.',
      'Incluye en Fuentes los archivos que quieras modificar. Comprueba el destinatario, el modelo y el texto en cada envío. Cada escritura y cada comprobación piden un permiso aparte.',
      'Puedes validar JSON, comprobar sintaxis y ejecutar una prueba de JavaScript autónoma de confianza con Node.js 25 o posterior. Cancelar detiene el trabajo pendiente y conserva los cambios ya guardados.',
    ],
    shortcuts: [{ keys: 'Enter', action: 'Enviar el mensaje o preparar el encargo' }, { keys: 'Ctrl + Enter', action: 'Insertar un salto de línea' }],
    limitations: 'Las consultas independientes conservan un registro local. OpenCode, Kimi y DeepSeek reciben una pregunta por turno. Gemini usa la sesión de Antigravity. Su historial se comparte con Proyectos. Gemini CLI es un cliente distinto.',
    guideIds: ['04', '02'],
  },
  tasks: {
    view: 'tasks',
    title: 'Tareas locales',
    summary: 'Aquí guardas pendientes en este equipo.',
    steps: [
      'Escribe un título y pulsa «Guardar tarea».',
      'Busca por una parte del título.',
      'Abre una tarea para completarla, cambiarle el nombre o eliminarla.',
    ],
    shortcuts: [{ keys: 'Ctrl + K', action: 'Ir a Proyectos y buscar' }],
    limitations:
      'Las tareas de un agente se consultan en Proyectos y Organización.',
    guideIds: ['01', '02'],
  },
  task: {
    view: 'task',
    title: 'Detalle de tarea local',
    summary: 'Cambia el estado o el título de tu pendiente.',
    steps: [
      'Marca la tarea como completada cuando termines. Puedes reabrirla después.',
      'Usa «Renombrar» para cambiar el título sin alterar la fecha de creación.',
      'Si eliges «Eliminar», revisa el título antes de confirmar.',
    ],
    shortcuts: [{ keys: 'Escape', action: 'Cerrar el diálogo de confirmación o este panel' }],
    limitations:
      'Eliminar una tarea local es permanente. Cancela si quieres conservarla.',
    guideIds: ['01', '04'],
  },
  projects: {
    view: 'projects',
    title: 'Proyectos con agente',
    summary: 'Elige el agente y el modelo según el encargo. En Equipos puedes repartir lecturas en paralelo y verificar los resultados en el mismo proyecto.',
    steps: [
      'En «Buscar proyectos», filtra por carpeta, favoritos, proyectos recientes u organización. Marca «Favorito» para guardar el acceso en este equipo.',
      'Selecciona el proyecto o registra una carpeta con «Guardar proyecto». Comprueba el agente y el modelo.',
      'Con Antigravity, pulsa «Conectar agente». En «Modelo y configuración», elige un modelo disponible. La primera instrucción enviada crea la tarea.',
      'Usa «Delegar en el chat» para asignar una tarea. Escribe, por ejemplo, «@Codex revisa el texto @Claude prepara pruebas». Comprueba el reparto antes de enviarlo.',
      'Abre «Actividad de los agentes» para ver el estado de los encargos y las acciones pendientes. Abre la conversación para revisar cada propuesta.',
      'Antes de autorizar, revisa las rutas y compara los cambios si están disponibles. Rechaza la solicitud si el alcance no coincide.',
      'En «Producción y calidad», abre los entregables, compara versiones y consulta las pruebas.',
    ],
    shortcuts: [
      { keys: 'Enter', action: 'Enviar la instrucción cuando el agente admite el atajo' },
      { keys: 'Ctrl + Enter', action: 'Insertar un salto de línea' },
      { keys: 'Ctrl + K', action: 'Buscar en el proyecto activo' },
      { keys: 'Escape', action: 'Pausar o retomar el control en Encuadre' },
    ],
    limitations:
      'Los permisos disponibles dependen del agente. Un permiso recordado puede volver a aplicarse. Para limitarlo a esta solicitud, elige autorizar una sola vez cuando esté disponible.',
    guideIds: ['04', '05', '06', '08'],
  },
  organization: {
    view: 'organization',
    title: 'Organización y memoria de contexto',
    summary: 'Relaciona proyectos, carpetas e historiales para retomar una conversación.',
    steps: [
      'Empieza con «Crear proyecto». Para agruparlo por cliente, elige «Crear organización» desde la ficha y confirma con «Relacionar elemento».',
      'Sigue el nombre de un vínculo para pasar de una ficha a otra. «Memoria e importación» te lleva a los historiales.',
      'En Inicio, abre «Trae tu trabajo» para importar historiales. Comprueba las carpetas sugeridas antes de guardar la selección. Los originales se conservan.',
      'Busca un acuerdo, comprueba la cita y corrige el proyecto asociado si hace falta.',
    ],
    shortcuts: [{ keys: 'Ctrl + K', action: 'Abrir Proyectos y buscar' }],
    limitations:
      'La asociación se aplica a la conversación completa. Comprueba la carpeta antes de continuar.',
    guideIds: ['02', '03'],
  },
  lienzo: {
    view: 'lienzo',
    title: 'LIENZO · Estudio creativo',
    summary: 'Diseña pantallas a mano, conéctalas y pruébalas. Tus agentes pueden trabajar en el mismo diseño a la vez que tú.',
    steps: [
      'Elige un proyecto. El estudio recupera el último diseño que dejaste en él o abre un ejemplo. Pulsa «Nuevo» para empezar en blanco.',
      'En «Insertar», elige una pieza y muévela en el lienzo. Con la pieza seleccionada, ajusta sus datos en el panel de propiedades.',
      'Para conectar dos pantallas, selecciona un botón y elige su destino. Pulsa «Probar» para recorrerlas.',
      'Pulsa «Trabajar en equipo» para pedir cambios a uno o varios agentes mientras sigues diseñando. Cada uno aparece con su nombre en las piezas que toca.',
      '«Deshacer», en el estudio, recorre solo tus cambios. Para retirar el trabajo de un agente, usa «Deshacer» en su mensaje.',
      'Abre «Proyecto» para guardar versiones. Usa «Exportar» o «Entregar» para llevarte el resultado.',
      'Las maquetas, los prototipos y los videos de la versión anterior siguen en «LIENZO 1.0», arriba a la derecha.',
    ],
    shortcuts: [
      { keys: 'Ctrl + Z', action: 'Deshacer tu último cambio en el diseño' },
      { keys: 'F1', action: 'Abrir la guía de la parte del estudio que estás usando' },
      { keys: 'Escape', action: 'Cerrar el menú o la ventana abierta, o este panel de ayuda' },
    ],
    limitations:
      'Al trabajar en equipo, cada agente envía el diseño a su proveedor y usa la cuota de tu cuenta. Los conectores de LIENZO 1.0 pueden enviar archivos y texto a terceros y generar cargos. Comprueba el destino y la cuenta antes de confirmar.',
    guideIds: ['08', '05'],
  },
  forge: {
    view: 'forge',
    title: 'FORJA · Taller de capacidades',
    summary: 'Prepara la adaptación de herramientas externas para usarlas en local. También puedes utilizar las capacidades incluidas.',
    steps: [
      'Abre «¿Qué quieres hacer?» para elegir entre herramientas, imágenes, PDF y flujos. Puedes retomar los borradores del proyecto.',
      'Practica con la guía de FORJA desde Ayuda. El ejemplo no instala ni ejecuta herramientas.',
      'En «Adaptar una herramienta», documenta el origen, la licencia y el resultado esperado.',
      'Abre «Chat de FORJA» para pedir cambios en la ficha. Revisa las diferencias y decide si aplicarlas.',
      'Comprueba la ficha. En «Probar paquete», revisa un JSON v1 o crea el ejemplo CSV a JSON. Para probar y activar CRC-32, abre «Revisar catálogo».',
    ],
    shortcuts: [{ keys: 'Escape', action: 'Cerrar este panel de ayuda' }],
    limitations:
      'La prueba local usa adaptadores integrados para CSV a JSON 1.0.0 y CRC-32 1.2.0. Requiere la huella exacta, firma y permisos. Puedes preparar otros paquetes para revisión.',
    guideIds: ['07', '08', '06'],
  },
  preferences: {
    view: 'preferences',
    title: 'Configuración',
    summary: 'Ajusta la lectura, los permisos, las conexiones y las copias de seguridad.',
    steps: [
      'En «Buscar ajustes», escribe el objetivo, por ejemplo «respaldo». Elige un resultado para ir al control. Escape limpia la búsqueda.',
      'Usa «Modelos y suscripciones» para elegir el cliente inicial. Revisa su alcance en «Privacidad y seguridad».',
      'En «Datos y respaldos», crea una copia y comprueba que pueda recuperarse. Revisa los diagnósticos antes de compartirlos.',
      'En «Integraciones», administra conexiones, Puente local y «Apagado automático con drenaje». En «Equipo», comprueba qué recibe cada participante.',
    ],
    shortcuts: [
      { keys: 'Ctrl + Shift + A', action: 'Traer ARCONTE al frente (Windows)' },
      { keys: 'Ctrl + Alt + Espacio', action: 'Abrir la búsqueda de la Barra (por defecto)' },
      { keys: 'Ctrl + Alt + V', action: 'Abrir historial del portapapeles en Barra ARCONTE' },
    ],
    limitations:
      'El apagado automático fuerza el cierre de las demás aplicaciones. Guarda tu trabajo antes de activarlo. La validación física del apagado sigue pendiente.',
    guideIds: ['09', '01'],
  },
};

export function getContextualHelpForView(view: ContextualHelpViewKind): ContextualHelpSection {
  return CONTEXTUAL_HELP_SECTIONS[view] ?? CONTEXTUAL_HELP_SECTIONS.home;
}

export function getGuidesForSection(section: ContextualHelpSection): readonly ManualGuideRef[] {
  const byId = new Map(MANUAL_GUIDES.map(guide => [guide.id, guide] as const));
  return section.guideIds
    .map(id => byId.get(id))
    .filter((guide): guide is ManualGuideRef => Boolean(guide));
}
