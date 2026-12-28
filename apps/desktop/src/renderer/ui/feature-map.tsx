import { useId, useRef, useState } from 'react';
import { products } from './product-catalog.ts';
import type { ContextualHelpViewKind } from './contextual-help-content.ts';

export type Destination = Exclude<ContextualHelpViewKind, 'task' | 'home'>;
export type GuideNavigation = (destination: Destination, category?: 'integrations' | 'team' | 'backups-data', section?: 'api' | 'hub') => void;
const labels: Record<Destination, string> = {
  chat: 'Chat directo', tasks: 'Tareas', projects: 'Proyectos', organization: 'Organización',
  preferences: 'Configuración', lienzo: 'LIENZO', forge: 'FORJA',
};

type Topic = { route: Parameters<GuideNavigation>; title: string; body: string };

// Only local, curated instructions. Searching here never inspects a project or contacts a provider.
const topics: Topic[] = [
  { route: ['projects'], title: 'Delegar una nueva tarea', body: 'Elige una carpeta y un agente. Describe el resultado y los límites. Envía la instrucción y revisa la actividad de esa conversación. Para anotar un pendiente privado, usa Tareas.' },
  { route: ['chat'], title: 'Conversar con un modelo', body: 'Empieza sin carpeta o elige un proyecto. Escribe «Crea un proyecto llamado Atlas» o usa @ para delegar. En Historial puedes buscar una conversación y volver a abrirla.' },
  { route: ['chat'], title: 'Trabajar con varios agentes en un mismo chat', body: 'Elige un proyecto y pulsa «En equipo». Añade a quienes participan y describe el resultado. Cada agente trabaja en su propia copia y lo que termina se une solo a tu carpeta. Puedes escribir a uno, detenerlo o deshacer su trabajo mientras los demás siguen.' },
  { route: ['chat'], title: 'Elegir Gemini con Antigravity', body: 'Inicia sesión en Antigravity. En el selector de cliente elige «Gemini · Antigravity» y autoriza la conexión al proyecto. Elige una variante disponible y comprueba el modelo confirmado. Gemini CLI es independiente.' },
  { route: ['chat'], title: 'Usar Codex, Claude Code o DeepSeek', body: 'Elige un cliente con sesión iniciada. La continuidad depende del cliente y del hilo. DeepSeek usa la sesión de OpenCode y recibe una consulta independiente en cada turno.' },
  { route: ['projects'], title: 'Guardar una nota en el Chat lateral', body: 'Con un proyecto registrado, abre Entorno y selecciona Chat lateral. Fija un fragmento y anota una idea sin enviarla a un agente. Puedes convertir esa nota en una tarea.' },
  { route: ['projects'], title: 'Seguir la actividad y revisar permisos', body: 'Abre la conversación del agente. Si espera una decisión, compara la acción y la ruta con el encargo. Rechaza los cambios inesperados. Un permiso recordado puede aplicarse en otra ocasión.' },
  { route: ['projects'], title: 'Trabajar con varios agentes en paralelo', body: 'En Equipos puedes repartir lecturas independientes y después verificar el resultado. Para un encargo directo, espera a que se libere el proyecto. «Actividad de los agentes» muestra la última tarea de los clientes de esa lista.' },
  { route: ['tasks'], title: 'Anotar un pendiente local', body: 'Escribe un título y pulsa «Guardar tarea». Abre el pendiente para cambiar su nombre, completarlo o reabrirlo. Guardarlo no envía instrucciones a ningún agente.' },
  { route: ['projects'], title: 'Encontrar un proyecto y marcarlo como favorito', body: 'Busca por nombre o carpeta. Usa Favorito para guardar un acceso rápido y filtra por organización para ver sus proyectos vinculados.' },
  { route: ['projects'], title: 'Seguir la actividad de los agentes', body: 'Abre Actividad de los agentes. Revisa los encargos del chat, las propuestas pendientes y la última tarea de cada cliente mostrado. Elige una conversación para retomarla.' },
  { route: ['organization'], title: 'Agrupar proyectos por cliente o producto', body: 'Abre la ficha del proyecto. Elige una organización o un producto, revisa los dos nombres y usa Relacionar elemento. El proyecto puede pertenecer a varios grupos.' },
  { route: ['organization'], title: 'Entender de dónde salen las carpetas', body: 'Al importar historiales pueden aparecer carpetas que usaste en otras sesiones. Compara las rutas antes de registrarlas como proyectos. Revisa los vínculos de cada conversación en Organización.' },
  { route: ['organization'], title: 'Buscar acuerdos y recuperar contexto', body: 'En la memoria de historiales, busca una frase y abre su cita. Si pertenece a otro proyecto, corrige el vínculo de la conversación completa antes de usarlo.' },
  { route: ['organization'], title: 'Sincronizar historiales locales', body: 'En Memoria de contexto, «Actualización periódica» lee los archivos elegidos cada minuto. Para una sola actualización, usa «Importar historiales locales».' },
  { route: ['projects'], title: 'Abrir archivos y revisar entregas', body: 'En la tarea, abre un archivo en Encuadre. Para comparar versiones y pruebas, consulta los entregables en Producción y calidad.' },
  { route: ['projects'], title: 'Coordinar un flujo y comprobar su calidad', body: 'En Producción y calidad, elige una plantilla. Revisa las etapas y los archivos compartidos. Si falla una comprobación de calidad, abre su evidencia antes de aprobar.' },
  { route: ['lienzo'], title: 'Pasar de maqueta a prototipo', body: 'Abre LIENZO 1.0. En Maqueta, selecciona un marco. En Prototipo, revisa el kit de marca y elige «Crear prototipo». Revisa los cambios y prueba la navegación en Vista previa.' },
  { route: ['forge'], title: 'Adaptar una herramienta externa en local', body: 'Prepara la ficha con el origen y la licencia. Puedes pedir ajustes en el chat. La ejecución local está limitada a los adaptadores integrados de CSV a JSON y CRC-32 con versiones, firmas y permisos válidos.' },
  ...products.flatMap(product => product.lessons.map(({title, body}): Topic => ({route: [product.id], title, body}))),
  { route: ['preferences', 'team'], title: 'Configurar el equipo de agentes', body: 'Duplica «Equipo base» y asigna los puestos según la tarea y las capacidades de cada agente. Reserva la verificación para alguien que no haya investigado. Guardar la plantilla no inicia encargos.' },
  { route: ['preferences', 'integrations', 'api'], title: 'Conectar modelos por API', body: 'En Integraciones, abre Conexiones por API. Usa una clave de tu proveedor compatible y revisa sus cargos. Para un cliente con sesión iniciada puedes empezar directamente en Chat directo.' },
  { route: ['preferences'], title: 'Elegir cliente inicial y revisar suscripciones', body: 'En Modelos y suscripciones, elige el cliente inicial. Antes de enviar una consulta, verifica qué cuenta, modelo y servicio utilizarás.' },
  { route: ['preferences'], title: 'Revisar la privacidad y los permisos', body: 'En Privacidad y seguridad, revisa los permisos recordados y el alcance de cada autorización.' },
  { route: ['preferences'], title: 'Ajustar lectura, contraste y movimiento', body: 'En Apariencia y accesibilidad, elige el tamaño de lectura y el contraste. Ajusta las animaciones y los anuncios según tus necesidades.' },
  { route: ['preferences'], title: 'Importar skills y plugins', body: 'En Skills y plugins, revisa el origen de la extensión, sus instrucciones y el destino antes de importarla.' },
  { route: ['preferences', 'backups-data'], title: 'Exportar datos o recuperar un respaldo', body: 'En Datos y respaldos, revisa qué se incluirá antes de exportar. Si vas a restaurar una copia, confirma qué datos locales se reemplazarán.' },
  { route: ['preferences', 'integrations', 'hub'], title: 'Pasar un borrador desde la Barra', body: 'Activa Puente local en Integraciones si instalaste la Barra ARCONTE. Comprueba proyecto y agente antes de enviar el borrador.' },
  { route: ['preferences'], title: 'Consultar atajos y avisos', body: 'En Barra ARCONTE y atajos, consulta las combinaciones de teclado. Si instalaste la Barra, revisa las notificaciones en la campana.' },
  { route: ['preferences', 'integrations'], title: 'Programar o cancelar el apagado', body: 'En Integraciones, abre Apagado automático con drenaje. Guarda antes el trabajo de todas las aplicaciones. El apagado puede forzar su cierre.' },
];

