# Contribuir a ARCONTE

[English](CONTRIBUTING.en.md)

Puedes escribir en español o en inglés.

## Contar un problema o una idea

Busca primero entre las [incidencias](https://github.com/L10IA/ARCONTE/issues). Si no está, abre una con la plantilla que corresponda. Antes de adjuntar capturas o registros, borra claves, nombres de cuentas y rutas personales.

Los fallos de seguridad van por el [canal privado](SECURITY.md).

## Proponer un cambio

1. Para algo mayor que una corrección, abre antes una incidencia y cuéntanos el plan.
2. Crea una rama desde `main` y prepara el entorno. Necesitas Node.js 24.14 o posterior.

   ```sh
   npm ci
   npm run check
   npm run test:integration
   ```

3. Añade una prueba que falle sin tu cambio. Si tocas la interfaz, ejecuta también `npm run test:e2e`. Las pruebas abren ventanas de ARCONTE en tu pantalla.
4. Abre la solicitud y explica qué cambia para quien usa ARCONTE.

## Reglas del proyecto

- **Textos en dos idiomas.** La interfaz se escribe en español y su traducción va en `apps/desktop/src/i18n/en/`. Una prueba falla si falta alguna. Consulta la [guía de idiomas](docs/localization/README.md).
- **Sin secretos ni datos reales.** Usa cuentas, claves y proyectos ficticios en código, pruebas y capturas.
- **Permisos a la vista.** Ningún cambio puede enviar datos, ejecutar órdenes o escribir fuera del proyecto sin que la persona lo autorice.
- **El ámbar del cuadrito** indica trabajo en curso o una decisión pendiente. No lo uses para errores ni como adorno.
- **Dependencias nuevas.** Explica por qué hacen falta y comprueba que su licencia sea compatible con MIT.

Si has usado un agente de IA, revisa el resultado como si fuera tuyo. Respondes de lo que envías.

Al contribuir aceptas publicar tu trabajo con la [licencia MIT](LICENSE) y seguir el [código de conducta](CODE_OF_CONDUCT.md).
