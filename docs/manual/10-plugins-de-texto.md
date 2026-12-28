# 10. Crear un plugin que ordene una lista

Para quitar los duplicados de una lista sin compartirla con un agente, abre **/plugins** en el chat. Cada plugin de código de texto v1 aplica una secuencia de pasos en tu equipo. Cada vez que lo usas, eliges el texto y decides qué hacer con el resultado.

## Crear y activar

1. Pulsa **Crear plugin** y elige **Código de texto v1** en **Tipo de plugin**.
2. Escribe `Ordenar` como nombre y `Limpia y ordena las líneas` como descripción.
3. Pulsa **Usar ejemplo de lista sin duplicados** o pega esta lista en **Código JSON**.

```json
["trim-lines", "nonempty-lines", "unique-lines", "sort-lines"]
```

4. En **Configurar alcance**, elige el proyecto donde lo necesitas. Para el chat sin proyecto se requiere alcance global.
5. Pulsa **Instalar plugin**. Revisa qué información vas a compartir con el agente que inspeccionará el código. La revisión requiere tu permiso y puede consumir cuota. Si el agente confirma riesgo bajo, decide si aplicar los cambios. Un dictamen favorable puede pasar por alto una transformación engañosa.
6. En la biblioteca, abre **Ver código** y comprueba cada paso. La copia se guarda inactiva. Pulsa **Activar plugin** cuando estés conforme.

## Probar sin enviar

En el proyecto elegido, abre `/ordenar`. Si el nombre ya está ocupado, selecciona el comando con el sufijo que muestra el menú. Escribe tres líneas, una con `pera`, otra con `mango` y la última con `pera`. Pulsa **Ejecutar en este equipo**. La vista previa debe mostrar `mango` y `pera` una sola vez y en ese orden.

**Cerrar** conserva el borrador anterior. **Insertar en el borrador** coloca el texto revisado junto al nombre del comando. El envío al agente se decide aparte. Desde la biblioteca puedes desactivar el plugin o quitarlo. Editar, actualizar o restaurar otra versión exige una nueva revisión y activación.

## Importar una carpeta

Guarda en una carpeta vacía este único archivo UTF-8 llamado `plugin.json`. En **Importar plugins → Añadir carpeta**, elige esa carpeta, revisa el código y marca el elemento.

```json
{
  "name": "Ordenar",
  "description": "Limpia y ordena las líneas",
  "version": "1.0.0",
  "arconteTextV1": ["trim-lines", "nonempty-lines", "unique-lines", "sort-lines"]
}
```

ARCONTE ejecuta solo la copia revisada. Para adoptar un cambio en el original, usa **Revisar actualizaciones**.

## Pasos admitidos

| Código | Efecto |
| --- | --- |
| `"trim"`, `"trim-lines"` | Recorta espacios en los extremos del texto o de cada línea. |
| `"lower"`, `"upper"` | Convierte a minúsculas o mayúsculas. |
| `"nonempty-lines"` | Descarta líneas vacías o con solo espacios. |
| `"unique-lines"` | Conserva la primera aparición de cada línea exacta. |
| `"sort-lines"` | Ordena por unidades UTF-16. Las mayúsculas y los acentos influyen en el orden. |
| `["replace", "ayer", "hoy"]` | Sustituye todas las coincidencias literales. El texto buscado debe tener contenido. |
| `["prepend", "Inicio "]`, `["append", "."]` | Añade texto al principio o al final del resultado. |

## Alcance actual y funciones parciales o pendientes

El plugin solo procesa el texto introducido al invocar el comando. El agente no recibe automáticamente el programa. La ejecución local carece de acceso a archivos, red y procesos. No admite JavaScript, ejecutables, llamadas externas ni expresiones regulares. Evita datos sensibles. ARCONTE bloquea posibles datos privados en la entrada o salida y menciones que podrían convertirse en encargos.

Usa de 1 a 16 pasos, hasta 8192 caracteres de código, 128 por literal y 4000 por entrada o resultado de cada paso. Se cuentan unidades UTF-16. Usa caracteres visibles en lugar de escapes Unicode. El intérprete comprueba el límite de 50 ms antes y después de cada paso y descarta el resultado si se supera.

[Volver al manual](README.md)