function normalize(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function FeatureMap({ onSelect, helpOnly = false }: { onSelect: GuideNavigation; helpOnly?: boolean }) {
  const [query, setQuery] = useState('');
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const words = normalize(query.trim()).split(/\s+/);
  const results = topics.filter(({ title, body, route }) => {
    const item = normalize([title, labels[route[0]], body].join(' '));
    return words.every(word => item.includes(word));
  });

  const action = ({route, title, body}: Topic) => <li key={route[0] + title}>
    <details>
      <summary>{title}{query.trim() && <> <span className={route[0] === 'forge' ? 'guide-forge' : route[0] === 'lienzo' ? 'guide-lienzo' : ''}>{labels[route[0]]}</span></>}</summary>
      <p>{body}</p>
      <button className="button" type="button" onClick={() => onSelect(...route)}>
        {helpOnly ? 'Ver ayuda de ' : 'Abrir '}{labels[route[0]]}
      </button>
    </details>
  </li>;

  return <div className="feature-map">
    <label htmlFor={id}>Buscar una función</label>
    <div className="feature-query">
      <input id={id} ref={input} type="text" role="searchbox" maxLength={100} value={query} autoComplete="off"
        placeholder="Gemini, equipo, exportar…" onChange={event => setQuery(event.target.value)} />
      {query && <button className="button" type="button" onClick={() => { setQuery(''); input.current?.focus(); }}>Limpiar</button>}
    </div>
    <p className="meta" role="status">{!results.length ? 'Sin resultados. Prueba una palabra como «permisos» o «proyecto».'
      : results.length === 1 ? '1 tema disponible' : results.length + ' temas disponibles'}</p>
    <ul>
      {query.trim() ? results.map(action) : Object.entries(labels).map(([area, name]) => {
        const group = topics.filter(({route}) => route[0] === area);
        return <li key={area}>
          <details className="feature-group">
            <summary className={area === 'forge' ? 'guide-forge' : area === 'lienzo' ? 'guide-lienzo' : ''}>
              {name} <span>{group.length === 1 ? '1 tema' : group.length + ' temas'}</span>
            </summary>
            <ul>{group.map(action)}</ul>
          </details>
        </li>;
      })}
    </ul>
  </div>;
}
