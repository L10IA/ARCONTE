# ADR 0015 · Unión automática del trabajo de varios agentes

**Estado** — Propuesta (21 de diciembre de 2026). Pendiente de revisión independiente al integrar.

## Contexto

Varios agentes de clientes distintos deben trabajar a la vez sobre la misma carpeta y su trabajo debe unirse sin que la persona intervenga. Si escriben en la misma carpeta, se pisan y nadie sabe quién hizo qué. Los turnos duran minutos, así que tampoco sirve que esperen por turnos.

## Decisión

1. **Una copia por agente y un Git privado por conversación**, en la carpeta de datos de ARCONTE. El Git privado guarda estados de la carpeta y de las copias, y hace las fusiones. Del `.git` de la persona solo se leen sus exclusiones, y no se escribe nada.
2. **ARCONTE escribe en la carpeta de la persona archivo a archivo**, con comprobación previa del contenido, escritura atómica y vuelta atrás. No usa `git checkout` sobre ella.
3. **La copia del agente es también el lugar donde se comprueba la unión.** Ahorra una copia más y conserva las dependencias que el agente haya instalado.
4. **Las dependencias se dan como archivos propios.** Con un acceso directo a la carpeta real, un `npm ci` del agente borraría las de la persona. Con enlaces duros, escribir sobre un archivo lo cambiaría también en la carpeta de la persona, y Claude Code edita su copia sin preguntar. Tampoco se comparten solo los archivos grandes: suelen ser programas. Con las dependencias de ARCONTE, 11,855 archivos y unos 530 MB, preparar una copia tardó entre 7 y 19 segundos, según lo ocupado que estuviera el equipo. Si no caben, cada paquete es un acceso al de la persona y cambiarlo pregunta. Un enlace que salga del proyecto no llega a la copia: por él, un agente leería otra carpeta sin preguntar.
5. **El Git que ve el agente es desechable y ARCONTE no ejecuta Git sobre él.** Su configuración la puede cambiar el agente, y Git ejecuta programas que esa configuración nombra. ARCONTE lo escribe como archivos.
6. **El choque lo resuelve quien llega el último**, con dos intentos, y después la persona. Pasarlo a otro agente antes de preguntar se descartó: gasta otra cuota para un caso raro y quien no hizo ninguno de los dos cambios es quien peor los entiende.
   - Git llama choque a cambios que no se pisan: líneas seguidas y añadidos en el mismo punto. Con varios agentes escribiendo pruebas en un mismo archivo eso ocurre casi siempre, y cada caso costaba un turno. ARCONTE une los primeros. Los segundos, solo si la comprobación del proyecto pasaba antes, porque ella puede ver si el orden importa.
7. **En LIENZO no hay copias.** El documento abierto es único y los cambios se cruzan por dato, no por archivo. Ahí esperar al final del turno quitaría sentido a trabajar juntos.
8. **Lo que otro programa retiene en una copia no detiene a su agente.** ARCONTE apunta lo que no pudo poner en su sitio y cómo estaba, y no lo cuenta como trabajo mientras nadie lo escriba. Exigir que la copia quedara exacta se descartó: un agente que había dejado un servidor en marcha no recibía nada más, y solo él podía cerrarlo.
9. **Lo que Git uniría mal se decide antes de pedírselo.** Git une archivo por archivo. Así mezcla las partes de una base de datos y, si un archivo se movió a un sitio ocupado, pierde lo que el otro le cambió. ARCONTE prepara antes los dos lados para que eso no ocurra. Corregir después el resultado de Git se probó y se descartó: había que adivinar qué faltaba, y volvían archivos que nadie quería.

## Alternativas descartadas

- **Todos en la misma carpeta con reservas de archivos:** depende de que cada agente respete la reserva, no protege de comandos que tocan más de lo previsto y no permite quitar el trabajo de uno.
- **`git worktree` sobre el repositorio de la persona:** exige Git en el proyecto, llena su repositorio de ramas y objetos y ejecuta sus ganchos y filtros.
- **Que la persona una el resultado:** descartado como decisión de producto.
- **Edición simultánea carácter a carácter en el código:** los agentes escriben archivos completos y ejecutan pruebas sobre un estado coherente. Un archivo a medias de otro agente rompería sus pruebas.

## Consecuencias

- La carpeta de datos contiene copias del código del proyecto hasta que se borra la conversación. Sin ellas no se podría deshacer después de cerrar ARCONTE.
- Las copias ocupan disco: una por agente, cada una con sus dependencias enteras. Las de ARCONTE son unos 550 MB por copia. Las de una conversación sin usar se retiran al volver a abrir ARCONTE y se dan otra vez cuando hacen falta.
- Dos cambios compatibles línea a línea pueden no funcionar juntos. Lo cubren la comprobación del proyecto, el punto de restauración de cada unión y quitar el trabajo por agente.
- Repartir un mensaje entre todos cuesta un turno más, el de quien hace el reparto.
- Aprobar la comprobación equivale a permitir que se ejecute código escrito por los agentes. El aviso lo dice.
