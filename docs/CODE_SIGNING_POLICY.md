# Política de firma de código

[English](CODE_SIGNING_POLICY.en.md) · 29 de diciembre de 2026

**ARCONTE 1.0 no lleva firma digital de Windows.** El proyecto solicitará el programa gratuito de SignPath Foundation, que exige una versión ya publicada. Mientras no haya un certificado, Windows mostrará un aviso al abrir el instalador y la huella SHA-256 permite comprobar que el archivo es el que publicamos.

Si la solicitud se aprueba, las versiones siguientes llevarán este crédito:

> Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Comprobar una descarga

1. Descarga `ARCONTE-Setup-x64.exe` solo desde las [versiones de este repositorio](https://github.com/L10IA/ARCONTE/releases).
2. Abre PowerShell en la carpeta de descargas y ejecuta:

   ```powershell
   Get-FileHash -Algorithm SHA256 .\ARCONTE-Setup-x64.exe
   ```

3. Compara el resultado con la huella escrita en la página de esa versión. Si difiere un solo carácter, borra el archivo y [avísanos](../SECURITY.md).

La huella demuestra que tu copia es idéntica a la publicada. No sustituye a una firma, que además identifica a quien la emite.

## Actualizaciones desde la aplicación

Desde la 1.0.1, ARCONTE descarga un aviso de versión firmado con una clave Ed25519 propia del proyecto. Las claves públicas van dentro de la aplicación. ARCONTE comprueba la firma, la fecha de caducidad, el tamaño y la huella SHA-256 del instalador al descargarlo y otra vez justo antes de abrirlo. Si algo no coincide, no lo abre.

Esa firma es distinta de la de Windows: protege la actualización, pero Windows no la reconoce y puede mostrar su aviso o bloquear el instalador. La clave privada está cifrada y fuera del repositorio y de GitHub. Hay otra de reserva por si la principal se pierde ([ADR 0016](adr/0016-actualizacion-desde-la-aplicacion.md)).

## Qué se firmará

Solo los archivos creados por este proyecto y generados en GitHub Actions a partir del código de este repositorio:

- `ARCONTE-Setup-x64.exe`, el instalador.
- `ARCONTE.exe`, la aplicación.
- `ArconteBar.exe`, la barra opcional.
- `ArconteMcp.exe`, el relevo de MCP ([ADR 0014](adr/0014-relevo-mcp-nativo-y-run-as-node.md)).
- `ArconteProgress.dll`, la ventana de progreso del instalador.

No se firmarán compilaciones locales, ramas sin proteger ni cambios externos sin revisar.

## Funciones y control

| Función | Responsable |
| --- | --- |
| Autoría y revisión de cambios | [L10IA](https://github.com/L10IA) |
| Aprobación de cada firma | [L10IA](https://github.com/L10IA) |

- Quien tenga acceso de escritura al repositorio o a la firma usa verificación en dos pasos.
- Los cambios de otras personas se revisan antes de incorporarse.
- Cada firma exige una aprobación manual, con todas las comprobaciones de [CI](../.github/workflows/ci.yml) superadas en la rama principal protegida.
- La clave de firma queda en el equipo seguro del servicio. Nadie la descarga.

## Privacidad

ARCONTE no transfiere información a otros sistemas conectados a la red salvo que lo pida la persona que lo instala o lo usa. Consulta la [política de privacidad](PRIVACY.md) para saber qué recibe cada proveedor.

## Desinstalar

El instalador registra ARCONTE en **Configuración → Aplicaciones → Aplicaciones instaladas** de Windows. Desde ahí puedes desinstalarlo. Tus datos se conservan hasta que los borres.
