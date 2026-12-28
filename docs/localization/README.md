# Idiomas de ARCONTE

ARCONTE se escribe en español y se entrega en español e inglés. El idioma se elige en **Configuración > Apariencia y accesibilidad** y se aplica al reiniciar. Si no hay una elección guardada, se usa el primer idioma de Windows que ARCONTE ofrece. Si no ofrece ninguno, se usa el inglés.

ARCONTE, FORJA y LIENZO conservan su nombre. El resto sigue la [guía de estilo en inglés](english-style-guide.md).

## Cómo funciona

| Parte | Textos en inglés | Cuándo se aplican |
| --- | --- | --- |
| Desktop, LIENZO, FORJA y servicios | `apps/desktop/src/i18n/en/*.json` | `build/build.mjs` incluye las dos versiones de cada texto. |
| Puentes MCP que instala ARCONTE | `apps/desktop/src/i18n/en/bridges.json` | `build/build.mjs` prepara las copias en `out/mcp-bridges/src`. |
| Barra | `packages/arconte-bar/i18n/en.json` | `build/i18n/bar.mjs` prepara el código antes de CMake. |
| Relevo `ArconteMcp.exe` | `packages/arconte-mcp/ArconteMcp.c` | Sigue el idioma de Windows. |
| Instalador | `build/installer-languages.nsh` | Se elige al abrir el asistente. |
| Manual | `docs/manual/en/` | Cada capítulo tiene su equivalente en inglés. |

El código y las pruebas siguen en español. `ARCONTE_LANGUAGE=es` o `ARCONTE_LANGUAGE=en` fija el idioma en desarrollo.

## Añadir o cambiar un texto

1. Escribe el texto en español en el código.
2. Añade su versión en inglés al catálogo. La clave es el texto español exacto. `{0}`, `{1}`… representan las expresiones de una plantilla, en orden.
3. Ejecuta `node --test tests/integration/idioma-ingles.test.mjs`. Falla si un texto no tiene inglés, si sobra una entrada o si la traducción pierde una variable.

Si el texto tiene otro sentido en un archivo concreto, ponlo bajo `"@ruta/del/archivo"`. Usa `null` cuando el texto no deba traducirse.

## Qué no se traduce

- Códigos, identificadores, nombres de archivo y formatos que leen otros programas, como los campos del buzón.
- Textos que entran en una huella guardada, como los guiones de los paquetes de FORJA. Si cambian con el idioma, una aprobación anterior deja de ser válida.
- Lo que escribe el usuario y lo que responden los modelos.

## Textos que la persona escribe

- Los comandos del chat tienen un `id` fijo y un `name` traducible (`/ayuda` y `/help`). Usa el `id` en la lógica y en las pruebas.
- Las plantillas MCP guardan siempre `{{texto}}`. En inglés se muestra y se escribe `{{text}}`, y ARCONTE lo convierte al guardar.

`tests/e2e/chat-ingles.spec.ts` abre el chat en inglés y falla si encuentra texto en español en esas vistas.
